import { loadScopedParentPracticePacket as loadPacket, markScopedParentPracticePacketComplete as markPacket } from './scheduleService';
import { decodeFirestoreFields } from './firestore/mappers';
import { getPracticePacketCompletions } from './adapters/legacyScheduleDb';
import { saveProfileDocument } from './profileService';

import { buildGameDayRsvpBreakdown } from '@legacy/game-day-rsvp-breakdown.js';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveScorePublishingClosedError } from './liveScoreEligibility';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const testDir = dirname(fileURLToPath(import.meta.url));
const readAppSource = (relativePath: string) => readFileSync(resolve(testDir, '..', relativePath), 'utf8');

const capacitorCoreMock = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
  httpPost: vi.fn()
}));

const nativeCallableMock = vi.hoisted(() => ({
  callNativeFirebaseFunction: vi.fn()
}));

const diamondScorebookMock = vi.hoisted(() => ({
  cancelDiamondGame: vi.fn()
}));

vi.mock('./adapters/parentAccessDb', async (importOriginal) => ({
  ...await importOriginal<typeof import('./adapters/parentAccessDb')>(),
  readParentTeam: (id: string) => getTeam(id)
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: capacitorCoreMock,
  CapacitorHttp: { post: capacitorCoreMock.httpPost }
}));

vi.mock('./nativeCallable', () => nativeCallableMock);
vi.mock('./diamondScorebookService', () => diamondScorebookMock);

const mocks = vi.hoisted(() => {
  const transactionSet = vi.fn();
  const transactionGet = vi.fn();
  const transactionDelete = vi.fn();
  const getDoc = vi.fn();
  const runTransactionMock = vi.fn(async (_db: unknown, callback: any) => callback({
    get: transactionGet,
    set: transactionSet,
    delete: transactionDelete
  }));
  return { transactionSet, transactionGet, transactionDelete, getDoc, runTransactionMock };
});

const packetIO = vi.hoisted(() => ({
  auth: { currentUser: { uid: 'u' } }, epoch: 0, native: false, get: vi.fn(), put: vi.fn(), token: vi.fn(async () => 'test')
}));
vi.mock('@legacy/firebase.js?v=4433200', () => ({
  auth: packetIO.auth, db: {}, doc: (_: unknown, ...parts: string[]) => parts.join('/')
}));
vi.mock('@legacy/vendor/firebase-firestore.js', () => ({ getDocFromServer: packetIO.get }));
vi.mock('./adapters/legacyScheduleDb', async () => ({
  ...await import('@legacy/parent-packet-completion.js'),
  readTrackerDocument: async (path: string) => ({ data: (await packetIO.get(path)).data() }),
  db: {},
  doc: vi.fn((first: any, ...rest: any[]) => ({ path: typeof first?.path === 'string' ? [first.path, ...rest].filter(Boolean).join('/') : rest.filter(Boolean).join('/') })),
  collection: vi.fn((_db: unknown, path: string) => ({ path })),
  collectionGroup: vi.fn((_db: unknown, path: string) => ({ path, scope: 'collectionGroup' })),
  query: vi.fn((base: any, ...filters: any[]) => ({ base, filters })),
  where: vi.fn((field: string, op: string, value: any) => ({ field, op, value })),
  getDoc: mocks.getDoc,
  getDocs: vi.fn(),
  runTransaction: mocks.runTransactionMock,
  increment: vi.fn((value: number) => ({ __increment: value })),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
  deleteField: vi.fn(() => ({ __deleteField: true })),
  Timestamp: { fromDate: vi.fn((value: Date) => value) },
  getAssignmentClaims: vi.fn(),
  claimOpenOfficiatingSlot: vi.fn(),
  getConfigs: vi.fn(async () => []),
  getGame: vi.fn(),
  getGames: vi.fn(),
  getLiveEvents: vi.fn(),
  getPracticePacketCompletions: vi.fn(),
  getPracticeSession: vi.fn(),
  getPracticeSessionByEvent: vi.fn(),
  getPracticeSessions: vi.fn(),
  getCurrentPracticeSessions: vi.fn(),
  getPublicTeamCalendarEvents: vi.fn(),
  getPlayers: vi.fn(),
  getMyRsvps: vi.fn(),
  getRsvpBreakdownByPlayer: vi.fn(),
  getRsvps: vi.fn(),
  getRsvpSummaries: vi.fn(),
  getDelegatedTeamContext: vi.fn(),
  getTeam: vi.fn(),
  getTeams: vi.fn(),
  getStaffTeams: vi.fn(),
  getOfficialLinkedTeamIds: vi.fn(),
  addGame: vi.fn(),
  addPractice: vi.fn(),
  buildSingleLegacyTournamentGameDocument: vi.fn((games: Array<Record<string, unknown> | null | undefined>, tournament: Record<string, unknown>) => {
    if (games.length !== 1 || !games[0]) throw new Error('Tournament adapter only supports a single completed tournament game.');
    return {
      ...games[0],
      competitionType: 'tournament',
      tournament
    };
  }),
  buildLegacyTournamentGameDocument: vi.fn((payload: Record<string, unknown>, tournament: Record<string, unknown>) => ({
    ...payload,
    competitionType: 'tournament',
    tournament
  })),
  buildLegacyTournamentGameDocuments: vi.fn((games: Array<Record<string, unknown> | null | undefined>, tournament: Record<string, unknown>) => games
    .filter((game): game is Record<string, unknown> => Boolean(game && typeof game === 'object' && !Array.isArray(game)))
    .map((game) => ({
      ...game,
      competitionType: 'tournament',
      tournament
    }))),
  clearOccurrenceOverride: vi.fn(),
  cancelOccurrence: vi.fn(),
  deleteEvent: vi.fn(),
  deleteGame: vi.fn(),
  deleteSeries: vi.fn(),
  createRideOffer: vi.fn(),
  claimAssignmentSlot: vi.fn(),
  respondToOfficiatingAssignment: vi.fn(),
  updateEvent: vi.fn(),
  updateOccurrence: vi.fn(),
  updateSeries: vi.fn(),
  requestRideSpot: vi.fn(),
  listRideOffersForEvent: vi.fn(),
  updateRideRequestStatus: vi.fn(),
  closeRideOffer: vi.fn(),
  cancelRideRequest: vi.fn(),
  releaseAssignmentClaim: vi.fn(),
  submitRsvp: vi.fn(),
  submitRsvpForPlayer: vi.fn(),
  broadcastLiveEvent: vi.fn(),
  updateGame: vi.fn(),
  postChatMessage: vi.fn(),
  postSharedGameCancellationNotification: vi.fn(),
  updatePracticeAttendance: vi.fn(),
  updateTeam: vi.fn(),
  upsertPracticePacketCompletion: packetIO.put
}));

vi.mock('./adapters/legacyScheduleHelpers', async () => ({
  sendPublicRsvpReminderEmails: vi.fn(),
  normalizeOfficialLinkEmail: vi.fn((value: unknown) => String(value || '').trim().toLowerCase()),
  normalizeOfficialLinkPhone: vi.fn((value: unknown) => String(value || '').replace(/\D+/g, '')),
  getAssignedOfficiatingSlots: vi.fn((game: any, user: any) => {
    const email = String(user?.email || '').trim().toLowerCase();
    const phone = String(user?.phone || '').replace(/\D+/g, '');
    return Array.isArray(game?.officiatingSlots)
      ? game.officiatingSlots.filter((slot: any) => {
        const slotEmail = String(slot?.officialEmail || '').trim().toLowerCase();
        const slotPhone = String(slot?.officialPhone || '').replace(/\D+/g, '');
        return Boolean((slotEmail && slotEmail === email) || (slotPhone && slotPhone === phone));
      })
      : [];
  }),
  getOpenOfficiatingSlots: vi.fn((game: any) => Array.isArray(game?.officiatingSlots)
    ? game.officiatingSlots.filter((slot: any) => String(slot?.status || '').toLowerCase() === 'open')
    : []),
  expandRecurrence: vi.fn(),
  extractOpponent: vi.fn(),
  fetchAndParseCalendar: vi.fn(),
  getCalendarEventTrackingId: vi.fn(),
  isPracticeEvent: vi.fn(),
  isTrackedCalendarEvent: vi.fn(),
  filterVisiblePracticeSessions: vi.fn((items) => items),
  buildPracticePacketCompletionPayload: (await import('@legacy/parent-dashboard-packets.js')).buildPracticePacketCompletionPayload,
  resolveMyRsvpByChildForGame: vi.fn((_events: any[], _teamId: string, _gameId: string, rsvps: any[]) => (
    (Array.isArray(rsvps) ? rsvps : []).reduce<Record<string, string>>((acc, rsvp) => {
      if (rsvp?.playerId && rsvp?.response) acc[rsvp.playerId] = rsvp.response;
      return acc;
    }, {})
  )),
  buildGameDayRsvpBreakdown: vi.fn((input) => buildGameDayRsvpBreakdown(input)),
  getPeriodsForFormation: vi.fn(() => []),
  getEventRideshareSummary: vi.fn(),
  mergeAssignmentsWithClaims: vi.fn(),
  hasScorekeepingTeamAccess: vi.fn(),
  isTeamActive: vi.fn(() => true),
  applyPracticeRecurrenceFields: vi.fn((payload: any) => {
    const { practiceData, isRecurring, editingPracticeId = null, editingSeriesId = null, recurrenceConfig = {}, startDate, endDate, timeZone = '', Timestamp, deleteField, generateSeriesId } = payload;
    if (isRecurring) {
      const { freq = 'weekly', interval = 1, byDays = [], endType = 'never', untilValue = '', countValue = 10 } = recurrenceConfig;
      practiceData.isSeriesMaster = true;
      practiceData.seriesId = editingPracticeId ? (editingSeriesId || practiceData.seriesId || generateSeriesId()) : generateSeriesId();
      const startDay = new Date(startDate);
      const endDay = new Date(endDate);
      startDay.setHours(0, 0, 0, 0);
      endDay.setHours(0, 0, 0, 0);
      practiceData.startTime = startDate.toTimeString().slice(0, 5);
      practiceData.endTime = endDate.toTimeString().slice(0, 5);
      practiceData.endDayOffset = Math.max(0, Math.round((endDay.getTime() - startDay.getTime()) / 86400000));
      practiceData.timeZone = String(timeZone || '').trim();
      practiceData.recurrence = { freq, interval, byDays };
      if (endType === 'until' && untilValue) {
        practiceData.recurrence.until = Timestamp.fromDate(new Date(untilValue));
      } else if (endType === 'count') {
        practiceData.recurrence.count = Number.parseInt(String(countValue), 10) || 10;
      }
      if (!editingPracticeId) {
        practiceData.exDates = [];
        practiceData.overrides = {};
      }
      return practiceData;
    }
      ['isSeriesMaster', 'recurrence', 'seriesId', 'startTime', 'endTime', 'endDayOffset', 'exDates', 'overrides'].forEach((fieldName) => {
        if (editingPracticeId) {
          practiceData[fieldName] = deleteField();
        }
      });
      return practiceData;
  }),
  generateSeriesId: vi.fn(() => 'series-generated')
}));

vi.mock('./adapters/legacyAvailability', () => ({
  buildAvailabilityNoteRows: vi.fn(() => []),
  canViewAvailabilityNotes: vi.fn(() => false),
  formatAvailabilityCutoff: vi.fn(() => ''),
  isAvailabilityLocked: vi.fn(() => false),
  normalizeAvailabilityPreferences: vi.fn((value: any) => (value && typeof value === 'object' ? value : {}))
}));
vi.mock('./profileService', () => ({
  loadManagedTeamsFromNativeCallable: vi.fn(async () => ({ teams: [], isPartial: false })),
  loadProfileDocument: vi.fn(),
  saveProfileDocument: vi.fn()
}));
vi.mock('./authService', () => ({
  capturePacketSession: (uid: string) => ({ uid, epoch: packetIO.epoch, generation: 1, sdk: !packetIO.native }),
  assertPacketSession: (s: { uid: string; epoch: number }) => {
    if (s.uid !== packetIO.auth.currentUser.uid || s.epoch !== packetIO.epoch) throw Error('Packet session changed');
  },
  packetToken: packetIO.token,
  firebaseAuth: { app: { options: { projectId: 'allplays-test' } } },
  getNativeAuthUserId: vi.fn(),
  getNativeAuthIdToken: vi.fn()
}));
vi.mock('./uxTiming', () => ({ startUxTimer: vi.fn(() => ({ end: vi.fn() })) }));
vi.mock('./chatService', () => ({
  sendTeamChatMessage: vi.fn(),
  loadChatInbox: vi.fn(async () => ({ teams: [] }))
}));
vi.mock('./adapters/legacyHomeFees', () => ({ normalizeParentFeeRecord: vi.fn() }));
vi.mock('./parentFeeRecipientsService', () => ({ listParentTeamFeeRecipientsForApp: vi.fn() }));
vi.mock('./chatLogic', () => ({ DEFAULT_TEAM_CONVERSATION_ID: 'team' }));
vi.mock('./appDataCache', async (importOriginal) => ({
  ...await importOriginal<typeof import('./appDataCache')>(),
  getCachedAppData: vi.fn(),
  loadCachedAppData: vi.fn((_key: string, loader: () => Promise<unknown>) => loader()),
  clearAppDataCache: vi.fn(),
  invalidateCachedAppData: vi.fn(),
  getParentHomeSecondaryCacheKey: (userId: string) => `home-secondary:${userId}`,
  getParentScheduleScopeCacheKey: (userId: string) => `parent-schedule-scope:${userId}`,
  getParentScheduleSummaryCacheKey: (userId: string) => `app-schedule-summary:${userId}`
}));

import { addGame, addPractice, broadcastLiveEvent, buildSingleLegacyTournamentGameDocument, buildLegacyTournamentGameDocument, buildLegacyTournamentGameDocuments, cancelOccurrence, claimOpenOfficiatingSlot, clearOccurrenceOverride, deleteEvent, deleteGame, deleteSeries, releaseAssignmentClaim, respondToOfficiatingAssignment, updateEvent, updateGame, updateOccurrence, getAssignmentClaims, getDelegatedTeamContext, getGame, getGames, getLiveEvents, getMyRsvps, getOfficialLinkedTeamIds, getPlayers, getPracticeSession, getPracticeSessionByEvent, getPracticeSessions, getCurrentPracticeSessions, getPublicTeamCalendarEvents, getRsvpBreakdownByPlayer, getRsvpSummaries, getRsvps, getStaffTeams, getTeam, getTeams, listRideOffersForEvent, postChatMessage, postSharedGameCancellationNotification, submitRsvp, submitRsvpForPlayer, updatePracticeAttendance, getDoc, getDocs } from './adapters/legacyScheduleDb';
import { getNativeAuthIdToken } from './authService';
import { expandRecurrence, fetchAndParseCalendar, getCalendarEventTrackingId, isTeamActive, isTrackedCalendarEvent, mergeAssignmentsWithClaims } from './adapters/legacyScheduleHelpers';
import { getCachedAppData, invalidateCachedAppData, loadCachedAppData } from './appDataCache';
import { mapScheduleEventDocument, mapScheduleEventRecord } from './firestore/mappers';
import { loadManagedTeamsFromNativeCallable, loadProfileDocument } from './profileService';
import { getScheduleTitle, getScheduleTournamentInfo } from './scheduleLogic';
import { adjustGameScore, buildPlayerScoringLiveEvent, buildSingleGameTournamentLegacySchedulePayload, cancelScheduledGameForApp, claimOfficialAssignmentItem, completeGameWrapupForApp, createScheduledGameForApp, createScheduledPracticeForApp, createScheduledTournamentBlockForApp, createStaffRsvpAvailabilityLoader, deleteScheduledGameForApp, deleteScheduledPracticeForApp, deleteScheduledPracticeSeriesForApp, removeScheduledPracticeDateForApp, enableRsvpForImportedCalendarEvent, flushPendingLivePublishOperations, hydrateParentScheduleDetails, hydrateParentScheduleEventOptionalDetails, hydrateParentScheduleRsvps, linkGameYouTubeReplayForApp, loadAutoFilledLineupDraftPreviewForApp, loadGameDayLiveEventsForApp, loadHomeScoringPlayers, loadOfficialAssignments, loadOfficialAssignmentsAccess, loadParentPlayerSchedule, loadParentSchedule, loadTeamOverviewSchedule, loadTeamUpcomingCount, loadParentScheduleAssignments, loadParentScheduleChildren, loadParentScheduleEventDetail, loadParentScheduleRideOffers, loadParentScheduleScope, loadScheduledPracticeSeriesForEdit, loadStaffPracticeAttendance, loadStaffScheduleRsvpBreakdown, publishLiveScoreUpdateEvent, recordPlayerGameStat, recordPlayerScoringStat, releaseParentScheduleAssignmentClaim, removeGameReplayForApp, repairStuckLiveGameStatusForApp, resolveCachedParentScheduleEvents, resolveLiveGameClockSnapshot, resolveParentGameRoute, respondToOfficialAssignmentItem, revertScheduledPracticeOccurrenceForApp, saveScheduledGameLineupDraftForApp, saveStaffPracticeAttendance, submitParentScheduleRsvp, submitParentScheduleRsvpForChildren, submitStaffScheduleRsvpOverride, TournamentBlockPartialSaveError, undoRecordedPlayerGameStat, updateGameScore, updateLiveGameClockState, updateScheduledGameForApp, updateScheduledPracticeForApp } from './scheduleService';

function playerSnapshot(id: string, data: Record<string, unknown> | null) {
  return {
    id,
    exists: () => data !== null,
    data: () => data
  };
}

it('keeps schedule workflows behind typed legacy adapters', () => {
  const scheduleServiceSource = readAppSource('lib/scheduleService.ts');
  const scheduleEventDetailSource = readAppSource('pages/ScheduleEventDetail.tsx');
  const scheduleGameHubSectionSource = readAppSource('pages/schedule/ScheduleGameHubSection.tsx');

  expect(scheduleServiceSource).not.toContain("../../../../js/");
  expect(scheduleServiceSource).toContain("./adapters/legacyScheduleDb");
  expect(scheduleServiceSource).toContain("./adapters/legacyScheduleHelpers");
  expect(scheduleServiceSource).toContain("./adapters/legacyAvailability");
  expect(scheduleServiceSource).toContain("./adapters/legacyHedgedRead");
  expect(scheduleServiceSource).toContain("./statTrackingEvent");
  expect(scheduleServiceSource).not.toContain("from './statTrackingService'");
  expect(scheduleServiceSource).toContain("./logger");
  expect(scheduleServiceSource).toContain("createLogger('schedule-service')");
  expect(scheduleServiceSource).toContain("startUxTimer('parent schedule service load', {");
  expect(scheduleServiceSource).toContain("operation: 'parent-schedule-load'");
  expect(scheduleServiceSource).not.toContain('console.');
  expect(scheduleServiceSource).not.toContain('await Promise.resolve();');
  expect(scheduleServiceSource).toContain('lock.waiters.push(resolve);');
  const hedgedReadSource = scheduleServiceSource.slice(
    scheduleServiceSource.indexOf('async function readWithNativeFallback'),
    scheduleServiceSource.indexOf('function compactString')
  );
  expect(hedgedReadSource).toContain('raceFirstSuccessfulRead({');
  expect(hedgedReadSource).not.toContain('if (!isNativeRuntime()) throw error;');
  const nativeListSource = scheduleServiceSource.slice(
    scheduleServiceSource.indexOf('async function nativeListCollection'),
    scheduleServiceSource.indexOf('async function nativeRunQuery')
  );
  expect(nativeListSource).toContain('listNativeFirestoreCollectionPages<NativeFirestoreDocument>(');
  expect(nativeListSource).not.toContain('payload.documents');
  const scheduleEventListSource = scheduleServiceSource.slice(
    scheduleServiceSource.indexOf('async function nativeListScheduleEventDocuments'),
    scheduleServiceSource.indexOf('async function nativeQueryScheduleEventDocuments')
  );
  expect(scheduleEventListSource).toContain('listNativeFirestoreCollectionPages<NativeFirestoreDocument>(');
  expect(scheduleEventListSource).not.toContain('payload.documents');
  expect(scheduleEventDetailSource).not.toContain("../../../../js/");
  expect(scheduleEventDetailSource).toContain("./schedule/ScheduleGameHubSection");
  expect(scheduleGameHubSectionSource).not.toContain("../../../../../js/");
  expect(scheduleGameHubSectionSource).toContain("../../lib/adapters/legacyScheduleHelpers");
});

beforeEach(async () => {
  // Cache invalidation is real even where data reads and writes are mocked.
  const { clearAppDataCache } = await vi.importActual<typeof import('./appDataCache')>('./appDataCache');
  clearAppDataCache();
});

describe('native live event history', () => {
  const previousWindow = (globalThis as any).window;
  const previousFetch = globalThis.fetch;
  const documents = Array.from({ length: 127 }, (_, index) => ({
    name: `projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/liveEvents/event-${String((index * 37) % 127).padStart(3, '0')}`,
    fields: {
      sequence: { integerValue: String(index + 1) },
      createdAt: { timestampValue: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString() },
      statKey: { stringValue: index < 7 ? 'fouls' : 'pts' }
    }
  }));

  function installRest({ game = { status: 'live' }, count = 25, shortPages = false, failLater = false, repeatedToken = false }:
    { game?: Record<string, string>; count?: number; shortPages?: boolean; failLater?: boolean; repeatedToken?: boolean } = {}) {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/games/game-1')) {
        return { ok: true, json: async () => ({
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
          fields: Object.fromEntries(Object.entries(game).map(([key, value]) => [key, { stringValue: value }]))
        }) };
      }
      const offset = Number(url.searchParams.get('pageToken') || 0);
      if (failLater && offset) throw new Error('Later history page unavailable');
      const orderBy = url.searchParams.get('orderBy');
      const ordered = documents.slice(0, count).sort((a, b) => {
        if (orderBy?.startsWith('createdAt')) {
          const diff = Number(a.fields.sequence.integerValue) - Number(b.fields.sequence.integerValue);
          return orderBy.includes('desc') ? -diff : diff;
        }
        return a.name.localeCompare(b.name);
      });
      const size = shortPages ? 10 : Number(url.searchParams.get('pageSize'));
      const next = offset + size;
      return { ok: true, json: async () => ({
        documents: ordered.slice(offset, next),
        ...(next < count ? { nextPageToken: repeatedToken ? '10' : String(next) } : {})
      }) };
    });
    globalThis.fetch = fetchMock as any;
    return fetchMock;
  }

  beforeEach(() => {
    vi.mocked(getLiveEvents).mockReset().mockRejectedValue(new Error('SDK live events unavailable'));
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout };
  });
  afterEach(() => {
    (globalThis as any).window = previousWindow;
    globalThis.fetch = previousFetch;
    vi.mocked(getLiveEvents).mockReset();
  });

  it.each([false, true])('returns the newest 20 events chronologically, with short pages: %s', async (shortPages) => {
    const fetchMock = installRest({ shortPages });
    const events = await loadGameDayLiveEventsForApp('team-1', 'game-1');
    expect(events.map((event: any) => event.sequence)).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
    const listCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/liveEvents?'));
    expect(listCalls).toHaveLength(shortPages ? 2 : 1);
    for (const [url] of listCalls) {
      expect(new URL(String(url)).searchParams.get('orderBy')).toBe('createdAt desc');
      expect(new URL(String(url)).searchParams.get('pageSize')).toBe('20');
    }
  });

  it('preserves all pages and earlier fouls for complete active-game history', async () => {
    const fetchMock = installRest({ count: 127 });
    const events = await loadGameDayLiveEventsForApp('team-1', 'game-1', { fullHistory: true });
    expect(events.map((event: any) => event.sequence)).toEqual(Array.from({ length: 127 }, (_, i) => i + 1));
    expect(events.filter((event: any) => event.statKey === 'fouls')).toHaveLength(7);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([{ status: 'completed', liveStatus: 'live' }, { status: 'scheduled', liveStatus: ' FINAL ' }])('preserves completed-game replay history: %j', async (game) => {
    const fetchMock = installRest({ game, count: 127 });
    const events = await loadGameDayLiveEventsForApp('team-1', 'game-1');
    expect(events.map((event: any) => event.sequence)).toEqual(Array.from({ length: 127 }, (_, i) => i + 1));
    const listCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/liveEvents?'));
    expect(listCalls).toHaveLength(2);
    for (const [url] of listCalls) {
      const params = new URL(String(url)).searchParams;
      expect(params.get('orderBy')).toBe('createdAt asc');
      expect(params.get('pageSize')).not.toBe('20');
    }
  });

  it.each([{ failLater: true }, { repeatedToken: true, shortPages: true }])('rejects incomplete foul history: %j', async (options) => {
    installRest({ count: 127, ...options });
    await expect(loadGameDayLiveEventsForApp('team-1', 'game-1', { fullHistory: true })).rejects.toThrow();
  });

  it('forwards complete-history intent to the SDK adapter', async () => {
    vi.mocked(getLiveEvents).mockResolvedValueOnce([{ id: 'earlier-foul' }]);
    await expect(loadGameDayLiveEventsForApp('team-1', 'game-1', { fullHistory: true })).resolves.toEqual([{ id: 'earlier-foul' }]);
    expect(getLiveEvents).toHaveBeenCalledWith('team-1', 'game-1', { fullHistory: true });
  });

  it('passes the active-game event cap to the SDK adapter', async () => {
    vi.mocked(getLiveEvents).mockResolvedValueOnce([{ id: 'latest-event' }]);

    await expect(loadGameDayLiveEventsForApp('team-1', 'game-1')).resolves.toEqual([{ id: 'latest-event' }]);

    expect(getLiveEvents).toHaveBeenCalledWith('team-1', 'game-1', { maxEvents: 20 });
  });
});

describe('native scoring roster fallback', () => {
  it('includes later-page players in the home scoring model', async () => {
    const previousWindow = (globalThis as any).window;
    const previousFetch = globalThis.fetch;
    vi.clearAllMocks();
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    vi.mocked(getPlayers).mockRejectedValueOnce(new Error('SDK roster unavailable'));
    vi.mocked(getDocs).mockResolvedValue({ docs: [] } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    (globalThis as any).fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          documents: [{
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/players/player-1',
            fields: { name: { stringValue: 'First Player' }, active: { booleanValue: true } }
          }],
          nextPageToken: 'next page+/='
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          documents: [{
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/players/player-2',
            fields: { name: { stringValue: 'Later Player' }, active: { booleanValue: true } }
          }]
        })
      });

    try {
      const players = await loadHomeScoringPlayers('team-1', 'game-1');

      expect(players.map((player) => player.id)).toEqual(['player-1', 'player-2']);
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(String(vi.mocked(globalThis.fetch).mock.calls[1][0]))
        .toContain('pageToken=next+page%2B%2F%3D');
    } finally {
      (globalThis as any).window = previousWindow;
      globalThis.fetch = previousFetch;
    }
  });

  it('refreshes a native schedule read once after a 401 response', async () => {
    const previousWindow = (globalThis as any).window;
    const previousFetch = globalThis.fetch;
    vi.clearAllMocks();
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    vi.mocked(getPlayers).mockRejectedValueOnce(new Error('SDK roster unavailable'));
    vi.mocked(getDocs).mockResolvedValue({ docs: [] } as any);
    vi.mocked(getNativeAuthIdToken)
      .mockResolvedValueOnce('cached-token')
      .mockResolvedValueOnce('refreshed-token');
    (globalThis as any).fetch = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ error: { message: 'Unauthenticated.' } })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ documents: [] })
      });

    try {
      await expect(loadHomeScoringPlayers('team-1', 'game-1')).resolves.toEqual([]);
      expect(getNativeAuthIdToken).toHaveBeenNthCalledWith(1, false);
      expect(getNativeAuthIdToken).toHaveBeenNthCalledWith(2, true);
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as any).window = previousWindow;
      globalThis.fetch = previousFetch;
    }
  });

  it('does not retry a native schedule read after a 403 response', async () => {
    const previousWindow = (globalThis as any).window;
    const previousFetch = globalThis.fetch;
    vi.clearAllMocks();
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    vi.mocked(getPlayers).mockRejectedValueOnce(new Error('SDK roster unavailable'));
    vi.mocked(getDocs).mockResolvedValue({ docs: [] } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('cached-token');
    (globalThis as any).fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: 'Missing or insufficient permissions.' } })
    });

    try {
      await expect(loadHomeScoringPlayers('team-1', 'game-1'))
        .rejects.toThrow('Missing or insufficient permissions.');
      expect(getNativeAuthIdToken).toHaveBeenCalledTimes(1);
      expect(getNativeAuthIdToken).toHaveBeenCalledWith(false);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as any).window = previousWindow;
      globalThis.fetch = previousFetch;
    }
  });
});

describe('native rideshare request fallback', () => {
  const user = { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'] } as any;
  const event = {
    id: 'game-1',
    teamId: 'team-1',
    childId: 'player-1',
    isDbGame: true,
    isCancelled: false
  } as any;
  const childEvents = [event, { ...event, childId: 'player-2' }] as any[];
  let previousWindow: typeof globalThis.window | undefined;
  let previousFetch: typeof globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    previousWindow = (globalThis as any).window;
    previousFetch = globalThis.fetch;
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(listRideOffersForEvent).mockRejectedValue(new Error('SDK rideshare read unavailable'));
  });

  afterEach(() => {
    (globalThis as any).window = previousWindow;
    globalThis.fetch = previousFetch;
  });

  function rideOfferResponse() {
    return {
      ok: true,
      json: async () => ({
        documents: [{
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rideOffers/offer-1',
          fields: {
            driverUserId: { stringValue: 'driver-1' },
            seatCapacity: { integerValue: '3' },
            seatCountConfirmed: { integerValue: '1' },
            status: { stringValue: 'open' }
          }
        }]
      })
    } as any;
  }

  function missingDocumentResponse() {
    return {
      ok: false,
      status: 404,
      json: async () => ({ error: { message: 'Document not found.' } })
    } as any;
  }

  it('returns an offer with zero requests when every scoped child request is missing', async () => {
    (globalThis as any).fetch = vi.fn()
      .mockResolvedValueOnce(rideOfferResponse())
      .mockResolvedValue(missingDocumentResponse());

    await expect(loadParentScheduleRideOffers(event, user, childEvents)).resolves.toEqual([
      expect.objectContaining({ id: 'offer-1', requests: [] })
    ]);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });

  it('keeps an existing child request when another scoped child request is missing', async () => {
    (globalThis as any).fetch = vi.fn().mockImplementation(async (input: any) => {
      const url = String(input || '');
      if (new URL(url).pathname.endsWith('/rideOffers')) return rideOfferResponse();
      if (url.endsWith('/requests/parent-1__player-1')) {
        return {
          ok: true,
          json: async () => ({
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rideOffers/offer-1/requests/parent-1__player-1',
            fields: {
              parentUserId: { stringValue: 'parent-1' },
              childId: { stringValue: 'player-1' },
              childName: { stringValue: 'Avery' },
              status: { stringValue: 'pending' }
            }
          })
        } as any;
      }
      return missingDocumentResponse();
    });

    await expect(loadParentScheduleRideOffers(event, user, childEvents)).resolves.toEqual([
      expect.objectContaining({
        id: 'offer-1',
        requests: [expect.objectContaining({ id: 'parent-1__player-1', childId: 'player-1' })]
      })
    ]);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });
});

describe('parent schedule child scope', () => {
  const parentUser = { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'], parentOf: [] } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadManagedTeamsFromNativeCallable).mockReset().mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(getNativeAuthIdToken).mockRejectedValue(new Error('REST auth unavailable in isolated staff-scope tests'));
    vi.mocked(isTeamActive).mockImplementation((team: any) => (
      team?.active !== false &&
      team?.archived !== true &&
      !['archived', 'inactive', 'disabled'].includes(String(team?.status || '').trim().toLowerCase())
    ));
  });

  it.each(['children', 'scope'])('retries a failed profile before trusting a stale %s snapshot', async (surface) => {
    const stale = { ...parentUser, parentOf: [{ teamId: 'old-team', playerId: 'old-child' }] };
    vi.mocked(loadProfileDocument).mockRejectedValueOnce(new Error('read lost')).mockResolvedValue({
      parentOf: [], parentPlayerKeys: ['team-1::player-1'], parentTeamIds: ['team-1']
    } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(getTeam).mockImplementation(async (id) => ({ id, name: 'Team', active: true } as any));
    vi.mocked(getDoc).mockImplementation(async (ref: { path: string }) => ref.path.endsWith('/old-child')
      ? playerSnapshot('old-child', null)
      : playerSnapshot('player-1', { name: 'Avery', active: true }));
    const children = surface === 'children'
      ? await loadParentScheduleChildren(stale as any)
      : (await loadParentScheduleScope(stale as any)).children;
    expect(loadProfileDocument).toHaveBeenCalledTimes(2);
    expect(children.map((child) => [child.teamId, child.playerId])).toEqual([['team-1', 'player-1']]);
  });

  it.each(['children', 'scope'])('surfaces unavailable %s access after two rejected profile reads', async (surface) => {
    const stale = { ...parentUser, parentOf: [{ teamId: 'old-team', playerId: 'old-child' }] };
    vi.mocked(loadProfileDocument).mockRejectedValue(new Error('profile unavailable'));
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    const result = surface === 'children' ? loadParentScheduleChildren(stale as any) : loadParentScheduleScope(stale as any);
    await expect(result).rejects.toThrow(/try again/i);
    expect(loadProfileDocument).toHaveBeenCalledTimes(2);
    expect(getTeam).not.toHaveBeenCalled();
  });

  it('retries a failed shared native profile with a fresh verified read', async () => {
    const stale = { ...parentUser, parentOf: [{ teamId: 'old-team', playerId: 'old-child' }] };
    const nativeProfileLoader = vi.fn().mockRejectedValue(new Error('shared read failed'));
    const nativeStaffTeamsLoader = vi.fn().mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [], parentPlayerKeys: ['team-1::player-1'], parentTeamIds: ['team-1']
    } as any);
    vi.mocked(getTeam).mockImplementation(async (id) => ({ id, name: 'Team', active: true } as any));
    vi.mocked(getDoc).mockImplementation(async (ref: { path: string }) => ref.path.endsWith('/old-child')
      ? playerSnapshot('old-child', null)
      : playerSnapshot('player-1', { name: 'Avery', active: true }));

    const scope = await loadParentScheduleScope(stale, { nativeProfileLoader, nativeStaffTeamsLoader });

    expect(nativeProfileLoader).toHaveBeenCalledTimes(1);
    expect(loadProfileDocument).toHaveBeenCalledExactlyOnceWith(stale.uid, { verifyParentAccess: true });
    expect(scope.children.map(({ teamId, playerId }) => [teamId, playerId])).toEqual([['team-1', 'player-1']]);
  });

  it.each([{ fromCache: true }, { hasPendingWrites: true }])('does not restore a removed child from unconfirmed player data %o', async (metadata) => {
    const user = { ...parentUser, parentOf: [{ teamId: 'team-1', playerId: 'removed' }] };
    const profile = { displayName: 'Parent', parentOf: [] };
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', active: true });
    vi.mocked(getDoc).mockResolvedValueOnce({
      ...playerSnapshot('removed', { parents: [{ userId: user.uid }] }), metadata
    }).mockResolvedValue(playerSnapshot('removed', { parents: [] }));

    await expect(loadParentScheduleChildren(user)).resolves.toEqual([]);
    expect(loadProfileDocument).toHaveBeenCalledTimes(2);
  });

  it('never returns an authoritative empty list after repeated child validation failure', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentPlayerKeys: ['team-1::player-1'] } as any);
    vi.mocked(getTeam).mockRejectedValue(new Error('team unavailable'));
    await expect(loadParentScheduleChildren(parentUser)).rejects.toThrow(/try again/i);
    expect(loadProfileDocument).toHaveBeenCalledTimes(2);
  });

  it('does not retry a complete empty parent profile', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], parentPlayerKeys: [], parentTeamIds: [] } as any);
    await expect(loadParentScheduleChildren(parentUser)).resolves.toEqual([]);
    expect(loadProfileDocument).toHaveBeenCalledTimes(1);
  });

  it('expands a partial scope on a later unforced read without losing the known child', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentPlayerKeys: ['a::one', 'b::two'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    let missing = true;
    vi.mocked(getTeam).mockImplementation(async (id) => {
      if (missing && id === 'b') throw new Error('team unavailable');
      return { id, name: id, active: true } as any;
    });
    vi.mocked(getDoc).mockImplementation(async (ref: any) => (
      playerSnapshot(ref.path.split('/').pop(), { name: 'Linked child', active: true }) as any
    ));
    const partial = await loadParentScheduleScope(parentUser);
    expect(partial.isPartial).toBe(true);
    expect(partial.children.map((child) => child.playerId)).toEqual(['one']);

    missing = false;
    const recovered = await loadParentScheduleScope(parentUser);
    expect(recovered.isPartial).toBe(false);
    expect(recovered.children.map((child) => child.playerId)).toEqual(['one', 'two']);
  });

  it('restarts the complete scope read when an empty first team lookup failed', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValueOnce({ parentPlayerKeys: ['old::one'] } as any)
      .mockResolvedValue({ parentPlayerKeys: ['new::two'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(getTeam).mockImplementation(async (id) => {
      if (id === 'old') throw new Error('team unavailable');
      return { id, name: id, active: true } as any;
    });
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('two', { name: 'Current child', active: true }) as any);
    const scope = await loadParentScheduleScope(parentUser);
    expect(loadProfileDocument).toHaveBeenCalledTimes(2);
    expect(scope.isPartial).toBe(false);
    expect(scope.children.map((child) => child.teamId)).toEqual(['new']);
  });

  it('hydrates linked children from profile parentPlayerKeys when auth parentOf is empty', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { name: 'Avery Lee', active: true }) as any);

    const children = await loadParentScheduleChildren(parentUser);

    expect(children).toEqual([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Avery Lee', isLinkedParentChild: true }
    ]);
    expect(getTeam).toHaveBeenCalledWith('team-1');
    expect(getDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/players/player-1' }));
    expect(getPlayers).not.toHaveBeenCalled();
  });

  it('unions profile and auth-user parent links instead of letting one source win (#5246)', async () => {
    const mixedUser = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      parentOf: [{ teamId: 'team-2', playerId: 'player-2', teamName: 'Hawks', playerName: 'Will Player' }]
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Bears', playerName: 'Madison Player' }],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    } as any);
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      'team-1': { id: 'team-1', name: 'Bears', active: true },
      'team-2': { id: 'team-2', name: 'Hawks', active: true }
    }[teamId] || null) as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path === 'teams/team-1/players/player-1') {
        return playerSnapshot('player-1', { name: 'Madison Player', active: true }) as any;
      }
      if (ref?.path === 'teams/team-2/players/player-2') {
        // Snapshot-only link (#5252): the live player document must still
        // list the parent, or the union would resurrect a revoked link.
        return playerSnapshot('player-2', { name: 'Will Player', active: true, parents: [{ userId: 'parent-1' }] }) as any;
      }
      return playerSnapshot(String(ref?.path || '').split('/').pop() || 'missing', null) as any;
    });

    const children = await loadParentScheduleChildren(mixedUser);

    expect(children).toHaveLength(2);
    expect(children).toEqual(expect.arrayContaining([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Madison Player', isLinkedParentChild: true },
      { teamId: 'team-2', teamName: 'Hawks', playerId: 'player-2', playerName: 'Will Player', isLinkedParentChild: true }
    ]));
    expect(getPlayers).not.toHaveBeenCalled();
  });

  it('keeps a snapshot-only link when the live player document still lists the parent (#5252)', async () => {
    const mixedUser = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Bears', playerName: 'Madison Player' }]
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-2', playerId: 'player-2', teamName: 'Hawks', playerName: 'Will Player' }],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2']
    } as any);
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      'team-1': { id: 'team-1', name: 'Bears', active: true },
      'team-2': { id: 'team-2', name: 'Hawks', active: true }
    }[teamId] || null) as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path === 'teams/team-1/players/player-1') {
        return playerSnapshot('player-1', {
          name: 'Madison Player',
          active: true,
          parents: [{ userId: 'parent-1', email: 'parent@example.com', relation: 'Parent' }]
        }) as any;
      }
      if (ref?.path === 'teams/team-2/players/player-2') {
        return playerSnapshot('player-2', { name: 'Will Player', active: true }) as any;
      }
      return playerSnapshot(String(ref?.path || '').split('/').pop() || 'missing', null) as any;
    });

    const children = await loadParentScheduleChildren(mixedUser);

    expect(children).toHaveLength(2);
    expect(children).toEqual(expect.arrayContaining([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Madison Player', isLinkedParentChild: true },
      { teamId: 'team-2', teamName: 'Hawks', playerId: 'player-2', playerName: 'Will Player', isLinkedParentChild: true }
    ]));
  });

  it('drops a revoked snapshot-only link when the player document no longer lists the parent (#5252)', async () => {
    const mixedUser = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      // Revoked after sign-in: the auth snapshot still carries player-1,
      // but the fresh profile only retains player-2 on the same team.
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Bears', playerName: 'Revoked Player' }]
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'player-2', teamName: 'Bears', playerName: 'Kept Player' }],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-2']
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path === 'teams/team-1/players/player-1') {
        // Active roster player, but the parent entry was removed with the link.
        return playerSnapshot('player-1', { name: 'Revoked Player', active: true, parents: [{ userId: 'other-parent' }] }) as any;
      }
      if (ref?.path === 'teams/team-1/players/player-2') {
        return playerSnapshot('player-2', { name: 'Kept Player', active: true }) as any;
      }
      return playerSnapshot(String(ref?.path || '').split('/').pop() || 'missing', null) as any;
    });

    const children = await loadParentScheduleChildren(mixedUser);

    expect(children).toEqual([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-2', playerName: 'Kept Player', isLinkedParentChild: true }
    ]);
  });

  it.each([false, true])('keeps only the private sibling in complete scope when event refresh fails (native: %s)', async (native) => {
    const user = { ...parentUser, parentPlayerKeys: ['team-1::removed', 'team-1::kept'] };
    const profile = { displayName: 'Parent', parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::kept'] };
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', isPublic: false });
    vi.mocked(getDoc).mockImplementation(async (ref: { path: string }) => {
      if (ref.path.endsWith('/removed')) throw Object.assign(new Error('Access denied'), { code: 'permission-denied' });
      return playerSnapshot('kept', { name: 'Sam', active: true });
    });
    vi.mocked(getGames).mockRejectedValueOnce(new Error('Event refresh failed'));
    capacitorCoreMock.isNativePlatform.mockReturnValue(native);
    try {
      const scope = await loadParentScheduleScope(user);
      expect(scope.isPartial).toBe(false);
      expect(scope.children.map((child) => child.playerId)).toEqual(['kept']);
      await expect(loadParentSchedule(user, {
        parentScope: scope, hydrateDetails: false, expandStaffPlayers: false
      })).rejects.toMatchObject({ name: 'AppServiceError' });
      expect(getGames).toHaveBeenCalled();
      expect(loadProfileDocument).toHaveBeenCalledTimes(1);
    } finally {
      capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    }
  });

  it('keeps complete scope for a canonical sibling when a legacy profile link is denied', async () => {
    const profile = {
      displayName: 'Parent',
      parentOf: [{ teamId: 'team-1', playerId: 'removed' }, { teamId: 'team-1', playerId: 'kept' }],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::kept']
    };
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', isPublic: true });
    vi.mocked(getDoc).mockImplementation(async (ref: { path: string }) => {
      if (ref.path.endsWith('/removed')) throw Object.assign(new Error('Access denied'), { code: 'permission-denied' });
      return playerSnapshot('kept', { name: 'Sam', active: true });
    });

    const scope = await loadParentScheduleScope({ ...parentUser, parentOf: [], parentPlayerKeys: [] });
    expect(scope.isPartial).toBe(false);
    expect(scope.children.map((child) => child.playerId)).toEqual(['kept']);
  });

  it('accepts a definitive REST denial only for a snapshot-only player', async () => {
    const user = { ...parentUser, parentPlayerKeys: ['team-1::removed'] };
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears' });
    vi.mocked(getDoc).mockRejectedValue({ code: 'unavailable' });
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('test-token');
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), { status: 403 }));
    try {
      await expect(loadParentScheduleChildren(user, { profile: { parentOf: [] } })).resolves.toEqual([]);
      await expect(loadParentScheduleChildren(user, { profile: { parentPlayerKeys: user.parentPlayerKeys } }))
        .rejects.toThrow(/try again/i);
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      request.mockRestore();
    }
  });

  it.each([
    { profileBacked: true, code: 'permission-denied' },
    { profileBacked: false, code: 'unavailable' }
  ])('preserves partial scope for an uncertain sibling read: %o', async ({ profileBacked, code }) => {
    const user = { ...parentUser, parentPlayerKeys: ['team-1::one', 'team-1::two'] };
    const profile = { displayName: 'Parent', parentPlayerKeys: profileBacked ? user.parentPlayerKeys : ['team-1::two'] };
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears' });
    vi.mocked(getDoc).mockImplementation(async (ref: { path: string }) => {
      if (ref.path.endsWith('/one')) throw Object.assign(new Error('Read failed'), { code });
      return playerSnapshot('two', { active: true });
    });
    const scope = await loadParentScheduleScope(user);
    expect(scope.isPartial).toBe(true);
    expect(scope.children.map((child) => child.playerId)).toEqual(['two']);
  });

  it('validates snapshot-only parentPlayerKeys links against live membership (#5252)', async () => {
    const mixedUser = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      parentOf: [],
      parentPlayerKeys: ['team-1::player-1', 'team-1::player-2']
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [],
      parentTeamIds: [],
      parentPlayerKeys: []
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path === 'teams/team-1/players/player-1') {
        return playerSnapshot('player-1', { name: 'Linked Player', active: true, parents: [{ userId: 'parent-1' }] }) as any;
      }
      if (ref?.path === 'teams/team-1/players/player-2') {
        return playerSnapshot('player-2', { name: 'Unlinked Player', active: true, parents: [] }) as any;
      }
      return playerSnapshot(String(ref?.path || '').split('/').pop() || 'missing', null) as any;
    });

    const children = await loadParentScheduleChildren(mixedUser);

    expect(children).toEqual([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Linked Player', isLinkedParentChild: true }
    ]);
  });

  it('keeps a profile parent link when the auth user carries a different child (#5246)', async () => {
    const mixedUser = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Bears', playerName: 'Madison Player' }]
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-2', playerId: 'player-2', teamName: 'Hawks', playerName: 'Will Player' }],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2']
    } as any);
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      'team-1': { id: 'team-1', name: 'Bears', active: true },
      'team-2': { id: 'team-2', name: 'Hawks', active: true }
    }[teamId] || null) as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path === 'teams/team-1/players/player-1') {
        // Snapshot-only link (#5252): the live player document must still
        // list the parent, or the union would resurrect a revoked link.
        return playerSnapshot('player-1', { name: 'Madison Player', active: true, parents: [{ userId: 'parent-1' }] }) as any;
      }
      if (ref?.path === 'teams/team-2/players/player-2') {
        return playerSnapshot('player-2', { name: 'Will Player', active: true }) as any;
      }
      return playerSnapshot(String(ref?.path || '').split('/').pop() || 'missing', null) as any;
    });

    const children = await loadParentScheduleChildren(mixedUser);

    expect(children).toHaveLength(2);
    expect(children).toEqual(expect.arrayContaining([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Madison Player', isLinkedParentChild: true },
      { teamId: 'team-2', teamName: 'Hawks', playerId: 'player-2', playerName: 'Will Player', isLinkedParentChild: true }
    ]));
  });

  it('trusts snapshot-only links when the profile carries no parent-scope record yet (#5252)', async () => {
    const mixedUser = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Bears', playerName: 'User fallback' }]
    } as any;
    // Profile has not hydrated yet: no parent-scope fields at all, so it
    // proves nothing either way and the snapshot is the only evidence.
    vi.mocked(loadProfileDocument).mockResolvedValue({} as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { name: 'User fallback', active: true }) as any);

    const children = await loadParentScheduleChildren(mixedUser);

    expect(children).toEqual([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'User fallback', isLinkedParentChild: true }
    ]);
  });

  it('loads parent-linked players without requiring a browser window for timeout guards', async () => {
    const previousWindow = (globalThis as any).window;
    delete (globalThis as any).window;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { name: 'Avery Lee', active: true }) as any);

    try {
      await expect(loadParentScheduleChildren(parentUser)).resolves.toEqual([
        { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Avery Lee', isLinkedParentChild: true }
      ]);
    } finally {
      if (previousWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = previousWindow;
      }
    }
  });

  it('filters inactive teams and inactive roster players from parent child links', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [
        { teamId: 'team-active', playerId: 'player-active', teamName: 'Old Team', playerName: 'Old Player' },
        { teamId: 'team-active', playerId: 'player-inactive', teamName: 'Old Team', playerName: 'Inactive Player' },
        { teamId: 'team-archived', playerId: 'player-archived', teamName: 'Archived Team', playerName: 'Archived Player' }
      ]
    } as any);
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      'team-active': { id: 'team-active', name: 'Active Team', active: true },
      'team-archived': { id: 'team-archived', name: 'Archived Team', archived: true }
    }[teamId] || null) as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path === 'teams/team-active/players/player-active') {
        return playerSnapshot('player-active', { name: 'Active Player', active: true }) as any;
      }
      if (ref?.path === 'teams/team-active/players/player-inactive') {
        return playerSnapshot('player-inactive', { name: 'Inactive Player', active: false }) as any;
      }
      return playerSnapshot(String(ref?.path || '').split('/').pop() || 'missing', null) as any;
    });

    const children = await loadParentScheduleChildren(parentUser);

    expect(children).toEqual([
      { teamId: 'team-active', teamName: 'Active Team', playerId: 'player-active', playerName: 'Active Player', isLinkedParentChild: true }
    ]);
    expect(getPlayers).not.toHaveBeenCalled();
  });

  it('filters missing parent-linked players even when legacy metadata exists', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [
        { teamId: 'team-active', playerId: 'player-missing', teamName: 'Old Team', playerName: 'Missing Player' }
      ]
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-active', name: 'Active Team', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-missing', null) as any);

    const children = await loadParentScheduleChildren(parentUser);

    expect(children).toEqual([]);
    expect(getDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-active/players/player-missing' }));
    expect(getPlayers).not.toHaveBeenCalled();
  });

  it.each(['team', 'player'])('marks parent scope partial when a linked %s validation read fails', async (failedRead) => {
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentPlayerKeys: ['team-1::player-1']
    } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(getTeam).mockImplementation(async () => {
      if (failedRead === 'team') throw new Error('team lookup unavailable');
      return { id: 'team-1', name: 'Bears', active: true } as any;
    });
    vi.mocked(getDoc).mockImplementation(async () => {
      if (failedRead === 'player') throw new Error('player lookup unavailable');
      return playerSnapshot('player-1', { name: 'Avery Lee', active: true }) as any;
    });

    const scope = await loadParentScheduleScope(parentUser);

    expect(scope.children).toEqual([]);
    expect(scope.isPartial).toBe(true);
    expect(scope.staffTeamsPartial).toBe(false);
  });

  it('reloads profile scope during schedule enrichment when the fast scope is partial', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [],
      parentPlayerKeys: ['team-1::player-1']
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { name: 'Avery Lee', active: true }) as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);

    const schedule = await loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      parentScope: {
        profile: {},
        children: [],
        isPartial: true
      }
    });

    expect(loadProfileDocument).toHaveBeenCalledWith('parent-1', { verifyParentAccess: true });
    expect(schedule.children).toEqual([
      { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Avery Lee', isLinkedParentChild: true }
    ]);
  });

  it.each([
    ['\u2003\u202f', '  Linked  ', 'Linked'],
    ['   ', '\t', 'TBD'],
    ['  Explicit  ', 'Linked', 'Explicit']
  ])('agrees on the opponent for mapped schedule list and cold detail (%j, %j)', async (opponent, opponentTeamName, expected) => {
    const id = 'away-game';
    const fields = { type: 'game', opponent, opponentTeamName, isHome: false, homeTeamName: 'Wrong Venue', awayTeamName: 'Wrong Side' };
    const date = new Date('2026-09-06T18:00:00.000Z');
    const record = mapScheduleEventRecord({ id, date, ...fields });
    const document = mapScheduleEventDocument({
      name: `projects/allplays-test/databases/(default)/documents/teams/team-1/games/${id}`,
      fields: {
        date: { timestampValue: date.toISOString() },
        type: { stringValue: fields.type },
        opponent: { stringValue: opponent },
        opponentTeamName: { stringValue: opponentTeamName },
        isHome: { booleanValue: false },
        homeTeamName: { stringValue: fields.homeTeamName },
        awayTeamName: { stringValue: fields.awayTeamName }
      }
    });
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Player', teamName: 'Managed' }]
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Managed', active: true });
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { name: 'Player', active: true }));
    vi.mocked(getGames).mockResolvedValue([record] as any);
    vi.mocked(getGame).mockResolvedValue(document as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([]);

    const detail = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1', eventId: id, hydrateDetails: false, expandStaffPlayers: false
    });
    const list = await loadParentPlayerSchedule(parentUser, {
      teamId: 'team-1', playerId: 'player-1', hydrateDetails: false
    });
    for (const event of [list.events.find(event => event.id === id), detail.events[0]]) {
      expect(event?.id).toBe(id);
      expect(getScheduleTitle(event!)).toBe(`vs. ${expected}`);
    }
  });

  it('preserves canonical Diamond stat snapshot evidence in linked-player list and targeted detail events', async () => {
    const snapshotHash = `sha256:${'d'.repeat(64)}`;
    const canonicalGame = {
      id: 'diamond-game-1',
      type: 'game',
      date: new Date('2026-09-06T18:00:00.000Z'),
      opponent: 'Owls',
      location: 'Field 1',
      status: 'completed',
      trackingEngine: 'diamond-v2',
      diamondScorebookInstanceId: '00000000-0000-4000-8000-000000000001',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      statTrackerConfigId: 'baseball',
      diamondStatConfigSnapshotHash: snapshotHash,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      isPublicProjection: false
    };
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Avery Lee', teamName: 'Bears' }]
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { name: 'Avery Lee', active: true }) as any);
    vi.mocked(getGames).mockResolvedValue([canonicalGame] as any);
    vi.mocked(getGame).mockResolvedValue(canonicalGame as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);

    const playerSchedule = await loadParentPlayerSchedule(parentUser, {
      teamId: 'team-1',
      playerId: 'player-1',
      hydrateDetails: false
    });
    const targetedDetail = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'diamond-game-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(playerSchedule.events[0]).toMatchObject({
      id: 'diamond-game-1',
      statTrackerConfigId: 'baseball',
      diamondStatConfigSnapshotHash: snapshotHash,
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      isPublicProjection: false
    });
    expect(targetedDetail.events[0]).toMatchObject({
      id: 'diamond-game-1',
      statTrackerConfigId: 'baseball',
      diamondStatConfigSnapshotHash: snapshotHash,
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      isPublicProjection: false
    });
  });

  it('retries a partial card calendar and counts only eligible events from current sources', async () => {
    const team = { id: 'team-1', calendarUrls: ['https://example.test/team.ics'] };
    vi.mocked(loadProfileDocument).mockResolvedValue({});
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [team], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue(team);
    vi.mocked(getCurrentPracticeSessions).mockResolvedValue([]);
    vi.mocked(getGames).mockResolvedValue([
      { id: 'upcoming', date: new Date(Date.now() + 3600000) },
      { id: 'completed', date: new Date(Date.now() + 3600000), status: 'completed' },
      { id: 'cancelled', date: new Date(Date.now() + 3600000), status: 'cancelled' },
      { id: 'past', date: new Date(Date.now() - 14400000) }
    ] as any);
    vi.mocked(fetchAndParseCalendar).mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValueOnce([]);

    await expect(loadTeamUpcomingCount('team-1', { uid: 'coach-1', roles: ['coach'] } as any)).resolves.toBe(1);
    expect(getGames).toHaveBeenNthCalledWith(2, 'team-1', { requireCompleteSharedGames: true });
    expect(getCurrentPracticeSessions).toHaveBeenNthCalledWith(2, 'team-1');
    expect(fetchAndParseCalendar).toHaveBeenNthCalledWith(2, team.calendarUrls[0], { forceRefresh: true });
  });

  it('does not reuse warm navigation staff access for current team card counts', async () => {
    const user = { uid: 'coach-card-current', email: 'coach@example.test', roles: ['coach' as const], displayName: 'Coach' };
    const team = { id: 'team-1', name: 'Bears', active: true };
    vi.mocked(loadProfileDocument).mockResolvedValue({});
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [team], isPartial: false });
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({ teams: [team], isPartial: false });

    await expect(loadParentScheduleScope(user)).resolves.toMatchObject({
      staffTeams: [{ teamId: team.id, teamName: team.name }],
      isPartial: false
    });

    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({ teams: [], isPartial: false });
    await Promise.all([1, 2].map(() =>
      expect(loadTeamUpcomingCount(team.id, user)).rejects.toThrow('You do not have permission to load this team schedule.')
    ));
    expect(getStaffTeams).toHaveBeenCalledTimes(2);
    expect(getGames).not.toHaveBeenCalled();
  });

  it('uses scoped staff discovery and excludes inactive affiliated teams', async () => {
    const coachUser = { uid: 'coach-1', email: ' Coach@Example.com ', roles: ['coach'], coachOf: ['team-coach', 'team-coach'] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [
        { id: 'team-owner', name: 'Owner Team', ownerId: 'coach-1', active: true },
        { id: 'team-admin', name: 'Admin Team', adminEmails: ['coach@example.com'], active: true },
        { id: 'team-coach', name: 'Coach Team', active: true },
        { id: 'team-inactive', name: 'Inactive Team', ownerId: 'coach-1', active: false }
      ],
      isPartial: false
    } as any);
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      'team-owner': { id: 'team-owner', name: 'Owner Team', ownerId: 'coach-1', active: true },
      'team-admin': { id: 'team-admin', name: 'Admin Team', adminEmails: ['coach@example.com'], active: true },
      'team-coach': { id: 'team-coach', name: 'Coach Team', active: true }
    }[teamId] || null) as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);

    const schedule = await loadParentSchedule(coachUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(getStaffTeams).toHaveBeenCalledWith({
      userId: 'coach-1',
      email: ' Coach@Example.com ',
      coachTeamIds: ['team-coach', 'team-coach']
    });
    expect(getTeams).not.toHaveBeenCalled();
    expect(schedule.children).toEqual([]);
    expect(new Set(schedule.events.map((event) => event.teamId))).toEqual(new Set());
    expect(getTeam).not.toHaveBeenCalledWith('team-inactive');
    expect(getGames).toHaveBeenCalledTimes(3);
  });

  it('does not turn platform admin authorization into global Home team membership', async () => {
    const platformAdmin = {
      uid: 'platform-admin-1',
      email: 'admin@example.com',
      isAdmin: true,
      roles: ['admin'],
      coachOf: []
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);

    const schedule = await loadParentSchedule(platformAdmin, {
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(getStaffTeams).toHaveBeenCalledWith({
      userId: 'platform-admin-1',
      email: 'admin@example.com',
      coachTeamIds: []
    });
    expect(getTeams).not.toHaveBeenCalled();
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
    expect(getPracticeSessions).not.toHaveBeenCalled();
    expect(schedule.staffTeams).toEqual([]);
    expect(schedule.events).toEqual([]);
  });

  it('carries newly created staff teams through the reusable parent scope', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned'] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-owned', name: 'Vipers', ownerId: 'coach-1', active: true }],
      isPartial: false
    } as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);

    const scope = await loadParentScheduleScope(coachUser);
    const schedule = await loadParentSchedule(coachUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      parentScope: scope
    });

    expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    expect(scope.isPartial).toBe(false);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(schedule.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(getGames).toHaveBeenCalledWith('team-owned', expect.objectContaining({
      startDate: expect.any(Date)
    }));
  });

  it('keeps a server-authorized coach link before client profile hydration finishes', async () => {
    const freshCoachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-coached'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-coached', name: 'Coach Bears', active: true }],
      isPartial: false
    } as any);

    const scope = await loadParentScheduleScope(freshCoachUser);

    expect(scope.staffTeams).toEqual([{ teamId: 'team-coached', teamName: 'Coach Bears' }]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
    expect(getStaffTeams).toHaveBeenCalledTimes(1);
  });

  it('shares verified staff discovery across repeated and concurrent loads, honors force, and never persists to storage', async () => {
    const coachUser = { uid: 'coach-scope-shared', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned'] } as any;
    let releaseProfile!: (value: any) => void;
    vi.mocked(loadProfileDocument)
      .mockImplementationOnce(() => new Promise((resolve) => { releaseProfile = resolve; }))
      .mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
      isPartial: false
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({
      teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
      isPartial: false
    });
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);

    const concurrentA = loadParentScheduleScope(coachUser);
    const concurrentB = loadParentScheduleScope(coachUser);
    await vi.waitFor(() => expect(loadProfileDocument).toHaveBeenCalledTimes(2));
    releaseProfile({ parentOf: [], coachOf: ['team-owned'] });

    const [first, second] = await Promise.all([concurrentA, concurrentB]);
    const third = await loadParentScheduleScope(coachUser);

    expect(second.staffTeams).toEqual(first.staffTeams);
    expect(third.staffTeams).toEqual(first.staffTeams);
    expect(loadProfileDocument).toHaveBeenCalledTimes(3);
    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('allplays:appDataCache:parent-schedule-scope%3Acoach-scope-shared')).toBeNull();

    // Home reuses verified staff discovery while reading the profile live.
    await loadParentSchedule(coachUser, { hydrateDetails: false, expandStaffPlayers: false });
    expect(loadProfileDocument).toHaveBeenCalledTimes(4);
    expect(getStaffTeams).toHaveBeenCalledTimes(1);

    // A forced scope reload bypasses the cache and re-runs discovery.
    await loadParentScheduleScope(coachUser, { force: true });
    expect(loadProfileDocument).toHaveBeenCalledTimes(5);
    expect(getStaffTeams).toHaveBeenCalledTimes(2);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
  });

  it('keeps newly discovered staff teams in My Teams and the shared Home summary after Schedule refresh', async () => {
    const cache = await vi.importActual<typeof import('./appDataCache')>('./appDataCache');
    const home = await import('./homeService');
    const coachUser = { ...parentUser, roles: ['coach'], coachOf: ['team-a'] };
    const teamA = { id: 'team-a', name: 'Vipers', active: true };
    const teamB = { id: 'team-b', name: 'Bears', active: true };
    vi.mocked(loadProfileDocument).mockResolvedValue({ displayName: 'Coach' });
    vi.mocked(getGames).mockResolvedValue([]);
    vi.mocked(getPracticeSessions).mockResolvedValue([]);
    const setTeams = (teams: typeof teamA[]) => {
      vi.mocked(getStaffTeams).mockResolvedValue({ teams, isPartial: false });
      vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({ teams, isPartial: false });
    };
    const cacheKey = cache.getParentScheduleSummaryCacheKey(coachUser.uid);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await vi.mocked(loadCachedAppData).withImplementation(cache.loadCachedAppData, () =>
        vi.mocked(getCachedAppData).withImplementation(cache.getCachedAppData, () =>
          vi.mocked(invalidateCachedAppData).withImplementation(cache.invalidateCachedAppData, async () => {
            setTeams([teamA]);
            const initial = await home.loadParentTeamsSummaryBootstrap(coachUser);
            expect(initial.home.teams.map(({ teamId }) => teamId)).toEqual(['team-a']);
            await home.loadParentHomeSummary(coachUser, { scheduleScope: initial.scheduleScope });

            vi.setSystemTime(Date.now() + 60_000);
            setTeams([teamA, teamB]);
            const scope = await loadParentScheduleScope(coachUser, { force: true });
            const refreshed = await cache.loadCachedAppData(cacheKey, () => loadParentSchedule(coachUser, {
              force: true, hydrateDetails: false, expandStaffPlayers: false, parentScope: scope
            }), { force: true, shouldCache: (result) => !result.isPartial });
            expect(refreshed.staffTeams?.map(({ teamId }) => teamId)).toEqual(['team-a', 'team-b']);

            const returned = await home.loadParentTeamsSummaryBootstrap(coachUser);
            await home.loadParentHomeSummary(coachUser, { scheduleScope: returned.scheduleScope });
            expect(returned.home.teams.map(({ teamId }) => teamId).sort()).toEqual(['team-a', 'team-b']);
            expect(cache.getCachedAppData<typeof refreshed>(cacheKey)?.staffTeams?.map(({ teamId }) => teamId))
              .toEqual(['team-a', 'team-b']);
            expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
          })
        )
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { change: 'adds', before: [], after: ['player-1'] },
    { change: 'removes', before: ['player-1'], after: [] },
    { change: 'replaces', before: ['player-1'], after: ['player-2'] }
  ].flatMap((scenario) => (['Schedule', 'Home'] as const).map((route) => ({ ...scenario, route }))))(
    'preserves refreshed parent links when $route $change a child and staff access is unchanged',
    async ({ before, after, route }) => {
      const cache = await vi.importActual<typeof import('./appDataCache')>('./appDataCache');
      const home = await import('./homeService');
      const user = { ...parentUser, uid: 'mixed-role-refresh', roles: ['parent', 'coach'], coachOf: ['team-a'] };
      const teams = [{ id: 'team-a', name: 'Vipers', active: true }];
      const setLinks = (playerIds: string[]) => {
        const profile = { displayName: 'Parent coach', parentPlayerKeys: playerIds.map((id) => `team-b::${id}`) };
        vi.mocked(loadProfileDocument).mockResolvedValue(profile);
      };
      vi.mocked(getStaffTeams).mockResolvedValue({ teams, isPartial: false });
      vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({ teams, isPartial: false });
      vi.mocked(getTeam).mockResolvedValue({ id: 'team-b', name: 'Bears', active: true });
      vi.mocked(getDoc).mockImplementation(async (ref: { path: string }) =>
        playerSnapshot(ref.path.slice(ref.path.lastIndexOf('/') + 1), { name: 'Linked child', active: true }));
      vi.mocked(getGames).mockResolvedValue([]);
      vi.mocked(getPracticeSessions).mockResolvedValue([]);
      const cacheKey = cache.getParentScheduleSummaryCacheKey(user.uid);
      const linkedIds = (schedule: { children: { playerId: string; isLinkedParentChild?: boolean }[] }) =>
        schedule.children.filter((child) => child.isLinkedParentChild).map((child) => child.playerId);

      cache.clearAppDataCache();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        await vi.mocked(loadCachedAppData).withImplementation(cache.loadCachedAppData, () =>
          vi.mocked(getCachedAppData).withImplementation(cache.getCachedAppData, () =>
            vi.mocked(invalidateCachedAppData).withImplementation(cache.invalidateCachedAppData, async () => {
              setLinks(before);
              const initial = await home.loadParentTeamsSummaryBootstrap(user);
              expect(linkedIds(initial.scheduleScope)).toEqual(before);
              await home.loadParentHomeSummary(user, { scheduleScope: initial.scheduleScope });

              vi.setSystemTime(Date.now() + 60_000);
              setLinks(after);
              const refreshed = route === 'Home'
                ? (await home.loadParentHomeSummaryBootstrap(user, { force: true })).schedule
                : await home.loadParentScheduleSummary(user, {
                    force: true, scheduleScope: await loadParentScheduleScope(user, { force: true })
                  });
              expect(linkedIds(refreshed)).toEqual(after);

              const returned = await home.loadParentTeamsSummaryBootstrap(user);
              await home.loadParentHomeSummary(user, { scheduleScope: returned.scheduleScope });
              expect(linkedIds(cache.getCachedAppData<typeof refreshed>(cacheKey)!)).toEqual(after);
              expect(linkedIds(returned.scheduleScope)).toEqual(after);
              expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
            })
          )
        );
      } finally {
        vi.useRealTimers();
        cache.clearAppDataCache();
      }
    }
  );

  it.each(['parent', 'coach'] as const)('reuses Home staff discovery on Schedule reads for a %s until expiry', async (role) => {
    const coachOf = role === 'coach' ? ['team-owned'] : [];
    const teams = coachOf.map((id) => ({ id, name: 'Vipers', active: true }));
    const user = { uid: `home-to-schedule-${role}`, email: 'staff@example.test', displayName: 'Test user', roles: [role], coachOf };
    const profile = { email: user.email, parentOf: [], coachOf };
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams, isPartial: false } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({ teams, isPartial: false });
    vi.mocked(getGames).mockResolvedValue([]);
    vi.mocked(getPracticeSessions).mockResolvedValue([]);

    try {
      const home = await loadParentSchedule(user, {
        hydrateDetails: false,
        expandStaffPlayers: false,
        previewParentChildren: true
      });
      expect(home.isPartial).not.toBe(true);
      expect(home.staffTeams).toHaveLength(teams.length);
      expect(getStaffTeams).toHaveBeenCalledTimes(1);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(now + 10_000);
      for (let read = 0; read < 2; read += 1) {
        const parentScope = await loadParentScheduleScope(user, { force: false });
        expect(parentScope.staffTeams).toEqual(home.staffTeams);
        await loadParentSchedule(user, { hydrateDetails: false, expandStaffPlayers: false, parentScope });
      }
      expect(loadProfileDocument).toHaveBeenCalledTimes(3);
      expect(getGames).toHaveBeenCalledTimes(teams.length * 3);
      expect(getStaffTeams).toHaveBeenCalledTimes(1);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);

      clock.mockReturnValue(now + 5 * 60 * 1000);
      const expired = await loadParentScheduleScope(user, { force: false });
      expect(expired.staffTeams).toEqual(home.staffTeams);
      expect(getStaffTeams).toHaveBeenCalledTimes(2);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('never caches partial scope results, recovers on a later unforced load, and preserves last complete state on partial forced refresh', async () => {
    const coachUser = { uid: 'coach-scope-partial', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-1', name: 'Vipers', active: true }],
      isPartial: false
    } as any);
    // 1st scope load: HTTP verification returns partial (2 attempts both partial) -> partial-nonempty must NOT cache.
    // 2nd unforced load: HTTP verification returns complete with expanded team-2 -> caches complete result.
    // 3rd forced load: HTTP verification returns partial -> must NOT overwrite the cached complete result.
    vi.mocked(loadManagedTeamsFromNativeCallable)
      .mockResolvedValueOnce({ teams: [{ id: 'team-1', name: 'Vipers', active: true }], isPartial: true })
      .mockResolvedValueOnce({ teams: [{ id: 'team-1', name: 'Vipers', active: true }], isPartial: true })
      .mockResolvedValueOnce({
        teams: [
          { id: 'team-1', name: 'Vipers', active: true },
          { id: 'team-2', name: 'Current', active: true }
        ],
        isPartial: false
      })
      .mockResolvedValueOnce({ teams: [{ id: 'team-1', name: 'Vipers', active: true }], isPartial: true })
      .mockResolvedValueOnce({ teams: [{ id: 'team-1', name: 'Vipers', active: true }], isPartial: true });

    const partial = await loadParentScheduleScope(coachUser);
    expect(partial.isPartial).toBe(true);
    expect(partial.staffTeamsPartial).toBe(true);
    expect(partial.staffTeams).toEqual([{ teamId: 'team-1', teamName: 'Vipers' }]);

    const recovered = await loadParentScheduleScope(coachUser);
    expect(recovered.isPartial).toBe(false);
    expect(recovered.staffTeamsPartial).toBe(false);
    expect(recovered.staffTeams).toEqual([
      { teamId: 'team-1', teamName: 'Vipers' },
      { teamId: 'team-2', teamName: 'Current' }
    ]);

    const partialForced = await loadParentScheduleScope(coachUser, { force: true });
    expect(partialForced.isPartial).toBe(true);

    // The next unforced load still sees the last complete cached scope (not the partial forced result).
    const preserved = await loadParentScheduleScope(coachUser);
    expect(preserved.staffTeams).toEqual(recovered.staffTeams);
    expect(preserved.staffTeams).toHaveLength(2);
  });

  it('caches a complete-empty scope as authoritative absence while leaving partial-empty uncached', async () => {
    const emptyUser = { uid: 'empty-scope-user', email: 'empty@example.com', roles: ['parent'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable)
      .mockResolvedValueOnce({ teams: [], isPartial: true })
      .mockResolvedValueOnce({ teams: [], isPartial: true })
      .mockResolvedValueOnce({ teams: [], isPartial: false });

    const partialEmpty = await loadParentScheduleScope(emptyUser);
    expect(partialEmpty.isPartial).toBe(true);
    expect(partialEmpty.staffTeams).toEqual([]);
    expect(partialEmpty.children).toEqual([]);

    const completeEmpty = await loadParentScheduleScope(emptyUser);
    expect(completeEmpty.isPartial).toBe(false);
    expect(completeEmpty.staffTeamsPartial).toBe(false);
    expect(completeEmpty.staffTeams).toEqual([]);
    expect(completeEmpty.children).toEqual([]);

    const cachedEmpty = await loadParentScheduleScope(emptyUser);
    expect(cachedEmpty).toEqual(completeEmpty);
    expect(loadProfileDocument).toHaveBeenCalledTimes(3);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(3);
  });

  it('reuses verified staff discovery while revalidating revoked parent access live', async () => {
    const user = { ...parentUser, parentOf: [{ teamId: 'a', playerId: 'one' }] };
    const profile = { displayName: 'Parent', parentOf: user.parentOf };
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getTeam).mockResolvedValue({ id: 'a', active: true });
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('one', { active: true, parents: [] }));
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({
      teams: [{ id: 'staff', name: 'Vipers' }], isPartial: false
    });

    const scopes = await Promise.all([loadParentScheduleScope(user), loadParentScheduleScope(user)]);
    for (const scope of scopes) {
      expect(scope.children.map((child) => child.playerId)).toEqual(['one']);
      expect(scope.staffTeams).toEqual([{ teamId: 'staff', teamName: 'Vipers' }]);
    }
    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(loadProfileDocument).toHaveBeenCalledTimes(2);
    expect(loadProfileDocument).toHaveBeenCalledWith(user.uid, { verifyParentAccess: true });
    expect(getDoc).toHaveBeenCalledTimes(2);

    const unlinked = { displayName: 'Parent', parentOf: [] };
    vi.mocked(loadProfileDocument).mockResolvedValue(unlinked);
    const revoked = await loadParentScheduleScope(user);
    expect(revoked.children).toEqual([]);
    expect(revoked.staffTeams).toEqual([{ teamId: 'staff', teamName: 'Vipers' }]);
    expect(loadProfileDocument).toHaveBeenCalledTimes(3);
    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
  });

  it('refreshes warm staff discovery when live coach links change', async () => {
    const user = { ...parentUser, roles: ['coach'] };
    vi.mocked(loadProfileDocument).mockResolvedValue({ coachOf: ['staff'] } as any);
    vi.mocked(getStaffTeams)
      .mockResolvedValueOnce({ teams: [{ id: 'staff', name: 'Vipers' }], isPartial: false })
      .mockResolvedValueOnce({ teams: [], isPartial: false });
    vi.mocked(loadManagedTeamsFromNativeCallable)
      .mockResolvedValueOnce({ teams: [{ id: 'staff', name: 'Vipers' }], isPartial: false })
      .mockResolvedValueOnce({ teams: [], isPartial: false });

    expect((await loadParentScheduleScope(user)).staffTeams).toEqual([{ teamId: 'staff', teamName: 'Vipers' }]);
    vi.mocked(loadProfileDocument).mockResolvedValue({ coachOf: [] } as any);
    expect((await loadParentScheduleScope(user)).staffTeams).toEqual([]);
    expect((await loadParentScheduleScope(user)).staffTeams).toEqual([]);
    expect(getStaffTeams).toHaveBeenCalledTimes(2);
  });

  it('starts player validation before slow staff discovery finishes', async () => {
    const profile = { displayName: 'Parent', parentPlayerKeys: ['a::one'] };
    vi.mocked(loadProfileDocument).mockResolvedValue(profile);
    vi.mocked(getTeam).mockResolvedValue({ id: 'a', active: true });
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('one', { active: true }));
    let finish!: () => void;
    vi.mocked(getStaffTeams).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ teams: [], isPartial: false });
    }));

    const scope = loadParentScheduleScope(parentUser);
    try {
      await vi.waitFor(() => expect(getDoc).toHaveBeenCalledTimes(1));
    } finally {
      finish();
      await scope;
    }
    expect((await scope).children).toHaveLength(1);
  });

  it('isolates staff requests after creation, sign-in changes and explicit refresh', async () => {
    const { clearAppDataCache, getTeamsSummaryBootstrapCacheKey } = await vi.importActual<typeof import('./appDataCache')>('./appDataCache');
    vi.mocked(loadProfileDocument).mockResolvedValue({});
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    const before = loadParentScheduleScope(parentUser);
    clearAppDataCache(getTeamsSummaryBootstrapCacheKey(parentUser.uid));
    await Promise.all([
      before,
      loadParentScheduleScope(parentUser),
      loadParentScheduleScope({ ...parentUser, roles: ['coach'] }),
      loadParentScheduleScope({ ...parentUser, uid: 'other' }),
      loadParentScheduleScope(parentUser, { force: true })
    ]);
    expect(getStaffTeams).toHaveBeenCalledTimes(5);
  });

  it('names a staff-team schedule row after the team, not a pseudo-player (#5322)', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned'] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-owned', name: 'Vipers', ownerId: 'coach-1', active: true }],
      isPartial: false
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-owned', name: 'Vipers', active: true } as any);
    vi.mocked(getGames).mockResolvedValue([{
      id: 'game-1',
      date: new Date(Date.now() + 86400000),
      opponent: 'Tigers',
      location: 'Main Gym'
    }] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);

    const schedule = await loadParentSchedule(coachUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(schedule.events).toHaveLength(1);
    expect(schedule.events[0]).toMatchObject({
      childId: 'staff-team-team-owned',
      childName: 'Vipers',
      isStaffTeamScope: true,
      isLinkedParentChild: false
    });
    expect(schedule.events[0].childName).not.toBe('Team schedule');
  });

  it('lets a cold managed-team callable finish beyond the shared schedule timeout', async () => {
    vi.useFakeTimers();
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams)
      .mockImplementationOnce(() => new Promise((resolve) => {
        setTimeout(() => resolve({
          teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
          isPartial: false
        } as any), 6000);
      }))
      .mockResolvedValue({ teams: [], isPartial: true } as any);

    try {
      const scopePromise = loadParentScheduleScope(coachUser);
      await vi.advanceTimersByTimeAsync(6000);
      const scope = await scopePromise;

      expect(getStaffTeams).toHaveBeenCalledTimes(1);
      expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
      expect(scope.staffTeamsPartial).toBe(false);
    } finally {
      vi.mocked(getStaffTeams).mockReset();
      vi.useRealTimers();
    }
  });

  it.each(['slow', 'stalled', 'missing link', 'partial'])('handles a %s staff lookup without losing coach links', async (scenario) => {
    vi.useFakeTimers();
    const user = { uid: 'coach-1', roles: ['coach'], coachOf: [] } as any;
    const team = { id: 'team-owned', name: 'Vipers', active: true };
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [team.id] } as any);
    vi.mocked(getStaffTeams).mockImplementation(() => new Promise((resolve) => {
      if (scenario !== 'stalled') setTimeout(() => resolve({ teams: [team], isPartial: false } as any), 10000);
    }));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({
        teams: scenario === 'missing link' ? [{ ...team, id: 'other' }] : [team],
        isPartial: scenario === 'partial'
      }), 400);
    }));

    try {
      const finished = vi.fn();
      const scope = loadParentScheduleScope(user).then(finished);
      await vi.advanceTimersByTimeAsync(2399);
      expect(finished).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      if (scenario === 'partial' || scenario === 'missing link') {
        expect(finished).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(20000);
      }
      expect(finished).toHaveBeenCalledWith(expect.objectContaining({
        staffTeams: expect.arrayContaining([expect.objectContaining({ teamId: team.id })])
      }));
      await scope;
    } finally {
      vi.mocked(getStaffTeams).mockReset();
      vi.useRealTimers();
    }
  });

  it('budgets a measured cold authenticated staff response within the production chooser wait', async () => {
    vi.useFakeTimers();
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockImplementation(() => new Promise(() => undefined));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({
        teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
        isPartial: false
      }), 11000);
    }));

    try {
      const scopePromise = loadParentScheduleScope(coachUser);
      await vi.advanceTimersByTimeAsync(15000);
      const scope = await scopePromise;

      expect(getStaffTeams).toHaveBeenCalledTimes(1);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledWith({ timeoutMs: 15000 });
      expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
      expect(scope.staffTeamsPartial).toBe(false);
    } finally {
      vi.mocked(getStaffTeams).mockReset();
      vi.useRealTimers();
    }
  });

  it('lets a complete HTTP hedge clear a partial cold SDK result', async () => {
    vi.useFakeTimers();
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({
        teams: [],
        isPartial: true
      } as any), 3000);
    }));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({
        teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
        isPartial: false
      }), 1000);
    }));

    try {
      const scopePromise = loadParentScheduleScope(coachUser);
      await vi.advanceTimersByTimeAsync(6000);
      const scope = await scopePromise;

      expect(getStaffTeams).toHaveBeenCalledTimes(1);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
      expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
      expect(scope.staffTeamsPartial).toBe(false);
      expect(scope.isPartial).toBe(false);
    } finally {
      vi.mocked(getStaffTeams).mockReset();
      vi.useRealTimers();
    }
  });

  it('marks parent scope partial when the authoritative staff-team read fails', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned'] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams)
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockRejectedValueOnce(new Error('network unavailable'));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockRejectedValue(new Error('authenticated HTTP unavailable'));

    const scope = await loadParentScheduleScope(coachUser);

    expect(scope.isPartial).toBe(true);
    expect(scope.staffTeamsPartial).toBe(true);
    expect(scope.staffTeams).toEqual([]);
    expect(getStaffTeams).toHaveBeenCalledTimes(2);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
  });

  it('retries partial staff discovery with coach links from the freshly loaded profile', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams)
      .mockResolvedValueOnce({ teams: [], isPartial: true } as any)
      .mockResolvedValueOnce({
        teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
        isPartial: false
      } as any);

    const scope = await loadParentScheduleScope(coachUser);

    expect(getStaffTeams).toHaveBeenNthCalledWith(1, {
      userId: 'coach-1',
      email: 'coach@example.com',
      coachTeamIds: []
    });
    expect(getStaffTeams).toHaveBeenNthCalledWith(2, {
      userId: 'coach-1',
      email: 'coach@example.com',
      coachTeamIds: ['team-owned']
    });
    expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('merges the authoritative web callable result with the authenticated HTTP projection', async () => {
    const previousFetch = globalThis.fetch;
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-owned', name: 'Vipers', ownerId: 'coach-1', active: true }],
      isPartial: false
    } as any);
    const fetchMock = vi.fn();
    (globalThis as any).fetch = fetchMock;

    try {
      const scope = await loadParentScheduleScope(coachUser);

      expect(getStaffTeams).toHaveBeenCalledTimes(1);
      expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
      expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
      expect(scope.staffTeamsPartial).toBe(false);
      expect(scope.isPartial).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  it('falls back to the authenticated HTTP callable when the web SDK callable fails', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockRejectedValueOnce(new Error('SDK callable unavailable'));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({
      teams: [{ id: 'team-owned', name: 'Vipers', ownerId: 'coach-1', active: true }],
      isPartial: false
    });

    const scope = await loadParentScheduleScope(coachUser);

    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('keeps an HTTP-authorized coach team when the initial user lacks the freshly loaded coach link', async () => {
    const staleCoachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-coached'] } as any);
    vi.mocked(getStaffTeams).mockRejectedValueOnce(new Error('SDK callable unavailable'));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({
      teams: [{ id: 'team-coached', name: 'Coach Bears', active: true }],
      isPartial: false
    });

    const scope = await loadParentScheduleScope(staleCoachUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(scope.staffTeams).toEqual([{ teamId: 'team-coached', teamName: 'Coach Bears' }]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('verifies an empty web SDK result over authenticated HTTP for a known staff account', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({
      teams: [{ id: 'team-coached', name: 'Coach Bears', active: true }],
      isPartial: false
    });

    const scope = await loadParentScheduleScope(coachUser);

    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(scope.staffTeams).toEqual([{ teamId: 'team-coached', teamName: 'Coach Bears' }]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('merges the authenticated HTTP result when a nonempty web result omits a declared coach team', async () => {
    const coachUser = {
      uid: 'coach-1',
      email: 'coach@example.com',
      roles: ['coach'],
      coachOf: ['team-direct', 'team-declared']
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [],
      coachOf: ['team-direct', 'team-declared']
    } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-direct', name: 'Direct Team', active: true }],
      isPartial: false
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({
      teams: [
        { id: 'team-direct', name: 'Direct Team', active: true },
        { id: 'team-declared', name: 'Declared Team', active: true }
      ],
      isPartial: false
    });

    const scope = await loadParentScheduleScope(coachUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(scope.staffTeams).toEqual([
      { teamId: 'team-direct', teamName: 'Direct Team' },
      { teamId: 'team-declared', teamName: 'Declared Team' }
    ]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('merges an HTTP-authorized team omitted from a nonempty web result without profile role hints', async () => {
    const staffUser = { uid: 'staff-1', email: 'staff@example.com', roles: ['staff'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-visible', name: 'Visible Team', active: true }],
      isPartial: false
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({
      teams: [
        { id: 'team-visible', name: 'Visible Team', active: true },
        { id: 'team-authoritative', name: 'Authoritative Team', active: true }
      ],
      isPartial: false
    });

    const scope = await loadParentScheduleScope(staffUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(scope.staffTeams).toEqual([
      { teamId: 'team-visible', teamName: 'Visible Team' },
      { teamId: 'team-authoritative', teamName: 'Authoritative Team' }
    ]);
    expect(scope.staffTeamsPartial).toBe(false);
  });

  it('retries a transient HTTP verification before accepting a nonempty incomplete web result', async () => {
    const staffUser = { uid: 'staff-1', email: 'staff@example.com', roles: ['staff'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-visible', name: 'Visible Team', active: true }],
      isPartial: false
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable)
      .mockRejectedValueOnce(new Error('temporary function cold start'))
      .mockResolvedValueOnce({
        teams: [
          { id: 'team-visible', name: 'Visible Team', active: true },
          { id: 'team-authoritative', name: 'Authoritative Team', active: true }
        ],
        isPartial: false
      });

    const scope = await loadParentScheduleScope(staffUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
    expect(scope.staffTeams).toEqual([
      { teamId: 'team-visible', teamName: 'Visible Team' },
      { teamId: 'team-authoritative', teamName: 'Authoritative Team' }
    ]);
    expect(scope.staffTeamsPartial).toBe(false);
  });

  it('retries an empty partial HTTP verification before returning staff scope', async () => {
    const staffUser = { uid: 'staff-1', email: 'staff@example.com', roles: ['staff'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-visible', name: 'Visible Team', active: true }],
      isPartial: false
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable)
      .mockResolvedValueOnce({ teams: [], isPartial: true })
      .mockResolvedValueOnce({
        teams: [
          { id: 'team-visible', name: 'Visible Team', active: true },
          { id: 'team-authoritative', name: 'Authoritative Team', active: true }
        ],
        isPartial: false
      });

    const scope = await loadParentScheduleScope(staffUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
    expect(scope.staffTeams).toEqual([
      { teamId: 'team-visible', teamName: 'Visible Team' },
      { teamId: 'team-authoritative', teamName: 'Authoritative Team' }
    ]);
    expect(scope.staffTeamsPartial).toBe(false);
  });

  it('unions different partial HTTP team subsets across retries', async () => {
    const staffUser = { uid: 'staff-1', email: 'staff@example.com', roles: ['staff'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-visible', name: 'Visible Team', active: true }],
      isPartial: false
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable)
      .mockResolvedValueOnce({
        teams: [{ id: 'team-first', name: 'First Partial Team', active: true }],
        isPartial: true
      })
      .mockResolvedValueOnce({
        teams: [{ id: 'team-second', name: 'Second Partial Team', active: true }],
        isPartial: true
      });

    const scope = await loadParentScheduleScope(staffUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
    expect(scope.staffTeams).toEqual([
      { teamId: 'team-visible', teamName: 'Visible Team' },
      { teamId: 'team-first', teamName: 'First Partial Team' },
      { teamId: 'team-second', teamName: 'Second Partial Team' }
    ]);
    expect(scope.staffTeamsPartial).toBe(true);
    expect(scope.isPartial).toBe(true);
  });

  it('confirms an empty web SDK result even when the account lacks staff access signals', async () => {
    const parentUser = { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({ teams: [], isPartial: false });

    const scope = await loadParentScheduleScope(parentUser);

    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
    expect(scope.staffTeams).toEqual([]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('retries partial owner and admin discovery when the profile has no coach links', async () => {
    const staffUser = { uid: 'staff-1', email: 'staff@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: [] } as any);
    vi.mocked(getStaffTeams)
      .mockResolvedValueOnce({ teams: [], isPartial: true } as any)
      .mockResolvedValueOnce({
        teams: [
          { id: 'team-owned', name: 'Owned Team', ownerId: 'staff-1', active: true },
          { id: 'team-admin', name: 'Admin Team', adminEmails: ['staff@example.com'], active: true }
        ],
        isPartial: false
      } as any);

    const scope = await loadParentScheduleScope(staffUser);

    expect(getStaffTeams).toHaveBeenCalledTimes(2);
    expect(getStaffTeams).toHaveBeenNthCalledWith(2, {
      userId: 'staff-1',
      email: 'staff@example.com',
      coachTeamIds: []
    });
    expect(scope.staffTeams).toEqual([
      { teamId: 'team-owned', teamName: 'Owned Team' },
      { teamId: 'team-admin', teamName: 'Admin Team' }
    ]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('clears the staff partial flag when a rejected discovery succeeds on retry', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: [] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams)
      .mockRejectedValueOnce(new Error('initial Firebase read unavailable'))
      .mockResolvedValueOnce({
        teams: [{ id: 'team-owned', name: 'Vipers', active: true }],
        isPartial: false
      } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockRejectedValueOnce(new Error('initial HTTP read unavailable'));

    const scope = await loadParentScheduleScope(coachUser);

    expect(getStaffTeams).toHaveBeenCalledTimes(2);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(2);
    expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    expect(scope.staffTeamsPartial).toBe(false);
    expect(scope.isPartial).toBe(false);
  });

  it('marks web staff scope partial when a coach-team document read is incomplete', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned', 'team-missing'] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: coachUser.coachOf } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-owned', name: 'Vipers', ownerId: 'coach-1', active: true }],
      isPartial: true
    } as any);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({ teams: [], isPartial: true });

    const scope = await loadParentScheduleScope(coachUser);

    expect(scope.isPartial).toBe(true);
    expect(scope.staffTeamsPartial).toBe(true);
    expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    expect(getStaffTeams).toHaveBeenCalledTimes(2);
  });

  it('keeps repeated direct schedule refreshes partial when staff discovery fails', async () => {
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned'] } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams)
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockRejectedValueOnce(new Error('network unavailable'));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockRejectedValue(new Error('authenticated HTTP unavailable'));

    const firstRefresh = await loadParentSchedule(coachUser, { hydrateDetails: false, expandStaffPlayers: false });
    const secondRefresh = await loadParentSchedule(coachUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(firstRefresh).toMatchObject({ staffTeams: [], isPartial: true });
    expect(secondRefresh).toMatchObject({ staffTeams: [], isPartial: true });
    expect(getStaffTeams).toHaveBeenCalledTimes(2);
  });

  it('preserves native staff teams when server-filtered discovery is partial', async () => {
    const previousWindow = (globalThis as any).window;
    const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'], coachOf: ['team-owned'] } as any;
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], coachOf: ['team-owned'] } as any);
    vi.mocked(getStaffTeams).mockRejectedValue(new Error('native Firebase unavailable'));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValue({
      teams: [{
        id: 'team-owned',
        name: 'Vipers',
        ownerEmail: 'former@example.com',
        ownerEmailLower: 'coach@example.com',
        active: true
      }],
      isPartial: true
    });

    try {
      const scope = await loadParentScheduleScope(coachUser);

      expect(scope.isPartial).toBe(true);
      expect(scope.staffTeamsPartial).toBe(true);
      expect(scope.staffTeams).toEqual([{ teamId: 'team-owned', teamName: 'Vipers' }]);
    } finally {
      (globalThis as any).window = previousWindow;
    }
  });
});

describe('scheduled tournament writes', () => {
  const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', ownerId: 'coach-1', adminEmails: [], admins: [] } as any);
  });

  it('keeps non-tournament scheduled game payloads on the unchanged legacy create shape', async () => {
    vi.mocked(addGame).mockResolvedValueOnce('game-1' as any);

    const createdId = await createScheduledGameForApp('team-1', {
      opponent: 'Tigers',
      startDate: new Date('2026-06-24T18:30:00.000Z'),
      endDate: new Date('2026-06-24T20:00:00.000Z'),
      location: 'Main Gym',
      arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
      isHome: true,
      notes: 'Bring dark jerseys',
      statTrackerConfigId: 'basketball-varsity',
      countsTowardSeasonRecord: true
    }, coachUser);

    expect(createdId).toBe('game-1');
    expect(buildSingleLegacyTournamentGameDocument).not.toHaveBeenCalled();
    expect(buildLegacyTournamentGameDocument).not.toHaveBeenCalled();
    expect(buildLegacyTournamentGameDocuments).not.toHaveBeenCalled();
    expect(addGame).toHaveBeenCalledTimes(1);
    expect(addGame).toHaveBeenCalledWith('team-1', {
      type: 'game',
      date: new Date('2026-06-24T18:30:00.000Z'),
      end: new Date('2026-06-24T20:00:00.000Z'),
      opponent: 'Tigers',
      title: null,
      location: 'Main Gym',
      isHome: true,
      arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
      notes: 'Bring dark jerseys',
      assignments: [],
      status: 'scheduled',
      homeScore: 0,
      awayScore: 0,
      competitionType: 'league',
      countsTowardSeasonRecord: true,
      statTrackerConfigId: 'basketball-varsity',
      opponentTeamId: null,
      opponentTeamName: null,
      opponentTeamPhoto: null,
      createdBy: 'coach-1'
    });
  });

  it('keeps the literal custom tracker ID zero in the existing create payload', async () => {
    vi.mocked(addGame).mockResolvedValueOnce('game-1');
    await createScheduledGameForApp('team-1', {
      opponent: 'Fixture opponent', startDate: new Date('2030-06-24T18:30:00.000Z'), statTrackerConfigId: '0'
    }, coachUser);
    expect(addGame).toHaveBeenCalledExactlyOnceWith('team-1', expect.objectContaining({ statTrackerConfigId: '0' }));
  });

  it('preserves a free-text game location without treating it as a venue (#5317)', async () => {
    vi.mocked(addGame).mockResolvedValueOnce('game-1');
    await createScheduledGameForApp('team-1', {
      opponent: 'Tigers',
      startDate: new Date('2026-06-24T18:30:00.000Z'),
      endDate: new Date('2026-06-24T20:00:00.000Z'),
      location: "Dad's",
      arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
      isHome: true,
      notes: '',
      statTrackerConfigId: 'basketball-varsity',
      countsTowardSeasonRecord: true
    }, coachUser);
    expect(addGame).toHaveBeenCalledWith('team-1', expect.objectContaining({ location: "Dad's" }));
  });

  it('adapts one completed tournament row into a normalized legacy game payload', () => {
    const startDate = new Date('2026-06-24T18:30:00.000Z');
    const endDate = new Date('2026-06-24T20:00:00.000Z');
    const arrivalTime = new Date('2026-06-24T18:00:00.000Z');
    const payload = buildSingleGameTournamentLegacySchedulePayload({
      opponent: '  Tigers  ',
      startDate,
      endDate,
      location: '  Main Gym  ',
      arrivalTime,
      isHome: true,
      notes: '  Bring dark jerseys  ',
      competitionType: 'league'
    }, {
      divisionName: '  10U Gold  ',
      bracketName: '  Gold Bracket  ',
      roundName: '  Semifinal  ',
      poolName: '  Pool A  '
    }, coachUser);

    const expectedBasePayload = {
      type: 'game',
      date: startDate,
      end: endDate,
      opponent: 'Tigers',
      title: null,
      location: 'Main Gym',
      isHome: true,
      arrivalTime,
      notes: 'Bring dark jerseys',
      assignments: [],
      status: 'scheduled',
      homeScore: 0,
      awayScore: 0,
      competitionType: 'tournament',
      countsTowardSeasonRecord: true,
      statTrackerConfigId: null,
      opponentTeamId: null,
      opponentTeamName: null,
      opponentTeamPhoto: null,
      createdBy: 'coach-1'
    };
    const expectedTournament = {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A'
    };

    expect(buildSingleLegacyTournamentGameDocument).toHaveBeenCalledWith([expectedBasePayload], expectedTournament);
    expect(payload).toStrictEqual({
      ...expectedBasePayload,
      competitionType: 'tournament',
      tournament: expectedTournament
    });
    expect(addGame).not.toHaveBeenCalled();
  });

  it('prevalidates every tournament row before building or writing documents', async () => {
    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Tigers',
          startDate: new Date('2026-06-24T18:30:00.000Z'),
          endDate: new Date('2026-06-24T20:00:00.000Z'),
          location: 'Main Gym',
          arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
          isHome: true,
          notes: 'Bring dark jerseys'
        },
        {
          opponent: '',
          startDate: new Date('2026-06-25T18:30:00.000Z'),
          endDate: new Date('2026-06-25T20:00:00.000Z'),
          location: 'Field 2',
          arrivalTime: new Date('2026-06-25T18:00:00.000Z'),
          isHome: false,
          notes: ''
        }
      ]
    }, coachUser)).rejects.toThrow('Games require an opponent.');

    expect(buildSingleLegacyTournamentGameDocument).not.toHaveBeenCalled();
    expect(buildLegacyTournamentGameDocuments).not.toHaveBeenCalled();
    expect(addGame).not.toHaveBeenCalled();
  });

  it('routes a single-game tournament block through the scheduled game save flow with one legacy document', async () => {
    const scheduleServiceSource = readAppSource('lib/scheduleService.ts');
    vi.mocked(addGame).mockResolvedValueOnce('game-1' as any);

    const createdIds = await createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Tigers',
          startDate: new Date('2026-06-24T18:30:00.000Z'),
          endDate: new Date('2026-06-24T20:00:00.000Z'),
          location: 'Main Gym',
          arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
          isHome: true,
          notes: 'Bring dark jerseys'
        }
      ]
    }, coachUser);

    expect(createdIds).toEqual(['game-1']);
    expect(buildSingleLegacyTournamentGameDocument).toHaveBeenCalledWith([expect.objectContaining({
      type: 'game',
      opponent: 'Tigers',
      competitionType: 'tournament'
    })], {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A'
    });
    expect(buildLegacyTournamentGameDocument).not.toHaveBeenCalled();
    expect(buildLegacyTournamentGameDocuments).not.toHaveBeenCalled();
    expect(scheduleServiceSource).toContain('createScheduledGameForApp(normalizedTeamId, games[0], user, {');
    expect(scheduleServiceSource).toContain('legacyPayload,');
    expect(addGame).toHaveBeenCalledTimes(1);
    expect(addGame).toHaveBeenCalledWith('team-1', expect.objectContaining({
      type: 'game',
      opponent: 'Tigers',
      competitionType: 'tournament',
      tournament: {
        divisionName: '10U Gold',
        bracketName: 'Gold Bracket',
        roundName: 'Semifinal',
        poolName: 'Pool A'
      }
    }));
  });

  it('builds and persists every row in a multi-game tournament block', async () => {
    vi.mocked(addGame)
      .mockResolvedValueOnce('game-1' as any)
      .mockResolvedValueOnce('game-2' as any);

    const createdIds = await createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Tigers',
          startDate: new Date('2026-06-24T18:30:00.000Z'),
          endDate: new Date('2026-06-24T20:00:00.000Z'),
          location: 'Main Gym',
          arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
          isHome: true,
          notes: 'Bring dark jerseys'
        },
        {
          opponent: 'Lions',
          startDate: new Date('2026-06-25T18:30:00.000Z'),
          endDate: new Date('2026-06-25T20:00:00.000Z'),
          location: 'Field 2',
          arrivalTime: new Date('2026-06-25T18:00:00.000Z'),
          isHome: false,
          notes: ''
        }
      ]
    }, coachUser);

    expect(createdIds).toEqual(['game-1', 'game-2']);
    expect(buildSingleLegacyTournamentGameDocument).not.toHaveBeenCalled();
    expect(buildLegacyTournamentGameDocuments).toHaveBeenCalledTimes(1);
    expect(buildLegacyTournamentGameDocuments).toHaveBeenCalledWith([
      expect.objectContaining({ opponent: 'Tigers', competitionType: 'tournament', createdBy: 'coach-1' }),
      expect.objectContaining({ opponent: 'Lions', competitionType: 'tournament', createdBy: 'coach-1' })
    ], {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A'
    });
    expect(addGame).toHaveBeenCalledTimes(2);
    expect(addGame).toHaveBeenNthCalledWith(1, 'team-1', expect.objectContaining({
      opponent: 'Tigers',
      tournament: expect.objectContaining({ bracketName: 'Gold Bracket' })
    }));
    expect(addGame).toHaveBeenNthCalledWith(2, 'team-1', expect.objectContaining({
      opponent: 'Lions',
      tournament: expect.objectContaining({ bracketName: 'Gold Bracket' })
    }));
  });

  it('reports created ids and a safe retry action when a multi-game save is partial', async () => {
    const writeError = new Error('Firestore unavailable');
    vi.mocked(addGame)
      .mockResolvedValueOnce('game-1' as any)
      .mockRejectedValueOnce(writeError);

    const save = createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Tigers',
          startDate: new Date('2026-06-24T18:30:00.000Z'),
          endDate: new Date('2026-06-24T20:00:00.000Z')
        },
        {
          opponent: 'Lions',
          startDate: new Date('2026-06-25T18:30:00.000Z'),
          endDate: new Date('2026-06-25T20:00:00.000Z')
        }
      ]
    }, coachUser);

    await expect(save).rejects.toMatchObject({
      name: 'TournamentBlockPartialSaveError',
      createdIds: ['game-1'],
      totalGames: 2,
      failedGameNumber: 2,
      cause: writeError,
      message: 'Tournament block was only partially created: 1 of 2 games were saved. Refresh Schedule before retrying to avoid duplicate games.'
    } satisfies Partial<TournamentBlockPartialSaveError>);
    expect(addGame).toHaveBeenCalledTimes(2);
  });

  it('throws an explicit error when a single-game tournament save returns no id', async () => {
    vi.mocked(addGame).mockResolvedValueOnce(undefined as any);

    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Tigers',
          startDate: new Date('2026-06-24T18:30:00.000Z'),
          endDate: new Date('2026-06-24T20:00:00.000Z'),
          location: 'Main Gym',
          arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
          isHome: true,
          notes: 'Bring dark jerseys'
        }
      ]
    }, coachUser)).rejects.toThrow('Tournament game save failed because no game id was returned.');

    expect(addGame).toHaveBeenCalledTimes(1);
  });

  it('does not fall back to REST when a native single-game tournament save resolves without an id', async () => {
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    (globalThis as any).fetch = vi.fn();
    vi.mocked(addGame).mockResolvedValueOnce(undefined as any);

    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Tigers',
          startDate: new Date('2026-06-24T18:30:00.000Z'),
          endDate: new Date('2026-06-24T20:00:00.000Z'),
          location: 'Main Gym',
          arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
          isHome: true,
          notes: 'Bring dark jerseys'
        }
      ]
    }, coachUser)).rejects.toThrow('Tournament game save failed because no game id was returned.');

    expect(addGame).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('rejects tournament blocks without required metadata or child games', async () => {
    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [{ opponent: 'Tigers', startDate: new Date('2026-06-24T18:30:00.000Z') } as any]
    }, coachUser)).rejects.toThrow('Tournament blocks require division, bracket, and round names.');

    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: []
    }, coachUser)).rejects.toThrow('Tournament blocks require at least one game.');
  });

  it('fails fast on invalid single child games before any tournament writes occur', async () => {
    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: '',
          startDate: new Date('2026-06-25T18:30:00.000Z'),
          endDate: new Date('2026-06-25T20:00:00.000Z')
        } as any
      ]
    }, coachUser)).rejects.toThrow('Games require an opponent.');

    await expect(createScheduledTournamentBlockForApp('team-1', {
      divisionName: '10U Gold',
      bracketName: 'Gold Bracket',
      roundName: 'Semifinal',
      poolName: 'Pool A',
      games: [
        {
          opponent: 'Lions',
          startDate: 'not-a-date',
          endDate: new Date('2026-06-25T20:00:00.000Z')
        } as any
      ]
    }, coachUser)).rejects.toThrow('Game start time is invalid.');

    expect(addGame).not.toHaveBeenCalled();
  });
});

describe('updateScheduledGameForApp', () => {
  const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', ownerId: 'coach-1', adminEmails: [], admins: [] } as any);
    vi.mocked(updateGame).mockResolvedValue(undefined as any);
  });

  it('invalidates the event-details cache so the game header shows the saved gym without a reload (#5311)', async () => {
    const result = await updateScheduledGameForApp('team-1', 'game-1', {
      opponent: 'Tigers',
      startDate: new Date('2026-06-24T18:30:00.000Z'),
      endDate: new Date('2026-06-24T20:00:00.000Z'),
      location: 'New Gym',
      arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
      isHome: true,
      notes: '',
      statTrackerConfigId: '',
      countsTowardSeasonRecord: true
    }, coachUser);

    expect(result).toEqual({ updated: true, eventId: 'game-1' });
    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({ location: 'New Gym' }));
    expect(invalidateCachedAppData).toHaveBeenCalledWith('app-schedule-summary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('home-secondary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1');
  });

  it.each([['cfg-100', 'cfg-100'], ['', null]])('writes tracker form value %j as %j', async (statTrackerConfigId, expected) => {
    await updateScheduledGameForApp('team-1', 'game-1', {
      opponent: 'Tigers',
      startDate: new Date('2026-06-24T18:30:00.000Z'),
      location: 'Aux Gym',
      isHome: true,
      statTrackerConfigId
    }, coachUser);

    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({ location: 'Aux Gym', statTrackerConfigId: expected }));
  });

  it('patches only game form fields when assigning then clearing on native fallback', async () => {
    vi.stubGlobal('window', { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout });
    const request = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', request);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    try {
      for (const statTrackerConfigId of ['B', '']) {
        vi.mocked(updateGame).mockRejectedValueOnce(Error('offline'));
        await updateScheduledGameForApp('team-1', 'game-1', {
          opponent: 'Tigers', startDate: new Date(2026, 5, 24), isHome: true, location: 'Gym', statTrackerConfigId
        }, coachUser);
        const [url, init] = request.mock.calls[request.mock.calls.length - 1];
        expect(new URL(url).pathname).toMatch(/documents\/teams\/team-1\/games\/game-1$/);
        expect(init.method).toBe('PATCH');
        const mask = new URL(url).searchParams.getAll('updateMask.fieldPaths');
        expect(mask).toContain('statTrackerConfigId');
        expect(mask).not.toContain('homeScore');
        expect(JSON.parse(init.body).fields.statTrackerConfigId).toEqual(statTrackerConfigId ? { stringValue: 'B' } : { nullValue: 'NULL_VALUE' });
        expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1');
      }
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps cached schedule data when the game update write fails', async () => {
    const previousWindow = globalThis.window;
    globalThis.window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as unknown as Window & typeof globalThis;
    try {
      const writeError = new Error('Game update failed');
      vi.mocked(updateGame).mockRejectedValueOnce(writeError);

      await expect(updateScheduledGameForApp('team-1', 'game-1', {
        opponent: 'Tigers',
        startDate: new Date('2026-06-24T18:30:00.000Z'),
        endDate: new Date('2026-06-24T20:00:00.000Z'),
        location: 'New Gym',
        arrivalTime: new Date('2026-06-24T18:00:00.000Z'),
        isHome: true,
        notes: '',
        statTrackerConfigId: '',
        countsTowardSeasonRecord: true
      }, coachUser)).rejects.toBe(writeError);

      expect(invalidateCachedAppData).not.toHaveBeenCalled();
    } finally {
      globalThis.window = previousWindow;
    }
  });
});

describe('scheduled practice writes', () => {
  const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', ownerId: 'coach-1', adminEmails: [], admins: [] } as any);
  });

  it('creates recurring practice payloads with the legacy recurrence shape', async () => {
    vi.mocked(addPractice).mockResolvedValue('practice-1' as any);
    const { applyPracticeRecurrenceFields: applyLegacyPracticeRecurrenceFields } = await import('../../../../js/edit-schedule-practice-payload.js');

    await createScheduledPracticeForApp('team-1', {
      title: 'Summer Skills',
      startDate: new Date('2026-06-24T18:00:00.000Z'),
      endDate: new Date('2026-06-24T19:30:00.000Z'),
      timeZone: 'America/Chicago',
      location: 'Field 3',
      notes: 'Bring pinnies',
      recurrence: {
        isRecurring: true,
        freq: 'weekly',
        interval: 1,
        byDays: ['WE'],
        endType: 'until',
        untilValue: '2026-07-29'
      }
    }, coachUser);

    const expectedPayload: Record<string, unknown> = {
      type: 'practice',
      title: 'Summer Skills',
      date: new Date('2026-06-24T18:00:00.000Z'),
      end: new Date('2026-06-24T19:30:00.000Z'),
      opponent: null,
      location: 'Field 3',
      notes: 'Bring pinnies',
      scheduleNotifications: {},
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      statTrackerConfigId: null,
      createdBy: 'coach-1'
    };
    applyLegacyPracticeRecurrenceFields({
      practiceData: expectedPayload,
      isRecurring: true,
      recurrenceConfig: {
        freq: 'weekly',
        interval: 1,
        byDays: ['WE'],
        endType: 'until',
        untilValue: '2026-07-29',
        countValue: 10
      },
      startDate: new Date('2026-06-24T18:00:00.000Z'),
      endDate: new Date('2026-06-24T19:30:00.000Z'),
      timeZone: 'America/Chicago',
      Timestamp: { fromDate: (value: Date) => value },
      deleteField: () => ({ __deleteField: true }),
      generateSeriesId: () => 'series-generated'
    });

    expect(addPractice).toHaveBeenCalledWith('team-1', expectedPayload);
  });

  it.each([true, false])('does not freeze a date in an untitled practice (recurring=%s) (#5317)', async (isRecurring) => {
    vi.mocked(addPractice).mockResolvedValue('practice-1' as any);

    await createScheduledPracticeForApp('team-1', {
      title: '',
      startDate: new Date('2026-06-24T18:00:00.000Z'),
      endDate: new Date('2026-06-24T19:30:00.000Z'),
      timeZone: 'America/Chicago',
      location: 'Field 3',
      notes: '',
      recurrence: { isRecurring, freq: 'weekly', interval: 1, byDays: ['WE'], endType: 'never', untilValue: '', countValue: 10 }
    }, coachUser);

    expect(addPractice).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(addPractice).mock.calls[0][1] as Record<string, unknown>;
    expect(payload.type).toBe('practice');
    expect(payload.title).toBe('Practice');
    expect(payload.homeScore).toBeNull();
    expect(payload.awayScore).toBeNull();
  });

  it('preserves a free-text practice location without treating it as a venue (#5317)', async () => {
    vi.mocked(addPractice).mockResolvedValue('practice-1' as any);

    await createScheduledPracticeForApp('team-1', {
      title: 'Skills',
      startDate: new Date('2026-06-24T18:00:00.000Z'),
      endDate: new Date('2026-06-24T19:30:00.000Z'),
      timeZone: 'America/Chicago',
      location: "Dad's",
      notes: '',
      recurrence: { isRecurring: false, freq: 'weekly', interval: 1, byDays: [], endType: 'never', untilValue: '', countValue: 10 }
    }, coachUser);
    expect(addPractice).toHaveBeenCalledWith('team-1', expect.objectContaining({ location: "Dad's" }));
  });

  it('writes single-occurrence practice edits as overrides', async () => {
    await updateScheduledPracticeForApp('team-1', {
      title: 'Special Session',
      startDate: new Date(2026, 5, 24, 17, 15),
      endDate: new Date(2026, 5, 24, 18, 45),
      location: 'Indoor court',
      notes: 'Film first 15 minutes'
    }, coachUser, {
      eventId: 'practice-master__2026-06-24',
      scope: 'occurrence'
    });

    expect(updateOccurrence).toHaveBeenCalledWith('team-1', 'practice-master', '2026-06-24', {
      title: 'Special Session',
      startTime: '17:15',
      endTime: '18:45',
      endDayOffset: 0,
      location: 'Indoor court',
      notes: 'Film first 15 minutes'
    });
  });

  it('quotes Firestore override paths when native occurrence updates fall back to REST', async () => {
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    (globalThis as any).fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(updateOccurrence).mockRejectedValueOnce(new Error('timed out'));

    await updateScheduledPracticeForApp('team-1', {
      title: 'Special Session',
      startDate: new Date(2026, 5, 24, 17, 15),
      endDate: new Date(2026, 5, 24, 18, 45),
      location: 'Indoor court',
      notes: 'Film first 15 minutes'
    }, coachUser, {
      eventId: 'practice-master__2026-06-24',
      scope: 'occurrence'
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(requestInit.body || '{}'));

    expect(requestUrl).toContain('updateMask.fieldPaths=overrides.%602026-06-24%60.title');
    expect(requestUrl).toContain('updateMask.fieldPaths=overrides.%602026-06-24%60.startTime');
    expect(requestInit.method).toBe('PATCH');
    expect(payload.fields.overrides.mapValue.fields['2026-06-24']).toEqual({
      mapValue: {
        fields: {
          title: { stringValue: 'Special Session' },
          startTime: { stringValue: '17:15' },
          endTime: { stringValue: '18:45' },
          endDayOffset: { integerValue: '0' },
          location: { stringValue: 'Indoor court' },
          notes: { stringValue: 'Film first 15 minutes' }
        }
      }
    });
    expect(payload.fields.updatedBy).toEqual({ stringValue: 'coach-1' });
    expect(typeof payload.fields.updatedAt.timestampValue).toBe('string');
  });

  it('persists overnight occurrence overrides with the next-day offset', async () => {
    await updateScheduledPracticeForApp('team-1', {
      title: 'Late Practice',
      startDate: new Date(2026, 5, 24, 23, 30),
      endDate: new Date(2026, 5, 25, 1, 0),
      location: 'Indoor court',
      notes: ''
    }, coachUser, {
      eventId: 'practice-master__2026-06-24',
      scope: 'occurrence'
    });

    expect(updateOccurrence).toHaveBeenCalledWith('team-1', 'practice-master', '2026-06-24', expect.objectContaining({
      startTime: '23:30',
      endTime: '01:00',
      endDayOffset: 1
    }));
  });

  it('reverts occurrence overrides without touching the series master', async () => {
    await revertScheduledPracticeOccurrenceForApp('team-1', 'practice-master__2026-06-24', coachUser);
    expect(clearOccurrenceOverride).toHaveBeenCalledWith('team-1', 'practice-master', '2026-06-24');
  });

  it('quotes Firestore override paths when native occurrence reverts fall back to REST', async () => {
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    (globalThis as any).fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(clearOccurrenceOverride).mockRejectedValueOnce(new Error('timed out'));

    await revertScheduledPracticeOccurrenceForApp('team-1', 'practice-master__2026-06-24', coachUser);

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(requestInit.body || '{}'));

    expect(requestUrl).toContain('updateMask.fieldPaths=overrides.%602026-06-24%60');
    expect(requestInit.method).toBe('PATCH');
    expect(payload).toEqual({
      fields: {
        updatedAt: { timestampValue: payload.fields.updatedAt.timestampValue },
        updatedBy: { stringValue: 'coach-1' }
      }
    });
    expect(typeof payload.fields.updatedAt.timestampValue).toBe('string');
  });

  it.each(['Weekly Practice', 'Practice'])('keeps the stored series title %s editable without baking in the original date', async (title) => {
    vi.mocked(getGame).mockResolvedValue({
      id: 'practice-master',
      type: 'practice',
      title,
      date: new Date('2026-06-17T18:00:00.000Z'),
      end: new Date('2026-06-17T19:30:00.000Z'),
      location: 'Field 2',
      notes: 'Master note',
      seriesId: 'series-1',
      isSeriesMaster: true,
      recurrence: { freq: 'weekly', interval: 1, byDays: ['WE'], count: 8 }
    } as any);

    const result = await loadScheduledPracticeSeriesForEdit('team-1', 'practice-master__2026-06-24', coachUser);

    expect(result).toMatchObject({
      eventId: 'practice-master',
      seriesId: 'series-1',
      input: {
        title,
        location: 'Field 2',
        notes: 'Master note',
        recurrence: {
          isRecurring: true,
          freq: 'weekly',
          interval: 1,
          byDays: ['WE'],
          endType: 'count',
          countValue: 8
        }
      }
    });
  });

  it('loads recurrence until dates from Firestore Timestamp values', async () => {
    vi.mocked(getGame).mockResolvedValue({
      id: 'practice-master',
      type: 'practice',
      title: 'Weekly Practice',
      date: new Date('2026-06-17T18:00:00.000Z'),
      end: new Date('2026-06-17T19:30:00.000Z'),
      location: 'Field 2',
      notes: 'Master note',
      seriesId: 'series-1',
      isSeriesMaster: true,
      recurrence: {
        freq: 'weekly',
        interval: 1,
        byDays: ['WE'],
        until: { toDate: () => new Date('2026-07-29T00:00:00.000Z') }
      }
    } as any);

    const result = await loadScheduledPracticeSeriesForEdit('team-1', 'practice-master__2026-06-24', coachUser);

    expect(result.input.recurrence).toMatchObject({
      endType: 'until',
      untilValue: '2026-07-29'
    });
  });

  it('removes recurrence fields when a series is converted back to one-off', async () => {
    await updateScheduledPracticeForApp('team-1', {
      title: 'One-off practice',
      startDate: new Date('2026-06-24T18:00:00.000Z'),
      endDate: new Date('2026-06-24T19:30:00.000Z'),
      location: 'Field 3',
      notes: 'No recurrence',
      recurrence: { isRecurring: false }
    }, coachUser, {
      eventId: 'practice-master',
      seriesId: 'series-1',
      scope: 'series'
    });

    expect(updateEvent).toHaveBeenCalledWith('team-1', 'practice-master', expect.objectContaining({
      isSeriesMaster: { __deleteField: true },
      recurrence: { __deleteField: true },
      seriesId: { __deleteField: true },
      overrides: { __deleteField: true },
      exDates: { __deleteField: true }
    }));
  });

  it('does not rewrite existing recurrence exDates and overrides on series edits', async () => {
    const today = new Date();
    today.setHours(18, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    const dayAfterTomorrow = new Date(today);
    dayAfterTomorrow.setDate(today.getDate() + 2);
    const excludedDate = tomorrow.toISOString().slice(0, 10);
    const overrideDate = dayAfterTomorrow.toISOString().slice(0, 10);

    const existingMaster = {
      id: 'practice-master',
      type: 'practice',
      title: 'Weekly Practice',
      date: new Date(today),
      end: new Date(today.getTime() + 90 * 60000),
      location: 'Field 2',
      notes: 'Master note',
      seriesId: 'series-1',
      isSeriesMaster: true,
      recurrence: { freq: 'daily', interval: 1, count: 5 },
      startTime: '18:00',
      endTime: '19:30',
      endDayOffset: 0,
      exDates: [excludedDate],
      overrides: {
        [overrideDate]: {
          title: 'Adjusted Practice',
          location: 'South Field'
        }
      }
    };
    await updateScheduledPracticeForApp('team-1', {
      title: 'Updated Practice',
      startDate: new Date(today),
      endDate: new Date(today.getTime() + 105 * 60000),
      location: 'North Field',
      notes: 'Bring water',
      recurrence: {
        isRecurring: true,
        freq: 'daily',
        interval: 1,
        byDays: [],
        endType: 'count',
        countValue: 5
      }
    }, coachUser, {
      eventId: 'practice-master',
      seriesId: 'series-1',
      scope: 'series'
    });

    expect(getGame).not.toHaveBeenCalled();

    const updateEventCalls = vi.mocked(updateEvent).mock.calls;
    const [, , payload] = updateEventCalls[updateEventCalls.length - 1] as [string, string, Record<string, unknown>];
    const { expandRecurrence: actualExpandRecurrence } = await import('../../../../js/utils.js');
    expect(payload).not.toHaveProperty('exDates');
    expect(payload).not.toHaveProperty('overrides');

    const expanded = actualExpandRecurrence({
      ...existingMaster,
      ...payload
    }, 10);

    expect(expanded.map((item: any) => item.instanceDate)).not.toContain(excludedDate);
    expect(expanded.find((item: any) => item.instanceDate === overrideDate)).toMatchObject({
      title: 'Adjusted Practice',
      location: 'South Field',
      isModified: true
    });
    expect(expanded.find((item: any) => item.instanceDate === today.toISOString().slice(0, 10))).toMatchObject({
      title: 'Updated Practice',
      location: 'North Field'
    });
  });
});

describe('parent game route resolution', () => {
  const routeUser = { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: [] };

  beforeEach(() => {
    (globalThis as any).window = globalThis as any;
    vi.clearAllMocks();
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [
        { teamId: 'team-alpha', playerId: 'child-1', playerName: 'Avery' },
        { teamId: 'team-bravo', playerId: 'child-2', playerName: 'Blake' }
      ]
    } as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      const playerId = String(ref?.path || '').split('/').pop() || '';
      return playerSnapshot(playerId, { id: playerId, name: playerId === 'child-2' ? 'Blake' : 'Avery', active: true }) as any;
    });
    vi.mocked(getGame).mockImplementation(async (teamId: string, gameId: string) => {
      if (teamId === 'team-bravo' && gameId === 'game-7') {
        return { id: 'game-7', type: 'game', date: new Date('2026-06-25T18:00:00.000Z') } as any;
      }
      return null as any;
    });
    vi.mocked(getCachedAppData).mockReturnValue(null);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(fetchAndParseCalendar).mockResolvedValue([] as any);
  });

  it('resolves a game route from the cached schedule summary before scanning teams', async () => {
    vi.mocked(getCachedAppData).mockReturnValue({
      children: [],
      events: [
        {
          id: 'game-7',
          teamId: 'team-bravo',
          type: 'game',
          childId: 'child-2'
        }
      ]
    } as any);

    const result = await resolveParentGameRoute({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, 'game-7', {
      expandStaffPlayers: false
    });

    expect(result).toEqual({
      teamId: 'team-bravo',
      eventId: 'game-7',
      childId: 'child-2',
      cachedEvent: expect.objectContaining({
        id: 'game-7',
        teamId: 'team-bravo',
        childId: 'child-2'
      })
    });
    expect(getCachedAppData).toHaveBeenCalledWith('app-schedule-summary:parent-1');
    expect(loadProfileDocument).not.toHaveBeenCalled();
    expect(getGame).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
    expect(getPracticeSessions).not.toHaveBeenCalled();
    expect(fetchAndParseCalendar).not.toHaveBeenCalled();
  });

  it('resolves a game route without loading full schedules or calendars when cache misses', async () => {
    const result = await resolveParentGameRoute({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, 'game-7', {
      expandStaffPlayers: false
    });

    expect(result).toEqual({
      teamId: 'team-bravo',
      eventId: 'game-7',
      childId: 'child-2'
    });
    expect(getGame).toHaveBeenCalledWith('team-alpha', 'game-7');
    expect(getGame).toHaveBeenCalledWith('team-bravo', 'game-7');
    expect(getGames).not.toHaveBeenCalled();
    expect(getPracticeSessions).not.toHaveBeenCalled();
    expect(fetchAndParseCalendar).not.toHaveBeenCalled();
  });

  it('resolves an opaque shared-game route through its exact bounded document path', async () => {
    const sharedGamePath = `organizations/${'o'.repeat(90)}/sharedGames/${'g'.repeat(90)}`;
    const opaqueGameId = 'sharedh_bounded-route-id';
    vi.mocked(getGame).mockImplementation(async (teamId: string, gameId: string) => {
      if (teamId === 'team-bravo' && gameId === `shared_${encodeURIComponent(sharedGamePath)}`) {
        return { id: gameId, type: 'game', date: new Date('2026-06-25T18:00:00.000Z') };
      }
      return null;
    });

    const result = await resolveParentGameRoute(
      routeUser,
      opaqueGameId,
      { expandStaffPlayers: false, targetTeamId: 'team-bravo', sharedGamePath }
    );

    expect(result).toEqual({
      teamId: 'team-bravo',
      eventId: opaqueGameId,
      childId: 'child-2'
    });
    expect(getGame).toHaveBeenCalledTimes(1);
    expect(getGame).toHaveBeenCalledWith('team-bravo', `shared_${encodeURIComponent(sharedGamePath)}`);
  });

  it('hydrates opaque shared-game details through the reversible data identity and restores the route id', async () => {
    const sharedGamePath = `organizations/${'o'.repeat(90)}/sharedGames/${'g'.repeat(90)}`;
    const opaqueGameId = 'sharedh_bounded-route-id';
    const reversibleGameId = `shared_${encodeURIComponent(sharedGamePath)}`;
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-bravo', name: 'Bravo', active: true });
    vi.mocked(getGame).mockImplementation(async (teamId: string, gameId: string) => (
      teamId === 'team-bravo' && gameId === reversibleGameId
        ? { id: gameId, type: 'game', date: new Date('2026-06-25T18:00:00.000Z') }
        : teamId === 'team-bravo' && gameId === 'source-game-1'
          ? { id: gameId, type: 'game', title: 'Colliding local game', date: new Date('2026-06-26T18:00:00.000Z') }
          : null
    ));
    vi.mocked(getMyRsvps).mockResolvedValue([]);

    const result = await loadParentScheduleEventDetail(
      routeUser,
      { teamId: 'team-bravo', eventId: opaqueGameId, sharedGamePath }
    );

    expect(result.events).toHaveLength(1);
    expect(result.events[0].id).toBe(opaqueGameId);
    expect(getMyRsvps).toHaveBeenCalledWith('team-bravo', reversibleGameId, 'parent-1', ['child-2']);
  });

  it('opens a shared notification route through the recipient team without source-team access', async () => {
    const sharedGamePath = 'organizations/org-1/sharedGames/shared-1';
    const reversibleGameId = `shared_${encodeURIComponent(sharedGamePath)}`;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [
        { teamId: 'team-bravo', playerId: 'child-2', playerName: 'Blake' }
      ]
    } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => (
      teamId === 'team-bravo'
        ? { id: 'team-bravo', name: 'Bravo', active: true }
        : null
    ) as any);
    vi.mocked(getGame).mockImplementation(async (teamId: string, gameId: string) => (
      teamId === 'team-bravo' && gameId === reversibleGameId
        ? { id: gameId, type: 'game', date: new Date('2026-06-25T18:00:00.000Z') }
        : null
    ));
    vi.mocked(getMyRsvps).mockResolvedValue([]);

    const result = await loadParentScheduleEventDetail(
      routeUser,
      { teamId: 'team-bravo', eventId: reversibleGameId, sharedGamePath }
    );

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ id: reversibleGameId, teamId: 'team-bravo' });
    expect(getGame).toHaveBeenCalledTimes(1);
    expect(getGame).toHaveBeenCalledWith('team-bravo', reversibleGameId);
    expect(getGame).not.toHaveBeenCalledWith('team-bravo', 'source-game-1');
    expect(getGame).not.toHaveBeenCalledWith('team-alpha', expect.anything());
  });
});

describe('delegated schedule event authorization', () => {
  const delegatedUser = { uid: 'helper-1', email: 'helper@example.com', roles: [] } as any;
  const scheduledGame = {
    id: 'game-1',
    type: 'game',
    date: new Date('2026-08-15T18:00:00.000Z'),
    opponent: 'Wolves',
    status: 'scheduled'
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(getGame).mockResolvedValue(scheduledGame as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
  });

  it('loads only the requested game for an exact scorekeeping projection', async () => {
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-1',
      name: 'Falcons',
      delegatedAccess: { scorekeeping: true }
    } as any);

    const result = await loadParentScheduleEventDetail(delegatedUser, {
      teamId: 'team-1',
      eventId: 'game-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(getDelegatedTeamContext).toHaveBeenCalledWith('team-1', 'game-1');
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
    expect(result.events).toEqual([
      expect.objectContaining({ id: 'game-1', teamId: 'team-1', opponent: 'Wolves' })
    ]);
  });

  it.each(['media', 'streaming'] as const)(
    'does not promote a %s-only projection to schedule access',
    async (capability) => {
      vi.mocked(getDelegatedTeamContext).mockResolvedValue({
        id: 'team-1',
        name: 'Falcons',
        delegatedAccess: { [capability]: true }
      } as any);

      await expect(loadParentScheduleEventDetail(delegatedUser, {
        teamId: 'team-1',
        eventId: 'game-1',
        hydrateDetails: false,
        expandStaffPlayers: false
      })).rejects.toThrow('You do not have permission to load this team schedule.');

      expect(getGame).not.toHaveBeenCalled();
      expect(getTeam).not.toHaveBeenCalled();
    }
  );

  it('loads a completed game for an exact selected-videographer projection', async () => {
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-1',
      name: 'Falcons',
      delegatedAccess: { videography: true, modes: { videography: 'selected' } },
      teamPermissions: { videography: { mode: 'selected', memberIds: ['helper-1'] } }
    } as any);
    vi.mocked(getGame).mockResolvedValue({
      ...scheduledGame,
      status: 'completed',
      liveStatus: 'completed',
      replayVideo: {
        provider: 'youtube',
        videoId: 'PK1HyC37doc',
        embedUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
        publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
        status: 'ready'
      }
    } as any);

    const result = await loadParentScheduleEventDetail(delegatedUser, {
      teamId: 'team-1',
      eventId: 'game-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result.events).toEqual([
      expect.objectContaining({
        id: 'game-1',
        canManageReplayVideo: true,
        isTeamStaff: false,
        status: 'completed',
        replayVideo: expect.objectContaining({ videoId: 'PK1HyC37doc' })
      })
    ]);
  });

  it('projects delegated-full replay cleanup access without broad team-admin authority', async () => {
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-1',
      name: 'Falcons',
      delegatedAccess: { full: true }
    } as any);
    vi.mocked(getGame).mockResolvedValue({
      ...scheduledGame,
      liveStatus: 'scheduled',
      replayVideoPublicUrl: 'https://example.com/legacy-replay'
    } as any);

    const result = await loadParentScheduleEventDetail(delegatedUser, {
      teamId: 'team-1',
      eventId: 'game-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result.events).toEqual([
      expect.objectContaining({
        id: 'game-1',
        status: 'scheduled',
        canManageReplayVideo: true,
        canManageReplayVideoAsFullManager: true,
        isTeamAdmin: false,
        rawReplayState: { replayVideoPublicUrl: 'https://example.com/legacy-replay' }
      })
    ]);
  });

  it('does not use delegated access for an unscoped team schedule request', async () => {
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-1',
      name: 'Falcons',
      delegatedAccess: { scorekeeping: true }
    } as any);

    await expect(loadParentSchedule(delegatedUser, {
      targetTeamId: 'team-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    })).rejects.toThrow('You do not have permission to load this team schedule.');

    expect(getDelegatedTeamContext).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
  });

  it('rejects a mismatched team projection before loading the requested game', async () => {
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-2',
      name: 'Other Team',
      delegatedAccess: { scorekeeping: true }
    } as any);

    await expect(loadParentScheduleEventDetail(delegatedUser, {
      teamId: 'team-1',
      eventId: 'game-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    })).rejects.toThrow('You do not have permission to load this team schedule.');

    expect(getGame).not.toHaveBeenCalled();
  });

  it('fails closed when the exact-game projection is revoked or terminal', async () => {
    vi.mocked(getDelegatedTeamContext).mockRejectedValue(
      Object.assign(new Error('No current delegated team access was found.'), { code: 'permission-denied' })
    );

    await expect(loadParentScheduleEventDetail(delegatedUser, {
      teamId: 'team-1',
      eventId: 'game-finished',
      hydrateDetails: false,
      expandStaffPlayers: false
    })).rejects.toThrow('You do not have permission to load this team schedule.');

    expect(getDelegatedTeamContext).toHaveBeenCalledWith('team-1', 'game-finished');
    expect(getGame).not.toHaveBeenCalled();
  });
});

describe('parent schedule detail hydration', () => {
  const user = { uid: 'parent-1', email: 'parent@example.com', roles: [] } as any;

  function buildHydrationEvent(id: string, date: Date) {
    return {
      id,
      teamId: 'team-1',
      teamName: 'Bears',
      type: 'game',
      date,
      location: 'Main Gym',
      childId: 'player-1',
      childName: 'Avery',
      isDbGame: true,
      isCancelled: false,
      assignments: [],
      openAssignmentCount: 0,
      availabilityPreferences: {},
      myRsvp: 'not_responded',
      myRsvpNote: null,
      rsvpSummary: null,
      rideshareSummary: null,
      availabilityNotes: []
    } as any;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadCachedAppData).mockImplementation((_key: string, loader: () => Promise<unknown>) => loader());
    vi.mocked(getRsvpSummaries).mockResolvedValue(new Map() as any);
    vi.mocked(getMyRsvps).mockResolvedValue([
      { id: 'parent-1__player-1', userId: 'parent-1', playerId: 'player-1', response: 'going' }
    ] as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (String(ref?.path || '').endsWith('/rsvpNotes/parent-1__player-1')) {
        return playerSnapshot('parent-1__player-1', {
          userId: 'parent-1',
          playerIds: ['player-1'],
          note: 'Will be there.'
        }) as any;
      }
      return playerSnapshot('', null) as any;
    });
    vi.mocked(listRideOffersForEvent).mockResolvedValue([] as any);
    vi.mocked(getAssignmentClaims).mockResolvedValue({} as any);
    vi.mocked(mergeAssignmentsWithClaims).mockImplementation((assignments: any[]) => assignments);
  });

  it('eagerly hydrates only near-term Home events without preloading duplicate RSVP summaries', async () => {
    const nearEvent = buildHydrationEvent('near-game', new Date(Date.now() + 24 * 60 * 60 * 1000));
    const futureEvent = buildHydrationEvent('future-game', new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));

    await hydrateParentScheduleDetails({ children: [], events: [nearEvent, futureEvent] }, user);

    expect(getRsvpSummaries).not.toHaveBeenCalled();
    expect(getMyRsvps).toHaveBeenCalledWith('team-1', 'near-game', 'parent-1', ['player-1']);
    expect(getMyRsvps).not.toHaveBeenCalledWith('team-1', 'future-game', 'parent-1', ['player-1']);
    expect(getRsvps).not.toHaveBeenCalled();
    expect(nearEvent.myRsvp).toBe('going');
    expect(nearEvent.myRsvpNote).toBe('Will be there.');
    expect(nearEvent.myRsvpNoteHydrated).toBe(true);
    expect(nearEvent.rsvpSummary).toEqual({
      going: 1,
      maybe: 0,
      notGoing: 0,
      notResponded: 0,
      total: 1
    });
    expect(futureEvent.myRsvp).toBe('not_responded');
  });

  it('hydrates a surviving child RSVP and note ahead of a newer-clock family document', async () => {
    vi.mocked(getMyRsvps).mockResolvedValue([
      {
        id: 'parent-1',
        userId: 'parent-1',
        playerIds: ['player-1', 'player-2'],
        playerId: null,
        response: 'going',
        respondedAt: '2026-03-01T10:05:00Z'
      },
      {
        id: 'parent-1__player-1',
        userId: 'parent-1',
        playerIds: ['player-1'],
        playerId: 'player-1',
        response: 'not_going',
        respondedAt: '2026-03-01T10:00:00Z'
      }
    ] as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      const path = String(ref?.path || '');
      if (path.endsWith('/rsvpNotes/parent-1')) {
        return playerSnapshot('parent-1', {
          userId: 'parent-1',
          playerIds: ['player-1', 'player-2'],
          note: 'Family note',
          respondedAt: '2026-03-01T10:05:00Z'
        }) as any;
      }
      if (path.endsWith('/rsvpNotes/parent-1__player-1')) {
        return playerSnapshot('parent-1__player-1', {
          userId: 'parent-1',
          playerIds: ['player-1'],
          note: 'Child correction',
          respondedAt: '2026-03-01T10:00:00Z'
        }) as any;
      }
      return playerSnapshot('', null) as any;
    });
    const nearEvent = buildHydrationEvent('near-game', new Date(Date.now() + 24 * 60 * 60 * 1000));

    await hydrateParentScheduleDetails({ children: [], events: [nearEvent] }, user);

    expect(nearEvent.myRsvp).toBe('not_going');
    expect(nearEvent.myRsvpNote).toBe('Child correction');
  });

  it('reconciles sticky session state after a complete detail hydration', async () => {
    const localEvent = buildHydrationEvent('server-newer-game', new Date(Date.now() + 24 * 60 * 60 * 1000));
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(null as any);

    await submitParentScheduleRsvp(localEvent, user, 'maybe', 'Local note');

    const serverEvent = buildHydrationEvent('server-newer-game', localEvent.date);
    await hydrateParentScheduleDetails({ children: [], events: [serverEvent] }, user);

    expect(serverEvent.myRsvp).toBe('going');
    expect(serverEvent.myRsvpNote).toBe('Will be there.');

    vi.mocked(getDoc).mockRejectedValue(new Error('offline after hydration'));
    await hydrateParentScheduleRsvps({ children: [], events: [serverEvent] }, user);

    expect(serverEvent.myRsvp).toBe('going');
    expect(serverEvent.myRsvpNote).toBe('Will be there.');
  });

  it('reconciles a fresh detail response when its private note read fails', async () => {
    const localEvent = buildHydrationEvent('partial-detail-game', new Date(Date.now() + 24 * 60 * 60 * 1000));
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(null as any);

    await submitParentScheduleRsvp(localEvent, user, 'maybe', 'Local note');
    vi.mocked(getDoc).mockRejectedValue(new Error('private RSVP note unavailable'));

    const serverEvent = buildHydrationEvent('partial-detail-game', localEvent.date);
    await hydrateParentScheduleDetails({ children: [], events: [serverEvent] }, user);

    expect(serverEvent.myRsvp).toBe('going');
    expect(serverEvent.myRsvpNote).toBe('Local note');
    expect(serverEvent.myRsvpNoteHydrated).toBe(true);
  });

  it('refreshes cached open assignment counts after assignment claim hydration', async () => {
    const nearEvent = buildHydrationEvent('near-game', new Date(Date.now() + 24 * 60 * 60 * 1000));
    nearEvent.assignments = [{ role: 'Scoreboard', claimable: true, value: '' }];
    nearEvent.openAssignmentCount = 1;
    const claimedAssignments = [{ role: 'Scoreboard', claimable: true, value: '', claim: { claimedByUserId: 'parent-2' } }];
    vi.mocked(getAssignmentClaims).mockResolvedValue({ scoreboard: { claimedByUserId: 'parent-2' } } as any);
    vi.mocked(mergeAssignmentsWithClaims).mockReturnValue(claimedAssignments as any);

    await hydrateParentScheduleDetails({ children: [], events: [nearEvent] }, user);

    expect(mergeAssignmentsWithClaims).toHaveBeenCalledWith(
      [{ role: 'Scoreboard', claimable: true, value: '' }],
      { scoreboard: { claimedByUserId: 'parent-2' } }
    );
    expect(nearEvent.assignments).toBe(claimedAssignments);
    expect(nearEvent.openAssignmentCount).toBe(0);
  });

  it('preserves denormalized RSVP summaries without preloading duplicate summaries', async () => {
    const nearEvent = buildHydrationEvent('near-game', new Date(Date.now() + 24 * 60 * 60 * 1000));
    nearEvent.rsvpSummary = {
      going: 8,
      maybe: 1,
      notGoing: 2,
      notResponded: 3,
      total: 14
    };

    await hydrateParentScheduleDetails({ children: [], events: [nearEvent] }, user);

    expect(getRsvpSummaries).not.toHaveBeenCalled();
    expect(getMyRsvps).toHaveBeenCalledWith('team-1', 'near-game', 'parent-1', ['player-1']);
    expect(getRsvps).not.toHaveBeenCalled();
    expect(nearEvent.rsvpSummary).toEqual({
      going: 8,
      maybe: 1,
      notGoing: 2,
      notResponded: 3,
      total: 14
    });
  });

  it('reuses cached per-event hydration details across repeated Home hydration passes', async () => {
    const cached = new Map<string, Promise<unknown>>();
    vi.mocked(loadCachedAppData).mockImplementation((key: string, loader: () => Promise<unknown>) => {
      if (!cached.has(key)) {
        cached.set(key, loader());
      }
      return cached.get(key) as Promise<unknown>;
    });

    await hydrateParentScheduleDetails({
      children: [],
      events: [buildHydrationEvent('game-1', new Date(Date.now() + 24 * 60 * 60 * 1000))]
    }, user);
    await hydrateParentScheduleDetails({
      children: [],
      events: [buildHydrationEvent('game-1', new Date(Date.now() + 24 * 60 * 60 * 1000))]
    }, user);

    expect(loadCachedAppData).toHaveBeenCalledWith(
      'event-details:team-1:game-1:own:parent-1:player-1',
      expect.any(Function),
      expect.objectContaining({ persist: false, ttlMs: 30000 })
    );
    expect(getMyRsvps).toHaveBeenCalledTimes(1);
    expect(getRsvps).not.toHaveBeenCalled();
    expect(listRideOffersForEvent).toHaveBeenCalledTimes(1);
    expect(getAssignmentClaims).toHaveBeenCalledTimes(1);
  });

  it('rejects a parent detail load when its critical RSVP read fails', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Avery', teamName: 'Bears' }]
    } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getGame).mockResolvedValue({
      id: 'game-1',
      type: 'game',
      date: new Date('2026-08-15T18:00:00.000Z'),
      opponent: 'Wolves'
    } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { id: 'player-1', name: 'Avery', active: true }) as any);
    vi.mocked(getMyRsvps).mockRejectedValue(new Error('parent RSVP read failed'));

    await expect(loadParentScheduleEventDetail(user, { teamId: 'team-1', eventId: 'game-1' }))
      .rejects.toThrow('parent RSVP read failed');
    expect(listRideOffersForEvent).not.toHaveBeenCalled();
    expect(getAssignmentClaims).not.toHaveBeenCalled();
  });

  it('rejects a staff detail load when its critical RSVP read fails', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [] } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({
      teams: [{ id: 'team-1', name: 'Bears', ownerId: 'parent-1', active: true }],
      isPartial: false
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'parent-1', active: true } as any);
    vi.mocked(getGame).mockResolvedValue({
      id: 'game-1',
      type: 'game',
      date: new Date('2026-08-15T18:00:00.000Z'),
      opponent: 'Wolves'
    } as any);
    vi.mocked(getRsvps).mockRejectedValue(new Error('staff RSVP read failed'));

    await expect(loadParentScheduleEventDetail(user, { teamId: 'team-1', eventId: 'game-1' }))
      .rejects.toThrow('staff RSVP read failed');
    expect(listRideOffersForEvent).not.toHaveBeenCalled();
    expect(getAssignmentClaims).not.toHaveBeenCalled();
  });

  it('keeps optional reads off the detail critical path and shares their in-flight requests', async () => {
    const cached = new Map<string, Promise<unknown>>();
    vi.mocked(loadCachedAppData).mockImplementation((key: string, loader: () => Promise<unknown>) => {
      if (!cached.has(key)) cached.set(key, loader());
      return cached.get(key) as Promise<unknown>;
    });
    let resolveOffers!: (value: any[]) => void;
    let resolveClaims!: (value: Record<string, unknown>) => void;
    vi.mocked(listRideOffersForEvent).mockReturnValue(new Promise((resolve) => { resolveOffers = resolve; }) as any);
    vi.mocked(getAssignmentClaims).mockReturnValue(new Promise((resolve) => { resolveClaims = resolve; }) as any);
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Avery', teamName: 'Bears' }]
    } as any);
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getGame).mockResolvedValue({
      id: 'game-1',
      type: 'game',
      date: new Date('2026-08-15T18:00:00.000Z'),
      opponent: 'Wolves',
      assignments: [{ role: 'Scoreboard', claimable: true, value: '' }]
    } as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      const path = String(ref?.path || '');
      if (path.endsWith('/players/player-1')) {
        return playerSnapshot('player-1', { id: 'player-1', name: 'Avery', active: true }) as any;
      }
      if (path.endsWith('/rsvpNotes/parent-1__player-1')) {
        return playerSnapshot('parent-1__player-1', { note: 'Will be there.' }) as any;
      }
      return playerSnapshot('', null) as any;
    });

    const detail = await loadParentScheduleEventDetail(user, { teamId: 'team-1', eventId: 'game-1' });

    expect(detail.events[0]).toMatchObject({ myRsvp: 'going', myRsvpNote: 'Will be there.' });
    expect(listRideOffersForEvent).not.toHaveBeenCalled();
    expect(getAssignmentClaims).not.toHaveBeenCalled();

    const optionalHydration = hydrateParentScheduleEventOptionalDetails(detail);
    const rideshareLoad = loadParentScheduleRideOffers(detail.events[0]);
    const assignmentsLoad = loadParentScheduleAssignments(detail.events[0]);

    expect(listRideOffersForEvent).toHaveBeenCalledTimes(1);
    expect(getAssignmentClaims).toHaveBeenCalledTimes(1);

    resolveOffers([{ id: 'offer-1', seatCapacity: 3, seatCountConfirmed: 1, requests: [] }]);
    await expect(rideshareLoad).resolves.toEqual([expect.objectContaining({ id: 'offer-1' })]);
    resolveClaims({ scoreboard: { claimedByUserId: 'parent-2' } });
    await expect(assignmentsLoad).resolves.toEqual(expect.any(Array));
    const hydratedDetail = await optionalHydration;

    expect(listRideOffersForEvent).toHaveBeenCalledTimes(1);
    expect(getAssignmentClaims).toHaveBeenCalledTimes(1);
    expect(hydratedDetail).not.toBe(detail);
    expect(hydratedDetail.events[0]).not.toBe(detail.events[0]);
    expect(hydratedDetail.events[0]).toMatchObject({
      assignmentClaimsHydrated: true
    });
    expect(detail.events[0].assignmentClaimsHydrated).not.toBe(true);
  });
});

describe('official assignments app service', () => {
  const user = { uid: 'official-user', email: 'REF@Example.com', displayName: 'Riley Ref', roles: [] } as any;
  const futureDate = new Date(Date.now() + 86400000).toISOString();
  const pastDate = new Date(Date.now() - 86400000).toISOString();

  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    vi.mocked(getNativeAuthIdToken).mockRejectedValue(new Error('HTTP projection unavailable in browser fallback tests'));
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentTeamIds: ['team-alpha'], phone: '(555) 123-4567' } as any);
    vi.mocked(getOfficialLinkedTeamIds).mockResolvedValue({ teamIds: ['team-alpha'], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-alpha', name: 'Alpha FC', ownerId: 'coach-1', adminEmails: [] } as any);
    vi.mocked(getGames).mockResolvedValue([
      {
        id: 'game-assigned',
        date: futureDate,
        opponent: 'Tigers',
        location: 'Field 2',
        officiatingSelfAssignmentEnabled: true,
        officiatingSlots: [
          { id: 'center', position: 'Center Referee', officialEmail: 'ref@example.com', status: 'pending' },
          { id: 'line', position: 'Line Judge', status: 'open' }
        ]
      },
      {
        id: 'game-past',
        date: pastDate,
        liveStatus: 'live',
        opponent: 'Past',
        location: 'Old Field',
        officiatingSlots: [{ id: 'past', position: 'Center Referee', officialEmail: 'ref@example.com', status: 'pending' }]
      },
      {
        id: 'game-cancelled',
        date: futureDate,
        status: 'cancelled',
        opponent: 'Cancelled',
        location: 'Field 9',
        officiatingSlots: [{ id: 'cancelled', position: 'Center Referee', officialEmail: 'ref@example.com', status: 'pending' }]
      }
    ] as any);
  });

  afterEach(() => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
  });

  it('loads upcoming assigned and eligible open slots from linked official teams', async () => {
    const result = await loadOfficialAssignments(user);

    expect(result.hasAccess).toBe(true);
    expect(result.teamIds).toEqual(['team-alpha']);
    expect(result.assignments).toEqual([
      expect.objectContaining({
        kind: 'assigned',
        teamId: 'team-alpha',
        teamName: 'Alpha FC',
        gameId: 'game-assigned',
        slotId: 'center',
        position: 'Center Referee',
        status: 'pending',
        opponent: 'Tigers',
        location: 'Field 2',
        canClaim: false
      }),
      expect.objectContaining({
        kind: 'open',
        teamId: 'team-alpha',
        gameId: 'game-assigned',
        slotId: 'line',
        position: 'Line Judge',
        status: 'open',
        canClaim: true
      })
    ]);
    expect(result.assignments.map((item) => item.gameId)).not.toContain('game-past');
    expect(result.assignments.map((item) => item.gameId)).not.toContain('game-cancelled');
    // Regression for #3420: the officials load must bound the game read by date instead
    // of scanning the full games collection. The start date is a small look-behind so
    // same-day / in-progress games stay in range.
    expect(getGames).toHaveBeenCalledWith('team-alpha', { startDate: expect.any(Date) });
    const [, range] = vi.mocked(getGames).mock.calls[0] as [string, { startDate: Date }];
    expect(range.startDate).toBeInstanceOf(Date);
    expect(range.startDate.getTime()).toBeLessThanOrEqual(Date.now());
    expect(range.startDate.getTime()).toBeGreaterThan(Date.now() - 48 * 60 * 60 * 1000);
  });

  it('keeps recently started assigned and open slots visible while the game is in progress', async () => {
    const recentStartDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    vi.mocked(getGames).mockResolvedValue([{
      id: 'game-in-progress',
      date: recentStartDate,
      opponent: 'Tigers',
      officiatingSelfAssignmentEnabled: true,
      officiatingSlots: [
        { id: 'center', officialEmail: 'ref@example.com', status: 'accepted' },
        { id: 'line', status: 'open' }
      ]
    }] as any);

    const result = await loadOfficialAssignments(user);

    expect(result.assignments.map(({ kind, gameId, slotId }) => ({ kind, gameId, slotId }))).toEqual([
      { kind: 'assigned', gameId: 'game-in-progress', slotId: 'center' },
      { kind: 'open', gameId: 'game-in-progress', slotId: 'line' }
    ]);
  });

  it('loads native linked-team assignments from the authenticated bounded callable projection', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 200,
      data: {
        result: {
          teamIds: ['team-alpha'],
          teamCount: 1,
          isPartial: false,
          assignmentsComplete: true,
          teams: [{ id: 'team-alpha', name: 'Alpha FC' }],
          assignments: [{
            kind: 'assigned',
            teamId: 'team-alpha',
            teamName: 'Alpha FC',
            gameId: 'game-assigned',
            slotId: 'center',
            position: 'Center Referee',
            status: 'pending',
            opponent: 'Tigers',
            location: 'Field 2',
            date: futureDate,
            canClaim: false,
            scheduleReviewRequired: false
          }]
        }
      },
      headers: {},
      url: ''
    });

    const result = await loadOfficialAssignments(user);

    expect(result).toEqual({
      hasAccess: true,
      teamIds: ['team-alpha'],
      teamCount: 1,
      isPartial: false,
      assignments: [{
        kind: 'assigned',
        teamId: 'team-alpha',
        teamName: 'Alpha FC',
        gameId: 'game-assigned',
        slotId: 'center',
        position: 'Center Referee',
        status: 'pending',
        opponent: 'Tigers',
        location: 'Field 2',
        date: new Date(futureDate),
        canClaim: false,
        scheduleReviewRequired: false
      }]
    });
    expect(capacitorCoreMock.httpPost).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining('listOfficialLinkedTeamIds'),
      data: { data: { includeAssignments: true } },
      headers: expect.objectContaining({ Authorization: 'Bearer native-token' })
    }));
    expect(getOfficialLinkedTeamIds).not.toHaveBeenCalled();
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps cold native official discovery separate from the shorter staff discovery timeout', async () => {
    vi.useFakeTimers();
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    capacitorCoreMock.httpPost.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({
        status: 200,
        data: {
          result: {
            teamIds: ['team-alpha'],
            isPartial: false,
            assignments: [],
            assignmentsComplete: false
          }
        },
        headers: {},
        url: ''
      }), 8000);
    }));

    try {
      const accessPromise = loadOfficialAssignmentsAccess(user);
      await vi.advanceTimersByTimeAsync(8000);

      await expect(accessPromise).resolves.toEqual({
        hasAccess: true,
        teamIds: ['team-alpha'],
        teamCount: 1,
        isPartial: false
      });
      expect(capacitorCoreMock.httpPost).toHaveBeenCalledWith(expect.objectContaining({
        connectTimeout: 12000,
        readTimeout: 12000
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads web linked-team assignments from the authenticated bounded HTTP projection', async () => {
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('web-token');
    const sharedGamePath = 'tournaments/tournament-1/sharedGames/shared-assigned';
    const gameId = `shared_${encodeURIComponent(sharedGamePath)}`;
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 200,
      data: {
        result: {
          teamIds: ['team-alpha'],
          teamCount: 1,
          isPartial: false,
          assignmentsComplete: true,
          teams: [{ id: 'team-alpha', name: 'Alpha FC' }],
          assignments: [{
            kind: 'assigned',
            teamId: 'team-alpha',
            teamName: 'Alpha FC',
            gameId,
            sharedGamePath,
            slotId: 'center',
            position: 'Center Referee',
            status: 'pending',
            opponent: 'Tigers',
            location: 'Field 2',
            date: futureDate,
            canClaim: false,
            scheduleReviewRequired: false
          }]
        }
      },
      headers: {},
      url: ''
    });

    const result = await loadOfficialAssignments(user, { teamId: 'team-alpha' });

    expect(result).toEqual(expect.objectContaining({
      hasAccess: true,
      teamIds: ['team-alpha'],
      isPartial: false,
      assignments: [expect.objectContaining({ gameId, sharedGamePath, slotId: 'center' })]
    }));
    expect(capacitorCoreMock.httpPost).toHaveBeenCalledWith(expect.objectContaining({
      data: { data: { includeAssignments: true, requestedTeamId: 'team-alpha' } },
      headers: expect.objectContaining({ Authorization: 'Bearer web-token' })
    }));
    expect(getOfficialLinkedTeamIds).not.toHaveBeenCalled();
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();

    const [item] = result.assignments;
    await respondToOfficialAssignmentItem(item, 'accepted');
    await respondToOfficialAssignmentItem(item, 'declined');
    await claimOfficialAssignmentItem({ ...item, kind: 'open', canClaim: true }, user);

    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(1,
      'respondToOfficiatingAssignment',
      { teamId: 'team-alpha', gameId, sharedGamePath, slotId: 'center', status: 'accepted' },
      { errorLabel: 'Officiating response' }
    );
    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(2,
      'respondToOfficiatingAssignment',
      { teamId: 'team-alpha', gameId, sharedGamePath, slotId: 'center', status: 'declined' },
      { errorLabel: 'Officiating response' }
    );
    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(3,
      'claimOpenOfficiatingSlot',
      { teamId: 'team-alpha', gameId, sharedGamePath, slotId: 'center' },
      { errorLabel: 'Officiating claim' }
    );
    expect(respondToOfficiatingAssignment).not.toHaveBeenCalled();
    expect(claimOpenOfficiatingSlot).not.toHaveBeenCalled();
  });

  it('loads a requested native team and its shared assignments only from the complete callable projection', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    const sharedGamePath = 'tournaments/tournament-1/sharedGames/shared-requested';
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 200,
      data: {
        result: {
          teamIds: ['team-requested'],
          teamCount: 1,
          isPartial: false,
          assignmentsComplete: true,
          teams: [{ id: 'team-requested', name: 'Requested FC' }],
          assignments: [{
            kind: 'open',
            teamId: 'team-requested',
            teamName: 'Requested FC',
            gameId: `shared_${encodeURIComponent(sharedGamePath)}`,
            sharedGamePath,
            slotId: 'line',
            position: 'Line Judge',
            status: 'open',
            opponent: 'Visitors',
            location: 'Field 3',
            date: futureDate,
            canClaim: true,
            scheduleReviewRequired: false
          }]
        }
      },
      headers: {},
      url: ''
    });

    const result = await loadOfficialAssignments(user, { teamId: 'team-requested' });

    expect(result).toEqual(expect.objectContaining({
      hasAccess: true,
      teamIds: ['team-requested'],
      teamCount: 1,
      isPartial: false,
      assignments: [expect.objectContaining({ sharedGamePath, slotId: 'line' })]
    }));
    expect(capacitorCoreMock.httpPost).toHaveBeenCalledWith(expect.objectContaining({
      data: { data: { includeAssignments: true, requestedTeamId: 'team-requested' } }
    }));
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
  });

  it('marks a verified linked-team result partial when its games cannot load', async () => {
    vi.mocked(getGames).mockRejectedValue(new Error('Schedule unavailable.'));

    const result = await loadOfficialAssignments(user);

    expect(result).toEqual({
      hasAccess: true,
      teamIds: ['team-alpha'],
      teamCount: 1,
      isPartial: true,
      assignments: []
    });
  });

  it('preserves known assignments but marks them partial when linked-team details cannot load', async () => {
    vi.mocked(getTeam).mockRejectedValue(new Error('Team unavailable.'));

    const result = await loadOfficialAssignments(user);

    expect(result.hasAccess).toBe(true);
    expect(result.isPartial).toBe(true);
    expect(result.assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'assigned', gameId: 'game-assigned', teamName: 'Team' })
    ]));
  });

  it('rejects an incomplete empty requested-team read instead of proving no access', async () => {
    vi.mocked(getOfficialLinkedTeamIds).mockResolvedValue({ teamIds: [], isPartial: false });
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentTeamIds: [] } as any);
    vi.mocked(getTeam).mockRejectedValue(new Error('Team unavailable.'));
    vi.mocked(getGames).mockResolvedValue([]);

    await expect(loadOfficialAssignments(user, { teamId: 'team-alpha' }))
      .rejects.toThrow('Official assignment details could not be completely loaded. Try again.');
  });

  it('fails closed when native official discovery is unavailable despite an ordinary parent schedule link', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(getOfficialLinkedTeamIds).mockRejectedValue(new Error('Official callable is unavailable.'));
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-alpha', playerId: 'player-alpha', teamName: 'Alpha FC' }],
      parentTeamIds: ['team-alpha']
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-alpha', name: 'Alpha FC', active: true } as any);
    mocks.getDoc.mockResolvedValue(playerSnapshot('player-alpha', { name: 'Avery Ace', active: true }) as any);
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 404,
      data: { error: { message: 'Function not found.' } },
      headers: {},
      url: ''
    });

    await expect(loadOfficialAssignmentsAccess(user)).rejects.toThrow('Function not found.');
    expect(capacitorCoreMock.httpPost).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining('listOfficialLinkedTeamIds'),
      data: { data: { includeAssignments: false } }
    }));
    expect(getStaffTeams).not.toHaveBeenCalled();
    expect(getTeam).not.toHaveBeenCalled();
  });

  it('rejects a native partial-empty schedule fallback when official discovery is unavailable', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(getOfficialLinkedTeamIds).mockRejectedValue(new Error('Official callable is unavailable.'));
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [], isPartial: false } as any);
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: [], parentTeamIds: [] } as any);
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 404,
      data: { error: { message: 'Function not found.' } },
      headers: {},
      url: ''
    });

    await expect(loadOfficialAssignmentsAccess(user)).rejects.toThrow('Function not found.');
  });

  it('hides officials access when no official link matches the signed-in user', async () => {
    vi.mocked(getOfficialLinkedTeamIds).mockResolvedValue({ teamIds: [], isPartial: false });

    const result = await loadOfficialAssignments(user);

    expect(result).toEqual({ hasAccess: false, teamIds: [], teamCount: 0, isPartial: false, assignments: [] });
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
  });

  it('surfaces discovery failure instead of treating a partial-empty result as no official access', async () => {
    vi.mocked(getOfficialLinkedTeamIds).mockRejectedValue(new Error('Official team access could not be verified.'));

    await expect(loadOfficialAssignments(user)).rejects.toThrow('Official team access could not be verified.');
    expect(getTeam).not.toHaveBeenCalled();
    expect(getGames).not.toHaveBeenCalled();
  });

  it('loads assigned slots for a requested team when official directory queries are denied', async () => {
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentTeamIds: [], phone: '(555) 123-4567' } as any);
    vi.mocked(getOfficialLinkedTeamIds).mockRejectedValue(new Error('Official team access could not be verified.'));

    const result = await loadOfficialAssignments(user, { teamId: 'team-alpha' });

    expect(result.hasAccess).toBe(true);
    expect(result.isPartial).toBe(true);
    expect(result.teamIds).toEqual(['team-alpha']);
    expect(result.assignments).toEqual([
      expect.objectContaining({
        kind: 'assigned',
        teamId: 'team-alpha',
        gameId: 'game-assigned',
        slotId: 'center',
        position: 'Center Referee',
        canClaim: false
      })
    ]);
    expect(result.assignments.map((item) => item.kind)).toEqual(['assigned']);
    expect(getTeam).toHaveBeenCalledWith('team-alpha', { includeInactive: true });
    expect(getGames).toHaveBeenCalledWith('team-alpha', { startDate: expect.any(Date) });
  });

  it('allows an eligible team participant to view requested-team open slots without an official directory link', async () => {
    vi.mocked(getOfficialLinkedTeamIds).mockResolvedValue({ teamIds: [], isPartial: false });
    vi.mocked(getTeam).mockResolvedValue(null as any);
    vi.mocked(getGames).mockResolvedValue([
      {
        id: 'game-open',
        date: futureDate,
        opponent: 'Falcons',
        location: 'Field 4',
        officiatingSelfAssignmentEnabled: true,
        officiatingSlots: [
          { id: 'line', position: 'Line Judge', status: 'open' }
        ]
      }
    ] as any);

    const result = await loadOfficialAssignments(user, { teamId: 'team-alpha' });

    expect(result.hasAccess).toBe(true);
    expect(result.teamIds).toEqual(['team-alpha']);
    expect(result.assignments).toEqual([
      expect.objectContaining({
        kind: 'open',
        teamId: 'team-alpha',
        gameId: 'game-open',
        slotId: 'line',
        canClaim: true
      })
    ]);
    expect(getTeam).toHaveBeenCalledWith('team-alpha', { includeInactive: true });
  });

  it('delegates accept, decline, and claim writes to legacy officiating actions', async () => {
    const item = {
      kind: 'assigned',
      teamId: 'team-alpha',
      teamName: 'Alpha FC',
      gameId: 'game-assigned',
      slotId: 'center',
      position: 'Center Referee',
      status: 'pending',
      opponent: 'Tigers',
      location: 'Field 2',
      date: new Date(futureDate),
      canClaim: false,
      scheduleReviewRequired: false
    } as any;

    await respondToOfficialAssignmentItem(item, 'accepted');
    await respondToOfficialAssignmentItem(item, 'declined');
    await claimOfficialAssignmentItem({ ...item, kind: 'open', slotId: 'line', canClaim: true }, user);

    expect(respondToOfficiatingAssignment).toHaveBeenNthCalledWith(1, 'team-alpha', 'game-assigned', 'center', 'accepted');
    expect(respondToOfficiatingAssignment).toHaveBeenNthCalledWith(2, 'team-alpha', 'game-assigned', 'center', 'declined');
    expect(claimOpenOfficiatingSlot).toHaveBeenCalledWith('team-alpha', 'game-assigned', 'line', user);
  });

  it('routes native accept, decline, and claim actions through authenticated callables', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    const item = {
      kind: 'assigned',
      teamId: 'team-alpha',
      teamName: 'Alpha FC',
      gameId: 'game-assigned',
      slotId: 'center',
      position: 'Center Referee',
      status: 'pending',
      opponent: 'Tigers',
      location: 'Field 2',
      date: new Date(futureDate),
      canClaim: false,
      scheduleReviewRequired: false
    } as any;

    await respondToOfficialAssignmentItem(item, 'accepted');
    await respondToOfficialAssignmentItem(item, 'declined');
    await claimOfficialAssignmentItem({ ...item, kind: 'open', slotId: 'line', canClaim: true }, user);

    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(1,
      'respondToOfficiatingAssignment',
      { teamId: 'team-alpha', gameId: 'game-assigned', slotId: 'center', status: 'accepted' },
      { errorLabel: 'Officiating response' }
    );
    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(2,
      'respondToOfficiatingAssignment',
      { teamId: 'team-alpha', gameId: 'game-assigned', slotId: 'center', status: 'declined' },
      { errorLabel: 'Officiating response' }
    );
    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(3,
      'claimOpenOfficiatingSlot',
      { teamId: 'team-alpha', gameId: 'game-assigned', slotId: 'line' },
      { errorLabel: 'Officiating claim' }
    );
    expect(respondToOfficiatingAssignment).not.toHaveBeenCalled();
    expect(claimOpenOfficiatingSlot).not.toHaveBeenCalled();
  });

  it('preserves a bounded shared-game action mapping through native projection and writes', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    const sharedGamePath = `organizations/${'o'.repeat(90)}/sharedGames/${'g'.repeat(90)}`;
    const gameId = `sharedh_${'a'.repeat(43)}`;
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 200,
      data: {
        result: {
          teamIds: ['team-alpha'],
          teamCount: 1,
          isPartial: false,
          assignmentsComplete: true,
          assignments: [{
            kind: 'assigned',
            teamId: 'team-alpha',
            teamName: 'Alpha FC',
            gameId,
            sharedGamePath,
            slotId: 'center',
            position: 'Center Referee',
            status: 'pending',
            opponent: 'Tigers',
            location: 'Field 2',
            date: futureDate,
            canClaim: false,
            scheduleReviewRequired: false
          }]
        }
      },
      headers: {},
      url: ''
    });

    const result = await loadOfficialAssignments(user);
    const [item] = result.assignments;
    expect(item).toEqual(expect.objectContaining({ gameId, sharedGamePath }));

    await respondToOfficialAssignmentItem(item, 'accepted');
    await claimOfficialAssignmentItem({ ...item, kind: 'open', canClaim: true }, user);

    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(1,
      'respondToOfficiatingAssignment',
      { teamId: 'team-alpha', gameId, sharedGamePath, slotId: 'center', status: 'accepted' },
      { errorLabel: 'Officiating response' }
    );
    expect(nativeCallableMock.callNativeFirebaseFunction).toHaveBeenNthCalledWith(2,
      'claimOpenOfficiatingSlot',
      { teamId: 'team-alpha', gameId, sharedGamePath, slotId: 'center' },
      { errorLabel: 'Officiating claim' }
    );
  });

  it('rejects official assignment projections outside supported shared-game roots', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    const sharedGamePath = 'users/user-1/sharedGames/game-1';
    capacitorCoreMock.httpPost.mockResolvedValue({
      status: 200,
      data: {
        result: {
          teamIds: ['team-alpha'],
          teamCount: 1,
          isPartial: false,
          assignmentsComplete: true,
          assignments: [{
            kind: 'assigned',
            teamId: 'team-alpha',
            gameId: `shared_${encodeURIComponent(sharedGamePath)}`,
            sharedGamePath,
            slotId: 'center',
            position: 'Center Referee',
            status: 'pending',
            date: futureDate
          }]
        }
      },
      headers: {},
      url: ''
    });

    await expect(loadOfficialAssignments(user)).rejects.toThrow(
      'Official assignment discovery returned an invalid response.'
    );
    expect(nativeCallableMock.callNativeFirebaseFunction).not.toHaveBeenCalled();
  });
});

it('releases parent assignment claims through the legacy adapter using the active auth user contract', async () => {
  await releaseParentScheduleAssignmentClaim({
    id: 'game-assigned',
    teamId: 'team-alpha',
    type: 'game',
    isDbGame: true,
    isCancelled: false,
    assignments: [{ role: 'Team Snack' }]
  } as any, 'Team Snack');

  expect(releaseAssignmentClaim).toHaveBeenCalledWith('team-alpha', 'game-assigned', 'Team Snack');
});

describe('live game clock state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('restores running clocks from persisted wall-clock anchors', () => {
    const snapshot = resolveLiveGameClockSnapshot({
      liveClockMs: 120000,
      liveClockRunning: true,
      liveClockPeriod: 'Q2',
      liveClockUpdatedAt: new Date('2026-06-12T04:00:00.000Z')
    }, new Date('2026-06-12T04:00:15.000Z'));

    expect(snapshot).toMatchObject({
      persistedClockMs: 120000,
      effectiveClockMs: 135000,
      running: true,
      period: 'Q2'
    });
  });

  it('persists live clock anchors with the active period', async () => {
    vi.mocked(updateGame).mockResolvedValue(undefined as any);

    const payload = await updateLiveGameClockState('team-1', 'game-1', {
      liveClockMs: 135432,
      liveClockRunning: true,
      liveClockPeriod: 'Q2',
      currentGame: { date: new Date(), liveStatus: 'scheduled' }
    }, { uid: 'coach-1', email: 'coach@example.com' } as any);

    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
      liveClockMs: 135432,
      liveClockRunning: true,
      liveClockPeriod: 'Q2',
      period: 'Q2',
      liveStatus: 'live',
      liveHasData: true
    }));
    expect(payload).toEqual(expect.objectContaining({
      liveClockMs: 135432,
      liveClockRunning: true,
      liveClockPeriod: 'Q2',
      period: 'Q2'
    }));
  });

  it('rejects live clock updates for games whose scheduled date is long past (#2022)', async () => {
    await expect(updateLiveGameClockState('team-1', 'game-1', {
      liveClockMs: 135432,
      liveClockRunning: true,
      liveClockPeriod: 'Q2',
      currentGame: {
        liveStatus: 'scheduled',
        date: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      }
    }, { uid: 'coach-1', email: 'coach@example.com' } as any)).rejects.toThrow('past games');

    expect(updateGame).not.toHaveBeenCalled();
  });

  it('stamps live score events with the resumed running game clock', async () => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-12T04:00:15.000Z'));
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        liveClockMs: 120000,
        liveClockRunning: true,
        liveClockPeriod: 'Q2',
        liveClockUpdatedAt: new Date('2026-06-12T04:00:00.000Z')
      })
    });

    await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, { uid: 'coach-1', displayName: 'Coach' } as any);

    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/liveEvents/') }), expect.objectContaining({
      period: 'Q2',
      gameClockMs: 135000
    }));
  });
});

describe('live score publishing', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] };

  beforeEach(() => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ date: new Date(), id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', liveHasData: false, period: 'Q2', liveClockMs: 321000 })
    });
  });

  it('writes the game score and live event in the same transaction', async () => {
    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user, { homeScore: 10, awayScore: 8 });

    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1' }), expect.objectContaining({
      homeScore: 12,
      awayScore: 8,
      liveStatus: 'live',
      liveHasData: true,
      liveStartedAt: expect.any(Date)
    }), { merge: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/liveEvents/') }), expect.objectContaining({
      eventId: expect.stringMatching(/^app-live-/),
      type: 'score_update',
      period: 'Q2',
      gameClockMs: 321000,
      homeScore: 12,
      awayScore: 8,
      previousHomeScore: 10,
      previousAwayScore: 8
    }));
    expect(result).toMatchObject({
      type: 'score_update',
      homeScore: 12,
      awayScore: 8,
      previousHomeScore: 10,
      previousAwayScore: 8,
      createdBy: 'coach-1',
      createdByName: 'Coach',
      period: 'Q2',
      gameClockMs: 321000,
      committedLifecycle: { liveStatus: 'live' }
    });
  });

  it('does not write play-by-play when the session changes during the transaction read', async () => {
    let generation = 1;
    const guard = (expected: number) => () => {
      if (generation !== expected) throw new Error('Session changed');
    };
    const game = { exists: () => true, data: () => ({ status: 'scheduled', date: new Date() }) };
    mocks.transactionGet.mockImplementationOnce(async () => {
      generation += 1;
      return game;
    }).mockResolvedValueOnce(game);

    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user, null, guard(1)))
      .rejects.toThrow('Session changed');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(invalidateCachedAppData).not.toHaveBeenCalled();

    await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 13, awayScore: 8 }, user, null, guard(2));
    expect(mocks.transactionSet.mock.calls.filter(([ref]) => ref.path.includes('/liveEvents/'))).toEqual([
      [expect.anything(), expect.objectContaining({ homeScore: 13, awayScore: 8 })]
    ]);
  });

  it('invalidates the schedule caches after publishing a score so lists show the new score (#5326)', async () => {
    await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user, { homeScore: 10, awayScore: 8 });

    expect(invalidateCachedAppData).toHaveBeenCalledWith('app-schedule-summary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('home-secondary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1');
  });

  it('invalidates the schedule caches after a manual score update (#5326)', async () => {
    await updateGameScore('team-1', 'game-1', { homeScore: 5, awayScore: 3 }, user as any);

    expect(invalidateCachedAppData).toHaveBeenCalledWith('app-schedule-summary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1');
  });

  it('canonicalizes a padded stored live status before returning committed lifecycle evidence', async () => {
    mocks.transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ id: 'game-1', status: 'scheduled', liveStatus: ' LIVE ', liveHasData: true })
    });

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user);

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      expect.objectContaining({ liveStatus: 'live' }),
      { merge: true }
    );
    expect(result.committedLifecycle).toEqual({ liveStatus: 'live' });
  });

  it('keeps the persisted live score when tracker totals are partial', async () => {
    vi.mocked(getDocs).mockResolvedValue({
      docs: [
        {
          id: 'tracker-1',
          data: () => ({
            undoData: {
              type: 'stat',
              statKey: 'pts',
              value: 2,
              isOpponent: false
            }
          })
        }
      ]
    } as any);
    mocks.transactionGet.mockReset();
    mocks.transactionGet
      .mockResolvedValueOnce({
        exists: () => true,
        data: () => ({ homeScore: 10, awayScore: 8, period: 'Q3', liveClockMs: 245000, statTrackerConfigId: 'public' })
      })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { pts: 4 } }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ statDefinitions: [] }) });

    const result = await recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts',
      value: 2,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] });

    expect(result).toMatchObject({
      homeScore: 12,
      awayScore: 8,
      playerStatTotal: 6
    });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1' }), expect.objectContaining({
      homeScore: 12,
      awayScore: 8
    }), { merge: true });
  });

  it('rejects score broadcasts after the game is final', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockResolvedValueOnce({ exists: () => true, data: () => ({ id: 'game-1', status: 'completed', liveStatus: 'completed' }) });

    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user)).rejects.toThrow(LiveScorePublishingClosedError);
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects live score broadcasts for games whose scheduled date is long past (#2022)', async () => {
    mocks.transactionGet.mockReset();
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    mocks.transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', date: fiveDaysAgo })
    });

    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user)).rejects.toThrow('past games');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each([
    ['2026-06-07T18:00:00.000Z', true],
    ['2026-06-07T13:00:00.000-05:00', true],
    ['2026-06-07T18:00:00.001+00:00', true],
    ['2026-06-07T12:59:59.999-05:00', false],
    ['not a date', true],
    [undefined, true]
  ])('checks the scheduled instant before publishing (%s)', async (date, eligible) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-10T18:00:00.000Z'));
    mocks.transactionGet.mockReset().mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ date, status: 'scheduled', liveClockRunning: true })
    });
    try {
      const publish = publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 5, awayScore: 3 }, user);
      if (eligible) {
        await expect(publish).resolves.toMatchObject({ committedLifecycle: date && date !== 'not a date' ? { liveStatus: 'live' } : null });
        expect(mocks.transactionSet).toHaveBeenCalledTimes(2);
      } else {
        await expect(publish).rejects.toThrow(LiveScorePublishingClosedError);
        expect(mocks.transactionSet).not.toHaveBeenCalled();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('propagates ordinary web transaction errors unchanged', async () => {
    const failure = new Error('Live event write failed.');
    mocks.runTransactionMock.mockRejectedValueOnce(failure);
    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 5, awayScore: 3 }, user)).rejects.toBe(failure);
  });

  it('allows live score broadcasts for a game scheduled today', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', date: new Date(), liveHasData: false, period: 'Q1' })
    });

    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 5, awayScore: 3 }, user)).resolves.toBeDefined();
    expect(mocks.transactionSet).toHaveBeenCalled();
  });
});

describe('live status flip gate (#5321)', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] } as any;
  const now = new Date('2026-06-12T16:00:00.000Z');

  function mockGameDoc(game: Record<string, unknown>) {
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => game
    });
  }

  function getGameDocWrite() {
    const call = mocks.transactionSet.mock.calls.find(([ref]: any[]) => ref?.path === 'teams/team-1/games/game-1');
    return call?.[1] as Record<string, unknown> | undefined;
  }

  beforeEach(() => {
    packetIO.auth.currentUser = { uid: user.uid };
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists a score for a future game without stamping it live when the clock never started', async () => {
    mockGameDoc({
      id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', liveHasData: false, period: 'Q1',
      date: new Date('2026-06-13T18:30:00.000Z')
    });

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 3, awayScore: 0 }, user);

    const write = getGameDocWrite();
    expect(write).toMatchObject({ homeScore: 3, awayScore: 0 });
    expect(write).not.toHaveProperty('liveStatus');
    expect(write).not.toHaveProperty('liveStartedAt');
    expect(result.committedLifecycle).toBeNull();
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: expect.stringContaining('liveEvents/') }),
      expect.objectContaining({ homeScore: 3, awayScore: 0 })
    );
  });

  it('does not flip a future game live even when its clock was started early', async () => {
    mockGameDoc({
      id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', liveHasData: false, period: 'Q1',
      date: new Date('2026-06-13T18:30:00.000Z'), liveClockMs: 321000, liveClockRunning: false
    });

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 3, awayScore: 0 }, user);

    expect(getGameDocWrite()).not.toHaveProperty('liveStatus');
    expect(result.committedLifecycle).toBeNull();
  });

  it('flips a game live once it is inside the pre-start grace window and the clock started', async () => {
    mockGameDoc({
      id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', liveHasData: false, period: 'Q1',
      date: new Date('2026-06-12T16:30:00.000Z'), liveClockMs: 120000, liveClockRunning: true
    });

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 3, awayScore: 0 }, user);

    expect(getGameDocWrite()).toMatchObject({ liveStatus: 'live', liveHasData: true, liveStartedAt: expect.any(Date) });
    expect(result.committedLifecycle).toEqual({ liveStatus: 'live' });
  });

  it('persists a score inside the grace window without the live stamp when the clock never started', async () => {
    mockGameDoc({
      id: 'game-1', status: 'scheduled', liveStatus: 'scheduled', liveHasData: false, period: 'Q1',
      date: new Date('2026-06-12T16:30:00.000Z')
    });

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 3, awayScore: 0 }, user);

    expect(getGameDocWrite()).not.toHaveProperty('liveStatus');
    expect(result.committedLifecycle).toBeNull();
  });

  it('persists a clock start for a future game without stamping it live', async () => {
    vi.mocked(updateGame).mockResolvedValue(undefined as any);

    const payload = await updateLiveGameClockState('team-1', 'game-1', {
      liveClockMs: 0,
      liveClockRunning: true,
      liveClockPeriod: 'Q1',
      currentGame: { liveStatus: 'scheduled', date: new Date('2026-06-13T18:30:00.000Z') }
    }, user);

    expect(payload).toMatchObject({ liveClockMs: 0, liveClockRunning: true, liveClockPeriod: 'Q1' });
    expect(payload).not.toHaveProperty('liveStatus');
    expect(vi.mocked(updateGame)).toHaveBeenCalledWith('team-1', 'game-1', expect.not.objectContaining({ liveStatus: 'live' }));
  });

  it('flips a game live when the clock is started inside the pre-start grace window', async () => {
    vi.mocked(updateGame).mockResolvedValue(undefined as any);

    const payload = await updateLiveGameClockState('team-1', 'game-1', {
      liveClockMs: 0,
      liveClockRunning: true,
      liveClockPeriod: 'Q1',
      currentGame: { liveStatus: 'scheduled', date: new Date('2026-06-12T16:30:00.000Z') }
    }, user);

    expect(payload).toMatchObject({ liveStatus: 'live', liveHasData: true, liveStartedAt: expect.any(Date) });
  });

  const early = { status: 'scheduled', liveStatus: 'live', isTeamAdmin: true, date: new Date('2026-06-13T18:30:00Z'), liveStartedAt: now };

  it('repairs a future game stuck live back to scheduled', async () => {
    mockGameDoc(early);
    expect(await repairStuckLiveGameStatusForApp('team-1', 'game-1', early, user)).toBe(true);
    expect(getGameDocWrite()).toEqual({ liveStatus: 'scheduled', liveStartedAt: null });
  });

  it.each([{ liveClockRunning: true }, { gameClockMs: 300000 }, { date: now }, { status: 'final' },
    { badgeScoreControl: true }, { trackingEngine: 'diamond-v2' }, { deleted: true }])('skips changed games: %o', async (change) => {
    mockGameDoc({ ...early, ...change });
    expect(await repairStuckLiveGameStatusForApp('team-1', 'game-1', early, user)).toBe(false);
    expect(getGameDocWrite()).toBeUndefined();
  });

  it('does not repair if the account changes while reading the game', async () => {
    mocks.transactionGet.mockReset().mockImplementationOnce(async () => {
      packetIO.epoch++;
      return { exists: () => true, data: () => early };
    });
    await expect(repairStuckLiveGameStatusForApp('team-1', 'game-1', early, user))
      .rejects.toThrow('Packet session changed');
    expect(getGameDocWrite()).toBeUndefined();
  });

  it('does not repair as a delegated scorer', async () => {
    expect(await repairStuckLiveGameStatusForApp('team-1', 'game-1', { ...early, isTeamAdmin: false }, user)).toBe(false);
    expect(mocks.transactionGet).not.toHaveBeenCalled();
  });

  it('does not return a premature live stamp as committed', async () => {
    mockGameDoc(early);
    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 3, awayScore: 0 }, user);
    expect(result.committedLifecycle).toBeNull();
  });
});

describe('native live publishing fallbacks', () => {
  const user = { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] };
  let localStorageState: Record<string, string>;

  beforeEach(() => {
    packetIO.auth.currentUser = { uid: user.uid };
    vi.clearAllMocks();
    localStorageState = {};
    (globalThis as any).window = {
      location: { protocol: 'capacitor:' },
      setTimeout,
      clearTimeout,
      localStorage: {
        getItem: vi.fn((key: string) => (Object.prototype.hasOwnProperty.call(localStorageState, key) ? localStorageState[key] : null)),
        setItem: vi.fn((key: string, value: string) => {
          localStorageState[key] = String(value);
        }),
        removeItem: vi.fn((key: string) => {
          delete localStorageState[key];
        })
      }
    } as any;
    (globalThis as any).fetch = vi.fn();
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
  });

  it('conditions native repair on the fresh game revision', async () => {
    const date = new Date(Date.now() + 86400000);
    const updateTime = new Date().toISOString();
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1', updateTime, fields: {
          status: { stringValue: 'scheduled' }, liveStatus: { stringValue: 'live' },
          date: { timestampValue: date.toISOString() }
        }
      }) } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as any);
    expect(await repairStuckLiveGameStatusForApp('team-1', 'game-1', {
      status: 'scheduled', liveStatus: 'live', date, isTeamAdmin: true
    }, user as any)).toBe(true);
    expect(JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[1][1]?.body)).writes[0]).toMatchObject({
      currentDocument: { updateTime }, updateMask: { fieldPaths: ['liveStatus', 'liveStartedAt'] }
    });
  });

  it.each([
    { status: { stringValue: '  FiNaL  ' }, liveStatus: { stringValue: 'live' } },
    { date: { timestampValue: new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString() } }
  ])('rejects a native score publish when the fresh game is closed (%j)', async (fields) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(globalThis.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
        fields
      })
    } as Response);

    try {
      await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user))
        .rejects.toThrow(LiveScorePublishingClosedError);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(localStorageState['allplays.pendingLivePublishQueue.v1']).toBeUndefined();
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Queueing native live score'), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  it('still rejects a native permission error without adding to the queue', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce({
      ok: false, status: 403,
      json: async () => ({ error: { message: 'Permission denied.' } })
    } as Response);
    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user))
      .rejects.toMatchObject({ message: expect.stringContaining('Permission denied.'), status: 403 });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(localStorageState['allplays.pendingLivePublishQueue.v1']).toBeUndefined();
  });

  it.each(['read succeeds', 'read fails'])('does not commit or queue native play-by-play for a retired session (%s)', async (outcome) => {
    let current = true;
    const assertCurrent = () => {
      if (!current) throw new Error('Session changed');
    };
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
      current = false;
      if (outcome === 'read fails') throw new Error('Failed to fetch');
      return {
        ok: true, json: async () => ({
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
          updateTime: '2026-06-19T16:00:00.000Z',
          fields: { status: { stringValue: 'scheduled' } }
        })
      } as Response;
    });

    await expect(publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user, null, assertCurrent))
      .rejects.toThrow('Session changed');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(localStorageState['allplays.pendingLivePublishQueue.v1']).toBeUndefined();
    expect(invalidateCachedAppData).not.toHaveBeenCalled();
  });

  it('publishes native live score updates from mapped Firestore documents', async () => {
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
          updateTime: '2026-06-19T16:00:00.000Z',
          fields: {
            status: { stringValue: 'scheduled' },
            liveStatus: { stringValue: ' LIVE ' },
            homeScore: { integerValue: '9' },
            awayScore: { integerValue: '7' },
            period: { stringValue: 'Q2' },
            liveClockMs: { integerValue: '321000' }
          }
        })
      } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as any);

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user as any);

    expect(result).toMatchObject({
      homeScore: 12,
      awayScore: 8,
      previousHomeScore: 9,
      previousAwayScore: 7,
      createdByName: 'coach@example.com',
      period: 'Q2',
      gameClockMs: 321000,
      committedLifecycle: { liveStatus: 'live' }
    });
    expect(String((globalThis.fetch as any).mock.calls[1]?.[1]?.body || '')).toContain('liveStatus');
    expect(String((globalThis.fetch as any).mock.calls[1]?.[1]?.body || '')).toContain('live');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('records native player stats from mapped Firestore documents', async () => {
    mocks.runTransactionMock.mockRejectedValueOnce(Object.assign(new Error('native fallback'), { status: 500 }));
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any) => {
      const url = String(input || '');
      if (url.includes('/events')) {
        return { ok: true, json: async () => ({ documents: [] }) } as any;
      }
      if (url.includes('/statTrackerConfigs/public')) return { ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/statTrackerConfigs/public',
        updateTime: '2026-06-19T16:00:00.000Z', fields: { statDefinitions: { arrayValue: { values: [] } } }
      }) } as any;
      if (url.includes('/aggregatedStats/player-1')) {
        return {
          ok: true,
          json: async () => ({
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/aggregatedStats/player-1',
            updateTime: '2026-06-19T16:00:00.000Z',
            fields: {
              stats: {
                mapValue: {
                  fields: {
                    pts: { integerValue: '4' }
                  }
                }
              }
            }
          })
        } as any;
      }
      if (url.includes(':commit')) {
        return { ok: true, json: async () => ({}) } as any;
      }
      return {
        ok: true,
        json: async () => ({
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
          updateTime: '2026-06-19T16:00:00.000Z',
          fields: {
            status: { stringValue: 'scheduled' },
            statTrackerConfigId: { stringValue: 'public' },
            homeScore: { integerValue: '10' },
            awayScore: { integerValue: '8' },
            period: { stringValue: 'Q3' },
            date: { timestampValue: new Date().toISOString() },
            liveClockMs: { integerValue: '245000' }
          }
        })
      } as any;
    });

    const result = await recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts',
      value: 2,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, user as any);

    expect(result).toMatchObject({
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      committedLifecycle: { liveStatus: 'live' },
      liveEvent: expect.objectContaining({
        type: 'stat',
        playerId: 'player-1',
        statKey: 'pts',
        value: 2
      })
    });
    expect(globalThis.fetch).toHaveBeenCalled();
  });

  it('fails closed on native fallback when the game has no stat configuration', async () => {
    mocks.runTransactionMock.mockRejectedValueOnce(Object.assign(new Error('native fallback'), { status: 500 }));
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any) => {
      const url = String(input || '');
      if (url.includes('/events')) return { ok: true, json: async () => ({ documents: [] }) } as any;
      if (url.includes('/aggregatedStats/player-1')) return { ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/aggregatedStats/player-1',
        updateTime: '2026-06-19T16:00:00.000Z', fields: { stats: { mapValue: { fields: {} } } }
      }) } as any;
      if (url.includes(':commit')) return { ok: true, json: async () => ({}) } as any;
      return { ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
        updateTime: '2026-06-19T16:00:00.000Z', fields: { status: { stringValue: 'scheduled' } }
      }) } as any;
    });

    await expect(recordPlayerGameStat('team-1', 'game-1', 'player-1', { statKey: 'pts', value: 2 }, user as any)).rejects.toThrow('Stat configuration unavailable');
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).includes(':commit'))).toHaveLength(0);
  });

  it('binds public quick-stat visibility to the native config revision', async () => {
    mocks.runTransactionMock.mockRejectedValueOnce(Object.assign(new Error('native fallback'), { status: 500 }));
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any) => {
      const url = String(input || '');
      if (url.includes('/events')) {
        return { ok: true, json: async () => ({ documents: [] }) } as any;
      }
      if (url.includes('/statTrackerConfigs/')) return { ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/statTrackerConfigs/public-config',
        updateTime: '2026-06-19T16:00:00.000Z', fields: { statDefinitions: { arrayValue: { values: [] } } }
      }) } as any;
      if (url.includes('/aggregatedStats/player-1')) {
        return {
          ok: true,
          json: async () => ({
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/aggregatedStats/player-1',
            updateTime: '2026-06-19T16:00:00.000Z',
            fields: {
              stats: {
                mapValue: {
                  fields: {
                    pts: { integerValue: '4' }
                  }
                }
              }
            }
          })
        } as any;
      }
      if (url.includes(':commit')) {
        return { ok: true, json: async () => ({}) } as any;
      }
      return {
        ok: true,
        json: async () => ({
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
          updateTime: '2026-06-19T16:00:00.000Z',
          fields: {
            status: { stringValue: 'scheduled' }, statTrackerConfigId: { stringValue: 'public-config' },
            homeScore: { integerValue: '10' },
            awayScore: { integerValue: '8' },
            period: { stringValue: 'Q3' },
            date: { timestampValue: new Date().toISOString() },
            liveClockMs: { integerValue: '245000' }
          }
        })
      } as any;
    });

    const result = await recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts',
      value: 2,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, user as any);

    expect(result).toMatchObject({
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      committedLifecycle: { liveStatus: 'live' },
      liveEvent: expect.objectContaining({
        type: 'stat',
        playerId: 'player-1',
        statKey: 'pts',
        value: 2
      })
    });
    const commits = vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).includes(':commit'));
    expect(String(commits[0]?.[1]?.body)).toContain('verify');
    expect(String(commits[0]?.[1]?.body)).toContain('/statTrackerConfigs/public-config');
  });

  it('rejects private quick stats on native fallback without a commit', async () => {
    mocks.runTransactionMock.mockRejectedValueOnce(Object.assign(new Error('native fallback'), { status: 500 }));
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any) => {
      const url = String(input || '');
      if (url.includes('/events')) {
        return { ok: true, json: async () => ({ documents: [] }) } as any;
      }
      if (url.includes('/statTrackerConfigs/')) return { ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/statTrackerConfigs/public-config',
        updateTime: '2026-06-19T16:00:00.000Z', fields: { statDefinitions: { arrayValue: { values: [{ mapValue: { fields: { id: { stringValue: 'pts' }, scope: { stringValue: 'player' }, visibility: { stringValue: 'private' } } } }] } } }
      }) } as any;
      if (url.includes('/aggregatedStats/player-1')) {
        return {
          ok: true,
          json: async () => ({
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/aggregatedStats/player-1',
            updateTime: '2026-06-19T16:00:00.000Z',
            fields: {
              stats: {
                mapValue: {
                  fields: {
                    pts: { integerValue: '4' }
                  }
                }
              }
            }
          })
        } as any;
      }
      if (url.includes(':commit')) {
        return { ok: true, json: async () => ({}) } as any;
      }
      return {
        ok: true,
        json: async () => ({
          name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
          updateTime: '2026-06-19T16:00:00.000Z',
          fields: {
            status: { stringValue: 'scheduled' }, statTrackerConfigId: { stringValue: 'public-config' },
            homeScore: { integerValue: '10' },
            awayScore: { integerValue: '8' },
            period: { stringValue: 'Q3' },
            liveClockMs: { integerValue: '245000' }
          }
        })
      } as any;
    });

    await expect(recordPlayerGameStat('team-1', 'game-1', 'player-1', { statKey: 'pts', value: 2 }, user as any)).rejects.toThrow('Private player stats require the full tracker');
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).includes(':commit'))).toHaveLength(0);
  });

  it('does not claim a lifecycle write when native live-score work is only queued offline', async () => {
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error('offline'));

    const result = await publishLiveScoreUpdateEvent('team-1', 'game-1', { homeScore: 12, awayScore: 8 }, user as any);

    expect(result.committedLifecycle).toBeNull();
    expect(localStorageState['allplays.pendingLivePublishQueue.v1']).toContain('score_update');
  });

  it('rechecks the live window on native queue replay without changing the event time', async () => {
    const now = new Date();
    const queuedAt = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    localStorageState['allplays.pendingLivePublishQueue.v1'] = JSON.stringify([{
      id: 'pending-score-1', kind: 'score_update', teamId: 'team-1', gameId: 'game-1',
      score: { homeScore: 3, awayScore: 0 }, user, createdAt: queuedAt
    }]);
    vi.mocked(globalThis.fetch)
      .mockReset()
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
        updateTime: now.toISOString(),
        fields: {
          status: { stringValue: 'scheduled' },
          date: { timestampValue: now.toISOString() },
          liveClockRunning: { booleanValue: true }
        }
      }) } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as any)
      .mockRejectedValue(new Error('offline'));

    await publishLiveScoreUpdateEvent('team-1', 'game-2', { homeScore: 1, awayScore: 0 }, user as any);

    const commit = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => String(url).includes(':commit'));
    const writes = JSON.parse(String(commit?.[1]?.body)).writes;
    expect(writes[0].update.fields.liveStatus).toEqual({ stringValue: 'live' });
    expect(writes[1].update.fields.createdAt).toEqual({ timestampValue: queuedAt });
    expect(localStorageState['allplays.pendingLivePublishQueue.v1']).not.toContain('pending-score-1');
  });

  it.each(['scheduled', 'completed'])('replays a queued native score only while its game is open (%s)', async (status) => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new Error('offline'));
    const queued = await publishLiveScoreUpdateEvent('team-1', 'queued-game', { homeScore: 4, awayScore: 2 }, user);
    expect(queued.committedLifecycle).toBeNull();
    const queueKey = 'allplays.pendingLivePublishQueue.v1';
    expect(JSON.parse(localStorageState[queueKey])).toHaveLength(1);

    vi.mocked(globalThis.fetch).mockImplementation(async (request) => {
      const url = String(request);
      if (url.includes(':commit')) return { ok: true, json: async () => ({}) } as Response;
      const gameId = url.includes('/queued-game') ? 'queued-game' : 'current-game';
      return {
        ok: true,
        json: async () => ({
          name: `projects/allplays-test/databases/(default)/documents/teams/team-1/games/${gameId}`,
          updateTime: '2026-06-19T16:00:00.000Z',
          fields: { status: { stringValue: gameId === 'queued-game' ? status : 'scheduled' } }
        })
      } as Response;
    });

    await publishLiveScoreUpdateEvent('team-1', 'current-game', { homeScore: 5, awayScore: 1 }, user);
    const writtenEventGames = vi.mocked(globalThis.fetch).mock.calls
      .filter(([url]) => String(url).includes(':commit'))
      .flatMap(([, options]) => JSON.parse(String(options?.body)).writes
        .map((write: { update: { name: string } }) => write.update.name)
        .filter((name: string) => name.includes('/liveEvents/'))
        .map((name: string) => name.split('/').slice(-3)[0]));
    expect(writtenEventGames).toEqual(status === 'scheduled' ? ['queued-game', 'current-game'] : ['current-game']);
  });

  it('does not claim a lifecycle write when native player stats are only queued offline', async () => {
    mocks.runTransactionMock.mockRejectedValueOnce(new Error('offline'));

    const result = await recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'fouls',
      value: 1,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, user as any);

    expect(result.committedLifecycle).toBeNull();
    expect(localStorageState['allplays.pendingLivePublishQueue.v1']).toContain('player_game_stat');
  });

  it('keeps only failed queued publishes after a partial flush', async () => {
    const queue = [
      {
        id: 'pending-score-1',
        kind: 'score_update',
        teamId: 'team-1',
        gameId: 'game-1',
        score: { homeScore: 11, awayScore: 8 },
        user: { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com' },
        createdAt: '2026-06-19T16:00:00.000Z'
      },
      {
        id: 'pending-score-2',
        kind: 'score_update',
        teamId: 'team-1',
        gameId: 'game-1',
        score: { homeScore: 13, awayScore: 8 },
        user: { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com' },
        createdAt: '2026-06-19T16:00:01.000Z'
      }
    ] as any;
    const processor = vi.fn(async (operation: any) => {
      if (operation.id === 'pending-score-1') {
        const error = new Error('server validation failed') as Error & { status?: number };
        error.status = 500;
        throw error;
      }
    });

    const remaining = await flushPendingLivePublishOperations(queue, processor);

    expect(processor).toHaveBeenCalledTimes(2);
    expect(remaining).toEqual([
      expect.objectContaining({ id: 'pending-score-1', kind: 'score_update' })
    ]);
  });
});

describe('player-attributed live scoring', () => {
  beforeEach(() => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    mocks.transactionGet
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ date: new Date(), homeScore: 10, awayScore: 8, period: 'Q3', liveClockMs: 245000, statTrackerConfigId: 'public' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { pts: 4, reb: 1 } }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ statDefinitions: [] }) });
  });

  it('builds a player-attributed +2 live event payload', () => {
    const event = buildPlayerScoringLiveEvent({
      playerId: 'player-1',
      playerName: 'Avery Smith',
      playerNumber: '12',
      statKey: 'pts',
      value: 2,
      homeScore: 14,
      awayScore: 8,
      user: { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] }
    });

    expect(event).toMatchObject({
      eventId: expect.stringMatching(/^app-live-/),
      type: 'stat',
      period: null,
      gameClockMs: 0,
      playerId: 'player-1',
      playerName: 'Avery Smith',
      playerNumber: '12',
      statKey: 'pts',
      value: 2,
      isOpponent: false,
      homeScore: 14,
      awayScore: 8,
      createdBy: 'coach-1',
      createdByName: 'Coach'
    });
    expect(String(event.description)).toContain('#12 Avery Smith scored 2 points');
  });

  it('increments home score and player pts without changing away score', async () => {
    const result = await recordPlayerScoringStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts',
      value: 2,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] });

    expect(result).toMatchObject({
      homeScore: 12,
      awayScore: 8,
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      playerPoints: 6
    });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1' }), expect.objectContaining({
      homeScore: 12,
      awayScore: 8,
      liveStatus: 'live',
      liveHasData: true,
      liveStartedAt: expect.any(Date)
    }), { merge: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }), expect.objectContaining({
      playerName: 'Avery Smith',
      playerNumber: '12',
      stats: { pts: 6, reb: 1 }, liveStatsVersion: 1, liveStatsEpoch: ''
    }), { mergeFields: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/liveEvents') }), expect.objectContaining({
      eventId: expect.stringMatching(/^app-live-/),
      type: 'stat',
      period: 'Q3',
      gameClockMs: 245000,
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      isOpponent: false
    }));
  });

  it.each(['pts', 'fouls'] as const)('refuses configured-private %s in public quick controls before any write', async statKey => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockImplementation(async (ref: any) => ({ exists: () => true, data: () =>
      ref.path.includes('/statTrackerConfigs/') ? { statDefinitions: [{ id: statKey, scope: 'player', visibility: 'private' }] }
        : ref.path.includes('/aggregatedStats/') ? { stats: {} } : { status: 'scheduled', statTrackerConfigId: 'private' } }));
    await expect(recordPlayerGameStat('team-1', 'game-1', 'player-1', { statKey, value: 1 }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] })).rejects.toThrow('Private player stats require the full tracker');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each(['pts', 'fouls'] as const)('fails closed when %s quick controls have no stat configuration', async statKey => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockImplementation(async (ref: any) => ({ exists: () => true, data: () =>
      ref.path.includes('/aggregatedStats/') ? { stats: {} } : { status: 'scheduled' } }));
    await expect(recordPlayerGameStat('team-1', 'game-1', 'player-1', { statKey, value: 1 }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] })).rejects.toThrow('Stat configuration unavailable');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('does not overwrite ambiguous historical aggregates after a reset', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ homeScore: 12, awayScore: 0, liveResetAt: 1000, statTrackerConfigId: 'public' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { pts: 12, reb: 5 } }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ statDefinitions: [] }) });
    await expect(recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts', value: 2, playerName: 'Fixture'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] })).rejects.toThrow('unknown reset epoch');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('starts a proven new epoch without relabeling old player stat keys', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ homeScore: 0, awayScore: 0, liveResetEventId: 'new', statTrackerConfigId: 'public' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { pts: 12, reb: 5 }, liveStatsVersion: 1, liveStatsEpoch: 'id:old' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ statDefinitions: [] }) });
    const result = await recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts', value: 2, playerName: 'Fixture'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] });
    expect(result.playerStatTotal).toBe(2);
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }),
      expect.objectContaining({ stats: { pts: 2 }, liveStatsVersion: 1, liveStatsEpoch: 'id:new' }),
      { mergeFields: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
  });

  it('increments away score when the team is the away side', async () => {
    const result = await recordPlayerScoringStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts',
      value: 2,
      teamSide: 'away',
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] });

    expect(result).toMatchObject({
      homeScore: 10,
      awayScore: 10,
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      playerPoints: 6
    });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1' }), expect.objectContaining({
      homeScore: 10,
      awayScore: 10,
      liveStatus: 'live',
      liveHasData: true,
      liveStartedAt: expect.any(Date)
    }), { merge: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/liveEvents') }), expect.objectContaining({
      eventId: expect.stringMatching(/^app-live-/),
      type: 'stat',
      period: 'Q3',
      gameClockMs: 245000,
      playerId: 'player-1',
      homeScore: 10,
      awayScore: 10,
      statKey: 'pts',
      value: 2,
      isOpponent: false
    }));
  });

  it('records a foul event without changing the score and writes the legacy event doc', async () => {
    const result = await recordPlayerGameStat('team-1', 'game-1', 'player-1', {
      statKey: 'fouls',
      value: 1,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] });

    expect(result).toMatchObject({
      homeScore: 10,
      awayScore: 8,
      playerId: 'player-1',
      statKey: 'fouls',
      value: 1,
      playerStatTotal: 1,
      trackerEventId: expect.stringMatching(/^app-live-/),
      liveEventId: expect.stringMatching(/^app-live-/)
    });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1' }), expect.not.objectContaining({ homeScore: 12 }), { merge: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }), expect.objectContaining({
      stats: { pts: 4, reb: 1, fouls: 1 }, liveStatsVersion: 1, liveStatsEpoch: ''
    }), { mergeFields: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/events/') }), expect.objectContaining({
      text: '#12 Avery Smith FOULS +1',
      gameTime: '04:05',
      period: 'Q3',
      type: 'stat',
      playerId: 'player-1',
      statKey: 'fouls',
      value: 1,
      isOpponent: false,
      createdBy: 'coach-1'
    }));
  });

  it('rejects an old foul undo after reset and a new valid foul without changing totals', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ liveResetEventId: 'new', homeScore: 0, statTrackerConfigId: 'public' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { fouls: 1 }, liveStatsVersion: 1, liveStatsEpoch: 'id:new' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ statDefinitions: [] }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ type: 'stat', liveStatsVersion: 1, liveStatsEpoch: 'id:old' }) });
    await expect(undoRecordedPlayerGameStat('team-1', 'game-1', {
      trackerEventId: 'old-tracker', liveEventId: 'old-live', playerId: 'player-1', statKey: 'fouls', value: 1
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] })).rejects.toThrow('earlier tracking session');
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('undoes a recorded foul by appending compensating live and tracker events', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ homeScore: 10, awayScore: 8, statTrackerConfigId: 'public' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { fouls: 4 } }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ statDefinitions: [] }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ type: 'stat', statKey: 'fouls', value: 1 }) });

    const result = await undoRecordedPlayerGameStat('team-1', 'game-1', {
      trackerEventId: 'tracker-foul-1',
      liveEventId: 'live-foul-1',
      playerId: 'player-1',
      playerName: 'Avery Smith',
      playerNumber: '12',
      statKey: 'fouls',
      value: 1
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] });

    expect(result).toMatchObject({
      homeScore: 10,
      awayScore: 8,
      playerId: 'player-1',
      statKey: 'fouls',
      playerStatTotal: 3,
      trackerEventId: expect.stringMatching(/^app-live-/),
      liveEventId: expect.stringMatching(/^app-live-/),
      liveEvent: expect.objectContaining({
        type: 'stat',
        statKey: 'fouls',
        value: -1,
        description: 'Undo #12 Avery Smith FOULS +1'
      })
    });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }), expect.objectContaining({
      stats: { fouls: 3 }, liveStatsVersion: 1, liveStatsEpoch: ''
    }), { mergeFields: ['playerName', 'playerNumber', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/liveEvents/') }), expect.objectContaining({
      type: 'stat',
      statKey: 'fouls',
      value: -1,
      description: 'Undo #12 Avery Smith FOULS +1'
    }));
    expect(mocks.transactionSet).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringContaining('teams/team-1/games/game-1/events/') }), expect.objectContaining({
      text: '#12 Avery Smith FOULS -1',
      statKey: 'fouls',
      value: -1,
      createdBy: 'coach-1'
    }));
  });

  it('rejects player scoring after the game is final', async () => {
    mocks.transactionGet.mockReset();
    mocks.transactionGet
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ homeScore: 10, awayScore: 8, liveStatus: 'completed' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ stats: { pts: 4 } }) });

    await expect(recordPlayerScoringStat('team-1', 'game-1', 'player-1', {
      statKey: 'pts',
      value: 2,
      playerName: 'Avery Smith',
      playerNumber: '12'
    }, { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] })).rejects.toThrow('game is final');
  });

  it('rejects missing required identity inputs', async () => {
    const user = { uid: 'coach-1', displayName: '', email: 'coach@example.com', roles: [] };
    await expect(recordPlayerScoringStat('', 'game-1', 'player-1', { statKey: 'pts', value: 2 }, user)).rejects.toThrow('scheduled game');
    await expect(recordPlayerScoringStat('team-1', 'game-1', '', { statKey: 'pts', value: 2 }, user)).rejects.toThrow('Select a player');
    await expect(recordPlayerScoringStat('team-1', 'game-1', 'player-1', { statKey: 'pts', value: 2 }, null as any)).rejects.toThrow('Sign in');
  });
});

describe('mobile lineup draft creation', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] };
  const event = {
    eventKey: 'team-1::game-1::player-1',
    id: 'game-1',
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'game',
    date: new Date('2026-05-31T18:00:00Z'),
    location: 'Main Gym',
    childId: 'player-1',
    childName: 'Avery',
    isDbGame: true,
    isCancelled: false,
    isTeamStaff: true,
    assignments: [],
    gamePlan: {
      lineups: { 'Q1-pg': 'old-player' },
      isPublished: true,
      publishedVersion: 2,
      publishedLineups: { 'Q1-pg': 'published-player' },
      publishedBy: 'coach-0'
    }
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPlayers).mockResolvedValue([
      { id: 'p1', name: 'Avery', number: '1' },
      { id: 'p2', name: 'Blake', number: '2' },
      { id: 'p3', name: 'Casey', number: '3' },
      { id: 'p4', name: 'Devon', number: '4' },
      { id: 'p5', name: 'Emery', number: '5' },
      { id: 'p6', name: 'Finley', number: '6' }
    ] as any);
    vi.mocked(getRsvps).mockResolvedValue([
      { playerId: 'p1', response: 'going' },
      { playerId: 'p2', response: 'going' },
      { playerId: 'p3', response: 'maybe' },
      { playerId: 'p4', response: 'not_going' },
      { playerId: 'p5', response: 'going' }
    ] as any);
    vi.mocked(updateGame).mockResolvedValue(undefined as any);
  });

  it('saves an auto-filled draft from Going players only and preserves published fields', async () => {
    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5');

    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', {
      gamePlan: expect.objectContaining({
        formationId: 'basketball-5v5',
        numPeriods: 4,
        isPublished: false,
        publishedVersion: 2,
        publishedLineups: { 'Q1-pg': 'published-player' },
        publishedBy: 'coach-0',
        lineups: {
          'Q1-pg': 'p1',
          'Q1-sg': 'p2',
          'Q1-sf': 'p5'
        }
      })
    });
    expect(result.gamePlan?.lineups).toEqual({
      'Q1-pg': 'p1',
      'Q1-sg': 'p2',
      'Q1-sf': 'p5'
    });
    expect(result.availablePlayers).toEqual([
      expect.objectContaining({ id: 'p1' }),
      expect.objectContaining({ id: 'p2' }),
      expect.objectContaining({ id: 'p3' }),
      expect.objectContaining({ id: 'p4' }),
      expect.objectContaining({ id: 'p5' }),
      expect.objectContaining({ id: 'p6' })
    ]);
  });

  it('falls back from parent-only Going RSVP docs to linked roster players', async () => {
    vi.mocked(getPlayers).mockResolvedValue([
      { id: 'p1', name: 'Avery', number: '1', parentUserId: 'parent-1' },
      { id: 'p2', name: 'Blake', number: '2', parents: [{ userId: 'parent-2' }] },
      { id: 'p3', name: 'Casey', number: '3', guardianUserId: 'parent-3' },
      { id: 'p4', name: 'Devon', number: '4', parentUserId: 'parent-4' }
    ] as any);
    vi.mocked(getRsvps).mockResolvedValue([
      { userId: 'parent-1', response: 'going' },
      { userId: 'parent-2', response: 'going' },
      { userId: 'parent-3', response: 'maybe' },
      { userId: 'parent-4', response: 'not_going' }
    ] as any);

    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5');

    expect(result.gamePlan?.lineups).toEqual({
      'Q1-pg': 'p1',
      'Q1-sg': 'p2'
    });
  });

  it('excludes a surviving child correction from Going lineup players despite its older client timestamp', async () => {
    vi.mocked(getPlayers).mockResolvedValue([
      { id: 'p1', name: 'Avery', number: '1', parentUserId: 'parent-1' },
      { id: 'p2', name: 'Blake', number: '2', parentUserId: 'parent-1' }
    ] as any);
    vi.mocked(getRsvps).mockResolvedValue([
      { id: 'parent-1', userId: 'parent-1', playerIds: ['p1', 'p2'], response: 'going', respondedAt: '2026-03-01T10:05:00Z' },
      { id: 'parent-1__p1', userId: 'parent-1', playerIds: ['p1'], response: 'not_going', respondedAt: '2026-03-01T10:00:00Z' }
    ] as any);

    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5');

    expect(result.gamePlan?.lineups).toEqual({
      'Q1-pg': 'p2'
    });
  });

  it('persists manual multi-period lineup edits through the shared draft path', async () => {
    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5', {
      lineups: {
        'Q1-pg': 'p2',
        'Q1-sg': 'p1',
        'Q2-pg': 'p5'
      }
    });

    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', {
      gamePlan: expect.objectContaining({
        formationId: 'basketball-5v5',
        lineups: {
          'Q1-pg': 'p2',
          'Q1-sg': 'p1',
          'Q2-pg': 'p5'
        }
      })
    });
    expect(result.gamePlan?.lineups).toEqual({
      'Q1-pg': 'p2',
      'Q1-sg': 'p1',
      'Q2-pg': 'p5'
    });
  });

  it('allows manual lineup edits to save when no players are marked Going', async () => {
    vi.mocked(getRsvps).mockResolvedValue([{ playerId: 'p1', response: 'maybe' }] as any);

    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5', {
      lineups: {
        'Q1-pg': 'p1'
      }
    });

    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', {
      gamePlan: expect.objectContaining({
        formationId: 'basketball-5v5',
        isPublished: false,
        publishedVersion: 2,
        publishedLineups: { 'Q1-pg': 'published-player' },
        lineups: { 'Q1-pg': 'p1' }
      })
    });
    expect(result.gamePlan?.lineups).toEqual({ 'Q1-pg': 'p1' });
  });

  it('persists an empty manual lineup when every slot is cleared', async () => {
    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5', {
      lineups: {}
    });

    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', {
      gamePlan: expect.objectContaining({
        formationId: 'basketball-5v5',
        lineups: {},
        publishedLineups: { 'Q1-pg': 'published-player' }
      })
    });
    expect(result.gamePlan?.lineups).toEqual({});
  });

  it('rejects unsupported events and empty Going player pools', async () => {
    await expect(saveScheduledGameLineupDraftForApp({ ...event, isDbGame: false }, user, 'basketball-5v5')).rejects.toThrow('scheduled game');
    await expect(saveScheduledGameLineupDraftForApp(event, null as any, 'basketball-5v5')).rejects.toThrow('Sign in');
    await expect(saveScheduledGameLineupDraftForApp(event, user, 'baseball-9')).rejects.toThrow('supported formation');

    vi.mocked(getRsvps).mockResolvedValue([{ playerId: 'p1', response: 'maybe' }] as any);
    await expect(saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5')).rejects.toThrow('No Going players');
  });

  it('returns exact normalized RSVP statuses for every active roster player in lineup previews', async () => {
    vi.mocked(getPlayers).mockResolvedValue([
      { id: 'p1', name: 'Avery Going', number: '1', parentUserId: 'parent-1' },
      { id: 'p2', name: 'Blake Maybe', number: '2', parentUserId: 'parent-1' },
      { id: 'p3', name: 'Casey Out', number: '3', parentUserId: 'parent-2' },
      { id: 'p4', name: 'Devon Silent', number: '4', parentUserId: 'parent-3' },
      { id: 'p5', name: 'Archived', active: false, parentUserId: 'parent-1' }
    ] as any);
    const initialRsvps = [
      { id: 'parent-1', userId: 'parent-1', response: 'going', note: 'Private family note', respondedAt: '2026-03-01T10:05:00Z' },
      { id: 'parent-1__p2', userId: 'parent-1', playerIds: ['p2'], response: 'maybe', respondedAt: '2026-03-01T10:00:00Z' },
      { id: 'parent-2', userId: 'parent-2', response: 'not_going', respondedAt: '2026-03-01T10:00:00Z' }
    ] as any;
    vi.mocked(getRsvps).mockResolvedValueOnce(initialRsvps);

    const preview = await loadAutoFilledLineupDraftPreviewForApp(event, user, 'basketball-5v5');

    const expectedPlayers = [
      { id: 'p1', name: 'Avery Going', number: '1', rsvpStatus: 'going' },
      { id: 'p2', name: 'Blake Maybe', number: '2', rsvpStatus: 'maybe' },
      { id: 'p3', name: 'Casey Out', number: '3', rsvpStatus: 'not_going' },
      { id: 'p4', name: 'Devon Silent', number: '4', rsvpStatus: 'not_responded' }
    ];
    expect(preview.availablePlayers).toEqual(expectedPlayers);
    expect(preview.goingPlayers).toEqual([
      { id: 'p1', name: 'Avery Going', number: '1', rsvpStatus: 'going' }
    ]);

    // A new response arrives after load; save must read it without persisting RSVP metadata.
    vi.mocked(getRsvps).mockResolvedValueOnce([
      ...initialRsvps,
      { userId: 'parent-3', response: 'going' }
    ] as any);
    const result = await saveScheduledGameLineupDraftForApp(event, user, 'basketball-5v5', {
      lineups: { 'Q1-pg': 'p2' }
    });
    const refreshed = expectedPlayers.map((player) => player.id === 'p4' ? { ...player, rsvpStatus: 'going' } : player);
    expect(result.availablePlayers).toEqual(refreshed);
    expect(result.goingPlayers).toEqual([refreshed[0], refreshed[3]]);
    expect(updateGame).toHaveBeenCalledWith('team-1', 'game-1', { gamePlan: result.gamePlan });
    expect(result.gamePlan?.lineups).toEqual({ 'Q1-pg': 'p2' });
    expect(JSON.stringify(result.gamePlan)).not.toContain('rsvpStatus');
  });

  it('refuses lineup preview and save for non-staff before reading the roster or RSVPs', async () => {
    const nonStaffEvent = { ...event, isTeamStaff: false };
    await expect(loadAutoFilledLineupDraftPreviewForApp(nonStaffEvent, user, 'basketball-5v5')).rejects.toThrow('Only team coaches and admins');
    await expect(saveScheduledGameLineupDraftForApp(nonStaffEvent, user, 'basketball-5v5')).rejects.toThrow('Only team coaches and admins');
    expect(getPlayers).not.toHaveBeenCalled();
    expect(getRsvps).not.toHaveBeenCalled();
    expect(updateGame).not.toHaveBeenCalled();
  });
});

describe('parent family RSVP submission', () => {
  const user = { uid: 'parent-1', displayName: 'Parent One', email: 'parent@example.com', roles: [] };
  const baseEvent = {
    id: 'game-1',
    teamId: 'team-1',
    childId: 'player-1',
    isLinkedParentChild: true,
    isDbGame: true,
    isCancelled: false,
    availabilityLocked: false,
    availabilityNoteVisibility: 'admins'
  } as any;
  let previousWindow: typeof globalThis.window | undefined;
  let previousFetch: typeof globalThis.fetch | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    previousWindow = (globalThis as any).window;
    previousFetch = globalThis.fetch;
    (globalThis as any).window = {
      location: { protocol: 'http:' },
      setTimeout,
      clearTimeout
    } as any;
  });

  it('invalidates schedule and Home caches after a single-child RSVP succeeds', async () => {
    const summary = { going: 1, maybe: 0, notGoing: 0, notResponded: 0, total: 1 };
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(summary as any);
    vi.mocked(listRideOffersForEvent).mockResolvedValue([] as any);

    await loadParentScheduleRideOffers(baseEvent, user as any, [baseEvent]);
    vi.mocked(invalidateCachedAppData).mockClear();

    await expect(submitParentScheduleRsvp(baseEvent, user as any, 'going', 'On time')).resolves.toEqual(summary);

    expect(submitRsvpForPlayer).toHaveBeenCalledWith('team-1', 'game-1', 'parent-1', {
      displayName: 'Parent One',
      playerId: 'player-1',
      response: 'going',
      note: 'On time'
    });
    expect(invalidateCachedAppData).toHaveBeenCalledWith('app-schedule-summary:parent-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('home-secondary:parent-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1:ride-offers');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1:ride-offers:parent:parent-1:player-1');
    expect(invalidateCachedAppData).toHaveBeenCalledWith('event-details:team-1:game-1:assignment-claims');
  });

  it('keeps cached schedule data when a single-child RSVP write fails', async () => {
    const writeError = new Error('RSVP write failed');
    vi.mocked(submitRsvpForPlayer).mockRejectedValueOnce(writeError);

    await expect(submitParentScheduleRsvp(baseEvent, user as any, 'maybe')).rejects.toBe(writeError);

    expect(invalidateCachedAppData).not.toHaveBeenCalled();
  });

  it('strips email identity fields from native single-child RSVP and note writes', async () => {
    (globalThis as any).window = {
      location: { protocol: 'capacitor:' },
      setTimeout,
      clearTimeout
    } as any;
    (globalThis as any).fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(submitRsvpForPlayer).mockRejectedValueOnce(new Error('native fallback'));
    const emailDisplayUser = { ...user, displayName: user.email };

    await expect(submitParentScheduleRsvp(
      baseEvent,
      emailDisplayUser as any,
      'going',
      'On time'
    )).resolves.toBeNull();

    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    vi.mocked(globalThis.fetch).mock.calls.forEach(([requestUrl, requestInit]) => {
      const payload = JSON.parse(String((requestInit as RequestInit).body || '{}'));
      expect(String(requestUrl)).toContain('updateMask.fieldPaths=parentEmail');
      expect(String(requestUrl)).toContain('updateMask.fieldPaths=email');
      expect(String(requestUrl)).toContain('updateMask.fieldPaths=guardianEmail');
      expect(payload.fields.displayName).toEqual({ nullValue: 'NULL_VALUE' });
      expect(payload.fields).not.toHaveProperty('parentEmail');
      expect(payload.fields).not.toHaveProperty('email');
      expect(payload.fields).not.toHaveProperty('guardianEmail');
    });
  });

  it('bounds native single-child RSVP and note display names', async () => {
    (globalThis as any).window = {
      location: { protocol: 'capacitor:' },
      setTimeout,
      clearTimeout
    } as any;
    (globalThis as any).fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(submitRsvpForPlayer).mockRejectedValueOnce(new Error('native fallback'));
    const longDisplayUser = { ...user, displayName: 'P'.repeat(240) };

    await expect(submitParentScheduleRsvp(
      baseEvent,
      longDisplayUser as any,
      'going'
    )).resolves.toBeNull();

    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    vi.mocked(globalThis.fetch).mock.calls.forEach(([, requestInit]) => {
      const payload = JSON.parse(String((requestInit as RequestInit).body || '{}'));
      expect(payload.fields.displayName.stringValue).toHaveLength(160);
      expect(payload.fields.displayName.stringValue).not.toContain('@');
    });
  });

  it('retains a successful RSVP when a fast schedule reload has not hydrated server details yet', async () => {
    const sessionEvent = {
      ...baseEvent,
      id: 'game-session-cache',
      eventKey: 'team-1::game-session-cache::player-1',
      teamName: 'Bears',
      type: 'game',
      date: new Date('2100-06-01T18:00:00Z'),
      location: 'Main Gym',
      opponent: 'Rivals',
      title: null,
      childName: 'Pat',
      myRsvp: 'not_responded',
      myRsvpNote: null,
      assignments: [],
      openAssignmentCount: 0
    } as any;
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(null as any);
    mocks.getDoc.mockRejectedValue(new Error('detail read still pending'));

    await submitParentScheduleRsvp(sessionEvent, user as any, 'maybe', 'Arriving late');
    const reloadedEvent = { ...sessionEvent, myRsvp: 'not_responded', myRsvpNote: null };
    await hydrateParentScheduleRsvps({ children: [], events: [reloadedEvent] }, user as any);

    expect(reloadedEvent.myRsvp).toBe('maybe');
    expect(reloadedEvent.myRsvpNote).toBe('Arriving late');
  });

  it('reconciles session RSVP state after complete server hydration', async () => {
    const sessionEvent = {
      ...baseEvent,
      id: 'game-session-reconcile',
      eventKey: 'team-1::game-session-reconcile::player-1',
      myRsvp: 'not_responded',
      myRsvpNote: null
    } as any;
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(null as any);

    await submitParentScheduleRsvp(sessionEvent, user as any, 'maybe', 'Local note');
    mocks.getDoc.mockImplementation(async (reference: any) => {
      if (reference.path.endsWith('/rsvps/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', playerId: 'player-1', response: 'going' })
        };
      }
      if (reference.path.endsWith('/rsvpNotes/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', playerId: 'player-1', note: 'Server note' })
        };
      }
      return { id: reference.path.split('/').pop(), exists: () => false, data: () => null };
    });
    const reloadedEvent = { ...sessionEvent, myRsvp: 'not_responded', myRsvpNote: null };

    await hydrateParentScheduleRsvps({ children: [], events: [reloadedEvent] }, user as any);

    expect(reloadedEvent.myRsvp).toBe('going');
    expect(reloadedEvent.myRsvpNote).toBe('Server note');
  });

  it('reconciles a session RSVP response when its private note read fails', async () => {
    const sessionEvent = {
      ...baseEvent,
      id: 'game-session-note-read-failure',
      myRsvp: 'not_responded',
      myRsvpNote: null
    } as any;
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(null as any);

    await submitParentScheduleRsvp(sessionEvent, user as any, 'maybe', 'Local note');
    mocks.getDoc.mockImplementation(async (reference: any) => {
      if (reference.path.endsWith('/rsvps/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', playerId: 'player-1', response: 'going' })
        };
      }
      if (reference.path.endsWith('/rsvps/parent-1__player-1')) {
        return { id: 'parent-1__player-1', exists: () => false, data: () => null };
      }
      if (reference.path.endsWith('/rsvpNotes/parent-1__player-1')) {
        throw new Error('child note read denied');
      }
      return { id: reference.path.split('/').pop(), exists: () => false, data: () => null };
    });
    const reloadedEvent = { ...sessionEvent, myRsvp: 'not_responded', myRsvpNote: null };

    await hydrateParentScheduleRsvps({ children: [], events: [reloadedEvent] }, user as any);

    expect(reloadedEvent.myRsvp).toBe('going');
    expect(reloadedEvent.myRsvpNote).toBe('Local note');
    expect(reloadedEvent.myRsvpNoteHydrated).toBe(true);

    mocks.getDoc.mockRejectedValue(new Error('offline after partial hydration'));
    const secondReload = { ...sessionEvent, myRsvp: 'not_responded', myRsvpNote: null };
    await hydrateParentScheduleRsvps({ children: [], events: [secondReload] }, user as any);

    expect(secondReload.myRsvp).toBe('going');
    expect(secondReload.myRsvpNote).toBe('Local note');
    expect(secondReload.myRsvpNoteHydrated).toBe(true);
  });

  it('does not replace a known RSVP with missing when progressive detail reads fail', async () => {
    const eventWithKnownResponse = {
      ...baseEvent,
      id: 'game-read-failure',
      eventKey: 'team-1::game-read-failure::player-1',
      teamName: 'Bears',
      type: 'game',
      date: new Date('2100-06-02T18:00:00Z'),
      location: 'Main Gym',
      opponent: 'Rivals',
      title: null,
      childName: 'Pat',
      myRsvp: 'going',
      myRsvpNote: 'Already loaded',
      assignments: [],
      openAssignmentCount: 0
    } as any;
    mocks.getDoc.mockRejectedValue(new Error('offline'));

    await hydrateParentScheduleRsvps({ children: [], events: [eventWithKnownResponse] }, user as any);

    expect(eventWithKnownResponse.myRsvp).toBe('going');
    expect(eventWithKnownResponse.myRsvpNote).toBe('Already loaded');
  });

  it('preserves a known child RSVP when its override read fails after the family RSVP loads', async () => {
    const eventWithKnownResponse = {
      ...baseEvent,
      id: 'game-child-read-failure',
      myRsvp: 'going',
      myRsvpNote: null
    } as any;
    mocks.getDoc.mockImplementation(async (reference: any) => {
      if (reference.path.endsWith('/rsvps/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', playerId: 'player-1', response: 'not_going' })
        };
      }
      if (reference.path.endsWith('/rsvps/parent-1__player-1')) {
        throw new Error('child override read failed');
      }
      return { id: reference.path.split('/').pop(), exists: () => false, data: () => null };
    });

    await hydrateParentScheduleRsvps({ children: [], events: [eventWithKnownResponse] }, user as any);

    expect(eventWithKnownResponse.myRsvp).toBe('going');
  });

  it('preserves a known child RSVP note when its private note read fails', async () => {
    const eventWithKnownNote = {
      ...baseEvent,
      id: 'game-note-read-failure',
      myRsvp: 'going',
      myRsvpNote: 'Already loaded',
      myRsvpNoteHydrated: false
    } as any;
    mocks.getDoc.mockImplementation(async (reference: any) => {
      if (reference.path.endsWith('/rsvps/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', playerId: 'player-1', response: 'going' })
        };
      }
      if (reference.path.endsWith('/rsvps/parent-1__player-1')) {
        return { id: 'parent-1__player-1', exists: () => false, data: () => null };
      }
      if (reference.path.endsWith('/rsvpNotes/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', note: 'Stale family note' })
        };
      }
      if (reference.path.endsWith('/rsvpNotes/parent-1__player-1')) {
        throw new Error('child note read failed');
      }
      return { id: reference.path.split('/').pop(), exists: () => false, data: () => null };
    });

    await hydrateParentScheduleRsvps({ children: [], events: [eventWithKnownNote] }, user as any);

    expect(eventWithKnownNote.myRsvp).toBe('going');
    expect(eventWithKnownNote.myRsvpNote).toBe('Already loaded');
    expect(eventWithKnownNote.myRsvpNoteHydrated).toBe(false);
  });

  it('preserves a known child RSVP note when its prerequisite RSVP override read fails', async () => {
    const eventWithKnownNote = {
      ...baseEvent,
      id: 'game-rsvp-prerequisite-read-failure',
      myRsvp: 'going',
      myRsvpNote: 'Already loaded'
    } as any;
    mocks.getDoc.mockImplementation(async (reference: any) => {
      if (reference.path.endsWith('/rsvps/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', playerId: 'player-1', response: 'going' })
        };
      }
      if (reference.path.endsWith('/rsvps/parent-1__player-1')) {
        throw new Error('child RSVP override read failed');
      }
      if (reference.path.endsWith('/rsvpNotes/parent-1')) {
        return {
          id: 'parent-1',
          exists: () => true,
          data: () => ({ userId: 'parent-1', note: 'Stale family note' })
        };
      }
      if (reference.path.endsWith('/rsvpNotes/parent-1__player-1')) {
        return { id: 'parent-1__player-1', exists: () => false, data: () => null };
      }
      return { id: reference.path.split('/').pop(), exists: () => false, data: () => null };
    });

    await hydrateParentScheduleRsvps({ children: [], events: [eventWithKnownNote] }, user as any);

    expect(eventWithKnownNote.myRsvp).toBe('going');
    expect(eventWithKnownNote.myRsvpNote).toBe('Already loaded');
  });

  afterEach(() => {
    if (previousWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = previousWindow;
    }
    if (previousFetch === undefined) {
      delete (globalThis as any).fetch;
    } else {
      (globalThis as any).fetch = previousFetch;
    }
  });

  it('submits both child ids in one grouped RSVP write', async () => {
    const summary = { going: 2, maybe: 0, notGoing: 0, notResponded: 0, total: 2 };
    vi.mocked(submitRsvp).mockResolvedValue(summary as any);

    await expect(submitParentScheduleRsvpForChildren([
      baseEvent,
      { ...baseEvent, childId: 'player-2' }
    ], user as any, 'going', 'Both need a ride')).resolves.toEqual(summary);

    expect(submitRsvp).toHaveBeenCalledWith('team-1', 'game-1', 'parent-1', {
      displayName: 'Parent One',
      playerIds: ['player-1', 'player-2'],
      response: 'going',
      note: 'Both need a ride'
    });
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(1, 'app-schedule-summary:parent-1');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(2, 'home-secondary:parent-1');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(3, 'event-details:team-1:game-1');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(4, 'event-details:team-1:game-1:ride-offers');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(5, 'event-details:team-1:game-1:assignment-claims');
    expect(invalidateCachedAppData).toHaveBeenCalledTimes(5);
    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
    expect(submitRsvpForPlayer).not.toHaveBeenCalled();
  });

  it('uses the recurring occurrence id for single-child RSVP writes', async () => {
    const occurrenceEvent = {
      ...baseEvent,
      id: 'practice-1__2026-07-13',
      childId: 'player-1'
    };
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(null as any);

    await submitParentScheduleRsvp(occurrenceEvent, user as any, 'going', 'Practice occurrence');

    expect(submitRsvpForPlayer).toHaveBeenCalledWith('team-1', 'practice-1__2026-07-13', 'parent-1', {
      displayName: 'Parent One',
      playerId: 'player-1',
      response: 'going',
      note: 'Practice occurrence'
    });
  });

  it('propagates a failed atomic legacy family commit without running separate cleanup', async () => {
    const commitError = new Error('atomic family commit failed');
    vi.mocked(submitRsvp).mockRejectedValueOnce(commitError);

    await expect(submitParentScheduleRsvpForChildren([
      baseEvent,
      { ...baseEvent, childId: 'player-2' }
    ], user as any, 'maybe')).rejects.toBe(commitError);

    expect(submitRsvp).toHaveBeenCalledTimes(1);
    expect(invalidateCachedAppData).not.toHaveBeenCalled();
    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
  });

  it('uses one native Firestore commit for grouped writes and both override collections', async () => {
    (globalThis as any).window = {
      location: { protocol: 'capacitor:' },
      setTimeout,
      clearTimeout
    } as any;
    (globalThis as any).fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(submitRsvp).mockRejectedValueOnce(new Error('native fallback'));
    const emailDisplayUser = { ...user, displayName: user.email };

    await expect(submitParentScheduleRsvpForChildren([
      baseEvent,
      { ...baseEvent, childId: 'player-2' }
    ], emailDisplayUser as any, 'going', 'Both need a ride')).resolves.toBeNull();

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const payload = JSON.parse(String(requestInit.body || '{}'));
    expect(requestUrl).toContain(':commit');
    expect(requestInit.method).toBe('POST');
    expect(payload.writes).toHaveLength(6);
    expect(payload.writes[0].update.name).toBe('projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rsvps/parent-1');
    expect(payload.writes[1].update.name).toBe('projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rsvpNotes/parent-1');
    payload.writes.slice(0, 2).forEach((write: any) => {
      expect(write.update).not.toHaveProperty('updateMask');
      expect(write.update.fields.displayName).toEqual({ nullValue: 'NULL_VALUE' });
      expect(write.update.fields).not.toHaveProperty('parentEmail');
      expect(write.update.fields).not.toHaveProperty('email');
      expect(write.update.fields).not.toHaveProperty('guardianEmail');
    });
    expect(payload.writes.slice(2)).toEqual([
      { delete: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rsvps/parent-1__player-1' },
      { delete: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rsvpNotes/parent-1__player-1' },
      { delete: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rsvps/parent-1__player-2' },
      { delete: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1/rsvpNotes/parent-1__player-2' }
    ]);
  });

  it('reports a failed native family commit without issuing partial REST writes', async () => {
    (globalThis as any).window = {
      location: { protocol: 'capacitor:' },
      setTimeout,
      clearTimeout
    } as any;
    (globalThis as any).fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: { message: 'commit unavailable' } })
    } as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(submitRsvp).mockRejectedValueOnce(new Error('native fallback'));

    await expect(submitParentScheduleRsvpForChildren([
      baseEvent,
      { ...baseEvent, childId: 'player-2' }
    ], user as any, 'not_going')).rejects.toThrow('commit unavailable');

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(globalThis.fetch).mock.calls[0][0])).toContain(':commit');
  });

  it('rejects mixed event scopes before writing a family response', async () => {
    await expect(submitParentScheduleRsvpForChildren([
      baseEvent,
      { ...baseEvent, id: 'game-2', childId: 'player-2' }
    ], user as any, 'maybe')).rejects.toThrow('same event');

    expect(submitRsvp).not.toHaveBeenCalled();
  });

  it('rejects staff-expanded roster rows before writing a family response', async () => {
    await expect(submitParentScheduleRsvpForChildren([
      baseEvent,
      { ...baseEvent, childId: 'player-2', isLinkedParentChild: false }
    ], user as any, 'going')).rejects.toThrow('linked to your account');

    expect(submitRsvp).not.toHaveBeenCalled();
  });
});

describe('staff RSVP management', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] };
  const event = {
    id: 'game-1',
    teamId: 'team-1',
    childId: 'child-event-player',
    isDbGame: true,
    isCancelled: false,
    availabilityLocked: false,
    isTeamAdmin: true,
    isTeamStaff: true,
    isTeamRsvpReminderManager: true
  } as any;
  let restoreTestWindow: (() => void) | null = null;

  function installTestWindow() {
    const previousWindow = (globalThis as any).window;
    (globalThis as any).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      location: { protocol: 'http:' }
    };
    return () => {
      if (previousWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = previousWindow;
      }
    };
  }

  function buildSharedRsvpSource(missingPlayerId = 'p2') {
    const goingRow = { playerId: 'p1', playerName: 'Avery Smith', response: 'going' };
    const missingRow = { playerId: missingPlayerId, playerName: missingPlayerId === 'p2' ? 'Devon Lee' : 'Blake Jones', response: 'not_responded' };
    const notResponded = missingPlayerId ? [missingRow] : [];
    return {
      players: [
        { id: 'p1', name: 'Avery Smith', active: true, parents: [{ email: 'avery@example.com' }] },
        { id: 'p2', name: 'Devon Lee', active: true, parents: [{ email: 'devon@example.com' }] }
      ],
      rsvps: missingPlayerId
        ? [{ playerId: 'p1', response: 'going' }]
        : [{ playerId: 'p1', response: 'going' }, { playerId: 'p2', response: 'going' }],
      grouped: {
        going: missingPlayerId ? [goingRow] : [goingRow, { playerId: 'p2', playerName: 'Devon Lee', response: 'going' }],
        maybe: [],
        not_going: [],
        not_responded: notResponded
      },
      counts: {
        going: missingPlayerId ? 1 : 2,
        maybe: 0,
        notGoing: 0,
        notResponded: notResponded.length,
        total: 2
      }
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    restoreTestWindow?.();
    restoreTestWindow = installTestWindow();
  });

  afterEach(() => {
    restoreTestWindow?.();
    restoreTestWindow = null;
  });

  it('maps staff RSVP breakdown rows including no-response players', async () => {
    vi.mocked(getRsvpBreakdownByPlayer).mockResolvedValue({
      grouped: {
        going: [{ playerId: 'p1', playerName: 'Avery Smith', response: 'going' }],
        maybe: [{ playerId: 'p2', playerName: 'Blake Jones', response: 'maybe' }],
        not_going: [{ playerId: 'p3', playerName: 'Casey Brown', response: 'not_going' }],
        not_responded: [{ playerId: 'p4', playerName: 'Devon Lee', response: 'not_responded' }]
      },
      counts: { going: 1, maybe: 1, notGoing: 1, notResponded: 1, total: 4 }
    } as any);

    const result = await loadStaffScheduleRsvpBreakdown(event, user as any);

    expect(getRsvpBreakdownByPlayer).toHaveBeenCalledWith('team-1', 'game-1');
    expect(result.counts).toEqual({ going: 1, maybe: 1, notGoing: 1, notResponded: 1, total: 4 });
    expect(result.grouped.not_responded).toEqual([
      expect.objectContaining({ playerId: 'p4', playerName: 'Devon Lee', response: 'not_responded' })
    ]);
  });

  it('uses the recurring occurrence id for staff RSVP breakdown reads', async () => {
    const occurrenceEvent = { ...event, id: 'practice-1__2026-07-13' };
    vi.mocked(getRsvpBreakdownByPlayer).mockResolvedValue({
      grouped: {
        going: [{ playerId: 'p1', playerName: 'Avery Smith', response: 'going' }],
        maybe: [],
        not_going: [],
        not_responded: []
      },
      counts: { going: 1, maybe: 0, notGoing: 0, notResponded: 0, total: 1 }
    } as any);

    await loadStaffScheduleRsvpBreakdown(occurrenceEvent, user as any);

    expect(getRsvpBreakdownByPlayer).toHaveBeenCalledWith('team-1', 'practice-1__2026-07-13');
  });

  it('uses the native RSVP fallback before the Android bridge is injected at https://localhost', async () => {
    Object.defineProperty(window, 'location', {
      value: { ...window.location, protocol: 'https:', hostname: 'localhost' },
      writable: true,
      configurable: true
    });
    vi.mocked(getRsvpBreakdownByPlayer).mockRejectedValue(new Error('primary unavailable'));
    vi.mocked(getPlayers).mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', parentUserId: 'parent-1' },
      { id: 'p2', name: 'Devon Lee', parentUserId: 'parent-2' }
    ] as any);
    vi.mocked(getRsvps).mockResolvedValue([
      { id: 'parent-1', userId: 'parent-1', response: 'going' }
    ] as any);

    const result = await loadStaffScheduleRsvpBreakdown(event, user as any);

    expect(result.grouped.going).toEqual([
      expect.objectContaining({ playerId: 'p1', response: 'going' })
    ]);
    expect(getPlayers).toHaveBeenCalledWith('team-1', { includeInactive: true });
    expect(getRsvps).toHaveBeenCalledWith('team-1', 'game-1');
  });

  it('reuses one in-flight staff RSVP event-data load for breakdown and reminder preview', async () => {
    let resolveEventData!: (value: any) => void;
    vi.mocked(getRsvpBreakdownByPlayer).mockImplementation(() => new Promise((resolve) => {
      resolveEventData = resolve;
    }));

    const loader = createStaffRsvpAvailabilityLoader();
    const breakdownPromise = loader.loadBreakdown(event, user as any);
    const previewPromise = loader.loadReminderPreview(event, user as any);

    expect(getRsvpBreakdownByPlayer).toHaveBeenCalledTimes(1);
    expect(getRsvpBreakdownByPlayer).toHaveBeenCalledWith('team-1', 'game-1');

    resolveEventData(buildSharedRsvpSource('p2'));
    const [breakdown, preview] = await Promise.all([breakdownPromise, previewPromise]);

    expect(breakdown.counts).toMatchObject({ going: 1, notResponded: 1, total: 2 });
    expect(preview.missingPlayerCount).toBe(1);
    expect(preview.eligibleEmailCount).toBe(1);
    expect(preview.players[0]).toMatchObject({ playerId: 'p2', playerName: 'Devon Lee' });
  });

  it('invalidates the shared staff RSVP event-data load before refreshes', async () => {
    vi.mocked(getRsvpBreakdownByPlayer)
      .mockResolvedValueOnce(buildSharedRsvpSource('p2') as any)
      .mockResolvedValueOnce(buildSharedRsvpSource('') as any);

    const loader = createStaffRsvpAvailabilityLoader();
    await expect(loader.loadBreakdown(event, user as any)).resolves.toMatchObject({
      counts: { going: 1, maybe: 0, notGoing: 0, notResponded: 1, total: 2 }
    });
    await expect(loader.loadReminderPreview(event, user as any)).resolves.toMatchObject({
      missingPlayerCount: 1,
      eligibleEmailCount: 1
    });
    expect(getRsvpBreakdownByPlayer).toHaveBeenCalledTimes(1);

    loader.invalidateEvent(event);

    const [breakdown, preview] = await Promise.all([
      loader.loadBreakdown(event, user as any),
      loader.loadReminderPreview(event, user as any)
    ]);
    expect(getRsvpBreakdownByPlayer).toHaveBeenCalledTimes(2);
    expect(breakdown.counts).toMatchObject({ going: 2, notResponded: 0, total: 2 });
    expect(preview.missingPlayerCount).toBe(0);
  });

  it('submits staff RSVP overrides for the selected player instead of event.childId', async () => {
    vi.mocked(submitRsvpForPlayer).mockResolvedValue(undefined as any);

    await submitStaffScheduleRsvpOverride(event, user as any, 'player-override', 'going');

    expect(submitRsvpForPlayer).toHaveBeenCalledWith('team-1', 'game-1', 'coach-1', expect.objectContaining({
      playerId: 'player-override',
      response: 'going'
    }));
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(1, 'app-schedule-summary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(2, 'home-secondary:coach-1');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(3, 'event-details:team-1:game-1');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(4, 'event-details:team-1:game-1:ride-offers');
    expect(invalidateCachedAppData).toHaveBeenNthCalledWith(5, 'event-details:team-1:game-1:assignment-claims');
    expect(invalidateCachedAppData).toHaveBeenCalledTimes(5);
    expect(submitRsvpForPlayer).not.toHaveBeenCalledWith('team-1', 'game-1', 'coach-1', expect.objectContaining({
      playerId: 'child-event-player'
    }));
  });

  it('rejects coach-only staff without admin write access', async () => {
    await expect(submitStaffScheduleRsvpOverride({ ...event, isTeamAdmin: false }, user as any, 'player-override', 'going')).rejects.toThrow('Only team owners and admins can manage player RSVPs.');
    expect(submitRsvpForPlayer).not.toHaveBeenCalled();
  });
});

describe('staff practice attendance', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] };
  const event = {
    id: 'practice-1',
    teamId: 'team-1',
    type: 'practice',
    isDbGame: true,
    isTeamAdmin: true,
    isTeamStaff: true,
    practiceSessionId: 'session-1'
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads roster-backed attendance and keeps unrecorded players not marked', async () => {
    vi.mocked(getPracticeSession).mockResolvedValue({
      id: 'session-1',
      attendance: {
        players: [
          { playerId: 'p1', status: 'present', checkedInAt: new Date('2026-06-04T17:55:00Z') },
          { playerId: 'p2', status: 'late', checkedInAt: new Date('2026-06-04T18:03:00Z') }
        ]
      }
    } as any);
    vi.mocked(getPlayers).mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', jerseyNumber: '1', isActive: true },
      { id: 'p2', name: 'Blake Jones', jerseyNumber: '2', isActive: true },
      { id: 'p3', name: 'Casey Brown', jerseyNumber: '3', isActive: true },
      { id: 'p4', name: 'Inactive Player', jerseyNumber: '4', active: false }
    ] as any);

    const result = await loadStaffPracticeAttendance(event, user as any);

    expect(result).toMatchObject({
      sessionId: 'session-1',
      rosterSize: 3,
      checkedInCount: 2
    });
    expect(result.players).toEqual([
      expect.objectContaining({ playerId: 'p1', status: 'present' }),
      expect.objectContaining({ playerId: 'p2', status: 'late' }),
      expect.objectContaining({ playerId: 'p3', status: 'not_marked' })
    ]);
  });

  it('persists only explicit attendance statuses and excludes not-marked players', async () => {
    vi.mocked(updatePracticeAttendance).mockResolvedValue(undefined as any);

    const result = await saveStaffPracticeAttendance(event, user as any, {
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      rosterSize: 4,
      checkedInCount: 1,
      players: [
        { playerId: 'p1', displayName: 'Avery Smith', playerNumber: '1', status: 'present' },
        { playerId: 'p2', displayName: 'Blake Jones', playerNumber: '2', status: 'late' },
        { playerId: 'p3', displayName: 'Casey Brown', playerNumber: '3', status: 'absent' },
        { playerId: 'p4', displayName: 'Devon Green', playerNumber: '4', status: 'not_marked' }
      ]
    });

    expect(updatePracticeAttendance).toHaveBeenCalledWith(
      'team-1',
      'session-1',
      expect.objectContaining({
        rosterSize: 4,
        checkedInCount: 2,
        players: [
          expect.objectContaining({ playerId: 'p1', status: 'present' }),
          expect.objectContaining({ playerId: 'p2', status: 'late' }),
          expect.objectContaining({ playerId: 'p3', status: 'absent', checkedInAt: null })
        ]
      })
    );
    expect(updatePracticeAttendance).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        players: expect.arrayContaining([expect.objectContaining({ playerId: 'p4' })])
      })
    );
    expect(result.checkedInCount).toBe(2);
    expect(result.players).toEqual(expect.arrayContaining([
      expect.objectContaining({ playerId: 'p4', status: 'not_marked' })
    ]));
  });

  it('summarizes only explicitly recorded absences for schedule events', async () => {
    const parent = {
      uid: 'parent-1',
      email: 'parent@example.com',
      roles: ['parent'],
      parentOf: [{ teamId: 'team-1', playerId: 'p1', playerName: 'Avery Smith', teamName: 'Bears' }]
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: parent.parentOf } as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', active: true } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('p1', { id: 'p1', name: 'Avery Smith', active: true }) as any);
    vi.mocked(getGames).mockResolvedValue([{
      id: 'practice-1',
      type: 'practice',
      date: new Date('2026-07-20T18:00:00Z'),
      title: 'Practice'
    }] as any);
    vi.mocked(getPracticeSessions).mockResolvedValueOnce([{
      id: 'session-1',
      eventId: 'practice-1',
      date: new Date('2026-07-20T18:00:00Z'),
      attendance: { players: [] }
    }] as any).mockResolvedValueOnce([{
      id: 'session-1',
      eventId: 'practice-1',
      date: new Date('2026-07-20T18:00:00Z'),
      attendance: { rosterSize: 12, players: [{ playerId: 'p1', status: 'absent' }] }
    }] as any);

    const unrecorded = await loadParentSchedule(parent, { hydrateDetails: false, expandStaffPlayers: false });
    const explicitlyAbsent = await loadParentSchedule(parent, { hydrateDetails: false, expandStaffPlayers: false });

    expect(unrecorded.events[0].practiceAttendanceSummary).toBeNull();
    expect(explicitlyAbsent.events[0].practiceAttendanceSummary).toBe('0/12 present, 1 absent');
  });

  it('rejects coach-only staff without admin write access', async () => {
    await expect(loadStaffPracticeAttendance({ ...event, isTeamAdmin: false }, user as any)).rejects.toThrow('Only team owners and admins can manage practice attendance.');
    await expect(saveStaffPracticeAttendance({ ...event, isTeamAdmin: false }, user as any, {
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      rosterSize: 0,
      checkedInCount: 0,
      players: []
    })).rejects.toThrow('Only team owners and admins can manage practice attendance.');
    expect(getPracticeSession).not.toHaveBeenCalled();
    expect(updatePracticeAttendance).not.toHaveBeenCalled();
  });
});

describe('native parent schedule Firestore mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    (globalThis as any).fetch = vi.fn();
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [
        { teamId: 'team-1', playerId: 'child-1', playerName: 'Avery', teamName: 'Bears' }
      ]
    } as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      name: 'Bears',
      ownerId: 'coach-1',
      adminEmails: [],
      availabilityPreferences: null,
      notificationEmail: 'bears@example.com',
      calendarUrls: ['https://calendar.example.com/team-1.ics']
    } as any);
    vi.mocked(getGame).mockRejectedValue(new Error('offline'));
    vi.mocked(getGames).mockRejectedValue(new Error('offline'));
    vi.mocked(getPracticeSession).mockResolvedValue(null as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('child-1', { id: 'child-1', name: 'Avery', active: true }) as any);
  });

  it.each([true, false])('recovers verified card counts only when both shared game queries succeed (%s)', async (complete) => {
    const teamId = 'team-1';
    vi.mocked(loadProfileDocument).mockResolvedValue({});
    vi.mocked(getStaffTeams).mockResolvedValue({ teams: [{ id: teamId, ownerId: 'coach-1' }], isPartial: false });
    vi.mocked(getTeam).mockRejectedValue(new Error('offline'));
    vi.mocked(getCurrentPracticeSessions).mockRejectedValue(new Error('offline'));
    const date = { timestampValue: new Date(Date.now() + 3600000).toISOString() };
    const document = (path: string, fields: Record<string, unknown>) => ({
      name: `projects/allplays-test/databases/(default)/documents/${path}`, fields
    });
    const shared = document('tournaments/tourney/sharedGames/shared-1', {
      date, homeTeamId: { stringValue: teamId }, awayTeamId: { stringValue: 'other-team' }
    });
    const membershipFields: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      const respond = (data: unknown, status = 200) => ({
        ok: status === 200, status, json: async () => data
      }) as Response;
      expect(init?.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer native-token' }));
      if (url.endsWith('/teams/team-1')) return respond(document('teams/team-1', { name: { stringValue: 'Bears' } }));
      if (url.includes('/teams/team-1/games?')) {
        return url.includes('pageToken=')
          ? respond({ documents: [document('teams/team-1/games/game-1', { date })] })
          : respond({
              documents: [document('teams/team-1/games/mirror', { date, sharedGameId: { stringValue: 'shared-1' } })],
              nextPageToken: 'more'
            });
      }
      if (url.includes('/teams/team-1/practiceSessions?')) {
        return respond({ documents: [document('teams/team-1/practiceSessions/practice-1', { date })] });
      }
      if (url.endsWith('/documents:runQuery')) {
        const query = JSON.parse(String(init?.body)).structuredQuery;
        expect(query.from).toEqual([{ collectionId: 'sharedGames', allDescendants: true }]);
        const { field, op, value } = query.where.fieldFilter;
        expect(op).toBe('EQUAL');
        expect(value).toEqual({ stringValue: teamId });
        membershipFields.push(field.fieldPath);
        return field.fieldPath === 'homeTeamId'
          ? respond([{ document: shared }])
          : complete ? respond([{ readTime: date.timestampValue }]) : respond({}, 403);
      }
      throw new Error(`Unexpected REST request: ${url}`);
    });

    const count = loadTeamUpcomingCount(teamId, {
      uid: 'coach-1', email: 'coach@example.test', displayName: 'Coach', roles: ['coach']
    });
    if (complete) await expect(count).resolves.toBe(3);
    else await expect(count).rejects.toThrow();
    expect(membershipFields.sort()).toEqual(['awayTeamId', 'homeTeamId']);
  });

  it('maps a valid Firestore schedule event record through the native fallback path', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
        fields: {
          date: { timestampValue: '2026-06-20T18:00:00.000Z' },
          calendarEventUid: { stringValue: 'cal-123' },
          location: { stringValue: 'Main Gym' },
          opponent: { stringValue: 'Tigers' },
          status: { stringValue: 'scheduled' },
          trackingEngine: { stringValue: 'diamond-v2' },
          diamondScorebookInstanceId: { stringValue: '00000000-0000-4000-8000-000000000001' },
          diamondProjectionStatus: { stringValue: 'current' },
          diamondProjectionComplete: { booleanValue: true },
          diamondProjectionRevision: { integerValue: '8' },
          diamondProjectionCheckpointHash: { stringValue: `sha256:${'a'.repeat(64)}` },
          statTrackerConfigId: { stringValue: 'baseball' },
          diamondStatConfigSnapshotHash: { stringValue: `sha256:${'e'.repeat(64)}` },
          diamondProjectionHash: { stringValue: `sha256:${'c'.repeat(64)}` },
          isPublicProjection: { booleanValue: true },
          liveClockMs: { integerValue: '120000' },
          liveClockRunning: { booleanValue: true },
          assignments: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      role: { stringValue: 'Scoreboard' },
                      claimable: { booleanValue: true }
                    }
                  }
                }
              ]
            }
          },
          sourceMetadata: {
            mapValue: {
              fields: {
                sourceType: { stringValue: 'registration' }
              }
            }
          }
        }
      })
    } as any);

    const result = await loadParentScheduleEventDetail({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      teamId: 'team-1',
      eventId: 'game-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      id: 'game-1',
      teamId: 'team-1',
      type: 'game',
      eventKey: expect.stringContaining('::game-1::'),
      location: 'Main Gym',
      opponent: 'Tigers',
      status: 'scheduled',
      liveClockMs: 120000,
      liveClockRunning: true,
      openAssignmentCount: 1,
      sourceType: 'registration',
      trackingEngine: 'diamond-v2',
      statTrackerConfigId: 'baseball',
      diamondStatConfigSnapshotHash: `sha256:${'e'.repeat(64)}`,
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      isPublicProjection: false
    });
    expect(result.events[0].date).toEqual(new Date('2026-06-20T18:00:00.000Z'));
  });

  it('bounds native targeted practice detail fallback to one matching session', async () => {
    vi.mocked(getGame).mockResolvedValue({
      id: 'practice-1',
      type: 'practice',
      date: new Date('2026-06-20T18:00:00.000Z'),
      title: 'Practice'
    } as any);
    vi.mocked(getPracticeSessionByEvent).mockRejectedValueOnce(new Error('SDK unavailable'));
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any, init?: RequestInit) => {
      const requestUrl = String(input);
      expect(requestUrl).toContain('/documents/teams/team-1:runQuery');
      expect(requestUrl).not.toContain('/documents/teams/team-1/practiceSessions');
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        structuredQuery: {
          from: [{ collectionId: 'practiceSessions' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'eventId' },
              op: 'EQUAL',
              value: { stringValue: 'practice-1' }
            }
          },
          limit: 1
        }
      });
      return {
        ok: true,
        json: async () => [{
          document: {
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/practiceSessions/session-1',
            fields: {
              eventId: { stringValue: 'practice-1' },
              attendance: {
                mapValue: {
                  fields: {
                    rosterSize: { integerValue: '12' },
                    players: {
                      arrayValue: {
                        values: [{ mapValue: { fields: { playerId: { stringValue: 'child-1' }, status: { stringValue: 'present' } } } }]
                      }
                    }
                  }
                }
              },
              homePacketContent: {
                mapValue: {
                  fields: {
                    blocks: { arrayValue: { values: [{ mapValue: { fields: { type: { stringValue: 'text' } } } }] } }
                  }
                }
              }
            }
          }
        }]
      } as any;
    });

    const result = await loadParentScheduleEventDetail({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      teamId: 'team-1',
      eventId: 'practice-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      practiceSessionId: 'session-1',
      practiceAttendanceSummary: '1/12 present',
      practiceHomePacketSummary: '1 drill · 0 min',
      practiceHomePacket: expect.objectContaining({ blocks: expect.any(Array) })
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps targeted practice details unlinked when the bounded query is empty', async () => {
    vi.mocked(getGame).mockResolvedValue({
      id: 'practice-1',
      type: 'practice',
      date: new Date('2026-06-20T18:00:00Z')
    } as any);
    vi.mocked(getPracticeSessionByEvent).mockRejectedValueOnce(new Error('SDK unavailable'));
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => []
    } as any);

    const result = await loadParentScheduleEventDetail({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      teamId: 'team-1',
      eventId: 'practice-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      type: 'practice',
      practiceSessionId: null,
      practiceAttendanceSummary: null,
      practiceHomePacketSummary: null
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(globalThis.fetch).mock.calls[0][0])).toContain('/documents/teams/team-1:runQuery');
  });

  it('rejects an exact shared-game path that is unrelated to the authorized requested team', async () => {
    const sharedGamePath = 'tournaments/t-1/sharedGames/shared-other-team';
    const eventId = `shared_${encodeURIComponent(sharedGamePath)}`;
    vi.mocked(fetchAndParseCalendar).mockResolvedValue([] as any);
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any) => {
      if (String(input).includes('/documents/tournaments/t-1/sharedGames/shared-other-team')) {
        return {
          ok: true,
          json: async () => ({
            name: 'projects/allplays-test/databases/(default)/documents/tournaments/t-1/sharedGames/shared-other-team',
            fields: {
              type: { stringValue: 'game' },
              date: { timestampValue: '2026-06-20T18:00:00.000Z' },
              homeTeamId: { stringValue: 'team-2' },
              awayTeamId: { stringValue: 'team-3' },
              opponent: { stringValue: 'Unrelated Opponent' }
            }
          })
        } as any;
      }
      return { ok: true, json: async () => [] } as any;
    });

    const result = await loadParentScheduleEventDetail(
      { uid: 'parent-1', email: 'parent@example.com', roles: [] } as any,
      {
        teamId: 'team-1',
        eventId,
        sharedGamePath,
        hydrateDetails: false,
        expandStaffPlayers: false
      }
    );

    expect(result.events).toEqual([]);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/documents/tournaments/t-1/sharedGames/shared-other-team'),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer native-token' }) })
    );
  });

  it('keeps tracked calendar ids on native game loads so imported events do not duplicate db games', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        documents: [
          {
            name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
            fields: {
              date: { timestampValue: '2026-06-20T18:00:00.000Z' },
              calendarEventUid: { stringValue: 'cal-123' },
              opponent: { stringValue: 'Tigers' },
              location: { stringValue: 'Main Gym' }
            }
          }
        ]
      })
    } as any);
    vi.mocked(fetchAndParseCalendar).mockResolvedValue([
      {
        uid: 'cal-123',
        summary: 'Bears vs Tigers',
        dtstart: '2026-06-20T18:00:00.000Z',
        location: 'Main Gym'
      }
    ] as any);

    const result = await loadParentSchedule({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      includePastGames: true
    });

    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      id: 'game-1',
      type: 'game',
      opponent: 'Tigers',
      isDbGame: true
    });
    expect(fetchAndParseCalendar).toHaveBeenCalledWith('https://calendar.example.com/team-1.ics');
  });

  it('queries native game fallback by date range instead of listing the full games collection', async () => {
    const startDate = new Date('2026-06-01T00:00:00.000Z');
    const endDate = new Date('2026-06-30T23:59:59.000Z');
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any, init?: RequestInit) => {
      const requestUrl = String(input);
      expect(requestUrl).toContain('/documents/teams/team-1:runQuery');
      expect(requestUrl).not.toContain('/documents/teams/team-1/games');
      expect(init?.method).toBe('POST');
      return {
        ok: true,
        json: async () => ([
          {
            document: {
              name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-in-range',
              fields: {
                date: { timestampValue: '2026-06-20T18:00:00.000Z' },
                opponent: { stringValue: 'Tigers' },
                location: { stringValue: 'Main Gym' }
              }
            }
          }
        ])
      } as any;
    });

    const result = await loadParentSchedule({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      scheduleRangeByTeam: {
        'team-1': { startDate, endDate }
      }
    });

    expect(result.events.map((event) => event.id)).toEqual(['game-in-range']);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(requestInit.body));
    expect(body).toMatchObject({
      structuredQuery: {
        from: [{ collectionId: 'games' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'date' },
                  op: 'GREATER_THAN_OR_EQUAL',
                  value: { timestampValue: startDate.toISOString() }
                }
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'date' },
                  op: 'LESS_THAN_OR_EQUAL',
                  value: { timestampValue: endDate.toISOString() }
                }
              }
            ]
          }
        },
        orderBy: [{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }]
      }
    });
  });

  it('wraps native game fallback start-only filters in a composite filter', async () => {
    const startDate = new Date('2026-06-01T00:00:00.000Z');
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ([])
    } as any);

    await loadParentSchedule({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      scheduleRangeByTeam: {
        'team-1': { startDate }
      }
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(requestInit.body));
    expect(body.structuredQuery.where).toEqual({
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: 'date' },
              op: 'GREATER_THAN_OR_EQUAL',
              value: { timestampValue: startDate.toISOString() }
            }
          }
        ]
      }
    });
  });

  it('wraps native game fallback end-only filters in a composite filter', async () => {
    const endDate = new Date('2026-06-30T23:59:59.000Z');
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ([])
    } as any);

    await loadParentSchedule({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      scheduleRangeByTeam: {
        'team-1': { endDate }
      }
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(requestInit.body));
    expect(body.structuredQuery.where).toEqual({
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: 'date' },
              op: 'LESS_THAN_OR_EQUAL',
              value: { timestampValue: endDate.toISOString() }
            }
          }
        ]
      }
    });
  });

  it.each([
    {
      name: 'closed',
      range: {
        startDate: new Date('2026-06-01T00:00:00.000Z'),
        endDate: new Date('2026-06-30T23:59:59.000Z')
      },
      expectedFilters: [
        { op: 'GREATER_THAN_OR_EQUAL', value: '2026-06-01T00:00:00.000Z' },
        { op: 'LESS_THAN_OR_EQUAL', value: '2026-06-30T23:59:59.000Z' }
      ]
    },
    {
      name: 'start-only',
      range: { startDate: new Date('2026-06-01T00:00:00.000Z') },
      expectedFilters: [
        { op: 'GREATER_THAN_OR_EQUAL', value: '2026-06-01T00:00:00.000Z' }
      ]
    },
    {
      name: 'end-only',
      range: { endDate: new Date('2026-06-30T23:59:59.000Z') },
      expectedFilters: [
        { op: 'LESS_THAN_OR_EQUAL', value: '2026-06-30T23:59:59.000Z' }
      ]
    }
  ])('queries native practice sessions with a $name date range', async ({ range, expectedFilters }) => {
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ([])
    } as any);

    await loadParentSchedule({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      scheduleRangeByTeam: { 'team-1': range }
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(requestUrl).toContain('/documents/teams/team-1:runQuery');
    expect(requestUrl).not.toContain('/documents/teams/team-1/practiceSessions');
    const body = JSON.parse(String(requestInit.body));
    expect(body.structuredQuery.from).toEqual([{ collectionId: 'practiceSessions' }]);
    expect(body.structuredQuery.orderBy).toEqual([
      { field: { fieldPath: 'date' }, direction: 'DESCENDING' }
    ]);
    expect(body.structuredQuery.where.compositeFilter.filters).toEqual(
      expectedFilters.map(({ op, value }) => ({
        fieldFilter: {
          field: { fieldPath: 'date' },
          op,
          value: { timestampValue: value }
        }
      }))
    );
  });

  it('merges bounded native practices with games without listing practiceSessions', async () => {
    const startDate = new Date('2026-06-01T00:00:00.000Z');
    const endDate = new Date('2026-06-30T23:59:59.000Z');
    vi.mocked(getPracticeSessions).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(globalThis.fetch).mockImplementation(async (input: any, init?: RequestInit) => {
      const requestUrl = String(input);
      expect(requestUrl).toContain('/documents/teams/team-1:runQuery');
      expect(requestUrl).not.toContain('/documents/teams/team-1/practiceSessions');
      const body = JSON.parse(String(init?.body));
      if (body.structuredQuery.from[0].collectionId === 'games') {
        return {
          ok: true,
          json: async () => ([
            {
              document: {
                name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-in-range',
                fields: {
                  date: { timestampValue: '2026-06-10T18:00:00.000Z' },
                  opponent: { stringValue: 'Tigers' }
                }
              }
            },
            {
              document: {
                name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/practice-in-range',
                fields: {
                  type: { stringValue: 'practice' },
                  date: { timestampValue: '2026-06-20T18:00:00.000Z' },
                  title: { stringValue: 'Practice' }
                }
              }
            },
            {
              document: {
                name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/practice-out-of-range',
                fields: {
                  type: { stringValue: 'practice' },
                  date: { timestampValue: '2025-06-20T18:00:00.000Z' },
                  title: { stringValue: 'Old practice' }
                }
              }
            }
          ])
        } as any;
      }
      return {
        ok: true,
        json: async () => ([
          {
            document: {
              name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/practiceSessions/session-in-range',
              fields: {
                eventId: { stringValue: 'practice-in-range' },
                date: { timestampValue: '2026-06-20T18:00:00.000Z' }
              }
            }
          },
          {
            document: {
              name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/practiceSessions/session-out-of-range',
              fields: {
                eventId: { stringValue: 'practice-out-of-range' },
                date: { timestampValue: '2025-06-20T18:00:00.000Z' }
              }
            }
          }
        ])
      } as any;
    });

    const result = await loadParentSchedule({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      scheduleRangeByTeam: { 'team-1': { startDate, endDate } }
    });

    expect(result.events.map((event) => event.id)).toEqual(['game-in-range', 'practice-in-range']);
    expect(result.events.find((event) => event.id === 'practice-in-range')).toMatchObject({
      type: 'practice',
      practiceSessionId: 'session-in-range'
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('drops malformed Firestore schedule event records at the mapper boundary', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-2',
        fields: {
          type: { stringValue: 'game' },
          date: { stringValue: 'not-a-date' },
          location: { integerValue: '42' }
        }
      })
    } as any);

    const result = await loadParentScheduleEventDetail({ uid: 'parent-1', email: 'parent@example.com', roles: [] } as any, {
      teamId: 'team-1',
      eventId: 'game-2',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result.events).toEqual([]);
  });
});

describe('partial parent schedule team failures (#3021)', () => {
  const parentUser = {
    uid: 'parent-1',
    email: 'parent@example.com',
    parentOf: [
      { teamId: 'team-1', playerId: 'p1', playerName: 'Kid One' },
      { teamId: 'team-2', playerId: 'p2', playerName: 'Kid Two' }
    ]
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getStaffTeams).mockReset().mockResolvedValue({ teams: [], isPartial: false });
    vi.mocked(loadManagedTeamsFromNativeCallable).mockReset().mockResolvedValue({ teams: [], isPartial: false });
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: parentUser.parentOf
    } as any);
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({ id: teamId, name: teamId === 'team-1' ? 'Team One' : 'Team Two' }) as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(getDoc).mockImplementation(async (ref: any) => {
      if (ref?.path?.includes('team-1/players/p1')) return playerSnapshot('p1', { id: 'p1', name: 'Kid One', active: true }) as any;
      if (ref?.path?.includes('team-2/players/p2')) return playerSnapshot('p2', { id: 'p2', name: 'Kid Two', active: true }) as any;
      return playerSnapshot('missing', null) as any;
    });
  });

  it('routes distinct direct and projected sources through list, retry, overview, player, detail and count', async () => {
    const url = 'https://calendar.test/team.ics', teamId = 'team-1';
    const event = (id: string) => ({ id, uid: id, summary: id, dtstart: new Date(Date.now() + 3600000), type: 'practice' });
    vi.mocked(getTeam).mockImplementation(async id => ({ id, name: id, hasCalendarSources: true,
      calendarUrls: id === teamId ? [url] : [] }));
    vi.mocked(getGame).mockResolvedValue(null);
    vi.mocked(getGames).mockResolvedValue([]);
    vi.mocked(getCurrentPracticeSessions).mockResolvedValue([]);
    vi.mocked(getCalendarEventTrackingId).mockImplementation(item => (item as { id: string }).id);
    vi.mocked(fetchAndParseCalendar).mockRejectedValueOnce(Error('temporary')).mockResolvedValue([event('direct')]);
    vi.mocked(getPublicTeamCalendarEvents).mockResolvedValue([{ ...event('projected'), isPublicProjection: true }]);
    const opts = { hydrateDetails: false, expandStaffPlayers: false };
    const partial = await loadParentSchedule(parentUser, opts);
    expect(partial).toMatchObject({ isPartial: true, events: [{ teamId: 'team-2', id: 'projected' }] });
    const retry = await loadParentSchedule(parentUser, opts);
    expect(retry.isPartial).toBeFalsy();
    expect(retry.events.map(e => e.id).sort()).toEqual(['direct', 'projected']);
    expect(await loadTeamOverviewSchedule(teamId, teamId, parentUser)).toMatchObject([{ id: 'direct' }]);
    expect(await loadParentPlayerSchedule(parentUser, { ...opts, teamId: 'team-2', playerId: 'p2' }))
      .toMatchObject({ events: [{ id: 'projected' }] });
    expect(await loadParentScheduleEventDetail(parentUser, { ...opts, teamId, eventId: 'direct' }))
      .toMatchObject({ events: [{ id: 'direct' }] });
    expect(await loadTeamUpcomingCount(teamId, parentUser)).toBe(1);
    expect(vi.mocked(fetchAndParseCalendar).mock.calls).toEqual([[url], [url], [url], [url], [url, { forceRefresh: true }]]);
    expect(vi.mocked(getPublicTeamCalendarEvents).mock.calls.map(([team]) => team)).toEqual(Array(3).fill('team-2'));
  });

  it('starts a direct calendar read while stored games and practices are still loading', async () => {
    let resolveGames: ((value: unknown[]) => void) | undefined;
    let resolvePractices: ((value: unknown[]) => void) | undefined;
    let resolveCalendar: ((value: unknown[]) => void) | undefined;
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      name: 'Team One',
      calendarUrls: ['https://calendar.example.com/team-1.ics']
    } as any);
    vi.mocked(getGames).mockImplementation(() => new Promise((resolve) => {
      resolveGames = resolve;
    }) as any);
    vi.mocked(getPracticeSessions).mockImplementation(() => new Promise((resolve) => {
      resolvePractices = resolve;
    }) as any);
    vi.mocked(fetchAndParseCalendar).mockImplementation(() => new Promise((resolve) => {
      resolveCalendar = resolve;
    }) as any);

    const schedule = loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      targetTeamId: 'team-1'
    });

    await vi.waitFor(() => expect(getGames).toHaveBeenCalledWith('team-1', expect.any(Object)));
    try {
      await vi.waitFor(() => {
        expect(fetchAndParseCalendar).toHaveBeenCalledWith('https://calendar.example.com/team-1.ics');
      });
    } finally {
      resolveGames?.([]);
      resolvePractices?.([]);
      await vi.waitFor(() => expect(resolveCalendar).toBeTypeOf('function'));
      resolveCalendar?.([]);
      await schedule;
    }
  });

  it('keeps successful teams visible when one team schedule load fails', async () => {
    vi.mocked(getGames).mockImplementation(async (teamId: string) => {
      if (teamId === 'team-2') {
        throw new Error('permission-denied');
      }
      return [{
        id: 'game-1',
        type: 'game',
        date: new Date('2026-06-25T18:00:00.000Z'),
        opponent: 'Tigers',
        location: 'Main Gym'
      }] as any;
    });

    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(result.children).toEqual(expect.arrayContaining([
      expect.objectContaining({ teamId: 'team-1', playerId: 'p1' }),
      expect.objectContaining({ teamId: 'team-2', playerId: 'p2' })
    ]));
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({
      teamId: 'team-1',
      id: 'game-1',
      opponent: 'Tigers'
    });
    expect(result.isPartial).toBe(true);
  });

  it('loads projected TeamSnap events when the public team boundary hides calendar URLs', async () => {
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      id: teamId,
      name: teamId === 'team-1' ? 'Team One' : 'Team Two',
      hasCalendarSources: teamId === 'team-1'
    }) as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPublicTeamCalendarEvents).mockImplementation(async (teamId: string) => teamId === 'team-1'
      ? [{
          id: 'teamsnap-event-1',
          uid: 'teamsnap-event-1',
          dtstart: new Date('2026-08-08T18:00:00.000Z'),
          dtend: new Date('2026-08-08T20:00:00.000Z'),
          type: 'practice',
          summary: 'Workout',
          location: 'Field 4',
          status: 'SCHEDULED',
          isPublicProjection: true
        }]
      : [] as any);

    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(getPublicTeamCalendarEvents).toHaveBeenCalledTimes(1);
    expect(getPublicTeamCalendarEvents).toHaveBeenCalledWith('team-1', {
      startDate: expect.any(Date),
      endDate: expect.any(Date)
    });
    expect(fetchAndParseCalendar).not.toHaveBeenCalled();
    expect(result.events).toEqual([
      expect.objectContaining({
        teamId: 'team-1',
        type: 'practice',
        date: new Date('2026-08-08T18:00:00.000Z'),
        location: 'Field 4',
        title: 'Workout',
        sourceType: 'calendar',
        sourceLabel: 'Imported calendar',
        isImported: true,
        calendarUrls: []
      })
    ]);
  });

  it('marks the parent schedule partial when a projected calendar read fails', async () => {
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      id: teamId,
      name: teamId === 'team-1' ? 'Team One' : 'Team Two',
      hasCalendarSources: teamId === 'team-1'
    }) as any);
    vi.mocked(getGames).mockImplementation(async (teamId: string) => teamId === 'team-2'
      ? [{
          id: 'game-2',
          type: 'game',
          date: new Date('2026-08-09T18:00:00.000Z'),
          opponent: 'Tigers'
        }]
      : [] as any);
    vi.mocked(getPublicTeamCalendarEvents).mockRejectedValueOnce(new Error('projection unavailable'));

    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(result).toMatchObject({
      isPartial: true,
      events: [expect.objectContaining({ teamId: 'team-2', id: 'game-2' })]
    });
  });

  it('marks a direct TeamSnap calendar failure partial while retaining stored practices', async () => {
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      id: teamId,
      name: teamId === 'team-1' ? 'Team One' : 'Team Two',
      calendarUrls: teamId === 'team-1'
        ? ['https://ical-cdn.teamsnap.com/team_schedule/test.ics']
        : []
    }) as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockImplementation(async (teamId: string) => teamId === 'team-1'
      ? [{
          id: 'practice-session-1',
          eventId: 'practice-1',
          date: new Date('2026-08-05T18:00:00.000Z'),
          title: 'Stored practice',
          location: 'Field 1'
        }]
      : [] as any);
    vi.mocked(fetchAndParseCalendar).mockRejectedValueOnce(new Error('calendar unavailable'));

    const result = await loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      targetTeamId: 'team-1'
    });

    expect(fetchAndParseCalendar).toHaveBeenCalledWith('https://ical-cdn.teamsnap.com/team_schedule/test.ics');
    expect(getTeam).not.toHaveBeenCalledWith('team-2');
    expect(result).toMatchObject({
      isPartial: true,
      events: [expect.objectContaining({
        teamId: 'team-1',
        id: 'practice-1',
        type: 'practice',
        title: 'Stored practice'
      })]
    });
  });

  it('restores calendar import capacity after each queued cross-team wave', async () => {
    const calendarUrlsByTeam = {
      'team-1': Array.from({ length: 26 }, (_, index) => `https://calendar.example.com/team-1-${index}.ics`),
      'team-2': Array.from({ length: 26 }, (_, index) => `https://calendar.example.com/team-2-${index}.ics`)
    };
    const pendingImports: Array<{ url: string; resolve: (events: any[]) => void }> = [];
    let activeImports = 0;
    let maximumActiveImports = 0;
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => ({
      id: teamId,
      name: teamId === 'team-1' ? 'Team One' : 'Team Two',
      calendarUrls: calendarUrlsByTeam[teamId as keyof typeof calendarUrlsByTeam]
    }) as any);
    vi.mocked(getGames).mockImplementation(async (teamId: string) => [{
      id: `stored-${teamId}`,
      type: 'game',
      date: new Date('2026-08-01T18:00:00.000Z'),
      opponent: 'Stored Opponent'
    }] as any);
    vi.mocked(fetchAndParseCalendar).mockImplementation((url: string) => {
      if (activeImports >= 50) {
        return Promise.reject(new Error('Too many calendar imports are already in progress.'));
      }
      activeImports += 1;
      maximumActiveImports = Math.max(maximumActiveImports, activeImports);
      return new Promise((resolve) => {
        pendingImports.push({
          url,
          resolve: (events) => {
            activeImports -= 1;
            resolve(events);
          }
        });
      });
    });

    const loadAndDrainWave = async () => {
      maximumActiveImports = 0;
      const schedulePromise = loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });
      await vi.waitFor(() => expect(pendingImports).toHaveLength(50));
      expect(activeImports).toBe(50);
      expect(maximumActiveImports).toBe(50);

      for (const pendingImport of pendingImports.splice(0)) {
        pendingImport.resolve([{
          uid: pendingImport.url,
          dtstart: new Date('2026-08-02T18:00:00.000Z'),
          summary: 'Imported game',
          location: 'Imported Field'
        }]);
      }
      await vi.waitFor(() => expect(pendingImports).toHaveLength(2));
      for (const pendingImport of pendingImports.splice(0)) {
        pendingImport.resolve([{
          uid: pendingImport.url,
          dtstart: new Date('2026-09-01T18:00:00.000Z'),
          summary: 'Queued imported game',
          location: 'Queued Field'
        }]);
      }

      const result = await schedulePromise;
      expect(activeImports).toBe(0);
      expect(result.events).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'stored-team-1', isDbGame: true }),
        expect.objectContaining({ id: 'stored-team-2', isDbGame: true }),
        expect.objectContaining({ sourceType: 'calendar', isImported: true })
      ]));
      expect(result.events.filter((event) => event.sourceType === 'calendar')).toHaveLength(52);
      expect(result.isPartial).toBe(false);
    };

    await loadAndDrainWave();
    await loadAndDrainWave();
    expect(fetchAndParseCalendar).toHaveBeenCalledTimes(104);
  });

  it('marks an event-detail calendar fallback partial when the requested event cannot load', async () => {
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      name: 'Team One',
      calendarUrls: ['https://ical-cdn.teamsnap.com/team_schedule/test.ics']
    } as any);
    vi.mocked(getGame).mockResolvedValue(null as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(fetchAndParseCalendar).mockRejectedValueOnce(new Error('calendar unavailable'));

    const result = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'teamsnap-event-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(result).toMatchObject({ isPartial: true, events: [] });
    expect(fetchAndParseCalendar).toHaveBeenCalledWith('https://ical-cdn.teamsnap.com/team_schedule/test.ics');
  });

  it('keeps an explicitly targeted team complete when an unrelated parent link is inaccessible', async () => {
    vi.mocked(getTeam).mockImplementation(async (teamId: string) => {
      if (teamId === 'team-2') throw new Error('permission-denied');
      return { id: 'team-1', name: 'Team One', active: true } as any;
    });
    vi.mocked(getGames).mockResolvedValue([{
      id: 'game-target',
      type: 'game',
      date: new Date('2026-07-30T23:00:00.000Z'),
      opponent: 'Target Opponent',
      location: 'Target Field'
    }] as any);

    const result = await loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      targetTeamId: 'team-1'
    });

    expect(getTeam).not.toHaveBeenCalledWith('team-2');
    expect(getDoc).not.toHaveBeenCalledWith(expect.objectContaining({
      path: expect.stringContaining('team-2/players/p2')
    }));
    expect(getGames).toHaveBeenCalledTimes(1);
    expect(getGames).toHaveBeenCalledWith('team-1', expect.any(Object));
    expect(result).toMatchObject({
      isPartial: false,
      children: [expect.objectContaining({ teamId: 'team-1', playerId: 'p1' })],
      events: [expect.objectContaining({
        teamId: 'team-1',
        id: 'game-target',
        opponent: 'Target Opponent'
      })]
    });
  });

  it('shares an in-flight Home staff read with the Teams and Schedule scope loader', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    vi.mocked(getGames).mockResolvedValue([]);
    vi.mocked(loadManagedTeamsFromNativeCallable).mockResolvedValueOnce({ teams: [], isPartial: false });
    let finishStaff!: () => void;
    vi.mocked(getStaffTeams).mockImplementationOnce(() => new Promise((resolve) => {
      finishStaff = () => resolve({ teams: [{ id: 'staff', name: 'Vipers' }], isPartial: false });
    }));
    const home = loadParentSchedule(parentUser, {
      hydrateDetails: false, expandStaffPlayers: false, previewParentChildren: true
    });
    await vi.waitFor(() => expect(getStaffTeams).toHaveBeenCalledTimes(1));
    const scope = loadParentScheduleScope(parentUser);
    finishStaff();
    for (const result of await Promise.all([home, scope])) {
      expect(result.staffTeams).toEqual([{ teamId: 'staff', teamName: 'Vipers' }]);
    }
    expect(getStaffTeams).toHaveBeenCalledTimes(1);
    expect(loadManagedTeamsFromNativeCallable).toHaveBeenCalledTimes(1);
  });

  it('previews verified parent children while staff discovery remains pending', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    let finishStaff!: (value: any) => void;
    vi.mocked(getStaffTeams).mockReturnValueOnce(new Promise((resolve) => { finishStaff = resolve; }) as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    const onPartial = vi.fn();
    let settled = false;
    const pending = loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      onPartial,
      previewParentChildren: true
    }).then((result) => { settled = true; return result; });

    try {
      await vi.waitFor(() => expect(getStaffTeams).toHaveBeenCalled());
      expect(settled).toBe(false);
      expect(onPartial).toHaveBeenCalledWith({
        children: [
          expect.objectContaining({ teamId: 'team-1', playerId: 'p1', isLinkedParentChild: true }),
          expect.objectContaining({ teamId: 'team-2', playerId: 'p2', isLinkedParentChild: true })
        ],
        events: [],
        staffTeams: [],
        isPartial: true
      });
      expect(getGames).not.toHaveBeenCalled();
    } finally {
      finishStaff({ teams: [{ id: 'staff-team', name: 'Staff Team' }], isPartial: false });
      const result = await pending;
      expect(result.staffTeams).toEqual([{ teamId: 'staff-team', teamName: 'Staff Team' }]);
      expect(result.isPartial).toBe(false);
    }
  });

  it.each(['denied-team', 'inactive-player', 'denied-player'])('excludes %s links from the early parent preview', async (failure) => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    if (failure === 'denied-team') {
      vi.mocked(getTeam).mockImplementation(async (teamId: string) => {
        if (teamId === 'team-1') throw new Error('permission-denied');
        return { id: teamId, name: 'Team Two' } as any;
      });
    } else if (failure === 'denied-player') {
      vi.mocked(getDoc).mockImplementation(async (ref: any) => {
        if (ref?.path?.includes('team-1/players/p1')) throw new Error('permission-denied');
        return playerSnapshot('p2', { id: 'p2', name: 'Kid Two', active: true }) as any;
      });
    } else {
      vi.mocked(getDoc).mockImplementation(async (ref: any) => (
        ref?.path?.includes('team-1/players/p1')
          ? playerSnapshot('p1', { id: 'p1', name: 'Kid One', active: false })
          : playerSnapshot('p2', { id: 'p2', name: 'Kid Two', active: true })
      ) as any);
    }
    let finishStaff!: (value: any) => void;
    vi.mocked(getStaffTeams).mockReturnValueOnce(new Promise((resolve) => { finishStaff = resolve; }) as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    const onPartial = vi.fn();
    const pending = loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false, onPartial, previewParentChildren: true });
    try {
      await vi.waitFor(() => expect(getStaffTeams).toHaveBeenCalled());
      expect(onPartial).toHaveBeenCalledTimes(1);
      expect(onPartial.mock.calls[0][0]).toMatchObject({
        children: [expect.objectContaining({ teamId: 'team-2', playerId: 'p2' })],
        staffTeams: [],
        events: [],
        isPartial: true
      });
    } finally {
      finishStaff({ teams: [], isPartial: false });
      const result = await pending;
      expect(result.children).toHaveLength(1);
      expect(result.isPartial).toBe(failure !== 'inactive-player');
      for (const [preview] of onPartial.mock.calls) {
        expect(preview.children.map((child: any) => child.playerId)).toEqual(['p2']);
      }
    }
  });

  it.each([false, true])('gates early previews on the explicit Home opt-in (%s)', async (previewParentChildren) => {
    let finishStaff!: (value: any) => void;
    vi.mocked(getStaffTeams).mockReturnValueOnce(new Promise((resolve) => { finishStaff = resolve; }) as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    const onPartial = vi.fn();
    const pending = loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false, previewParentChildren, onPartial });
    try {
      await vi.waitFor(() => expect(getStaffTeams).toHaveBeenCalled());
      expect(onPartial).toHaveBeenCalledTimes(previewParentChildren ? 1 : 0);
    } finally {
      finishStaff({ teams: [], isPartial: false });
      await pending;
    }
  });

  it('previews native parent children while the shared native staff loader is pending and reconciles staff', async () => {
    (globalThis as any).window.location.protocol = 'capacitor:';
    const nativeProfileLoader = vi.fn(async () => ({ parentOf: parentUser.parentOf }));
    let finishStaff!: (value: any) => void;
    const nativeStaffTeamsLoader = vi.fn(() => new Promise<any>((resolve) => { finishStaff = resolve; }));
    vi.mocked(getGames).mockResolvedValue([] as any);
    const onPartial = vi.fn();
    const pending = loadParentSchedule(parentUser, {
      hydrateDetails: false, expandStaffPlayers: false, previewParentChildren: true,
      nativeProfileLoader, nativeStaffTeamsLoader, onPartial
    });
    try {
      await vi.waitFor(() => expect(nativeStaffTeamsLoader).toHaveBeenCalledTimes(1));
      expect(nativeProfileLoader).toHaveBeenCalledTimes(1);
      expect(loadProfileDocument).not.toHaveBeenCalled();
      expect(onPartial.mock.calls[0][0]).toMatchObject({ children: [expect.objectContaining({ playerId: 'p1' }), expect.objectContaining({ playerId: 'p2' })], staffTeams: [], isPartial: true });
    } finally {
      finishStaff({ teams: [{ id: 'native-staff', name: 'Native Staff' }], isPartial: false });
      const result = await pending;
      expect(result.staffTeams).toEqual([{ teamId: 'native-staff', teamName: 'Native Staff' }]);
      expect(result.isPartial).toBe(false);
      expect(getStaffTeams).not.toHaveBeenCalled();
    }
  });

  it('keeps every preview and the final result incomplete when both staff discovery transports fail', async () => {
    vi.mocked(getStaffTeams).mockRejectedValue(new Error('SDK unavailable'));
    vi.mocked(loadManagedTeamsFromNativeCallable).mockRejectedValue(new Error('HTTP unavailable'));
    vi.mocked(getGames).mockResolvedValue([] as any);
    const onPartial = vi.fn();
    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false, previewParentChildren: true, onPartial });
    expect(onPartial).toHaveBeenCalled();
    expect(onPartial.mock.calls.every(([preview]) => preview.isPartial === true)).toBe(true);
    expect(result).toMatchObject({ isPartial: true, staffTeams: [] });
    expect(result.children).toHaveLength(2);
  });

  it.each([false, true])('reuses only complete parent scopes and filters the early preview to the target (partial=%s)', async (isPartial) => {
    vi.mocked(getStaffTeams).mockResolvedValueOnce({ teams: [], isPartial: false } as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    const onPartial = vi.fn();
    const parentScope = {
      profile: {}, isPartial, staffTeams: [],
      children: [
        { teamId: 'team-1', teamName: 'Trusted Team', playerId: 'trusted', playerName: 'Trusted Child', isLinkedParentChild: true },
        { teamId: 'team-2', teamName: 'Other Team', playerId: 'other', playerName: 'Other Child', isLinkedParentChild: true }
      ]
    };
    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false, previewParentChildren: true, targetTeamId: 'team-1', parentScope, onPartial });
    expect(loadProfileDocument).toHaveBeenCalledTimes(isPartial ? 1 : 0);
    for (const [preview] of onPartial.mock.calls) {
      expect(preview.children).toEqual([expect.objectContaining({ teamId: 'team-1', playerId: isPartial ? 'p1' : 'trusted' })]);
    }
    expect(result.children).toHaveLength(1);
    expect(result.children[0].playerId).toBe(isPartial ? 'p1' : 'trusted');
    expect(getDoc.mock.calls.some(([ref]: any[]) => ref.path.includes('players'))).toBe(isPartial);
  });

  it('streams the player/team shell before every team schedule finishes', async () => {
    vi.mocked(getGames).mockImplementation(async (teamId: string) => ([{
      id: `game-${teamId}`,
      type: 'game',
      date: new Date(teamId === 'team-1' ? '2100-06-25T18:00:00.000Z' : '2100-06-26T18:00:00.000Z'),
      opponent: teamId === 'team-1' ? 'Tigers' : 'Lions',
      location: 'Main Gym'
    }] as any));
    const partials: any[] = [];

    const result = await loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      onPartial: (partial) => partials.push(partial)
    });

    expect(partials[0]).toMatchObject({
      children: [
        expect.objectContaining({ teamId: 'team-1', playerId: 'p1' }),
        expect.objectContaining({ teamId: 'team-2', playerId: 'p2' })
      ],
      events: [],
      isPartial: true
    });
    expect(partials.some((partial) => partial.events.length === 1)).toBe(true);
    expect(partials[partials.length - 1]?.events).toHaveLength(2);
    expect(result.events).toHaveLength(2);
  });

  it('rethrows a typed schedule load error when every team schedule load fails', async () => {
    vi.mocked(getGames).mockRejectedValue(new Error('permission-denied'));

    await expect(loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false })).rejects.toMatchObject({
      name: 'AppServiceError',
      type: 'permission',
      message: 'permission-denied'
    });
  });

});

describe('web-created tournament standings hydration (#1967)', () => {
  const parentUser = {
    uid: 'parent-1',
    email: 'parent@example.com',
    parentOf: [{ teamId: 'team-1', playerId: 'p1', playerName: 'Kid One' }]
  } as any;
  const tournamentGames = [
    {
      id: 'pool-a-1',
      type: 'game',
      date: new Date('2026-06-20T18:00:00.000Z'),
      competitionType: 'tournament',
      status: 'completed',
      homeScore: 3,
      awayScore: 1,
      tournament: {
        poolName: 'Pool A',
        slotAssignments: {
          home: { sourceType: 'team', teamName: 'Tigers' },
          away: { sourceType: 'team', teamName: 'Lions' }
        }
      }
    },
    {
      id: 'pool-a-2',
      type: 'game',
      // Keep this game outside the old +/-14-day detail window. Pool identity,
      // rather than an arbitrary date cutoff, must define the standings input.
      date: new Date('2026-07-21T18:00:00.000Z'),
      competitionType: 'tournament',
      status: 'completed',
      homeScore: 2,
      awayScore: 0,
      tournament: {
        poolName: 'Pool A',
        slotAssignments: {
          home: { sourceType: 'team', teamName: 'Bears' },
          away: { sourceType: 'team', teamName: 'Tigers' }
        }
      }
    }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: parentUser.parentOf } as any);
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      name: 'Tigers',
      standingsConfig: { rankingMode: 'points', points: { win: 3, tie: 1, loss: 0 } }
    } as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getGames).mockImplementation(async (_teamId, options: any = {}) => (
      options.tournamentGroups?.length ? tournamentGames : [tournamentGames[0]]
    ) as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('p1', { id: 'p1', name: 'Kid One', active: true }) as any);
  });

  it('computes windowed schedule standings from the complete bounded tournament pool', async () => {
    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(getGames).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getGames).mock.calls[0][1]).toMatchObject({ startDate: expect.any(Date) });
    expect(vi.mocked(getGames).mock.calls[1][1]).toEqual({
      tournamentGroups: [{ poolName: 'Pool A', divisionName: '' }]
    });
    expect(result.events).toHaveLength(1);
    expect(getScheduleTournamentInfo(result.events[0] as any).standings).toMatchObject({
      groupName: 'Pool A',
      rows: [
        { rank: '1', teamName: 'Bears', record: '1-0', points: 3 },
        { rank: '2', teamName: 'Tigers', record: '1-1', points: 3 },
        { rank: '3', teamName: 'Lions', record: '0-1', points: 0 }
      ]
    });
  });

  it('hydrates a direct tournament detail route from the bounded tournament pool', async () => {
    vi.mocked(getGame).mockResolvedValue(tournamentGames[0] as any);

    const result = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'pool-a-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(getGame).toHaveBeenCalledWith('team-1', 'pool-a-1');
    expect(getGames).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getGames).mock.calls[0][1]).toEqual({
      tournamentGroups: [{ poolName: 'Pool A', divisionName: '' }]
    });
    expect(getScheduleTournamentInfo(result.events[0] as any).standings?.rows).toEqual([
      { rank: '1', teamName: 'Bears', record: '1-0', points: 3 },
      { rank: '2', teamName: 'Tigers', record: '1-1', points: 3 },
      { rank: '3', teamName: 'Lions', record: '0-1', points: 0 }
    ]);
  });

  it('omits derived list standings when the complete group read fails', async () => {
    vi.mocked(getGames)
      .mockResolvedValueOnce([tournamentGames[0]] as any)
      .mockRejectedValueOnce(new Error('pool query unavailable'));

    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(getGames).toHaveBeenCalledTimes(2);
    expect(getScheduleTournamentInfo(result.events[0] as any).standings).toBeNull();
    expect((result.events[0].tournament as Record<string, unknown>)?.computedStandings).toBeUndefined();
  });

  it('preserves inline detail standings when the complete group read fails', async () => {
    const inlineStandings = {
      poolName: 'Published Pool A',
      rows: [{ rank: 1, teamName: 'Published Tigers', wins: 4, losses: 0, points: 12 }],
      isOverridden: true
    };
    vi.mocked(getGame).mockResolvedValue({
      ...tournamentGames[0],
      tournament: { ...tournamentGames[0].tournament, standings: inlineStandings }
    } as any);
    vi.mocked(getGames).mockRejectedValueOnce(new Error('pool query unavailable'));

    const result = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'pool-a-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(getGames).toHaveBeenCalledTimes(1);
    expect((result.events[0].tournament as Record<string, unknown>)?.computedStandings).toBeUndefined();
    expect(getScheduleTournamentInfo(result.events[0] as any).standings).toMatchObject({
      groupName: 'Published Pool A',
      rows: [{ rank: '1', teamName: 'Published Tigers', record: '4-0', points: 12 }]
    });
  });

  it('loads every visible tournament group through one de-duplicated standings call', async () => {
    const poolBGame = {
      ...tournamentGames[0],
      id: 'pool-b-1',
      tournament: { ...tournamentGames[0].tournament, poolName: 'Pool B' }
    };
    vi.mocked(getGames).mockImplementation(async (_teamId, options: any = {}) => (
      options.tournamentGroups?.length ? [tournamentGames[0], poolBGame] : [tournamentGames[0], poolBGame]
    ) as any);

    await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(getGames).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getGames).mock.calls[1][1]).toEqual({
      tournamentGroups: [
        { poolName: 'Pool A', divisionName: '' },
        { poolName: 'Pool B', divisionName: '' }
      ]
    });
  });

  it('uses team-indexed native queries and includes shared tournament games in standings', async () => {
    (globalThis as any).window = { location: { protocol: 'capacitor:' }, setTimeout, clearTimeout } as any;
    vi.mocked(getGame).mockResolvedValue(tournamentGames[0] as any);
    vi.mocked(getGames).mockRejectedValueOnce(new Error('legacy SDK unavailable'));
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token' as any);
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const from = body.structuredQuery.from[0];
      const fieldPath = body.structuredQuery.where.fieldFilter.field.fieldPath;
      if (from.collectionId === 'sharedGames' && fieldPath === 'teamIds') {
        throw new Error('teamIds membership query is not authorized');
      }
      const sharedGameDocument = {
        name: 'projects/allplays-test/databases/(default)/documents/tournaments/t-1/sharedGames/shared-1',
        fields: {
          type: { stringValue: 'game' },
          date: { timestampValue: '2026-07-21T18:00:00.000Z' },
          competitionType: { stringValue: 'tournament' },
          status: { stringValue: 'completed' },
          homeScore: { integerValue: '2' },
          awayScore: { integerValue: '0' },
          homeTeamId: { stringValue: 'team-1' },
          awayTeamId: { stringValue: 'team-2' },
          tournament: {
            mapValue: {
              fields: {
                poolName: { stringValue: 'Pool A' },
                slotAssignments: {
                  mapValue: {
                    fields: {
                      home: { mapValue: { fields: { sourceType: { stringValue: 'team' }, teamName: { stringValue: 'Bears' } } } },
                      away: { mapValue: { fields: { sourceType: { stringValue: 'team' }, teamName: { stringValue: 'Tigers' } } } }
                    }
                  }
                }
              }
            }
          }
        }
      };
      return {
        ok: true,
        json: async () => from.collectionId === 'sharedGames' && fieldPath === 'homeTeamId'
          ? [{ document: sharedGameDocument }]
          : []
      } as any;
    });

    const result = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'pool-a-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    const gameQueryCall = vi.mocked(globalThis.fetch).mock.calls.find(([, init]) => {
      const body = JSON.parse(String(init?.body));
      return body.structuredQuery.from[0].collectionId === 'games';
    }) as [string, RequestInit];
    const [requestUrl, requestInit] = gameQueryCall;
    expect(requestUrl).toContain('/documents/teams/team-1:runQuery');
    expect(requestUrl).not.toContain('/documents/teams/team-1/games');
    const body = JSON.parse(String(requestInit.body));
    expect(body.structuredQuery).toEqual({
      from: [{ collectionId: 'games' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'tournament.poolName' },
          op: 'EQUAL',
          value: { stringValue: 'Pool A' }
        }
      }
    });
    const sharedQueryBodies = vi.mocked(globalThis.fetch).mock.calls
      .map(([, init]) => JSON.parse(String(init?.body)))
      .filter((body) => body.structuredQuery.from[0].collectionId === 'sharedGames');
    expect(sharedQueryBodies).toHaveLength(2);
    expect(sharedQueryBodies.map((body) => body.structuredQuery.where.fieldFilter.field.fieldPath).sort()).toEqual([
      'awayTeamId', 'homeTeamId'
    ]);
    expect(sharedQueryBodies.every((body) => body.structuredQuery.from[0].allDescendants === true)).toBe(true);
    expect(sharedQueryBodies.every((body) => body.structuredQuery.orderBy === undefined)).toBe(true);
    expect(sharedQueryBodies.every((body) => (
      body.structuredQuery.where.fieldFilter.field.fieldPath !== 'date'
    ))).toBe(true);
    expect(getScheduleTournamentInfo(result.events[0] as any).standings?.rows).toEqual([
      { rank: '1', teamName: 'Bears', record: '1-0', points: 3 },
      { rank: '2', teamName: 'Tigers', record: '1-1', points: 3 },
      { rank: '3', teamName: 'Lions', record: '0-1', points: 0 }
    ]);
  });

  it('loads the complete pool with default standings rules when the team has no custom config', async () => {
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      name: 'Tigers'
    } as any);
    vi.mocked(getGame).mockResolvedValue(tournamentGames[0] as any);

    const result = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'pool-a-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(getGame).toHaveBeenCalledWith('team-1', 'pool-a-1');
    expect(getGames).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getGames).mock.calls[0][1]).toEqual({
      tournamentGroups: [{ poolName: 'Pool A', divisionName: '' }]
    });
    expect(getScheduleTournamentInfo(result.events[0] as any).standings?.rows).toEqual([
      { rank: '1', teamName: 'Bears', record: '1-0', points: 3 },
      { rank: '2', teamName: 'Tigers', record: '1-1', points: 3 },
      { rank: '3', teamName: 'Lions', record: '0-1', points: 0 }
    ]);
  });

  it('loads complete legacy division-only standings groups', async () => {
    const divisionGames = tournamentGames.map((game) => ({
      ...game,
      tournament: {
        division: '10U Gold',
        slotAssignments: game.tournament.slotAssignments
      }
    }));
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Tigers' } as any);
    vi.mocked(getGame).mockResolvedValue(divisionGames[0] as any);
    vi.mocked(getGames).mockResolvedValue(divisionGames as any);

    const result = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: 'pool-a-1',
      hydrateDetails: false,
      expandStaffPlayers: false
    });

    expect(vi.mocked(getGames).mock.calls[0][1]).toEqual({
      tournamentGroups: [{ poolName: '', divisionName: '10U Gold' }]
    });
    expect(getScheduleTournamentInfo(result.events[0] as any).standings?.rows).toEqual([
      { rank: '1', teamName: 'Bears', record: '1-0', points: 3 },
      { rank: '2', teamName: 'Tigers', record: '1-1', points: 3 },
      { rank: '3', teamName: 'Lions', record: '0-1', points: 0 }
    ]);
  });
});

describe('team schedule game windowing (#2034)', () => {
  const parentUser = {
    uid: 'parent-1',
    email: 'parent@example.com',
    parentOf: [{ teamId: 'team-1', playerId: 'p1', playerName: 'Kid One' }]
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadProfileDocument).mockResolvedValue({
      parentOf: [{ teamId: 'team-1', playerId: 'p1', playerName: 'Kid One' }]
    } as any);
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Team One' } as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getGames).mockResolvedValue([] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('p1', { id: 'p1', name: 'Kid One', active: true }) as any);
  });

  it.each([
    ['First half.\nSecond half.', 'First half.\nSecond half.'],
    ['', null],
    [undefined, null]
  ])('hydrates the targeted game summary (%j)', async (summary, expected) => {
    vi.mocked(getGame).mockResolvedValue({
      id: 'summary-game',
      type: 'game',
      date: new Date('2026-08-15T18:00:00.000Z'),
      ...(summary === undefined ? {} : { summary })
    } as any);

    const detail = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1', eventId: 'summary-game', hydrateDetails: false, expandStaffPlayers: false
    });
    expect(detail.events[0]?.summary).toBe(expected);
  });

  it.each([
    [undefined, 'QA Opponent', 'QA Opponent'],
    [null, 'QA Opponent', 'QA Opponent'],
    ['', 'QA Opponent', 'QA Opponent'],
    ['QA Opponents', 'QA Opponent', 'QA Opponents'],
    [undefined, undefined, 'TBD']
  ])('uses opponent %s and linked label %s consistently in list and exact detail', async (opponent, opponentTeamName, expected) => {
    const game = {
      id: 'qa-label-gap',
      type: 'game',
      date: new Date('2026-08-15T18:00:00.000Z'),
      status: 'completed',
      opponent,
      opponentTeamName,
      isHome: false,
      awayTeamName: 'Team One'
    };
    vi.mocked(getGame).mockResolvedValue(game as any);
    const detail = await loadParentScheduleEventDetail(parentUser, {
      teamId: 'team-1',
      eventId: game.id,
      hydrateDetails: false,
      expandStaffPlayers: false
    });
    expect(getGame).toHaveBeenCalledWith('team-1', game.id);
    expect(getGames).not.toHaveBeenCalled();

    vi.mocked(getGames).mockResolvedValue([game] as any);
    const list = await loadParentSchedule(parentUser, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      includePastGames: true
    });
    for (const result of [list, detail]) {
      expect(result.events).toEqual([
        expect.objectContaining({ id: game.id, teamId: 'team-1', opponent: expected })
      ]);
    }
  });

  it('windows games to a recent startDate by default', async () => {
    await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });
    expect(getGames).toHaveBeenCalledTimes(1);
    const [teamId, options] = vi.mocked(getGames).mock.calls[0] as [string, any];
    expect(teamId).toBe('team-1');
    expect(options?.startDate).toBeInstanceOf(Date);
    expect(options?.endDate ?? null).toBeNull();
  });

  it('loads full history (no startDate) when includePastGames is set', async () => {
    await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false, includePastGames: true });
    expect(getGames).toHaveBeenCalledTimes(1);
    const [, options] = vi.mocked(getGames).mock.calls[0] as [string, any];
    expect(options?.startDate ?? null).toBeNull();
  });

  it('maps legacy game reads through the schedule event mapper before building parent rows', async () => {
    vi.mocked(getGames).mockResolvedValue([
      {
        id: 'game-1',
        type: 'game',
        date: new Date('2026-06-25T18:00:00.000Z'),
        opponent: 'Tigers',
        liveClockMs: '90000',
        liveClockRunning: 'yes',
        assignments: [{ role: 'Clock', value: 'Open' }]
      },
      {
        id: 'bad-game',
        type: 'game',
        date: 'not-a-date',
        opponent: 'Should drop'
      }
    ] as any);

    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(result.events.map((event) => event.id)).toEqual(['game-1']);
    expect(result.events[0]).toMatchObject({
      opponent: 'Tigers',
      liveClockMs: 90000,
      liveClockRunning: null,
      assignments: [{ role: 'Clock', value: 'Open' }]
    });
  });

  it('C1-9 keeps ordinary exact and nearby display matches across schedule entry points', async () => {
    const teamId = 'team-1', date = new Date('2026-06-24T18:00:00Z');
    const practice = { id: 'practice', type: 'practice', date };
    const sibling = { id: 'near', eventId: 'practice__2026-06-23', date, homePacketContent: { blocks: [{ duration: 5 }] } };
    const exact = { ...sibling, id: 'exact', eventId: 'practice', homePacketContent: { blocks: [{ duration: 8 }] } };
    vi.mocked(getGames).mockResolvedValue([practice]);
    vi.mocked(getGame).mockResolvedValue(practice);
    const options = { teamId, hydrateDetails: false, expandStaffPlayers: false };
    for (const published of [false, true]) {
      vi.mocked(getPracticeSessions).mockResolvedValue((published ? [exact, sibling] : [sibling]));
      vi.mocked(getPracticeSessionByEvent).mockResolvedValue(published ? exact : null);
      const list = await loadParentSchedule(parentUser, options);
      const player = await loadParentPlayerSchedule(parentUser, { ...options, playerId: 'p1' });
      const overview = await loadTeamOverviewSchedule(teamId, teamId, parentUser);
      const detail = await loadParentScheduleEventDetail(parentUser, { ...options, eventId: 'practice' });
      for (const rows of [list.events, player.events, overview]) {
        expect(rows.find(row => row.id === 'practice')).toMatchObject({
          practiceSessionId: published ? 'exact' : 'near', practiceHomePacketSummary: published ? '1 drill · 8 min' : '1 drill · 5 min'
        });
      }
      expect(detail.events[0].practiceSessionId).toBe(published ? 'exact' : null);
    }
  });

  it('keeps recurring practice masters available during windowed schedule loads', async () => {
    vi.mocked(getGames).mockResolvedValue([
      {
        id: 'game-1',
        type: 'game',
        date: new Date('2026-06-25T18:00:00.000Z'),
        opponent: 'Tigers',
        location: 'Field 1'
      },
      {
        id: 'practice-master',
        type: 'practice',
        homeScore: 0, awayScore: 0,
        isSeriesMaster: true,
        recurrence: { freq: 'weekly', interval: 1 },
        date: new Date('2025-01-08T18:00:00.000Z'),
        location: 'North Field',
        title: 'Weekly Practice'
      }
    ] as any);
    vi.mocked(expandRecurrence).mockReturnValue([
      {
        masterId: 'practice-master',
        instanceDate: '2026-06-24',
        date: '2026-06-24T18:00:00.000Z',
        endDate: new Date('2026-06-24T19:30:00.000Z'),
        location: 'North Field',
        title: 'Weekly Practice',
        notes: 'Bring water'
      }
    ] as any);

    const result = await loadParentSchedule(parentUser, { hydrateDetails: false, expandStaffPlayers: false });

    expect(getGames).toHaveBeenCalledTimes(1);
    expect(getDocs).not.toHaveBeenCalled();
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'practice-master__2026-06-24',
        type: 'practice',
        homeScore: null, awayScore: null,
        isDbGame: true,
        location: 'North Field',
        notes: 'Bring water'
      })
    ]));
  });

  it.each(['overnight', 'legacy overnight', 'same day', 'no calculated end'])(
    'maps the occurrence end in schedule list and detail: %s',
    async (mode) => {
      vi.setSystemTime(new Date(2026, 11, 25, 0, 1));
      const expandMock = vi.mocked(expandRecurrence);
      const previousExpand = expandMock.getMockImplementation();
      const { expandRecurrence: actualExpandRecurrence } = await import('../../../../js/utils.js');
      expandMock.mockImplementation(actualExpandRecurrence);
      const overnight = mode !== 'same day';
      const master = {
        id: 'practice-master',
        type: 'practice',
        isSeriesMaster: true,
        recurrence: { freq: 'weekly', byDays: ['TH'], count: 3 },
        date: new Date(2026, 11, 24, 23, 55),
        endDate: overnight ? new Date(2026, 11, 25, 0, 25) : new Date(2026, 11, 24, 23, 59),
        end: new Date(2026, 11, 25, 1),
        startTime: '23:55',
        endTime: mode === 'no calculated end' ? undefined : overnight ? '00:25' : '23:59',
        endDayOffset: mode === 'legacy overnight' ? undefined : Number(overnight),
        overrides: mode === 'overnight' ? {
          '2026-12-31': { startTime: '23:15', endTime: '23:45', endDayOffset: 0 }
        } : {}
      };
      vi.mocked(getGames).mockResolvedValue([master] as any);
      const previousGetGame = vi.mocked(getGame).getMockImplementation();
      vi.mocked(getGame).mockImplementation(async (_teamId, id) => id === master.id ? master as any : null);
      const options = { hydrateDetails: false, expandStaffPlayers: false };
      try {
        const { events } = await loadParentSchedule(parentUser, options);
        for (const [month, day, key] of [[11, 24, '2026-12-24'], [11, 31, '2026-12-31'], [12, 7, '2027-01-07']] as const) {
          const eventId = `practice-master__${key}`;
          const expected = mode === 'no calculated end' ? master.endDate
            : mode === 'overnight' && day === 31 ? new Date(2026, month, day, 23, 45)
              : overnight ? new Date(2026, month, day + 1, 0, 25) : new Date(2026, month, day, 23, 59);
          const detail = await loadParentScheduleEventDetail(parentUser, { ...options, teamId: 'team-1', eventId });
          expect.soft(events.find((event) => event.id === eventId)?.endDate).toEqual(expected);
          expect.soft(detail.events[0]?.endDate).toEqual(expected);
        }
      } finally {
        if (previousExpand) expandMock.mockImplementation(previousExpand);
        else expandMock.mockReset();
        if (previousGetGame) vi.mocked(getGame).mockImplementation(previousGetGame);
        else vi.mocked(getGame).mockReset();
        vi.useRealTimers();
      }
    }
  );

  it('preserves recurrence exception fields when mapping legacy recurring practice masters', () => {
    const mapped = mapScheduleEventRecord({
      id: 'practice-master',
      type: 'practice',
      isSeriesMaster: true,
      recurrence: { freq: 'weekly', interval: 1, byDays: ['WE'] },
      date: new Date('2025-01-08T18:00:00.000Z'),
      end: new Date('2025-01-08T19:30:00.000Z'),
      location: 'North Field',
      locationDetail: 'Court 2',
      title: 'Weekly Practice',
      startTime: '18:00',
      endDayOffset: 1,
      exDates: ['2026-06-17'],
      overrides: {
        '2026-06-24': {
          title: 'Adjusted Practice',
          location: 'South Field'
        }
      }
    });

    expect(mapped).toMatchObject({
      id: 'practice-master',
      locationDetail: 'Court 2',
      startTime: '18:00',
      endDayOffset: 1,
      exDates: ['2026-06-17'],
      overrides: {
        '2026-06-24': {
          title: 'Adjusted Practice',
          location: 'South Field'
        }
      }
    });
  });

  it('preserves trusted public-projection provenance and canonical stat hash fields in mapped game rows', () => {
    const mapped = mapScheduleEventRecord({
      id: 'projected-game-1',
      type: 'game',
      date: new Date('2026-09-01T18:00:00.000Z'),
      trackingEngine: 'diamond-v2',
      diamondScorebookInstanceId: '00000000-0000-4000-8000-000000000001',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondStatConfigSnapshotHash: `sha256:${'f'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      isPublicProjection: true
    });

    expect(mapped).toMatchObject({
      id: 'projected-game-1',
      trackingEngine: 'diamond-v2',
      diamondScorebookInstanceId: '00000000-0000-4000-8000-000000000001',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondStatConfigSnapshotHash: `sha256:${'f'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      isPublicProjection: true
    });
  });

  it('preserves raw replay evidence and shared-game identity while mapping schedule records', () => {
    const rawReplayVideo = { provider: 'vimeo', publicUrl: 'https://vimeo.com/12345' };
    const mapped = mapScheduleEventRecord({
      id: 'shared-game-1',
      type: 'game',
      date: new Date('2026-08-29T18:00:00.000Z'),
      replayVideo: rawReplayVideo,
      recordedVideoUrl: 'https://example.com/older-replay',
      sharedScheduleId: 'shared-schedule-1',
      sharedScheduleSourceTeamId: 'team-1',
      sharedScheduleOpponentTeamId: 'team-2',
      sharedScheduleOpponentGameId: 'game-2',
      hasReplayShareMarker: true,
      isSharedGame: true,
      isCancelled: true,
      deleted: true,
      isDeleted: true,
      status: ' completed ',
      liveStatus: 0
    });

    expect(mapped).toMatchObject({
      id: 'shared-game-1',
      rawReplayState: {
        replayVideo: rawReplayVideo,
        recordedVideoUrl: 'https://example.com/older-replay'
      },
      sharedScheduleId: 'shared-schedule-1',
      sharedScheduleSourceTeamId: 'team-1',
      sharedScheduleOpponentTeamId: 'team-2',
      sharedScheduleOpponentGameId: 'game-2',
      hasReplayShareMarker: true,
      isSharedGame: true,
      isCancelled: true,
      deleted: true,
      isDeleted: true,
      status: 'completed',
      liveStatus: null,
      rawReplayLifecycle: {
        type: 'game',
        status: ' completed ',
        liveStatus: 0
      }
    });
  });
});

describe('resolveCachedParentScheduleEvents (#2649)', () => {
  beforeEach(() => {
    vi.mocked(getCachedAppData).mockReset();
  });

  it('returns every matching child-event row for the route target from cached schedule data', () => {
    vi.mocked(getCachedAppData).mockReturnValue({
      children: [],
      events: [
        { id: 'e1', teamId: 't1', childId: 'c1' },
        { id: 'e1', teamId: 't1', childId: 'c2' },
        { id: 'e2', teamId: 't1', childId: 'c1' },
        { id: 'e1', teamId: 't9', childId: 'c1' }
      ]
    } as never);

    const result = resolveCachedParentScheduleEvents('u1', 't1', 'e1');

    expect(result.map((event) => event.childId)).toEqual(['c1', 'c2']);
    expect(getCachedAppData).toHaveBeenCalledWith('app-schedule-summary:u1');
  });

  it('returns empty without reading the cache when identifiers are blank', () => {
    vi.mocked(getCachedAppData).mockReturnValue({ children: [], events: [{ id: 'e1', teamId: 't1', childId: 'c1' }] } as never);

    expect(resolveCachedParentScheduleEvents('', 't1', 'e1')).toEqual([]);
    expect(resolveCachedParentScheduleEvents('u1', '', 'e1')).toEqual([]);
    expect(resolveCachedParentScheduleEvents('u1', 't1', '')).toEqual([]);
    expect(getCachedAppData).not.toHaveBeenCalled();
  });

  it('returns empty on a cache miss', () => {
    vi.mocked(getCachedAppData).mockReturnValue(null);
    expect(resolveCachedParentScheduleEvents('u1', 't1', 'e1')).toEqual([]);
  });
});

describe('enableRsvpForImportedCalendarEvent', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: ['coach'] } as any;
  const calendarEvent = {
    eventKey: 'team-1::calendar-uid-1::player-1::2026-06-04T18:00:00.000Z::game',
    id: 'calendar-uid-1',
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'game',
    date: new Date('2026-06-04T18:00:00.000Z'),
    endDate: new Date('2026-06-04T20:00:00.000Z'),
    location: 'Main Gym',
    opponent: 'Wolves',
    title: null,
    childId: 'player-1',
    childName: 'Avery',
    isDbGame: false,
    isCancelled: false,
    isImported: true,
    sourceType: 'calendar',
    sourceLabel: 'Imported calendar',
    assignments: []
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1', active: true } as any);
    mocks.transactionGet.mockReset();
    mocks.transactionSet.mockReset();
  });

  it.each([
    ['game', calendarEvent, { type: 'game', opponent: 'Wolves', title: null }],
    ['practice', { ...calendarEvent, type: 'practice', opponent: null, title: 'Skills practice' }, { type: 'practice', opponent: null, title: 'Skills practice' }]
  ])('materializes an imported calendar %s with stable provenance and idempotency', async (_label, event, expectedPayload) => {
    mocks.transactionGet.mockResolvedValueOnce({ exists: () => false });

    const firstId = await enableRsvpForImportedCalendarEvent(event as any, user);
    const firstWrite = mocks.transactionSet.mock.calls[0]?.[1] as any;

    expect(firstId).toMatch(/^calendar_[a-f0-9]{64}$/);
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: `teams/team-1/games/${firstId}` }),
      expect.objectContaining({
        ...expectedPayload,
        homeScore: event.type === 'game' ? 0 : null,
        awayScore: event.type === 'game' ? 0 : null,
        calendarEventUid: 'calendar-uid-1__2026-06-04T18:00:00.000Z',
        source: 'calendar',
        sourceMetadata: {
          sourceType: 'calendar',
          sourceLabel: 'Imported calendar'
        },
        importBatch: expect.objectContaining({
          rowNumber: 1,
          totalCount: 1,
          actionId: expect.stringMatching(/^calendar-materialize:/)
        }),
        createdBy: 'coach-1'
      })
    );

    mocks.transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ importBatch: firstWrite.importBatch })
    });
    const retryId = await enableRsvpForImportedCalendarEvent(event as any, user);

    expect(retryId).toBe(firstId);
    expect(mocks.transactionSet).toHaveBeenCalledTimes(1);
  });

  it('fails closed before writing when the caller cannot manage the team', async () => {
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'another-user', active: true } as any);

    await expect(enableRsvpForImportedCalendarEvent(calendarEvent, user)).rejects.toThrow('permission');
    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
  });

  it('rejects coach-only staff because game creation requires owner/admin access', async () => {
    const coachOnlyUser = { ...user, coachOf: ['team-1'] } as any;
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'another-user', active: true } as any);

    await expect(enableRsvpForImportedCalendarEvent(calendarEvent, coachOnlyUser)).rejects.toThrow('permission');
    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
  });

  it('materializes separate occurrences that reuse the same calendar event ID', async () => {
    mocks.transactionGet.mockResolvedValue({ exists: () => false });
    const laterOccurrence = {
      ...calendarEvent,
      eventKey: 'team-1::calendar-uid-1::player-1::2026-06-11T18:00:00.000Z::game',
      date: new Date('2026-06-11T18:00:00.000Z'),
      endDate: new Date('2026-06-11T20:00:00.000Z')
    };

    const firstId = await enableRsvpForImportedCalendarEvent(calendarEvent, user);
    const laterId = await enableRsvpForImportedCalendarEvent(laterOccurrence, user);

    expect(laterId).not.toBe(firstId);
    expect(mocks.transactionSet).toHaveBeenCalledTimes(2);
    expect(mocks.transactionSet.mock.calls.map((call) => call[0]?.path)).toEqual([
      `teams/team-1/games/${firstId}`,
      `teams/team-1/games/${laterId}`
    ]);
    expect(mocks.transactionSet.mock.calls.map((call) => call[1]?.calendarEventUid)).toEqual([
      'calendar-uid-1__2026-06-04T18:00:00.000Z',
      'calendar-uid-1__2026-06-11T18:00:00.000Z'
    ]);
  });

  it('keeps a later shared-UID occurrence visible after reloading the materialized occurrence', async () => {
    const parent = {
      uid: 'parent-1',
      email: 'parent@example.com',
      parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Avery', teamName: 'Bears' }]
    } as any;
    vi.mocked(loadProfileDocument).mockResolvedValue({ parentOf: parent.parentOf } as any);
    vi.mocked(getTeams).mockResolvedValue([] as any);
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      name: 'Bears',
      ownerId: 'coach-1',
      active: true,
      calendarUrls: ['https://calendar.example.com/bears.ics']
    } as any);
    vi.mocked(getDoc).mockResolvedValue(playerSnapshot('player-1', { id: 'player-1', name: 'Avery', active: true }) as any);
    vi.mocked(getGames).mockResolvedValue([{
      id: 'tracked-first-occurrence',
      type: 'game',
      date: new Date('2026-06-04T18:00:00.000Z'),
      opponent: 'Wolves',
      calendarEventUid: 'calendar-uid-1__2026-06-04T18:00:00.000Z'
    }] as any);
    vi.mocked(getPracticeSessions).mockResolvedValue([] as any);
    vi.mocked(getCalendarEventTrackingId).mockImplementation((event: any) => event.id || event.uid || '');
    vi.mocked(isTrackedCalendarEvent).mockImplementation((event: any, trackedIds: string[]) => (
      trackedIds.includes(event.id || event.uid || '')
    ));
    vi.mocked(fetchAndParseCalendar).mockResolvedValue([
      {
        id: 'calendar-uid-1',
        uid: 'calendar-uid-1',
        summary: 'Bears vs Wolves',
        dtstart: new Date('2026-06-04T18:00:00.000Z'),
        dtend: new Date('2026-06-04T20:00:00.000Z')
      },
      {
        id: 'calendar-uid-1',
        uid: 'calendar-uid-1',
        summary: 'Bears vs Tigers',
        dtstart: new Date('2026-06-11T18:00:00.000Z'),
        dtend: new Date('2026-06-11T20:00:00.000Z')
      }
    ] as any);

    const reloaded = await loadParentSchedule(parent, {
      hydrateDetails: false,
      expandStaffPlayers: false,
      includePastGames: true
    });

    expect(reloaded.events).toHaveLength(2);
    expect(reloaded.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'tracked-first-occurrence', isDbGame: true }),
      expect.objectContaining({
        id: 'calendar-uid-1',
        date: new Date('2026-06-11T18:00:00.000Z'),
        isDbGame: false,
        isImported: true
      })
    ]));

    mocks.transactionGet.mockResolvedValueOnce({ exists: () => false });
    const laterOccurrence = reloaded.events.find((event) => event.date.toISOString() === '2026-06-11T18:00:00.000Z');
    const laterId = await enableRsvpForImportedCalendarEvent({ ...laterOccurrence, opponent: 'Tigers' } as any, user);

    expect(laterId).not.toBe('tracked-first-occurrence');
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: `teams/team-1/games/${laterId}` }),
      expect.objectContaining({ calendarEventUid: 'calendar-uid-1__2026-06-11T18:00:00.000Z' })
    );
  });

  it.each([
    ['already tracked', { isDbGame: true }],
    ['cancelled', { isCancelled: true }],
    ['not a calendar import', { isImported: false, sourceType: 'db' }]
  ])('rejects an invalid %s event before authorization or persistence', async (_label, overrides) => {
    await expect(enableRsvpForImportedCalendarEvent({ ...calendarEvent, ...overrides } as any, user)).rejects.toThrow();
    expect(getTeam).not.toHaveBeenCalled();
    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
  });
});

describe('game replay mutations', () => {
  const manager = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] } as any;
  const videographer = { uid: 'video-1', displayName: 'Camera Helper', email: 'video@example.com', roles: [] } as any;
  const completedGame = {
    id: 'game-1',
    type: 'game',
    date: new Date('2026-08-29T18:00:00.000Z'),
    opponent: 'Wolves',
    status: 'completed',
    liveStatus: 'completed'
  };
  const clearedLegacyReplayAliases = {
    recordedVideo: { __deleteField: true },
    videoReplay: { __deleteField: true },
    replayVideoUrl: { __deleteField: true },
    recordedVideoUrl: { __deleteField: true },
    videoReplayUrl: { __deleteField: true },
    archivedVideoUrl: { __deleteField: true },
    replayVideoPublicUrl: { __deleteField: true },
    replayVideoPosterUrl: { __deleteField: true },
    replayVideoTitle: { __deleteField: true },
    replayVideoDurationMs: { __deleteField: true },
    replayStatus: { __deleteField: true },
    recordedReplayStatus: { __deleteField: true },
    videoReplayStatus: { __deleteField: true },
    replayVideoFallbackDisabled: { __deleteField: true }
  };

  function authorizeSelectedVideographer() {
    vi.mocked(getTeam).mockRejectedValue(new Error('Direct team read denied.'));
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-1',
      delegatedAccess: { videography: true, modes: { videography: 'selected' } },
      teamPermissions: { videography: { mode: 'selected', memberIds: ['video-1'] } }
    } as any);
  }

  function firestoreTimestamp(seconds: number, nanoseconds: number) {
    return {
      seconds,
      nanoseconds,
      toMillis: () => (seconds * 1000) + (nanoseconds / 1_000_000),
      toDate: () => new Date((seconds * 1000) + (nanoseconds / 1_000_000))
    };
  }

  beforeEach(() => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    vi.mocked(getDelegatedTeamContext).mockRejectedValue(new Error('No delegated access.'));
    vi.mocked(getTeam).mockResolvedValue({ id: 'team-1', ownerId: 'coach-1', active: true } as any);
    mocks.transactionGet.mockReset();
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame })
    });
  });

  afterEach(() => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
  });

  it('links canonical replay metadata for a full manager with one game update', async () => {
    const result = await linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc?si=share-token',
      manager,
      { title: `  ${'Vipers replay '.repeat(20)}  `, expectedReplayState: {} }
    );

    expect(mocks.runTransactionMock).toHaveBeenCalledTimes(1);
    expect(mocks.transactionSet).toHaveBeenCalledTimes(1);
    const payload = mocks.transactionSet.mock.calls[0][1] as any;
    expect(payload).toEqual({
      replayVideo: {
        provider: 'youtube',
        videoId: 'PK1HyC37doc',
        embedUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
        publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
        title: expect.any(String),
        status: 'ready',
        linkedBy: 'coach-1',
        linkedAt: expect.any(Date)
      },
      ...clearedLegacyReplayAliases,
      updatedAt: expect.any(Date)
    });
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      payload,
      { merge: true }
    );
    expect(payload.replayVideo.title).toHaveLength(120);
    expect(payload.updatedAt).toBe(payload.replayVideo.linkedAt);
    expect(result).toEqual(payload.replayVideo);
    expect(invalidateCachedAppData).toHaveBeenCalled();
  });

  it('authorizes an exact selected videographer projection', async () => {
    authorizeSelectedVideographer();

    await linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://www.youtube.com/live/PK1HyC37doc',
      videographer
    );

    expect(getDelegatedTeamContext).toHaveBeenCalledWith('team-1', 'game-1');
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      expect.objectContaining({
        replayVideo: expect.objectContaining({ linkedBy: 'video-1', videoId: 'PK1HyC37doc' })
      }),
      { merge: true }
    );
  });

  it('treats a bounded delegated-full projection as full-manager access for nonfinal cleanup', async () => {
    vi.mocked(getTeam).mockRejectedValue(new Error('Direct team read denied.'));
    vi.mocked(getDelegatedTeamContext).mockResolvedValue({
      id: 'team-1',
      delegatedAccess: { full: true }
    } as any);
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        status: 'scheduled',
        liveStatus: 'scheduled',
        replayVideoPublicUrl: 'https://example.com/legacy-replay'
      })
    });

    await removeGameReplayForApp('team-1', 'game-1', videographer, {
      replayVideoPublicUrl: 'https://example.com/legacy-replay'
    });

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      { replayVideo: null, ...clearedLegacyReplayAliases, replayVideoFallbackDisabled: true, updatedAt: expect.any(Date) },
      { merge: true }
    );
  });

  it('does not trust delegated-full fields from a canonical team document', async () => {
    vi.mocked(getTeam).mockResolvedValue({
      id: 'team-1',
      ownerId: 'another-manager',
      delegatedAccess: { full: true },
      isDelegatedTeamContext: true
    } as any);

    await expect(removeGameReplayForApp('team-1', 'game-1', videographer, {
      replayVideoPublicUrl: 'https://example.com/legacy-replay'
    })).rejects.toThrow('You do not have permission to manage this game replay.');

    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
  });

  it('removes the canonical replay and every legacy archive alias with updatedAt', async () => {
    const existingReplay = {
      provider: 'youtube',
      videoId: 'PK1HyC37doc',
      embedUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
      publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
      status: 'ready'
    };
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        replayVideo: existingReplay,
        archivedVideoUrl: 'https://example.com/older-archive'
      })
    });

    const result = await removeGameReplayForApp('team-1', 'game-1', manager, {
      replayVideo: existingReplay,
      archivedVideoUrl: 'https://example.com/older-archive'
    });

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      { replayVideo: null, ...clearedLegacyReplayAliases, replayVideoFallbackDisabled: true, updatedAt: expect.any(Date) },
      { merge: true }
    );
    expect(result).toEqual({ removed: true, updatedAt: expect.any(Date) });
  });

  it('suppresses a historical completed videoUrl without deleting the stream field', async () => {
    const videoUrl = 'https://youtu.be/PK1HyC37doc';
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, liveStatus: 'scheduled', videoUrl })
    });

    await removeGameReplayForApp('team-1', 'game-1', manager, { videoUrl });

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      {
        replayVideo: null,
        ...clearedLegacyReplayAliases,
        replayVideoFallbackDisabled: true,
        updatedAt: expect.any(Date)
      },
      { merge: true }
    );
    expect(mocks.transactionSet.mock.calls[0][1]).not.toHaveProperty('videoUrl');
  });

  it('allows a canonical replay to be removed after the lifecycle is corrected away from final', async () => {
    const existingReplay = {
      provider: 'youtube',
      videoId: 'PK1HyC37doc',
      embedUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
      publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
      status: 'ready'
    };
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, status: 'scheduled', liveStatus: 'scheduled', replayVideo: existingReplay })
    });

    await removeGameReplayForApp('team-1', 'game-1', manager, { replayVideo: existingReplay });

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      { replayVideo: null, ...clearedLegacyReplayAliases, replayVideoFallbackDisabled: true, updatedAt: expect.any(Date) },
      { merge: true }
    );
  });

  it('lets a full manager remove legacy-only archive evidence from a nonfinal game', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        status: 'scheduled',
        liveStatus: 'scheduled',
        replayVideoPublicUrl: 'https://example.com/legacy-replay'
      })
    });

    await removeGameReplayForApp('team-1', 'game-1', manager, {
      replayVideoPublicUrl: 'https://example.com/legacy-replay'
    });

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      { replayVideo: null, ...clearedLegacyReplayAliases, replayVideoFallbackDisabled: true, updatedAt: expect.any(Date) },
      { merge: true }
    );
  });

  it('lets a selected videographer remove legacy-only archive evidence while the game is final', async () => {
    authorizeSelectedVideographer();
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, recordedVideo: { url: 'https://example.com/legacy-replay' } })
    });

    await removeGameReplayForApp('team-1', 'game-1', videographer, {
      recordedVideo: { url: 'https://example.com/legacy-replay' }
    });

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      { replayVideo: null, ...clearedLegacyReplayAliases, replayVideoFallbackDisabled: true, updatedAt: expect.any(Date) },
      { merge: true }
    );
  });

  it.each(['scheduled', 'cancelled'])('does not let a selected videographer remove replay evidence while the game is %s', async (lifecycle) => {
    authorizeSelectedVideographer();
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        status: lifecycle,
        liveStatus: lifecycle,
        replayVideoPublicUrl: 'https://example.com/legacy-replay'
      })
    });

    await expect(removeGameReplayForApp('team-1', 'game-1', videographer, {
      replayVideoPublicUrl: 'https://example.com/legacy-replay'
    })).rejects.toThrow('Only a full team manager can remove a replay while this game is not final.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('requires a final game before writing replay metadata', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, status: 'scheduled', liveStatus: 'scheduled' })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('Mark the game final before linking its replay.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects contradictory completion fields inside the transaction', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, status: 'completed', liveStatus: 'live' })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('Mark the game final before linking its replay.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects lifecycle values whose casing does not match the Rules contract', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, status: 'FINAL', liveStatus: '' })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('Mark the game final before linking its replay.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects mirrored shared-schedule documents at the transaction boundary', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        sharedScheduleId: 'shared-schedule-1',
        sharedScheduleOpponentTeamId: 'team-2',
        sharedScheduleOpponentGameId: 'game-2'
      })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('original team game');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects a detached mirror that retains only its source-team marker at the transaction boundary', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        sharedScheduleId: null,
        sharedScheduleSourceTeamId: 'team-2',
        sharedScheduleOpponentTeamId: null,
        sharedScheduleOpponentGameId: null
      })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('original team game');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each([
    ['sharedGameId', 'central-shared-game'],
    ['sharedGamePath', 'organizations/org-1/sharedGames/game-1'],
    ['_sharedGamePath', 'organizations/org-1/sharedGames/game-1'],
    ['sharedGameId', { malformed: true }],
    ['sharedGameId', '   ']
  ])('rejects a mirror carrying %s at the transaction boundary', async (field, value) => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, [field]: value })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('original team game');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects synthetic shared-game route identifiers at the transaction boundary', async () => {
    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'sharedh_bounded-route-id',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('original team game');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('rejects invalid destinations before authorization or writes', async () => {
    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://www.youtube.com/channel/UCa9ghvbup6VQmnDOdqwYpqQ',
      manager
    )).rejects.toThrow('Paste a complete YouTube video link.');

    expect(getDelegatedTeamContext).not.toHaveBeenCalled();
    expect(getTeam).not.toHaveBeenCalled();
    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('reports a web write failure as unconfirmed', async () => {
    mocks.runTransactionMock.mockRejectedValueOnce(new Error('connection reset'));

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('The replay update could not be confirmed. Refresh this game before trying again.');

    expect(invalidateCachedAppData).not.toHaveBeenCalled();
  });

  it('fails closed when a stale screen would overwrite a newer replay', async () => {
    const displayedReplay = 'https://vimeo.com/old';
    const currentReplay = 'https://vimeo.com/new';
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, recordedVideoUrl: currentReplay })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager,
      { expectedReplayState: { recordedVideoUrl: displayedReplay } }
    )).rejects.toThrow('The linked replay changed since this game loaded.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('treats equivalent Date and Firestore Timestamp replay metadata as the same CAS state', async () => {
    const linkedAt = new Date('2026-08-30T12:00:00.123Z');
    const seconds = Math.floor(linkedAt.getTime() / 1000);
    const expectedReplay = {
      provider: 'youtube',
      videoId: 'PK1HyC37doc',
      publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
      status: 'ready',
      linkedAt
    };
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        replayVideo: {
          ...expectedReplay,
          linkedAt: firestoreTimestamp(seconds, 123_000_000)
        }
      })
    });

    await linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/AaBbCcDdEeF',
      manager,
      { expectedReplayState: { replayVideo: expectedReplay } }
    );

    expect(mocks.transactionSet).toHaveBeenCalledTimes(1);
  });

  it('preserves non-millisecond REST replay timestamp precision through cache and SDK transaction CAS', async () => {
    const linkedAtValue = '2026-08-30T12:00:00.123456789Z';
    const linkedAtSeconds = Math.floor(Date.parse(linkedAtValue) / 1000);
    const mapped = mapScheduleEventDocument({
      name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1',
      fields: {
        type: { stringValue: 'game' },
        date: { timestampValue: '2026-08-29T18:00:00.000Z' },
        status: { stringValue: 'completed' },
        liveStatus: { stringValue: 'completed' },
        replayVideo: {
          mapValue: {
            fields: {
              provider: { stringValue: 'youtube' },
              videoId: { stringValue: 'PK1HyC37doc' },
              publicUrl: { stringValue: 'https://www.youtube.com/watch?v=PK1HyC37doc' },
              status: { stringValue: 'ready' },
              linkedAt: { timestampValue: linkedAtValue }
            }
          }
        }
      }
    });
    const expectedReplayState = JSON.parse(JSON.stringify(mapped?.rawReplayState || {}));
    expect(expectedReplayState.replayVideo.linkedAt).toMatchObject({
      seconds: linkedAtSeconds,
      nanoseconds: 123_456_789
    });
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        replayVideo: {
          provider: 'youtube',
          videoId: 'PK1HyC37doc',
          publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
          status: 'ready',
          linkedAt: firestoreTimestamp(linkedAtSeconds, 123_456_789)
        }
      })
    });

    await linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/AaBbCcDdEeF',
      manager,
      { expectedReplayState }
    );

    expect(mocks.transactionSet).toHaveBeenCalledTimes(1);
  });

  it('preserves browser-cached Firestore Timestamp JSON through replay transaction CAS', async () => {
    const seconds = 1_788_091_200;
    const nanoseconds = 123_456_789;
    const cachedReplayState = JSON.parse(JSON.stringify({
      replayVideo: {
        provider: 'youtube',
        videoId: 'PK1HyC37doc',
        publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
        status: 'ready',
        linkedAt: {
          toJSON: () => ({
            type: 'firestore/timestamp/1.0',
            seconds,
            nanoseconds
          })
        }
      }
    }));
    expect(cachedReplayState.replayVideo.linkedAt).toEqual({
      type: 'firestore/timestamp/1.0',
      seconds,
      nanoseconds
    });
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        replayVideo: {
          provider: 'youtube',
          videoId: 'PK1HyC37doc',
          publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
          status: 'ready',
          linkedAt: firestoreTimestamp(seconds, nanoseconds)
        }
      })
    });

    await linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/AaBbCcDdEeF',
      manager,
      { expectedReplayState: cachedReplayState }
    );

    expect(mocks.transactionSet).toHaveBeenCalledTimes(1);
  });

  it('preserves Timestamp nanoseconds when comparing replay CAS state', async () => {
    const expectedReplay = {
      provider: 'youtube',
      videoId: 'PK1HyC37doc',
      publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
      status: 'ready',
      linkedAt: firestoreTimestamp(1_788_091_200, 123_000_000)
    };
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        replayVideo: {
          ...expectedReplay,
          linkedAt: firestoreTimestamp(1_788_091_200, 123_000_001)
        }
      })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/AaBbCcDdEeF',
      manager,
      { expectedReplayState: { replayVideo: expectedReplay } }
    )).rejects.toThrow('The linked replay changed since this game loaded.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a legacy URL inside an archive object',
      { recordedVideo: { url: 'https://example.com/replay-a' } },
      { recordedVideo: { url: 'https://example.com/replay-b' } }
    ],
    [
      'an unknown provider field inside an archive object',
      { recordedVideo: { url: 'https://example.com/replay', providerOpaque: { version: 1 } } },
      { recordedVideo: { url: 'https://example.com/replay', providerOpaque: { version: 2 } } }
    ],
    [
      'a numeric NaN changing to a string NaN',
      { recordedVideo: { url: 'https://example.com/replay', providerOpaque: Number.NaN } },
      { recordedVideo: { url: 'https://example.com/replay', providerOpaque: 'NaN' } }
    ],
    [
      'numeric negative zero changing to positive zero',
      { recordedVideo: { url: 'https://example.com/replay', providerOpaque: -0 } },
      { recordedVideo: { url: 'https://example.com/replay', providerOpaque: 0 } }
    ]
  ])('fails closed when %s changes after the screen loads', async (_label, expectedReplayState, currentReplayState) => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...completedGame, ...currentReplayState })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager,
      { expectedReplayState }
    )).rejects.toThrow('The linked replay changed since this game loaded.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('includes every playback alias in CAS even when the canonical replay is unchanged', async () => {
    const existingReplay = {
      provider: 'youtube',
      videoId: 'PK1HyC37doc',
      publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
      status: 'ready'
    };
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({
        ...completedGame,
        replayVideo: existingReplay,
        videoReplayUrl: 'https://example.com/archive-added-later'
      })
    });

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/AaBbCcDdEeF',
      manager,
      { expectedReplayState: { replayVideo: existingReplay } }
    )).rejects.toThrow('The linked replay changed since this game loaded.');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });

  it('uses the same transaction on native and never falls back to an unconditional REST patch', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    mocks.runTransactionMock.mockRejectedValueOnce(new Error('native transaction unavailable'));

    await expect(linkGameYouTubeReplayForApp(
      'team-1',
      'game-1',
      'https://youtu.be/PK1HyC37doc',
      manager
    )).rejects.toThrow('The replay update could not be confirmed.');

    expect(capacitorCoreMock.httpPost).not.toHaveBeenCalled();
    expect(mocks.transactionSet).not.toHaveBeenCalled();
  });
});

describe('cancelScheduledGameForApp', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] } as any;
  const event = {
    teamId: 'team-1',
    id: 'game-1',
    type: 'game',
    isDbGame: true,
    isCancelled: false,
    canUpdateScore: true,
    opponent: 'Wolves',
    date: new Date('2026-06-04T18:00:00.000Z')
  } as any;

  beforeEach(() => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    diamondScorebookMock.cancelDiamondGame.mockResolvedValue({
      outcome: 'accepted',
      revision: 4,
      eventId: 'event-4',
      snapshot: null,
      completeness: { status: 'partial', authoritativeRevision: 4, families: {}, omissions: [] }
    });
  });

  it('uses the canonical Diamond command and never writes cancellation fields or falls back to REST', async () => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);

    await cancelScheduledGameForApp(
      {
        ...event,
        trackingEngine: 'diamond-v2',
        isTeamAdmin: true,
        sharedScheduleOpponentTeamId: 'team-2'
      },
      user
    );

    expect(diamondScorebookMock.cancelDiamondGame).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: 'game-1',
      reason: 'Cancelled from schedule management.'
    });
    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
    expect(capacitorCoreMock.httpPost).not.toHaveBeenCalled();
    expect(nativeCallableMock.callNativeFirebaseFunction).not.toHaveBeenCalled();
    expect(vi.mocked(postChatMessage)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postSharedGameCancellationNotification)).not.toHaveBeenCalled();
  });

  it('does not post cancellation chat when the canonical Diamond command is not confirmed', async () => {
    diamondScorebookMock.cancelDiamondGame.mockRejectedValueOnce(new Error('The scorebook could not confirm this request.'));

    await expect(
      cancelScheduledGameForApp({ ...event, trackingEngine: 'diamond-v2', isTeamAdmin: true }, user)
    ).rejects.toThrow('could not confirm');

    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
    expect(vi.mocked(postChatMessage)).not.toHaveBeenCalled();
  });

  it('requires manager access for Diamond cancellation even when the caller can keep score', async () => {
    await expect(
      cancelScheduledGameForApp({ ...event, trackingEngine: 'diamond-v2', isTeamAdmin: false }, user)
    ).rejects.toThrow('Team owner or admin access');

    expect(diamondScorebookMock.cancelDiamondGame).not.toHaveBeenCalled();
    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
  });

  it('does not request a counterpart notice for a linked opponent without reciprocal shared-game metadata', async () => {
    await cancelScheduledGameForApp({ ...event, opponentTeamId: 'team-2' }, user);

    expect(vi.mocked(updateGame)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postChatMessage)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postSharedGameCancellationNotification)).not.toHaveBeenCalled();
  });

  it('does not notify either team when the source SDK write is denied', async () => {
    vi.mocked(updateGame).mockRejectedValueOnce(new Error('Source write denied'));
    await expect(cancelScheduledGameForApp({ ...event, sharedScheduleOpponentTeamId: 'team-2' }, user))
      .rejects.toThrow('Source write denied');
    expect(postChatMessage).not.toHaveBeenCalled();
    expect(postSharedGameCancellationNotification).not.toHaveBeenCalled();
  });

  it('returns a chat warning separately from the completed source write', async () => {
    vi.mocked(updateGame).mockResolvedValueOnce(undefined);
    vi.mocked(postChatMessage).mockRejectedValueOnce(new Error('Chat unavailable'));
    await expect(cancelScheduledGameForApp(event, user)).resolves.toEqual({ cancelled: true, notificationError: 'Chat unavailable' });
    expect(updateGame).toHaveBeenCalledExactlyOnceWith('team-1', 'game-1', {
      status: 'cancelled', liveStatus: 'cancelled', cancelledAt: expect.any(Date), cancelledBy: user.uid
    });
  });

  it.each(['neither', 'source', 'peer'] as const)('checks source and peer REST cancellation separately (%s denied)', async (denied) => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    vi.mocked(updateGame).mockRejectedValueOnce(new Error('SDK unavailable'));
    vi.mocked(postChatMessage).mockResolvedValueOnce(undefined as never);
    vi.mocked(postSharedGameCancellationNotification).mockResolvedValueOnce(undefined as never);
    const source = '/teams/team-1/games/game-1';
    const peer = '/teams/team-2/games/game-2';
    const links = { sharedScheduleId: { stringValue: 'pair' }, sharedScheduleOpponentTeamId: { stringValue: 'team-2' }, sharedScheduleOpponentGameId: { stringValue: 'game-2' } };
    const writes = new Map<string, Record<string, unknown>>();
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      const path = url.pathname.split('/documents')[1];
      expect([source, peer]).toContain(path);
      const method = init.method ?? 'GET';
      calls.push(`${method} ${path}`);
      if (method === 'GET') {
        return new Response(JSON.stringify({ name: url.pathname, fields: path === source ? links : {} }));
      }
      expect(method).toBe('PATCH');
      const fields = JSON.parse(String(init.body)).fields;
      expect(fields).toEqual({
        status: { stringValue: 'cancelled' }, liveStatus: { stringValue: 'cancelled' },
        cancelledAt: { timestampValue: expect.any(String) }, cancelledBy: { stringValue: user.uid }
      });
      expect(url.searchParams.getAll('updateMask.fieldPaths').sort()).toEqual(Object.keys(fields).sort());
      if ((denied === 'source' && path === source) || (denied === 'peer' && path === peer)) {
        return new Response(JSON.stringify({ error: { message: 'Rules denied write' } }), { status: 403 });
      }
      writes.set(path, fields);
      return new Response('{}');
    }));
    try {
      const cancellation = cancelScheduledGameForApp({ ...event, sharedScheduleOpponentTeamId: 'team-2' }, user);
      if (denied === 'source') await expect(cancellation).rejects.toThrow('Rules denied write');
      else await expect(cancellation).resolves.toEqual({ cancelled: true, notificationError: null });
      expect(calls).toEqual([`GET ${source}`, `PATCH ${source}`, ...(denied === 'source' ? [] : [`GET ${peer}`, `PATCH ${peer}`])]);
      expect(writes.has(source)).toBe(denied !== 'source');
      expect(writes.has(peer)).toBe(denied === 'neither');
      expect(postChatMessage).toHaveBeenCalledTimes(denied === 'source' ? 0 : 1);
      expect(postSharedGameCancellationNotification).toHaveBeenCalledTimes(denied === 'source' ? 0 : 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requests a counterpart notice for reciprocal shared-game metadata', async () => {
    await cancelScheduledGameForApp({ ...event, sharedScheduleOpponentTeamId: 'team-2' }, user);

    expect(vi.mocked(postSharedGameCancellationNotification)).toHaveBeenCalledWith(expect.objectContaining({
      teamId: 'team-1',
      gameId: 'game-1',
      counterpartTeamId: 'team-2'
    }));
  });
});

describe('deleteScheduledGameForApp / deleteScheduledPracticeForApp / deleteScheduledPracticeSeriesForApp', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] } as any;
  const game = {
    teamId: 'team-1',
    id: 'game-1',
    type: 'game',
    isDbGame: true,
    isCancelled: true,
    isTeamAdmin: true,
    canUpdateScore: false,
    opponent: 'Wolves',
    date: new Date('2026-06-04T18:00:00.000Z')
  } as any;
  const practice = {
    teamId: 'team-1',
    id: 'practice-1',
    type: 'practice',
    isDbGame: true,
    isCancelled: false,
    isTeamAdmin: true,
    date: new Date('2026-06-04T18:00:00.000Z')
  } as any;

  beforeEach(() => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
  });

  it('hard-deletes a game through legacy deleteGame instead of marking it cancelled', async () => {
    const result = await deleteScheduledGameForApp(game, user);

    expect(result).toEqual({ deleted: true, scope: 'game' });
    expect(vi.mocked(deleteGame)).toHaveBeenCalledWith('team-1', 'game-1');
    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
  });

  it('rejects a scorekeeper without team admin rights', async () => {
    await expect(deleteScheduledGameForApp({ ...game, isTeamAdmin: false, canUpdateScore: true }, user))
      .rejects.toThrow('Team owner or admin access');
    expect(vi.mocked(deleteGame)).not.toHaveBeenCalled();
  });

  it('requires team admin for a Diamond game delete', async () => {
    await expect(deleteScheduledGameForApp({ ...game, trackingEngine: 'diamond-v2', isTeamAdmin: false }, user))
      .rejects.toThrow('Team owner or admin access');
    expect(vi.mocked(deleteGame)).not.toHaveBeenCalled();
  });

  it('hard-deletes a one-off practice through legacy deleteEvent', async () => {
    vi.mocked(getGame).mockResolvedValueOnce({ type: 'practice' });
    const result = await deleteScheduledPracticeForApp(practice, user);

    expect(result).toEqual({ deleted: true, scope: 'practice' });
    expect(vi.mocked(deleteEvent)).toHaveBeenCalledWith('team-1', 'practice-1');
  });

  it('rejects a practice delete when the caller is not a team admin', async () => {
    await expect(deleteScheduledPracticeForApp({ ...practice, isTeamAdmin: false }, user))
      .rejects.toThrow('Team owner or admin access');
    expect(vi.mocked(deleteEvent)).not.toHaveBeenCalled();
  });

  it('refuses to delete a recurring occurrence as a one-off practice', async () => {
    await expect(deleteScheduledPracticeForApp({ ...practice, id: 'series-1__2026-06-04' }, user))
      .rejects.toThrow('recurring practice occurrence');
    expect(vi.mocked(deleteEvent)).not.toHaveBeenCalled();
  });

  it('deletes a whole recurring series through legacy deleteSeries using the master id', async () => {
    vi.mocked(getGame).mockResolvedValueOnce({ type: 'practice', isSeriesMaster: true, recurrence: { freq: 'weekly' } });
    const result = await deleteScheduledPracticeSeriesForApp(
      { ...practice, id: 'series-1__2026-06-04' },
      user
    );

    expect(result).toEqual({ deleted: true, scope: 'practice-series' });
    expect(vi.mocked(deleteSeries)).toHaveBeenCalledWith('team-1', 'series-1');
  });

  it('rejects a series delete without an occurrence and checks the derived master', async () => {
    await expect(deleteScheduledPracticeSeriesForApp(practice, user)).rejects.toThrow('occurrence is required');
    vi.mocked(getGame).mockResolvedValueOnce({ type: 'practice' });
    await expect(deleteScheduledPracticeSeriesForApp({ ...practice, id: 'unrelated__2026-06-04' }, user))
      .rejects.toThrow('Practice series master not found');
    expect(deleteSeries).not.toHaveBeenCalled();
  });

  it('does not delete a master as a one-off practice', async () => {
    vi.mocked(getGame).mockResolvedValueOnce({ type: 'practice', isSeriesMaster: true });
    await expect(deleteScheduledPracticeForApp(practice, user)).rejects.toThrow('one-off');
    expect(deleteEvent).not.toHaveBeenCalled();
  });

  it.each([
    { isImported: true }, { isDbGame: false }, { sourceType: 'practice-session' },
    { id: 'shared_foo' }, { id: 'shared::foo' }, { id: 'sharedh_foo' },
    { teamId: '' }, { id: '' }, { id: 'foo/bar' }, { type: 'other' }
  ])('rejects an unsupported row (%j)', async (overrides) => {
    await expect(deleteScheduledGameForApp({ ...game, ...overrides }, user)).rejects.toThrow('cannot be deleted');
    expect(deleteGame).not.toHaveBeenCalled();
  });

  it('rejects signed-out writes', async () => {
    await expect(deleteScheduledGameForApp(game, { ...user, uid: '' })).rejects.toThrow('Sign in');
    expect(deleteGame).not.toHaveBeenCalled();
  });

  it('excludes one verified date without deleting the series or session', async () => {
    vi.mocked(getGame).mockResolvedValueOnce({ type: 'practice', isSeriesMaster: true, recurrence: {} });
    const occurrence = { ...practice, id: 'series-1__2026-06-04', practiceSessionId: 'session-1' };
    await expect(removeScheduledPracticeDateForApp(occurrence, user)).resolves.toEqual({ deleted: true, scope: 'practice-occurrence' });
    expect(cancelOccurrence).toHaveBeenCalledExactlyOnceWith('team-1', 'series-1', '2026-06-04');
    expect(deleteSeries).not.toHaveBeenCalled();
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(invalidateCachedAppData).toHaveBeenCalledWith(expect.stringContaining(occurrence.id));
    await expect(removeScheduledPracticeDateForApp({ ...occurrence, isCancelled: true }, user)).rejects.toThrow('active recurring');
    expect(cancelOccurrence).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['both deletes succeed', 200, 200],
    ['counterpart denied', 200, 403],
    ['source denied', 403, null]
  ])('makes no duplicate write on native: %s', async (_label, sourceStatus, mirrorStatus) => {
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ name: 'projects/allplays-test/databases/(default)/documents/teams/team-1/games/game-1', fields: {
        sharedScheduleId: { stringValue: 'shared_team-1_game-1' },
        sharedScheduleOpponentTeamId: { stringValue: 'team-2' },
        sharedScheduleOpponentGameId: { stringValue: 'game-2' }
      } }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: sourceStatus }));
    if (mirrorStatus) fetchMock.mockResolvedValueOnce(new Response('{}', { status: mirrorStatus }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = deleteScheduledGameForApp(game, user);
      if (sourceStatus === 200) await expect(result).resolves.toEqual({ deleted: true, scope: 'game' });
      else await expect(result).rejects.toMatchObject({ status: 403 });
      expect(fetchMock.mock.calls.map(([url, init]) => [url.split('/documents/')[1], init.method])).toEqual([
        ['teams/team-1/games/game-1', undefined],
        ['teams/team-1/games/game-1', 'DELETE'],
        ...(mirrorStatus ? [['teams/team-2/games/game-2', 'DELETE']] : [])
      ]);
      expect(deleteGame).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    }
  });
});

describe('completeGameWrapupForApp', () => {
  it.each([[false, false], [true, false], [false, true], [true, true]])(
    'patches only supplied fields and wrap-up attribution (native fallback: %s, generated: %s)',
    async (nativeFallback, generated) => {
      const user = { uid: 'staff-1' } as any;
      const payload = {
        homeScore: 51,
        awayScore: 47,
        postGameNotes: 'Synthetic wrap-up notes.',
        status: 'completed',
        liveStatus: 'completed',
        ...(generated ? { summary: 'Generated recap.', practiceFeedItems: [] } : {})
      };
      vi.mocked(updateGame).mockClear();
      vi.mocked(updateGame).mockResolvedValue(undefined);
      capacitorCoreMock.isNativePlatform.mockReturnValue(nativeFallback);
      const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      try {
        if (nativeFallback) {
          vi.mocked(getNativeAuthIdToken).mockResolvedValueOnce('native-token');
          vi.mocked(updateGame).mockRejectedValueOnce(new Error('SDK unavailable'));
        }
        const result = await completeGameWrapupForApp('team-1', 'game-1', payload, user);
        expect(result).toEqual({ ...payload, wrapupUpdatedBy: user.uid, wrapupUpdatedAt: expect.any(Date) });
        expect(updateGame).toHaveBeenCalledExactlyOnceWith('team-1', 'game-1', result);

        if (!nativeFallback) {
          expect(fetchMock).not.toHaveBeenCalled();
          return;
        }
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(new URL(url).searchParams.getAll('updateMask.fieldPaths').sort()).toEqual(Object.keys(result).sort());
        expect(init.method).toBe('PATCH');
        const { fields } = JSON.parse(String(init.body));
        expect(Object.keys(fields).sort()).toEqual(Object.keys(result).sort());
      } finally {
        capacitorCoreMock.isNativePlatform.mockReturnValue(false);
        vi.unstubAllGlobals();
      }
    }
  );
});

describe('adjustGameScore', () => {
  const user = { uid: 'coach-1', displayName: 'Coach', email: 'coach@example.com', roles: [] } as any;

  beforeEach(() => {
    (globalThis as any).window = { location: { protocol: 'https:' }, setTimeout, clearTimeout } as any;
    vi.clearAllMocks();
    mocks.transactionGet.mockReset();
  });

  it('atomically adds the delta to the authoritative server score', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ homeScore: 10, awayScore: 8 })
    });

    const result = await adjustGameScore('team-1', 'game-1', { homeScore: 2, awayScore: 0 } as any, user);

    expect(mocks.runTransactionMock).toHaveBeenCalledTimes(1);
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      expect.objectContaining({ homeScore: 12, awayScore: 8, scoreUpdatedBy: 'coach-1' }),
      { merge: true }
    );
    expect(result).toMatchObject({ homeScore: 12, awayScore: 8, shared: false });
    // Non-shared games are written once inside the transaction; no absolute mirror write.
    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
  });

  it('applies a negative (undo) delta and never drops the score below zero', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => true,
      data: () => ({ homeScore: 1, awayScore: 0 })
    });

    const result = await adjustGameScore('team-1', 'game-1', { homeScore: -2, awayScore: 0 } as any, user);

    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      expect.objectContaining({ homeScore: 0, awayScore: 0 }),
      { merge: true }
    );
    expect(result).toMatchObject({ homeScore: 0, awayScore: 0 });
  });

  it('is a no-op for a zero delta and does not open a transaction', async () => {
    const result = await adjustGameScore('team-1', 'game-1', { homeScore: 0, awayScore: 0 } as any, user);

    expect(mocks.runTransactionMock).not.toHaveBeenCalled();
    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(result).toMatchObject({ homeScore: null, awayScore: null, shared: false });
  });

  it('mirrors the resolved absolute score inside the transaction for shared-schedule games', async () => {
    mocks.transactionGet.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        homeScore: 4,
        awayScore: 5,
        sharedScheduleId: 'shared_team-1_game-1',
        sharedScheduleOpponentTeamId: 'team-2',
        sharedScheduleOpponentGameId: 'game-2'
      })
    }).mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ homeScore: 5, awayScore: 4 })
    });

    const result = await adjustGameScore('team-1', 'game-1', { homeScore: 0, awayScore: 3 } as any, user);

    expect(result).toMatchObject({ homeScore: 4, awayScore: 8, shared: true });
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-1/games/game-1' }),
      expect.objectContaining({ homeScore: 4, awayScore: 8 }),
      { merge: true }
    );
    expect(mocks.transactionSet).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'teams/team-2/games/game-2' }),
      expect.objectContaining({ homeScore: 8, awayScore: 4 }),
      { merge: true }
    );
    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
  });

  it('rejects a missing game instead of creating a partial score document', async () => {
    mocks.transactionGet.mockResolvedValue({
      exists: () => false,
      data: () => null
    });

    await expect(adjustGameScore('team-1', 'missing-game', { homeScore: 1, awayScore: 0 } as any, user)).rejects.toThrow('Scheduled game not found');

    expect(mocks.transactionSet).not.toHaveBeenCalled();
    expect(vi.mocked(updateGame)).not.toHaveBeenCalled();
  });

  it('rejects when the game or user is missing', async () => {
    await expect(adjustGameScore('', 'game-1', { homeScore: 1, awayScore: 0 } as any, user)).rejects.toThrow('A scheduled game is required');
    await expect(adjustGameScore('team-1', 'game-1', { homeScore: 1, awayScore: 0 } as any, null as any)).rejects.toThrow('Sign in');
  });
});

describe.each(['sdk', 'rest'])('scoped packet %s', route => {
  const path = 'teams/t/practiceSessions/s/packetCompletions/', key = path + 'u__a';
  const grant = { parentOf: ['a', 'b', 'c', 'staff-team-t'].map(playerId => ({ teamId: 't', playerId })),
    parentTeamIds: ['t'], parentPlayerKeys: ['t::a', 't::b', 't::c', 't::staff-team-t'] };
  const event = (childId = 'a', extra = {}): any => ({
    id: 'e', teamId: 't', practiceSessionId: 's', childId, childName: childId, type: 'practice',
    date: new Date(1000), practiceHomePacketSummary: '1 drill', practiceHomePacket: { blocks: [{ duration: 2 }] },
    practicePacketCompletions: [{ childId: 'b', status: 'completed' }], isTeamAdmin: true, ...extra
  });
  const load = async (rows = [event()], root = event()) => (await loadPacket(root, rows, 'u'))!;
  const user: Parameters<typeof markPacket>[1] = { uid: 'u', displayName: '', email: '', roles: ['coach', 'parent'], ...grant };
  const mark = (p: Parameters<typeof markPacket>[0], i = 0) => markPacket(p, user, p.children[i]);
  const done = { parentUserId: 'u', childId: 'a', status: 'completed' };
  const docs = new Map<string, any>(), read = vi.fn(), write = vi.fn();
  const offline = Error('offline internal detail');
  const fields = (data: any): any => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encode(v)]));
  const encode = (v: any): any => Array.isArray(v) ? { arrayValue: { values: v.map(encode) } } :
    v instanceof Date ? { timestampValue: v.toISOString() } : v === null ? { nullValue: null } :
    typeof v === 'object' ? { mapValue: { fields: fields(v) } } : { stringValue: v };
  const request = vi.fn(async (url: string, options: RequestInit) => {
    const name = new URL(url).pathname.slice(4), ref = name.split('/documents/')[1];
    const data = options.body ? await write(ref, decodeFirestoreFields(JSON.parse(String(options.body)).fields)) : await read(ref);
    return data ? new Response(JSON.stringify({ name, fields: fields(data) })) :
      new Response(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'Document (' + name + ') not found.' } }), { status: 404 });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    packetIO.epoch++;
    packetIO.auth.currentUser = { uid: 'u' };
    packetIO.native = route === 'rest';
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    vi.stubGlobal('fetch', request);
    docs.clear();
    docs.set('users/u', grant);
    read.mockReset().mockImplementation(ref => docs.get(ref) ?? null);
    write.mockReset().mockImplementation((ref, data) => docs.set(ref, { ...docs.get(ref), ...data }).get(ref));
    packetIO.get.mockReset().mockImplementation(async ref => {
      const data = await read(ref);
      return { ...playerSnapshot(ref.split('/').pop(), data), metadata: { fromCache: false, hasPendingWrites: false } };
    });
    packetIO.put.mockReset().mockImplementation((t, s, data) => write(
      'teams/' + t + '/practiceSessions/' + s + '/packetCompletions/' + data.parentUserId + '__' + data.childId,
      { ...data, status: 'completed', completedAt: new Date(), updatedAt: new Date() }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    expect(getPracticePacketCompletions).not.toHaveBeenCalled();
    expect(saveProfileDocument).not.toHaveBeenCalled();
  });

  it('returns published drills without fetching parent data for an empty selection', async () => {
    const packet = await load([]);
    expect(packet).toMatchObject({ homePacket: event().practiceHomePacket, children: [], completions: [], unavailableChildIds: [] });
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('C1-9 preserves the scoped link intersection with duplicates and unrelated teams', async () => {
    const other = { teamId: 'other', playerId: 'a' };
    for (const parentOf of [[other], [other, grant.parentOf[1], grant.parentOf[1]], [grant.parentOf[0], other]]) {
      docs.set('users/u', { ...grant, parentOf });
      const result = await load([event(), event('b')], event('a', { childId: null }));
      expect(result.children.map(child => child.id)).toEqual([...new Set(parentOf.filter(link => link.teamId === 't').map(link => link.playerId))]);
    }
  });

  it('filters before deduplication and isolates failed statuses from confirmed absence', async () => {
    docs.set(key, { ...done, id: 'legacy', hidden: 'secret' });
    const rows = [{ practiceSessionId: 'old' }, { teamId: 'x' }, { id: 'x' }, { isStaffTeamScope: true },
      { type: 'game' }, { practiceHomePacket: null }].map(change => event('a', { childName: 'wrong', ...change }));
    for (const failure of [offline, Error('permission-denied'), Error('timeout'), { ...done, childId: 'x' }]) {
      read.mockClear().mockImplementation(ref => {
        if (ref !== path + 'u__c') return docs.get(ref) ?? null;
        if (failure instanceof Error) throw failure;
        return failure;
      });
      const p = await load([...rows, event(), event('b'), event(), event('c'), event('staff-team-t'), event('x'), event(' a')]);
      const expectedReads = ['users/u', key, path + 'u__b', path + 'u__c'];
      if (route === 'sdk' && failure instanceof Error && (failure === offline || failure.message === 'timeout')) {
        expectedReads.push(path + 'u__c');
      }
      expect(read.mock.calls.flat()).toEqual(expectedReads);
      expect(p.children).toEqual(['a', 'b', 'c'].map(id => ({ id, name: id })));
      expect(p.completions).toEqual([{ ...done, id: 'u__a', parentName: null, childName: null }]);
      expect(p.unavailableChildIds).toEqual(['c']);
      expect(JSON.stringify(p)).not.toContain('secret');
    }
    for (const practiceSessionId of [undefined, null]) {
      const row = event('a', { practiceSessionId });
      expect((await load([row], row)).sessionId).toBe('e');
      expect(read).toHaveBeenLastCalledWith(key.replace('/s/', '/e/'));
    }
  });

  it('requires valid published scope, explicit rows and fresh links, regardless of role', async () => {
    for (const change of [{ practiceHomePacket: { blocks: [] } }, { practiceHomePacketSummary: null }, { type: 'game' }])
      expect(await load([], event('a', change))).toBeNull();
    for (const field of ['teamId', 'id', 'practiceSessionId', 'childId'])
      for (const bad of ['', ' s', '..', 'x/y']) await expect(load([], event('a', { [field]: bad }))).rejects.toThrow();
    for (const bad of [undefined, null, {}]) await expect(loadPacket(event(), bad as never, 'u')).rejects.toThrow();
    for (const uid of ['', ' u', 'other']) await expect(loadPacket(event(), [event()], uid)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect((await load([event()], event('a', { isStaffTeamScope: true }))).children).toEqual([]);
    for (const rows of [[], [event('b')]]) expect((await load(rows)).children).toEqual([]);
    const p = await load();
    read.mockClear();
    for (const field of Object.keys(grant)) {
      docs.set('users/u', { ...grant, [field]: [] });
      expect((await load()).children).toEqual([]);
      await expect(mark(p)).rejects.toThrow();
      docs.set('users/u', { ...grant, [field]: null });
      await expect(load()).rejects.toThrow();
    }
    for (const role of ['admin', 'owner', 'coach', 'assistant', 'scorekeeper', 'volunteer', 'player', 'visitor']) {
      docs.set('users/u', { ...grant, role, parentOf: [{ teamId: 't', childId: 'a' }, { teamId: 'x', playerId: 'a' }, grant.parentOf[1]] });
      expect((await load([event(), event('b')])).children).toEqual([]);
    }
    docs.set('users/u', {});
    expect((await load()).children).toEqual([]);
    docs.clear();
    await expect(load()).rejects.toThrow();
    read.mockRejectedValue(offline);
    await expect(load()).rejects.toThrow('Could not load practice packet. Please try again.');
    expect(new Set(read.mock.calls.flat())).toEqual(new Set(['users/u']));
    expect(write).not.toHaveBeenCalled();
  });

  function pause(mock: typeof read) {
    let resume!: (value: unknown) => void, start!: () => void;
    const started = new Promise<void>(r => { start = r; });
    mock.mockImplementationOnce(() => new Promise(resolve => { resume = resolve; start(); }));
    return { started, resume: (v: unknown) => resume(v) };
  }

  it('binds snapshots and shares only valid same-target marks until confirmed', async () => {
    const row = event(), label = '球'.repeat(300), who = { ...user, displayName: label };
    read.mockResolvedValueOnce(grant).mockRejectedValueOnce(Error('permission-denied'));
    const loading = load([row, event('b')], row);
    row.date.setTime(0);
    row.practiceHomePacket.blocks[0].duration = 4;
    row.teamId = row.childName = row.childId = 'x';
    const p = await loading, second = await load(), child = p.children[0];
    expect(p).toMatchObject({ date: new Date(1000), homePacket: { blocks: [{ duration: 2 }] }, unavailableChildIds: ['a'] });
    docs.set(key, { other: 'kept' });
    docs.set(path + 'v__a', { ...done, parentUserId: 'v' });
    const gate = pause(read), saving = markPacket(p, who, child), joined = mark(second);
    who.uid = who.displayName = child.name = 'changed';
    await gate.started;
    for (const attempt of [mark({ ...p }), markPacket(p, user, { ...child }), markPacket(p, who, child), markPacket(p, user, second.children[0])])
      await expect(attempt).rejects.toThrow();
    child.id = 'b';
    await expect(mark(p)).rejects.toThrow();
    p.sessionId = 'other';
    await expect(mark(p, 1)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    gate.resume(grant);
    expect(await saving).toEqual(await joined);
    const data = { parentUserId: 'u', childId: 'a', parentName: label, childName: 'a' };
    const stored = { ...data, status: 'completed', completedAt: expect.any(Date), updatedAt: expect.any(Date) };
    expect(write.mock.calls).toEqual([[key, stored]]);
    expect(docs.get(key)).toEqual({ ...stored, other: 'kept' });
    if (route === 'sdk') expect(packetIO.put.mock.calls).toEqual([['t', 's', data]]);
    else {
      const [url, options] = request.mock.calls.find(([, o]) => o.method === 'PATCH')!;
      expect(new URL(url).searchParams.getAll('updateMask.fieldPaths').sort()).toEqual(Object.keys(stored).sort());
      expect(JSON.parse(String(options.body)).fields.completedAt.timestampValue).toMatch(/Z$/);
    }
    const reopened = await load([event(), event('b', { childName: '' })], event('a', { childId: null }));
    expect(reopened.completions).toEqual([{ ...stored, id: 'u__a' }]);
    await Promise.all([mark(reopened), mark(reopened, 1)]);
    expect(write.mock.calls.map(([k]) => k)).toEqual([key, key, path + 'u__b']);
    expect(docs.get(key).parentName).toBe('Parent');
    expect(docs.get(path + 'u__b').childName).toBeNull();
    packetIO.auth.currentUser = { uid: 'v' };
    docs.set('users/v', { ...grant, parentTeamIds: ['t', 'x'], parentOf: [...grant.parentOf, { teamId: 'x', playerId: 'a' }] });
    const other = (await loadPacket(event(), [event()], 'v'))!;
    expect(other.completions[0].parentUserId).toBe('v');
    await markPacket(other, { ...user, uid: 'v' }, other.children[0]);
    expect(write.mock.calls[3][0]).toBe(path + 'v__a');
  });

  if (route === 'rest') it('allows a fresh explicit mark after native setup fails before PATCH', async () => {
    const p = await load();
    packetIO.token.mockResolvedValueOnce('test').mockRejectedValueOnce(offline);
    await expect(mark(p)).rejects.toThrow(/packet/i);
    expect(write).not.toHaveBeenCalled();
    read.mockClear();
    expect(await mark(p)).toMatchObject(done);
    expect(read.mock.calls).toEqual([['users/u']]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(docs.get(key)).toMatchObject(done);
  });

  it('rechecks uncertain merges without replaying or reporting pending absence', async () => {
    const p = await load();
    vi.useFakeTimers({ now: new Date('2026-01-01T03:00:00-06:00') });
    vi.stubGlobal('window', { location: { protocol: 'https:' }, setTimeout, clearTimeout });
    read.mockResolvedValueOnce(grant);
    const initial = pause(read), loading = load();
    await initial.started;
    const late = pause(write), pending = expect(mark(p)).rejects.toThrow(/packet/i);
    await late.started;
    initial.resume(null);
    expect((await loading).unavailableChildIds).toEqual(['a']);
    expect((await load()).unavailableChildIds).toEqual(['a']);
    read.mockResolvedValueOnce(grant);
    const reconciliation = pause(read);
    await vi.advanceTimersByTimeAsync(15001);
    await reconciliation.started;
    const joined = expect(mark(p)).rejects.toThrow(/packet/i);
    reconciliation.resume(null);
    await Promise.all([pending, joined]);
    const next = await load();
    expect(next.unavailableChildIds).toEqual(['a']);
    read.mockResolvedValueOnce(grant).mockRejectedValueOnce(offline);
    await expect(mark(next)).rejects.toThrow();
    docs.set(key, done);
    late.resume(done);
    expect((await mark(next)).id).toBe('u__a');
    expect(write).toHaveBeenCalledTimes(1);
    docs.delete(key);
    write.mockRejectedValueOnce(offline);
    await expect(mark(p)).rejects.toThrow();
    read.mockResolvedValueOnce(grant).mockResolvedValueOnce(null).mockResolvedValueOnce({});
    await expect(mark(p)).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(2);
    write.mockImplementationOnce(() => { docs.set(key, done); throw offline; });
    expect((await mark(p)).id).toBe('u__a');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it.each(['profile', 'status', 'grant', 'write', 'reconcile'])('retires late %s outcomes independently', async stage => {
    for (const reject of [false, true]) for (const uid of ['', 'v', 'u']) {
      const p = await load();
      if (stage === 'status' || stage === 'reconcile') read.mockResolvedValueOnce(grant);
      if (stage === 'reconcile') {
        write.mockRejectedValueOnce(offline);
        read.mockResolvedValueOnce(grant);
      }
      const old = pause(stage === 'write' ? write : read);
      const result = expect(stage === 'profile' || stage === 'status' ? load() : mark(p)).rejects.toThrow(/session/i);
      await old.started;
      packetIO.epoch++;
      packetIO.auth.currentUser = { uid };
      await expect(mark(p)).rejects.toThrow();
      packetIO.auth.currentUser = { uid: 'u' };
      const fresh = await load(), gate = pause(read), saving = mark(fresh);
      await gate.started;
      if (reject) { gate.resume(grant); await saving; }
      const count = write.mock.calls.length;
      old.resume(reject ? Promise.reject(offline) : stage === 'profile' || stage === 'grant' ? grant : done);
      await result;
      expect(write).toHaveBeenCalledTimes(count);
      if (!reject) {
        const joined = mark(fresh);
        gate.resume(grant);
        await Promise.all([saving, joined]);
        expect(write).toHaveBeenCalledTimes(count + 1);
      }
    }
  });

  if (route === 'sdk') it('recovers native membership on load and rechecks before a single SDK mark', async () => {
    const profile = { ...grant, parentOf: [] }, player = 'teams/t/players/a';
    const rows = [event('a', { isLinkedParentChild: true })];
    const failPlayer = () => read.mockResolvedValueOnce(profile).mockRejectedValueOnce({ code: 'unavailable' });
    docs.set(player, { parentUserId: 'u' });
    failPlayer();
    const packet = await load(rows);
    expect(packet.children).toEqual([{ id: 'a', name: 'a' }]);
    expect(packetIO.get.mock.calls.flat()).toEqual(['users/u', player, key]);
    expect(write).not.toHaveBeenCalled();
    docs.set(player, { parentUserId: 'other' });
    failPlayer();
    await expect(mark(packet)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    docs.set(player, { parentUserId: 'u' });
    failPlayer();
    await mark(packet);
    expect(docs.get(key)).toMatchObject(done);
    expect(packetIO.put).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(request.mock.calls.map(([url, options]) => [url.split('/documents/')[1], options.method]))
      .toEqual(Array(3).fill([player, 'GET']));
  });

  if (route === 'sdk') it('retires late REST membership responses before saving', async () => {
    for (const reject of [false, true]) {
      const packet = await load([event('a', { isLinkedParentChild: true })]);
      read.mockResolvedValueOnce({ ...grant, parentOf: [] }).mockRejectedValueOnce(offline);
      const gate = pause(read);
      const pending = expect(mark(packet)).rejects.toThrow();
      await gate.started;
      packetIO.epoch++;
      gate.resume(reject ? Promise.reject(offline) : { parentUserId: 'u' });
      await pending;
      expect(write).not.toHaveBeenCalled();
    }
  });

  if (route === 'sdk') it('does not retry refused or web membership reads', async () => {
    const rows = [event('a', { isLinkedParentChild: true })];
    for (const native of [true, false]) {
      capacitorCoreMock.isNativePlatform.mockReturnValue(native);
      read.mockResolvedValueOnce({ ...grant, parentOf: [] })
        .mockRejectedValueOnce(native ? { code: 'permission-denied', message: 'offline' } : offline);
      expect(await load(rows)).toMatchObject({ children: [], statusUnavailable: true });
    }
    expect(request).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  if (route === 'sdk') it('recovers only the failed native completion read over REST', async () => {
    docs.set(key, done);
    read.mockResolvedValueOnce(grant).mockRejectedValueOnce({ code: 'unavailable' });
    const packet = await load([event(), event('b')]);
    expect(packet).toMatchObject({ completions: [done], unavailableChildIds: [] });
    expect(packetIO.get.mock.calls.map(([ref]) => ref)).toEqual(['users/u', key, path + 'u__b']);
    expect(request.mock.calls.map(([url, options]) => [url.split('/documents/')[1], options.method])).toEqual([[key, 'GET']]);
    expect(write).not.toHaveBeenCalled();
  });

  if (route === 'sdk') it('does not retry refused completion reads or web reads over REST', async () => {
    read.mockResolvedValueOnce(grant).mockRejectedValueOnce({ code: 'permission-denied', message: 'offline' });
    expect((await load()).unavailableChildIds).toEqual(['a']);
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    read.mockResolvedValueOnce(grant).mockRejectedValueOnce(offline);
    expect((await load()).unavailableChildIds).toEqual(['a']);
    expect(request).not.toHaveBeenCalled();
  });

  if (route === 'sdk') it('selects fallback only for packaged profile transport failures', async () => {
    const denied = Object.assign(Error('offline'), { code: 'firestore/permission-denied' });
    const p = await load();
    for (const error of [denied, { code: 'unauthenticated', message: 'offline' }, { code: 'invalid-argument', message: 'timeout' }, Error('invalid')]) {
      packetIO.get.mockRejectedValueOnce(error);
      await expect(load()).rejects.toThrow();
    }
    packetIO.put.mockRejectedValueOnce(denied);
    await expect(mark(p)).rejects.toThrow();
    await mark(p);
    expect(packetIO.put).toHaveBeenCalledTimes(2);
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
    packetIO.get.mockRejectedValueOnce(offline);
    await expect(load()).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    capacitorCoreMock.isNativePlatform.mockReturnValue(true);
    packetIO.get.mockRejectedValueOnce(offline);
    await mark(p);
    expect(request.mock.calls.map(([, o]) => o.method)).toEqual(['GET', 'PATCH']);
    packetIO.get.mockRejectedValueOnce({ code: 'unavailable' });
    const gate = pause(read), pending = expect(load()).rejects.toThrow(/session/i);
    await gate.started;
    packetIO.epoch++;
    gate.resume(grant);
    await pending;
    expect(request).toHaveBeenCalledTimes(3);
  });
});

describe('opt-in tracker inventory', () => {
  it('does not accept a readable team and a stale app admin flag as inventory admission', async () => {
    const { loadScheduleStatTrackerConfigsForApp } = await import('./scheduleService');
    const { getConfigs } = await import('./adapters/legacyScheduleDb');
    vi.mocked(getTeam).mockResolvedValueOnce({ id: 'team', ownerId: 'other' });
    const user = { uid: 'u', displayName: '', email: '', roles: [], isAdmin: true };
    await expect(loadScheduleStatTrackerConfigsForApp('team', user, {
      purpose: 'single-create', isCurrent: () => true
    })).rejects.toThrow('Tracker inventory unavailable.');
    expect(getConfigs).not.toHaveBeenCalled();
  });
});

it('matches the Classic complete-snapshot clock on a Hub clock payload', async () => {
  const { ConfigRevision, readStandardLineup } = await import('./standardLineup');
  const { Timestamp } = await vi.importActual<typeof import('@legacy/vendor/firebase-firestore.js')>(
    '@legacy/vendor/firebase-firestore.js'
  );
  const now = Date.parse('2026-06-12T04:00:15.000Z');
  const clock = {
    liveClockMs: 120000,
    liveClockRunning: true,
    liveClockPeriod: 'OT2',
    liveClockUpdatedAt: Timestamp.fromMillis(now - 15000)
  };
  const identity = { uid: 'uid', email: null, emailVerified: false };
  const doc = (id: string, path: string, data: Record<string, unknown>) => ({ id, path, data, current: true });
  const empty = { current: true, complete: true, docs: [] };
  const result = readStandardLineup({
    now,
    expected: { identity, teamId: 't', gameId: 'g', configId: 'c', revision: new ConfigRevision({}) },
    auth: { current: true, identity },
    team: doc('t', 'teams/t', { ownerId: 'uid' }),
    game: doc('g', 'teams/t/games/g', { ...clock, date: now, statTrackerConfigId: 'c', liveLineup: { onCourt: [] } }),
    role: doc('uid', 'users/uid', {}),
    config: doc('c', 'statTrackerConfigs/c', {}),
    roster: empty,
    history: empty,
    detail: { teamId: 't', id: 'g', type: 'game', isDbGame: true, canUpdateScore: true, complete: true, displayedPlayerIds: [] }
  }).result;
  const { persistedClockMs, effectiveClockMs, period, running } = resolveLiveGameClockSnapshot(clock, new Date(now));
  expect(result).toMatchObject({ status: 'confirmed', clock: { persistedClockMs, effectiveClockMs, period, running } });
});

describe('tracker display options are not exact evidence', () => {
  const user = { uid: 'u', displayName: '', email: '', roles: [] };
  const event = { teamId: 't', type: 'game' as const, isDbGame: true, isCancelled: false, canUpdateScore: true };
  const definition = { id: 'effort', label: 'WR', visibility: 'private', formula: 'PTS/2', type: 'derived' };
  const assigned = { name: 'Z', columns: ['PTS', 'WR'], statDefinitions: [definition] };
  const first = Array.from({ length: 100 }, (_, i) => ({ id: 'a' + i, name: 'A' + i }));
  const path = 'teams/t/statTrackerConfigs';
  const sdkSource = readFileSync(resolve(testDir, '../../../../js/db.js'), 'utf8');
  const body = sdkSource.slice(sdkSource.indexOf('async function getConfigs('), sdkSource.indexOf('export async function createConfig('));
  const score = async (patch = {}) =>
    (await import('./scheduleService')).loadScorekeeperStatTrackerConfigsForApp('t', user, { ...event, ...patch });
  const staff = async () => (await import('./scheduleService')).loadScheduleStatTrackerConfigsForApp('t', user);

  beforeEach(async () => {
    const { getConfigs } = await import('./adapters/legacyScheduleDb');
    vi.mocked(getConfigs).mockReset();
    vi.mocked(getTeam).mockResolvedValue({ id: 't', ownerId: 'u' });
    vi.mocked(getNativeAuthIdToken).mockResolvedValue('synthetic');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('offline')));
  });
  afterEach(async () => {
    const { getConfigs } = await import('./adapters/legacyScheduleDb');
    vi.mocked(getConfigs).mockReset().mockResolvedValue([]);
    vi.mocked(getTeam).mockReset();
    vi.mocked(getNativeAuthIdToken).mockReset();
    vi.unstubAllGlobals();
    capacitorCoreMock.isNativePlatform.mockReturnValue(false);
  });

  it('rejects nonstaff and ineligible events before listing', async () => {
    const { getConfigs } = await import('./adapters/legacyScheduleDb');
    const service = await import('./scheduleService');
    vi.mocked(getTeam).mockResolvedValue({ id: 't', ownerId: 'other' });
    await expect(staff()).rejects.toThrow(/permission/);
    await expect(service.loadScheduleStatTrackerConfigsForApp('t', null)).rejects.toThrow(/sign in/);
    await expect(service.loadScorekeeperStatTrackerConfigsForApp('t', null, event)).rejects.toThrow(/sign in/);
    for (const patch of [
      { teamId: 'other' },
      { isCancelled: true },
      { isDbGame: false },
      { type: 'practice' },
      { canUpdateScore: false }
    ]) {
      await expect(score(patch)).rejects.toThrow(/permission/);
    }
    expect(getConfigs).not.toHaveBeenCalled();
  });

  for (const native of [false, true])
    it('keeps actual mapping and paging for both roles, native=' + native, async () => {
      const { getConfigs } = await import('./adapters/legacyScheduleDb');
      const { normalizeStatTrackerConfig } = await import('./adapters/legacyStatConfig');
      const { buildStandardTrackerColumns } = await import('./standardTrackerViewModel');
      const { canDisplayPlayerStatRoute, checkPlayerStatFreshness } = await import('./adapters/legacyPlayerStatVisibility');
      const docs = [
        ...first.map(({ id, name }, i) => ({
          id,
          data: () => ({
            name,
            ...(i === 0 ? { columns: false, statDefinitions: 'bad' } : i === 1 ? { statDefinitions: [{ ...definition, scope: ' ' }] } : {})
          })
        })),
        { id: 'z', data: () => assigned }
      ];
      const get = new Function(
        'normalizeStatTrackerConfig',
        'collection',
        'orderBy',
        'limitQuery',
        'query',
        'db',
        'getDocs',
        body + '; return getConfigs;'
      )(
        normalizeStatTrackerConfig,
        (_: unknown, key: string) => key,
        String,
        Number,
        (key: string, sort: string, limit: number) => ({ key, sort, limit }),
        {},
        async ({ limit }: { limit?: number }) => ({ docs: docs.slice(0, limit) })
      );
      const document = (id: string, name: string) => ({
        name: 'projects/demo-test/databases/(default)/documents/' + path + '/' + id,
        fields: { name: { stringValue: name } }
      });
      const last = document('z', 'Z');
      const row = {
        ...last,
        fields: {
          ...last.fields,
          columns: { arrayValue: { values: assigned.columns.map((stringValue) => ({ stringValue })) } },
          statDefinitions: {
            arrayValue: {
              values: [
                { mapValue: { fields: Object.fromEntries(Object.entries(definition).map(([key, stringValue]) => [key, { stringValue }])) } }
              ]
            }
          }
        }
      };
      const page = first.map(({ id, name }, i) => {
        const item = document(id, name);
        if (i === 0) Object.assign(item.fields, { columns: { booleanValue: false }, statDefinitions: { stringValue: 'bad' } });
        if (i === 1)
          Object.assign(item.fields, {
            statDefinitions: {
              arrayValue: {
                values: [
                  {
                    mapValue: {
                      fields: {
                        id: { stringValue: 'effort' },
                        scope: { stringValue: ' ' },
                        visibility: { stringValue: 'private' }
                      }
                    }
                  }
                ]
              }
            }
          });
        return item;
      });
      let fail = false;
      const request = vi.fn(async (input: string) => {
        const next = new URL(input).searchParams.get('pageToken');
        if (fail && next) throw Error('offline');
        return { ok: true, json: async () => (next ? { documents: [row] } : { documents: page, nextPageToken: 'more' }) };
      });
      vi.stubGlobal('fetch', request);
      if (native) {
        capacitorCoreMock.isNativePlatform.mockReturnValue(true);
        vi.mocked(getConfigs).mockRejectedValue(Error('unavailable'));
      } else vi.mocked(getConfigs).mockImplementation(get);

      for (const loader of [staff, score]) {
        const options = await loader();
        expect(options).toHaveLength(!native && loader === staff ? 100 : 101);
        expect(options.find((o) => o.id === 'a0')).toMatchObject({ columns: [], statDefinitions: [] });
        expect(options.find((o) => o.id === 'a1')?.statDefinitions?.[0].scope).toBe(native ? '' : 'player');
        expect(options.find((o) => o.id === 'a2')).toMatchObject({ columns: [], statDefinitions: [] });
        if (!native && loader === staff) {
          expect(options.some((o) => o.id === 'z')).toBe(false);
          continue;
        }
        const option = options[100];
        expect(option.id).toBe('z');
        expect(option.statDefinitions?.map((d) => d.id)).toEqual(native ? ['effort'] : ['pts', 'wr', 'effort']);
        expect(option.statDefinitions?.slice(-1)[0]).toEqual({
          id: 'effort',
          label: 'WR',
          visibility: 'private',
          acronym: native ? '' : 'WR',
          scope: native ? '' : 'player'
        });
        const columns = buildStandardTrackerColumns(option);
        expect(canDisplayPlayerStatRoute(option, columns, 'adapted')).toEqual({ ok: true });
        expect(canDisplayPlayerStatRoute(option, columns, 'public')).toEqual({ ok: false });
        const gamePath = 'teams/t/games/g';
        const current = {
          uid: 'u',
          session: 's',
          generation: 1,
          teamId: 't',
          gameId: 'g',
          gamePath,
          configPath: path + '/z',
          configId: 'z',
          config: assigned,
          epoch: ''
        };
        expect(
          await checkPlayerStatFreshness(current, {
            current: () => current,
            getLiveStatsEpoch: () => '',
            readGame: async () => ({
              path: gamePath,
              id: 'g',
              full: true,
              exists: true,
              source: 'server',
              metadata: { hasPendingWrites: false, fromCache: false },
              data: { statTrackerConfigId: 'z' }
            }),
            readConfig: async () => option
          })
        ).toBe('not-ready');
      }
      expect(request).toHaveBeenCalledTimes(native ? 4 : 0);
      if (native) {
        expect(request.mock.calls[1][0]).toContain(path + '?pageSize=100&orderBy=name&pageToken=more');
        fail = true;
      } else {
        vi.mocked(getConfigs).mockRejectedValue(Error('denied'));
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Error('offline')));
      }
      for (const loader of [staff, score]) expect(await loader()).toEqual([]);
    });
});
