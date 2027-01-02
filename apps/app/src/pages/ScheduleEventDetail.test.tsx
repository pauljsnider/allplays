// @vitest-environment jsdom

import { getEventDetailPath } from '../lib/homeLogic';
import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LiveScorePublishingClosedError } from '../lib/liveScoreEligibility';
import { mapScheduleEventRecord } from '../lib/firestore/mappers';
import { readFileSync } from 'node:fs';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParentScheduleLoadResult, ScheduleGameFormInput } from '../lib/scheduleService';
import type { SavedMobileVoiceNote } from '../lib/gameWrapupService';

const scheduleServiceMocks = vi.hoisted(() => ({
  cancelParentScheduleRideRequest: vi.fn(),
  deleteScheduledGameForApp: vi.fn(),
  deleteScheduledPracticeForApp: vi.fn(),
  cancelPracticeOccurrenceForApp: vi.fn(),
  cancelScheduledGameForApp: vi.fn(),
  isGameLiveStatusStuck: vi.fn(() => false),
  repairStuckLiveGameStatusForApp: vi.fn(),
  claimParentScheduleAssignmentSlot: vi.fn(),
  createScheduleAssignment: vi.fn(),
  createParentScheduleRideOffer: vi.fn(),
  enableRsvpForImportedCalendarEvent: vi.fn(),
  loadScheduleStatTrackerConfigsForApp: vi.fn<(...args: any[]) => Promise<any[]>>(() => Promise.resolve([{ id: 'cfg-basketball', name: 'Basketball' }])),
  onPracticePacketConfirmed: vi.fn(),
  loadScopedParentPracticePacket: vi.fn(),
  loadStaffPracticePacket: vi.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve({
    sessionId: 'session-1',
    teamId: 'team-1',
    eventId: 'practice-1',
    title: 'Practice',
    date: new Date('2026-06-04T18:00:00Z'),
    location: 'Main Gym',
    packetTitle: 'Practice home packet',
    dueDate: null,
    totalMinutes: 0,
    homePacket: { blocks: [], totalMinutes: 0 },
    completions: [],
    children: [{ id: 'player-1', name: 'Avery Smith' }]
  })),
  loadStaffPracticeAttendance: vi.fn(),
  loadParentScheduleAssignments: vi.fn(),
  loadParentScheduleEventDetail: vi.fn(),
  hydrateParentScheduleEventOptionalDetails: vi.fn<(...args: any[]) => Promise<any>>((result) => Promise.resolve(result)),
  resolveCachedParentScheduleEvents: vi.fn<(...args: any[]) => any[]>(() => [] as any[]),
  resolveParentGameRoute: vi.fn(),
  loadParentScheduleRideOffers: vi.fn(),
  loadStaffScheduleRsvpBreakdown: vi.fn(),
  loadStaffRsvpReminderPreview: vi.fn(),
  invalidateStaffRsvpAvailabilityEvent: vi.fn(),
  createStaffRsvpAvailabilityLoader: vi.fn(() => ({
    loadBreakdown: (...args: any[]) => scheduleServiceMocks.loadStaffScheduleRsvpBreakdown(...args),
    loadReminderPreview: (...args: any[]) => scheduleServiceMocks.loadStaffRsvpReminderPreview(...args),
    invalidateEvent: (...args: any[]) => scheduleServiceMocks.invalidateStaffRsvpAvailabilityEvent(...args)
  })),
  loadAutoFilledLineupDraftPreviewForApp: vi.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve({ availablePlayers: [] as any[], goingPlayers: [] as any[], gamePlan: null as any })),
  markScopedParentPracticePacketComplete: vi.fn(),
  publishGamePlanForApp: vi.fn(),
  releaseParentScheduleAssignmentClaim: vi.fn(),
  removeScheduleAssignment: vi.fn(),
  requestParentScheduleRideSpot: vi.fn(),
  sendStaffRsvpReminder: vi.fn(),
  setParentScheduleRideOfferStatus: vi.fn(),
  submitParentScheduleRsvp: vi.fn(),
  submitParentScheduleRsvpForChildren: vi.fn(),
  submitStaffScheduleRsvpOverride: vi.fn(),
  summarizeParentScheduleRideOffers: vi.fn((_offers: any[]) => ({ offerCount: 0, seatsLeft: 0, requests: 0, pending: 0, confirmed: 0, isFull: false })),
  updateScheduleAssignment: vi.fn(),
  loadHomeScoringPlayers: vi.fn(),
  publishLiveScoreUpdateEvent: vi.fn(),
  recordPlayerGameStat: vi.fn(),
  recordPlayerScoringStat: vi.fn(),
  undoRecordedPlayerGameStat: vi.fn(),
  saveScheduledGameLineupDraftForApp: vi.fn(),
  saveStaffPracticeAttendance: vi.fn(),
  saveStaffPracticePacket: vi.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve({
    sessionId: 'session-1',
    teamId: 'team-1',
    eventId: 'practice-1',
    title: 'Practice',
    date: new Date('2026-06-04T18:00:00Z'),
    location: 'Main Gym',
    packetTitle: 'Practice home packet',
    dueDate: null,
    totalMinutes: 10,
    homePacket: { blocks: [{ drillTitle: 'Home Drill 1', duration: 10 }], totalMinutes: 10 },
    completions: [],
    children: [{ id: 'player-1', name: 'Avery Smith' }]
  })),
  completeGameWrapupForApp: vi.fn(),
  saveGameSummaryDraftForApp: vi.fn(),
  loadGameDayLiveEventsForApp: vi.fn<(...args: any[]) => Promise<any[]>>(() => Promise.resolve([] as any[])),
  saveGameDaySubstitutionForApp: vi.fn((_teamId, _gameId, _user, payload) => Promise.resolve(payload)),
  updateGameScore: vi.fn(),
  updateScheduledGameForApp: vi.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve({ updated: true, eventId: 'game-1' })),
  updateLiveGameClockState: vi.fn(),
  buildLiveGameClockPeriods: vi.fn((game: any) => game?.gamePlan?.numPeriods === 4 ? ['Q1', 'Q2', 'Q3', 'Q4'] : ['H1', 'H2']),
  resolveLiveGameClockSnapshot: vi.fn((game: any, now = new Date()) => {
    const persistedClockMs = Math.max(0, Number(game?.liveClockMs || 0));
    const updatedAt = game?.liveClockUpdatedAt ? new Date(game.liveClockUpdatedAt) : now;
    const running = game?.liveClockRunning === true;
    return {
      persistedClockMs,
      effectiveClockMs: persistedClockMs + (running ? Math.max(0, now.getTime() - updatedAt.getTime()) : 0),
      running,
      period: game?.liveClockPeriod || game?.period || 'H1',
      updatedAt
    };
  }),
  updateParentScheduleRideRequestStatus: vi.fn()
}));

const scoreSession = vi.hoisted(() => ({ generation: 0 }));
vi.mock('../lib/authService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/authService')>(),
  capturePacketSession: (uid: string) => ({ uid, epoch: scoreSession.generation }),
  assertPacketSession: (session: { epoch: number }) => {
    if (session.epoch !== scoreSession.generation) throw new Error('Session changed');
  }
}));

vi.mock('../lib/scheduleService', () => scheduleServiceMocks);
vi.mock('../lib/scheduleGameDayService', () => ({
  loadAutoFilledLineupDraftPreviewForApp: scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp,
  publishGamePlanForApp: scheduleServiceMocks.publishGamePlanForApp,
  publishLiveScoreUpdateEvent: scheduleServiceMocks.publishLiveScoreUpdateEvent,
  recordPlayerGameStat: scheduleServiceMocks.recordPlayerGameStat,
  recordPlayerScoringStat: scheduleServiceMocks.recordPlayerScoringStat,
  undoRecordedPlayerGameStat: scheduleServiceMocks.undoRecordedPlayerGameStat,
  saveScheduledGameLineupDraftForApp: scheduleServiceMocks.saveScheduledGameLineupDraftForApp,
  completeGameWrapupForApp: scheduleServiceMocks.completeGameWrapupForApp,
  saveGameSummaryDraftForApp: scheduleServiceMocks.saveGameSummaryDraftForApp,
  loadGameDayLiveEventsForApp: scheduleServiceMocks.loadGameDayLiveEventsForApp,
  saveGameDaySubstitutionForApp: scheduleServiceMocks.saveGameDaySubstitutionForApp,
  updateLiveGameClockState: scheduleServiceMocks.updateLiveGameClockState,
  buildLiveGameClockPeriods: scheduleServiceMocks.buildLiveGameClockPeriods,
  resolveLiveGameClockSnapshot: scheduleServiceMocks.resolveLiveGameClockSnapshot,
  LINEUP_FORMATIONS: {
    'basketball-5v5': {
      id: 'basketball-5v5',
      name: 'Basketball 5v5',
      numPeriods: 4,
      positions: [
        { id: 'pg', name: 'PG' },
        { id: 'sg', name: 'SG' },
        { id: 'sf', name: 'SF' },
        { id: 'pf', name: 'PF' },
        { id: 'c', name: 'C' }
      ]
    }
  },
  getLineupPublishStatus: vi.fn((gamePlan: any) => gamePlan?.isPublished ? 'Published lineup is current.' : 'Lineup draft is not published.'),
  hasLineupDraft: vi.fn((gamePlan: any) => Boolean(gamePlan?.lineups && Object.keys(gamePlan.lineups).length))
}));
const diamondScorebookMocks = vi.hoisted(() => ({
  activateDiamondGame: vi.fn(),
  getDiamondAccess: vi.fn()
}));
vi.mock('../lib/diamondScorebookService', () => diamondScorebookMocks);
const diamondLiveEngagementMocks = vi.hoisted(() => ({
  loadDiamondLiveInteractionWindow: vi.fn<(identity: {
    teamId: string;
    gameId: string;
    instanceId: string;
  }) => Promise<boolean>>(() => Promise.resolve(true)),
}));
vi.mock('../lib/diamondLiveEngagementService', () => diamondLiveEngagementMocks);
const publicActionMocks = vi.hoisted(() => ({
  exportCalendarIcsFile: vi.fn(),
  openPublicUrl: vi.fn(),
  sharePublicUrl: vi.fn()
}));

const gameReportServiceMocks = vi.hoisted(() => ({
  loadGameReportSections: vi.fn()
}));
vi.mock('../lib/gameReportService', () => gameReportServiceMocks);
const gameWrapupServiceMocks = vi.hoisted(() => ({
  buildAppWrapupCompletionPayload: vi.fn(({ homeScore, awayScore, postGameNotes }) => ({
    homeScore,
    awayScore,
    postGameNotes,
    status: 'completed',
    liveStatus: 'completed'
  })),
  buildGameWrapupEmailDraft: vi.fn(() => null),
  generateGameWrapupArtifactsForApp: vi.fn(),
  loadApprovedMobileVoiceNotes: vi.fn<() => SavedMobileVoiceNote[]>(() => [])
}));
vi.mock('../lib/gameWrapupService', () => gameWrapupServiceMocks);
const chatServiceMocks = vi.hoisted(() => ({
  sendTeamChatMessage: vi.fn()
}));
vi.mock('../lib/chatService', () => chatServiceMocks);
vi.mock('../lib/publicActions', () => publicActionMocks);
const liveGameAnnouncerMocks = vi.hoisted(() => ({
  useLiveGameAnnouncer: vi.fn(() => ({
    supported: true,
    enabled: false,
    paused: false,
    toggleEnabled: vi.fn()
  }))
}));
vi.mock('../lib/liveGameAnnouncer', () => liveGameAnnouncerMocks);
const liveGameChatServiceMocks = vi.hoisted(() => ({
  canUseLiveGameChat: vi.fn<(game: unknown, options?: unknown) => boolean>(() => true),
  getLiveGameChatNotice: vi.fn<(game: unknown, options?: unknown) => string | null>(() => null),
  moderateLiveGameChatMessage: vi.fn<(teamId: string, gameId: string, messageId: string, input: unknown) => Promise<unknown>>(),
  sendLiveGameChatMessage: vi.fn<(teamId: string, gameId: string, input: unknown) => Promise<unknown>>(),
  subscribeToLiveGameChat: vi.fn<(
    teamId: string,
    gameId: string,
    callback: (messages: Array<{ id: string; text?: string | null; senderName?: string | null; createdAt?: unknown }>) => void,
    onError?: (error: unknown) => void
  ) => () => void>(() => vi.fn())
}));
vi.mock('../lib/liveGameChatService', () => liveGameChatServiceMocks);
const liveGameReactionsServiceMocks = vi.hoisted(() => ({
  canUseLiveGameReactions: vi.fn<(game: unknown, options?: unknown) => boolean>(() => true),
  getLiveGameReactionNotice: vi.fn<(game: unknown, options?: unknown) => string | null>(() => null),
  sendLiveGameReaction: vi.fn<(teamId: string, gameId: string, input: unknown) => Promise<unknown>>(),
  subscribeToLiveGameReactions: vi.fn<(
    teamId: string,
    gameId: string,
    callback: (reaction: { id: string; type: 'heart' | 'fire' | 'clap' | 'wow' | 'hundred' }) => void,
    onError?: (error: unknown) => void
  ) => () => void>(() => vi.fn()),
  liveGameReactionOptions: [
    { key: 'fire', emoji: '🔥', label: 'Fire' },
    { key: 'clap', emoji: '👏', label: 'Clap' },
    { key: 'wow', emoji: '😲', label: 'Wow' },
    { key: 'heart', emoji: '❤️', label: 'Heart' },
    { key: 'hundred', emoji: '💯', label: 'Hundred' }
  ]
}));
vi.mock('../lib/liveGameReactionsService', () => liveGameReactionsServiceMocks);
vi.mock('../lib/parentToolsService', () => ({ buildParentScheduleEventIcs: vi.fn(() => 'BEGIN:VCALENDAR') }));
const scheduleHubMocks = vi.hoisted(() => ({
  buildGameHubDestinations: vi.fn<typeof import('../lib/scheduleHub').buildGameHubDestinations>(() => []),
  buildPracticeHubDestinations: vi.fn<() => any[]>(() => []),
  getPublicPlayerHref: vi.fn(() => '#')
}));
vi.mock('../lib/scheduleHub', () => scheduleHubMocks);
const teamDetailServiceMocks = vi.hoisted(() => ({
  loadTeamStreamUrl: vi.fn<(...args: any[]) => Promise<any>>(() => Promise.resolve(null))
}));
vi.mock('../lib/teamDetailService', () => teamDetailServiceMocks);
const practiceTimelineServiceMocks = vi.hoisted(() => ({
  PRACTICE_TIMELINE_DRILL_TYPES: ['Technical'],
  createTeamDrillForApp: vi.fn(),
  loadPracticeTimelineModel: vi.fn(),
  savePracticeTimelineForApp: vi.fn(),
  appendPracticeTimelineLiveNoteForApp: vi.fn(),
  getPracticeTimelineTotalMinutes: vi.fn((blocks) => (Array.isArray(blocks) ? blocks.reduce((sum, block) => sum + (Number(block?.duration) || 0), 0) : 0)),
  createPracticeTimelineBlockFromOption: vi.fn((option, index) => ({
    order: index,
    drillId: option.id,
    drillTitle: option.title,
    type: option.type,
    duration: option.duration,
    description: option.description,
    notes: '',
    notesLog: []
  }))
}));

vi.mock('../lib/practiceTimelineService', () => practiceTimelineServiceMocks);

const statsheetImportServiceMocks = vi.hoisted(() => ({
  acquireTrackStatsheetPhoto: vi.fn(),
  analyzeTrackStatsheetPhoto: vi.fn(),
  applyTrackStatsheetImportForApp: vi.fn(),
  loadTrackStatsheetContextForApp: vi.fn()
}));

vi.mock('../lib/statsheetImportService', () => statsheetImportServiceMocks);

const coachesOnlyGameNotesServiceMocks = vi.hoisted(() => ({
  load: vi.fn(() => Promise.resolve({
    exists: false,
    text: '',
    updatedAt: null,
    updatedBy: null
  })),
  save: vi.fn(({ text, userId }: { text: string; userId: string }) => Promise.resolve({ text, updatedBy: userId }))
}));

vi.mock('../lib/coachesOnlyGameNotesService', () => ({
  COACHES_ONLY_GAME_NOTE_MAX_LENGTH: 5000,
  isCoachesOnlyGameNoteSaveUncertainError: (error: unknown) =>
    Boolean(error && typeof error === 'object' && (error as { mayHaveSaved?: unknown }).mayHaveSaved === true),
  loadCoachesOnlyGameNoteForApp: coachesOnlyGameNotesServiceMocks.load,
  saveCoachesOnlyGameNoteForApp: coachesOnlyGameNotesServiceMocks.save
}));

import {
  ScheduleEventDetail,
  loadScheduleGameHubSection,
  parseGameHubPanel,
  setScheduleGameHubSectionImporterForTest,
} from './ScheduleEventDetail';
import {
  createLiveGameChatScrollScheduler,
  isLiveGameChatNearBottom,
  loadGameDayLineupBuilderModule,
  loadGameReportSectionsModule,
  loadGameWrapupServiceModule,
  loadLegacyScheduleHelpersModule,
  loadPracticeTimelineServiceModule,
  loadScheduleGameDayService,
  loadStatsheetImportServiceModule,
  setScheduleGameDayServiceImporterForTest,
  shouldAutosaveGeneratedLineupDraft,
  shouldAutosaveLineupDraft,
  shouldCheckDiamondActivation,
  shouldShowLiveScoreControls,
  shouldPersistLineupDraft
} from './schedule/ScheduleGameHubSection';
import * as scheduleGameHubSectionModule from './schedule/ScheduleGameHubSection';
import { GameDetail } from './GameDetail';
import { getScheduleRideshareSummary } from '../lib/scheduleLogic';
import { storeScheduleEventDetailHandoff, clearScheduleEventDetailHandoffForTest } from '../lib/scheduleEventDetailHandoff';
import { AssignmentsSection } from '../components/schedule/AssignmentsSection';
import { ScheduleEventDetailProvider } from './schedule/ScheduleEventDetailContext';
import type { PracticeTimelineBlock } from '../lib/practiceTimelineService';
import type { AuthState } from '../lib/types';

const auth: AuthState = {
  user: {
    uid: 'coach-1',
    email: 'coach@example.com',
    displayName: 'Coach Carter'
  } as any,
  profile: null,
  loading: false,
  error: null,
  roles: ['coach'],
  isParent: false,
  isCoach: true,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn(),
  signOut: vi.fn()
};

function buildEvent(overrides: Record<string, unknown> = {}) {
  return {
    eventKey: 'team-1::game-1::player-1::2026-06-04T18:00:00.000Z::game',
    id: 'game-1',
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'game',
    date: new Date('2026-06-04T18:00:00.000Z'),
    location: 'Main Gym',
    opponent: 'Wolves',
    childId: 'player-1',
    childName: 'Avery Smith',
    isLinkedParentChild: true,
    isDbGame: true,
    isCancelled: false,
    status: 'scheduled',
    assignments: [],
    myRsvp: 'not_responded',
    myRsvpNote: '',
    rsvpSummary: { going: 1, maybe: 1, notGoing: 1, notResponded: 1, total: 4 },
    rideshareSummary: { offerCount: 0, seatsLeft: 0, requests: 0, pending: 0, confirmed: 0, isFull: false },
    availabilityLocked: false,
    availabilityNotesVisible: false,
    availabilityNotes: [],
    isTeamAdmin: false,
    isTeamStaff: true,
    isTeamRsvpReminderManager: false,
    canUpdateScore: false,
    calendarUrls: [],
    ...overrides
  } as any;
}

function buildPracticePacket(overrides: Record<string, unknown> = {}) {
  return {
    unavailableChildIds: [],
    sessionId: 'session-1',
    teamId: 'team-1',
    eventId: 'practice-1',
    title: 'Thursday Practice Packet',
    date: new Date('2026-06-12T18:00:00.000Z'),
    location: 'Home court',
    homePacket: {
      totalMinutes: 12,
      blocks: [
        {
          title: 'Ball mastery',
          type: 'Technical',
          duration: 12,
          description: '50 touches before dinner'
        }
      ]
    },
    completions: [],
    children: [{ id: 'player-1', name: 'Avery Smith' }],
    ...overrides
  } as any;
}

function renderScheduleEventDetail(authOverride: AuthState = auth) {
  return render(
    <MemoryRouter initialEntries={['/schedule/team-1/game-1?childId=player-1']}>
      <Routes>
        <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={authOverride} />} />
        <Route path="/schedule" element={<div>Schedule</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function renderScheduleEventDetailWithRouteControls(initialEntry = '/schedule/team-1/game-1?childId=player-1&section=game') {
  function TestHarness() {
    const navigate = useNavigate();
    return (
      <>
        <button type="button" onClick={() => navigate('/schedule/team-1/game-2?childId=player-1&section=game')}>Switch game</button>
        <ScheduleEventDetail auth={auth} />
      </>
    );
  }

  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/schedule/:teamId/:eventId" element={<TestHarness />} />
        <Route path="/schedule" element={<div>Schedule</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="event-route">{`${location.pathname}${location.search}`}</output>;
}

function renderScheduleEventDetailWithLocation(initialEntry = '/schedule/team-1/game-1?childId=player-1') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LocationProbe />
      <Routes>
        <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        <Route path="/schedule" element={<div>Schedule</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function installScrollMetrics(
  element: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number }
) {
  let scrollTop = element.scrollTop;
  const setScrollTop = vi.fn((value: number) => {
    scrollTop = value;
  });
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => metrics.scrollHeight
  });
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    get: () => metrics.clientHeight
  });
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: setScrollTop
  });
  return Object.assign(metrics, { setScrollTop });
}

function buildLiveChatMessages(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index + 1}`,
    text: `Message ${index + 1}`,
    senderName: `Parent ${index + 1}`,
    createdAt: `2026-06-04T18:${String(index + 1).padStart(2, '0')}:00.000Z`
  }));
}

// Fixtures below are dated June 2026. Ended events close availability (#5419), so pin "now"
// before the fixtures. Only Date is faked; timers stay real so waitFor and debounces behave normally.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ScheduleEventDetail deferred game hub loaders', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    setScheduleGameHubSectionImporterForTest();
    setScheduleGameDayServiceImporterForTest();
  });

  it('keeps the Game hub implementation behind a component-level async boundary', () => {
    let routeSource = '';
    let gameHubSource = '';
    try {
      routeSource = readFileSync('src/pages/ScheduleEventDetail.tsx', 'utf8');
      gameHubSource = readFileSync('src/pages/schedule/ScheduleGameHubSection.tsx', 'utf8');
    } catch {
      routeSource = readFileSync('apps/app/src/pages/ScheduleEventDetail.tsx', 'utf8');
      gameHubSource = readFileSync('apps/app/src/pages/schedule/ScheduleGameHubSection.tsx', 'utf8');
    }

    expect(routeSource).toContain("import('./schedule/ScheduleGameHubSection')");
    expect(routeSource).toContain('<ErrorBoundary name="schedule-game-hub"');
    expect(routeSource).toContain('<GameHubSection');
    expect(routeSource).not.toContain('function StatsheetImportPanel');
    expect(routeSource).not.toContain('function GameHubLineupBuilderPanel');
    expect(routeSource).not.toContain('function PracticeTimelineSection');
    expect(gameHubSource).toContain('function StatsheetImportPanel');
    expect(gameHubSource).toContain('function GameHubLineupBuilderPanel');
    expect(gameHubSource).toContain('function PracticeTimelineSection');
  });

  it('keeps game-day panel reload scope bounded to event fields that change lineup data', () => {
    let source = '';
    try {
      source = readFileSync('src/pages/schedule/ScheduleGameHubSection.tsx', 'utf8');
    } catch {
      source = readFileSync('apps/app/src/pages/schedule/ScheduleGameHubSection.tsx', 'utf8');
    }

    expect(source).toMatch(/eventRef\.current = event;/);
    expect(source).toMatch(/loadAutoFilledLineupDraftPreviewForApp\(currentEvent, auth\.user, formationId\)/);
    expect(source).toMatch(/useEffect\(\(\) => \{\s*setLiveEvents\(Array\.isArray\(event\.liveEvents\) \? event\.liveEvents : \[\]\);\s*\}, \[event\.eventKey, event\.liveEvents\]\);/);
    expect(source).toMatch(/\[auth\.user, event\.teamId, event\.id, event\.eventKey, event\.gamePlan, event\.isCancelled, event\.isDbGame, event\.isTeamStaff, event\.type, formationId\]/);
  });

  it('caches deferred game hub module loaders and resolves expected modules', async () => {
    const loaders = [
      { load: loadGameDayLineupBuilderModule, exportName: 'buildLineupEditorPlayers' },
      { load: loadGameWrapupServiceModule, exportName: 'generateGameWrapupArtifactsForApp' },
      { load: loadPracticeTimelineServiceModule, exportName: 'loadPracticeTimelineModel' },
      { load: loadStatsheetImportServiceModule, exportName: 'loadTrackStatsheetContextForApp' },
      { load: loadLegacyScheduleHelpersModule, exportName: 'getSubstitutionOptions' },
      { load: loadGameReportSectionsModule, exportName: 'GameReportSections' },
      { load: loadScheduleGameDayService, exportName: 'loadAutoFilledLineupDraftPreviewForApp' }
    ];

    for (const { load, exportName } of loaders) {
      const firstLoad = load();
      const secondLoad = load();
      expect(secondLoad).toBe(firstLoad);
      await expect(firstLoad).resolves.toHaveProperty(exportName);
    }
  });

  it('caches the lazy game-day schedule service import across panels', async () => {
    const importer = vi.fn(async () => ({
      loadAutoFilledLineupDraftPreviewForApp: vi.fn(),
      publishGamePlanForApp: vi.fn(),
      publishLiveScoreUpdateEvent: vi.fn(),
      recordPlayerGameStat: vi.fn(),
      recordPlayerScoringStat: vi.fn(),
      undoRecordedPlayerGameStat: vi.fn(),
      saveScheduledGameLineupDraftForApp: vi.fn(),
      completeGameWrapupForApp: vi.fn(),
      loadGameDayLiveEventsForApp: vi.fn(),
      saveGameDaySubstitutionForApp: vi.fn(),
      updateLiveGameClockState: vi.fn(),
      buildLiveGameClockPeriods: vi.fn(),
      resolveLiveGameClockSnapshot: vi.fn(),
      LINEUP_FORMATIONS: {},
      getLineupPublishStatus: vi.fn(),
      hasLineupDraft: vi.fn()
    }) as any);
    setScheduleGameDayServiceImporterForTest(importer);

    const firstLoad = loadScheduleGameDayService();
    const secondLoad = loadScheduleGameDayService();

    expect(secondLoad).toBe(firstLoad);
    await firstLoad;
    expect(importer).toHaveBeenCalledTimes(1);
    setScheduleGameDayServiceImporterForTest();
  });

  it('reloads once when the deferred Game hub chunk is stale after a deployment', async () => {
    const locationDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload }
    });
    window.sessionStorage.clear();
    setScheduleGameHubSectionImporterForTest(vi.fn().mockRejectedValue(
      new TypeError('Failed to fetch dynamically imported module: /ScheduleGameHubSection-old.js')
    ));

    loadScheduleGameHubSection();

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem('allplays:lazy-chunk-reload-attempted')).toBe('1');

    if (locationDescriptor) Object.defineProperty(window, 'location', locationDescriptor);
    window.sessionStorage.clear();
  });

  it('loads the Game hub only when selected and retries a rejected chunk import', async () => {
    let resolveImporter!: (module: typeof scheduleGameHubSectionModule) => void;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const importer = vi.fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockImplementationOnce(() => new Promise<typeof scheduleGameHubSectionModule>((resolve) => {
        resolveImporter = resolve;
      }));
    setScheduleGameHubSectionImporterForTest(importer);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent()],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');

    await screen.findByRole('heading', { name: 'Availability' });
    expect(importer).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    expect(await screen.findByRole('alert', { name: 'Screen error' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('schedule-game-hub-loading')).toHaveTextContent('Loading Game hub...');
    await act(async () => resolveImporter(scheduleGameHubSectionModule));
    expect(await screen.findByRole('heading', { name: 'Game hub' })).toBeTruthy();
    expect(importer).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getAllByRole('button', { name: 'Availability' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    expect(await screen.findByRole('heading', { name: 'Game hub' })).toBeTruthy();
    expect(importer).toHaveBeenCalledTimes(2);

    expect(loadScheduleGameHubSection()).toBe(loadScheduleGameHubSection());
  });
});

describe('ScheduleEventDetail live chat scroll helpers', () => {
  it('coalesces repeated scroll requests into one animation-frame adjustment', () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    const adjustScroll = vi.fn();
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      const frameId = callbacks.size + 1;
      callbacks.set(frameId, callback);
      return frameId;
    });
    const cancelFrame = vi.fn((frameId: number) => callbacks.delete(frameId));
    const scheduler = createLiveGameChatScrollScheduler(adjustScroll, requestFrame, cancelFrame);

    scheduler.schedule();
    scheduler.schedule();

    expect(callbacks.size).toBe(1);
    callbacks.values().next().value?.(0);
    expect(adjustScroll).toHaveBeenCalledTimes(1);
  });

  it('cancels pending live-chat scroll work during cleanup', () => {
    const adjustScroll = vi.fn();
    const requestFrame = vi.fn(() => 42);
    const cancelFrame = vi.fn();
    const scheduler = createLiveGameChatScrollScheduler(adjustScroll, requestFrame, cancelFrame);

    scheduler.schedule();
    scheduler.cancel();

    expect(cancelFrame).toHaveBeenCalledWith(42);
    expect(adjustScroll).not.toHaveBeenCalled();
  });

  it('treats live chat positions within 96 pixels of the bottom as near bottom', () => {
    expect(isLiveGameChatNearBottom(null)).toBe(true);
    expect(isLiveGameChatNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 504 })).toBe(true);
    expect(isLiveGameChatNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 503 })).toBe(false);
  });
});

describe('ScheduleEventDetail loading states', () => {
  afterEach(() => {
    cleanup();
    clearScheduleEventDetailHandoffForTest();
    vi.clearAllMocks();
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue([]);
    scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails.mockImplementation((result) => Promise.resolve(result));
  });

  it('shows the shared event skeleton while event details are loading', () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1']}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByRole('status', { name: 'Loading event' })).toBeTruthy();
    expect(screen.queryByText('This event is not available for your account.')).toBeNull();
    expect(screen.queryByText('Pulling parent actions and game-day details.')).toBeNull();
    expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenCalledTimes(1);
  });

  it('preserves an opaque shared-game path when the final detail route reloads', () => {
    const sharedGamePath = `organizations/${'o'.repeat(90)}/sharedGames/${'g'.repeat(90)}`;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={[`/schedule/team-1/sharedh_bounded-route-id?sharedGamePath=${encodeURIComponent(sharedGamePath)}`]}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenCalledWith(auth.user, {
      teamId: 'team-1',
      eventId: 'sharedh_bounded-route-id',
      sharedGamePath
    });
  });

  it('reuses the game deep-link detail load without a destination skeleton', async () => {
    const handedOffEvent = buildEvent({
      isTeamStaff: false,
      myRsvp: 'going',
      assignments: [{ id: 'assignment-1', role: 'Snacks', claimable: true }],
      openAssignmentCount: 1
    });
    scheduleServiceMocks.resolveParentGameRoute.mockResolvedValue({
      teamId: 'team-1',
      eventId: 'game-1',
      childId: 'player-1'
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [handedOffEvent],
      children: []
    });

    render(
      <MemoryRouter initialEntries={['/games/game-1']}>
        <LocationProbe />
        <Routes>
          <Route path="/games/:gameId" element={<GameDetail auth={auth} />} />
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=assignments');
    });
    expect(screen.getAllByRole('button', { name: 'Assignments' })[0].className).toContain('bg-primary-600');
    expect(screen.queryByRole('status', { name: 'Loading event' })).toBeNull();
    expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenCalledTimes(1);
  });

  it('warm-starts from cached schedule events without a full-page skeleton (#2649)', () => {
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue([
      buildEvent({ childId: 'player-1', childName: 'Avery Smith' })
    ]);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1']}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.queryByRole('status', { name: 'Loading event' })).toBeNull();
    expect(screen.getAllByText(/Avery Smith/).length).toBeGreaterThan(0);
  });

  it('clears a cached previous event while cold-loading a new route (#2649)', async () => {
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockImplementation((_userId, _teamId, eventId) => (
      eventId === 'game-1'
        ? [buildEvent({ id: 'game-1', childId: 'player-1', childName: 'Cached Smith' })]
        : []
    ));
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValue(new Promise(() => {}));

    renderScheduleEventDetailWithRouteControls();

    expect(screen.queryByRole('status', { name: 'Loading event' })).toBeNull();
    expect(screen.getAllByText(/Cached Smith/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText('Switch game'));

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Loading event' })).toBeTruthy();
    });
    expect(screen.queryByText(/Cached Smith/)).toBeNull();
  });

  it('reconciles a cached seed with the refreshed event details (#2649)', async () => {
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue([
      buildEvent({ childId: 'player-1', childName: 'Avery Smith' })
    ]);
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ childId: 'player-1', childName: 'Refreshed Smith' })],
      children: []
    });

    render(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1']}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getAllByText(/Avery Smith/).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.getAllByText(/Refreshed Smith/).length).toBeGreaterThan(0);
    });
  });

  it('renders Availability while optional event hydration remains pending', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ childId: 'player-1', childName: 'Avery Smith' })],
      children: []
    });
    scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails.mockReturnValue(new Promise(() => {}));

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'vs. Wolves' })).toBeTruthy();
      expect(screen.getByRole('button', { name: /Going/ })).toBeTruthy();
    });
    expect(scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails).toHaveBeenCalledTimes(1);
  });

  it('preserves an RSVP update completed while optional hydration is pending', async () => {
    const detail = {
      events: [buildEvent({ childId: 'player-1', childName: 'Avery Smith' })],
      children: []
    };
    let resolveOptionalHydration!: () => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue(detail);
    scheduleServiceMocks.submitParentScheduleRsvp.mockResolvedValue({
      going: 1,
      maybe: 2,
      notGoing: 1,
      notResponded: 0,
      total: 4
    });
    scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails.mockImplementation((result) => new Promise((resolve) => {
      resolveOptionalHydration = () => {
        result.events[0].rideshareSummary = { offerCount: 1, seatsLeft: 2, requests: 0, pending: 0, confirmed: 0, isFull: false };
        resolve(result);
      };
    }));

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');

    await screen.findByText('Availability needed');
    fireEvent.click(screen.getByRole('button', { name: 'Maybe' }));
    await screen.findByText('Avery Smith marked maybe.');
    expect(screen.getByText('Availability saved')).toBeTruthy();

    await act(async () => resolveOptionalHydration());

    expect(screen.getByText('Availability saved')).toBeTruthy();
    expect(screen.getByText('Avery Smith marked maybe.')).toBeTruthy();
  });

  it('ignores production-shaped in-place stale rideshare hydration when a newer refresh fails', async () => {
    const baselineRideshareSummary = { offerCount: 0, seatsLeft: 0, requests: 0, pending: 0, confirmed: 0, isFull: false };
    const detail = {
      events: [buildEvent({ rideshareSummary: baselineRideshareSummary })],
      children: []
    };
    let resolveStaleHydration!: () => void;
    scheduleServiceMocks.loadParentScheduleEventDetail
      .mockResolvedValueOnce(detail)
      .mockRejectedValueOnce(new Error('Refreshed event load failed.'));
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue(detail.events);
    scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails
      .mockImplementationOnce((result) => new Promise((resolve) => {
        resolveStaleHydration = () => {
          result.events[0].rideshareSummary = { offerCount: 1, seatsLeft: 2, requests: 1, pending: 1, confirmed: 0, isFull: false };
          resolve(result);
        };
      }));

    const rendered = renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');
    await screen.findByText('Availability needed');

    rendered.rerender(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1?childId=player-1&section=availability']}>
        <LocationProbe />
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={{ ...auth, user: { ...auth.user!, uid: 'coach-2' } as any }} />} />
          <Route path="/schedule" element={<div>Schedule</div>} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText(/Unable to refresh this event/);
    expect(scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails).toHaveBeenCalledTimes(1);

    await act(async () => resolveStaleHydration());

    expect(screen.queryByText('Check rideshare')).toBeNull();
  });

  it('ignores production-shaped in-place stale assignment hydration when a newer refresh fails', async () => {
    const baselineAssignments: any[] = [];
    const detail = {
      events: [buildEvent({
        assignments: baselineAssignments,
        openAssignmentCount: 0,
        assignmentClaimsHydrated: false
      })],
      children: []
    };
    let resolveStaleHydration!: () => void;
    scheduleServiceMocks.loadParentScheduleEventDetail
      .mockResolvedValueOnce(detail)
      .mockRejectedValueOnce(new Error('Refreshed event load failed.'));
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue(detail.events);
    scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails
      .mockImplementationOnce((result) => new Promise((resolve) => {
        resolveStaleHydration = () => {
          result.events[0].assignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
          result.events[0].openAssignmentCount = 1;
          result.events[0].assignmentClaimsHydrated = true;
          resolve(result);
        };
      }));

    const rendered = renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');
    await screen.findByText('Availability needed');

    rendered.rerender(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1?childId=player-1&section=availability']}>
        <LocationProbe />
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={{ ...auth, user: { ...auth.user!, uid: 'coach-2' } as any }} />} />
          <Route path="/schedule" element={<div>Schedule</div>} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText(/Unable to refresh this event/);
    expect(scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails).toHaveBeenCalledTimes(1);

    await act(async () => resolveStaleHydration());

    expect(screen.queryByText('Review assignments')).toBeNull();
  });

  it('shows a consistent fetch error and retries the primary event load', async () => {
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleEventDetail
      .mockRejectedValueOnce(Object.assign(new Error('Event missing.'), { status: 404 }))
      .mockResolvedValueOnce({
        events: [buildEvent({ childId: 'player-1', childName: 'Avery Smith' })],
        children: []
      });

    render(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1']}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('This event is not available for your account.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getAllByText(/Avery Smith/).length).toBeGreaterThan(0);
    });
  });

  it('does not label future scheduled games with a final 0-0 score', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        date: new Date('2099-11-15T18:00:00.000Z'),
        homeScore: 0,
        awayScore: 0,
        status: 'scheduled',
        liveStatus: 'scheduled'
      })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'vs. Wolves' })).toBeTruthy();
    });

    expect(screen.queryByText('Final 0-0')).toBeNull();
    expect(screen.queryByText(/^0-0$/)).toBeNull();
  });

  it('shows the live score label for games that are currently live', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        date: new Date(Date.now() - 30 * 60 * 1000),
        homeScore: 3,
        awayScore: 2,
        status: 'live',
        liveStatus: 'live',
        rawReplayLifecycle: { type: 'game', status: 'live', liveStatus: 'live' }
      })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'vs. Wolves' })).toBeTruthy();
    });

    expect(screen.getByText('3-2')).toBeTruthy();
  });

  it('renders tournament context and legacy standings on the event detail screen', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        competitionType: 'tournament',
        tournament: {
          divisionName: '10U Gold',
          bracketName: 'Gold Bracket',
          roundName: 'Semifinal',
          poolName: 'Pool A',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'game_result', gameId: 'R1G2', outcome: 'winner' }
          },
          standings: {
            poolName: '10U Gold / Pool A',
            rows: [
              { rank: 1, teamName: 'Tigers', wins: 2, losses: 0, points: 6 },
              { rank: 2, teamName: 'Lions', record: '1-1', points: 3 }
            ],
            isOverridden: true
          }
        }
      })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'vs. Wolves' })).toBeTruthy();
    });

    expect(screen.getAllByText('10U Gold / Gold Bracket / Semifinal').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Pool: Pool A/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('10U Gold / Pool A standings').length).toBeGreaterThan(0);
    expect(screen.getAllByText('#1 Tigers (2-0, 6 pts)').length).toBeGreaterThan(0);
  });
});

describe('ScheduleEventDetail lineup draft guards', () => {
  it('allows empty lineup drafts to persist when a coach and formation are present', () => {
    expect(shouldPersistLineupDraft(auth.user, 'basketball-5v5', {})).toBe(true);
  });

  it('allows autosave scheduling for cleared drafts after the user edits the lineup', () => {
    expect(shouldAutosaveLineupDraft(true, 'basketball-5v5', {})).toBe(true);
  });

  it('autosaves a generated lineup draft when the saved game has no existing draft', () => {
    expect(shouldAutosaveGeneratedLineupDraft(
      { lineups: {}, publishedLineups: {}, publishedVersion: 0 },
      { formationId: 'basketball-5v5', lineups: { 'Q1-pg': 'p1', 'Q1-sg': 'p2' } }
    )).toBe(true);

    expect(shouldAutosaveGeneratedLineupDraft(
      { formationId: 'basketball-5v5', lineups: { 'Q1-pg': 'p1' } },
      { formationId: 'basketball-5v5', lineups: { 'Q1-pg': 'p1', 'Q1-sg': 'p2' } }
    )).toBe(false);
  });
});

describe('ScheduleEventDetail route state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn()
    });
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ childId: 'player-1', childName: 'Avery Smith' }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam Lee'
        })
      ],
      children: []
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('writes selected tab and child context back to the event route', async () => {
    renderScheduleEventDetailWithLocation();

    await waitFor(() => {
      expect(screen.getAllByText(/Avery Smith/).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Rideshare' })[0]);

    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=rideshare');
    });

    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Sam Lee' }));

    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-2&section=rideshare');
    });
  });

  it('rehydrates the selected tab and child from the route query', async () => {
    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-2&section=assignments');

    await waitFor(() => {
      expect(screen.getAllByText(/Sam Lee/).length).toBeGreaterThan(0);
    });

    const switcher = screen.getByTestId('event-player-switcher');
    expect(within(switcher).getByRole('button', { name: 'Sam Lee' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('button', { name: 'Assignments' })[0].className).toContain('bg-primary-600');
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-2&section=assignments');
  });

  it.each([
    ['foul', 'foul'],
    ['chat', 'chat'],
    [' ReAcTiOnS ', 'reactions'],
    ['wrapup', 'wrapup'],
    ['statsheet', 'statsheet'],
    ['lineup', 'lineup'],
    ['substitutions', 'substitutions'],
    ['report', 'report'],
    ['unknown', null],
    ['', null],
    [null, null]
  ])('guards the Game hub panel route value %s', (input, expected) => {
    expect(parseGameHubPanel(input)).toBe(expected);
  });

  it('opens and subscribes to route-requested Live chat without an accordion tap', async () => {
    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game&panel=chat');

    await waitFor(() => {
      expect(screen.getByTestId('live-game-chat-panel')).toBeTruthy();
      expect(liveGameChatServiceMocks.subscribeToLiveGameChat).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByRole('button', { name: 'Live chat' }).getAttribute('aria-expanded')).toBe('true');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=game&panel=chat');
  });

  it('keeps child context while focusing tools and removes panel state outside Game', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ childId: 'player-1', childName: 'Avery Smith', canUpdateScore: true, isTeamStaff: true }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam Lee',
          canUpdateScore: true,
          isTeamStaff: true
        })
      ],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockResolvedValue({ roster: [], config: { columns: [] } });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    await waitFor(() => {
      expect(screen.getByTestId('game-hub-mobile-tools')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open Live substitutions tool' }));

    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=game&panel=substitutions');
      expect(screen.getByTestId('game-day-substitution-panel')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open Statsheet import tool' }));
    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=game&panel=statsheet');
      expect(screen.getByTestId('statsheet-import-panel')).toBeTruthy();
    });

    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Sam Lee' }));
    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-2&section=game&panel=statsheet');
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Availability' })[0]);
    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-2&section=availability');
    });
  });

  it.each([
    ['invalid', { isTeamStaff: true }],
    ['lineup', { isTeamStaff: false }]
  ])('ignores invalid or unavailable panel value %s', async (panel, eventOverrides) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent(eventOverrides)],
      children: []
    });

    renderScheduleEventDetailWithLocation(`/schedule/team-1/game-1?childId=player-1&section=game&panel=${panel}`);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });
    if (panel === 'lineup') {
      expect(screen.queryByRole('button', { name: 'Lineup builder' })).toBeNull();
    } else {
      expect(screen.queryByTestId('live-game-chat-panel')).toBeNull();
      expect(screen.queryByTestId('live-game-reactions-panel')).toBeNull();
      expect(screen.queryByTestId('statsheet-import-panel')).toBeNull();
    }
    expect(liveGameChatServiceMocks.subscribeToLiveGameChat).not.toHaveBeenCalled();
  });

});

describe('ScheduleEventDetail family RSVP path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it('syncs the selected child availability note before paint', () => {
    let source = '';
    try {
      source = readFileSync('src/pages/ScheduleEventDetail.tsx', 'utf8');
    } catch {
      source = readFileSync('apps/app/src/pages/ScheduleEventDetail.tsx', 'utf8');
    }

    expect(source).toMatch(/useLayoutEffect\(\(\) => \{\s*setAvailabilityNote\(selectedEvent\?\.myRsvpNote \|\| ''\);\s*\}, \[selectedEvent\?\.eventKey, selectedEvent\?\.myRsvpNote\]\);/);
    expect(source).not.toMatch(/useEffect\(\(\) => \{\s*setAvailabilityNote\(selectedEvent\?\.myRsvpNote \|\| ''\);/);
  });

  it('shows the family response first when linked children have no saved notes', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ childId: 'player-1', childName: 'Avery Smith' }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam Lee'
        })
      ],
      children: []
    });

    renderScheduleEventDetail();

    expect(await screen.findByText('Family response')).toBeTruthy();
    expect(screen.getByText('One choice updates Avery Smith and Sam Lee.')).toBeTruthy();
    expect(screen.getByText('Are Avery Smith and Sam Lee going?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Set individually' }));

    expect(screen.getByText('Responding for Avery Smith')).toBeTruthy();
    expect(screen.getByText('Is Avery Smith going?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Respond together' })).toBeTruthy();

    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Sam Lee' }));
    await waitFor(() => expect(screen.getByText('Is Sam Lee going?')).toBeTruthy());
  });

  it('shows each child’s saved response without family controls after a practice ends', async () => {
    vi.setSystemTime(new Date('2026-06-04T22:00:00.000Z'));
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({
          type: 'practice',
          eventKey: 'team-1::game-1::player-1::2026-06-04T18:00:00.000Z::practice',
          myRsvp: 'going'
        }),
        buildEvent({
          type: 'practice',
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::practice',
          childId: 'player-2',
          childName: 'Sam Lee',
          myRsvp: 'maybe'
        })
      ],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');

    const averyResponse = await screen.findByText('Current response for Avery Smith');
    expect(averyResponse.parentElement).toHaveTextContent('Going');
    expect(screen.queryByTestId('family-rsvp-controls')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Going' })).not.toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Sam Lee' }));

    const samResponse = await screen.findByText('Current response for Sam Lee');
    expect(samResponse.parentElement).toHaveTextContent('Maybe');
    expect(screen.queryByTestId('family-rsvp-controls')).not.toBeInTheDocument();
  });

  it('shows the family response first when linked children have matching saved notes', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ childId: 'player-1', childName: 'Avery Smith', myRsvpNote: 'Both need a ride' }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam Lee',
          myRsvpNote: 'Both need a ride'
        })
      ],
      children: []
    });

    renderScheduleEventDetail();

    expect(await screen.findByText('Family response')).toBeTruthy();
    expect(screen.getByText('One choice updates Avery Smith and Sam Lee.')).toBeTruthy();
    expect(screen.getByDisplayValue('Both need a ride')).toBeTruthy();
  });

  it('defaults to the selected child when linked children have different saved notes', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ childId: 'player-1', childName: 'Avery Smith', myRsvpNote: 'Arriving late' }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam Lee',
          myRsvpNote: 'Needs a ride'
        })
      ],
      children: []
    });

    renderScheduleEventDetail();

    expect(await screen.findByText('Responding for Avery Smith')).toBeTruthy();
    expect(screen.getByText(/Saved notes differ, so responses start separately/)).toBeTruthy();
    expect(await screen.findByDisplayValue('Arriving late')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Respond together' }));
    expect(screen.getByText('Choose one shared note before responding together.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Going' })).toBeDisabled();
    expect(screen.queryByDisplayValue('Arriving late')).toBeNull();

    const sharedNote = screen.getByRole('textbox', { name: 'Availability note' });
    expect(sharedNote).not.toBeDisabled();
    fireEvent.change(sharedNote, { target: { value: 'Both need a ride' } });
    expect(screen.getByRole('button', { name: 'Going' })).not.toBeDisabled();
  });

  it('keeps the existing child-specific path for a single child', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ childId: 'player-1', childName: 'Avery Smith' })],
      children: []
    });

    renderScheduleEventDetail();

    expect(await screen.findByText('Is Avery Smith going?')).toBeTruthy();
    expect(screen.queryByTestId('family-rsvp-controls')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set individually' })).toBeNull();
  });

  it('does not offer family response controls for staff-expanded roster rows', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ childId: 'player-1', childName: 'Avery Smith' }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Roster Player',
          isLinkedParentChild: false
        })
      ],
      children: []
    });

    renderScheduleEventDetail();

    expect(await screen.findByText('Is Avery Smith going?')).toBeTruthy();
    expect(screen.queryByTestId('family-rsvp-controls')).toBeNull();
    expect(screen.queryByText('Family response')).toBeNull();
  });
});

describe('ScheduleEventDetail availability attention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it('hides the caught-up attention state when RSVP is still missing with no other actions', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp: 'not_responded', assignments: [] })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByText('Availability needed')).toBeTruthy();
    });

    expect(screen.queryByText('All caught up')).toBeNull();
    expect(screen.queryByText('No parent actions need attention right now.')).toBeNull();
  });

  it('keeps other attention items visible when RSVP is missing', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        myRsvp: 'not_responded',
        assignments: [{ role: 'Snacks', value: '', claimable: true, claim: null }]
      })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByText('Availability needed')).toBeTruthy();
    });

    expect(screen.getByText('Review assignments')).toBeTruthy();
    expect(screen.queryByText('Set availability')).toBeNull();
    expect(screen.queryByText('All caught up')).toBeNull();
  });

  it('shows the caught-up attention state after RSVP is saved with no other actions', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp: 'going', assignments: [] })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByText('Availability saved')).toBeTruthy();
    });

    expect(screen.getByText('All caught up')).toBeTruthy();
    expect(screen.getByText('No parent actions need attention right now.')).toBeTruthy();
  });
});

describe('ScheduleEventDetail nav visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('defaults inactive events to the Game hub and hides empty rideshare and assignments tabs', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isDbGame: false,
        isCancelled: false,
        rideshareSummary: { offerCount: 0, seatsLeft: 0, requests: 0, pending: 0, confirmed: 0, isFull: false },
        assignments: []
      })],
      children: []
    });

    renderScheduleEventDetailWithLocation();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });

    expect(screen.queryByRole('heading', { name: 'Availability' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rideshare' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assignments' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Availability' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
  });

  it('loads coaches-only notes only for a canonical team manager viewing a tracked game', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ isTeamAdmin: true, isTeamStaff: true, isDbGame: true, childId: 'player-1', childName: 'Avery Smith' }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          isTeamAdmin: true,
          isTeamStaff: true,
          isDbGame: true,
          childId: 'player-2',
          childName: 'Sam Lee'
        })
      ],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Coaches-only notes' })).toBeTruthy();
    });
    expect(coachesOnlyGameNotesServiceMocks.load).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: 'game-1',
      userId: 'coach-1',
      sharedGamePath: ''
    });

    const editor = screen.getByLabelText('Coaches-only notes');
    await waitFor(() => expect(editor).toBeEnabled());
    fireEvent.change(editor, { target: { value: 'Keep this unsaved game note' } });
    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Sam Lee' }));
    expect(editor).toHaveValue('Keep this unsaved game note');
    expect(coachesOnlyGameNotesServiceMocks.load).toHaveBeenCalledTimes(1);
  });

  it('passes a router-decoded reversible shared-game identity to the private-note service', async () => {
    const sharedGamePath = 'organizations/org-1/sharedGames/shared-game-1';
    const storedSyntheticId = `shared_${encodeURIComponent(sharedGamePath)}`;
    const routerDecodedId = `shared_${sharedGamePath}`;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: routerDecodedId,
        isTeamAdmin: true,
        isTeamStaff: true,
        isDbGame: true
      })],
      children: []
    });

    renderScheduleEventDetailWithLocation(
      `/schedule/team-1/${encodeURIComponent(storedSyntheticId)}?sharedGamePath=${encodeURIComponent(sharedGamePath)}&section=game`
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Coaches-only notes' })).toBeTruthy();
    });
    expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenCalledWith(auth.user, {
      teamId: 'team-1',
      eventId: routerDecodedId,
      sharedGamePath
    });
    expect(coachesOnlyGameNotesServiceMocks.load).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: routerDecodedId,
      userId: 'coach-1',
      sharedGamePath
    });
  });

  it.each([
    ['parent', { isTeamAdmin: false, isTeamStaff: false, canUpdateScore: false }],
    ['non-manager staff', { isTeamAdmin: false, isTeamStaff: true, canUpdateScore: false }],
    ['scorekeeper', { isTeamAdmin: false, isTeamStaff: false, canUpdateScore: true }],
    ['calendar-only event', { isTeamAdmin: true, isTeamStaff: true, isDbGame: false }],
    ['practice', { isTeamAdmin: true, isTeamStaff: true, type: 'practice', title: 'Practice' }]
  ])('does not mount or fetch coaches-only notes for a %s', async (_label, access) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent(access)],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    await waitFor(() => {
      const isPracticeCase = 'type' in access && access.type === 'practice';
      expect(screen.getByRole('heading', { name: isPracticeCase ? 'Practice hub' : 'Game hub' })).toBeTruthy();
    });
    expect(screen.queryByRole('heading', { name: 'Coaches-only notes' })).toBeNull();
    expect(coachesOnlyGameNotesServiceMocks.load).not.toHaveBeenCalled();
  });

  it('keeps related tabs but still defaults inactive events to the read-only Game hub', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isDbGame: false,
        isCancelled: true,
        rideshareSummary: { offerCount: 1, seatsLeft: 0, requests: 0, pending: 0, confirmed: 1, isFull: true },
        assignments: [{ role: 'Snacks', value: '', claimable: true, claim: null }]
      })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });

    expect(screen.getAllByRole('button', { name: 'Rideshare' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Assignments' }).length).toBeGreaterThan(0);
  });

  it('renders an explicitly requested closed Availability section as read-only saved context', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isCancelled: true,
        myRsvp: 'maybe',
        myRsvpNote: 'Arriving after halftime'
      })],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');

    await waitFor(() => {
      expect(screen.getByText('Availability unavailable')).toBeTruthy();
    });

    expect(screen.getByText('This event was cancelled, so availability can no longer be changed.')).toBeTruthy();
    expect(screen.getByText('Current response for Avery Smith')).toBeTruthy();
    expect(screen.getByText('Arriving after halftime')).toBeTruthy();
    expect(screen.queryByText('Is Avery Smith going?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Going' })).toBeNull();
    expect(screen.queryByLabelText('Availability note')).toBeNull();
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=availability');
  });

  it.each([
    ['game', { type: 'game', opponent: 'Wolves', title: null }],
    ['practice', { type: 'practice', opponent: null, title: 'Skills practice' }]
  ])('lets authorized staff enable RSVP for an imported calendar %s exactly once', async (_label, eventOverrides) => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        ...eventOverrides,
        id: 'calendar-uid-1',
        isDbGame: false,
        isImported: true,
        sourceType: 'calendar',
        sourceLabel: 'Imported calendar',
        isTeamAdmin: true,
        isTeamStaff: true
      })],
      children: []
    });
    scheduleServiceMocks.enableRsvpForImportedCalendarEvent.mockResolvedValue('tracked-event-1');

    renderScheduleEventDetailWithLocation('/schedule/team-1/calendar-uid-1?childId=player-1&section=availability');

    expect(await screen.findByText('Calendar-only event')).toBeTruthy();
    expect(screen.queryByText('RSVP needed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enable RSVP' }));

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('adds a tracked copy'));
    await waitFor(() => {
      expect(scheduleServiceMocks.enableRsvpForImportedCalendarEvent).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'calendar-uid-1', type: eventOverrides.type }),
        auth.user
      );
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/tracked-event-1?childId=player-1&section=availability');
    });
    confirmSpy.mockRestore();
  });

  it.each([
    ['parents', { isTeamAdmin: false, isTeamStaff: false }],
    ['coach-only staff', { isTeamAdmin: false, isTeamStaff: true }]
  ])('explains calendar-only RSVP limits to %s without exposing the owner/admin mutation', async (_label, access) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'calendar-uid-1',
        isDbGame: false,
        isImported: true,
        sourceType: 'calendar',
        sourceLabel: 'Imported calendar',
        ...access
      })],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/calendar-uid-1?childId=player-1&section=availability');

    expect(await screen.findByText('Calendar-only event')).toBeTruthy();
    expect(screen.queryByText('RSVP needed')).toBeNull();
    expect(screen.getByText('Ask a team owner or admin to enable RSVP for this event.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable RSVP' })).toBeNull();
    expect(scheduleServiceMocks.enableRsvpForImportedCalendarEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelled', { isCancelled: true }],
    ['availability-locked', { availabilityLocked: true, availabilityCutoffLabel: '2 hours before the event' }]
  ])('defaults %s events away from Availability', async (_state, eventOverrides) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent(eventOverrides)],
      children: []
    });

    renderScheduleEventDetailWithLocation();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });
    expect(screen.queryByRole('heading', { name: 'Availability' })).toBeNull();
  });

  it('defaults score-capable tracked games to the Game tab when the route omits section', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: true,
        statTrackerConfigId: 'cfg-soccer'
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithLocation();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });

    expect(screen.getByTestId('standard-tracker-launch')).toBeTruthy();
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1');
  });

  it('keeps non-score-capable viewers on Availability when the route omits section', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: false,
        statTrackerConfigId: 'cfg-soccer'
      })],
      children: []
    });

    renderScheduleEventDetailWithLocation();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Availability' })).toBeTruthy();
    });

    expect(screen.queryByRole('heading', { name: 'Game hub' })).toBeNull();
    expect(screen.queryByTestId('standard-tracker-launch')).toBeNull();
  });

  it('preserves an explicit section query even for score-capable viewers', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: true,
        statTrackerConfigId: 'cfg-soccer'
      })],
      children: []
    });

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Availability' })).toBeTruthy();
    });

    expect(screen.queryByRole('heading', { name: 'Game hub' })).toBeNull();
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=availability');
  });

  it('does not import game-day service for availability or rideshare initial renders', async () => {
    const importer = vi.fn(async () => ({}) as any);
    setScheduleGameDayServiceImporterForTest(importer);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: true,
        rideshareSummary: { offerCount: 1, seatsLeft: 2, requests: 0, pending: 0, confirmed: 0, isFull: false }
      })],
      children: []
    });

    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    const availabilityRender = renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=availability');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Availability' })).toBeTruthy();
    });
    expect(importer).not.toHaveBeenCalled();
    availabilityRender.unmount();

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=rideshare');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Rideshare' })).toBeTruthy();
    });
    expect(importer).not.toHaveBeenCalled();
    setScheduleGameDayServiceImporterForTest();
  });
});

describe('ScheduleEventDetail live score control visibility', () => {
  beforeEach(() => {
    delete window.__ALLPLAYS_CONFIG__;
    diamondScorebookMocks.activateDiamondGame.mockReset();
    diamondScorebookMocks.getDiamondAccess.mockReset();
  });

  afterEach(() => {
    cleanup();
    delete window.__ALLPLAYS_CONFIG__;
  });

  it('only enables score controls for authenticated non-cancelled DB games with score permission', () => {
    const scoreCapableGame = buildEvent({ canUpdateScore: true });

    expect(shouldShowLiveScoreControls(scoreCapableGame, auth.user)).toBe(true);
    expect(shouldShowLiveScoreControls({ ...scoreCapableGame, canUpdateScore: false }, auth.user)).toBe(false);
    expect(shouldShowLiveScoreControls({ ...scoreCapableGame, isDbGame: false }, auth.user)).toBe(false);
    expect(shouldShowLiveScoreControls({ ...scoreCapableGame, isCancelled: true }, auth.user)).toBe(false);
    expect(shouldShowLiveScoreControls({ ...scoreCapableGame, type: 'practice' }, auth.user)).toBe(false);
    expect(shouldShowLiveScoreControls(scoreCapableGame, null)).toBe(false);
  });

  it('checks Diamond activation only when its UI launch signal is explicitly enabled', () => {
    const baseball = buildEvent({ sport: 'Baseball', canUpdateScore: true, trackingEngine: null, statTrackerConfigId: 'baseball-default' });
    const fastpitch = buildEvent({ sport: 'Fastpitch', canUpdateScore: true, trackingEngine: null, statTrackerConfigId: 'fastpitch-default' });

    expect(shouldCheckDiamondActivation(baseball, true)).toBe(false);
    expect(shouldCheckDiamondActivation(baseball, true, false)).toBe(false);
    expect(shouldCheckDiamondActivation(baseball, true, true)).toBe(true);
    expect(shouldCheckDiamondActivation(fastpitch, true, true)).toBe(true);
    expect(shouldCheckDiamondActivation({ ...baseball, sport: 'Softball' }, true, true)).toBe(true);
    expect(shouldCheckDiamondActivation({ ...baseball, trackingEngine: 'diamond-v2' }, true, true)).toBe(false);
    expect(shouldCheckDiamondActivation({ ...baseball, trackingEngine: 'future-engine' }, true, true)).toBe(false);
    expect(shouldCheckDiamondActivation({ ...baseball, isDbGame: false }, true, true)).toBe(false);
    expect(shouldCheckDiamondActivation({ ...baseball, sport: 'Soccer' }, true, true)).toBe(false);
    expect(shouldCheckDiamondActivation({ ...baseball, statTrackerConfigId: null }, true, true)).toBe(false);
    expect(shouldCheckDiamondActivation(baseball, false, true)).toBe(false);
  });

  it('keeps the Diamond activation card absent with missing or false runtime config', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        sport: 'Baseball',
        canUpdateScore: true,
        trackingEngine: null,
        statTrackerConfigId: 'baseball-default'
      })],
      children: []
    });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');
    await screen.findByRole('heading', { name: 'Game hub' });

    expect(screen.queryByTestId('diamond-activation-card')).toBeNull();
    expect(screen.queryByText(/Diamond/i)).toBeNull();
    expect(diamondScorebookMocks.getDiamondAccess).not.toHaveBeenCalled();

    cleanup();
    window.__ALLPLAYS_CONFIG__ = { diamondScorebookUiEnabled: false } as any;
    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');
    await screen.findByRole('heading', { name: 'Game hub' });

    expect(screen.queryByTestId('diamond-activation-card')).toBeNull();
    expect(screen.queryByText(/Diamond/i)).toBeNull();
    expect(diamondScorebookMocks.getDiamondAccess).not.toHaveBeenCalled();
  });

  it('shows Diamond activation only after both the UI key and server eligibility allow it', async () => {
    window.__ALLPLAYS_CONFIG__ = { diamondScorebookUiEnabled: true } as any;
    diamondScorebookMocks.getDiamondAccess.mockResolvedValue({
      eligible: true,
      canManage: true,
      teamOptIn: true,
      policyMode: 'pilot'
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        sport: 'Baseball',
        canUpdateScore: true,
        trackingEngine: null,
        statTrackerConfigId: 'baseball-default'
      })],
      children: []
    });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    expect(await screen.findByTestId('diamond-activation-card')).toBeTruthy();
    expect(diamondScorebookMocks.getDiamondAccess).toHaveBeenCalledWith('team-1', { gameId: 'game-1' });
  });

  it('keeps Diamond activation absent when the UI key is true but server eligibility denies it', async () => {
    window.__ALLPLAYS_CONFIG__ = { diamondScorebookUiEnabled: true } as any;
    diamondScorebookMocks.getDiamondAccess.mockResolvedValue({
      eligible: false,
      canManage: true,
      teamOptIn: true,
      policyMode: 'disabled'
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        sport: 'Baseball',
        canUpdateScore: true,
        trackingEngine: null,
        statTrackerConfigId: 'baseball-default'
      })],
      children: []
    });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    await waitFor(() => {
      expect(diamondScorebookMocks.getDiamondAccess).toHaveBeenCalledWith('team-1', { gameId: 'game-1' });
    });
    expect(screen.queryByTestId('diamond-activation-card')).toBeNull();
    expect(screen.getByTestId('standard-tracker-launch')).toBeTruthy();
  });

  it('routes a completed Diamond-owned game away from activation and legacy scoring controls', async () => {
    window.__ALLPLAYS_CONFIG__ = { diamondScorebookUiEnabled: true } as any;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        sport: 'Baseball',
        canUpdateScore: true,
        status: 'completed',
        liveStatus: 'completed',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        diamondRevision: 7,
        statTrackerConfigId: 'baseball-default'
      })],
      children: []
    });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    expect(await screen.findByTestId('diamond-scorebook-launch')).toHaveAttribute(
      'href',
      '/schedule/team-1/game-1/diamond-v2'
    );
    expect(screen.queryByTestId('diamond-activation-card')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start Diamond scorebook' })).toBeNull();
    expect(screen.queryByTestId('standard-tracker-launch')).toBeNull();
    expect(screen.queryByTestId('live-score-editor')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Home score up' })).toBeNull();
    expect(diamondScorebookMocks.getDiamondAccess).not.toHaveBeenCalled();
  });

  it('keeps recovery entry visible for a game already owned by Diamond while the UI key is off', async () => {
    window.__ALLPLAYS_CONFIG__ = { diamondScorebookUiEnabled: false } as any;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        sport: 'Baseball',
        canUpdateScore: true,
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        diamondRevision: 7,
        statTrackerConfigId: 'baseball-default'
      })],
      children: []
    });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=game');

    expect(await screen.findByTestId('diamond-scorebook-launch')).toHaveAttribute(
      'href',
      '/schedule/team-1/game-1/diamond-v2'
    );
    expect(screen.queryByTestId('diamond-activation-card')).toBeNull();
    expect(diamondScorebookMocks.getDiamondAccess).not.toHaveBeenCalled();
  });
});

describe('ScheduleEventDetail rideshare permissions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamAdmin: true,
        rideshareSummary: { offerCount: 1, seatsLeft: 2, requests: 1, pending: 1, confirmed: 0, isFull: false }
      })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([
      {
        id: 'offer-away',
        sourceGameId: 'game-1',
        driverUserId: 'driver-2',
        driverName: 'Dana Driver',
        seatCapacity: 3,
        seatCountConfirmed: 1,
        direction: 'to',
        note: 'Leaving from the school lot',
        status: 'open',
        requests: [
          { id: 'request-1', parentUserId: 'user-2', childId: 'player-2', childName: 'Sam', status: 'pending' }
        ]
      }
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it('identifies the driver and exact note on a deep-linked ride', async () => {
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValueOnce([{
      id: 'mine', sourceGameId: 'game-1', driverUserId: auth.user!.uid, driverName: 'Driver',
      seatCapacity: 3, seatCountConfirmed: 0, direction: 'to', note: 'QA note', status: 'open', requests: []
    }]);
    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?section=rideshare');
    const note = await screen.findByText('QA note');
    expect(note.hasAttribute('data-ride-note')).toBe(true);
    expect(note.closest('article')?.dataset.rideId).toBe('mine');
    expect(note.closest('article')?.dataset.rideOwner).toBe('true');
    expect(note.closest('section')?.dataset.rideReady).toBe('true');
  });

  it('lets team admins manage non-owned rideshare requests from the rideshare tab', async () => {
    renderScheduleEventDetail({
      ...auth,
      user: {
        ...(auth.user as any),
        uid: 'admin-1',
        email: 'admin@example.com',
        displayName: 'Alex Admin'
      } as any,
      roles: ['admin'],
      isCoach: false,
      isAdmin: false
    });

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Rideshare' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Rideshare' })[0]);

    expect(await screen.findByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.getByText('Dana Driver').closest('article')?.dataset.rideOwner).toBe('false');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Waitlist' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
  });

  it('shows a parent request action for an open rideshare offer', async () => {
    renderScheduleEventDetail({
      ...auth,
      user: {
        ...(auth.user as any),
        uid: 'parent-1',
        email: 'parent@example.com',
        displayName: 'Pat Parent'
      } as any,
      roles: ['parent'],
      isParent: true,
      isCoach: false,
      isAdmin: false
    });

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Rideshare' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Rideshare' })[0]);

    expect(await screen.findByRole('button', { name: 'Request spot' })).toBeTruthy();
  });

  it('shows a rideshare retry state instead of the empty-state copy after load failures', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent()],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleRideOffers.mockRejectedValue(new Error('Unable to load rideshare offers.'));

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Rideshare' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Rideshare' })[0]);

    await waitFor(() => {
      expect(screen.getByText('Rideshare could not be loaded for this event.')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Retry rideshare' })).toBeTruthy();
    expect(screen.queryByText('No ride offers yet for this event.')).toBeNull();
  });
});

describe('ScheduleEventDetail assignments', () => {
  it('ignores a stale assignment response after the mounted section switches events', async () => {
    let resolveFirstLoad: ((assignments: any[]) => void) | null = null;
    scheduleServiceMocks.loadParentScheduleAssignments.mockImplementation(async (event) => {
      if (event.id === 'game-1') {
        return new Promise<any[]>((resolve) => {
          resolveFirstLoad = resolve;
        });
      }
      return [{ role: 'Second game task', value: 'Taylor', claimable: false, claim: null }];
    });

    const updateEvents = vi.fn();
    const firstEvent = buildEvent({ id: 'game-1', assignments: [] });
    const secondEvent = buildEvent({
      eventKey: 'team-1::game-2::player-1::2026-06-05T18:00:00.000Z::game',
      id: 'game-2',
      assignments: []
    });
    const providerValue = (event: any) => ({
      auth,
      event,
      childEvents: [event],
      refreshEvent: vi.fn(),
      updateEvents
    });

    const rendered = render(
      <ScheduleEventDetailProvider value={providerValue(firstEvent)}>
        <AssignmentsSection />
      </ScheduleEventDetailProvider>
    );

    await waitFor(() => {
      expect(scheduleServiceMocks.loadParentScheduleAssignments).toHaveBeenCalledWith(firstEvent);
    });

    rendered.rerender(
      <ScheduleEventDetailProvider value={providerValue(secondEvent)}>
        <AssignmentsSection />
      </ScheduleEventDetailProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Second game task: Taylor')).toBeTruthy();
    });

    await act(async () => {
      resolveFirstLoad?.([{ role: 'Stale first game task', value: 'Jordan', claimable: false, claim: null }]);
      await Promise.resolve();
    });

    expect(screen.queryByText('Stale first game task: Jordan')).toBeNull();
    expect(screen.getByText('Second game task: Taylor')).toBeTruthy();
  });

  it('ignores a completed management action after the mounted section switches events', async () => {
    let resolveCreate: ((assignments: any[]) => void) | null = null;
    scheduleServiceMocks.loadParentScheduleAssignments.mockImplementation(async (event) => (
      event.id === 'game-1'
        ? []
        : [{ role: 'Second game task', value: 'Taylor', claimable: false, claim: null }]
    ));
    scheduleServiceMocks.createScheduleAssignment.mockImplementation(() => (
      new Promise<any[]>((resolve) => {
        resolveCreate = resolve;
      })
    ));

    const updateEvents = vi.fn();
    const firstEvent = buildEvent({ id: 'game-1', isTeamAdmin: true, assignments: [] });
    const secondEvent = buildEvent({
      eventKey: 'team-1::game-2::player-1::2026-06-05T18:00:00.000Z::game',
      id: 'game-2',
      isTeamAdmin: true,
      assignments: []
    });
    const providerValue = (event: any) => ({
      auth,
      event,
      childEvents: [event],
      refreshEvent: vi.fn(),
      updateEvents
    });

    const rendered = render(
      <ScheduleEventDetailProvider value={providerValue(firstEvent)}>
        <AssignmentsSection />
      </ScheduleEventDetailProvider>
    );

    await waitFor(() => expect(screen.getByText('No assignments yet')).toBeTruthy());
    const addButtons = screen.getAllByRole('button', { name: 'Add assignment' });
    fireEvent.click(addButtons[addButtons.length - 1]);
    const form = screen.getByRole('form', { name: 'Add assignment' });
    fireEvent.change(within(form).getByLabelText('Task'), { target: { value: 'First game task' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add assignment' }));

    await waitFor(() => expect(scheduleServiceMocks.createScheduleAssignment).toHaveBeenCalled());
    rendered.rerender(
      <ScheduleEventDetailProvider value={providerValue(secondEvent)}>
        <AssignmentsSection />
      </ScheduleEventDetailProvider>
    );
    await waitFor(() => expect(screen.getByText('Second game task: Taylor')).toBeTruthy());

    await act(async () => {
      resolveCreate?.([{ role: 'First game task', value: '', claimable: true, claim: null }]);
      await Promise.resolve();
    });

    expect(screen.queryByText('First game task')).toBeNull();
    expect(screen.queryByText('First game task added.')).toBeNull();
    expect(screen.getByText('Second game task: Taylor')).toBeTruthy();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockResolvedValue(true);
    liveGameReactionsServiceMocks.canUseLiveGameReactions.mockReturnValue(true);
    liveGameReactionsServiceMocks.getLiveGameReactionNotice.mockReturnValue(null);
    liveGameReactionsServiceMocks.subscribeToLiveGameReactions.mockReturnValue(vi.fn());
    liveGameChatServiceMocks.canUseLiveGameChat.mockReturnValue(true);
    liveGameChatServiceMocks.getLiveGameChatNotice.mockReturnValue(null);
    liveGameChatServiceMocks.subscribeToLiveGameChat.mockReturnValue(vi.fn());
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
  });

  it.each([true, false])('only attempts premature stamp cleanup for team admins (admin: %s)', async (isTeamAdmin) => {
    scheduleServiceMocks.isGameLiveStatusStuck.mockReturnValue(true);
    scheduleServiceMocks.repairStuckLiveGameStatusForApp.mockResolvedValue(false);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamAdmin, canUpdateScore: true, date: new Date(Date.now() + 86400000),
        status: 'scheduled', liveStatus: 'live',
        rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' }
      })],
      children: []
    });
    renderScheduleEventDetailWithRouteControls();
    await screen.findByTestId('live-score-editor');
    expect(screen.queryByText('Live now')).toBeNull();
    expect(scheduleServiceMocks.repairStuckLiveGameStatusForApp).toHaveBeenCalledTimes(isTeamAdmin ? 1 : 0);
    scheduleServiceMocks.isGameLiveStatusStuck.mockReturnValue(false);
  });

  const scoreSaveLockNotice = 'Saving score. Taps now won’t count. Tap again when enabled.';

  it('saves accepted burst taps once, blocks taps during a delayed save, and reopens with the saved score', async () => {
    let persistedScore = { homeScore: 12, awayScore: 10 };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async () => ({
      events: [buildEvent({ date: new Date(), liveStatus: 'live', status: 'live', canUpdateScore: true, ...persistedScore })],
      children: []
    }));
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });
    scheduleServiceMocks.updateGameScore.mockImplementation(async (_teamId, _gameId, score) => {
      await saveGate;
      persistedScore = score;
      return persistedScore;
    });
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({ committedLifecycle: { liveStatus: 'live' } });

    const rendered = renderScheduleEventDetailWithRouteControls();
    const tray = within(await screen.findByTestId('mobile-live-score-tray'));
    const inline = within(screen.getByTestId('live-score-editor'));
    const stickyUp = tray.getByRole('button', { name: 'Sticky away score up' });
    const inlineUp = inline.getByRole('button', { name: 'Away score up' });

    [stickyUp, inlineUp, stickyUp].forEach((button, index) => {
      expect(button).toHaveProperty('disabled', false);
      fireEvent.click(button);
      expect(inline.getByText(`12-${11 + index}`)).toBeTruthy();
      expect(tray.getByText(`12-${11 + index}`)).toBeTruthy();
    });
    expect(screen.queryByText(scoreSaveLockNotice)).toBeNull();
    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledExactlyOnceWith('team-1', 'game-1', { homeScore: 12, awayScore: 13 }, auth.user);
    }, { timeout: 2000 });

    expect(inline.getByText(scoreSaveLockNotice)).toBeTruthy();
    expect(tray.getByText(scoreSaveLockNotice)).toBeTruthy();
    expect([inline.getByText(scoreSaveLockNotice), tray.getByText(scoreSaveLockNotice)]
      .filter((notice) => notice.getAttribute('aria-live') === 'polite')).toHaveLength(1);
    [inlineUp, stickyUp].forEach((button) => {
      expect(button).toHaveProperty('disabled', true);
      fireEvent.click(button);
    });
    expect(inline.getByText('12-13')).toBeTruthy();
    expect(tray.getByText('12-13')).toBeTruthy();
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).not.toHaveBeenCalled();

    await act(async () => releaseSave());
    await tray.findByText('Score autosaved and posted to live play-by-play.');
    expect(screen.queryByText(scoreSaveLockNotice)).toBeNull();
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledExactlyOnceWith(
      'team-1', 'game-1', { homeScore: 12, awayScore: 13 }, auth.user, { homeScore: 12, awayScore: 10 }, expect.any(Function)
    );
    expect(inlineUp).toHaveProperty('disabled', false);
    fireEvent.click(inlineUp);
    await tray.findByText('Score autosaved and posted to live play-by-play.', {}, { timeout: 2000 });
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(2);
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenLastCalledWith('team-1', 'game-1', { homeScore: 12, awayScore: 14 }, auth.user);
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(2);

    rendered.unmount();
    renderScheduleEventDetailWithRouteControls();
    expect(within(await screen.findByTestId('live-score-editor')).getByText('12-14')).toBeTruthy();
    expect(within(screen.getByTestId('mobile-live-score-tray')).getByText('12-14')).toBeTruthy();
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(2);
  });

  it('keeps mobile sticky score controls synchronized with the existing autosave path', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'scheduled',
        status: 'scheduled',
        rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'scheduled' },
        canUpdateScore: true,
        homeScore: 41,
        awayScore: 38
      })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 42, awayScore: 38 });
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({ committedLifecycle: { liveStatus: 'live' } });

    renderScheduleEventDetailWithRouteControls();

    const tray = await screen.findByRole('region', { name: 'Mobile live score controls' });
    expect(tray.className).toContain('mobile-live-score-tray');
    expect(tray.querySelector('.mobile-live-score-tray__surface')).toBeTruthy();
    expect(within(tray).getByText('41-38')).toBeTruthy();

    fireEvent.click(within(tray).getByRole('button', { name: 'Sticky home score up' }));

    expect(within(tray).getByText('42-38')).toBeTruthy();
    expect(within(tray).getByText('Autosaving score change…')).toBeTruthy();
    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 42, awayScore: 38 }, auth.user);
    }, { timeout: 2000 });
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 42, awayScore: 38 }, auth.user, { homeScore: 41, awayScore: 38 }, expect.any(Function));
    await waitFor(() => {
      expect(within(tray).getByText('Score autosaved and posted to live play-by-play.')).toBeTruthy();
    });
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' }
    }));
  });

  it('warns when a score autosaves but the live play-by-play post fails', async () => {
    const publishError = new Error('Live post unavailable');
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'live', status: 'live', canUpdateScore: true, homeScore: 41, awayScore: 38 })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 42, awayScore: 38 });
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValue(publishError);

    renderScheduleEventDetailWithRouteControls();

    const tray = await screen.findByRole('region', { name: 'Mobile live score controls' });
    fireEvent.click(within(tray).getByRole('button', { name: 'Sticky home score up' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 42, awayScore: 38 }, auth.user);
      expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalled();
    }, { timeout: 2000 });
    const warning = await within(tray).findByText('Score autosaved. Live play-by-play post failed.');
    expect(warning.className).toContain('text-amber-700');
    expect(warning.className).not.toContain('text-rose-700');
    expect(consoleWarn).toHaveBeenCalledWith(
      '[schedule-event-detail] Score saved but live play-by-play posting failed.',
      { error: { name: 'Error', message: publishError.message } }
    );
    consoleWarn.mockRestore();
  });

  it('keeps the empty Assignments tab visible for team admins before assignments exist', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isDbGame: false,
        isTeamAdmin: true,
        assignments: []
      })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);

    renderScheduleEventDetailWithLocation();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Assignments' })[0].textContent).toBe('Assignments');
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Assignments' })[0]);

    await waitFor(() => {
      expect(screen.getByText('No assignments yet')).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Add assignment' })).toBeNull();
  });

  it('lets team admins add and edit assignments from the empty state', async () => {
    const createdAssignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
    const updatedAssignments = [{ role: 'Scorebook', value: 'Jamie', claimable: false, claim: null }];

    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamAdmin: true, assignments: [] })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue([]);
    scheduleServiceMocks.createScheduleAssignment.mockResolvedValue(createdAssignments);
    scheduleServiceMocks.updateScheduleAssignment.mockResolvedValue(updatedAssignments);
    scheduleServiceMocks.removeScheduleAssignment.mockResolvedValue([]);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    await waitFor(() => {
      expect(screen.getByText('No assignments yet')).toBeTruthy();
    });

    const addButtons = screen.getAllByRole('button', { name: 'Add assignment' });
    fireEvent.click(addButtons[addButtons.length - 1]);

    const addForm = screen.getByRole('form', { name: 'Add assignment' });
    fireEvent.change(within(addForm).getByLabelText('Task'), { target: { value: 'Snacks' } });
    fireEvent.click(within(addForm).getByRole('button', { name: 'Add assignment' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.createScheduleAssignment).toHaveBeenCalled();
    });
    expect(scheduleServiceMocks.createScheduleAssignment.mock.calls[0][1]).toBe(auth.user);
    expect(scheduleServiceMocks.createScheduleAssignment.mock.calls[0][2]).toEqual({
      role: 'Snacks',
      value: '',
      claimable: true
    });
    expect(screen.getByText('Snacks added.')).toBeTruthy();
    expect(screen.getByText('Snacks')).toBeTruthy();

    const snacksCard = screen.getByText('Snacks').closest('article') as HTMLElement;
    fireEvent.click(within(snacksCard).getByRole('button', { name: 'Edit' }));

    const editForm = screen.getByRole('form', { name: 'Edit assignment Snacks' });
    fireEvent.change(within(editForm).getByLabelText('Task'), { target: { value: 'Scorebook' } });
    fireEvent.click(within(editForm).getByLabelText('Let parents sign up'));
    fireEvent.change(within(editForm).getByLabelText('Assigned to'), { target: { value: 'Jamie' } });
    fireEvent.click(within(editForm).getByRole('button', { name: 'Save assignment' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateScheduleAssignment).toHaveBeenCalled();
    });
    expect(scheduleServiceMocks.updateScheduleAssignment.mock.calls[0][1]).toBe(auth.user);
    expect(scheduleServiceMocks.updateScheduleAssignment.mock.calls[0][2]).toBe('Snacks');
    expect(scheduleServiceMocks.updateScheduleAssignment.mock.calls[0][3]).toEqual({
      role: 'Scorebook',
      value: 'Jamie',
      claimable: false
    });
    expect(screen.getByText('Scorebook updated.')).toBeTruthy();
    expect(screen.getByText('Scorebook: Jamie')).toBeTruthy();

    const scorebookCard = screen.getByText('Scorebook: Jamie').closest('article') as HTMLElement;
    fireEvent.click(within(scorebookCard).getByRole('button', { name: 'Remove' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.removeScheduleAssignment).toHaveBeenCalled();
    });
    expect(scheduleServiceMocks.removeScheduleAssignment.mock.calls[0][1]).toBe(auth.user);
    expect(scheduleServiceMocks.removeScheduleAssignment.mock.calls[0][2]).toBe('Scorebook');
    expect(screen.getByText('Scorebook removed.')).toBeTruthy();
    expect(screen.getByText('No assignments yet')).toBeTruthy();
  });

  it('hides assignment management controls for non-admin viewers', async () => {
    const assignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamAdmin: false, assignments })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    await waitFor(() => {
      expect(screen.getByText('1 posted · 1 open')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: 'Add assignment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign up' })).toBeTruthy();
  });

  it('accepts five taps before debounce and replaces the saving notice with retry feedback on failure', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'live', status: 'live', canUpdateScore: true, homeScore: 12, awayScore: 10 })],
      children: []
    });
    let rejectSave!: (error: Error) => void;
    const pendingSave = new Promise<never>((_resolve, reject) => { rejectSave = reject; });
    scheduleServiceMocks.updateGameScore
      .mockReturnValueOnce(pendingSave)
      .mockResolvedValueOnce({ homeScore: 12, awayScore: 15 });
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});

    renderScheduleEventDetailWithRouteControls();

    const tray = within(await screen.findByTestId('mobile-live-score-tray'));
    const inline = within(screen.getByTestId('live-score-editor'));
    const awayUp = tray.getByRole('button', { name: 'Sticky away score up' });
    for (let score = 11; score <= 15; score++) {
      expect(awayUp).toHaveProperty('disabled', false);
      fireEvent.click(awayUp);
      expect(tray.getByText(`12-${score}`)).toBeTruthy();
      expect(screen.queryByText(scoreSaveLockNotice)).toBeNull();
    }
    expect(scheduleServiceMocks.updateGameScore).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledExactlyOnceWith('team-1', 'game-1', { homeScore: 12, awayScore: 15 }, auth.user);
    }, { timeout: 2000 });
    expect(inline.getByText(scoreSaveLockNotice)).toBeTruthy();
    expect(tray.getByText(scoreSaveLockNotice)).toBeTruthy();

    await act(async () => rejectSave(new Error('Score service unavailable')));
    expect(screen.queryByText(scoreSaveLockNotice)).toBeNull();
    expect(inline.getByText('Score service unavailable')).toBeTruthy();
    expect(tray.getByText('Score service unavailable')).toBeTruthy();
    expect(awayUp).toHaveProperty('disabled', false);
    expect(inline.getByRole('button', { name: 'Retry save' })).toHaveProperty('disabled', false);
    const retryButton = tray.getByRole('button', { name: 'Retry save from sticky controls' });
    expect(retryButton).toHaveProperty('disabled', false);
    fireEvent.click(retryButton);

    await tray.findByText('Score autosaved.');
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(2);
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenLastCalledWith('team-1', 'game-1', { homeScore: 12, awayScore: 15 }, auth.user);
  });

  it('streams and sends live game reactions from the game hub', async () => {
    let reactionCallback: (reaction: { id: string; type: 'heart' | 'fire' | 'clap' | 'wow' | 'hundred' }) => void = () => {};
    liveGameReactionsServiceMocks.subscribeToLiveGameReactions.mockImplementation((_teamId, _gameId, callback) => {
      reactionCallback = callback;
      return vi.fn();
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'live', status: 'live' })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));

    await waitFor(() => {
      expect(screen.getByTestId('live-game-reactions-panel')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Heart' })).toBeTruthy();
    });

    reactionCallback({ id: 'reaction-1', type: 'heart' });

    await waitFor(() => {
      expect(screen.getByLabelText('Live reaction heart')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Heart' }));

    await waitFor(() => {
      expect(liveGameReactionsServiceMocks.sendLiveGameReaction).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({ type: 'heart', user: auth.user }));
    });
  });

  it('uses one server-authoritative Diamond window for chat and reactions despite a device-day mismatch', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    liveGameChatServiceMocks.canUseLiveGameChat.mockReturnValue(false);
    liveGameChatServiceMocks.getLiveGameChatNotice.mockReturnValue('Device-local chat gate is closed.');
    liveGameReactionsServiceMocks.canUseLiveGameReactions.mockReturnValue(false);
    liveGameReactionsServiceMocks.getLiveGameReactionNotice.mockReturnValue('Device-local reaction gate is closed.');
    liveGameChatServiceMocks.sendLiveGameChatMessage.mockResolvedValue({ id: 'diamond-chat' });
    liveGameReactionsServiceMocks.sendLiveGameReaction.mockResolvedValue({ id: 'diamond-reaction' });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        date: new Date('2026-11-01T07:30:00.000Z'),
        liveStatus: 'live',
        status: 'live',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
      })],
      children: [],
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Live chat' }));

    const chatInput = await screen.findByLabelText('Live chat message') as HTMLTextAreaElement;
    await waitFor(() => expect(chatInput.disabled).toBe(false));
    expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: 'game-1',
      instanceId,
    });
    expect(liveGameChatServiceMocks.canUseLiveGameChat).not.toHaveBeenCalled();
    expect(liveGameReactionsServiceMocks.canUseLiveGameReactions).not.toHaveBeenCalled();

    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockClear();
    fireEvent.change(chatInput, { target: { value: 'Server-window hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(liveGameChatServiceMocks.sendLiveGameChatMessage).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    const heartButton = await screen.findByRole('button', { name: 'Heart' }) as HTMLButtonElement;
    await waitFor(() => expect(heartButton.disabled).toBe(false));
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockClear();
    fireEvent.click(heartButton);
    await waitFor(() => expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(liveGameReactionsServiceMocks.sendLiveGameReaction).toHaveBeenCalledTimes(1));
  });

  it('keeps both Diamond composers closed when the server window is false even if local gates are open', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockResolvedValue(false);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
      })],
      children: [],
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Live chat' }));
    const chatInput = await screen.findByLabelText('Live chat message') as HTMLTextAreaElement;
    await screen.findByText('Live chat is closed outside the server-verified game window.');
    expect(chatInput.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    const heartButton = await screen.findByRole('button', { name: 'Heart' }) as HTMLButtonElement;
    expect(heartButton.disabled).toBe(true);
    expect(liveGameChatServiceMocks.canUseLiveGameChat).not.toHaveBeenCalled();
    expect(liveGameReactionsServiceMocks.canUseLiveGameReactions).not.toHaveBeenCalled();
  });

  it('revalidates immediately before each Diamond send and closes both tools on a stale true', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
      })],
      children: [],
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Live chat' }));
    const chatInput = await screen.findByLabelText('Live chat message') as HTMLTextAreaElement;
    await waitFor(() => expect(chatInput.disabled).toBe(false));

    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockResolvedValueOnce(false);
    fireEvent.change(chatInput, { target: { value: 'Do not send' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Live chat is locked until the server confirms the game window.');
    expect(liveGameChatServiceMocks.sendLiveGameChatMessage).not.toHaveBeenCalled();
    expect(chatInput.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Live chat' }));
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    const heartButton = await screen.findByRole('button', { name: 'Heart' }) as HTMLButtonElement;
    await waitFor(() => expect(heartButton.disabled).toBe(false));
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockResolvedValueOnce(false);
    fireEvent.click(heartButton);
    await screen.findByText('Live reactions are locked until the server confirms the game window.');
    expect(liveGameReactionsServiceMocks.sendLiveGameReaction).not.toHaveBeenCalled();
    expect(heartButton.disabled).toBe(true);
  });

  it('ignores an older in-flight Diamond window result after a newer closed result', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    let resolveOlderWindow!: (isOpen: boolean) => void;
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow
      .mockReturnValueOnce(new Promise<boolean>((resolve) => {
        resolveOlderWindow = resolve;
      }))
      .mockResolvedValueOnce(false);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
      })],
      children: [],
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    const chatPanelButton = await screen.findByRole('button', { name: 'Live chat' });
    fireEvent.click(chatPanelButton);
    await waitFor(() => expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledTimes(1));
    fireEvent.click(chatPanelButton);
    fireEvent.click(chatPanelButton);
    await waitFor(() => expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledTimes(2));
    const chatInput = await screen.findByLabelText('Live chat message') as HTMLTextAreaElement;
    await screen.findByText('Live chat is closed outside the server-verified game window.');
    expect(chatInput.disabled).toBe(true);

    await act(async () => {
      resolveOlderWindow(true);
      await Promise.resolve();
    });
    expect(chatInput.disabled).toBe(true);
  });

  it('keeps Diamond subscriptions stable across score and clock updates', async () => {
    const initialInstanceId = '00000000-0000-4000-8000-000000000001';
    const nextInstanceId = '00000000-0000-4000-8000-000000000002';
    const baseEvent = buildEvent({
      liveStatus: 'live',
      status: 'live',
      trackingEngine: 'diamond-v2',
      diamondScorebookInstanceId: initialInstanceId,
      homeScore: 1,
      awayScore: 0,
      liveClockPeriod: 'Q1',
      liveClockMs: 30_000,
    });

    const renderHub = (panel: 'chat' | 'reactions', event: ReturnType<typeof buildEvent>) => (
      <MemoryRouter>
        <scheduleGameHubSectionModule.ScheduleGameHubSection
          auth={auth}
          event={event}
          childEvents={[event]}
          shareRowsCurrent
          requestedPanel={panel}
          onPanelChange={vi.fn()}
          onScoreUpdated={vi.fn()}
          onLiveClockUpdated={vi.fn()}
          onWrapupCompleted={vi.fn()}
          onStatsheetImported={vi.fn()}
          onGameCancelled={vi.fn()}
          onPracticeOccurrenceCancelled={vi.fn()}
          onGamePlanPublished={vi.fn()}
          onReplayVideoUpdated={vi.fn()}
          onEventRefresh={vi.fn()}
        />
      </MemoryRouter>
    );

    for (const panel of ['chat', 'reactions'] as const) {
      const subscription = panel === 'chat'
        ? liveGameChatServiceMocks.subscribeToLiveGameChat
        : liveGameReactionsServiceMocks.subscribeToLiveGameReactions;
      const { rerender, unmount } = render(renderHub(panel, baseEvent));
      await waitFor(() => expect(subscription).toHaveBeenCalledTimes(1));
      const unsubscribe = subscription.mock.results[0]?.value as ReturnType<typeof vi.fn>;

      rerender(renderHub(panel, {
        ...baseEvent,
        homeScore: 2,
        awayScore: 1,
        liveClockPeriod: 'Q2',
        liveClockMs: 45_000,
      }));
      await act(async () => { await Promise.resolve(); });
      expect(subscription).toHaveBeenCalledTimes(1);
      expect(unsubscribe).not.toHaveBeenCalled();

      rerender(renderHub(panel, { ...baseEvent, diamondScorebookInstanceId: nextInstanceId }));
      await waitFor(() => expect(subscription).toHaveBeenCalledTimes(2));
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      unmount();
      vi.clearAllMocks();
    }
  });

  it('invalidates a stale-open gate and pending Diamond send when the signed-in user changes', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const event = buildEvent({
      liveStatus: 'live',
      status: 'live',
      trackingEngine: 'diamond-v2',
      diamondScorebookInstanceId: instanceId,
    });
    const secondAuth = {
      ...auth,
      user: { ...auth.user, uid: 'coach-2', email: 'coach-2@example.com' },
    } as AuthState;
    const renderHub = (nextAuth: AuthState) => (
      <MemoryRouter>
        <scheduleGameHubSectionModule.ScheduleGameHubSection
          auth={nextAuth}
          event={event}
          childEvents={[event]}
          shareRowsCurrent
          requestedPanel="chat"
          onPanelChange={vi.fn()}
          onScoreUpdated={vi.fn()}
          onLiveClockUpdated={vi.fn()}
          onWrapupCompleted={vi.fn()}
          onStatsheetImported={vi.fn()}
          onGameCancelled={vi.fn()}
          onPracticeOccurrenceCancelled={vi.fn()}
          onGamePlanPublished={vi.fn()}
          onReplayVideoUpdated={vi.fn()}
          onEventRefresh={vi.fn()}
        />
      </MemoryRouter>
    );

    const rendered = render(renderHub(auth));
    const chatInput = await screen.findByLabelText('Live chat message') as HTMLTextAreaElement;
    await waitFor(() => expect(chatInput.disabled).toBe(false));
    let resolveFirstUser!: (isOpen: boolean) => void;
    let resolveSecondUser!: (isOpen: boolean) => void;
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow.mockClear();
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow
      .mockReturnValueOnce(new Promise<boolean>((resolve) => {
        resolveFirstUser = resolve;
      }))
      .mockReturnValueOnce(new Promise<boolean>((resolve) => {
        resolveSecondUser = resolve;
      }));

    fireEvent.change(chatInput, { target: { value: 'Do not cross accounts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledTimes(1));
    rendered.rerender(renderHub(secondAuth));
    await waitFor(() => expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).toHaveBeenCalledTimes(2));
    expect(chatInput.disabled).toBe(true);

    await act(async () => {
      resolveFirstUser(true);
      await Promise.resolve();
    });
    expect(liveGameChatServiceMocks.sendLiveGameChatMessage).not.toHaveBeenCalled();
    expect(chatInput.disabled).toBe(true);

    await act(async () => {
      resolveSecondUser(true);
      await Promise.resolve();
    });
    await waitFor(() => expect(chatInput.disabled).toBe(false));
    expect(liveGameChatServiceMocks.sendLiveGameChatMessage).not.toHaveBeenCalled();
  });

  it('fails Diamond chat and reactions closed on an unreadable window and exposes a shared retry', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue(true);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
      })],
      children: [],
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Live chat' }));

    await screen.findByText('Unable to verify the server game window. Live chat stays locked until you retry.');
    const chatInput = screen.getByLabelText('Live chat message') as HTMLTextAreaElement;
    expect(chatInput.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry live interaction check' }));
    await waitFor(() => expect(chatInput.disabled).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    const heartButton = await screen.findByRole('button', { name: 'Heart' }) as HTMLButtonElement;
    await waitFor(() => expect(heartButton.disabled).toBe(false));
  });

  it('locally vetoes a stale open Diamond window after cancellation', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isCancelled: true,
        liveStatus: 'live',
        status: 'cancelled',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
      })],
      children: [],
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Live chat' }));
    expect((await screen.findByLabelText('Live chat message') as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    expect((await screen.findByRole('button', { name: 'Heart' }) as HTMLButtonElement).disabled).toBe(true);
    expect(diamondLiveEngagementMocks.loadDiamondLiveInteractionWindow).not.toHaveBeenCalled();
  });

  it('routes Diamond game-hub chat and reactions through exact-generation service contexts', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const messageId = `diamond-chat-${'a'.repeat(64)}`;
    let diamondChatCallback: ((messages: Array<{ id: string; text?: string | null; senderName?: string | null }>) => void) | null = null;
    liveGameChatServiceMocks.subscribeToLiveGameChat.mockImplementation((_teamId, _gameId, callback) => {
      diamondChatCallback = callback;
      return vi.fn();
    });
    liveGameChatServiceMocks.sendLiveGameChatMessage.mockResolvedValue({ id: 'diamond-chat' });
    liveGameChatServiceMocks.moderateLiveGameChatMessage.mockResolvedValue({ removed: true });
    liveGameReactionsServiceMocks.sendLiveGameReaction.mockResolvedValue({ id: 'diamond-reaction' });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        trackingEngine: 'diamond-v2',
        diamondScorebookInstanceId: instanceId,
        isTeamAdmin: true
      })],
      children: []
    });

    renderScheduleEventDetail();
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Live chat' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Live chat' }));

    await waitFor(() => {
      expect(liveGameChatServiceMocks.subscribeToLiveGameChat).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.any(Function),
        expect.any(Function),
        { diamond: { trackingEngine: 'diamond-v2', instanceId } }
      );
    });
    fireEvent.change(screen.getByLabelText('Live chat message'), {
      target: { value: 'Diamond hello' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(liveGameChatServiceMocks.sendLiveGameChatMessage).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({
          text: 'Diamond hello',
          user: auth.user,
          diamond: { trackingEngine: 'diamond-v2', instanceId }
        })
      );
    });
    act(() => {
      diamondChatCallback?.([{ id: messageId, text: 'Remove me', senderName: 'Fan' }]);
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove live chat message from Fan' }));
    await waitFor(() => {
      expect(liveGameChatServiceMocks.moderateLiveGameChatMessage).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        messageId,
        {
          user: auth.user,
          diamond: { trackingEngine: 'diamond-v2', instanceId }
        }
      );
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Live reactions' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Heart' })).toBeTruthy());
    // Controls render before the passive effect subscribes after lazy loading.
    // Wait for the service boundary itself, as the chat assertion above does.
    await waitFor(() => {
      expect(liveGameReactionsServiceMocks.subscribeToLiveGameReactions).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.any(Function),
        expect.any(Function),
        { diamond: { trackingEngine: 'diamond-v2', instanceId } }
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Heart' }));
    await waitFor(() => {
      expect(liveGameReactionsServiceMocks.sendLiveGameReaction).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({
          type: 'heart',
          user: auth.user,
          diamond: { trackingEngine: 'diamond-v2', instanceId }
        })
      );
    });
  });

  it('shows reaction loading placeholders before the deferred controls finish loading', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'live', status: 'live' })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));

    expect(screen.getByText('Loading reaction controls…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Heart' })).toBeNull();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Heart' })).toBeTruthy();
    });
  });

  it('shows the legacy gate notice and disables reaction sends outside the live window', async () => {
    liveGameReactionsServiceMocks.canUseLiveGameReactions.mockReturnValue(false);
    liveGameReactionsServiceMocks.getLiveGameReactionNotice.mockReturnValue('Live reactions are closed during replay.');
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'completed', status: 'completed' })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));

    await waitFor(() => {
      expect(screen.getByText('Live reactions are closed during replay.')).toBeTruthy();
    });

    expect((screen.getByRole('button', { name: 'Heart' }) as HTMLButtonElement).disabled).toBe(true);
    expect(liveGameReactionsServiceMocks.sendLiveGameReaction).not.toHaveBeenCalled();
  });

  it('keeps generic score controls but hides basketball-only game tools for soccer teams', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        sport: 'Soccer',
        liveStatus: 'live',
        canUpdateScore: true
      })],
      children: []
    });

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByTestId('live-score-editor')).toBeTruthy();
    });

    expect(screen.getByRole('button', { name: 'Home score up' })).toBeTruthy();
    expect(screen.queryByText('Team player +2')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Foul tracker' })).toBeNull();
    expect(scheduleServiceMocks.loadHomeScoringPlayers).not.toHaveBeenCalled();
  });

  it('uses a single live clock ticker while sibling game-day panels stay stable', async () => {
    // This test watches the live clock advance in real time, so it needs the real Date.
    vi.useRealTimers();
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const updatedAt = new Date(Date.now() - 60_000);
    const readClockSeconds = (value: string | null | undefined) => {
      const match = String(value || '').match(/(\d{2}):(\d{2})/);
      if (!match) return null;
      return Number(match[1]) * 60 + Number(match[2]);
    };

    try {
      scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
        events: [buildEvent({
          liveStatus: 'live',
          canUpdateScore: true,
          liveClockMs: 60_000,
          liveClockRunning: true,
          liveClockPeriod: 'Q1',
          liveClockUpdatedAt: updatedAt,
          gamePlan: { numPeriods: 4 }
        })],
        children: []
      });
      scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
        { id: 'p1', name: 'Avery Smith', number: '12', points: 10, fouls: 1 }
      ]);
      scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
      scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);

      renderScheduleEventDetailWithRouteControls();

      await waitFor(() => {
        expect(screen.getByTestId('live-game-clock-panel')).toBeTruthy();
      });

      await waitFor(() => {
        expect(setIntervalSpy.mock.calls.filter(([, delay]) => delay === 1000)).toHaveLength(1);
      });
      const initialHeaderClock = readClockSeconds(screen.getByLabelText('Live game clock').textContent);
      const initialPanelClock = readClockSeconds(screen.getByTestId('live-game-clock-panel').textContent);
      expect(initialHeaderClock).not.toBeNull();
      expect(initialHeaderClock).toBe(initialPanelClock);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: '#12 Avery Smith plus 2 points' })).toBeTruthy();
      });
      expect(screen.getByRole('button', { name: 'Foul tracker' }).getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByTestId('game-day-foul-panel')).toBeNull();
      expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).not.toHaveBeenCalled();

      const liveScoreEditor = screen.getByTestId('live-score-editor');
      const scoreEditorMarkup = liveScoreEditor.innerHTML;

      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 2_100));
      });

      const updatedHeaderClock = readClockSeconds(screen.getByLabelText('Live game clock').textContent);
      const updatedPanelClock = readClockSeconds(screen.getByTestId('live-game-clock-panel').textContent);
      expect(updatedHeaderClock).not.toBeNull();
      expect(updatedHeaderClock).toBe(updatedPanelClock);
      expect(updatedHeaderClock).toBeGreaterThanOrEqual((initialHeaderClock ?? 0) + 1);
      expect(screen.getByTestId('live-score-editor').innerHTML).toBe(scoreEditorMarkup);
      expect(screen.queryByTestId('game-day-foul-panel')).toBeNull();
      expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).not.toHaveBeenCalled();
    } finally {
      setIntervalSpy.mockRestore();
    }
  }, 15000);

  it('shares one loaded scoring roster between score and foul game hub panels', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        canUpdateScore: true,
        liveClockPeriod: 'Q1',
        gamePlan: { numPeriods: 4 }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', number: '12', points: 10, fouls: 1 }
    ]);
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([
      { id: 'f1', eventId: 'f1', type: 'stat', statKey: 'fouls', value: 6, period: 'Q1', isOpponent: false }
    ]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '#12 Avery Smith plus 2 points' })).toBeTruthy();
    });
    expect(screen.queryByTestId('game-day-foul-panel')).toBeNull();
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Foul tracker' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '#12 Avery Smith add foul' })).toBeTruthy();
      expect(screen.getByText('6 team fouls this period')).toBeTruthy();
    });

    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenCalledWith('team-1', 'game-1');
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).toHaveBeenCalledTimes(1);
  });

  it('keeps foul entry disabled when foul history fails to load', async () => {
    const historyError = new Error('History unavailable');
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        canUpdateScore: true,
        liveClockPeriod: 'Q1',
        gamePlan: { numPeriods: 4 }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', number: '12', points: 10, fouls: 1 }
    ]);
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockRejectedValue(historyError);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    fireEvent.click(await screen.findByRole('button', { name: 'Foul tracker' }));

    await waitFor(() => {
      expect(screen.getByText('Foul history could not be loaded. Refresh before recording fouls.')).toBeTruthy();
    });

    const addFoulButton = screen.getByRole('button', { name: '#12 Avery Smith add foul' });
    expect(addFoulButton).toHaveProperty('disabled', true);

    fireEvent.click(addFoulButton);

    expect(scheduleServiceMocks.recordPlayerGameStat).not.toHaveBeenCalled();
    expect(consoleWarn).toHaveBeenCalledWith(
      '[schedule-event-detail] Unable to load foul tracker state.',
      { error: { name: 'Error', message: historyError.message } }
    );
    consoleWarn.mockRestore();
  });

  it('invalidates the shared scoring roster once when switching game hub events', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async (_user, { eventId }) => ({
      events: [eventId === 'game-2'
        ? buildEvent({
            eventKey: 'team-1::game-2::player-1::2026-06-05T18:00:00.000Z::game',
            id: 'game-2',
            opponent: 'Lions',
            liveStatus: 'live',
            canUpdateScore: true,
            liveClockPeriod: 'Q1',
            gamePlan: { numPeriods: 4 }
          })
        : buildEvent({
            liveStatus: 'live',
            canUpdateScore: true,
            liveClockPeriod: 'Q1',
            gamePlan: { numPeriods: 4 }
          })],
      children: []
    }));
    scheduleServiceMocks.loadHomeScoringPlayers.mockImplementation(async (_teamId, gameId) => (
      gameId === 'game-2'
        ? [{ id: 'p2', name: 'Jordan Lee', number: '7', points: 4, fouls: 0 }]
        : [{ id: 'p1', name: 'Avery Smith', number: '12', points: 10, fouls: 1 }]
    ));
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '#12 Avery Smith plus 2 points' })).toBeTruthy();
    });
    expect(screen.queryByTestId('game-day-foul-panel')).toBeNull();
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '#7 Jordan Lee plus 2 points' })).toBeTruthy();
    });
    expect(screen.queryByTestId('game-day-foul-panel')).toBeNull();
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Foul tracker' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '#7 Jordan Lee add foul' })).toBeTruthy();
    });

    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenCalledTimes(2);
    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenNthCalledWith(1, 'team-1', 'game-1');
    expect(scheduleServiceMocks.loadHomeScoringPlayers).toHaveBeenNthCalledWith(2, 'team-1', 'game-2');
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).toHaveBeenCalledWith('team-1', 'game-2', { fullHistory: true });
  });

  it('allows an admin to delete a cancelled game from detail without hub access and retains a denied confirmation', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamAdmin: true, canUpdateScore: false, isCancelled: true })], children: []
    });
    scheduleServiceMocks.deleteScheduledGameForApp
      .mockRejectedValueOnce(new Error('Permission denied.'))
      .mockResolvedValueOnce({ deleted: true, scope: 'game' });
    renderScheduleEventDetailWithLocation();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete game' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this game?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete game permanently' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Permission denied.');
    expect(screen.getByTestId('event-route')).toHaveTextContent('/schedule/team-1/game-1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete game permanently' }));
    await waitFor(() => expect(screen.getByTestId('event-route').textContent).toBe('/schedule'));
    expect(screen.getByText('Schedule', { exact: true })).toBeInTheDocument();
  });

  it.each(['game', 'practice'] as const)('returns to the originating scope after deleting in the %s editor', async (type) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ type, title: type === 'practice' ? 'Team practice' : null, isTeamAdmin: true, canUpdateScore: true })],
      children: []
    });
    const deletion = type === 'game' ? scheduleServiceMocks.deleteScheduledGameForApp : scheduleServiceMocks.deleteScheduledPracticeForApp;
    deletion.mockResolvedValueOnce({ deleted: true, scope: type });
    render(
      <MemoryRouter initialEntries={[{ pathname: '/schedule/team-1/game-1', search: '?section=game', state: { scheduleScope: 'staff' } }]}>
        <LocationProbe />
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={auth} />} />
          <Route path="/schedule" element={<div>Schedule</div>} />
        </Routes>
      </MemoryRouter>
    );
    const editor = await screen.findByRole('region', { name: `Edit ${type} schedule` });
    fireEvent.click(within(editor).getByRole('button', { name: `Delete ${type}` }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: `Delete ${type} permanently` }));
    await waitFor(() => expect(screen.getByTestId('event-route')).toHaveTextContent('/schedule?scope=staff'));
    expect(deletion).toHaveBeenCalledTimes(1);
  });

  it('preserves dirty game schedule edits when same-event score updates refresh the event object', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamAdmin: true,
        canUpdateScore: true,
        homeScore: 0,
        awayScore: 0,
        liveStatus: 'live'
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.updateGameScore.mockResolvedValueOnce({ homeScore: 1, awayScore: 0 });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit game' }));
    expect(screen.getByLabelText('Home / away')).not.toBeDisabled();
    expect(screen.getByLabelText('Tracker config')).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Aux Gym' } });

    const liveScoreEditor = await screen.findByTestId('live-score-editor');
    fireEvent.click(within(liveScoreEditor).getByRole('button', { name: 'Home score up' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 1, awayScore: 0 }, auth.user);
    }, { timeout: 2000 });
    expect((screen.getByLabelText('Location') as HTMLInputElement).value).toBe('Aux Gym');

    fireEvent.click(screen.getByRole('button', { name: 'Save game' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateScheduledGameForApp).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({ location: 'Aux Gym' }),
        auth.user
      );
    });
  });

  it('locks game edits through refresh and keeps the save confirmation', async () => {
    const game = buildEvent({ isTeamAdmin: true });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({ events: [game], children: [] });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit game' }));
    const summary = within(screen.getByRole('heading', { level: 1 }).closest('section')!);
    expect(summary.getByText('Main Gym', { selector: 'span.truncate' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Aux Gym' } });
    const refreshedDetail = { events: [{ ...game, location: 'Aux Gym', notes: 'Use the side entrance' }], children: [] };
    let resolveRefresh!: (detail: typeof refreshedDetail) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(new Promise<typeof refreshedDetail>((resolve) => {
      resolveRefresh = resolve;
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Save game' }));

    await waitFor(() => expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Notes')).toBeDisabled();
    expect(screen.getByLabelText('Location')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Saving' })).toBeDisabled();

    await act(async () => resolveRefresh(refreshedDetail));

    await waitFor(() => {
      expect(summary.getByText('Aux Gym', { selector: 'span.truncate' })).toBeInTheDocument();
      expect(screen.getByLabelText('Notes')).toBeEnabled();
      expect(screen.getByLabelText('Notes')).toHaveValue('Use the side entrance');
      expect(screen.getByRole('button', { name: 'Save game' })).toBeEnabled();
    });
    expect(screen.getByText('Game schedule was updated.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'West Gym' } });
    expect(screen.queryByText('Game schedule was updated.')).not.toBeInTheDocument();
  });

  it('hands a changed and cleared tracker from Edit to the open Final report', async () => {
    let saved: string | null = 'A';
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async () => ({
      events: [buildEvent({ isTeamAdmin: true, liveStatus: 'completed', status: 'completed', statTrackerConfigId: saved })],
      children: []
    }));
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockResolvedValue([{ id: 'B', name: 'Setup B' }]);
    const save = async (_team: string, _game: string, form: ScheduleGameFormInput) => {
      saved = form.statTrackerConfigId || null;
      return { updated: true, eventId: 'game-1' };
    };
    scheduleServiceMocks.updateScheduledGameForApp.mockImplementationOnce(save).mockImplementationOnce(save);
    gameReportServiceMocks.loadGameReportSections.mockImplementation(async () => ({
      game: { id: 'game-1', status: 'completed' }, team: { id: 'team-1' }, summary: 'Report: ' + saved,
      plays: [], opponentRows: [], opponentStatKeys: [], teamInsights: [], playerInsightRows: [], highlightClips: [],
      teamStatKeys: [], teamStats: {}, statKeys: [], statLabels: {}, playerRows: [], hasPlayingTime: false
    }));
    renderScheduleEventDetailWithRouteControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Report sections' }));
    await screen.findByText('Report: A');
    fireEvent.click(screen.getByRole('button', { name: 'Edit game' }));
    await screen.findByRole('option', { name: 'Setup B' });
    for (const value of ['B', '']) {
      fireEvent.change(screen.getByLabelText('Tracker config'), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Save game' }));
      await screen.findByText('Report: ' + (value || 'null'));
      expect(saved).toBe(value || null);
    }
    expect(scheduleServiceMocks.updateScheduledGameForApp).toHaveBeenCalledTimes(2);
  });

  it('shows the saved tracker outside the first 100 options and saves it until explicitly cleared', async () => {
    const inventory = Array.from({ length: 101 }, (_, index) => ({
      id: `cfg-${index}`, name: `Setup ${String(index).padStart(3, '0')}`
    }));
    const assigned = inventory[100];
    let record = { id: 'game-1', date: '2026-06-04T18:00:00.000Z', opponent: 'Wolves', location: 'Main Gym', statTrackerConfigId: assigned.id as string | null };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async () => ({
      events: [buildEvent({ ...mapScheduleEventRecord(record), isTeamAdmin: true })], children: []
    }));
    const saveRecord: (teamId: string, id: string, form: ScheduleGameFormInput) => Promise<unknown> = async (_teamId, _id, form) => {
      record = { ...record, location: form.location ?? '', statTrackerConfigId: form.statTrackerConfigId || null };
      return { updated: true, eventId: record.id };
    };
    scheduleServiceMocks.updateScheduledGameForApp.mockImplementationOnce(saveRecord).mockImplementationOnce(saveRecord);
    let resolveOptions!: (options: typeof inventory) => void;
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockReturnValueOnce(new Promise((resolve) => { resolveOptions = resolve; }));
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockResolvedValueOnce(inventory.slice(0, 100));
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockResolvedValueOnce(inventory.slice(0, 100));

    renderScheduleEventDetailWithRouteControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit game' }));
    const tracker = screen.getByLabelText<HTMLSelectElement>('Tracker config');
    const expectAssignment = () => {
      expect(tracker).toHaveValue(assigned.id);
      expect(tracker.selectedOptions[0]).toHaveTextContent(`Assigned tracker config: ${assigned.id}`);
    };
    expectAssignment();
    await act(async () => resolveOptions(inventory.slice(0, 100)));
    expect(within(tracker).getByRole('option', { name: 'Setup 099' })).toBeInTheDocument();
    expectAssignment();

    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Aux Gym' } });
    const saveAndReopen = async (value: string, count: number) => {
      fireEvent.click(screen.getByRole('button', { name: 'Save game' }));
      await screen.findByText('Game schedule was updated.');
      expect(scheduleServiceMocks.updateScheduledGameForApp).toHaveBeenNthCalledWith(
        count, 'team-1', 'game-1', expect.objectContaining({ location: 'Aux Gym', statTrackerConfigId: value }), auth.user
      );
      fireEvent.click(screen.getByRole('button', { name: 'Hide editor' }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit game' }));
      await waitFor(() => expect(screen.getByLabelText('Tracker config')).toHaveValue(value));
    };
    await saveAndReopen(assigned.id, 1);
    fireEvent.change(screen.getByLabelText('Tracker config'), { target: { value: '' } });
    await saveAndReopen('', 2);
    expect(screen.getByLabelText<HTMLSelectElement>('Tracker config').selectedOptions[0]).toHaveTextContent('No tracker config');
  });

  it.each(['matched', 'cleared', 'empty'] as const)('keeps the tracker draft intact when late options arrive (%s)', async (outcome) => {
    const assigned = { id: 'cfg-saved', name: 'Saved setup' };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamAdmin: true, statTrackerConfigId: assigned.id })], children: []
    });
    let resolveOptions!: (options: typeof assigned[]) => void;
    scheduleServiceMocks.loadScheduleStatTrackerConfigsForApp.mockReturnValueOnce(new Promise((resolve) => { resolveOptions = resolve; }));

    renderScheduleEventDetailWithRouteControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit game' }));
    const tracker = screen.getByLabelText<HTMLSelectElement>('Tracker config');
    expect(tracker).toHaveValue(assigned.id);
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Aux Gym' } });
    if (outcome === 'cleared') fireEvent.change(tracker, { target: { value: '' } });

    await act(async () => resolveOptions(outcome === 'empty' ? [] : [assigned]));
    expect(screen.getByLabelText('Location')).toHaveValue('Aux Gym');
    expect(tracker).toHaveValue(outcome === 'cleared' ? '' : assigned.id);
    expect(tracker.selectedOptions[0]).toHaveTextContent(
      outcome === 'cleared' ? 'No tracker config' : outcome === 'empty' ? `Assigned tracker config: ${assigned.id}` : assigned.name
    );
    expect(Array.from(tracker.options).filter((option) => option.value === assigned.id)).toHaveLength(1);
  });

  it('locks Diamond schedule identity fields while saving unrelated edits', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamAdmin: true,
        trackingEngine: 'diamond-v2',
        isHome: true,
        statTrackerConfigId: 'cfg-basketball'
      })],
      children: []
    });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    fireEvent.click(await screen.findByRole('button', { name: 'Edit game' }));

    expect(screen.getByLabelText('Home / away')).toBeDisabled();
    expect(screen.getByLabelText('Tracker config')).toBeDisabled();
    expect(screen.getByText('Home/away and tracker config are locked after Diamond activation.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Diamond Field' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save game' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateScheduledGameForApp).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({ location: 'Diamond Field' }),
        auth.user,
        { preservePinnedDiamondFields: true }
      );
    });
  });

  it('links staff scorekeepers from the app game hub to the standard tracker route', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: true,
        statTrackerConfigId: 'cfg-soccer',
        homeScore: 1,
        awayScore: 0
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    const launchLink = await screen.findByTestId('standard-tracker-launch');

    expect(launchLink.textContent).toContain('Standard tracker');
    expect(launchLink.getAttribute('href')).toBe('/schedule/team-1/game-1/track');
  });

  it('does not offer a broken standard tracker launch when the game has no tracker config', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: true,
        statTrackerConfigId: null
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    expect(await screen.findByText('Assign a tracker config in Edit game before opening Standard scoring.')).toBeTruthy();
    expect(screen.queryByText(/Diamond/i)).toBeNull();
    expect(screen.queryByTestId('standard-tracker-launch')).toBeNull();
  });

  it('starts the live clock and advances the period from the app game hub', async () => {
    scheduleServiceMocks.updateLiveGameClockState
      .mockResolvedValueOnce({
        liveClockMs: 0,
        liveClockRunning: true,
        liveClockPeriod: 'Q1',
        period: 'Q1',
        liveClockUpdatedAt: new Date('2026-06-12T04:00:00.000Z'),
        liveStatus: 'live'
      })
      .mockResolvedValueOnce({
        liveClockMs: 0,
        liveClockRunning: true,
        liveClockPeriod: 'Q2',
        period: 'Q2',
        liveClockUpdatedAt: new Date('2026-06-12T04:00:05.000Z'),
        liveStatus: 'live'
      });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        date: new Date(),
        liveStatus: 'scheduled',
        rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'scheduled' },
        canUpdateScore: true,
        liveClockMs: 0,
        liveClockRunning: false,
        liveClockPeriod: 'Q1',
        gamePlan: { numPeriods: 4 }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByTestId('live-game-clock-panel')).toBeTruthy();
    });
    expect(screen.getByText('Start or pause the clock, then advance the period as the game progresses.')).toBeTruthy();
    expect(screen.getByText('The clock stays accurate if you leave the app and come back.')).toBeTruthy();
    expect(screen.queryByText(/legacy tracker|persisted timestamp/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Start clock' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateLiveGameClockState).toHaveBeenNthCalledWith(1, 'team-1', 'game-1', expect.objectContaining({
        liveClockRunning: true,
        liveClockPeriod: 'Q1'
      }), auth.user);
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pause clock' })).toBeTruthy();
    });
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' }
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Advance period' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateLiveGameClockState).toHaveBeenNthCalledWith(2, 'team-1', 'game-1', expect.objectContaining({
        liveClockRunning: true,
        liveClockPeriod: 'Q2'
      }), auth.user);
    });

    expect(screen.getAllByText(/LIVE · Q2/i).length).toBeGreaterThan(0);
  });

  it('preserves elapsed running clock time while the game-day service import is loading', async () => {
    const updatedAt = new Date(Date.now() - 30_000).toISOString();
    const updateLiveGameClockState = vi.fn(async (_teamId, _gameId, payload) => ({
      liveClockMs: payload.liveClockMs,
      liveClockRunning: payload.liveClockRunning,
      liveClockPeriod: payload.liveClockPeriod,
      period: payload.liveClockPeriod,
      liveClockUpdatedAt: new Date(),
      liveStatus: 'live'
    }));
    let resolveImporter: (module: any) => void = () => {};
    const importerPromise = new Promise<any>((resolve) => {
      resolveImporter = resolve;
    });
    const importer = vi.fn(() => importerPromise);
    setScheduleGameDayServiceImporterForTest(importer);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        canUpdateScore: true,
        liveClockMs: 60_000,
        liveClockRunning: true,
        liveClockPeriod: 'Q1',
        liveClockUpdatedAt: updatedAt,
        gamePlan: { numPeriods: 4 }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    try {
      renderScheduleEventDetailWithRouteControls();

      await waitFor(() => {
        expect(screen.getByTestId('live-game-clock-panel')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Pause clock' }));

      expect(updateLiveGameClockState).not.toHaveBeenCalled();

      resolveImporter({
        loadAutoFilledLineupDraftPreviewForApp: vi.fn(() => Promise.resolve({ availablePlayers: [], goingPlayers: [], gamePlan: null })),
        publishGamePlanForApp: vi.fn(),
        publishLiveScoreUpdateEvent: vi.fn(),
        recordPlayerGameStat: vi.fn(),
        recordPlayerScoringStat: vi.fn(),
        undoRecordedPlayerGameStat: vi.fn(),
        saveScheduledGameLineupDraftForApp: vi.fn(),
        completeGameWrapupForApp: vi.fn(),
        loadGameDayLiveEventsForApp: vi.fn(() => Promise.resolve([])),
        saveGameDaySubstitutionForApp: vi.fn(),
        updateLiveGameClockState,
        buildLiveGameClockPeriods: vi.fn(() => ['Q1', 'Q2', 'Q3', 'Q4']),
        resolveLiveGameClockSnapshot: vi.fn(),
        LINEUP_FORMATIONS: {},
        getLineupPublishStatus: vi.fn(() => 'Lineup draft is not published.'),
        hasLineupDraft: vi.fn(() => false)
      });

      await waitFor(() => {
        expect(updateLiveGameClockState).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
          liveClockMs: expect.any(Number),
          liveClockRunning: false,
          liveClockPeriod: 'Q1'
        }), auth.user);
      });
      expect(updateLiveGameClockState.mock.calls[0][2].liveClockMs).toBeGreaterThanOrEqual(89_000);
    } finally {
      setScheduleGameDayServiceImporterForTest();
    }
  });

  it('tracks player fouls, shows bonus state, and resets team fouls by period', async () => {
    scheduleServiceMocks.updateLiveGameClockState.mockResolvedValueOnce({
      liveClockMs: 0,
      liveClockRunning: true,
      liveClockPeriod: 'Q2',
      period: 'Q2',
      liveClockUpdatedAt: new Date('2026-06-12T04:00:05.000Z'),
      liveStatus: 'live'
    });
    scheduleServiceMocks.recordPlayerGameStat.mockResolvedValue({
      homeScore: 10,
      awayScore: 8,
      playerId: 'p1',
      playerName: 'Avery Smith',
      playerNumber: '12',
      statKey: 'fouls',
      value: 1,
      playerStatTotal: 4,
      trackerEventId: 'tracker-foul-1',
      liveEventId: 'live-foul-1',
      liveEvent: { eventId: 'live-foul-1', type: 'stat', statKey: 'fouls', value: 1, period: 'Q1', isOpponent: false },
      committedLifecycle: { liveStatus: 'live' }
    });
    scheduleServiceMocks.undoRecordedPlayerGameStat.mockResolvedValue({
      homeScore: 10,
      awayScore: 8,
      playerId: 'p1',
      statKey: 'fouls',
      playerStatTotal: 3,
      trackerEventId: 'tracker-foul-undo-1',
      liveEventId: 'live-foul-undo-1',
      liveEvent: {
        eventId: 'live-foul-undo-1',
        type: 'stat',
        statKey: 'fouls',
        value: -1,
        period: 'Q1',
        isOpponent: false,
        description: 'Undo #12 Avery Smith FOULS +1'
      }
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        status: 'scheduled',
        liveStatus: 'scheduled',
        rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'scheduled' },
        canUpdateScore: true,
        homeScore: 10,
        awayScore: 8,
        liveClockMs: 0,
        liveClockRunning: true,
        liveClockPeriod: 'Q1',
        gamePlan: { numPeriods: 4 }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', number: '12', points: 10, fouls: 3 },
      { id: 'p2', name: 'Blake Jones', number: '7', points: 6, fouls: 1 }
    ]);
    const completeHistory = [
      { id: 'f1', eventId: 'f1', type: 'stat', statKey: 'fouls', value: 7, period: 'Q1', isOpponent: false },
      { id: 'undo1', eventId: 'undo1', type: 'stat', statKey: 'fouls', value: -1, period: 'Q1', isOpponent: false },
      { id: 'f2', eventId: 'f2', type: 'stat', statKey: 'fouls', value: 1, period: 'Q2', isOpponent: false },
      ...Array.from({ length: 20 }, (_, index) => ({
        id: `score-${index}`, eventId: `score-${index}`, type: 'stat', statKey: 'pts', value: 2, period: 'Q1', isOpponent: false
      }))
    ];
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockImplementation(async (_teamId, _gameId, options) => (
      options?.fullHistory ? completeHistory : completeHistory.slice(-20)
    ));
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);

    renderScheduleEventDetailWithRouteControls();

    fireEvent.click(await screen.findByRole('button', { name: 'Foul tracker' }));

    await waitFor(() => {
      expect(screen.getByTestId('game-day-foul-panel')).toBeTruthy();
    });

    await waitFor(() => {
      expect(screen.getByLabelText('Team foul bonus state').textContent).toContain('Q1 · No bonus');
      expect(screen.getByText('6 team fouls this period')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '#12 Avery Smith add foul' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.recordPlayerGameStat).toHaveBeenCalledWith('team-1', 'game-1', 'p1', expect.objectContaining({ statKey: 'fouls', value: 1 }), auth.user);
    });
    expect(screen.getByLabelText('Team foul bonus state').textContent).toContain('Q1 · Bonus');
    expect(screen.getByText('7 team fouls this period')).toBeTruthy();
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' }
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Foul tracker' }));
    expect(screen.getByRole('button', { name: 'Foul tracker' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('game-day-foul-panel').closest('[hidden]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Foul tracker' }));
    expect(screen.getByRole('button', { name: 'Undo last foul' })).toHaveProperty('disabled', false);
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Undo last foul' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.undoRecordedPlayerGameStat).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({ trackerEventId: 'tracker-foul-1', liveEventId: 'live-foul-1', statKey: 'fouls' }), auth.user);
    });
    expect(screen.getByLabelText('Team foul bonus state').textContent).toContain('Q1 · No bonus');
    expect(screen.getByText('Last foul undone.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Advance period' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Team foul bonus state').textContent).toContain('Q2 · No bonus');
    });
    expect(screen.getByText('1 team fouls this period')).toBeTruthy();
  });

  it('renders in-route live chat, streams messages, and keeps watch live links external', async () => {
    let chatCallback: (messages: Array<{ id: string; text?: string | null; senderName?: string | null; createdAt?: unknown }>) => void = () => {};
    liveGameChatServiceMocks.subscribeToLiveGameChat.mockImplementation((_teamId, _gameId, callback) => {
      chatCallback = callback;
      return vi.fn();
    });
    liveGameChatServiceMocks.sendLiveGameChatMessage.mockResolvedValue({ id: 'sent-1' });
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([
      {
        id: 'watch-live',
        icon: 'video',
        title: 'Watch live',
        detail: 'Open the live stream.',
        actionLabel: 'Watch live',
        url: 'https://allplays.ai/live-game-overlay.html?teamId=team-1&gameId=game-1',
        shareTitle: 'Watch live',
        shareText: 'Watch live',
        shareLabel: 'Watch live',
        actionKind: 'open'
      }
    ]);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'live', status: 'live' })],
      children: []
    });

    const { unmount } = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live chat' }));

    await waitFor(() => {
      expect(screen.getByTestId('live-game-chat-panel')).toBeTruthy();
    });
    await waitFor(() => {
      expect(liveGameChatServiceMocks.subscribeToLiveGameChat).toHaveBeenCalledTimes(1);
    });

    chatCallback([
      { id: 'm2', text: 'Second', senderName: 'Parent Two', createdAt: '2026-06-04T18:02:00.000Z' },
      { id: 'm1', text: 'First', senderName: 'Parent One', createdAt: '2026-06-04T18:01:00.000Z' }
    ]);

    await waitFor(() => {
      const messageRows = screen.getAllByTestId(/live-chat-message-/);
      expect(messageRows).toHaveLength(2);
      expect(messageRows[0]?.textContent).toContain('First');
      expect(messageRows[1]?.textContent).toContain('Second');
    });

    fireEvent.change(screen.getByLabelText('Live chat message'), { target: { value: "Let's go Bears" } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(liveGameChatServiceMocks.sendLiveGameChatMessage).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
        text: "Let's go Bears",
        user: auth.user
      }));
    });
    expect((screen.getByLabelText('Live chat message') as HTMLTextAreaElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Watch live' }));
    expect(publicActionMocks.openPublicUrl).toHaveBeenCalledWith('https://allplays.ai/live-game-overlay.html?teamId=team-1&gameId=game-1');

    const unsubscribe = liveGameChatServiceMocks.subscribeToLiveGameChat.mock.results[0]?.value as ReturnType<typeof vi.fn>;
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('keeps mobile live chat pinned to latest messages unless the viewer scrolls up', async () => {
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    const frameCallbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const frameId = nextFrameId++;
      frameCallbacks.set(frameId, callback);
      return frameId;
    });
    const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((frameId) => {
      frameCallbacks.delete(frameId);
    });
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    const flushAnimationFrame = async () => {
      const callbacks = [...frameCallbacks.values()];
      frameCallbacks.clear();
      await act(async () => callbacks.forEach((callback) => callback(performance.now())));
    };
    let chatCallback: (messages: Array<{ id: string; text?: string | null; senderName?: string | null; createdAt?: unknown }>) => void = () => {};
    liveGameChatServiceMocks.subscribeToLiveGameChat.mockImplementation((_teamId, _gameId, callback) => {
      chatCallback = callback;
      return vi.fn();
    });
    liveGameChatServiceMocks.sendLiveGameChatMessage.mockResolvedValue({ id: 'sent-1' });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'live', status: 'live' })],
      children: []
    });

    const { unmount } = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live chat' }));

    await waitFor(() => {
      expect(liveGameChatServiceMocks.subscribeToLiveGameChat).toHaveBeenCalledTimes(1);
    });

    const scroller = screen.getByTestId('live-game-chat-messages') as HTMLDivElement;
    const metrics = installScrollMetrics(scroller, { scrollHeight: 520, clientHeight: 160 });
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    });
    frameCallbacks.clear();
    requestFrame.mockClear();
    cancelFrame.mockClear();
    scrollIntoView.mockClear();
    setTimeoutSpy.mockClear();

    await act(async () => {
      chatCallback(buildLiveChatMessages(8));
    });
    expect(requestFrame).toHaveBeenCalledTimes(1);
    await flushAnimationFrame();
    expect(scroller.scrollTop).toBe(360);
    expect(metrics.setScrollTop).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();

    scroller.scrollTop = 330;
    fireEvent.scroll(scroller);
    metrics.setScrollTop.mockClear();
    requestFrame.mockClear();
    metrics.scrollHeight = 600;
    await act(async () => {
      chatCallback(buildLiveChatMessages(9));
    });
    expect(requestFrame).toHaveBeenCalledTimes(1);
    await flushAnimationFrame();
    expect(scroller.scrollTop).toBe(440);
    expect(metrics.setScrollTop).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Live chat message'), { target: { value: "Let's go Bears" } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(liveGameChatServiceMocks.sendLiveGameChatMessage).toHaveBeenCalledWith('team-1', 'game-1', expect.objectContaining({
        text: "Let's go Bears",
        user: auth.user
      }));
    });

    const messagesWithSentEcho = [
      ...buildLiveChatMessages(9),
      {
        id: 'sent-1',
        text: "Let's go Bears",
        senderName: 'Coach Carter',
        createdAt: '2026-06-04T18:10:00.000Z'
      }
    ];
    metrics.scrollHeight = 680;
    metrics.setScrollTop.mockClear();
    await act(async () => {
      chatCallback(messagesWithSentEcho);
    });
    await flushAnimationFrame();
    expect(scroller.scrollTop).toBe(520);
    expect(metrics.setScrollTop).toHaveBeenCalledTimes(1);

    scroller.scrollTop = 160;
    fireEvent.scroll(scroller);
    metrics.setScrollTop.mockClear();
    metrics.scrollHeight = 760;
    await act(async () => {
      chatCallback([
        ...messagesWithSentEcho,
        {
          id: 'm11',
          text: 'Inbound while reading older messages',
          senderName: 'Parent 11',
          createdAt: '2026-06-04T18:11:00.000Z'
        }
      ]);
    });
    await waitFor(() => {
      expect(screen.getByTestId('live-chat-message-m11')).toBeTruthy();
    });
    expect(scroller.scrollTop).toBe(160);
    expect(metrics.setScrollTop).not.toHaveBeenCalled();

    scroller.scrollTop = 590;
    fireEvent.scroll(scroller);
    metrics.scrollHeight = 840;
    metrics.setScrollTop.mockClear();
    await act(async () => {
      chatCallback([
        ...messagesWithSentEcho,
        {
          id: 'm11',
          text: 'Inbound while reading older messages',
          senderName: 'Parent 11',
          createdAt: '2026-06-04T18:11:00.000Z'
        },
        {
          id: 'm12',
          text: 'Back at the latest',
          senderName: 'Parent 12',
          createdAt: '2026-06-04T18:12:00.000Z'
        }
      ]);
    });
    await flushAnimationFrame();
    expect(scroller.scrollTop).toBe(680);
    expect(metrics.setScrollTop).toHaveBeenCalledTimes(1);

    metrics.setScrollTop.mockClear();
    await act(async () => {
      chatCallback([...buildLiveChatMessages(12), {
        id: 'm13',
        text: 'Pending during close',
        senderName: 'Parent 13',
        createdAt: '2026-06-04T18:13:00.000Z'
      }]);
    });
    const pendingFrameId = nextFrameId - 1;
    unmount();
    expect(cancelFrame).toHaveBeenCalledWith(pendingFrameId);
    expect(frameCallbacks.size).toBe(0);
    expect(metrics.setScrollTop).not.toHaveBeenCalled();

    requestFrame.mockRestore();
    cancelFrame.mockRestore();
    setTimeoutSpy.mockRestore();
    if (originalScrollIntoView) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView);
    } else {
      delete (Element.prototype as { scrollIntoView?: Element['scrollIntoView'] }).scrollIntoView;
    }
  });

  it('shows the locked live chat notice and disables the composer when chat is unavailable', async () => {
    liveGameChatServiceMocks.canUseLiveGameChat.mockReturnValue(false);
    liveGameChatServiceMocks.getLiveGameChatNotice.mockReturnValue('Live chat is closed during replay.');
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ liveStatus: 'completed', status: 'completed' })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live chat' }));

    await waitFor(() => {
      expect(screen.getByText('Live chat is closed during replay.')).toBeTruthy();
    });

    expect((screen.getByLabelText('Live chat message') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(liveGameChatServiceMocks.sendLiveGameChatMessage).not.toHaveBeenCalled();
  });

  it('keeps deferred game hub panels idle until staff opens them', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        canUpdateScore: true,
        isTeamStaff: true,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: { 'Q1-pg': 'p1' },
          publishedLineups: {},
          publishedVersion: 0
        }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [{ id: 'p1', name: 'Avery Smith', number: '1' }],
      goingPlayers: [{ id: 'p1', name: 'Avery Smith', number: '1' }],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: { 'Q1-pg': 'p1' },
        publishedLineups: {},
        publishedVersion: 0
      }
    });
    gameReportServiceMocks.loadGameReportSections.mockResolvedValue({
      game: { id: 'game-1', liveStatus: 'completed', status: 'completed', homeScore: 42, awayScore: 38 },
      plays: [],
      summary: 'Loaded on demand.',
      opponentRows: [],
      opponentStatKeys: [],
      teamInsights: [],
      playerInsightRows: [],
      highlightClips: [],
      statSheetPhotoUrl: null,
      teamStatKeys: [],
      teamStats: {},
      statKeys: [],
      playerRows: [],
      statLabels: {},
      hasPlayingTime: false,
      team: { id: 'team-1' }
    });

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByTestId('live-game-clock-panel')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Home score up' })).toBeTruthy();
    expect(liveGameChatServiceMocks.subscribeToLiveGameChat).not.toHaveBeenCalled();
    expect(liveGameReactionsServiceMocks.subscribeToLiveGameReactions).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).not.toHaveBeenCalled();
    expect(gameReportServiceMocks.loadGameReportSections).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Live chat' }));
    await waitFor(() => {
      expect(liveGameChatServiceMocks.subscribeToLiveGameChat).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('live-game-chat-panel')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Live reactions' }));
    await waitFor(() => {
      expect(liveGameReactionsServiceMocks.subscribeToLiveGameReactions).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('live-game-reactions-panel')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));
    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: /#1 Avery Smith/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Report sections' }));
    await waitFor(() => {
      expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledTimes(1);
      expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledWith('team-1', 'game-1', { statVisibility: 'manager-internal' });
      expect(screen.getByText('Loaded on demand.')).toBeTruthy();
    });
  });

  it('falls back to player rows when older report payloads omit roster partitions', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'completed',
        status: 'completed',
        canUpdateScore: true,
        isTeamStaff: true
      })],
      children: []
    });
    gameReportServiceMocks.loadGameReportSections.mockResolvedValue({
      game: { id: 'game-1', liveStatus: 'completed', status: 'completed', homeScore: 42, awayScore: 38 },
      plays: [],
      summary: 'Loaded on demand.',
      opponentRows: [],
      opponentStatKeys: [],
      teamInsights: [],
      playerInsightRows: [],
      highlightClips: [],
      statSheetPhotoUrl: null,
      teamStatKeys: [],
      teamStats: {},
      statKeys: ['pts'],
      playerRows: [
        { playerId: 'player-1', playerName: 'Avery Smith', number: '1', stats: { pts: 8 }, timeMs: 600000, didNotPlay: false }
      ],
      statLabels: { pts: 'PTS' },
      hasPlayingTime: true,
      team: { id: 'team-1' }
    } as any);

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Report sections' }));
    await waitFor(() => {
      expect(screen.getByText('Loaded on demand.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Players' }));
    await waitFor(() => {
      expect(screen.getByRole('link', { name: /#1 Avery Smith/i })).toBeTruthy();
      expect(screen.getByText('8')).toBeTruthy();
    });
  });

  it('keeps lineup builder loaded during live score updates', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        canUpdateScore: true,
        isTeamStaff: true,
        homeScore: 41,
        awayScore: 38,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: { 'Q1-pg': 'p1' },
          publishedLineups: {},
          publishedVersion: 0
        }
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', number: '1', points: 10, fouls: 1 }
    ]);
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [{ id: 'p1', name: 'Avery Smith', number: '1' }],
      goingPlayers: [{ id: 'p1', name: 'Avery Smith', number: '1' }],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: { 'Q1-pg': 'p1' },
        publishedLineups: {},
        publishedVersion: 0
      }
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 42, awayScore: 38 });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole('button', { name: /#1 Avery Smith/i }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Home score up' }));
    expect(within(screen.getByTestId('live-score-editor')).getByText('Autosaving score change…')).toBeTruthy();
    expect(scheduleServiceMocks.updateGameScore).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '#1 Avery Smith plus 2 points' })).toHaveProperty('disabled', true);

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 42, awayScore: 38 }, auth.user);
    }, { timeout: 2000 });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '#1 Avery Smith plus 2 points' })).toHaveProperty('disabled', false);
    });
    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole('button', { name: /#1 Avery Smith/i }).length).toBeGreaterThan(0);
    });
    expect(chatServiceMocks.sendTeamChatMessage).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading lineup builder…')).toBeNull();
    expect(within(screen.getByTestId('live-score-editor')).getByText('Score autosaved.')).toBeTruthy();
  });

  it('keeps report sections mounted during live score updates', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        canUpdateScore: true,
        isTeamStaff: true,
        homeScore: 41,
        awayScore: 38
      })],
      children: []
    });
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([
      { id: 'p1', name: 'Avery Smith', number: '1', points: 10, fouls: 1 }
    ]);
    gameReportServiceMocks.loadGameReportSections.mockResolvedValue({
      game: { id: 'game-1', liveStatus: 'live', status: 'live', homeScore: 41, awayScore: 38 },
      plays: [
        { id: 'play-1', period: 'Q1', clock: '02:11', text: 'Avery Smith made a layup' }
      ],
      summary: 'Loaded on demand.',
      opponentRows: [],
      opponentStatKeys: [],
      teamInsights: [],
      playerInsightRows: [],
      highlightClips: [],
      statSheetPhotoUrl: null,
      teamStatKeys: [],
      teamStats: {},
      statKeys: ['pts'],
      playerRows: [
        { playerId: 'player-1', playerName: 'Avery Smith', number: '1', stats: { pts: 8 }, timeMs: 600000, didNotPlay: false }
      ],
      statLabels: { pts: 'PTS' },
      hasPlayingTime: true,
      team: { id: 'team-1' }
    } as any);
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 42, awayScore: 38 });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Report sections' }));

    await waitFor(() => {
      expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Loaded on demand.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Plays' }));

    await waitFor(() => {
      expect(screen.getByText('Avery Smith made a layup')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Plays' }).className).toContain('bg-primary-600');

    fireEvent.click(screen.getByRole('button', { name: 'Home score up' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 42, awayScore: 38 }, auth.user);
    }, { timeout: 2000 });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Plays' }).className).toContain('bg-primary-600');
      expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Avery Smith made a layup')).toBeTruthy();
    });
    expect(screen.queryByText('Loading report sections...')).toBeNull();
  });

  it('keeps live substitutions loaded during live clock updates', async () => {
    const gamePlan = {
      formationId: 'basketball-5v5',
      numPeriods: 4,
      periodDuration: 8,
      lineups: {
        'Q1-pg': 'p1',
        'Q1-sg': 'p2',
        'Q1-sf': 'p3',
        'Q1-pf': 'p4',
        'Q1-c': 'p5'
      },
      isPublished: true,
      publishedLineups: {
        'Q1-pg': 'p1',
        'Q1-sg': 'p2',
        'Q1-sf': 'p3',
        'Q1-pf': 'p4',
        'Q1-c': 'p5'
      }
    };
    const players = [
      { id: 'p1', name: 'Avery Smith', number: '1' },
      { id: 'p2', name: 'Blake Jones', number: '2' },
      { id: 'p3', name: 'Casey Brown', number: '3' },
      { id: 'p4', name: 'Devon Lee', number: '4' },
      { id: 'p5', name: 'Emerson Fox', number: '5' },
      { id: 'p6', name: 'Finley Ray', number: '6' }
    ];
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        canUpdateScore: true,
        isTeamStaff: true,
        gamePlan,
        rotationPlan: { Q1: { pg: 'p1', sg: 'p2', sf: 'p3', pf: 'p4', c: 'p5' } }
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      availablePlayers: players,
      goingPlayers: players,
      gamePlan
    });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.updateLiveGameClockState.mockResolvedValue({
      liveClockMs: 0,
      liveClockRunning: true,
      liveClockPeriod: 'Q1',
      liveClockUpdatedAt: '2026-06-04T18:00:00.000Z'
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live substitutions' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('Out')).toBeTruthy();
      expect(screen.getByLabelText('In')).toBeTruthy();
    });
    const initialLiveEventLoadCount = scheduleServiceMocks.loadGameDayLiveEventsForApp.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Start clock' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateLiveGameClockState).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({ liveClockRunning: true, liveClockPeriod: 'Q1' }),
        auth.user
      );
    });
    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadGameDayLiveEventsForApp).toHaveBeenCalledTimes(initialLiveEventLoadCount);
      expect(screen.getByLabelText('Out')).toBeTruthy();
      expect(screen.getByLabelText('In')).toBeTruthy();
      expect(screen.getByText('1 periods')).toBeTruthy();
    });
  });

  it('clears live substitutions after cancelling the game from the same hub', async () => {
    const gamePlan = {
      formationId: 'basketball-5v5',
      numPeriods: 4,
      periodDuration: 8,
      lineups: {
        'Q1-pg': 'p1',
        'Q1-sg': 'p2',
        'Q1-sf': 'p3',
        'Q1-pf': 'p4',
        'Q1-c': 'p5'
      },
      isPublished: true,
      publishedLineups: {
        'Q1-pg': 'p1',
        'Q1-sg': 'p2',
        'Q1-sf': 'p3',
        'Q1-pf': 'p4',
        'Q1-c': 'p5'
      }
    };
    const players = [
      { id: 'p1', name: 'Avery Smith', number: '1' },
      { id: 'p2', name: 'Blake Jones', number: '2' },
      { id: 'p3', name: 'Casey Brown', number: '3' },
      { id: 'p4', name: 'Devon Lee', number: '4' },
      { id: 'p5', name: 'Emerson Fox', number: '5' },
      { id: 'p6', name: 'Finley Ray', number: '6' }
    ];
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        canUpdateScore: true,
        isTeamStaff: true,
        isTeamAdmin: true,
        gamePlan,
        rotationPlan: { Q1: { pg: 'p1', sg: 'p2', sf: 'p3', pf: 'p4', c: 'p5' } }
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      availablePlayers: players,
      goingPlayers: players,
      gamePlan
    });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.cancelScheduledGameForApp.mockResolvedValue({ notificationError: null });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Live substitutions' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Out')).toBeTruthy();
      expect(screen.getByLabelText('In')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel game' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm cancel game' })).getByRole('button', { name: 'Cancel game' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.cancelScheduledGameForApp).toHaveBeenCalledWith(expect.any(Object), auth.user);
    });
    await waitFor(() => {
      expect(screen.queryByLabelText('Out')).toBeNull();
      expect(screen.queryByLabelText('In')).toBeNull();
      expect(screen.getByText('Publish a lineup first to enable live substitution planning.')).toBeTruthy();
    });
  });

  it('does not promise both chat notifications for a linked opponent without reciprocal shared-game metadata', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        canUpdateScore: true,
        opponentTeamId: 'team-2',
        sharedScheduleOpponentTeamId: null
      })],
      children: []
    });
    scheduleServiceMocks.cancelScheduledGameForApp.mockResolvedValue({ notificationError: null });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel game' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel game' }));

    const dialog = screen.getByRole('dialog', { name: 'Confirm cancel game' });
    expect(within(dialog).getByText(/notifies the team in chat/)).toBeTruthy();
    expect(within(dialog).queryByText(/both team chats/)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel game' }));
    await waitFor(() => {
      expect(screen.getByText('Game cancelled and team chat notified.')).toBeTruthy();
    });
  });

  it('opens an in-app cancel confirmation instead of relying on window.confirm (#5325)', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ canUpdateScore: true })],
      children: []
    });
    scheduleServiceMocks.cancelScheduledGameForApp.mockResolvedValue({ notificationError: null });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel game' })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel game' }));

    // The dialog appears immediately, before any service call, and the
    // native confirm is never consulted.
    const dialog = screen.getByRole('dialog', { name: 'Confirm cancel game' });
    expect(within(dialog).getByText('Cancel this game?')).toBeTruthy();
    expect(scheduleServiceMocks.cancelScheduledGameForApp).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();

    // Dismissing leaves the game alone.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep game' }));
    expect(screen.queryByRole('dialog', { name: 'Confirm cancel game' })).toBeNull();
    expect(scheduleServiceMocks.cancelScheduledGameForApp).not.toHaveBeenCalled();

    // Confirming cancels and surfaces the result.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel game' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm cancel game' })).getByRole('button', { name: 'Cancel game' }));
    await waitFor(() => {
      expect(scheduleServiceMocks.cancelScheduledGameForApp).toHaveBeenCalledWith(expect.any(Object), auth.user);
      expect(screen.getByText('Game cancelled and team chat notified.')).toBeTruthy();
    });
    confirmSpy.mockRestore();
  });

  it('does not offer Diamond cancellation to a delegated scorekeeper without manager access', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({
          trackingEngine: 'diamond-v2',
          diamondScorebookInstanceId: '11111111-1111-4111-8111-111111111111',
          canUpdateScore: true,
          isTeamStaff: true,
          isTeamAdmin: false
        })
      ],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('button', { name: 'Cancel game' })).toBeNull();
    expect(scheduleServiceMocks.cancelScheduledGameForApp).not.toHaveBeenCalled();
  });

  it('passes the recurring practice occurrence through cancellation without falling back to the series', async () => {
    const recurringOccurrence = buildEvent({
      eventKey: 'team-1::practice-master__2026-06-04::player-1::2026-06-04T18:00:00.000Z::practice',
      id: 'practice-master__2026-06-04',
      type: 'practice',
      title: 'Skills practice',
      opponent: null,
      isTeamAdmin: true,
      isTeamStaff: true
    });
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [recurringOccurrence],
      children: []
    });
    scheduleServiceMocks.cancelPracticeOccurrenceForApp.mockResolvedValue({
      cancelled: true,
      masterId: 'practice-master',
      instanceDate: '2026-06-04'
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel this occurrence' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm cancel practice occurrence' })).getByRole('button', { name: 'Cancel this occurrence' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.cancelPracticeOccurrenceForApp).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'practice-master__2026-06-04',
          type: 'practice',
          isTeamAdmin: true
        }),
        auth.user
      );
    });
    expect(screen.getByText('Practice occurrence cancelled for this date only.')).toBeTruthy();
  });

  it('resets deferred game hub panels before rendering a switched event', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async (_user, { eventId }) => ({
      events: [eventId === 'game-2'
        ? buildEvent({
            eventKey: 'team-1::game-2::player-1::2026-06-05T18:00:00.000Z::game',
            id: 'game-2',
            opponent: 'Lions',
            liveStatus: 'completed',
            status: 'completed',
            canUpdateScore: true,
            isTeamStaff: true
          })
        : buildEvent({
            liveStatus: 'completed',
            status: 'completed',
            canUpdateScore: true,
            isTeamStaff: true
          })],
      children: []
    }));
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    gameReportServiceMocks.loadGameReportSections.mockImplementation(async (_teamId, eventId) => ({
      game: { id: eventId, liveStatus: 'completed', status: 'completed', homeScore: 42, awayScore: 38 },
      plays: [],
      summary: eventId === 'game-2' ? 'Second game report.' : 'First game report.',
      opponentRows: [],
      opponentStatKeys: [],
      teamInsights: [],
      playerInsightRows: [],
      highlightClips: [],
      statSheetPhotoUrl: null,
      teamStatKeys: [],
      teamStats: {},
      statKeys: [],
      playerRows: [],
      statLabels: {},
      hasPlayingTime: false,
      team: { id: _teamId }
    }));

    renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Report sections' }));
    await waitFor(() => {
      expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledTimes(1);
      expect(screen.getByText('First game report.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Lions/ })).toBeTruthy();
    });
    expect(screen.queryByText('First game report.')).toBeNull();
    expect(screen.queryByText('Second game report.')).toBeNull();
    expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Report sections' }));
    await waitFor(() => {
      expect(gameReportServiceMocks.loadGameReportSections).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Second game report.')).toBeTruthy();
    });
  });

  it('executes substitutions against shared game-day rotation fields and renders live logs', async () => {
    const gamePlan = {
      formationId: 'basketball-5v5',
      numPeriods: 4,
      periodDuration: 8,
      lineups: {
        'Q1-pg': 'p1',
        'Q1-sg': 'p2',
        'Q1-sf': 'p3',
        'Q1-pf': 'p4',
        'Q1-c': 'p5'
      },
      isPublished: true,
      publishedLineups: {
        'Q1-pg': 'p1',
        'Q1-sg': 'p2',
        'Q1-sf': 'p3',
        'Q1-pf': 'p4',
        'Q1-c': 'p5'
      }
    };
    const players = [
      { id: 'p1', name: 'Avery Smith', number: '1' },
      { id: 'p2', name: 'Blake Jones', number: '2' },
      { id: 'p3', name: 'Casey Brown', number: '3' },
      { id: 'p4', name: 'Devon Lee', number: '4' },
      { id: 'p5', name: 'Emerson Fox', number: '5' },
      { id: 'p6', name: 'Finley Ray', number: '6' }
    ];
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        gamePlan,
        rotationPlan: { Q1: { pg: 'p1', sg: 'p2', sf: 'p3', pf: 'p4', c: 'p5' } },
        coachingNotes: [{ type: 'substitution', period: 'Q1', text: '#6 Finley Ray for #2 Blake Jones at sg', createdAt: '2026-06-04T18:10:00.000Z' }]
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      availablePlayers: players,
      goingPlayers: players,
      gamePlan
    });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([
      { eventId: 'score-1', type: 'score_update', period: 'Q1', description: 'Bears 2 - Wolves 0', createdAt: '2026-06-04T18:11:00.000Z' }
    ]);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Live substitutions' }));

    await waitFor(() => {
      expect(screen.getByTestId('game-day-substitution-panel')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText('Bears 2 - Wolves 0')).toBeTruthy();
    });
    expect(screen.getByText('#6 Finley Ray for #2 Blake Jones at sg')).toBeTruthy();

    const outPlayerSelect = screen.getByLabelText('Out');
    const inPlayerSelect = screen.getByLabelText('In');
    await waitFor(() => {
      expect(outPlayerSelect).toHaveValue('p1');
      expect(inPlayerSelect).toHaveValue('p6');
      expect(within(inPlayerSelect).getByRole('option', { name: '#6 Finley Ray' })).toBeTruthy();
    });
    fireEvent.change(outPlayerSelect, { target: { value: 'p2' } });
    fireEvent.change(inPlayerSelect, { target: { value: 'p6' } });
    await waitFor(() => {
      expect(outPlayerSelect).toHaveValue('p2');
      expect(inPlayerSelect).toHaveValue('p6');
    });
    const executeSubstitutionButton = screen.getByRole('button', { name: 'Execute sub' });
    await waitFor(() => {
      expect(executeSubstitutionButton).toBeEnabled();
    });
    fireEvent.click(executeSubstitutionButton);

    await waitFor(() => {
      expect(scheduleServiceMocks.saveGameDaySubstitutionForApp).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        auth.user,
        expect.objectContaining({
          rotationPlan: expect.objectContaining({ Q1: expect.objectContaining({ sg: 'p6' }) }),
          rotationActual: expect.objectContaining({ Q1: expect.any(Object) }),
          coachingNotes: expect.arrayContaining([
            expect.objectContaining({ type: 'substitution', period: 'Q1', text: '#6 Finley Ray for #2 Blake Jones at sg' })
          ])
        })
      );
    });
    await waitFor(() => {
      expect(screen.getByText('Substitution saved to the shared game-day log.')).toBeTruthy();
    });
  });

  it('uses native-aware calendar export messaging for shared, downloaded, and failed event exports', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent()],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    publicActionMocks.exportCalendarIcsFile.mockResolvedValueOnce('shared');

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add to Calendar' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Add to Calendar' }));

    await waitFor(() => {
      expect(publicActionMocks.exportCalendarIcsFile).toHaveBeenCalledWith(
        'Bears-vs. Wolves-2026-06-04.ics',
        'BEGIN:VCALENDAR'
      );
    });
    await waitFor(() => {
      expect(screen.getByText('Calendar file ready to share.')).toBeTruthy();
    });

    publicActionMocks.exportCalendarIcsFile.mockResolvedValueOnce('downloaded');
    fireEvent.click(screen.getByRole('button', { name: 'Add to Calendar' }));

    await waitFor(() => {
      expect(screen.getByText('Add to Calendar download started.')).toBeTruthy();
    });

    publicActionMocks.exportCalendarIcsFile.mockRejectedValueOnce(new Error('Sharing is not available on this device. Try the Apple or Google calendar links instead.'));
    fireEvent.click(screen.getByRole('button', { name: 'Add to Calendar' }));

    await waitFor(() => {
      expect(screen.getByText('Sharing is not available on this device. Try the Apple or Google calendar links instead.')).toBeTruthy();
    });
  });

  it('shows actionable assignments before deferring filled roles behind a secondary reveal', async () => {
    const assignments = [
      { role: 'Snacks', value: '', claimable: true, claim: null },
      { role: 'Drinks', value: '', claimable: true, claim: { id: 'Drinks', claimedByUserId: 'coach-1', claimedByName: 'Coach Carter' } },
      { role: 'Setup', value: '', claimable: true, claim: { id: 'Setup', claimedByUserId: 'other-parent', claimedByName: 'Taylor' } },
      { role: 'Scorebook', value: 'Jamie', claimable: false, claim: null }
    ];

    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ assignments })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Assignments' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Assignments' })[0]);

    await waitFor(() => {
      expect(screen.getByText('4 posted · 1 open')).toBeTruthy();
    });

    expect(screen.getByText('Snacks')).toBeTruthy();
    expect(screen.getByText('Drinks')).toBeTruthy();
    expect(screen.queryByText('Setup')).toBeNull();
    expect(screen.queryByText('Scorebook')).toBeNull();

    const disclosure = screen.getByRole('button', { name: 'Show filled assignments (2)' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(disclosure);

    await waitFor(() => {
      expect(screen.getByText('Setup')).toBeTruthy();
    });
    expect(screen.getByText('Scorebook')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide filled assignments' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('shows filled assignments immediately when no actionable slots exist', async () => {
    const assignments = [
      { role: 'Setup', value: '', claimable: true, claim: { id: 'Setup', claimedByUserId: 'other-parent', claimedByName: 'Taylor' } },
      { role: 'Scorebook', value: 'Jamie', claimable: false, claim: null }
    ];

    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ assignments })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Assignments' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Assignments' })[0]);

    await waitFor(() => {
      expect(screen.getByText('2 posted · 0 open')).toBeTruthy();
    });

    expect(screen.getByText('Setup')).toBeTruthy();
    expect(screen.getByText('Scorebook')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Show filled assignments/i })).toBeNull();
  });

  it('refreshes assignment cards after claim and release actions mutate the loaded array in place', async () => {
    const assignments = [
      { role: 'Snacks', value: '', claimable: true, claim: null },
      { role: 'Drinks', value: '', claimable: true, claim: { id: 'Drinks', claimedByUserId: 'coach-1', claimedByName: 'Coach Carter' } },
      { role: 'Setup', value: '', claimable: true, claim: { id: 'Setup', claimedByUserId: 'other-parent', claimedByName: 'Taylor' } },
      { role: 'Scorebook', value: 'Jamie', claimable: false, claim: null }
    ];

    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp: 'going', assignments })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({ availablePlayers: [], goingPlayers: [], gamePlan: null });
    scheduleServiceMocks.loadGameDayLiveEventsForApp.mockResolvedValue([]);
    scheduleServiceMocks.loadParentScheduleAssignments.mockImplementation(async () => assignments);
    scheduleServiceMocks.claimParentScheduleAssignmentSlot.mockImplementation(async (_event, user, role) => {
      const assignment = assignments.find((item) => item.role === role);
      if (!assignment) throw new Error('Assignment not found');
      assignment.claim = { id: role, claimedByUserId: user.uid, claimedByName: user.displayName || user.email || 'Parent' };
    });
    scheduleServiceMocks.releaseParentScheduleAssignmentClaim.mockImplementation(async (_event, role) => {
      const assignment = assignments.find((item) => item.role === role);
      if (assignment) assignment.claim = null;
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Assignments' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Assignments' })[0]);

    await waitFor(() => {
      expect(screen.getByText('4 posted · 1 open')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Show filled assignments (2)' }));

    await waitFor(() => {
      expect(screen.getByText('Setup')).toBeTruthy();
    });
    expect(screen.getByText('Scorebook')).toBeTruthy();

    const snacksCard = screen.getByText('Snacks').closest('article');
    expect(snacksCard).toBeTruthy();
    const signUpButton = within(snacksCard as HTMLElement).getByRole('button', { name: 'Sign up' });
    expect(signUpButton).toHaveProperty('disabled', false);
    expect(signUpButton.getAttribute('data-claim-readiness')).toBe('ready');
    fireEvent.click(signUpButton);

    await waitFor(() => {
      expect(screen.getByText('Snacks claimed.')).toBeTruthy();
    });
    expect(scheduleServiceMocks.claimParentScheduleAssignmentSlot).toHaveBeenCalledWith(
      expect.objectContaining({ myRsvp: 'going' }),
      auth.user,
      'Snacks'
    );
    await waitFor(() => {
      expect(screen.getByText('4 posted · 0 open')).toBeTruthy();
    });
    await waitFor(() => {
      expect(within(screen.getByText('Snacks').closest('article') as HTMLElement).getByText('You')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Hide filled assignments' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Setup')).toBeTruthy();
    expect(screen.getByText('Scorebook')).toBeTruthy();

    fireEvent.click(within(screen.getByText('Snacks').closest('article') as HTMLElement).getByRole('button', { name: 'Release' }));

    await waitFor(() => {
      expect(screen.getByText('Snacks released.')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText('4 posted · 1 open')).toBeTruthy();
    });
    await waitFor(() => {
      expect(within(screen.getByText('Snacks').closest('article') as HTMLElement).getByRole('button', { name: 'Sign up' })).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Hide filled assignments' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Setup')).toBeTruthy();
    expect(screen.getByText('Scorebook')).toBeTruthy();
  });

  it('releases an existing claim regardless of RSVP state', async () => {
    const assignments = [
      { role: 'Snacks', value: '', claimable: true, claim: { id: 'Snacks', claimedByUserId: 'coach-1', claimedByName: 'Coach Carter' } }
    ];

    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp: 'not_going', assignments })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);
    scheduleServiceMocks.releaseParentScheduleAssignmentClaim.mockResolvedValue(undefined);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    const releaseButton = await screen.findByRole('button', { name: 'Release' });
    expect(releaseButton).toHaveProperty('disabled', false);
    fireEvent.click(releaseButton);

    await waitFor(() => {
      expect(scheduleServiceMocks.releaseParentScheduleAssignmentClaim).toHaveBeenCalledWith(
        expect.objectContaining({ myRsvp: 'not_going' }),
        'Snacks'
      );
    });
    expect(screen.getByText('Snacks released.')).toBeTruthy();
  });

  it.each([
    ['not_responded', 'RSVP needed'],
    ['maybe', 'Maybe'],
    ['not_going', "Can't go"]
  ] as const)('blocks %s assignment claims and shows current availability', async (myRsvp, availabilityLabel) => {
    const assignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
    scheduleServiceMocks.claimParentScheduleAssignmentSlot.mockClear();
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp, assignments })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    const card = await screen.findByText('Snacks');
    const assignmentCard = card.closest('article') as HTMLElement;
    expect(within(assignmentCard).getByText(`Current availability: ${availabilityLabel}`)).toBeTruthy();

    fireEvent.click(within(assignmentCard).getByRole('button', { name: 'Sign up' }));

    expect(scheduleServiceMocks.claimParentScheduleAssignmentSlot).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Availability' })).toBeTruthy();
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=availability');
  });

  it.each([
    'not_responded',
    'maybe',
    'not_going'
  ] as const)('resumes a blocked assignment claim after %s changes to going', async (myRsvp) => {
    const assignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
    let resolveRsvp!: (summary: unknown) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp, assignments })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);
    scheduleServiceMocks.submitParentScheduleRsvp.mockImplementation(() => new Promise((resolve) => {
      resolveRsvp = resolve;
    }));
    scheduleServiceMocks.claimParentScheduleAssignmentSlot.mockResolvedValue(undefined);

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    const assignmentCard = (await screen.findByText('Snacks')).closest('article') as HTMLElement;
    fireEvent.click(within(assignmentCard).getByRole('button', { name: 'Sign up' }));

    expect(scheduleServiceMocks.claimParentScheduleAssignmentSlot).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Availability' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Going' }));

    expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.claimParentScheduleAssignmentSlot).not.toHaveBeenCalled();
    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=availability');

    await act(async () => {
      resolveRsvp({ going: 1, maybe: 0, notGoing: 0, notResponded: 0, total: 1 });
    });

    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=assignments');
    });
    const refreshedCard = (await screen.findByText('Snacks')).closest('article') as HTMLElement;
    expect(within(refreshedCard).queryByText(/Current availability:/)).toBeNull();
    const signUpButton = within(refreshedCard).getByRole('button', { name: 'Sign up' });
    expect(signUpButton.getAttribute('data-claim-readiness')).toBe('ready');

    fireEvent.click(signUpButton);

    await waitFor(() => {
      expect(scheduleServiceMocks.claimParentScheduleAssignmentSlot).toHaveBeenCalledTimes(1);
    });
    expect(scheduleServiceMocks.claimParentScheduleAssignmentSlot).toHaveBeenCalledWith(
      expect.objectContaining({ myRsvp: 'going' }),
      auth.user,
      'Snacks'
    );
  });

  it('does not resume a blocked assignment claim after the parent navigates to another section', async () => {
    const assignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
    let resolveRsvp!: (summary: unknown) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ myRsvp: 'not_responded', assignments })],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);
    scheduleServiceMocks.loadParentScheduleRideOffers.mockResolvedValue([]);
    scheduleServiceMocks.submitParentScheduleRsvp.mockImplementation(() => new Promise((resolve) => {
      resolveRsvp = resolve;
    }));

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    const assignmentCard = (await screen.findByText('Snacks')).closest('article') as HTMLElement;
    fireEvent.click(within(assignmentCard).getByRole('button', { name: 'Sign up' }));
    await screen.findByRole('heading', { name: 'Availability' });
    fireEvent.click(screen.getByRole('button', { name: 'Going' }));
    await waitFor(() => {
      expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Rideshare' })[0]);
    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=rideshare');
    });

    await act(async () => {
      resolveRsvp({ going: 1, maybe: 0, notGoing: 0, notResponded: 0, total: 1 });
    });

    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-1&section=rideshare');
    expect(screen.queryByRole('heading', { name: 'Assignments' })).toBeNull();
  });

  it('does not resume a blocked assignment claim after the parent switches events', async () => {
    const assignments = [{ role: 'Snacks', value: '', claimable: true, claim: null }];
    let resolveRsvp!: (summary: unknown) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [
        buildEvent({ myRsvp: 'not_responded', assignments }),
        buildEvent({
          eventKey: 'team-1::game-1::player-2::2026-06-04T18:00:00.000Z::game',
          childId: 'player-2',
          childName: 'Sam Lee',
          myRsvp: 'not_responded',
          myRsvpNote: 'Different saved note',
          assignments
        })
      ],
      children: []
    });
    scheduleServiceMocks.loadParentScheduleAssignments.mockResolvedValue(assignments);
    scheduleServiceMocks.submitParentScheduleRsvp.mockImplementation(() => new Promise((resolve) => {
      resolveRsvp = resolve;
    }));

    renderScheduleEventDetailWithLocation('/schedule/team-1/game-1?childId=player-1&section=assignments');

    const assignmentCard = (await screen.findByText('Snacks')).closest('article') as HTMLElement;
    fireEvent.click(within(assignmentCard).getByRole('button', { name: 'Sign up' }));
    await screen.findByRole('heading', { name: 'Availability' });
    fireEvent.click(screen.getByRole('button', { name: 'Going' }));
    await waitFor(() => {
      expect(scheduleServiceMocks.submitParentScheduleRsvp).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Sam Lee' }));
    await waitFor(() => {
      expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-2&section=availability');
    });

    await act(async () => {
      resolveRsvp({ going: 1, maybe: 0, notGoing: 0, notResponded: 0, total: 2 });
    });

    expect(screen.getByTestId('event-route').textContent).toBe('/schedule/team-1/game-1?childId=player-2&section=availability');
    expect(screen.queryByRole('heading', { name: 'Assignments' })).toBeNull();
    expect(screen.getByText('Is Sam Lee going?')).toBeTruthy();
  });
});

describe('ScheduleEventDetail staff RSVP overrides', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('hides admin tools by default, then shows missing-player overrides and expands responded sections on demand', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamAdmin: true,
        isTeamRsvpReminderManager: true,
        availabilityNotesVisible: true,
        availabilityNotes: [{ displayName: 'Sam Lee', response: 'maybe', note: 'Arriving after warmups' }]
      })],
      children: []
    });
    scheduleServiceMocks.loadStaffScheduleRsvpBreakdown.mockResolvedValue({
      grouped: {
        going: [{ playerId: 'p1', playerName: 'Avery Smith', playerNumber: '1', response: 'going' }],
        maybe: [{ playerId: 'p2', playerName: 'Blake Jones', playerNumber: '2', response: 'maybe' }],
        not_going: [{ playerId: 'p3', playerName: 'Casey Brown', playerNumber: '3', response: 'not_going' }],
        not_responded: [{ playerId: 'p4', playerName: 'Devon Lee', playerNumber: '4', response: 'not_responded' }]
      },
      counts: { going: 1, maybe: 1, notGoing: 1, notResponded: 1, total: 4 }
    });
    scheduleServiceMocks.loadStaffRsvpReminderPreview.mockResolvedValue({
      missingPlayerCount: 1,
      eligibleEmailCount: 1,
      players: [{ playerId: 'p4', playerName: 'Devon Lee', parentEmails: ['devon@example.com'] }]
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Team RSVP tools.*1 going.*1 missing/ })).toBeTruthy();
    });
    expect(screen.queryByText('Staff RSVP overrides')).toBeNull();
    expect(screen.queryByText('Staff RSVP reminder')).toBeNull();
    expect(screen.queryByText('Arriving after warmups')).toBeNull();
    expect(screen.queryByTestId('staff-rsvp-row-p4')).toBeNull();

    const teamToolsDisclosure = screen.getByRole('button', { name: /Team RSVP tools.*1 going.*1 missing/ });
    expect(teamToolsDisclosure.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(teamToolsDisclosure);

    await waitFor(() => {
      expect(screen.getByText('Staff RSVP overrides')).toBeTruthy();
    });
    expect(screen.getByText('Arriving after warmups')).toBeTruthy();
    expect(screen.getByTestId('staff-rsvp-row-p4')).toBeTruthy();
    expect(screen.queryByTestId('staff-rsvp-row-p1')).toBeNull();
    expect(screen.queryByTestId('staff-rsvp-row-p2')).toBeNull();
    expect(screen.queryByTestId('staff-rsvp-row-p3')).toBeNull();

    const disclosure = screen.getByRole('button', { name: 'Show responded players (1 going · 1 maybe · 1 out · 0 missing)' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(disclosure);

    await waitFor(() => {
      expect(screen.getByTestId('staff-rsvp-row-p1')).toBeTruthy();
    });
    expect(screen.getByTestId('staff-rsvp-row-p2')).toBeTruthy();
    expect(screen.getByTestId('staff-rsvp-row-p3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide responded players' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('uses the staff RSVP breakdown for both availability header and team tools summaries', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamAdmin: true,
        isTeamRsvpReminderManager: true,
        rsvpSummary: { going: 0, maybe: 0, notGoing: 0, notResponded: 1, total: 1 }
      })],
      children: []
    });
    scheduleServiceMocks.loadStaffScheduleRsvpBreakdown.mockResolvedValue({
      grouped: {
        going: [{ playerId: 'p1', playerName: 'Avery Smith', playerNumber: '1', response: 'going' }],
        maybe: [],
        not_going: [],
        not_responded: [{ playerId: 'p4', playerName: 'Devon Lee', playerNumber: '4', response: 'not_responded' }]
      },
      counts: { going: 1, maybe: 0, notGoing: 0, notResponded: 1, total: 2 }
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByText('1 going · 0 maybe · 0 out · 1 missing').length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText('0 going · 0 maybe · 0 out · 1 missing')).toBeNull();
  });

  it('recreates the shared staff RSVP loader when route reuse switches events', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async (_user, { eventId }) => ({
      events: [buildEvent({
        eventKey: `team-1::${eventId}::player-1::2026-06-04T18:00:00.000Z::game`,
        id: eventId,
        isTeamAdmin: true,
        isTeamRsvpReminderManager: true
      })],
      children: []
    }));
    scheduleServiceMocks.loadStaffScheduleRsvpBreakdown.mockResolvedValue({
      grouped: {
        going: [{ playerId: 'p1', playerName: 'Avery Smith', playerNumber: '1', response: 'going' }],
        maybe: [],
        not_going: [],
        not_responded: []
      },
      counts: { going: 1, maybe: 0, notGoing: 0, notResponded: 0, total: 1 }
    });

    function StaffRsvpRouteHarness() {
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate('/schedule/team-1/game-2?childId=player-1')}>Switch RSVP game</button>
          <ScheduleEventDetail auth={auth} />
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={['/schedule/team-1/game-1?childId=player-1']}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<StaffRsvpRouteHarness />} />
          <Route path="/schedule" element={<div>Schedule</div>} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(scheduleServiceMocks.createStaffRsvpAvailabilityLoader).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadStaffScheduleRsvpBreakdown).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 'team-1', id: 'game-1' }),
        auth.user
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Switch RSVP game' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.createStaffRsvpAvailabilityLoader).toHaveBeenCalledTimes(2);
      expect(scheduleServiceMocks.loadStaffScheduleRsvpBreakdown).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: 'team-1', id: 'game-2' }),
        auth.user
      );
    });
  });

  it('lets staff override a responded player after expanding and refreshes the counts', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamAdmin: true, isTeamRsvpReminderManager: true })],
      children: []
    });
    scheduleServiceMocks.loadStaffScheduleRsvpBreakdown
      .mockResolvedValueOnce({
        grouped: {
          going: [{ playerId: 'p1', playerName: 'Avery Smith', playerNumber: '1', response: 'going' }],
          maybe: [{ playerId: 'p2', playerName: 'Blake Jones', playerNumber: '2', response: 'maybe' }],
          not_going: [{ playerId: 'p3', playerName: 'Casey Brown', playerNumber: '3', response: 'not_going' }],
          not_responded: [{ playerId: 'p4', playerName: 'Devon Lee', playerNumber: '4', response: 'not_responded' }]
        },
        counts: { going: 1, maybe: 1, notGoing: 1, notResponded: 1, total: 4 }
      })
      .mockResolvedValueOnce({
        grouped: {
          going: [],
          maybe: [
            { playerId: 'p1', playerName: 'Avery Smith', playerNumber: '1', response: 'maybe' },
            { playerId: 'p2', playerName: 'Blake Jones', playerNumber: '2', response: 'maybe' }
          ],
          not_going: [{ playerId: 'p3', playerName: 'Casey Brown', playerNumber: '3', response: 'not_going' }],
          not_responded: [{ playerId: 'p4', playerName: 'Devon Lee', playerNumber: '4', response: 'not_responded' }]
        },
        counts: { going: 0, maybe: 2, notGoing: 1, notResponded: 1, total: 4 }
      });
    scheduleServiceMocks.loadStaffRsvpReminderPreview
      .mockResolvedValueOnce({
        missingPlayerCount: 1,
        eligibleEmailCount: 1,
        players: [{ playerId: 'p4', playerName: 'Devon Lee', parentEmails: ['devon@example.com'] }]
      })
      .mockResolvedValueOnce({
        missingPlayerCount: 1,
        eligibleEmailCount: 1,
        players: [{ playerId: 'p4', playerName: 'Devon Lee', parentEmails: ['devon@example.com'] }]
      });
    scheduleServiceMocks.submitStaffScheduleRsvpOverride.mockResolvedValue({ playerId: 'p1', response: 'maybe' });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Team RSVP tools.*1 going.*1 missing/ })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Team RSVP tools.*1 going.*1 missing/ }));

    await waitFor(() => {
      expect(screen.getByText('Staff RSVP overrides')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Show responded players (1 going · 1 maybe · 1 out · 0 missing)' }));

    const respondedRow = await screen.findByTestId('staff-rsvp-row-p1');
    fireEvent.click(within(respondedRow).getByRole('button', { name: 'Maybe' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.submitStaffScheduleRsvpOverride).toHaveBeenCalledWith(expect.any(Object), auth.user, 'p1', 'maybe');
    });
    expect(scheduleServiceMocks.invalidateStaffRsvpAvailabilityEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'game-1' }));
    await waitFor(() => {
      expect(screen.getByText('Avery Smith marked maybe.')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getAllByText('0 going · 2 maybe · 1 out · 1 missing').length).toBeGreaterThan(0);
    });
    await waitFor(() => {
      expect(scheduleServiceMocks.loadStaffRsvpReminderPreview).toHaveBeenCalledTimes(2);
    });
    expect(scheduleServiceMocks.loadStaffScheduleRsvpBreakdown.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('hides staff override controls for coach-only staff without admin write access', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, isTeamAdmin: false })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Availability' })).toBeTruthy();
    });

    expect(screen.queryByText('Staff RSVP overrides')).toBeNull();
    expect(screen.queryByRole('button', { name: /Team RSVP tools/ })).toBeNull();
    expect(scheduleServiceMocks.loadStaffScheduleRsvpBreakdown).not.toHaveBeenCalled();
  });

  it('defers reminder-manager tools and reminder loading until the disclosure opens', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamAdmin: false, isTeamRsvpReminderManager: true })],
      children: []
    });
    scheduleServiceMocks.loadStaffRsvpReminderPreview.mockResolvedValue({
      missingPlayerCount: 1,
      eligibleEmailCount: 1,
      players: [{ playerId: 'p4', playerName: 'Devon Lee', parentEmails: ['devon@example.com'] }]
    });

    renderScheduleEventDetail();

    const disclosure = await screen.findByRole('button', { name: /Team RSVP tools.*1 going.*1 missing/ });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Staff RSVP reminder')).toBeNull();
    expect(scheduleServiceMocks.loadStaffRsvpReminderPreview).not.toHaveBeenCalled();

    fireEvent.click(disclosure);

    await waitFor(() => {
      expect(screen.getByText('Staff RSVP reminder')).toBeTruthy();
    });
    expect(scheduleServiceMocks.loadStaffRsvpReminderPreview).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadStaffScheduleRsvpBreakdown).not.toHaveBeenCalled();
  });

  it('keeps the quick RSVP and shared notes unchanged for a normal parent without staff tools', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: false,
        availabilityNotesVisible: true,
        availabilityNotes: [{ displayName: 'Sam Lee', response: 'maybe', note: 'Arriving late' }]
      })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByText('Is Avery Smith going?')).toBeTruthy();
    });

    expect(screen.getByText('Arriving late')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Team RSVP tools/ })).toBeNull();
    expect(scheduleServiceMocks.loadStaffScheduleRsvpBreakdown).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.loadStaffRsvpReminderPreview).not.toHaveBeenCalled();
  });
});

describe('ScheduleEventDetail practice attendance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('lets team admins mark practice players present, late, or absent from the More tab', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        eventKey: 'team-1::practice-1::staff-team-team-1::2026-06-04T18:00:00.000Z::practice',
        type: 'practice',
        title: 'Finishing session',
        childId: 'staff-team-team-1',
        childName: 'Bears',
        isStaffTeamScope: true,
        isTeamAdmin: true,
        isTeamStaff: true,
        practiceSessionId: 'session-1',
        practiceAttendanceSummary: '1/2 present'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue({
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      rosterSize: 2,
      checkedInCount: 1,
      players: [
        { playerId: 'p1', displayName: 'Avery Smith', playerNumber: '1', status: 'present', checkedInAt: new Date('2026-06-04T17:55:00Z') },
        { playerId: 'p2', displayName: 'Blake Jones', playerNumber: '2', status: 'not_marked', checkedInAt: null }
      ]
    });
    scheduleServiceMocks.saveStaffPracticeAttendance.mockResolvedValue({
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      rosterSize: 2,
      checkedInCount: 2,
      players: [
        { playerId: 'p1', displayName: 'Avery Smith', playerNumber: '1', status: 'present', checkedInAt: new Date('2026-06-04T17:55:00Z') },
        { playerId: 'p2', displayName: 'Blake Jones', playerNumber: '2', status: 'late', checkedInAt: new Date('2026-06-04T18:05:00Z') }
      ]
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.getByText('Mark each player present, late, or absent.')).toBeTruthy();
    });

    const row = screen.getByTestId('practice-attendance-row-p2');
    fireEvent.click(within(row).getByRole('button', { name: 'Late' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.saveStaffPracticeAttendance).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'practice-1', practiceSessionId: 'session-1' }),
        auth.user,
        expect.objectContaining({
          players: expect.arrayContaining([
            expect.objectContaining({ playerId: 'p2', status: 'late' })
          ])
        })
      );
    });
    await waitFor(() => {
      expect(screen.getByText('Blake Jones marked late.')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText('2/2 checked in')).toBeTruthy();
    });
  });

  it('hides practice attendance controls for coach-only staff without admin write access', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        eventKey: 'team-1::practice-1::staff-team-team-1::2026-06-04T18:00:00.000Z::practice',
        type: 'practice',
        title: 'Finishing session',
        childId: 'staff-team-team-1',
        childName: 'Bears',
        isStaffTeamScope: true,
        isTeamAdmin: false,
        isTeamStaff: true,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.queryByText('Mark each player present, late, or absent.')).toBeNull();
    });
    expect(scheduleServiceMocks.loadStaffPracticeAttendance).not.toHaveBeenCalled();
  });

  it('optimistically disables all attendance buttons and sends the latest roster snapshot while saving', async () => {
    let resolveSave: () => void = () => {};
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        eventKey: 'team-1::practice-1::staff-team-team-1::2026-06-04T18:00:00.000Z::practice',
        type: 'practice',
        title: 'Finishing session',
        childId: 'staff-team-team-1',
        childName: 'Bears',
        isStaffTeamScope: true,
        isTeamAdmin: true,
        isTeamStaff: true,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue({
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      rosterSize: 2,
      checkedInCount: 0,
      players: [
        { playerId: 'p1', displayName: 'Avery Smith', playerNumber: '1', status: 'not_marked', checkedInAt: null },
        { playerId: 'p2', displayName: 'Blake Jones', playerNumber: '2', status: 'not_marked', checkedInAt: null }
      ]
    });
    scheduleServiceMocks.saveStaffPracticeAttendance.mockImplementation((_, __, payload) => new Promise((resolve) => {
      resolveSave = () => resolve({ ...payload, checkedInCount: 1 });
    }));

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.getByText('Mark each player present, late, or absent.')).toBeTruthy();
    });

    const rowOne = screen.getByTestId('practice-attendance-row-p1');
    const rowTwo = screen.getByTestId('practice-attendance-row-p2');
    fireEvent.click(within(rowOne).getByRole('button', { name: 'Present' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.saveStaffPracticeAttendance).toHaveBeenCalledWith(
        expect.any(Object),
        auth.user,
        expect.objectContaining({
          checkedInCount: 1,
          players: [
            expect.objectContaining({ playerId: 'p1', status: 'present' }),
            expect.objectContaining({ playerId: 'p2', status: 'not_marked' })
          ]
        })
      );
    });
    expect(within(rowOne).getByRole('button', { name: 'Present' })).toHaveProperty('disabled', true);
    expect(within(rowTwo).getByRole('button', { name: 'Late' })).toHaveProperty('disabled', true);
    expect(screen.getByText('1/2 checked in')).toBeTruthy();

    resolveSave();

    await waitFor(() => {
      expect(screen.getByText('Avery Smith marked present.')).toBeTruthy();
    });
  });

  it('rolls an explicit absent selection back to not marked when saving fails', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        eventKey: 'team-1::practice-1::staff-team-team-1::2026-06-04T18:00:00.000Z::practice',
        type: 'practice',
        childId: 'staff-team-team-1',
        childName: 'Bears',
        isStaffTeamScope: true,
        isTeamAdmin: true,
        isTeamStaff: true,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue({
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      rosterSize: 1,
      checkedInCount: 0,
      players: [
        { playerId: 'p1', displayName: 'Avery Smith', playerNumber: '1', status: 'not_marked', checkedInAt: null }
      ]
    });
    scheduleServiceMocks.saveStaffPracticeAttendance.mockRejectedValue(new Error('Save failed'));

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);
    await waitFor(() => expect(screen.getByText('Not marked')).toBeTruthy());

    const row = screen.getByTestId('practice-attendance-row-p1');
    fireEvent.click(within(row).getByRole('button', { name: 'Absent' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.saveStaffPracticeAttendance).toHaveBeenCalledWith(
        expect.any(Object),
        auth.user,
        expect.objectContaining({
          checkedInCount: 0,
          players: [expect.objectContaining({ playerId: 'p1', status: 'absent' })]
        })
      );
    });
    await waitFor(() => expect(screen.getByText('Save failed')).toBeTruthy());
    expect(within(row).getByText('Not marked')).toBeTruthy();
    expect(screen.getByText('0/1 checked in')).toBeTruthy();
  });
});

describe('ScheduleEventDetail practice timeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
    practiceTimelineServiceMocks.loadPracticeTimelineModel.mockResolvedValue({
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      teamName: 'Bears',
      teamSport: 'Soccer',
      blocks: [
        {
          order: 0,
          drillId: 'drill-1',
          drillTitle: 'Warm-up',
          type: 'Warm-up',
          duration: 10,
          description: 'Start with touches',
          notes: 'Keep it moving',
          notesLog: []
        }
      ],
      drillOptions: [
        {
          id: 'drill-2',
          title: 'Finishing',
          type: 'Technical',
          duration: 15,
          description: 'Shots from the top',
          source: 'team'
        }
      ]
    });
    practiceTimelineServiceMocks.savePracticeTimelineForApp.mockResolvedValue('session-1');
    practiceTimelineServiceMocks.appendPracticeTimelineLiveNoteForApp.mockImplementation(async (input: { blocks: PracticeTimelineBlock[]; blockIndex: number; text: string }) => ({
      sessionId: 'session-1',
      blocks: input.blocks.map((block: PracticeTimelineBlock, index: number) => (
        index === input.blockIndex
          ? { ...block, notesLog: [...(block.notesLog || []), { type: 'text', text: input.text, createdAt: '2026-06-11T06:08:00.000Z' }] }
          : block
      ))
    }));
  });

  afterEach(() => {
    cleanup();
  });

  it('lets team admins manage the practice timeline and save live notes', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        type: 'practice',
        title: 'Thursday Practice',
        isTeamStaff: true,
        isTeamAdmin: true,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue(null);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.getByText('Practice timeline')).toBeTruthy();
    });
    expect(screen.getAllByText('Warm-up').length).toBeGreaterThan(0);
    expect(screen.getByText('1 drill · 10 min planned')).toBeTruthy();
    const addDrillButton = screen.getByRole('button', { name: 'Add drill' }) as HTMLButtonElement;
    const saveLiveNoteButton = screen.getByRole('button', { name: 'Save live note' }) as HTMLButtonElement;
    expect(addDrillButton.disabled).toBe(false);
    expect(saveLiveNoteButton.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Live note'), { target: { value: 'Shorten the water break' } });
    expect(saveLiveNoteButton.disabled).toBe(false);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'drill-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add drill' }));

    await waitFor(() => {
      expect(practiceTimelineServiceMocks.savePracticeTimelineForApp).toHaveBeenCalledWith(expect.objectContaining({
        eventId: 'practice-1',
        blocks: [
          expect.objectContaining({ drillTitle: 'Warm-up' }),
          expect.objectContaining({ drillTitle: 'Finishing', duration: 15 })
        ]
      }));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save live note' }));

    await waitFor(() => {
      expect(practiceTimelineServiceMocks.appendPracticeTimelineLiveNoteForApp).toHaveBeenCalledWith(expect.objectContaining({
        eventId: 'practice-1',
        text: 'Shorten the water break'
      }));
    });
    await waitFor(() => {
      expect(screen.getByText('Shorten the water break', { exact: false })).toBeTruthy();
    });
  });

  async function openPracticeTimeline() {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        type: 'practice',
        title: 'Thursday Practice',
        isTeamStaff: true,
        isTeamAdmin: true,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue(null);
    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'More' }))[0]);
  }

  const newDrill = {
    id: 'drill-new', title: 'Three-man weave', type: 'Technical',
    duration: 10, description: '', source: 'team'
  };

  it('requires a successful timeline load before creating and appending a drill', async () => {
    practiceTimelineServiceMocks.loadPracticeTimelineModel.mockRejectedValueOnce(new Error('Drill library unavailable'));
    practiceTimelineServiceMocks.createTeamDrillForApp.mockResolvedValueOnce(newDrill);
    await openPracticeTimeline();

    expect(await screen.findByText('Drill library unavailable')).toBeVisible();
    expect(screen.queryByText(/No practice timeline yet/)).not.toBeInTheDocument();
    const openForm = screen.getByRole('button', { name: 'Create a new drill' });
    expect(openForm).toBeDisabled();
    fireEvent.click(openForm);
    expect(practiceTimelineServiceMocks.createTeamDrillForApp).not.toHaveBeenCalled();
    expect(practiceTimelineServiceMocks.savePracticeTimelineForApp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading drills' }));
    await waitFor(() => expect(openForm).toBeEnabled());
    fireEvent.click(openForm);
    fireEvent.change(screen.getByLabelText('New drill name'), { target: { value: newDrill.title } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add drill' }));
    expect(await screen.findByText('Three-man weave added to the practice timeline.')).toBeVisible();
    expect(practiceTimelineServiceMocks.savePracticeTimelineForApp).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      blocks: [
        expect.objectContaining({ drillTitle: 'Warm-up' }),
        expect.objectContaining({ drillTitle: newDrill.title })
      ]
    }));
  });

  it('locks timeline mutations until inline drill creation and append both finish', async () => {
    let finishCreation!: (value: typeof newDrill) => void;
    let finishSave!: (value: string) => void;
    practiceTimelineServiceMocks.createTeamDrillForApp.mockReturnValueOnce(new Promise((resolve) => { finishCreation = resolve; }));
    practiceTimelineServiceMocks.savePracticeTimelineForApp.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
    await openPracticeTimeline();
    await screen.findByText('1 drill · 10 min planned');
    fireEvent.change(screen.getByLabelText('Live note'), { target: { value: 'Keep it moving' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create a new drill' }));
    fireEvent.change(screen.getByLabelText('New drill name'), { target: { value: newDrill.title } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add drill' }));
    await waitFor(() => expect(practiceTimelineServiceMocks.createTeamDrillForApp).toHaveBeenCalledTimes(1));

    expect(screen.getByRole('button', { name: 'Add drill' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    expect(screen.getByLabelText('Minutes for Warm-up')).toBeDisabled();
    expect(screen.getByLabelText('Coach notes')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save live note' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(practiceTimelineServiceMocks.savePracticeTimelineForApp).not.toHaveBeenCalled();

    finishCreation(newDrill);
    await waitFor(() => expect(practiceTimelineServiceMocks.savePracticeTimelineForApp).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    finishSave('session-1');
    expect(await screen.findByText('Three-man weave added to the practice timeline.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Remove' })[0]).toBeEnabled();
  });

  it('preserves UTC midnight packet due dates as calendar dates in the date input', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        type: 'practice',
        title: 'Thursday Practice',
        isTeamStaff: true,
        isTeamAdmin: true,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticePacket.mockResolvedValue({
      sessionId: 'session-1',
      teamId: 'team-1',
      eventId: 'practice-1',
      title: 'Practice',
      date: new Date('2026-06-04T18:00:00Z'),
      location: 'Main Gym',
      packetTitle: 'Practice home packet',
      dueDate: '2026-05-24T00:00:00.000Z',
      totalMinutes: 0,
      homePacket: { blocks: [], totalMinutes: 0 },
      completions: [],
      children: [{ id: 'player-1', name: 'Avery Smith' }]
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.getByText('Assign practice packet')).toBeTruthy();
    });

    expect((screen.getByLabelText('Due date') as HTMLInputElement).value).toBe('2026-05-24');
  });

  function packetHub(event: ReturnType<typeof buildEvent>, rows = [event], requested = event.childId) {
    return (
      <MemoryRouter>
        <scheduleGameHubSectionModule.ScheduleGameHubSection
          auth={auth} event={event} childEvents={rows} packetChildId={requested} shareRowsCurrent
          requestedPanel={null} onPanelChange={vi.fn()} onScoreUpdated={vi.fn()} onLiveClockUpdated={vi.fn()}
          onWrapupCompleted={vi.fn()} onStatsheetImported={vi.fn()} onGameCancelled={vi.fn()}
          onPracticeOccurrenceCancelled={vi.fn()} onGamePlanPublished={vi.fn()} onReplayVideoUpdated={vi.fn()} onEventRefresh={vi.fn()}
        />
      </MemoryRouter>
    );
  }

  const packetRow = (childId: string, practiceSessionId = 'session-1') => buildEvent({
    type: 'practice', id: 'practice-1', childId, childName: childId, practiceSessionId,
    isTeamAdmin: false, practiceHomePacketSummary: 'Drill', practiceHomePacket: buildPracticePacket().homePacket
  });

  it('keeps the current drills without a child action until completion checks recover', async () => {
    const row = packetRow('player-1');
    const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
    loader.mockRejectedValueOnce(Error('Offline')).mockResolvedValueOnce(buildPracticePacket({ children: [] }))
      .mockResolvedValueOnce(buildPracticePacket());
    const view = render(packetHub(row));
    await view.findByText('Ball mastery');
    expect(loader).toHaveBeenLastCalledWith(row, [], auth.user!.uid);
    expect(view.getByText('Status unavailable')).toBeTruthy();
    expect(view.queryByText(/Mark complete:|^Complete$|Needs completion/)).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    expect(await view.findByText('Mark complete: Avery Smith')).toBeEnabled();
    expect(loader).toHaveBeenLastCalledWith(row, [row], auth.user!.uid);
  });

  it.each(['child', 'practice', 'generation', 'remount'])('retires old packet reads after %s changes', async change => {
    const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
    const first = packetRow('a');
    const next = packetRow(change === 'child' ? 'b' : 'a', change === 'practice' ? 'session-2' : 'session-1');
    for (const lateFailure of [false, true]) {
      let release!: () => void;
      loader.mockImplementationOnce(() => new Promise((resolve, reject) => {
        release = () => lateFailure ? reject(Error()) : resolve(buildPracticePacket({ location: 'Old gym' }));
      }));
      let view = render(packetHub(first));
      expect(view.getByText('Loading packet...')).toBeTruthy();
      const child = { id: next.childId, name: 'Selected' };
      const packet = buildPracticePacket({ children: [child], sessionId: next.practiceSessionId });
      loader.mockResolvedValueOnce(packet);
      if (change === 'generation') scoreSession.generation++;
      if (change === 'remount') {
        view.unmount();
        view = render(packetHub(next));
      } else view.rerender(packetHub(next));
      await view.findByText('Mark complete: Selected');
      await act(async () => release());
      expect(view.queryByText(/Old gym|Unable to load the practice packet/)).toBeNull();
      expect(view.getByText('Mark complete: Selected')).toBeTruthy();
      view.unmount();
    }
  });

  it.each([true, false])('keeps sibling Retry after a verified save (admin=%s)', async isTeamAdmin => {
    const rows = ['a', 'b'].map(id => ({ ...packetRow(id), isTeamAdmin }));
    const children = rows.map(row => ({ id: row.childId, name: row.childName }));
    const done = { parentUserId: auth.user!.uid, childId: 'a', status: 'completed' };
    scheduleServiceMocks.loadScopedParentPracticePacket
      .mockResolvedValueOnce({ ...buildPracticePacket({ children: children.slice(0, 1), completions: [] }), statusUnavailable: true })
      .mockResolvedValueOnce(buildPracticePacket({ children, completions: [done] }));
    const save = scheduleServiceMocks.markScopedParentPracticePacketComplete;
    save.mockImplementationOnce(async () => {
      const calls = scheduleServiceMocks.onPracticePacketConfirmed.mock.calls;
      calls[calls.length - 1][0]('team-1', 'practice-1', 'session-1', done);
    });
    const view = render(packetHub(rows[0], rows));
    await view.findByText('Mark complete: a');
    expect(view.getByText('Needs completion')).toBeTruthy();
    expect(view.getByText('Status unavailable')).toBeTruthy();
    expect(view.queryByText('Complete')).toBeNull();
    fireEvent.click(view.getByText('Mark complete: a'));
    await view.findByText('a marked complete.');
    expect(view.getByText('Packet completed')).toBeTruthy();
    expect(view.getByText('Status unavailable')).toBeTruthy();
    expect(view.queryByText('Complete')).toBeNull();
    fireEvent.click(view.getByText('Retry'));
    await view.findByText('1/2');
    expect(view.queryByText('Status unavailable')).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps a known completion without a total when sibling verification is unavailable', async () => {
    const rows = ['a','b'].map(id => packetRow(id));
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValueOnce({
      ...buildPracticePacket({
        children: [{ id: 'a', name: 'a' }],
        completions: [{ parentUserId: auth.user!.uid, childId: 'a', status: 'completed' }]
      }),
      statusUnavailable: true
    });
    const view = render(packetHub(rows[0], rows));
    await view.findByText('Packet completed');
    expect(view.getByText('Retry')).toBeTruthy();
    expect(view.queryByText('Complete')).toBeNull();
  });

  it('keeps simultaneous sibling states distinct and applies only current confirmed updates during retry', async () => {
    const rows = ['a','b','c'].map(id => packetRow(id));
    const children = rows.map(row => ({ id: row.childId, name: row.childName }));
    const done = (childId: string) => ({ parentUserId: auth.user!.uid, childId, status: 'completed' });
    const packet = buildPracticePacket({ children, completions: [done('a')], unavailableChildIds: ['b'] });
    const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
    loader.mockResolvedValueOnce(packet);
    let release!: () => void;
    loader.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(packet); }));
    const view = render(packetHub(rows[1], rows));
    await view.findByText('Status unavailable');
    expect(view.queryByText('Complete')).toBeNull();
    expect(view.getByText('a: Completed')).toBeTruthy();
    expect(view.getByText('c: Needs completion')).toBeTruthy();
    expect(view.getByText('Mark complete: b')).toBeEnabled();
    fireEvent.click(view.getByText('Retry'));
    const calls = scheduleServiceMocks.onPracticePacketConfirmed.mock.calls;
    const notify = calls[calls.length - 1][0];
    await act(async () => {
      notify('team-1', 'practice-1', 'other', done('c'));
      notify('team-1', 'practice-1', 'session-1', { ...done('c'), parentUserId: 'other' });
      notify('team-1', 'practice-1', 'session-1', done('b'));
      release();
    });
    expect(view.getByText('Packet completed')).toBeTruthy();
    expect(view.getByText('c: Needs completion')).toBeTruthy();
    expect(view.queryByText('Status unavailable')).toBeNull();
    expect(view.getByText('2/3')).toBeTruthy();
  });

  for (const section of ['', 'game']) {
    for (const selected of ['a', 'b']) {
      it('refreshes incomplete family detail for ' + selected + ' via ' + (section || 'More'), async () => {
        const events = [selected, selected === 'a' ? 'b' : 'a'].map(id => ({ ...packetRow(id), isLinkedParentChild: true }));
        const detail = scheduleServiceMocks.loadParentScheduleEventDetail;
        const packet = (rows: typeof events) => buildPracticePacket({
          children: rows.map(row => ({ id: row.childId, name: row.childName })),
          completions: rows.map(row => ({ childId: row.childId, status: 'completed' }))
        });
        detail.mockResolvedValue({ events: [events[0]], children: [], familyIncomplete: true });
        const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
        loader.mockResolvedValue(packet([events[0]]));
        renderScheduleEventDetailWithLocation(getEventDetailPath(events[0], section));
        if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
        await screen.findByText('Packet completed');
        expect(screen.queryByText('1/1')).toBeNull();
        expect(screen.getByText('Status unavailable')).toBeTruthy();
        expect(screen.getByText('Ball mastery')).toBeTruthy();
        detail.mockResolvedValue({ events, children: [] });
        loader.mockResolvedValue(packet(events));
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await screen.findByText('2/2');
        expect(detail).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Retry')).toBeNull();
        expect(scheduleServiceMocks.markScopedParentPracticePacketComplete).not.toHaveBeenCalled();
      });
    }

    for (const id of ['a', 'b']) {
      it('waits for complete detail before an implicit packet choice of ' + id + ' via ' + (section || 'More'), async () => {
        const row = { ...packetRow(id), isLinkedParentChild: true };
        const detail = scheduleServiceMocks.loadParentScheduleEventDetail;
        detail.mockResolvedValue({ events: [row], children: [], familyIncomplete: true });
        scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(buildPracticePacket({
          children: [{ id, name: id }], completions: []
        }));
        renderScheduleEventDetailWithLocation(getEventDetailPath({ ...row, childId: '' }, section));
        if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
        await screen.findByText('Ball mastery');
        expect(screen.queryByText(/Mark complete:/)).toBeNull();
        expect(screen.getByText(id + ': Needs completion')).toBeTruthy();
        expect(screen.getByText('Status unavailable')).toBeTruthy();
        expect(screen.queryByText('0/1')).toBeNull();
        detail.mockResolvedValue({ events: [row], children: [] });
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await screen.findByText('Mark complete: ' + id);
        expect(screen.getByText('0/1')).toBeTruthy();
        expect(scheduleServiceMocks.markScopedParentPracticePacketComplete).not.toHaveBeenCalled();
      });
    }

    it('uses the fresh practice default after sibling recovery via ' + (section || 'More'), async () => {
      const events = ['a', 'b'].map(id => ({ ...packetRow(id), isLinkedParentChild: true }));
      const detail = scheduleServiceMocks.loadParentScheduleEventDetail;
      const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
      const children = events.map(row => ({ id: row.childId, name: row.childName }));
      detail.mockResolvedValue({ events: events.slice(1), children: [], familyIncomplete: true });
      loader.mockResolvedValue(buildPracticePacket({ children: children.slice(1), completions: [] }));
      renderScheduleEventDetailWithLocation(getEventDetailPath({ ...events[0], childId: '' }, section));
      if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
      await screen.findByText('Status unavailable');
      expect(screen.queryByText(/Mark complete:/)).toBeNull();

      detail.mockResolvedValue({ events, children: [] });
      loader.mockResolvedValue(buildPracticePacket({ children, completions: [] }));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findByText('0/2');
      expect(screen.getByText(/Mark complete:/).textContent).toBe('Mark complete: ' + children[0].name);
      expect(scheduleServiceMocks.markScopedParentPracticePacketComplete).not.toHaveBeenCalled();
    });

    it('does not substitute a sibling while the requested child is unresolved via ' + (section || 'More'), async () => {
      const a = packetRow('a'), b = packetRow('b');
      const detail = scheduleServiceMocks.loadParentScheduleEventDetail;
      detail.mockResolvedValue({ events: [a], children: [], familyIncomplete: true });
      const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
      loader.mockResolvedValue(buildPracticePacket({ children: [] }));
      renderScheduleEventDetailWithLocation(getEventDetailPath(b, section));
      if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
      await screen.findByText('Ball mastery');
      expect(loader).toHaveBeenLastCalledWith(a, [], auth.user!.uid);
      expect(screen.queryByText(/Mark complete:/)).toBeNull();
      detail.mockResolvedValue({ events: [a, b], children: [] });
      loader.mockResolvedValue(buildPracticePacket({ children: [{ id: 'b', name: 'B' }] }));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findByText('Mark complete: B');
      expect(scheduleServiceMocks.markScopedParentPracticePacketComplete).not.toHaveBeenCalled();
    });

    it('shows a completion total only after status recovers via ' + (section || 'More'), async () => {
      const row = { ...packetRow('player-1'), isLinkedParentChild: true };
      scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({ events: [row], children: [] });
      const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
      loader.mockResolvedValue(buildPracticePacket({ unavailableChildIds: ['player-1'] }));
      renderScheduleEventDetailWithLocation(getEventDetailPath(row, section));
      if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
      await screen.findByText('Status unavailable');
      expect(screen.queryByText('Complete')).toBeNull();
      expect(screen.queryByText('0/1')).toBeNull();
      loader.mockResolvedValue(buildPracticePacket());
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('0/1')).toBeTruthy();
    });

    it('keeps standalone drills read-only during a calendar outage via ' + (section || 'More'), async () => {
      const row = { ...packetRow('player-1'), sourceType: 'practice-session', isDbGame: false, isImported: false };
      const detail = scheduleServiceMocks.loadParentScheduleEventDetail;
      detail.mockResolvedValue({ events: [row], children: [], isPartial: true });
      const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
      loader.mockImplementation(async (_event, rows) => rows.length ? buildPracticePacket() : buildPracticePacket({ children: [] }));
      renderScheduleEventDetailWithLocation(getEventDetailPath(row, section));
      if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
      await screen.findByText('Ball mastery');
      expect(loader).toHaveBeenLastCalledWith(row, [], auth.user!.uid);
      expect(screen.queryByText('Complete')).toBeNull();
      expect(screen.getByText('Status unavailable')).toBeTruthy();
      expect(screen.queryByText(/Mark complete:|Needs completion|Completed/)).toBeNull();
      detail.mockResolvedValue({ events: [row], children: [] });
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Mark complete: Avery Smith')).toBeEnabled();
    });

    it.each(['staff', 'dual', 'parent', 'matching'])(
      'opens profile practice drills via ' + (section || 'More') + ' for %s with one detail row',
      async role => {
        const staff = role === 'staff';
        const row = {
          ...packetRow(staff ? 'staff-team-team-1' : 'player-1'),
          isStaffTeamScope: staff, isTeamStaff: staff || role === 'dual', isLinkedParentChild: !staff
        };
        const matching = role === 'matching';
        const link = getEventDetailPath({ ...row, childId: matching ? row.childId : 'roster-id' }, section);
        scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({ events: [row], children: [] });
        const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
        loader.mockImplementation(async (_event, rows) => rows.length ? buildPracticePacket() : buildPracticePacket({ children: [] }));
        renderScheduleEventDetailWithLocation(link);
        if (!section) fireEvent.click((await screen.findAllByRole('button', { name: 'More, packet ready' }))[0]);
        await screen.findByText('Ball mastery');
        expect(loader).toHaveBeenLastCalledWith(row, matching ? [row] : [], auth.user!.uid);
        if (matching) expect(screen.getByText('0/1')).toBeTruthy();
        else expect(screen.queryByText('Complete')).toBeNull();
        if (matching) expect(screen.getByText('Mark complete: Avery Smith')).toBeEnabled();
        else expect(screen.queryByText(/Mark complete:|Needs completion|Completed|Status unavailable/)).toBeNull();
      }
    );
  }

  it('uses the linked child beside a staff anchor but never substitutes a missing selection', async () => {
    const anchor = { ...packetRow('staff-team-team-1'), isStaffTeamScope: true, isLinkedParentChild: false };
    const a = packetRow('a'), b = packetRow('b');
    const rows = [anchor, a, b, packetRow('wrong', 'other')];
    const loader = scheduleServiceMocks.loadScopedParentPracticePacket;
    const children = [{ id: 'a', name: 'First' }, { id: 'b', name: 'Second' }];
    const packet = buildPracticePacket({ children });
    loader.mockResolvedValue(packet);
    const view = render(packetHub(anchor, rows));
    await view.findByText('First: Needs completion');
    expect(view.queryByText(/Mark complete:/)).toBeNull();
    expect(loader).toHaveBeenLastCalledWith(a, [anchor, a, b], auth.user!.uid);
    view.rerender(packetHub(anchor, rows, 'b'));
    fireEvent.click(await view.findByText('Mark complete: Second'));
    const calls = scheduleServiceMocks.markScopedParentPracticePacketComplete.mock.calls;
    expect(calls[calls.length - 1][0]).toBe(packet);
    expect(calls[calls.length - 1][2]).toBe(children[1]);
    loader.mockResolvedValue(buildPracticePacket({ children: [] }));
    view.rerender(packetHub(a, [a], 'b'));
    await view.findByText('Ball mastery');
    expect(loader).toHaveBeenLastCalledWith(a, [], auth.user!.uid);
    expect(view.queryByText(/Needs completion|Status unavailable/)).toBeNull();
    expect(view.queryByText(/Mark complete:|marked complete\./)).toBeNull();
  });

  it('shows the practice packet first and hides the timeline for non-admin practice viewers', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        type: 'practice',
        title: 'Thursday Practice',
        isTeamStaff: true,
        isTeamAdmin: false,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(buildPracticePacket());
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue(null);

    const { container } = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.getByText('Practice packet')).toBeTruthy();
    });

    const packetPanel = container.querySelector('#practice-packet-panel');
    const practiceHubTitle = screen.getByText('Practice hub');
    expect(packetPanel).toBeTruthy();
    if (!packetPanel) {
      throw new Error('Expected practice packet panel to be rendered');
    }
    expect(packetPanel.compareDocumentPosition(practiceHubTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Packet ready')).toBeTruthy();
    expect(screen.queryByText('Practice timeline')).toBeNull();
    expect(screen.queryByText('No practice timeline yet. Add drills above to build this practice plan.')).toBeNull();
    expect(practiceTimelineServiceMocks.loadPracticeTimelineModel).not.toHaveBeenCalled();
  });

  it('shows a neutral packet empty state for non-admin practice viewers when no packet exists', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        id: 'practice-1',
        type: 'practice',
        title: 'Thursday Practice',
        isTeamStaff: false,
        isTeamAdmin: false,
        practiceSessionId: 'session-1'
      })],
      children: []
    });
    scheduleServiceMocks.loadScopedParentPracticePacket.mockResolvedValue(null);
    scheduleServiceMocks.loadStaffPracticeAttendance.mockResolvedValue(null);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]);

    await waitFor(() => {
      expect(screen.getByText('No packet posted yet')).toBeTruthy();
    });

    expect(screen.getByText('Packets appear here when coaches publish home drills for this practice.')).toBeTruthy();
    expect(screen.queryByText('Practice timeline')).toBeNull();
    expect(screen.queryByText('No practice timeline yet. Add drills above to build this practice plan.')).toBeNull();
    expect(practiceTimelineServiceMocks.loadPracticeTimelineModel).not.toHaveBeenCalled();
  });
});

describe('ScheduleEventDetail wrap-up', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockReset().mockResolvedValue({});
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('reviews and saves a summary without completing the game or changing the score', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true, homeScore: 51, awayScore: 47, liveStatus: 'scheduled' })],
      children: []
    });
    scheduleServiceMocks.saveGameSummaryDraftForApp.mockResolvedValue({ summary: 'Coach-edited summary.' });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    const summary = await screen.findByLabelText('Summary draft');
    expect(screen.getByText('Saving this summary keeps the current game status. Use Post-game wrap-up to mark the game completed.')).toBeInTheDocument();
    expect(screen.getByText('AI summaries are optional.')).toBeInTheDocument();
    fireEvent.change(summary, { target: { value: 'Coach-edited summary.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review and save summary' }));

    await waitFor(() => expect(scheduleServiceMocks.saveGameSummaryDraftForApp).toHaveBeenCalledWith(
      'team-1',
      'game-1',
      { summary: 'Coach-edited summary.' },
      auth.user
    ));
    expect(scheduleServiceMocks.completeGameWrapupForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.updateGameScore).not.toHaveBeenCalled();
  });

  it('saves only the reviewed summary after generating AI artifacts', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true, liveStatus: 'scheduled' })],
      children: []
    });
    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockResolvedValue({
      summary: 'Bears finished strong.',
      practiceFeedItems: [{
        weakness: 'Closeouts',
        evidence: 'Late rotations',
        drillCategory: 'Defense',
        urgency: 'high',
        addedAt: '2026-06-10T18:00:00.000Z'
      }]
    });
    scheduleServiceMocks.saveGameSummaryDraftForApp.mockResolvedValue({ summary: 'Bears finished strong.' });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate summary draft' }));

    await waitFor(() => expect(screen.getByLabelText('Summary draft')).toHaveValue('Bears finished strong.'));
    fireEvent.click(screen.getByRole('button', { name: 'Review and save summary' }));

    await waitFor(() => expect(scheduleServiceMocks.saveGameSummaryDraftForApp).toHaveBeenCalledWith(
      'team-1',
      'game-1',
      { summary: 'Bears finished strong.' },
      auth.user
    ));
    expect(scheduleServiceMocks.saveGameSummaryDraftForApp.mock.calls[0]?.[2]).not.toHaveProperty('practiceFeedItems');
    expect(scheduleServiceMocks.completeGameWrapupForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.updateGameScore).not.toHaveBeenCalled();
  });

  it('excludes private mobile notes from summary generation', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true, liveStatus: 'scheduled' })],
      children: []
    });
    gameWrapupServiceMocks.loadApprovedMobileVoiceNotes.mockReturnValue([
      {
        id: 'shared-note',
        text: 'Strong second-half press',
        audience: 'shared',
        status: 'approved',
        createdAt: '2026-10-13T00:00:00.000Z',
        updatedAt: '2026-10-13T00:00:00.000Z'
      },
      {
        id: 'private-note',
        text: 'Private player concern',
        audience: 'private',
        status: 'approved',
        createdAt: '2026-10-13T00:00:00.000Z',
        updatedAt: '2026-10-13T00:00:00.000Z'
      }
    ]);
    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockResolvedValue({
      summary: 'Bears finished strong.',
      practiceFeedItems: []
    });

    renderScheduleEventDetail();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Shared · Strong second-half press' }));
    expect(screen.queryByRole('checkbox', { name: 'Private · Private player concern' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary draft' }));

    await waitFor(() =>
      expect(gameWrapupServiceMocks.generateGameWrapupArtifactsForApp).toHaveBeenCalledWith({
        teamId: 'team-1',
        gameId: 'game-1',
        score: { home: 0, away: 0 },
        notes: '[Shared voice note] Strong second-half press'
      })
    );
  });

  it.each([
    ['completed', 'completed'],
    ['  FiNaL  ', 'live'],
    ['live', '  CoMpLeTeD  '],
    ['scheduled', 'final']
  ])('corrects a closed wrap-up without broadcasting (%s, %s)', async (status, liveStatus) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        status, liveStatus, canUpdateScore: true, homeScore: 3, awayScore: 0,
        summary: 'Saved recap.',
        practiceFeedItems: [{ weakness: 'Saved focus' }]
      })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockImplementation(async (_team, _game, score) => score);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValue(new Error('Feed closed'));
    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Game' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Generate AI summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Final home score up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run wrap-up again' }));

    expect(await screen.findByText('Wrap-up saved without AI summary.')).toHaveClass('bg-emerald-50');
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledExactlyOnceWith('team-1', 'game-1', { homeScore: 4, awayScore: 0 }, auth.user);
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledExactlyOnceWith(
      'team-1', 'game-1', expect.objectContaining({ homeScore: 4, awayScore: 0 }), auth.user
    );
    const payload = scheduleServiceMocks.completeGameWrapupForApp.mock.calls[0][2];
    expect(payload).not.toHaveProperty('summary');
    expect(payload).not.toHaveProperty('practiceFeedItems');
    expect(screen.getByText('Saved focus', { exact: false })).toBeVisible();
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).not.toHaveBeenCalled();
    expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('posting failed'), expect.anything());
  });

  it.each([
    ['at cutoff', 0, true],
    ['past cutoff', 1, false]
  ] as const)('checks wrap-up publishing %s without treating age as completion', async (_label, offset, posts) => {
    const date = new Date(Date.now() - 72 * 60 * 60 * 1000 - offset);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ date, canUpdateScore: true, homeScore: 3, awayScore: 0 })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockImplementation(async (_team, _game, score) => score);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Game' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Generate AI summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Final away score up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));

    await screen.findByText('Wrap-up saved without AI summary.');
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(posts ? 1 : 0);
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledExactlyOnceWith(
      'team-1', 'game-1', expect.objectContaining({ homeScore: 3, awayScore: 1 }), auth.user
    );
  });

  it('completes after a late closure and reruns immediately from the latest score', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ canUpdateScore: true, homeScore: 1, awayScore: 2 })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockImplementation(async (_team, _game, score) => score);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValueOnce(new LiveScorePublishingClosedError('final'));
    // Flush the completed event's score reset before editing the next score.
    let finishFirst!: () => void;
    const firstCompletion = new Promise<void>((resolve) => { finishFirst = resolve; });
    scheduleServiceMocks.completeGameWrapupForApp.mockReturnValueOnce(firstCompletion);
    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Game' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Generate AI summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Final home score up' }));
    const complete = screen.getByRole('button', { name: 'Complete wrap-up' });
    fireEvent.click(complete);
    expect(screen.getByRole('button', { name: 'Saving wrap-up' })).toBeDisabled();
    fireEvent.click(complete);
    await waitFor(() => expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledTimes(1));
    await act(async () => { finishFirst(); });
    await screen.findByText('Wrap-up saved without AI summary.');
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledExactlyOnceWith(
      'team-1', 'game-1', { homeScore: 2, awayScore: 2 }, auth.user, { homeScore: 1, awayScore: 2 }
    );
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent.mock.invocationCallOrder[0])
      .toBeLessThan(scheduleServiceMocks.completeGameWrapupForApp.mock.invocationCallOrder[0]);

    fireEvent.click(screen.getByRole('button', { name: 'Final away score up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run wrap-up again' }));
    await screen.findByText('Wrap-up saved without AI summary.');
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(2);
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledTimes(2);
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenLastCalledWith('team-1', 'game-1', { homeScore: 2, awayScore: 3 }, auth.user);
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenLastCalledWith(
      'team-1', 'game-1', expect.objectContaining({ homeScore: 2, awayScore: 3 }), auth.user
    );
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('posting failed'), expect.anything());
  });

  it('stops wrap-up if the score write fails', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ canUpdateScore: true, homeScore: 3, awayScore: 0 })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockRejectedValueOnce(new Error('Score write failed.'));
    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Game' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Final home score up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));

    expect(await screen.findByText('Score write failed.')).toHaveClass('bg-rose-50');
    expect(screen.getByRole('button', { name: 'Complete wrap-up' })).toBeEnabled();
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.completeGameWrapupForApp).not.toHaveBeenCalled();
    expect(gameWrapupServiceMocks.generateGameWrapupArtifactsForApp).not.toHaveBeenCalled();
    expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).not.toHaveBeenCalled();
  });

  it('completes wrap-up with AI artifacts and broadcasts score corrections', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        isTeamAdmin: true,
        canUpdateScore: true,
        homeScore: 51,
        awayScore: 47,
        liveStatus: 'scheduled',
        rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'scheduled' }
      })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 52, awayScore: 47 });
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValue({ status: 'completed', liveStatus: 'completed' });
    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockResolvedValue({
      summary: 'Bears finished strong and controlled the glass.',
      practiceFeedItems: [{ weakness: 'Closeouts', evidence: 'Late rotations', drillCategory: 'Defense', urgency: 'high', addedAt: '2026-06-10T18:00:00.000Z' }]
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    expect(screen.queryByRole('heading', { name: 'YouTube replay' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Post-game notes')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Final home score up' }));
    fireEvent.change(screen.getByLabelText('Post-game notes'), { target: { value: '  Finished stronger on the glass.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 52, awayScore: 47 }, auth.user);
    });
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 52, awayScore: 47 }, auth.user, { homeScore: 51, awayScore: 47 });
    expect(gameWrapupServiceMocks.generateGameWrapupArtifactsForApp).toHaveBeenCalledWith({
      teamId: 'team-1',
      gameId: 'game-1',
      score: { home: 52, away: 47 },
      notes: 'Finished stronger on the glass.'
    });
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledWith(
      'team-1',
      'game-1',
      expect.objectContaining({
        homeScore: 52,
        awayScore: 47,
        postGameNotes: 'Finished stronger on the glass.',
        status: 'completed',
        liveStatus: 'completed',
        summary: 'Bears finished strong and controlled the glass.',
        practiceFeedItems: [expect.objectContaining({ weakness: 'Closeouts', drillCategory: 'Defense' })]
      }),
      auth.user
    );
    await waitFor(() => {
      expect(screen.getByText('Wrap-up saved with 1 practice focus item.')).toBeTruthy();
    });
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      rawReplayLifecycle: { type: 'game', status: 'completed', liveStatus: 'completed' }
    }));
    expect(await screen.findByRole('heading', { name: 'YouTube replay' })).toBeTruthy();
  });

  it.each(['first completion', 'repeat completion', 'failed save'])('handles %s when optional AI analysis fails', async (scenario) => {
    const wasCompleted = scenario === 'repeat completion';
    const summary = wasCompleted ? 'Previously saved summary.' : '';
    const practiceFeedItems = wasCompleted
      ? [{ weakness: 'Closeouts', evidence: 'Late rotations', drillCategory: 'Defense', urgency: 'high', addedAt: '2026-06-10T18:00:00.000Z' }]
      : [];
    const aiError = new Error('AI unavailable');
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        canUpdateScore: true,
        homeScore: 51,
        awayScore: 47,
        status: wasCompleted ? 'completed' : 'scheduled',
        liveStatus: wasCompleted ? 'completed' : 'scheduled',
        summary,
        practiceFeedItems
      })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 51, awayScore: 47 });
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValue({ status: 'completed', liveStatus: 'completed' });
    if (scenario === 'failed save') {
      scheduleServiceMocks.completeGameWrapupForApp.mockRejectedValueOnce(new Error('Completion write failed.'));
    }
    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockRejectedValue(aiError);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Post-game notes')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Post-game notes'), { target: { value: '  Finished stronger on the glass.  ' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Email recap after save' }));
    fireEvent.click(screen.getByRole('button', { name: wasCompleted ? 'Run wrap-up again' : 'Complete wrap-up' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 51, awayScore: 47 }, auth.user);
    });
    await waitFor(() => {
      expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({
          homeScore: 51,
          awayScore: 47,
          postGameNotes: 'Finished stronger on the glass.',
          status: 'completed',
          liveStatus: 'completed'
        }),
        auth.user
      );
    });
    const payload = scheduleServiceMocks.completeGameWrapupForApp.mock.calls[0]?.[2];
    for (const key of ['summary', 'summaryUpdatedAt', 'summaryUpdatedBy', 'practiceFeedItems']) {
      expect(payload).not.toHaveProperty(key);
    }
    if (scenario === 'failed save') {
      expect(await screen.findByText('Completion write failed.')).toHaveClass('bg-rose-50');
      expect(screen.queryByText(/Wrap-up saved|^Completed$/)).not.toBeInTheDocument();
      expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).not.toHaveBeenCalled();
    } else {
      expect(await screen.findByText('Game completed. Wrap-up saved.')).toHaveClass('bg-emerald-50');
      expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
      expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        summary: undefined,
        postGameNotes: 'Finished stronger on the glass.',
        score: { home: 51, away: 47 }
      }));
      if (wasCompleted) expect(screen.getByText('Closeouts', { exact: false })).toBeVisible();
      expect(screen.queryByText(/Wrap-up saved with .*practice focus/)).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/AI analysis failed|you can retry by running wrap-up again/i)).not.toBeInTheDocument();
    expect(consoleWarn).toHaveBeenCalledWith(
      '[schedule-event-detail] Wrap-up AI failed.',
      { error: { name: 'Error', message: aiError.message } }
    );
    consoleWarn.mockRestore();
  });

  it.each([[false, false], [true, false], [false, true], [true, true]])('handles a live score post failure (AI fails: %s; completion fails: %s)', async (aiFails, saveFails) => {
    const publishError = new Error('Live feed unavailable');
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true, homeScore: 51, awayScore: 47 })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 52, awayScore: 47 });
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValue(publishError);
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValue({ status: 'completed', liveStatus: 'completed' });
    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockResolvedValue({
      summary: 'Bears finished strong.',
      practiceFeedItems: [{ weakness: 'Generated focus' }]
    });
    if (saveFails) {
      scheduleServiceMocks.completeGameWrapupForApp.mockRejectedValueOnce(new Error());
    }
    if (aiFails) {
      gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockRejectedValueOnce(new Error('AI unavailable'));
    }

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Final home score up' }));
    if (saveFails) fireEvent.click(screen.getByRole('checkbox', { name: 'Email recap after save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));

    if (saveFails) {
      expect(await screen.findByText('Unable to complete wrap-up.')).toHaveClass('bg-rose-50');
      expect(screen.queryByText(/Wrap-up saved|^Completed$|^Generated focus$/)).not.toBeInTheDocument();
      expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Complete wrap-up' })).toBeEnabled();
    } else {
      expect(await screen.findByText('Game completed. Wrap-up saved, but the live score post failed.')).toHaveClass('bg-amber-50');
      expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
    }
    expect(screen.queryByText(/AI analysis failed|you can retry by running wrap-up again/i)).not.toBeInTheDocument();
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalled();
    expect(consoleWarn).toHaveBeenCalledWith(
      '[schedule-event-detail] Wrap-up score saved but live play-by-play posting failed.',
      { error: { name: 'Error', message: publishError.message } }
    );
    if (saveFails) {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Email recap after save' }));
      fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));
      await screen.findByRole('button', { name: 'Run wrap-up again' });
      expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledTimes(2);
      expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenLastCalledWith(
        'team-1', 'game-1', expect.objectContaining({ homeScore: 52, awayScore: 47 }), auth.user
      );
      expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(1);
    }
    consoleWarn.mockRestore();
  });

  it.each([
    [undefined, 'Latest committed line one.\nLatest committed line two.'],
    ['', 'Latest committed text.'],
    ['Earlier summary.', 'Latest committed text.'],
    ['Earlier summary.', ''],
    ['', undefined]
  ])(
    'keeps the saved summary when completing or repeating without AI (displayed: %j; stored: %j)',
    async (summary, committed) => {
      scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
        events: [buildEvent({
          isTeamStaff: true,
          canUpdateScore: true,
          homeScore: 51,
          awayScore: 47,
          summary,
          ...(summary === undefined ? {} : { status: 'completed', liveStatus: 'completed' })
        })],
        children: []
      });
      scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 51, awayScore: 47 });
      scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValue({ status: 'completed', liveStatus: 'completed' });

      renderScheduleEventDetail();

      await waitFor(() => {
        expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
      });
      fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
      fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));

      await waitFor(() => {
        expect(screen.getByLabelText('Post-game notes')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('checkbox', { name: 'Generate AI summary' }));
      fireEvent.change(screen.getByLabelText('Post-game notes'), { target: { value: 'Finished stronger on the glass.' } });
      const storedGame = committed === undefined ? {} : {
        summary: committed,
        summaryUpdatedAt: new Date('2026-06-10T18:00:00.000Z'),
        summaryUpdatedBy: 'staff-1'
      };
      const savedSummary = { ...storedGame };
      scheduleServiceMocks.completeGameWrapupForApp.mockImplementationOnce(async (_team, _game, payload) => {
        Object.assign(storedGame, payload);
        return { status: 'completed', liveStatus: 'completed' };
      });
      fireEvent.change(screen.getByLabelText('Summary draft'), { target: { value: 'Unsaved edit.' } });
      fireEvent.click(screen.getByRole('button', { name: summary === undefined ? 'Complete wrap-up' : 'Run wrap-up again' }));

      await waitFor(() => {
        expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledWith(
          'team-1',
          'game-1',
          expect.objectContaining({
            homeScore: 51,
            awayScore: 47,
            postGameNotes: 'Finished stronger on the glass.',
            status: 'completed',
            liveStatus: 'completed'
          }),
          auth.user
        );
      });
      const payload = scheduleServiceMocks.completeGameWrapupForApp.mock.calls[0]?.[2];
      for (const key of ['summary', 'summaryUpdatedAt', 'summaryUpdatedBy', 'practiceFeedItems']) {
        expect(payload).not.toHaveProperty(key);
      }
      const recordedSummary = Object.fromEntries(
        Object.entries(storedGame).filter(([key]) => key.startsWith('summary'))
      );
      expect(recordedSummary).toEqual(savedSummary);
      expect(gameWrapupServiceMocks.generateGameWrapupArtifactsForApp).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(screen.getByText('Wrap-up saved without AI summary.')).toBeTruthy();
      });
    }
  );

  it('keeps AI and email choices through summary save, then preserves the refreshed draft on completion retry', async () => {
    const summary = 'First saved line.\nSecond saved line.';
    const game = { isTeamStaff: true, canUpdateScore: true, homeScore: 51, awayScore: 47 };
    scheduleServiceMocks.loadParentScheduleEventDetail
      .mockResolvedValueOnce({ events: [buildEvent(game)], children: [] })
      .mockResolvedValue({ events: [buildEvent({ ...game, summary })], children: [] });
    let confirmSave!: () => void;
    scheduleServiceMocks.saveGameSummaryDraftForApp.mockReturnValueOnce(
      new Promise<void>((resolve) => { confirmSave = resolve; })
    );
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 51, awayScore: 47 });
    let rejectCompletion!: (error: Error) => void;
    scheduleServiceMocks.completeGameWrapupForApp
      .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectCompletion = reject; }))
      .mockResolvedValueOnce({ status: 'completed', liveStatus: 'completed' });

    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Game' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
    const ai = screen.getByRole('checkbox', { name: 'Generate AI summary' });
    const email = screen.getByRole('checkbox', { name: 'Email recap after save' });
    fireEvent.click(ai);
    fireEvent.click(email);
    const draft = screen.getByLabelText('Summary draft');
    fireEvent.change(draft, { target: { value: summary } });
    fireEvent.click(screen.getByRole('button', { name: 'Review and save summary' }));
    expect(screen.getByRole('button', { name: 'Saving summary' })).toBeDisabled();
    expect(draft).toBeDisabled();
    await act(async () => confirmSave());

    await screen.findByText(/Summary saved\. Scores/);
    expect(ai).not.toBeChecked();
    expect(email).toBeChecked();
    expect(draft).toHaveValue(summary);
    const complete = screen.getByRole('button', { name: 'Complete wrap-up' });
    fireEvent.click(complete);
    expect(screen.getByRole('button', { name: /saving wrap-up/i })).toBeDisabled();
    await waitFor(() => expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledTimes(1));
    await act(async () => rejectCompletion(new Error('Completion write failed.')));
    expect(await screen.findByText('Completion write failed.')).toBeVisible();
    expect(screen.queryByText(/Wrap-up saved/)).not.toBeInTheDocument();
    expect(ai).not.toBeChecked();
    expect(email).toBeChecked();

    expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));
    expect(await screen.findByText('Wrap-up saved and email recap opened.')).toBeVisible();
    expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      summary: undefined
    }));
    expect(draft).toHaveValue(summary);
    expect(gameWrapupServiceMocks.generateGameWrapupArtifactsForApp).not.toHaveBeenCalled();
    expect(scheduleServiceMocks.completeGameWrapupForApp).toHaveBeenCalledTimes(2);
    for (const [, , payload] of scheduleServiceMocks.completeGameWrapupForApp.mock.calls) {
      expect(payload).not.toHaveProperty('summary');
    }
  });

  it('shows an explicit final-score share action for completed staff games and posts once to team chat', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true, homeScore: 51, awayScore: 47, status: 'completed', liveStatus: 'completed' })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 52, awayScore: 47 });
    chatServiceMocks.sendTeamChatMessage.mockResolvedValue({ conversationId: 'team' });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Share final score to team chat' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Final home score up' }));
    fireEvent.click(screen.getByRole('button', { name: 'Share final score to team chat' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledWith('team-1', 'game-1', { homeScore: 52, awayScore: 47 }, auth.user);
    });
    await waitFor(() => {
      expect(chatServiceMocks.sendTeamChatMessage).toHaveBeenCalledWith(expect.objectContaining({
        teamId: 'team-1',
        user: auth.user,
        profile: {},
        text: 'Final vs. Wolves: Bears 52, Wolves 47.',
        selectedConversationId: 'team',
        selectedRecipientTarget: 'full_team',
        selectedRecipientIds: []
      }));
    });
    expect(chatServiceMocks.sendTeamChatMessage).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId('live-score-editor').textContent).toContain('52-47');
      expect(screen.getByText('Final score posted to team chat.')).toBeTruthy();
    });
  });

  it('uses only this run’s generated summary in the recap and saves explicit empty focus', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true, homeScore: 51, awayScore: 47, practiceFeedItems: [{ weakness: 'Old focus' }], teamNotificationEmail: 'staff@example.com' })],
      children: []
    });
    scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 51, awayScore: 47 });
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValue({ status: 'completed', liveStatus: 'completed' });
    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockResolvedValue({
      summary: 'Bears finished strong and controlled the glass.',
      practiceFeedItems: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Post-game notes')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Post-game notes'), { target: { value: 'Finished stronger on the glass.' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Email recap after save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' }));
    expect(await screen.findByText('Wrap-up saved with 0 practice focus items.')).toBeVisible();
    expect(screen.queryByText('Old focus')).not.toBeInTheDocument();
    expect(scheduleServiceMocks.completeGameWrapupForApp.mock.calls[0]?.[2]).toMatchObject({
      summary: 'Bears finished strong and controlled the glass.',
      practiceFeedItems: []
    });

    await waitFor(() => {
      expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).toHaveBeenCalledWith(expect.objectContaining({
        teamName: 'Bears',
        opponentName: 'Wolves',
        score: { home: 51, away: 47 },
        summary: 'Bears finished strong and controlled the glass.',
        postGameNotes: 'Finished stronger on the glass.',
        teamNotificationEmail: 'staff@example.com',
        userEmail: auth.user?.email
      }));
    });

    gameWrapupServiceMocks.generateGameWrapupArtifactsForApp.mockRejectedValueOnce(new Error('AI unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Run wrap-up again' }));
    await screen.findByText('Game completed. Wrap-up saved.');
    const retryPayload = scheduleServiceMocks.completeGameWrapupForApp.mock.calls[1]?.[2];
    expect(retryPayload).not.toHaveProperty('summary');
    expect(retryPayload).not.toHaveProperty('practiceFeedItems');
    expect(gameWrapupServiceMocks.buildGameWrapupEmailDraft).toHaveBeenNthCalledWith(2, expect.objectContaining({
      summary: undefined
    }));
  });

  it('hides wrap-up for coach-only staff without game update access', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: false, homeScore: 51, awayScore: 47 })],
      children: []
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Game hub' })).toBeTruthy();
    });

    expect(screen.queryByText('Post-game wrap-up')).toBeNull();
  });
});

describe('ScheduleEventDetail lineup builder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('autosaves tapped lineup assignments from the game tab grid', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: { 'Q1-pg': 'p1' },
          publishedLineups: {},
          publishedVersion: 0
        }
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: { 'Q1-pg': 'p1' },
        publishedLineups: {},
        publishedVersion: 0
      }
    });
    scheduleServiceMocks.saveScheduledGameLineupDraftForApp.mockImplementation(async (_event, _user, _formationId, options) => ({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: options?.lineups || {},
        publishedLineups: {},
        publishedVersion: 0
      }
    }));

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(screen.getByTestId('lineup-slot-Q1-sg')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /#2 Blake Jones/i }));
    fireEvent.click(screen.getByTestId('lineup-slot-Q1-sg'));

    await new Promise((resolve) => setTimeout(resolve, 900));

    await waitFor(() => {
      expect(scheduleServiceMocks.saveScheduledGameLineupDraftForApp).toHaveBeenCalledWith(
        expect.any(Object),
        auth.user,
        'basketball-5v5',
        expect.objectContaining({
          lineups: expect.objectContaining({
            'Q1-pg': 'p1',
            'Q1-sg': 'p2'
          })
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Lineup draft autosaved.')).toBeTruthy();
    });
  });

  it('keeps the saved lineup interactive without reloading its locally hydrated preview', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: { 'Q1-pg': 'p1' },
          publishedLineups: {},
          publishedVersion: 0
        }
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: { 'Q1-pg': 'p1' },
        publishedLineups: {},
        publishedVersion: 0
      }
    });
    scheduleServiceMocks.saveScheduledGameLineupDraftForApp.mockImplementation(async (_event, _user, _formationId, options) => ({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' },
        { id: 'p2', name: 'Blake Jones', number: '2' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: options?.lineups || {},
        publishedLineups: {},
        publishedVersion: 0
      }
    }));

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(screen.getByTestId('lineup-slot-Q1-sg')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /#2 Blake Jones/i }));
    fireEvent.click(screen.getByTestId('lineup-slot-Q1-sg'));

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 900));
    });

    await waitFor(() => {
      expect(scheduleServiceMocks.saveScheduledGameLineupDraftForApp).toHaveBeenCalledTimes(1);
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Lineup draft autosaved.')).toBeTruthy();
      expect((screen.getByLabelText('Formation') as HTMLSelectElement).value).toBe('basketball-5v5');
      expect(within(screen.getByTestId('lineup-slot-Q1-sg')).getByText('#2 Blake Jones')).toBeTruthy();
      expect(screen.queryByText('Loading lineup builder…')).toBeNull();
    });
  });

  it('publishes all five Q1 starters in place after a delayed autosave succeeds', async () => {
    const formationId = 'basketball-5v5';
    const gamePlan = {
      formationId,
      lineups: {},
      publishedLineups: {},
      publishedVersion: 0
    };
    const starters = {
      'Q1-pg': 'p1',
      'Q1-sg': 'p2',
      'Q1-sf': 'p3',
      'Q1-pf': 'p4',
      'Q1-c': 'p5'
    };
    const players = Object.values(starters).map((id, index) => ({
      id,
      name: `Test Player ${index + 1}`
    }));
    const preview = {
      formationId,
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: players,
      goingPlayers: players,
      gamePlan
    };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, gamePlan })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValueOnce(preview);

    let releaseAutosave!: () => void;
    const autosavePending = new Promise<void>((resolve) => {
      releaseAutosave = resolve;
    });
    const submittedDrafts: Record<string, string>[] = [];
    const saveDraft = (options: { lineups: Record<string, string> }) => {
      const lineups = { ...options.lineups };
      submittedDrafts.push(lineups);
      return { ...preview, gamePlan: { ...gamePlan, lineups } };
    };
    scheduleServiceMocks.saveScheduledGameLineupDraftForApp
      .mockImplementationOnce(async (_event, _user, _formationId, options) => {
        const saved = saveDraft(options);
        if (Object.keys(saved.gamePlan.lineups).length === players.length) {
          await autosavePending;
        }
        return saved;
      })
      .mockImplementationOnce(async (_event, _user, _formationId, options) => saveDraft(options));
    scheduleServiceMocks.publishGamePlanForApp.mockImplementationOnce(async (event) => ({
      gamePlan: {
        ...event.gamePlan,
        publishedLineups: { ...event.gamePlan.lineups },
        publishedVersion: event.gamePlan.publishedVersion + 1
      }
    }));

    renderScheduleEventDetail();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Game' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Lineup builder' }));
    await screen.findByTestId('lineup-slot-Q1-pg');

    for (const [slot, playerId] of Object.entries(starters)) {
      const player = players.find(({ id }) => id === playerId)!;
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${player.name}\\s*Going$`) }));
      fireEvent.click(screen.getByTestId(`lineup-slot-${slot}`));
    }

    const publishButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Publish lineup' });
    await waitFor(() => expect(submittedDrafts).toEqual([starters]), { timeout: 3000 });
    expect(publishButton.disabled).toBe(true);

    await act(async () => releaseAutosave());
    await screen.findByText('Lineup draft autosaved.');
    expect(screen.getByRole('button', { name: 'Publish lineup' })).toBe(publishButton);
    expect(publishButton.disabled).toBe(false);
    expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);

    const chatNotice = 'Publishing posts a message to team chat.';
    expect(screen.getByText(chatNotice)).toBeVisible();
    expect(publishButton).toHaveAccessibleDescription(chatNotice);
    expect(scheduleServiceMocks.publishGamePlanForApp).not.toHaveBeenCalled();

    fireEvent.click(publishButton);
    await screen.findByText('Lineup published as v1. Team chat notified.');
    expect(submittedDrafts).toEqual([starters, starters]);
    expect(scheduleServiceMocks.publishGamePlanForApp).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        gamePlan: expect.objectContaining({ lineups: starters })
      }),
      auth.user
    );
  });

  it('does not reload lineup preview when live clock updates the same event', async () => {
    const gamePlan = {
      formationId: 'basketball-5v5',
      lineups: { 'Q1-pg': 'p1' },
      publishedLineups: {},
      publishedVersion: 0
    };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        liveStatus: 'live',
        status: 'live',
        canUpdateScore: true,
        isTeamStaff: true,
        gamePlan
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [{ id: 'p1', name: 'Avery Smith', number: '1' }],
      goingPlayers: [{ id: 'p1', name: 'Avery Smith', number: '1' }],
      gamePlan
    });
    scheduleServiceMocks.updateLiveGameClockState.mockResolvedValue({
      liveClockMs: 0,
      liveClockRunning: true,
      liveClockPeriod: 'Q1',
      liveClockUpdatedAt: '2026-06-04T18:00:00.000Z'
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('lineup-slot-Q1-pg')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start clock' }));

    await waitFor(() => {
      expect(scheduleServiceMocks.updateLiveGameClockState).toHaveBeenCalledWith(
        'team-1',
        'game-1',
        expect.objectContaining({ liveClockRunning: true }),
        auth.user
      );
    });
    await waitFor(() => {
      expect(scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('lineup-slot-Q1-pg')).toBeTruthy();
    });
  });

  it('disables publish immediately after the last populated lineup slot is cleared', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: { 'Q1-pg': 'p1' },
          publishedLineups: { 'Q1-pg': 'p1' },
          publishedVersion: 1
        }
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: { 'Q1-pg': 'p1' },
        publishedLineups: { 'Q1-pg': 'p1' },
        publishedVersion: 1
      }
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(screen.getByTestId('lineup-slot-Q1-pg')).toBeTruthy();
    });

    const publishButton = screen.getByRole('button', { name: 'Publish lineup' }) as HTMLButtonElement;
    expect(publishButton.disabled).toBe(false);

    fireEvent.doubleClick(screen.getByTestId('lineup-slot-Q1-pg'));

    await waitFor(() => {
      expect(publishButton.disabled).toBe(true);
    });
  });

  it('autosaves an empty lineup after the last populated slot is cleared', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: { 'Q1-pg': 'p1' },
          publishedLineups: { 'Q1-pg': 'p1' },
          publishedVersion: 1
        }
      })],
      children: []
    });
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: { 'Q1-pg': 'p1' },
        publishedLineups: { 'Q1-pg': 'p1' },
        publishedVersion: 1
      }
    });
    scheduleServiceMocks.saveScheduledGameLineupDraftForApp.mockImplementation(async (_event, _user, _formationId, options) => ({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' }
      ],
      goingPlayers: [
        { id: 'p1', name: 'Avery Smith', number: '1' }
      ],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: options?.lineups || {},
        publishedLineups: { 'Q1-pg': 'p1' },
        publishedVersion: 1
      }
    }));

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(screen.getByTestId('lineup-slot-Q1-pg')).toBeTruthy();
    });

    fireEvent.doubleClick(screen.getByTestId('lineup-slot-Q1-pg'));

    await new Promise((resolve) => setTimeout(resolve, 900));

    await waitFor(() => {
      expect(scheduleServiceMocks.saveScheduledGameLineupDraftForApp).toHaveBeenCalledWith(
        expect.any(Object),
        auth.user,
        'basketball-5v5',
        expect.objectContaining({ lineups: {} })
      );
    });
  });

  it('displays exact RSVP status badges and highlights stale non-Going assignments while preserving manual edits', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        gamePlan: {
          formationId: 'basketball-5v5',
          lineups: {
            'Q1-pg': 'p1',
            'Q1-sg': 'p3'
          },
          publishedLineups: {},
          publishedVersion: 0
        }
      })],
      children: []
    });
    const previewPlayers = [
      { id: 'p3', name: 'Casey Out', number: '3', rsvpStatus: 'not_going' as const },
      { id: 'p4', name: 'Devon Silent', number: '4', rsvpStatus: 'not_responded' as const },
      { id: 'p1', name: 'Avery Going', number: '1', rsvpStatus: 'going' as const },
      { id: 'p5', name: 'Jamie Maybe', number: '5', rsvpStatus: 'maybe' as const },
      { id: 'p2', name: 'Blake Maybe', number: '2', rsvpStatus: 'maybe' as const }
    ];
    scheduleServiceMocks.loadAutoFilledLineupDraftPreviewForApp.mockResolvedValue({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: previewPlayers,
      goingPlayers: [previewPlayers[2]],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: {
          'Q1-pg': 'p1',
          'Q1-sg': 'p3'
        },
        publishedLineups: {},
        publishedVersion: 0
      }
    });
    scheduleServiceMocks.saveScheduledGameLineupDraftForApp.mockImplementation(async (_event, _user, _formationId, options) => ({
      formationId: 'basketball-5v5',
      formationName: 'Basketball 5v5',
      numPeriods: 4,
      positions: [],
      availablePlayers: previewPlayers,
      goingPlayers: [previewPlayers[2]],
      gamePlan: {
        formationId: 'basketball-5v5',
        lineups: options?.lineups || {},
        publishedLineups: {},
        publishedVersion: 0
      }
    }));

    scheduleServiceMocks.publishGamePlanForApp.mockImplementationOnce(async (event) => ({
      gamePlan: { ...event.gamePlan, publishedVersion: 1, publishedLineups: { ...event.gamePlan.lineups } }
    }));

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Lineup builder' }));

    await waitFor(() => {
      expect(screen.getByTestId('lineup-stale-warning')).toBeTruthy();
    });

    expect(screen.getByRole('button', { name: /#1 Avery Going\s+Going/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /#2 Blake Maybe\s+Maybe/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /#3 Casey Out\s+Can't go/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /#4 Devon Silent\s+No response/i })).toBeTruthy();
    expect(screen.queryByText('Roster')).toBeNull();

    expect(screen.getAllByRole('button', { name: /#\d (Avery|Jamie|Blake|Devon|Casey)/i })
      .map((button) => button.textContent?.match(/#\d/)?.[0]))
      .toEqual(['#1', '#5', '#2', '#4', '#3']);

    const warning = screen.getByTestId('lineup-stale-warning');
    const disclosure = warning.querySelector('details');
    expect(disclosure?.open).toBe(false);
    fireEvent.click(screen.getByText('View affected slots'));
    expect(disclosure?.open).toBe(true);
    expect(warning.textContent).toContain('#3 Casey Out');
    expect(warning.textContent).toContain('Q1 Shooting Guard');
    expect(warning.textContent).toContain("Can't go");
    expect(screen.getByTestId('lineup-slot-Q1-sg').getAttribute('data-stale-assignment')).toBe('true');
    expect(screen.getByTestId('lineup-slot-Q1-pg').getAttribute('data-stale-assignment')).toBeNull();

    fireEvent.doubleClick(screen.getByTestId('lineup-slot-Q1-sg'));
    expect(screen.queryByTestId('lineup-stale-warning')).toBeNull();
    expect(screen.getByTestId('lineup-slot-Q1-sg').getAttribute('data-stale-assignment')).toBeNull();

    // Coach can still intentionally assign a Maybe player manually without being blocked.
    fireEvent.click(screen.getByRole('button', { name: /#2 Blake Maybe/i }));
    fireEvent.click(screen.getByTestId('lineup-slot-Q1-sf'));

    await waitFor(() => {
      expect(screen.getByTestId('lineup-stale-warning').textContent).toContain('#2 Blake Maybe');
      expect(screen.getByTestId('lineup-slot-Q1-sf').getAttribute('data-stale-assignment')).toBe('true');
    });

    const lineups = { 'Q1-pg': 'p1', 'Q1-sf': 'p2' };
    await screen.findByText('Lineup draft autosaved.', {}, { timeout: 3000 });
    expect(scheduleServiceMocks.saveScheduledGameLineupDraftForApp).toHaveBeenCalledWith(
      expect.any(Object), auth.user, 'basketball-5v5', { lineups }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Publish lineup' }));
    await screen.findByText('Lineup published as v1. Team chat notified.');
    expect(scheduleServiceMocks.publishGamePlanForApp).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ gamePlan: expect.objectContaining({ lineups }) }),
      auth.user
    );
    expect(JSON.stringify(scheduleServiceMocks.publishGamePlanForApp.mock.calls[0][0].gamePlan)).not.toContain('rsvpStatus');
  });
});

describe('ScheduleEventDetail statsheet import', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'scrollTo', {
      value: vi.fn(),
      writable: true
    });
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:statsheet-preview'),
      writable: true
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      writable: true
    });
    liveGameReactionsServiceMocks.canUseLiveGameReactions.mockReturnValue(true);
    liveGameReactionsServiceMocks.getLiveGameReactionNotice.mockReturnValue(null);
    liveGameReactionsServiceMocks.subscribeToLiveGameReactions.mockReturnValue(vi.fn());
    liveGameChatServiceMocks.canUseLiveGameChat.mockReturnValue(true);
    liveGameChatServiceMocks.getLiveGameChatNotice.mockReturnValue(null);
    liveGameChatServiceMocks.subscribeToLiveGameChat.mockReturnValue(vi.fn());
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    {
      button: 'Take photo',
      source: 'camera',
      message: 'Camera permission was denied. Allow camera access to capture a statsheet.'
    },
    {
      button: 'Choose from library',
      source: 'photos',
      message: 'Photo permission was denied. Allow photo library access to choose a statsheet.'
    }
  ])('keeps $button permission recovery copy specific to statsheet import', async ({ button, source, message }) => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        canUpdateScore: true
      })],
      children: []
    });
    statsheetImportServiceMocks.acquireTrackStatsheetPhoto.mockRejectedValue({
      code: 'permission-denied',
      message: 'Permission denied'
    });

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));
    fireEvent.click(await screen.findByRole('button', { name: button }));

    await waitFor(() => {
      expect(statsheetImportServiceMocks.acquireTrackStatsheetPhoto).toHaveBeenCalledWith(source);
    });
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it('lets coaches correct home row fouls before applying a statsheet photo', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({
        isTeamStaff: true,
        isTeamAdmin: true,
        canUpdateScore: true,
        liveStatus: 'scheduled',
        rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'scheduled' }
      })],
      children: []
    });
    statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockResolvedValue({
      roster: [{ id: 'p1', name: 'Avery Smith', number: '12' }],
      config: { columns: ['PTS'] }
    });
    statsheetImportServiceMocks.analyzeTrackStatsheetPhoto.mockResolvedValue({
      homeRows: [{ number: '12', name: 'Avery Smith', fouls: 1, totalPoints: 10, include: true, mappedPlayerId: 'p1' }],
      visitorRows: [],
      homeScore: 10,
      awayScore: 8,
      shouldSwap: false,
      homeMatches: 1,
      visitorMatches: 0
    });
    statsheetImportServiceMocks.applyTrackStatsheetImportForApp.mockResolvedValue({
      requiresReplaceConfirmation: false,
      uploadedPhotoUrl: 'https://img.test/statsheet.png'
    });

    const rendered = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));

    await waitFor(() => {
      expect(screen.getByTestId('statsheet-import-panel')).toBeTruthy();
    });

    const fileInput = rendered.container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['sheet'], 'statsheet.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));

    const foulsInput = await screen.findByLabelText('Home player 1 fouls') as HTMLInputElement;
    fireEvent.change(foulsInput, { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to game' }));

    await waitFor(() => {
      expect(statsheetImportServiceMocks.applyTrackStatsheetImportForApp).toHaveBeenCalledWith(expect.objectContaining({
        homeRows: [expect.objectContaining({ mappedPlayerId: 'p1', fouls: 4, totalPoints: 10 })]
      }));
    });
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      rawReplayLifecycle: { type: 'game', status: 'completed', liveStatus: 'scheduled' }
    }));
    expect(await screen.findByRole('heading', { name: 'YouTube replay' })).toBeTruthy();
  });

  it('applies matched statsheet rows while leaving unmatched rows available for manual mapping', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true })],
      children: []
    });
    statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockResolvedValue({
      roster: [
        { id: 'p1', name: 'Avery Smith', number: '12' },
        { id: 'p2', name: 'Mia Diaz', number: '5' }
      ],
      config: { columns: ['PTS'] }
    });
    statsheetImportServiceMocks.analyzeTrackStatsheetPhoto.mockResolvedValue({
      homeRows: [
        { number: '12', name: 'Avery Smith', fouls: 1, totalPoints: 10, include: true, mappedPlayerId: 'p1' },
        { number: '55', name: 'Mystery Player', fouls: 2, totalPoints: 7, include: false, mappedPlayerId: '' }
      ],
      visitorRows: [],
      homeScore: 17,
      awayScore: 8,
      shouldSwap: false,
      homeMatches: 1,
      visitorMatches: 0
    });
    statsheetImportServiceMocks.applyTrackStatsheetImportForApp.mockResolvedValue({
      requiresReplaceConfirmation: false,
      uploadedPhotoUrl: 'https://img.test/statsheet.png'
    });

    const rendered = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));

    const fileInput = rendered.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['sheet'], 'statsheet.png', { type: 'image/png' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));

    const panel = await screen.findByTestId('statsheet-import-panel');
    await screen.findByLabelText('Home player 2 roster match');
    const includeInputs = within(panel).getAllByLabelText('Include') as HTMLInputElement[];
    expect(includeInputs[0].checked).toBe(true);
    expect(includeInputs[1].checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Apply to game' }));

    await waitFor(() => {
      expect(statsheetImportServiceMocks.applyTrackStatsheetImportForApp).toHaveBeenCalledWith(expect.objectContaining({
        homeRows: [
          expect.objectContaining({ name: 'Avery Smith', include: true, mappedPlayerId: 'p1' }),
          expect.objectContaining({ name: 'Mystery Player', include: false, mappedPlayerId: '' })
        ]
      }));
    });
  });

  it('lets coaches manually include and map a review-only statsheet row before applying', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true })],
      children: []
    });
    statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockResolvedValue({
      roster: [
        { id: 'p1', name: 'Avery Smith', number: '12' },
        { id: 'p2', name: 'Mia Diaz', number: '5' }
      ],
      config: { columns: ['PTS'] }
    });
    statsheetImportServiceMocks.analyzeTrackStatsheetPhoto.mockResolvedValue({
      homeRows: [
        { number: '12', name: 'Avery Smith', fouls: 1, totalPoints: 10, include: true, mappedPlayerId: 'p1' },
        { number: '55', name: 'Mystery Player', fouls: 2, totalPoints: 7, include: false, mappedPlayerId: '' }
      ],
      visitorRows: [],
      homeScore: 17,
      awayScore: 8,
      shouldSwap: false,
      homeMatches: 1,
      visitorMatches: 0
    });
    statsheetImportServiceMocks.applyTrackStatsheetImportForApp.mockResolvedValue({
      requiresReplaceConfirmation: false,
      uploadedPhotoUrl: 'https://img.test/statsheet.png'
    });

    const rendered = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));

    const fileInput = rendered.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['sheet'], 'statsheet.png', { type: 'image/png' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));

    const panel = await screen.findByTestId('statsheet-import-panel');
    await screen.findByLabelText('Home player 2 roster match');
    const includeInputs = within(panel).getAllByLabelText('Include') as HTMLInputElement[];
    fireEvent.click(includeInputs[1]);
    fireEvent.change(screen.getByLabelText('Home player 2 roster match'), { target: { value: 'p2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to game' }));

    await waitFor(() => {
      expect(statsheetImportServiceMocks.applyTrackStatsheetImportForApp).toHaveBeenCalledTimes(1);
    });
    expect(statsheetImportServiceMocks.applyTrackStatsheetImportForApp).toHaveBeenCalledWith(expect.objectContaining({
      homeRows: [
        expect.objectContaining({ name: 'Avery Smith', include: true, mappedPlayerId: 'p1' }),
        expect.objectContaining({ name: 'Mystery Player', include: true, mappedPlayerId: 'p2', totalPoints: 7, fouls: 2 })
      ]
    }));
  });

  it('stops retrying when replacement confirmation keeps being required', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: true, canUpdateScore: true })],
      children: []
    });
    statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockResolvedValue({
      roster: [{ id: 'p1', name: 'Avery Smith', number: '12' }],
      config: { columns: ['PTS'] }
    });
    statsheetImportServiceMocks.analyzeTrackStatsheetPhoto.mockResolvedValue({
      homeRows: [{ number: '12', name: 'Avery Smith', fouls: 1, totalPoints: 10, include: true, mappedPlayerId: 'p1' }],
      visitorRows: [],
      homeScore: 10,
      awayScore: 8,
      shouldSwap: false,
      homeMatches: 1,
      visitorMatches: 0
    });
    statsheetImportServiceMocks.applyTrackStatsheetImportForApp
      .mockResolvedValueOnce({ requiresReplaceConfirmation: true })
      .mockResolvedValueOnce({ requiresReplaceConfirmation: true });

    const rendered = renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Game' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));

    const fileInput = rendered.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['sheet'], 'statsheet.png', { type: 'image/png' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));
    await screen.findByLabelText('Home player 1 fouls');

    fireEvent.click(screen.getByRole('button', { name: 'Apply to game' }));

    await waitFor(() => {
      expect(statsheetImportServiceMocks.applyTrackStatsheetImportForApp).toHaveBeenCalledTimes(2);
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Replacement confirmation could not be completed. Please try again later.')).toBeTruthy();

    confirmSpy.mockRestore();
  });

  it('clears stale statsheet state and reloads context when switching games', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockImplementation(async (_user, { eventId }) => ({
      events: [eventId === 'game-2'
        ? buildEvent({
            eventKey: 'team-1::game-2::player-1::2026-06-05T18:00:00.000Z::game',
            id: 'game-2',
            opponent: 'Lions',
            homeScore: 21,
            awayScore: 19,
            isTeamStaff: true,
            canUpdateScore: true
          })
        : buildEvent({ isTeamStaff: true, canUpdateScore: true })],
      children: []
    }));
    statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockImplementation(async (_teamId, gameId) => ({
      roster: gameId === 'game-2'
        ? [{ id: 'p2', name: 'Jordan Lee', number: '7' }]
        : [{ id: 'p1', name: 'Avery Smith', number: '12' }],
      config: { columns: ['PTS'] }
    }));
    statsheetImportServiceMocks.analyzeTrackStatsheetPhoto.mockImplementation(async (_file, roster) => {
      if (roster[0]?.id === 'p2') {
        return {
          homeRows: [{ number: '7', name: 'Jordan Lee', fouls: 2, totalPoints: 14, include: true, mappedPlayerId: 'p2' }],
          visitorRows: [],
          homeScore: 21,
          awayScore: 19,
          shouldSwap: false,
          homeMatches: 1,
          visitorMatches: 0
        };
      }
      return {
        homeRows: [{ number: '12', name: 'Avery Smith', fouls: 1, totalPoints: 10, include: true, mappedPlayerId: 'p1' }],
        visitorRows: [],
        homeScore: 10,
        awayScore: 8,
        shouldSwap: false,
        homeMatches: 1,
        visitorMatches: 0
      };
    });

    const rendered = renderScheduleEventDetailWithRouteControls();

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Game' }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));

    await waitFor(() => {
      expect(screen.getByTestId('statsheet-import-panel')).toBeTruthy();
    });

    let fileInput = rendered.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['sheet-1'], 'statsheet-1.png', { type: 'image/png' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));

    await waitFor(() => {
      expect(screen.getByDisplayValue('Avery Smith')).toBeTruthy();
    });
    expect(screen.getByAltText('Statsheet preview')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Lions/ })).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.queryByDisplayValue('Avery Smith')).toBeNull();
    });
    expect(screen.queryByAltText('Statsheet preview')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Statsheet import' }));

    fileInput = rendered.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['sheet-2'], 'statsheet-2.png', { type: 'image/png' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));

    await waitFor(() => {
      expect(statsheetImportServiceMocks.loadTrackStatsheetContextForApp).toHaveBeenCalledWith('team-1', 'game-2');
    });
    await waitFor(() => {
      expect(screen.getByDisplayValue('Jordan Lee')).toBeTruthy();
    });
  });
});

describe('ScheduleEventDetail team stream link', () => {
  beforeEach(() => {
    teamDetailServiceMocks.loadTeamStreamUrl.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    setScheduleGameHubSectionImporterForTest();
    setScheduleGameDayServiceImporterForTest();
  });

  it('shows a Watch live link to the configured team stream on the game page', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent()],
      children: []
    });
    teamDetailServiceMocks.loadTeamStreamUrl.mockResolvedValue('https://www.youtube.com/channel/UC1234567890123456789012');

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add to Calendar' })).toBeTruthy();
    });
    const streamLink = await screen.findByRole('link', { name: 'Watch live' });
    expect(streamLink).toHaveAttribute('href', 'https://www.youtube.com/channel/UC1234567890123456789012');
    expect(streamLink).toHaveAttribute('target', '_blank');
    expect(teamDetailServiceMocks.loadTeamStreamUrl).toHaveBeenCalledWith('team-1');
  });

  it('shows the Watch live link in the parent view, not only for staff', async () => {
    const parentAuth: AuthState = {
      ...auth,
      user: { uid: 'parent-1', email: 'parent@example.com', displayName: 'Pat Parent' } as any,
      roles: [],
      isParent: true,
      isCoach: false
    };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isTeamStaff: false, canUpdateScore: false })],
      children: []
    });
    teamDetailServiceMocks.loadTeamStreamUrl.mockResolvedValue('https://www.youtube.com/channel/UC1234567890123456789012');

    renderScheduleEventDetail(parentAuth);

    const streamLink = await screen.findByRole('link', { name: 'Watch live' });
    expect(streamLink).toHaveAttribute('href', 'https://www.youtube.com/channel/UC1234567890123456789012');
  });

  it('shows no Watch live link when the team has no stream configured', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent()],
      children: []
    });
    teamDetailServiceMocks.loadTeamStreamUrl.mockResolvedValue(null);

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add to Calendar' })).toBeTruthy();
    });
    expect(screen.queryByRole('link', { name: 'Watch live' })).toBeNull();
  });

  it('shows no Watch live link for a cancelled game even when a stream is configured', async () => {
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
      events: [buildEvent({ isCancelled: true, status: 'cancelled' })],
      children: []
    });
    teamDetailServiceMocks.loadTeamStreamUrl.mockResolvedValue('https://www.youtube.com/channel/UC1234567890123456789012');

    renderScheduleEventDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add to Calendar' })).toBeTruthy();
    });
    expect(screen.queryByRole('link', { name: 'Watch live' })).toBeNull();
  });
});

describe('ScheduleEventDetail Live Score refresh reconciliation', () => {
  beforeEach(() => {
    for (const mock of [
      scheduleServiceMocks.loadParentScheduleEventDetail,
      scheduleServiceMocks.resolveCachedParentScheduleEvents,
      scheduleServiceMocks.updateGameScore,
      scheduleServiceMocks.publishLiveScoreUpdateEvent,
      scheduleServiceMocks.completeGameWrapupForApp,
      statsheetImportServiceMocks.applyTrackStatsheetImportForApp,
      scheduleServiceMocks.saveGameSummaryDraftForApp
    ]) {
      mock.mockReset();
    }
    scheduleServiceMocks.updateLiveGameClockState.mockReset();
    scheduleServiceMocks.cancelScheduledGameForApp.mockReset();
    scheduleHubMocks.buildGameHubDestinations.mockClear();
    scheduleHubMocks.buildGameHubDestinations.mockReturnValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function liveScoreGame(awayScore: number, overrides: Record<string, unknown> = {}) {
    const lifecycle = { type: 'game', status: 'live', liveStatus: 'live' };
    return buildEvent({ ...lifecycle, rawReplayLifecycle: lifecycle, date: new Date(), canUpdateScore: true, homeScore: 3, awayScore, ...overrides });
  }

  function deferCachedScoreRefresh(awayScore: number) {
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValueOnce([liveScoreGame(awayScore, { isTeamAdmin: true, postGameNotes: 'Old note' })]);
    const detail = { events: [liveScoreGame(awayScore, { isTeamAdmin: true, location: 'Refreshed court' })], children: [] };
    let resolveDetail!: (result: typeof detail) => void;
    let rejectDetail!: (error: Error) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(new Promise<typeof detail>((resolve, reject) => {
      resolveDetail = resolve;
      rejectDetail = reject;
    }));
    return { detail, resolveDetail, rejectDetail };
  }

  it.each([false, true])('retains a paused OT3 anchor and raw live through a pending refresh (read first: %s)', async (readFirst) => {
    const rawReplayLifecycle = { type: 'game', liveStatus: 'live' };
    const active = liveScoreGame(1, { status: undefined, rawReplayLifecycle, liveClockMs: 0, liveClockRunning: true, liveClockPeriod: 'OT3', liveClockUpdatedAt: new Date() });
    const incoming = { ...active, status: 'scheduled', liveStatus: 'scheduled', rawReplayLifecycle: { type: 'game', status: 'scheduled' }, location: 'Refreshed court' };
    const sibling = { ...incoming, childId: 'player-2', childName: 'Second player', eventKey: 'second-child' };
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValueOnce([active]);
    let release!: (value: { events: typeof active[]; children: [] }) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    let save!: (value: object) => void;
    scheduleServiceMocks.updateLiveGameClockState.mockReturnValueOnce(new Promise((resolve) => { save = resolve; }));
    scheduleServiceMocks.loadHomeScoringPlayers.mockResolvedValue([]);
    renderScheduleEventDetailWithRouteControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause clock' }));
    await waitFor(() => expect(save).toBeTypeOf('function'));
    const settleRead = () => act(async () => release({ events: [incoming, sibling], children: [] }));
    if (readFirst) await settleRead();
    const anchor = new Date();
    await act(async () => save({ liveClockMs: 0, liveClockRunning: false, liveClockPeriod: 'OT3', liveClockUpdatedAt: anchor, period: 'OT3', notes: 'Not part of the clock' }));
    if (!readFirst) await settleRead();
    const expected = {
      liveClockMs: 0, liveClockRunning: false, liveClockPeriod: 'OT3', liveClockUpdatedAt: anchor, period: 'OT3',
      location: 'Refreshed court', liveStatus: 'live', rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' }
    };
    expect(screen.getByText('Live now', { exact: true })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start clock' })).toBeEnabled();
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject(expected);
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).not.toHaveProperty('notes', 'Not part of the clock');
    fireEvent.click(screen.getByRole('button', { name: 'Second player' }));
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject(expected);
  });

  it.each(['confirmed', 'denied'] as const)('reconciles a %s cancellation across both children without protecting unrelated fields', async (outcome) => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(1);
    const first = detail.events[0];
    const incoming = { ...first, status: 'scheduled', liveStatus: 'scheduled', rawReplayLifecycle: { type: 'game', status: 'scheduled' }, homeScore: 8, liveClockMs: 7000 };
    const sibling = { ...incoming, childId: 'player-2', childName: 'Second player', eventKey: 'second-child' };
    if (outcome === 'confirmed') {
      scheduleServiceMocks.cancelScheduledGameForApp.mockResolvedValueOnce({ notificationError: 'Chat offline' });
    } else {
      scheduleServiceMocks.cancelScheduledGameForApp.mockRejectedValueOnce(new Error('Denied cancellation'));
    }
    renderScheduleEventDetailWithRouteControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel game' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirm cancel game' })).getByRole('button', { name: 'Cancel game' }));
    await screen.findByText(outcome === 'confirmed' ? /Game cancelled, but team chat notification failed: Chat offline/ : 'Denied cancellation');
    await act(async () => resolveDetail({ ...detail, events: [incoming, sibling] }));
    const expected = outcome === 'confirmed'
      ? { status: 'cancelled', liveStatus: 'cancelled', isCancelled: true, availabilityLocked: true, rawReplayLifecycle: { type: 'game', status: 'cancelled', liveStatus: 'cancelled' } }
      : { status: 'scheduled', isCancelled: false, availabilityLocked: false, rawReplayLifecycle: incoming.rawReplayLifecycle };
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject({ ...expected, homeScore: 8, liveClockMs: 7000 });
    fireEvent.click(screen.getByRole('button', { name: 'Second player' }));
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject(expected);
    if (outcome === 'confirmed') expect(screen.queryByRole('button', { name: 'Cancel game' })).not.toBeInTheDocument();
  });

  it.each((['raw Final', 'display Final', 'raw deletion', 'removed'] as const).flatMap((terminal) => [false, true].map((confirmFirst) => ({ terminal, confirmFirst }))))('does not let Start override $terminal (confirmation first: $confirmFirst)', async ({ terminal, confirmFirst }) => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(1);
    const rawReplayLifecycle = terminal === 'raw Final' ? { type: 'game', liveStatus: ' Final ' }
      : terminal === 'raw deletion' ? { type: 'game', status: 'deleted' }
      : { type: 'game', status: 'scheduled' };
    const incoming = { ...detail.events[0], status: 'scheduled', liveStatus: terminal === 'display Final' ? 'final' : 'scheduled', rawReplayLifecycle, liveClockMs: 3000 };
    let settle!: (value: object) => void;
    scheduleServiceMocks.updateLiveGameClockState.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
    renderScheduleEventDetailWithRouteControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Start clock' }));
    await waitFor(() => expect(scheduleServiceMocks.updateLiveGameClockState).toHaveBeenCalled());
    await act(async () => {
      const confirm = () => settle({ liveStatus: 'live', liveClockMs: 0, liveClockRunning: true });
      if (confirmFirst) confirm();
      resolveDetail({ ...detail, events: terminal === 'removed' ? [] : [incoming] });
      if (!confirmFirst) confirm();
    });
    if (terminal === 'removed') {
      expect(screen.getByText('This event is not available for your account.')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Pause clock' })).toBeNull();
    } else {
      expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject({
        liveStatus: incoming.liveStatus, liveClockMs: 3000, rawReplayLifecycle
      });
      if (terminal.endsWith('Final')) expect(screen.getByText('Final', { exact: true })).toBeVisible();
    }
  });

  it('retires a saved-game scope on explicit source change and does not warm it with the generic cache', async () => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(1);
    const source = 'teams/another-team/games/other-game';
    let resolveShared!: (value: typeof detail) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(new Promise((resolve) => { resolveShared = resolve; }));
    let settle!: (value: object) => void;
    scheduleServiceMocks.updateLiveGameClockState.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
    function SourceHarness() {
      const navigate = useNavigate();
      return <>
        <button onClick={() => navigate(`/schedule/team-1/game-1?section=game&sharedGamePath=${encodeURIComponent(source)}`)}>Change game source</button>
        <ScheduleEventDetail auth={auth} />
      </>;
    }
    render(<MemoryRouter initialEntries={['/schedule/team-1/game-1?section=game']}>
      <Routes><Route path="/schedule/:teamId/:eventId" element={<SourceHarness />} /></Routes>
    </MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Start clock' }));
    await waitFor(() => expect(scheduleServiceMocks.updateLiveGameClockState).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Change game source' }));
    expect(screen.queryByText('Main Gym', { exact: true })).toBeNull();
    expect(screen.queryByTestId('live-game-clock-panel')).toBeNull();
    expect(scheduleServiceMocks.resolveCachedParentScheduleEvents).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.loadParentScheduleEventDetail).toHaveBeenLastCalledWith(auth.user, { teamId: 'team-1', eventId: 'game-1', sharedGamePath: source });
    await act(async () => {
      settle({ liveStatus: 'live', liveClockMs: 999, liveClockRunning: true });
      resolveDetail(detail);
      resolveShared({ ...detail, events: [{ ...detail.events[0], location: 'Shared court', liveClockMs: 3, liveClockRunning: false }] });
    });
    expect((await screen.findAllByText('Shared court', { exact: true })).length).toBeGreaterThan(0);
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject({ liveClockMs: 3, liveClockRunning: false });
    expect(screen.queryByText('Clock running.')).toBeNull();
  });

  it.each(['committed', 'no transition', 'post failed'] as const)('merges a score and %s publication without taking clock ownership', async (outcome) => {
    const lifecycle = { type: 'game', status: 'scheduled', liveStatus: 'scheduled' };
    const game = liveScoreGame(1, { ...lifecycle, rawReplayLifecycle: lifecycle, liveClockMs: 0 });
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValueOnce([game]);
    let finish!: (result: { events: typeof game[]; children: [] }) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    scheduleServiceMocks.updateGameScore.mockImplementation(async (_team, _game, score) => score);
    if (outcome === 'post failed') scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValueOnce(new Error('Publication refused'));
    else scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValueOnce(outcome === 'committed' ? { committedLifecycle: { liveStatus: 'live' } } : {});
    renderScheduleEventDetailWithRouteControls();
    const editor = within(await screen.findByTestId('live-score-editor'));
    fireEvent.click(editor.getByRole('button', { name: 'Away score up' }));
    await editor.findByText(/^Score autosaved/, {}, { timeout: 2000 });
    await act(async () => finish({ events: [{ ...game, liveClockMs: 5650, liveClockRunning: false }], children: [] }));
    const liveStatus = outcome === 'committed' ? 'live' : 'scheduled';
    expect(scheduleHubMocks.buildGameHubDestinations.mock.lastCall?.[0]).toMatchObject({
      homeScore: 3, awayScore: 2, liveStatus, liveClockMs: 5650, liveClockRunning: false,
      rawReplayLifecycle: { ...lifecycle, liveStatus }
    });
  });

  function expectHubScore(score: string) {
    expect(screen.getByText(score, { selector: 'div.text-2xl.tabular-nums' })).toBeInTheDocument();
  }

  async function saveAwayScore(direction: 'up' | 'down') {
    const tray = within(await screen.findByTestId('mobile-live-score-tray'));
    fireEvent.click(tray.getByRole('button', { name: `Sticky away score ${direction}` }));
    const editor = within(screen.getByTestId('live-score-editor'));
    await editor.findByText('Score autosaved.', {}, { timeout: 2000 });
    return editor;
  }

  async function startCompletion(flow: 'wrap-up' | 'import', container: HTMLElement) {
    if (flow === 'wrap-up') {
      scheduleServiceMocks.updateGameScore.mockResolvedValue({ homeScore: 0, awayScore: 3 });
      fireEvent.click(await screen.findByRole('button', { name: 'Post-game wrap-up' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Generate AI summary' }));
      fireEvent.change(screen.getByLabelText('Post-game notes'), { target: { value: '' } });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Complete wrap-up' })));
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:statsheet-preview');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      statsheetImportServiceMocks.loadTrackStatsheetContextForApp.mockResolvedValue({
        roster: [{ id: 'p1', number: '12' }], config: { columns: ['PTS'] }
      });
      statsheetImportServiceMocks.analyzeTrackStatsheetPhoto.mockResolvedValue({
        homeRows: [{ number: '12', totalPoints: 0, include: true, mappedPlayerId: 'p1' }],
        visitorRows: [], homeScore: 0, awayScore: 3, shouldSwap: false, homeMatches: 1, visitorMatches: 0
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Statsheet import' }));
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [new File(['sheet'], 'statsheet.png', { type: 'image/png' })] }
      });
      fireEvent.click(screen.getByRole('button', { name: 'Analyze photo' }));
      await screen.findByText('Analysis complete. Review and adjust before applying.');
      for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: 'Final home score down' }));
      for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: 'Final away score up' }));
      fireEvent.click(screen.getByRole('button', { name: 'Apply to game' }));
    }
  }

  const completionCases = [
    ['wrap-up', 'completed', 'Wrap-up saved without AI summary.', false],
    ['import', 'scheduled', 'Stats applied to the game.', true],
    ['import', 'scheduled', 'Stats applied to the game.', false]
  ] as const;

  it.each(completionCases)('keeps confirmed %s score and %s lifecycle across both child rows after %s (photo: %s)', async (flow, liveStatus, success, withPhoto) => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(1);
    const photo = 'https://img.test/sheet.png';
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValueOnce(undefined);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    statsheetImportServiceMocks.applyTrackStatsheetImportForApp.mockResolvedValueOnce({
      requiresReplaceConfirmation: false, uploadedPhotoUrl: withPhoto ? photo : null
    });
    const rawReplayLifecycle = { type: 'game', status: 'scheduled', liveStatus: 'live' };
    const incoming = {
      ...detail.events[0], homeScore: 9, status: 'scheduled', rawReplayLifecycle, postGameNotes: 'Old note',
      summary: 'Refreshed summary', statSheetPhotoUrl: 'https://img.test/previous-sheet.png'
    };
    const second = { ...incoming, childId: 'player-2', childName: 'Player 2', eventKey: 'second-child', rawReplayLifecycle: undefined };
    const otherTeam = { ...incoming, teamId: 'another-team', childId: 'player-3', childName: 'Player 3', eventKey: 'other-child' };
    let hydrate!: (result: typeof detail) => void;
    scheduleServiceMocks.hydrateParentScheduleEventOptionalDetails.mockReturnValueOnce(new Promise((resolve) => { hydrate = resolve; }));
    const { container } = renderScheduleEventDetailWithRouteControls();
    await startCompletion(flow, container);
    await screen.findByText(success);
    expectHubScore('0-3');

    await act(async () => resolveDetail({ ...detail, events: [incoming, second, otherTeam] }));
    expect(screen.getAllByText('Refreshed court').length).toBeGreaterThan(0);
    const expectCompleted = (raw: object, existingChild = true) => {
      expectHubScore('0-3');
      expect(screen.getAllByText('Final', { exact: true }).length).toBeGreaterThan(0);
      expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
        homeScore: 0, awayScore: 3, status: 'completed', liveStatus,
        rawReplayLifecycle: { ...raw, status: 'completed', liveStatus },
        summary: 'Refreshed summary',
        ...(flow === 'wrap-up'
          ? { postGameNotes: existingChild ? '' : incoming.postGameNotes }
          : { statSheetPhotoUrl: existingChild && withPhoto ? photo : incoming.statSheetPhotoUrl })
      }));
    };
    expectCompleted({ type: 'game' });
    const rideshareSummary = { offerCount: 1, seatsLeft: 2, requests: 0, pending: 0, confirmed: 0, isFull: false };
    await act(async () => hydrate({ ...detail, events: [{ ...incoming, rideshareSummary }, second, otherTeam] }));
    expectCompleted({ type: 'game' });
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({ rideshareSummary }));
    if (flow === 'wrap-up') expect(screen.getByText(success)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Player 2' }));
    expectCompleted({}, false);
    fireEvent.click(screen.getByRole('button', { name: 'Player 3' }));
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      teamId: 'another-team', homeScore: 9, status: 'scheduled', rawReplayLifecycle
    }));
    expect(incoming).toMatchObject({ homeScore: 9, status: 'scheduled', rawReplayLifecycle: { liveStatus: 'live' } });
  });

  it('keeps the newest score after wrap-up, then accepts a lower reopened score from a fresh read', async () => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(1);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValueOnce(undefined);
    const freshLifecycle = { type: 'game', status: 'scheduled', liveStatus: 'scheduled' };
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValueOnce({
      events: [liveScoreGame(1, { ...freshLifecycle, rawReplayLifecycle: freshLifecycle })], children: []
    });
    scheduleServiceMocks.saveGameSummaryDraftForApp.mockResolvedValueOnce({ summary: 'Reviewed' });
    const { container } = renderScheduleEventDetailWithRouteControls();
    await startCompletion('wrap-up', container);
    await screen.findByText('Wrap-up saved without AI summary.');
    const editor = within(screen.getByTestId('live-score-editor'));
    expect(editor.getByText('0-3')).toBeInTheDocument();
    scheduleServiceMocks.updateGameScore.mockImplementation(async (_team, _game, score) => score);
    fireEvent.click(editor.getByRole('button', { name: 'Away score up' }));
    await editor.findByText('Score autosaved.');
    expect(scheduleServiceMocks.updateGameScore).toHaveBeenLastCalledWith('team-1', 'game-1', { homeScore: 0, awayScore: 4 }, auth.user);

    await act(async () => resolveDetail(detail));
    expectHubScore('0-4');
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      rawReplayLifecycle: { type: 'game', status: 'completed', liveStatus: 'completed' }
    }));
    fireEvent.change(screen.getByLabelText('Summary draft'), { target: { value: 'Reviewed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review and save summary' }));
    expect(await editor.findByText('3-1')).toBeInTheDocument();
    expect(screen.queryByText('Final', { exact: true })).not.toBeInTheDocument();
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'scheduled', liveStatus: 'scheduled', rawReplayLifecycle: freshLifecycle
    }));
  });

  it.each([
    ['wrap-up', 'failed'], ['import', 'failed'], ['import', 'declined'],
    ['wrap-up', 'pending'], ['import', 'pending']
  ] as const)('accepts refreshed values when %s is %s', async (flow, outcome) => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(1);
    const completion = flow === 'wrap-up'
      ? scheduleServiceMocks.completeGameWrapupForApp
      : statsheetImportServiceMocks.applyTrackStatsheetImportForApp;
    const failure = 'Completion unavailable';
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let finish!: (value: unknown) => void;
    if (outcome === 'failed') completion.mockRejectedValueOnce(new Error(failure));
    if (outcome === 'declined') completion.mockResolvedValueOnce({ requiresReplaceConfirmation: true });
    if (outcome === 'pending') completion.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    const { container } = renderScheduleEventDetailWithRouteControls();
    await startCompletion(flow, container);
    await waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
    if (outcome === 'failed') expect(await screen.findByText(failure)).toBeInTheDocument();
    if (outcome === 'declined') expect(confirm).toHaveBeenCalledOnce();

    await act(async () => resolveDetail({ ...detail, events: [{ ...detail.events[0], homeScore: 9, status: 'scheduled', liveStatus: 'scheduled' }] }));
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      homeScore: 9, awayScore: 1, status: 'scheduled', liveStatus: 'scheduled'
    }));
    expect(screen.queryByText('Final', { exact: true })).not.toBeInTheDocument();
    if (outcome === 'pending') {
      await act(async () => finish({ requiresReplaceConfirmation: false }));
      expectHubScore('0-3');
      expect(screen.getAllByText('Final', { exact: true }).length).toBeGreaterThan(0);
    }
  });

  it.each(['not found', 'read failure', 'cancelled', 'downgraded'] as const)('reconciles a completion against a %s refresh', async (outcome) => {
    const { detail, resolveDetail, rejectDetail } = deferCachedScoreRefresh(1);
    scheduleServiceMocks.completeGameWrapupForApp.mockResolvedValueOnce(undefined);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    const { container } = renderScheduleEventDetailWithRouteControls();
    await startCompletion('wrap-up', container);
    await screen.findByText('Wrap-up saved without AI summary.');

    if (outcome === 'read failure') {
      await act(async () => rejectDetail(new Error('Detail unavailable')));
      expectHubScore('0-3');
      return;
    }
    const incoming = {
      ...detail.events[0], homeScore: 9, postGameNotes: 'Refreshed note',
      ...(outcome === 'cancelled' ? { isCancelled: true, status: 'cancelled', liveStatus: 'cancelled' } : {}),
      ...(outcome === 'downgraded' ? { isTeamAdmin: false, isTeamStaff: false, canUpdateScore: false } : {})
    };
    await act(async () => resolveDetail({ ...detail, events: outcome === 'not found' ? [] : [incoming] }));
    expect(screen.queryByRole('button', { name: 'Post-game wrap-up' })).not.toBeInTheDocument();
    if (outcome === 'not found') {
      expect(screen.getByText('This event is not available for your account.')).toBeInTheDocument();
    } else if (outcome === 'cancelled') {
      expect(screen.getAllByText('Cancelled', { exact: true }).length).toBeGreaterThan(0);
      expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
        homeScore: 9, awayScore: 1, status: 'cancelled', liveStatus: 'cancelled'
      }));
    } else {
      expectHubScore('0-3');
      expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
        canUpdateScore: false, isTeamAdmin: false, postGameNotes: 'Refreshed note'
      }));
    }
  });

  it.each([
    ['wrap-up', 'success'], ['wrap-up', 'failure'], ['import', 'success'], ['import', 'failure']
  ] as const)('ignores late %s %s after switching accounts and back to the same game', async (flow, outcome) => {
    const { detail, resolveDetail, rejectDetail } = deferCachedScoreRefresh(1);
    const completion = flow === 'wrap-up'
      ? scheduleServiceMocks.completeGameWrapupForApp
      : statsheetImportServiceMocks.applyTrackStatsheetImportForApp;
    let finish!: (value: unknown) => void;
    let fail!: (error: Error) => void;
    completion.mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    scheduleServiceMocks.loadParentScheduleEventDetail
      .mockResolvedValueOnce({ ...detail, events: [liveScoreGame(6)] })
      .mockResolvedValueOnce({ ...detail, events: [liveScoreGame(7)] });
    const route = (identity: AuthState) => (
      <MemoryRouter initialEntries={['/schedule/team-1/game-1?childId=player-1&section=game']}>
        <Routes>
          <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={identity} />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(route(auth));
    await startCompletion(flow, view.container);
    await waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
    view.rerender(route({ ...auth, user: { ...auth.user!, uid: 'another-account' } }));
    await waitFor(() => expectHubScore('3-6'));
    view.rerender(route(auth));
    await waitFor(() => expectHubScore('3-7'));

    await act(async () => {
      if (outcome === 'success') {
        finish({ requiresReplaceConfirmation: false });
        rejectDetail(new Error('Old read failed'));
      } else {
        fail(new Error('Old save failed'));
        resolveDetail(detail);
      }
    });
    expectHubScore('3-7');
    expect(screen.queryByText(/Old read failed|Old save failed|Stats applied to the game|Wrap-up saved/)).not.toBeInTheDocument();
    expect(screen.queryByText('Final', { exact: true })).not.toBeInTheDocument();
  });

  describe('autosave publishing eligibility', () => {
    it.each([
      ['final', '  FiNaL  ', 'live', 0, false],
      ['completed', 'live', ' CoMpLeTeD ', 0, false],
      ['stale', 'live', 'live', 1, false],
      ['at cutoff', 'live', 'live', 0, true],
      ['late closure', 'live', 'live', 0, true],
      ['publish failure', 'live', 'live', 0, true]
    ] as const)('saves the correction on a %s feed', async (scenario, status, liveStatus, offset, posts) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
      const date = new Date(now - 72 * 60 * 60 * 1000 - offset);
      scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValue({
        events: [liveScoreGame(2, { date, status, liveStatus })],
        children: []
      });
      scheduleServiceMocks.updateGameScore.mockImplementation(async (_team, _game, score) => score);
      scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({ committedLifecycle: { liveStatus: 'live' } });
      if (scenario === 'late closure') {
        scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValueOnce(new LiveScorePublishingClosedError('stale'));
      } else if (scenario === 'publish failure') {
        scheduleServiceMocks.publishLiveScoreUpdateEvent.mockRejectedValueOnce(new Error('Live feed unavailable'));
      }
      try {
        renderScheduleEventDetailWithRouteControls();
        const editor = within(await screen.findByTestId('live-score-editor'));
        fireEvent.click(editor.getByRole('button', { name: 'Away score up' }));
        expect(editor.queryByRole('button', { name: 'Save score' })).toBeNull();
        const saved = 'Score autosaved';
        const confirmation = scenario === 'at cutoff'
          ? `${saved} and posted to live play-by-play.`
          : scenario === 'publish failure' ? `${saved}. Live play-by-play post failed.` : `${saved}.`;
        await editor.findByText(confirmation, {}, { timeout: 2000 });
        expectHubScore('3-3');
        expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledExactlyOnceWith('team-1', 'game-1', { homeScore: 3, awayScore: 3 }, auth.user);
        expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(posts ? 1 : 0);
        if (posts) expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledWith(
          'team-1', 'game-1', { homeScore: 3, awayScore: 3 }, auth.user, { homeScore: 3, awayScore: 2 }, expect.any(Function)
        );
        if (scenario !== 'publish failure') {
          expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('posting failed'), expect.anything());
        }
      } finally {
        clock.mockRestore();
        warn.mockRestore();
      }
    });
  });

  it.each([
    { label: 'increase', initial: 0, saves: [{ direction: 'up', score: 1 }] },
    { label: 'downward correction', initial: 2, saves: [{ direction: 'down', score: 1 }] },
    { label: 'consecutive saves', initial: 0, saves: [{ direction: 'up', score: 1 }, { direction: 'up', score: 2 }] }
  ] as const)('keeps confirmed Live Scores when an older detail read resolves ($label)', async ({ initial, saves }) => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(initial);
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    renderScheduleEventDetailWithRouteControls();

    for (const { direction, score } of saves) {
      scheduleServiceMocks.updateGameScore.mockResolvedValueOnce({ homeScore: 3, awayScore: score });
      const editor = await saveAwayScore(direction);
      expectHubScore(`3-${score}`);
      expect(editor.getByText(`3-${score}`)).toBeInTheDocument();
    }

    const lifecycle = { type: 'game', status: 'completed', liveStatus: 'scheduled' };
    await act(async () => resolveDetail({
      ...detail,
      events: [{ ...detail.events[0], ...lifecycle, rawReplayLifecycle: lifecycle }]
    }));
    expect(scheduleHubMocks.buildGameHubDestinations).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'completed', liveStatus: 'scheduled', rawReplayLifecycle: lifecycle
    }));
    expect(screen.getAllByText('Refreshed court').length).toBeGreaterThan(0);
    const latest = `3-${saves[saves.length - 1].score}`;
    expectHubScore(latest);
    expect(within(screen.getByTestId('live-score-editor')).getByText(latest)).toBeInTheDocument();
    expect(detail.events[0].awayScore).toBe(initial);
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(saves.length);
  });

  it('accepts a lower score from a fresh read and does not carry a saved score to another game', async () => {
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue([]);
    scheduleServiceMocks.loadParentScheduleEventDetail
      .mockResolvedValueOnce({ events: [liveScoreGame(2, { isTeamAdmin: true })], children: [] })
      .mockResolvedValueOnce({ events: [liveScoreGame(1, { isTeamAdmin: true })], children: [] })
      .mockResolvedValueOnce({ events: [liveScoreGame(0, { id: 'game-2', eventKey: 'game-2:player-1' })], children: [] });
    scheduleServiceMocks.updateGameScore.mockResolvedValueOnce({ homeScore: 3, awayScore: 3 });
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValue({});
    scheduleServiceMocks.saveGameSummaryDraftForApp.mockResolvedValueOnce({ summary: 'Reviewed' });
    renderScheduleEventDetailWithRouteControls();

    await saveAwayScore('up');
    expectHubScore('3-3');
    fireEvent.click(screen.getByRole('button', { name: 'Post-game wrap-up' }));
    fireEvent.change(await screen.findByLabelText('Summary draft'), { target: { value: 'Reviewed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review and save summary' }));
    await waitFor(() => expectHubScore('3-1'));
    expect(await within(screen.getByTestId('live-score-editor')).findByText('3-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));
    await waitFor(() => expectHubScore('3-0'));
    expect(await within(await screen.findByTestId('live-score-editor')).findByText('3-0')).toBeInTheDocument();
  });

  it('finishes publishing the score to the original game after leaving the game hub', async () => {
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue([]);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValueOnce({
      events: [liveScoreGame(1)], children: []
    });
    let finish!: (score: { homeScore: number; awayScore: number }) => void;
    scheduleServiceMocks.updateGameScore.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    scheduleServiceMocks.publishLiveScoreUpdateEvent.mockResolvedValueOnce({});
    const view = renderScheduleEventDetailWithRouteControls();
    const editor = within(await screen.findByTestId('live-score-editor'));
    fireEvent.click(editor.getByRole('button', { name: 'Away score up' }));
    await waitFor(() => expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(1), { timeout: 2000 });
    view.unmount();
    await act(async () => finish({ homeScore: 3, awayScore: 2 }));
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).toHaveBeenCalledTimes(1);
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent.mock.calls[0]?.slice(0, 5)).toEqual([
      'team-1', 'game-1', { homeScore: 3, awayScore: 2 }, auth.user, { homeScore: 3, awayScore: 1 }
    ]);
  });

  it.each(['different account', 'same account after signing in again'])(
    'does not publish a pending autosave for a retired session (%s)', async (scenario) => {
      scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValue([]);
      scheduleServiceMocks.loadParentScheduleEventDetail
        .mockResolvedValueOnce({ events: [liveScoreGame(1)], children: [] })
        .mockResolvedValueOnce({ events: [liveScoreGame(7)], children: [] });
      let finish!: (score: { homeScore: number; awayScore: number }) => void;
      scheduleServiceMocks.updateGameScore.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const route = (identity: AuthState) => (
        <MemoryRouter initialEntries={['/schedule/team-1/game-1?childId=player-1&section=game']}>
          <Routes>
            <Route path="/schedule/:teamId/:eventId" element={<ScheduleEventDetail auth={identity} />} />
          </Routes>
        </MemoryRouter>
      );
      const view = render(route(auth));
      const editor = within(await screen.findByTestId('live-score-editor'));
      fireEvent.click(editor.getByRole('button', { name: 'Away score up' }));
      await waitFor(() => expect(scheduleServiceMocks.updateGameScore).toHaveBeenCalledTimes(1), { timeout: 2000 });
      scoreSession.generation += 1;
      if (scenario === 'different account') {
        view.rerender(route({ ...auth, user: { ...auth.user!, uid: 'another-account' } }));
        await waitFor(() => expectHubScore('3-7'));
      }
      await act(async () => finish({ homeScore: 3, awayScore: 2 }));
      expectHubScore(scenario === 'different account' ? '3-7' : '3-1');
      expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).not.toHaveBeenCalled();
    });

  it('does not protect a draft or failed Live Score save from a pending refresh', async () => {
    const { detail, resolveDetail } = deferCachedScoreRefresh(0);
    scheduleServiceMocks.updateGameScore.mockRejectedValueOnce(new Error('Score service unavailable'));
    renderScheduleEventDetailWithRouteControls();

    const editor = within(await screen.findByTestId('live-score-editor'));
    fireEvent.click(editor.getByRole('button', { name: 'Away score up' }));
    expect(editor.getByText('3-1')).toBeInTheDocument();
    expectHubScore('3-0');
    expect(scheduleServiceMocks.updateGameScore).not.toHaveBeenCalled();

    await editor.findByText('Score service unavailable');
    expectHubScore('3-0');

    await act(async () => resolveDetail({ ...detail, events: [liveScoreGame(2)] }));
    expectHubScore('3-2');
    expect(editor.getByText('3-2')).toBeInTheDocument();
    expect(scheduleServiceMocks.publishLiveScoreUpdateEvent).not.toHaveBeenCalled();
  });
});

describe('Game Hub share ownership during detail transitions', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    clearScheduleEventDetailHandoffForTest();
  });

  it.each(['route', 'child'] as const)('blocks sharing on the old row in the first %s commit', async (change) => {
    const first = buildEvent({ isTeamStaff: false });
    const child = buildEvent({ isTeamStaff: false, eventKey: 'second-child', childId: 'player-2', location: 'Child Court' });
    const next = buildEvent({ isTeamStaff: false, eventKey: 'next-game', id: 'game-2', location: 'Next Court' });
    scheduleServiceMocks.resolveCachedParentScheduleEvents.mockReturnValueOnce([first, child]);
    scheduleServiceMocks.loadParentScheduleEventDetail.mockResolvedValueOnce({ events: [first, child] });
    let resolveNext!: (result: { events: typeof next[] }) => void;
    scheduleServiceMocks.loadParentScheduleEventDetail.mockReturnValueOnce(new Promise((resolve) => { resolveNext = resolve; }));
    const actual = await vi.importActual<typeof import('../lib/publicActions')>('../lib/publicActions');
    const builders = await vi.importActual<typeof import('../lib/scheduleHub')>('../lib/scheduleHub');
    scheduleHubMocks.buildGameHubDestinations.mockImplementation(builders.buildGameHubDestinations);
    publicActionMocks.sharePublicUrl.mockImplementation(actual.sharePublicUrl);
    let rejectOld!: (error: Error) => void;
    const share = vi.fn().mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject; })).mockResolvedValue(undefined);
    const writeText = vi.fn();
    vi.spyOn(globalThis, 'navigator', 'get').mockReturnValue({ share, clipboard: { writeText } } as unknown as Navigator);

    const target = change === 'route' ? '/schedule/team-1/game-2?section=game' : '/schedule/team-1/game-1?section=game&childId=player-2';
    let oldRowWasVisible = false;
    function TransitionProbe() {
      const location = useLocation();
      const navigate = useNavigate();
      useLayoutEffect(() => {
        if (location.pathname + location.search !== target) return;
        oldRowWasVisible = screen.queryAllByText('Main Gym').length > 0;
        screen.queryByRole('button', { name: 'Share match report' })?.click();
      }, [location]);
      return <button type="button" onClick={() => navigate(target)}>Switch scope</button>;
    }
    render(<MemoryRouter initialEntries={['/schedule/team-1/game-1?section=game&childId=player-1']}>
      <Routes><Route path="/schedule/:teamId/:eventId" element={<>
        <ScheduleEventDetail auth={auth} />
        <TransitionProbe />
      </>} /></Routes>
    </MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Share match report' }));
    fireEvent.click(screen.getByRole('button', { name: 'Switch scope' }));
    expect(oldRowWasVisible).toBe(change === 'child');
    expect(share).toHaveBeenCalledTimes(1);
    await act(async () => rejectOld(new Error('denied')));
    expect(writeText).not.toHaveBeenCalled();
    if (change === 'route') await act(async () => resolveNext({ events: [next] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Share match report' }));
    await screen.findByText('Match report share sheet opened.');
    expect(share).toHaveBeenCalledTimes(2);
    expect(share.mock.calls[1][0].text).toContain(change === 'route' ? 'Next Court' : 'Child Court');
  });
});

describe('mounted rideshare sessions', () => {
  const service = scheduleServiceMocks;
  const route = '/schedule/team-1/game-1?section=rideshare';
  const players = [
    buildEvent({ childName: 'First', rideshareSummary: null }),
    buildEvent({ childName: 'Second', childId: 'p2', eventKey: 'second', rideshareSummary: { offerCount: 6 } })
  ];
  const offer = { id: 'same', driverUserId: 'driver', sourceGameId: 'legacy', status: 'open', seatCapacity: 3,
    note: 'Current ride', requests: [{ id: 'r', childId: 'p3', parentUserId: 'third', status: 'pending' }] };
  const load = service.loadParentScheduleRideOffers;
  const button = (name: string) => screen.getByRole('button', { name });
  const ready = () => document.querySelector('[data-ride-ready]')?.getAttribute('data-ride-ready');
  const count = () => screen.getByText('Offers').nextElementSibling?.textContent;
  function pending<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    load.mockReset();
    service.resolveCachedParentScheduleEvents.mockReturnValue([]);
    service.loadParentScheduleEventDetail.mockResolvedValue({ events: players, children: [] });
    service.hydrateParentScheduleEventOptionalDetails.mockImplementation(async (result) => result);
    service.summarizeParentScheduleRideOffers.mockImplementation(getScheduleRideshareSummary);
    load.mockResolvedValue([offer]);
  });
  afterEach(() => {
    cleanup();
    clearScheduleEventDetailHandoffForTest();
  });

  it('keeps unknown counts distinct from a confirmed empty response and supports creation after a read failure', async () => {
    const initial = pending<any[]>();
    load.mockReturnValueOnce(initial.promise).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText('Loading rideshare offers');
    expect(count()).toBe('—');
    await act(async () => initial.reject(new Error('offline')));
    expect(count()).toBe('—');
    expect(ready()).toBe('false');
    fireEvent.click(button('Offer Ride'));
    fireEvent.click(button('Save'));
    await screen.findByText('Ride offer saved.');
    expect(service.createParentScheduleRideOffer).toHaveBeenCalledWith(expect.objectContaining({ childId: 'player-1' }), auth.user,
      { seatCapacity: 3, direction: 'to', note: '' });
    fireEvent.click(button('Retry rideshare'));
    await screen.findByText('No ride offers yet for this event.');
    expect(count()).toBe('0');
    expect(ready()).toBe('true');
    expect(load).toHaveBeenCalledTimes(3);
    expect(service.createParentScheduleRideOffer).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft on refusal, then retries only the read after a committed save', async () => {
    const refresh = pending<any[]>();
    service.createParentScheduleRideOffer.mockRejectedValueOnce(new Error('permission denied')).mockResolvedValueOnce('saved');
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText(offer.note);
    load.mockReturnValueOnce(refresh.promise).mockResolvedValueOnce([]);
    fireEvent.click(button('Offer Ride'));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'draft' } });
    fireEvent.click(button('Save'));
    await screen.findByText(/do not have permission/);
    expect(screen.getByDisplayValue('draft')).toBeTruthy();
    expect(count()).toBe('1');
    fireEvent.click(button('Save'));
    await screen.findByText('Loading rideshare offers');
    expect(button('Offer Ride').hasAttribute('disabled')).toBe(true);
    expect(ready()).toBe('false');
    await act(async () => refresh.reject(new Error('offline')));
    expect(screen.getByText('Ride offer saved.')).toBeTruthy();
    expect(screen.getByText(/while offline/)).toBeTruthy();
    expect(screen.getByText(offer.note)).toBeTruthy();
    expect(ready()).toBe('false');
    fireEvent.click(button('Retry rideshare'));
    await screen.findByText('No ride offers yet for this event.');
    expect(ready()).toBe('true');
    expect(service.createParentScheduleRideOffer).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it.each([0, 1])('uses the switched player, independent source selections and exact request on an alias (start %s)', async (index) => {
    const rows = players.map((row) => ({ ...row, id: 'resolved' }));
    const next = rows[1 - index];
    const other = { ...offer, sourceGameId: 'resolved', note: 'Second ride' };
    const held = pending<any[]>();
    service.loadParentScheduleEventDetail.mockResolvedValueOnce({ events: rows, children: [] });
    load.mockReturnValueOnce(held.promise).mockResolvedValue([offer, other]);
    renderScheduleEventDetailWithLocation(route + '&childId=' + rows[index].childId);
    await screen.findByText('Loading rideshare offers');
    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: next.childName }));
    await screen.findByText(offer.note);
    await act(async () => held.resolve([]));
    const cards = () => screen.getAllByRole('article').filter((node) => node.hasAttribute('data-ride-id'));
    const picker = (i: number) => within(cards()[i]).getByRole('combobox') as HTMLSelectElement;
    expect(picker(0).value).toBe(next.childId);
    fireEvent.change(picker(1), { target: { value: rows[index].childId } });
    expect(picker(0).value).toBe(next.childId);
    const own = { id: 'mine', parentUserId: auth.user!.uid, childId: next.childId, status: 'pending' };
    load.mockResolvedValueOnce([{ ...offer, requests: [own] }, other]);
    fireEvent.click(within(cards()[0]).getByText('Request spot'));
    await screen.findByText('Cancel');
    expect(service.requestParentScheduleRideSpot).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: 'team-1', id: 'resolved', childId: next.childId }), offer, auth.user,
      { childId: next.childId, childName: next.childName });
    expect(picker(1).value).toBe(rows[index].childId);
    fireEvent.click(within(cards()[0]).getByText('Cancel'));
    await screen.findByText('Ride request cancelled.');
    expect(service.cancelParentScheduleRideRequest).toHaveBeenCalledWith(
      expect.objectContaining({ childId: next.childId }), expect.objectContaining({ sourceGameId: 'legacy' }), 'mine');
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('dispatches each manager decision once and closes and reopens the current offer', async () => {
    const row = { ...players[0], isTeamAdmin: true };
    service.loadParentScheduleEventDetail.mockResolvedValueOnce({ events: [row], children: [] });
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText(offer.note);
    for (const [label, status] of [['Confirm', 'confirmed'], ['Waitlist', 'waitlisted'], ['Decline', 'declined']]) {
      fireEvent.click(button(label));
      await screen.findByText('Ride request ' + status + '.');
      expect(service.updateParentScheduleRideRequestStatus).toHaveBeenLastCalledWith(expect.objectContaining({ id: row.id }), offer, 'r', status);
    }
    load.mockResolvedValueOnce([{ ...offer, status: 'closed' }]);
    fireEvent.click(button('Close'));
    await screen.findByText('Ride offer closed.');
    fireEvent.click(button('Reopen'));
    await screen.findByText('Ride offer reopened.');
    expect(service.setParentScheduleRideOfferStatus.mock.calls.map(([, card, status]) => [card.sourceGameId, status]))
      .toEqual([['legacy', 'closed'], ['legacy', 'open']]);
  });

  it.each(['cached', 'handoff', 'background failure'])('keeps current attention through %s and delayed optional details', async (mode) => {
    const detail = { events: players, children: [] };
    const primary = pending<any>();
    const optional = pending<any>();
    if (mode === 'handoff') storeScheduleEventDetailHandoff(auth.user!.uid, 'team-1', 'game-1', detail);
    else {
      service.resolveCachedParentScheduleEvents.mockReturnValueOnce(players);
      service.loadParentScheduleEventDetail.mockReturnValueOnce(primary.promise);
    }
    if (mode !== 'background failure') service.hydrateParentScheduleEventOptionalDetails.mockReturnValueOnce(optional.promise);
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText(offer.note);
    fireEvent.click(screen.getAllByRole('button', { name: 'Availability' })[0]);
    await screen.findByText('Check rideshare');
    await act(async () => {
      if (mode === 'background failure') primary.reject(new Error('offline'));
      if (mode === 'cached') primary.resolve({ ...detail, events: players.map((row) => ({ ...row, location: 'New court' })) });
    });
    if (mode === 'cached') expect(screen.getAllByText('New court')[0]).toBeTruthy();
    await act(async () => optional.resolve(detail));
    expect(screen.getByText('Check rideshare')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps the selected player and open draft when an old-link background refresh finishes', async () => {
    const primary = pending<ParentScheduleLoadResult>();
    service.resolveCachedParentScheduleEvents.mockReturnValueOnce(players);
    service.loadParentScheduleEventDetail.mockReturnValueOnce(primary.promise);
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText(offer.note);
    fireEvent.click(within(screen.getByTestId('event-player-switcher')).getByRole('button', { name: 'Second' }));
    await screen.findByText(offer.note);
    expect(within(screen.getByText(offer.note).closest('article')!).getByRole<HTMLSelectElement>('combobox').value).toBe('p2');
    fireEvent.click(button('Offer Ride'));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'current draft' } });
    await act(async () => primary.resolve({ events: players, children: [] }));
    expect(ready()).toBe('true');
    expect(within(screen.getByText(offer.note).closest('article')!).getByRole<HTMLSelectElement>('combobox').value).toBe('p2');
    expect(screen.getByDisplayValue('current draft')).toBeInTheDocument();
    fireEvent.click(button('Save'));
    await screen.findByText('Ride offer saved.');
    expect(service.createParentScheduleRideOffer).toHaveBeenCalledWith(
      expect.objectContaining({ childId: 'p2' }), auth.user, { seatCapacity: 3, direction: 'to', note: 'current draft' }
    );
  });

  it.each(['removed', 'added', 'reordered'])('reconciles panel totals when eligible players are %s during refresh', async (change) => {
    const primary = pending<ParentScheduleLoadResult>();
    const optional = pending<ParentScheduleLoadResult>();
    const refreshed = pending<any[]>();
    const first = players[0];
    const incoming = change === 'removed' ? [first] : [players[1], first];
    const emptySummary = getScheduleRideshareSummary([]);
    service.resolveCachedParentScheduleEvents.mockReturnValueOnce(change === 'added' ? [first] : players);
    service.loadParentScheduleEventDetail.mockReturnValueOnce(primary.promise);
    service.hydrateParentScheduleEventOptionalDetails.mockReturnValueOnce(optional.promise);
    load.mockResolvedValueOnce([{ ...offer, requests: [{ ...offer.requests[0], childId: change === 'added' ? first.childId : 'p2' }] }]);
    if (change !== 'reordered') load.mockReturnValueOnce(refreshed.promise);
    renderScheduleEventDetailWithLocation(route + '&childId=player-1');
    await screen.findByText(offer.note);
    const requests = () => screen.getByText('Requests').nextElementSibling?.textContent;
    expect(requests()).toBe('1');
    await act(async () => primary.resolve({ events: incoming, children: [] }));
    await act(async () => optional.resolve({
      events: incoming.map((row) => ({ ...row, rideshareSummary: emptySummary })), children: []
    }));
    if (change !== 'reordered') {
      await act(async () => refreshed.reject(new Error('offline')));
      expect(button('Retry rideshare')).toBeInTheDocument();
    }
    expect(requests()).toBe(change === 'reordered' ? '1' : '0');
    fireEvent.click(screen.getAllByRole('button', { name: 'Availability' })[0]);
    if (change === 'reordered') expect(await screen.findByText('Check rideshare')).toBeInTheDocument();
    else expect(screen.queryByText('Check rideshare')).toBeNull();
    expect(load).toHaveBeenCalledTimes(change === 'reordered' ? 1 : 2);
  });

  it('retires the tab at the navigation commit and supports Back, Forward and re-entry', async () => {
    const pendingSave = pending<string>();
    service.createParentScheduleRideOffer.mockReturnValueOnce(pendingSave.promise);
    const commits: string[] = [];
    function Flow() {
      const navigate = useNavigate();
      const { search } = useLocation();
      useLayoutEffect(() => { commits.push(search + ':' + ready()); });
      return <>
        <button onClick={() => navigate('?section=availability')}>Leave</button>
        <button onClick={() => navigate(-1)}>Previous view</button>
        <button onClick={() => navigate(1)}>Next view</button>
        <ScheduleEventDetail auth={auth} />
      </>;
    }
    render(<MemoryRouter initialEntries={[route]}><Routes>
      <Route path="/schedule/:teamId/:eventId" element={<Flow />} />
    </Routes></MemoryRouter>);
    await screen.findByText(offer.note);
    fireEvent.click(button('Offer Ride'));
    fireEvent.click(button('Save'));
    fireEvent.click(button('Leave'));
    await screen.findByText('Check rideshare');
    expect(commits[commits.length - 1]).toBe('?section=availability:undefined');
    load.mockResolvedValueOnce([]);
    fireEvent.click(button('Previous view'));
    await screen.findByText('No ride offers yet for this event.');
    await act(async () => pendingSave.resolve('saved'));
    expect(screen.queryByText('Ride offer saved.')).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(button('Next view'));
    await waitFor(() => expect(ready()).toBeUndefined());
    expect(screen.queryByText('Check rideshare')).toBeNull();
  });

  it.each(['account', 'route'])('waits for owned rows after a %s replacement', async (mode) => {
    const incoming = pending<any>();
    const delayed = pending<any[]>();
    load.mockReturnValueOnce(delayed.promise);
    const next = mode === 'account' ? { ...auth, user: { ...auth.user!, uid: 'other' } } : auth;
    const row = mode === 'route' ? { ...players[0], teamId: 'next', id: 'new' } : players[0];
    const observations: Array<string | undefined> = [];
    function Flow({ account }: { account: AuthState }) {
      const navigate = useNavigate();
      useLocation();
      useLayoutEffect(() => { observations.push(ready() ?? undefined); });
      return <>
        <button onClick={() => navigate('/schedule/next/new?section=rideshare', { replace: true })}>Next team</button>
        <ScheduleEventDetail auth={account} />
      </>;
    }
    const tree = (account: AuthState) => <MemoryRouter initialEntries={[route]}><Routes>
      <Route path="/schedule/:teamId/:eventId" element={<Flow account={account} />} />
    </Routes></MemoryRouter>;
    const view = render(tree(auth));
    await screen.findByText('Loading rideshare offers');
    service.loadParentScheduleEventDetail.mockReturnValueOnce(incoming.promise);
    if (mode === 'account') view.rerender(tree(next));
    else fireEvent.click(button('Next team'));
    await waitFor(() => expect(service.loadParentScheduleEventDetail).toHaveBeenCalledTimes(2));
    expect(observations[observations.length - 1]).toBeUndefined();
    await act(async () => delayed.resolve([offer]));
    expect(screen.queryByText(offer.note)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => incoming.resolve({ events: [row], children: [] }));
    await screen.findByText(offer.note);
    fireEvent.click(button('Request spot'));
    await screen.findByText('Ride requested for First.');
    expect(service.requestParentScheduleRideSpot).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: row.teamId, id: row.id }), offer, next.user, { childId: row.childId, childName: 'First' });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keeps a full waitlist per player and restores a request when a seat opens', async () => {
    const waitlisted = { ...offer, seatCountConfirmed: 3, requests: [
      { id: 'mine', parentUserId: auth.user!.uid, childId: 'player-1', status: 'waitlisted' }
    ] };
    load.mockResolvedValueOnce([waitlisted]).mockResolvedValueOnce([{ ...waitlisted, seatCountConfirmed: 2 }]);
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText(offer.note);
    expect(screen.queryByText('Request spot')).toBeNull();
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(screen.queryByText('Close')).toBeNull();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'p2' } });
    fireEvent.click(button('Request spot'));
    await screen.findByText('Ride requested for Second.');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'player-1' } });
    expect(button('Request spot')).toBeTruthy();
  });

  it.each([{ isDbGame: false }, { isCancelled: true }])('keeps inactive activity without reading: %j', async (patch) => {
    service.loadParentScheduleEventDetail.mockResolvedValueOnce({ events: [{ ...players[1], ...patch }], children: [] });
    renderScheduleEventDetailWithLocation(route);
    await screen.findByText('Rideshare is available for active tracked schedule events.');
    expect(count()).toBe('6');
    expect(ready()).toBe('false');
    expect(load).not.toHaveBeenCalled();
  });
});
