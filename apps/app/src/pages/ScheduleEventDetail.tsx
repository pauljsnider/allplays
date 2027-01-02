import { standalonePublication } from '../lib/standalonePractice';
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CalendarDays, ChevronDown, ChevronLeft, ClipboardCheck, Radio, Users } from 'lucide-react';
import {
  loadParentScheduleEventDetail,
  hydrateParentScheduleEventOptionalDetails,
  resolveCachedParentScheduleEvents,
  createStaffRsvpAvailabilityLoader,
  enableRsvpForImportedCalendarEvent,
  type ParentPracticePacket,
  type ParentScheduleLoadResult,
} from '../lib/scheduleService';
import { consumeScheduleEventDetailHandoff, peekScheduleEventDetailHandoff } from '../lib/scheduleEventDetailHandoff';
import { loadTeamStreamUrl } from '../lib/teamDetailService';
import { exportCalendarIcsFile } from '../lib/publicActions';
import { buildParentScheduleEventIcs } from '../lib/parentToolsService';
import { type AppServiceError, toAppServiceError } from '../lib/appErrors';
import { handleLazyPageLoadError } from '../lib/lazyPage';
import { isFinalGame } from '../lib/liveScoreEligibility';
import { useAsyncOperation } from '../lib/useAsyncOperation';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { EventDetailPageSkeleton } from '../components/PageSkeletons';
import { AssignmentsSection } from '../components/schedule/AssignmentsSection';
import { CompactMeta } from '../components/schedule/CompactMeta';
import { EventDetailsPanel } from '../components/schedule/EventDetailsPanel';
import { EventDeleteControl } from '../components/schedule/EventDeleteControl';
import { ScheduleEventHeader } from '../components/schedule/ScheduleEventHeader';
import { EventSectionNav } from '../components/schedule/EventSectionNav';
import { PlayerSwitcher } from '../components/schedule/PlayerSwitcher';
import { RideshareSection } from '../components/schedule/RideshareSection';
import { getRideChildChoices } from '../hooks/schedule/useScheduleRideOffers';
import { Status } from '../components/schedule/ScheduleStatus';
import { StaffRsvpBreakdownPanel } from '../components/schedule/StaffRsvpBreakdownPanel';
import { StaffRsvpReminderPanel } from '../components/schedule/StaffRsvpReminderPanel';
import { AttentionPanel, type AttentionItem, type ScheduleEventDetailSectionId } from '../components/schedule/AttentionPanel';
import { AvailabilityNotesList } from '../components/schedule/AvailabilityNotesList';
import {
  QuickAvailabilityPanel,
  ReadOnlyAvailabilityPanel,
  TeamRsvpToolsDisclosure,
  formatRsvpSummary,
  getAvailabilityNoteSaveState,
  rsvpBadgeClasses,
  rsvpLabels
} from '../components/schedule/AvailabilityPanels';
import {
  formatEventDateLabel,
  formatEventTimeLabel,
  getScheduleMapHref,
  getScheduleForecastHref,
  getScheduleLocationLabel,
  canSubmitScheduleEventRsvp,
  getScheduleEventRsvpCapability,
  isScheduleAssignmentOpen,
  getScheduleTitle,
  isScheduleEventLiveNow,
  normalizeRsvpResponse,
  type ParentScheduleEvent,
  type PracticePacketCompletion,
  type RsvpResponse
} from '../lib/scheduleLogic';
import { completeParentCoreWorkflowTimer } from '../lib/parentWorkflowTiming';
import type { PracticeFeedItem } from '../lib/gameWrapupService';
import type { AuthState } from '../lib/types';
import { isActiveGameForLive, type ReplayArchiveState, type YouTubeReplayVideo } from '../lib/youtubeReplay';
import { ScheduleEventDetailProvider, useScheduleEventDetailContext } from './schedule/ScheduleEventDetailContext';
import { useScheduleEventRsvp } from '../hooks/schedule/useScheduleEventRsvp';
import { useStaffRsvpBreakdown } from '../hooks/schedule/useStaffRsvpBreakdown';
import type { GameHubPanelId } from './schedule/ScheduleGameHubSection';

export { getAvailabilityNoteSaveState } from '../components/schedule/AvailabilityPanels';

type EventDetailSectionId = ScheduleEventDetailSectionId;

const eventDetailSectionIds = new Set<EventDetailSectionId>(['availability', 'rideshare', 'assignments', 'game']);
const gameHubPanelIds = new Set<GameHubPanelId>(['foul', 'chat', 'reactions', 'wrapup', 'statsheet', 'lineup', 'substitutions', 'report']);

function parseRequestedEventDetailSection(section: string | null | undefined): EventDetailSectionId | null {
  const normalized = String(section || '').trim().toLowerCase();
  if (normalized && eventDetailSectionIds.has(normalized as EventDetailSectionId)) {
    return normalized as EventDetailSectionId;
  }
  return null;
}

export function parseEventDetailSection(section: string | null | undefined): EventDetailSectionId {
  return parseRequestedEventDetailSection(section) || 'availability';
}

export function parseGameHubPanel(panel: string | null | undefined): GameHubPanelId | null {
  const normalized = String(panel || '').trim().toLowerCase();
  if (normalized && gameHubPanelIds.has(normalized as GameHubPanelId)) {
    return normalized as GameHubPanelId;
  }
  return null;
}

function isActiveTrackedScheduleEvent(event?: ParentScheduleEvent | null) {
  return Boolean(event?.isDbGame && !event?.isCancelled);
}

function getDefaultEventDetailSection(event?: ParentScheduleEvent | null) {
  if (isActiveTrackedScheduleEvent(event) && event?.canUpdateScore) {
    return 'game';
  }
  if (event && canSubmitScheduleEventRsvp(event)) {
    return 'availability';
  }
  return 'game';
}

function hasRideshareActivity(event?: ParentScheduleEvent | null) {
  const summary = event?.rideshareSummary;
  if (!summary) return false;
  return [summary.offerCount, summary.requests, summary.pending, summary.confirmed, summary.seatsLeft]
    .some((value) => Number(value || 0) > 0);
}

function hasAssignmentsPosted(event?: ParentScheduleEvent | null) {
  return Array.isArray(event?.assignments) && event.assignments.length > 0;
}

function canManageEventAssignments(event?: ParentScheduleEvent | null) {
  return event?.isTeamAdmin === true;
}

function getEventDetailSections(event?: ParentScheduleEvent | null): Array<{ id: EventDetailSectionId; label: string; shortLabel?: string }> {
  const eventLabel = event?.type === 'practice' ? 'More' : 'Game';
  const sections: Array<{ id: EventDetailSectionId; label: string; shortLabel?: string }> = [
    { id: 'availability', label: 'Availability' }
  ];

  if (isActiveTrackedScheduleEvent(event) || hasRideshareActivity(event)) {
    sections.push({ id: 'rideshare', label: 'Rideshare' });
  }

  if (isActiveTrackedScheduleEvent(event) || hasAssignmentsPosted(event) || canManageEventAssignments(event)) {
    sections.push({ id: 'assignments', label: 'Assignments' });
  }

  sections.push({ id: 'game', label: eventLabel });
  return sections;
}

function getScheduleEventDetailLoadErrorMessage(error: AppServiceError, hasExistingEvent: boolean) {
  if (hasExistingEvent) {
    if (error.type === 'network') return 'Unable to refresh this event while offline. Showing the last loaded details.';
    if (error.type === 'permission') return 'Unable to refresh this event because access was denied. Showing the last loaded details.';
    if (error.type === 'not_found') return 'Unable to refresh this event because it is no longer available. Showing the last loaded details.';
    if (error.type === 'validation') return error.message;
    return 'Unable to refresh this event. Showing the last loaded details. Try again.';
  }
  if (error.type === 'network') return 'Unable to load this event while offline. Check your connection and try again.';
  if (error.type === 'permission') return 'You do not have permission to view this event.';
  if (error.type === 'not_found') return 'This event is not available for your account.';
  if (error.type === 'validation') return error.message;
  return error.message || 'Unable to load event details.';
}

type ScheduleGameHubSectionModule = typeof import('./schedule/ScheduleGameHubSection');

let scheduleGameHubSectionPromise: Promise<ScheduleGameHubSectionModule> | null = null;
let scheduleGameHubSectionImporter = () => import('./schedule/ScheduleGameHubSection');

export function loadScheduleGameHubSection() {
  if (!scheduleGameHubSectionPromise) {
    scheduleGameHubSectionPromise = Promise.resolve()
      .then(scheduleGameHubSectionImporter)
      .catch((error) => {
        scheduleGameHubSectionPromise = null;
        return handleLazyPageLoadError(error) as unknown as Promise<ScheduleGameHubSectionModule>;
      });
  }
  return scheduleGameHubSectionPromise;
}

function resetScheduleGameHubSectionLoader() {
  scheduleGameHubSectionPromise = null;
}

export function setScheduleGameHubSectionImporterForTest(importer?: () => Promise<ScheduleGameHubSectionModule>) {
  resetScheduleGameHubSectionLoader();
  scheduleGameHubSectionImporter = importer || (() => import('./schedule/ScheduleGameHubSection'));
}

function createLazyScheduleGameHubSection() {
  return lazy(() => (
    loadScheduleGameHubSection().then((module) => ({ default: module.ScheduleGameHubSection }))
  ));
}

let LazyScheduleGameHubSection = createLazyScheduleGameHubSection();

function createLazyScheduleGameHubPrivateNotes() {
  return lazy(() => (
    loadScheduleGameHubSection().then((module) => ({ default: module.ScheduleGameHubPrivateNotes }))
  ));
}

let LazyScheduleGameHubPrivateNotes = createLazyScheduleGameHubPrivateNotes();

const clockFields = ['liveClockMs', 'liveClockRunning', 'liveClockPeriod', 'liveClockUpdatedAt', 'period'] as const;
const lifecycleFields = ['status', 'liveStatus'] as const;
const cancellationFields = [...lifecycleFields, 'isCancelled', 'availabilityLocked'] as const;
type ConfirmedGamePatch = Partial<Pick<ParentScheduleEvent,
  'homeScore' | 'awayScore' | 'status' | 'liveStatus' | 'postGameNotes' | 'summary' | 'practiceFeedItems'
  | 'liveClockMs' | 'liveClockRunning' | 'liveClockPeriod' | 'liveClockUpdatedAt' | 'isCancelled' | 'availabilityLocked'
>> & { statSheetPhotoUrl?: string; period?: string | null };
type ConfirmedGameField = keyof ConfirmedGamePatch;
type DetailRows = {
  familyIncomplete?: boolean;
  packetRows?: ParentScheduleEvent[];
  partialRows?: ParentScheduleEvent[];
  events: ParentScheduleEvent[];
  confirmed: ReadonlyMap<string, ReadonlySet<ConfirmedGameField>>;
};

function canRetainConfirmedArtifacts(incoming: ParentScheduleEvent, previous: ParentScheduleEvent) {
  return incoming.canUpdateScore
    && (!previous.isTeamAdmin || incoming.isTeamAdmin)
    && (!previous.isTeamStaff || incoming.isTeamStaff);
}

function isPublicGameField(field: ConfirmedGameField) {
  return field === 'homeScore' || field === 'awayScore' || cancellationFields.some((key) => key === field)
    || clockFields.some((key) => key === field);
}

function indexRideshareChildren(rows: ParentScheduleEvent[]) {
  const byGame = new Map<string, ParentScheduleEvent[]>();
  for (const row of rows) {
    const key = rideshareGameKey(row);
    const gameRows = byGame.get(key) ?? [];
    gameRows.push(row);
    byGame.set(key, gameRows);
  }
  return new Map(Array.from(byGame, ([key, gameRows]) => [
    key, new Set(getRideChildChoices(gameRows).map(({ childId }) => childId))
  ]));
}

function rideshareGameKey(row: ParentScheduleEvent) {
  return JSON.stringify([row.teamId, row.id]);
}

function sameGameChild(a: ParentScheduleEvent, b: ParentScheduleEvent) {
  return a.eventKey === b.eventKey || Boolean(a.childId && a.childId === b.childId);
}

function isCancelledOrDeleted(event: ParentScheduleEvent) {
  return event.isCancelled || [event.status, event.liveStatus, event.rawReplayLifecycle?.status, event.rawReplayLifecycle?.liveStatus]
    .some((value) => ['cancelled', 'canceled', 'deleted'].includes(String(value ?? '').trim().toLowerCase()));
}

function patchConfirmedGame(
  event: ParentScheduleEvent,
  patch: ConfirmedGamePatch,
  raw: ParentScheduleEvent['rawReplayLifecycle'] = patch
): ParentScheduleEvent {
  const lifecycle = Object.fromEntries(lifecycleFields
    .filter((key) => key in patch && Object.prototype.hasOwnProperty.call(raw, key))
    .map((key) => [key, raw[key]]));
  return {
    ...event,
    ...patch,
    ...(Object.keys(lifecycle).length ? { rawReplayLifecycle: { ...event.rawReplayLifecycle, ...lifecycle } } : {})
  };
}

function activeLifecycleFields(event: ParentScheduleEvent) {
  const raw = event.rawReplayLifecycle;
  return raw && isActiveGameForLive({ ...event, date: undefined })
    ? lifecycleFields.filter((key) => ['live', 'in_progress', 'in-progress'].some((value) => value === raw[key]))
    : [];
}

function pickGameFields(row: ConfirmedGamePatch, fields: Iterable<ConfirmedGameField>): ConfirmedGamePatch {
  return Object.fromEntries(Array.from(fields, (field) => [field, row[field]]));
}

export function ScheduleEventDetail({ auth }: { auth: AuthState }) {
  const { teamId = '', eventId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const sharedGamePath = String(searchParams.get('sharedGamePath') || '').trim();
  // A different backing game or principal must never render the retired rows or panels.
  const gameScope = JSON.stringify([auth.user?.uid, decodeURIComponent(teamId), decodeURIComponent(eventId), sharedGamePath]);
  return <ScopedScheduleEventDetail key={gameScope} auth={auth} sharedGamePath={sharedGamePath} />;
}

function ScopedScheduleEventDetail({ auth, sharedGamePath }: { auth: AuthState; sharedGamePath: string }) {
  const { teamId = '', eventId = '' } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const scope = state?.scheduleScope;
  const schedulePath = scope === 'family' || scope === 'staff' ? `/schedule?scope=${scope}` : '/schedule';
  const [searchParams, setSearchParams] = useSearchParams();
  const decodedTeamId = decodeURIComponent(teamId);
  const decodedEventId = decodeURIComponent(eventId);
  const eventRouteScopeKey = `${decodedTeamId}::${decodedEventId}`;
  const loadGenerationRef = useRef(0);
  const scopeCurrent = useRef(false);
  useLayoutEffect(() => {
    ++loadGenerationRef.current;
    scopeCurrent.current = true;
    return () => { scopeCurrent.current = false; };
  }, []);
  const matchesGame = useCallback((event: ParentScheduleEvent) =>
    event.type === 'game' && event.isDbGame && event.teamId === decodedTeamId && event.id === decodedEventId,
  [decodedTeamId, decodedEventId]);
  const [GameHubSection, setGameHubSection] = useState(() => LazyScheduleGameHubSection);
  const [GameHubPrivateNotes, setGameHubPrivateNotes] = useState(() => LazyScheduleGameHubPrivateNotes);
  const retryScheduleGameHubSection = useCallback(() => {
    resetScheduleGameHubSectionLoader();
    LazyScheduleGameHubSection = createLazyScheduleGameHubSection();
    LazyScheduleGameHubPrivateNotes = createLazyScheduleGameHubPrivateNotes();
    setGameHubSection(LazyScheduleGameHubSection);
    setGameHubPrivateNotes(LazyScheduleGameHubPrivateNotes);
  }, []);
  const [initialHandoff] = useState(() => auth.user?.uid
    ? peekScheduleEventDetailHandoff(auth.user.uid, decodedTeamId, decodedEventId, sharedGamePath)
    : null);
  const [rows, setRows] = useState<DetailRows>(() => ({ events: initialHandoff?.events ?? [], confirmed: new Map() }));
  const { events } = rows;
  const latestEvents = useRef(events);
  useLayoutEffect(() => { latestEvents.current = events; }, [events]);
  const setEvents = useCallback((update: ParentScheduleEvent[] | ((events: ParentScheduleEvent[]) => ParentScheduleEvent[])) => {
    setRows((current) => ({ ...current, events: typeof update === 'function' ? update(current.events) : update }));
  }, []);
  const [selectedChildId, setSelectedChildId] = useState(searchParams.get('childId') || '');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<EventDetailSectionId | null>(() => (
    searchParams.has('section') ? parseEventDetailSection(searchParams.get('section')) : null
  ));
  const activeSectionIntentRef = useRef<EventDetailSectionId | null>(activeSection);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [teamStreamUrl, setTeamStreamUrl] = useState<string | null>(null);
  const [availabilityNote, setAvailabilityNote] = useState('');
  // RSVP persistence retains the originating Availability callback, so the
  // continuation must read current navigation and event identity from refs.
  const resumeAssignmentsAfterRsvpRef = useRef<{ eventKey: string; routeScopeKey: string } | null>(null);
  const selectedEventKeyRef = useRef<string | null>(null);
  const eventRouteScopeKeyRef = useRef(eventRouteScopeKey);
  const selectSectionRef = useRef<(sectionId: EventDetailSectionId) => void>(() => undefined);
  const [initialLoadPending, setInitialLoadPending] = useState(() => !initialHandoff);
  const hasLoadedEventRef = useRef(Boolean(initialHandoff?.events.length));
  const { loading, error, clearError, setError, run: runPrimaryLoad } = useAsyncOperation();

  const replaceEventRouteParams = (updates: { section?: EventDetailSectionId; childId?: string; panel?: GameHubPanelId | null }) => {
    const nextParams = new URLSearchParams(searchParams);
    if (updates.section) {
      nextParams.set('section', updates.section);
      if (updates.section !== 'game') nextParams.delete('panel');
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'childId')) {
      const nextChildId = String(updates.childId || '').trim();
      if (nextChildId) {
        nextParams.set('childId', nextChildId);
      } else {
        nextParams.delete('childId');
      }
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'panel')) {
      if (updates.panel) {
        nextParams.set('panel', updates.panel);
      } else {
        nextParams.delete('panel');
      }
    }
    setSearchParams(nextParams, { replace: true, state });
  };

  const selectSection = (sectionId: EventDetailSectionId) => {
    activeSectionIntentRef.current = sectionId;
    if (sectionId !== 'availability') resumeAssignmentsAfterRsvpRef.current = null;
    setActiveSection(sectionId);
    replaceEventRouteParams({ section: sectionId });
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  };

  const selectChild = (childId: string) => {
    resumeAssignmentsAfterRsvpRef.current = null;
    setSelectedChildId(childId);
    replaceEventRouteParams({ childId });
  };

  const selectGameHubPanel = (panel: GameHubPanelId | null) => {
    resumeAssignmentsAfterRsvpRef.current = null;
    activeSectionIntentRef.current = 'game';
    setActiveSection('game');
    replaceEventRouteParams({ section: 'game', panel });
  };

  selectSectionRef.current = selectSection;

  const applyLoadedEvent = useCallback((
    result: ParentScheduleLoadResult,
    loadGeneration: number,
    rideBaseline: ParentScheduleEvent[] = []
  ) => {
    setRows((current) => {
      if (!scopeCurrent.current || loadGenerationRef.current !== loadGeneration) return current;
      const matchingRows = current.events.filter(matchesGame);
      const currentRideChildren = indexRideshareChildren(current.events);
      const incomingRideChildren = indexRideshareChildren(result.events);
      const events = result.events.map((incoming) => {
        // A background detail response owns the row, but not a newer panel aggregate.
        const matches = (row: ParentScheduleEvent) => row.teamId === incoming.teamId && row.id === incoming.id
          && row.childId === incoming.childId && row.eventKey === incoming.eventKey;
        const baseline = rideBaseline.find(matches);
        const latest = current.events.find(matches);
        const key = rideshareGameKey(incoming);
        const currentChildren = currentRideChildren.get(key);
        const incomingChildren = incomingRideChildren.get(key);
        const sameChildren = currentChildren?.size === incomingChildren?.size
          && (!currentChildren || [...currentChildren].every((id) => incomingChildren?.has(id)));
        const event = sameChildren && baseline && latest?.rideshareSummary && latest.rideshareSummary !== baseline.rideshareSummary
          && latest.isTeamAdmin === incoming.isTeamAdmin && latest.isDbGame === incoming.isDbGame
          && latest.isCancelled === incoming.isCancelled
          ? { ...incoming, rideshareSummary: latest.rideshareSummary } : incoming;
        if (!matchesGame(event)) return event;
        const matched = matchingRows.find((row) => sameGameChild(row, event));
        const source = matched ?? matchingRows.find((row) => current.confirmed.has(row.eventKey));
        const fields = source && current.confirmed.get(source.eventKey);
        if (!source || !fields) return event;
        if (fields.has('isCancelled')) {
          return isCancelledOrDeleted(event)
            ? { ...event, availabilityLocked: true }
            : patchConfirmedGame(event, { status: 'cancelled', liveStatus: 'cancelled', isCancelled: true, availabilityLocked: true });
        }
        if (isCancelledOrDeleted(event)) return event;
        const final = isFinalGame(event) || isFinalGame(event.rawReplayLifecycle);
        const completion = fields.has('status') && isFinalGame(source);
        const retained = Array.from(fields).filter((field) => {
          if (clockFields.some((key) => key === field)) return !final && !completion;
          if (lifecycleFields.some((key) => key === field)) return !final || completion;
          return isPublicGameField(field) || (matched && canRetainConfirmedArtifacts(event, matched));
        });
        return patchConfirmedGame(event, pickGameFields(source, retained), source.rawReplayLifecycle ?? {});
      });
      return { events, confirmed: new Map(), familyIncomplete: result.familyIncomplete, ...(result.isPartial ? { partialRows: result.events } : { packetRows: result.events }) };
    });
    hasLoadedEventRef.current = result.events.length > 0;
    const firstChildId = result.events[0]?.childId;
    if (firstChildId) setSelectedChildId((current) => current || firstChildId);
    const optionalBaselines = new Map(result.events.map((event) => [event.eventKey, {
      rideshareSummary: event.rideshareSummary,
      assignments: event.assignments,
      openAssignmentCount: event.openAssignmentCount,
      assignmentClaimsHydrated: event.assignmentClaimsHydrated
    }]));
    const optionalSnapshot = {
      ...result,
      events: result.events.map((event) => ({ ...event }))
    };
    const children = indexRideshareChildren(optionalSnapshot.events);
    const isCurrent = () => scopeCurrent.current && loadGenerationRef.current === loadGeneration;
    void hydrateParentScheduleEventOptionalDetails(optionalSnapshot, { userId: auth.user?.uid || '', isCurrent }).then((hydrated) => {
      if (!isCurrent()) return;
      const hydratedByKey = new Map(hydrated.events.map((event) => [event.eventKey, event]));
      setEvents((current) => {
        if (!isCurrent()) return current;
        const liveChildren = indexRideshareChildren(current);
        return current.map((event) => {
          const optionalBaseline = optionalBaselines.get(event.eventKey);
          const hydratedEvent = hydratedByKey.get(event.eventKey);
          if (!optionalBaseline || !hydratedEvent) return event;
          const key = rideshareGameKey(event);
          const expected = children.get(key);
          const live = liveChildren.get(key);
          const applyRide = event.rideshareSummary === optionalBaseline.rideshareSummary
            && event.teamId === hydratedEvent.teamId && event.id === hydratedEvent.id && event.childId === hydratedEvent.childId
            && event.isTeamAdmin === hydratedEvent.isTeamAdmin && event.isDbGame === hydratedEvent.isDbGame
            && event.isCancelled === hydratedEvent.isCancelled
            && expected?.size === live?.size && (!expected || [...expected].every(id => live?.has(id)))
            && (!hydrated.canApplyRide || hydrated.canApplyRide(hydratedEvent));
          return {
            ...event,
            ...(applyRide
              ? { rideshareSummary: hydratedEvent.rideshareSummary }
              : {}),
            ...(event.assignments === optionalBaseline.assignments
              && event.openAssignmentCount === optionalBaseline.openAssignmentCount
              && event.assignmentClaimsHydrated === optionalBaseline.assignmentClaimsHydrated
              ? {
                assignments: hydratedEvent.assignments,
                openAssignmentCount: hydratedEvent.openAssignmentCount,
                assignmentClaimsHydrated: hydratedEvent.assignmentClaimsHydrated
              }
              : {})
          };
        });
      });
    }).catch(() => undefined);
  }, [auth.user?.uid, matchesGame, setEvents]);

  const loadEvent = useCallback(async () => {
    if (!scopeCurrent.current) return;
    const rideBaseline = latestEvents.current;
    const loadGeneration = ++loadGenerationRef.current;
    if (!auth.user) {
      setInitialLoadPending(false);
      return;
    }
    // Only confirmations ordered after this request can override its response.
    // Keep the markers and the row updates in the same state queue.
    setRows((current) => ({ ...current, confirmed: new Map() }));
    setStatusMessage(null);
    clearError();
    const hasExistingEvent = hasLoadedEventRef.current;
    try {
      await runPrimaryLoad(
        () => loadParentScheduleEventDetail(auth.user, {
          teamId: decodedTeamId,
          eventId: decodedEventId,
          ...(sharedGamePath ? { sharedGamePath } : {})
        }),
        {
          getErrorMessage: (loadError) => getScheduleEventDetailLoadErrorMessage(
            toAppServiceError(loadError, 'Unable to load event details.'),
            hasExistingEvent
          ),
          rethrow: false,
          ignoreStale: true,
          onSuccess: (result) => {
            if (!scopeCurrent.current || loadGenerationRef.current !== loadGeneration) return;
            applyLoadedEvent(result, loadGeneration, rideBaseline);
          },
          shouldHandleError: () => scopeCurrent.current,
          onError: () => {
            if (!hasExistingEvent) {
              setEvents([]);
              hasLoadedEventRef.current = false;
            }
          }
        }
      );
    } finally {
      if (loadGenerationRef.current === loadGeneration && scopeCurrent.current) {
        setInitialLoadPending(false);
      }
    }
  }, [applyLoadedEvent, auth.user, clearError, decodedEventId, decodedTeamId, runPrimaryLoad, setEvents, sharedGamePath]);

  useEffect(() => {
    if (auth.user?.uid) {
      consumeScheduleEventDetailHandoff(auth.user.uid, decodedTeamId, decodedEventId, sharedGamePath);
    }
    if (initialHandoff) {
      applyLoadedEvent(initialHandoff, ++loadGenerationRef.current);
      setInitialLoadPending(false);
      return;
    }
    // Warm-start from cached parent schedule data when the same event was just
    // rendered in Schedule/Home, so in-app navigation shows content immediately
    // and only true cold loads fall back to the full-page skeleton (#2649).
    const cachedEvents = auth.user?.uid && !sharedGamePath
      ? resolveCachedParentScheduleEvents(auth.user.uid, decodedTeamId, decodedEventId)
      : [];
    latestEvents.current = cachedEvents;
    if (cachedEvents.length > 0) {
      setEvents(cachedEvents);
      hasLoadedEventRef.current = true;
      const firstChildId = cachedEvents[0]?.childId;
      if (firstChildId) setSelectedChildId((current) => current || firstChildId);
      setInitialLoadPending(false);
    } else {
      setEvents([]);
      hasLoadedEventRef.current = false;
      setInitialLoadPending(true);
    }
    void loadEvent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.user?.uid, decodedTeamId, decodedEventId]);

  useEffect(() => {
    const routeSection = searchParams.has('section') ? parseEventDetailSection(searchParams.get('section')) : null;
    activeSectionIntentRef.current = routeSection;
    if (routeSection !== 'availability') resumeAssignmentsAfterRsvpRef.current = null;
    setActiveSection(routeSection);
    const routeChildId = searchParams.get('childId') || '';
    if (routeChildId) {
      setSelectedChildId(routeChildId);
    }
  }, [searchParams]);

  // The configured team stream lives on the team document, not on the event,
  // so load it separately. It resolves to null (no button) when the team has
  // no stream configured or the read fails, and never blocks the event (#5248).
  useEffect(() => {
    let cancelled = false;
    setTeamStreamUrl(null);
    if (!decodedTeamId) return;
    void loadTeamStreamUrl(decodedTeamId).then((streamUrl) => {
      if (!cancelled) setTeamStreamUrl(streamUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [decodedTeamId]);

  const requestedChildId = searchParams.get('childId');
  const selectedEvent = useMemo(() => {
    if (!events.length) return null;
    // Practice choices come from the route (including PlayerSwitcher). A cached
    // or incomplete display default must not outlive the rows that supplied it.
    const choice = events[0].type === 'practice' ? requestedChildId : selectedChildId;
    return events.find((event) => event.childId === choice) || events[0];
  }, [events, requestedChildId, selectedChildId]);
  // Selection and list replacement run in passive effects. Old rows may
  // still be displayed in the first commit of a new route or account.
  const waitingForChild = Boolean(requestedChildId && requestedChildId !== selectedEvent?.childId
    && events.some((event) => event.childId === requestedChildId));
  const shareRowsCurrent = Boolean(auth.user?.uid && !waitingForChild);
  selectedEventKeyRef.current = selectedEvent?.eventKey || null;
  eventRouteScopeKeyRef.current = eventRouteScopeKey;
  if (
    resumeAssignmentsAfterRsvpRef.current
    && (
      resumeAssignmentsAfterRsvpRef.current.eventKey !== selectedEventKeyRef.current
      || resumeAssignmentsAfterRsvpRef.current.routeScopeKey !== eventRouteScopeKey
    )
  ) {
    resumeAssignmentsAfterRsvpRef.current = null;
  }

  useLayoutEffect(() => {
    setAvailabilityNote(selectedEvent?.myRsvpNote || '');
  }, [selectedEvent?.eventKey, selectedEvent?.myRsvpNote]);

  useEffect(() => {
    if (!selectedEvent || loading || initialLoadPending) return;
    completeParentCoreWorkflowTimer('schedule_event', {
      targetPage: 'schedule_event',
      teamId: decodedTeamId,
      eventId: decodedEventId,
      playerId: selectedEvent.childId || '',
      eventType: selectedEvent.type,
      section: searchParams.get('section') || '',
      completedRoute: `/schedule/${decodedTeamId}/${decodedEventId}`
    });
  }, [decodedEventId, decodedTeamId, initialLoadPending, loading, searchParams, selectedEvent]);

  const updateEvents = setEvents;

  const confirmGamePatch = useCallback((patch: ConfirmedGamePatch, clockUpdate = false) => {
    if (!scopeCurrent.current) return;
    const hasClock = clockFields.some((field) => Object.prototype.hasOwnProperty.call(patch, field));
    const completion = isFinalGame(patch);
    const hasArtifacts = Object.keys(patch).some((field) => !isPublicGameField(field as ConfirmedGameField));
    const originatingRows = hasArtifacts ? events.filter(matchesGame) : [];
    setRows((current) => {
      const confirmed = new Map(current.confirmed);
      const events = current.events.map((event) => {
        if (!matchesGame(event)) return event;
        const cancelled = isCancelledOrDeleted(event);
        if (cancelled && !patch.isCancelled) return event;
        if (clockUpdate && (isFinalGame(event) || isFinalGame(event.rawReplayLifecycle))) return event;
        const originating = originatingRows.find((row) => sameGameChild(row, event));
        const keepArtifacts = !hasArtifacts || (originating && selectedEvent
          && canRetainConfirmedArtifacts(event, originating) && canRetainConfirmedArtifacts(event, selectedEvent));
        let allowed = cancelled ? { availabilityLocked: true } : keepArtifacts
          ? patch
          : pickGameFields(patch, (Object.keys(patch) as ConfirmedGameField[]).filter(isPublicGameField));
        let raw: ParentScheduleEvent['rawReplayLifecycle'] = allowed;
        if (hasClock && !('liveStatus' in allowed)) {
          const source = activeLifecycleFields(event).length ? event : selectedEvent;
          const activeFields = source ? activeLifecycleFields(source) : [];
          if (source && activeFields.length) {
            allowed = { ...allowed, ...pickGameFields(source, activeFields) };
            raw = source.rawReplayLifecycle;
          }
        }
        const fields = new Set(confirmed.get(event.eventKey));
        if (completion) clockFields.forEach((field) => fields.delete(field));
        (Object.keys(allowed) as ConfirmedGameField[]).forEach((field) => fields.add(field));
        // Even if the read already reflected cancellation, only its lock changes;
        // subsequent overlays still know that cancellation was confirmed.
        if (patch.isCancelled) fields.add('isCancelled');
        confirmed.set(event.eventKey, fields);
        return patchConfirmedGame(event, allowed, raw);
      });
      return { ...current, events, confirmed };
    });
  }, [events, matchesGame, selectedEvent]);

  const handleScoreUpdated = useCallback((homeScore: number, awayScore: number) => {
    confirmGamePatch({ homeScore, awayScore });
  }, [confirmGamePatch]);

  const handleLiveClockUpdated = useCallback((payload: Partial<ParentScheduleEvent> & { period?: string | null }) => {
    const fields = clockFields.filter((field) => payload[field] !== undefined);
    const patch = pickGameFields(payload, fields);
    if (payload.liveStatus === 'live') patch.liveStatus = 'live';
    if (fields.length || patch.liveStatus) confirmGamePatch(patch, true);
  }, [confirmGamePatch]);

  const handleGameCancelled = useCallback(() => {
    confirmGamePatch({ status: 'cancelled', liveStatus: 'cancelled', isCancelled: true, availabilityLocked: true });
  }, [confirmGamePatch]);

  const handlePracticeOccurrenceCancelled = useCallback(() => {
    setEvents((current) => current.map((event) => (
      event.teamId === decodedTeamId && event.id === decodedEventId
        ? { ...event, status: 'cancelled', isCancelled: true, availabilityLocked: true }
        : event
    )));
  }, [decodedEventId, decodedTeamId, setEvents]);

  const handleEventDeleted = useCallback(() => {
    navigate(schedulePath, { replace: true });
  }, [navigate, schedulePath]);

  const handleGamePlanPublished = useCallback((gamePlan: Record<string, any>) => {
    setEvents((current) => current.map((event) => (
      event.teamId === decodedTeamId && event.id === decodedEventId
        ? { ...event, gamePlan }
        : event
    )));
  }, [decodedEventId, decodedTeamId, setEvents]);

  const handleReplayVideoUpdated = useCallback((replayVideo: YouTubeReplayVideo | null, rawReplayState: ReplayArchiveState) => {
    setEvents((current) => current.map((event) => (
      event.teamId === decodedTeamId && event.id === decodedEventId
        ? {
          ...event,
          replayVideo,
          rawReplayState
        }
        : event
    )));
  }, [decodedEventId, decodedTeamId, setEvents]);

  const handleWrapupCompleted = useCallback((payload: { homeScore: number; awayScore: number; postGameNotes: string; summary?: string; practiceFeedItems?: PracticeFeedItem[] }) => {
    confirmGamePatch({
      homeScore: payload.homeScore,
      awayScore: payload.awayScore,
      postGameNotes: payload.postGameNotes,
      ...(payload.summary !== undefined ? { summary: payload.summary } : {}),
      ...(payload.practiceFeedItems !== undefined ? { practiceFeedItems: payload.practiceFeedItems } : {}),
      status: 'completed',
      liveStatus: 'completed'
    });
  }, [confirmGamePatch]);

  const handleStatsheetImported = useCallback((payload: { homeScore: number; awayScore: number; statSheetPhotoUrl?: string | null }) => {
    confirmGamePatch({
      homeScore: payload.homeScore,
      awayScore: payload.awayScore,
      status: 'completed',
      liveStatus: 'scheduled',
      ...(payload.statSheetPhotoUrl ? { statSheetPhotoUrl: payload.statSheetPhotoUrl } : {})
    });
  }, [confirmGamePatch]);

  // Keep the full-page skeleton for cold loads only; once a cached or fetched
  // event is available, render it and let the background refresh reconcile (#2649).
  if ((loading || initialLoadPending) && !selectedEvent) {
    return <EventDetailPageSkeleton />;
  }

  if (!selectedEvent) {
    return (
      <div className="space-y-3">
        <Link to={schedulePath} className="ghost-button min-h-9 px-3 text-xs">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Schedule
        </Link>
        <Status tone="error" message={error || 'This event is not available for your account.'} />
        {error ? (
          <button
            type="button"
            className="secondary-button min-h-9 w-fit px-3 text-xs"
            onClick={() => void loadEvent()}
          >
            Try again
          </button>
        ) : null}
      </div>
    );
  }

  const rsvp = normalizeRsvpResponse(selectedEvent.myRsvp);
  const rsvpCapability = getScheduleEventRsvpCapability(selectedEvent);
  const rsvpPresentation = rsvpCapability === 'calendar_only'
    ? { label: 'Calendar only', className: 'border-gray-200 bg-gray-100 text-gray-700' }
    : rsvpCapability === 'locked' || rsvpCapability === 'ended'
      ? { label: rsvpCapability === 'ended' ? 'Event ended' : 'Availability closed', className: 'border-gray-200 bg-gray-100 text-gray-700' }
      : rsvpCapability === 'cancelled'
        ? { label: 'Cancelled', className: 'border-rose-200 bg-rose-50 text-rose-700' }
        : rsvpCapability === 'untracked'
          ? { label: 'Availability unavailable', className: 'border-gray-200 bg-gray-100 text-gray-700' }
          : { label: rsvpLabels[rsvp], className: rsvpBadgeClasses[rsvp] };
  const title = getScheduleTitle(selectedEvent);
  const hasPracticePacket = selectedEvent.type === 'practice' && Boolean(selectedEvent.practiceHomePacketSummary);
  // The owner identifies the requested route; the service may have resolved an alias.
  const rideRowsCurrent = shareRowsCurrent && selectedEvent.teamId === decodedTeamId && selectedEvent.id === events[0]?.id;
  const sectionEvent = rideRowsCurrent ? selectedEvent : { ...selectedEvent, rideshareSummary: null };
  const attentionItems = getAttentionItems(sectionEvent, rsvp).filter((item) => item.section !== 'availability' && item.title !== 'Practice packet ready');
  const sections = getEventDetailSections(sectionEvent);
  const sectionIds = new Set(sections.map((section) => section.id));
  const defaultSection = getDefaultEventDetailSection(selectedEvent);
  // Back/Forward may replace the query before the passive section sync.
  const routeSection = parseRequestedEventDetailSection(searchParams.get('section'));
  const intent = activeSection === 'rideshare' || routeSection === 'rideshare' ? routeSection : activeSection;
  const resolvedActiveSection = intent && (sectionIds.has(intent) || (intent === 'rideshare' && !rideRowsCurrent))
    ? intent
    : sectionIds.has(defaultSection)
      ? defaultSection
      : sections[0]?.id || 'availability';
  const requestedGameHubPanel = resolvedActiveSection === 'game'
    ? parseGameHubPanel(searchParams.get('panel'))
    : null;

  const addEventToCalendar = async () => {
    const icsTitle = `${title} | ${selectedEvent.teamName}`;
    const fileDate = selectedEvent.date.toISOString().slice(0, 10);
    const filename = `${selectedEvent.teamName}-${title}-${fileDate}.ics`;
    setError(null);
    setStatusMessage(null);
    try {
      const result = await exportCalendarIcsFile(
        filename,
        buildParentScheduleEventIcs(selectedEvent, icsTitle)
      );
      setStatusMessage(result === 'shared' ? 'Calendar file ready to share.' : 'Add to Calendar download started.');
    } catch (calendarError: any) {
      setError(calendarError?.message || 'Unable to export the calendar file. Try again or use another calendar option.');
    }
  };

  return (
    <ScheduleEventDetailProvider value={{
      auth,
      event: selectedEvent,
      childEvents: events,
      refreshEvent: () => void loadEvent(),
      updateEvents
    }}>
      <div className="event-detail-page space-y-3">
      <aside className="event-detail-rail space-y-3">
        <section className="event-summary-card app-card overflow-hidden p-0">
          <div className="event-summary-shell px-3 py-1.5 sm:p-4">
            <div className="flex items-center justify-between gap-2">
              <Link to={schedulePath} className="inline-flex min-h-8 w-fit items-center gap-1 rounded-full text-xs font-black text-gray-600 transition hover:text-primary-700">
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                Schedule
              </Link>
              <button
                type="button"
                className="event-details-toggle inline-flex min-h-8 flex-none items-center gap-1 rounded-full border border-gray-200 bg-white px-3 text-xs font-black text-gray-700 shadow-sm transition hover:border-primary-200 hover:text-primary-700"
                onClick={() => setDetailsOpen((current) => !current)}
                aria-expanded={detailsOpen}
              >
                Details
                <ChevronDown className={`h-3.5 w-3.5 transition ${detailsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              <EventDeleteControl event={selectedEvent} auth={auth} onDeleted={handleEventDeleted} buttonClassName="inline-flex min-h-8 flex-none items-center gap-1 rounded-full border border-rose-200 bg-white px-3 text-xs font-black text-rose-700 shadow-sm transition hover:bg-rose-50" />
            </div>

            <ScheduleEventHeader
              date={selectedEvent.date}
              teamName={selectedEvent.teamName}
              eventType={selectedEvent.type}
              title={title}
              timeLabel={formatHeroTime(selectedEvent)}
              location={selectedEvent.location || 'Location TBD'}
              locationDetail={selectedEvent.locationDetail}
              playerSummary={events.length > 1 ? (
                <>
                  <PlayerSwitcher events={events} selectedChildId={selectedEvent.childId} onSelect={selectChild} compact />
                  <div className="mt-1 truncate text-xs font-bold text-gray-600">{selectedEvent.childName} · {selectedEvent.teamName}</div>
                </>
              ) : (
                <CompactMeta icon={Users} value={`${selectedEvent.childName} · ${selectedEvent.teamName}`} />
              )}
              rsvpLabel={rsvpPresentation.label}
              rsvpClassName={rsvpPresentation.className}
              briefPieces={getEventBriefPieces(selectedEvent)}
            />
            <button
              type="button"
              className="secondary-button event-calendar-button mt-1.5 w-full justify-center sm:mt-2"
              onClick={addEventToCalendar}
            >
              <CalendarDays className="h-4 w-4" aria-hidden="true" />
              Add to Calendar
            </button>
            {teamStreamUrl && !selectedEvent.isCancelled ? (
              <a
                href={teamStreamUrl}
                target="_blank"
                rel="noreferrer"
                className="secondary-button event-stream-button mt-1.5 w-full justify-center sm:mt-2"
              >
                <Radio className="h-4 w-4" aria-hidden="true" />
                Watch live
              </a>
            ) : null}
            {hasPracticePacket ? <PracticePacketPrompt event={selectedEvent} onOpen={() => selectSection('game')} /> : null}
            <EventSectionNav
              className="event-workflow-nav event-nav-desktop mt-3"
              includeBaseClass={false}
              sections={sections}
              activeSection={resolvedActiveSection}
              hasPracticePacket={hasPracticePacket}
              onSelect={selectSection}
            />
            <div className="event-details-mobile">
              <EventDetailsPanel event={selectedEvent} open={detailsOpen} />
            </div>
            <div className="event-details-desktop">
              <EventDetailsPanel event={selectedEvent} open />
            </div>
          </div>
        </section>

        <EventSectionNav
          className="event-nav-mobile sticky top-24 z-30 w-full max-w-full bg-gray-50/95 py-1 backdrop-blur sm:py-2"
          sections={sections}
          activeSection={resolvedActiveSection}
          hasPracticePacket={hasPracticePacket}
          onSelect={selectSection}
        />
      </aside>

      <div className="event-detail-content space-y-3">
        {statusMessage ? <Status tone="success" message={statusMessage} /> : null}
        {error ? <Status tone="error" message={error} /> : null}

        {resolvedActiveSection === 'availability' ? (
          <AvailabilitySection
            event={selectedEvent}
            rsvp={rsvp}
            availabilityNote={availabilityNote}
            onAvailabilityNoteChange={setAvailabilityNote}
            attentionItems={attentionItems}
            onSelectSection={selectSection}
            onRsvpSaved={(response, savedEventKey) => {
              if (
                response !== 'going'
                || activeSectionIntentRef.current !== 'availability'
                || resumeAssignmentsAfterRsvpRef.current?.eventKey !== savedEventKey
                || resumeAssignmentsAfterRsvpRef.current.routeScopeKey !== eventRouteScopeKeyRef.current
                || selectedEventKeyRef.current !== savedEventKey
              ) return;
              resumeAssignmentsAfterRsvpRef.current = null;
              selectSectionRef.current('assignments');
            }}
            onEventMaterialized={(trackedEventId) => {
              const childId = String(selectedEvent.childId || '').trim();
              const query = new URLSearchParams();
              if (childId) query.set('childId', childId);
              query.set('section', 'availability');
              navigate(`/schedule/${encodeURIComponent(selectedEvent.teamId)}/${encodeURIComponent(trackedEventId)}?${query.toString()}`);
            }}
          />
        ) : null}
        {resolvedActiveSection === 'rideshare' ? (
          rideRowsCurrent ? <RideshareSection /> : <div role="status">Loading rideshare offers</div>
        ) : null}
        {resolvedActiveSection === 'assignments' ? (
          <AssignmentsSection onClaimBlocked={() => {
            resumeAssignmentsAfterRsvpRef.current = {
              eventKey: selectedEvent.eventKey,
              routeScopeKey: eventRouteScopeKey
            };
            selectSection('availability');
          }} />
        ) : null}
        {resolvedActiveSection === 'game' ? (
          <ErrorBoundary name="schedule-game-hub" onRetry={retryScheduleGameHubSection}>
            <Suspense fallback={(
              <div
                className="min-h-40 rounded-2xl border border-gray-200 bg-white p-4 text-sm font-semibold text-gray-500 shadow-sm"
                data-testid="schedule-game-hub-loading"
              >
                Loading Game hub...
              </div>
            )}>
              <GameHubPrivateNotes
                key={JSON.stringify([auth.user?.uid || 'signed-out', selectedEvent.teamId, selectedEvent.id, sharedGamePath])}
                auth={auth}
                event={selectedEvent}
                sharedGamePath={sharedGamePath}
              />
              <GameHubSection
                key={JSON.stringify([auth.user?.uid, selectedEvent.eventKey])}
                auth={auth}
                event={selectedEvent}
                childEvents={events}
                packetChildId={requestedChildId || undefined}
                familyIncomplete={rows.familyIncomplete}
                packetRows={rows.packetRows ?? null}
                standalone={rows.partialRows && standalonePublication(selectedEvent, rows.partialRows)}
                shareRowsCurrent={shareRowsCurrent}
                requestedPanel={requestedGameHubPanel}
                onPanelChange={selectGameHubPanel}
                onScoreUpdated={handleScoreUpdated}
                onLiveClockUpdated={handleLiveClockUpdated}
                onWrapupCompleted={handleWrapupCompleted}
                onStatsheetImported={handleStatsheetImported}
                onGameCancelled={handleGameCancelled}
                onPracticeOccurrenceCancelled={handlePracticeOccurrenceCancelled}
                onEventDeleted={handleEventDeleted}
                onGamePlanPublished={handleGamePlanPublished}
                onReplayVideoUpdated={handleReplayVideoUpdated}
                onEventRefresh={loadEvent}
              />
            </Suspense>
          </ErrorBoundary>
        ) : null}
      </div>
      </div>
    </ScheduleEventDetailProvider>
  );
}

function padDatePart(value: number) {
  return String(value).padStart(2, '0');
}

function PracticePacketPrompt({ event, onOpen }: { event: ParentScheduleEvent; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="mt-3 flex w-full items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-left shadow-sm transition hover:border-blue-300 hover:bg-blue-100"
      onClick={onOpen}
      aria-label="Practice packet ready, review packet"
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-white text-blue-700">
          <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-black text-gray-950">Practice packet ready</span>
          <span className="mt-0.5 block truncate text-xs font-semibold text-blue-800">{event.practiceHomePacketSummary}</span>
        </span>
      </span>
      <span className="flex-none rounded-full bg-white px-3 py-1 text-xs font-black text-blue-700">Review</span>
    </button>
  );
}

function AvailabilitySection({ event, rsvp, availabilityNote, onAvailabilityNoteChange, attentionItems, onSelectSection, onRsvpSaved, onEventMaterialized }: {
  event: ParentScheduleEvent;
  rsvp: RsvpResponse;
  availabilityNote: string;
  onAvailabilityNoteChange: (note: string) => void;
  attentionItems: AttentionItem[];
  onSelectSection: (sectionId: EventDetailSectionId) => void;
  onRsvpSaved: (response: Exclude<RsvpResponse, 'not_responded'>, eventKey: string) => void;
  onEventMaterialized: (trackedEventId: string) => void;
}) {
  const { auth, childEvents } = useScheduleEventDetailContext();
  const [materializing, setMaterializing] = useState(false);
  const [materializationError, setMaterializationError] = useState('');
  const matchingChildEvents = childEvents.filter((childEvent) => (
    childEvent.teamId === event.teamId && childEvent.id === event.id && Boolean(childEvent.childId) && childEvent.isLinkedParentChild === true
  ));
  const savedNotesDiffer = new Set(matchingChildEvents.map((childEvent) => String(childEvent.myRsvpNote || '').trim())).size > 1;
  const [individualMode, setIndividualMode] = useState(savedNotesDiffer);
  const [sharedNoteExplicitlyChosen, setSharedNoteExplicitlyChosen] = useState(!savedNotesDiffer);
  useEffect(() => {
    setIndividualMode(savedNotesDiffer);
    setSharedNoteExplicitlyChosen(!savedNotesDiffer);
  }, [event.id, event.teamId, savedNotesDiffer]);
  const familyRsvpAvailable = event.isLinkedParentChild === true && matchingChildEvents.length > 1 && matchingChildEvents.every((childEvent) => canSubmitScheduleEventRsvp(childEvent));
  const useFamilyRsvp = familyRsvpAvailable && !individualMode;
  const familyResponses = new Set(matchingChildEvents.map((childEvent) => normalizeRsvpResponse(childEvent.myRsvp)));
  const visibleRsvp = useFamilyRsvp && familyResponses.size === 1
    ? normalizeRsvpResponse(matchingChildEvents[0]?.myRsvp)
    : useFamilyRsvp
      ? 'not_responded'
      : rsvp;
  const familyNames = matchingChildEvents.map((childEvent) => childEvent.childName).filter(Boolean);
  const familyQuestion = familyNames.length === 2
    ? `Are ${familyNames[0]} and ${familyNames[1]} going?`
    : `Are all ${familyNames.length} children going?`;
  const rsvpWorkflow = useScheduleEventRsvp({
    availabilityNote,
    applyToAllChildren: useFamilyRsvp,
    sharedNoteExplicitlyChosen,
    onSaved: onRsvpSaved
  });
  const staffRsvpEventScopeKey = `${event.teamId}:${event.id}`;
  const staffRsvpLoader = useMemo(() => createStaffRsvpAvailabilityLoader(staffRsvpEventScopeKey), [staffRsvpEventScopeKey]);
  const staffRsvp = useStaffRsvpBreakdown(staffRsvpLoader);
  const showTeamRsvpTools = event.isDbGame && Boolean(event.isTeamAdmin || event.isTeamRsvpReminderManager);
  const rsvpCapability = getScheduleEventRsvpCapability(event);
  const isCalendarOnly = rsvpCapability === 'calendar_only';
  const availabilityPresentation = rsvpCapability === 'calendar_only'
    ? { label: 'Calendar only', className: 'border-gray-200 bg-gray-100 text-gray-700' }
    : rsvpCapability === 'locked' || rsvpCapability === 'ended'
      ? { label: rsvpCapability === 'ended' ? 'Event ended' : 'Closed', className: 'border-gray-200 bg-gray-100 text-gray-700' }
      : rsvpCapability === 'cancelled'
        ? { label: 'Cancelled', className: 'border-rose-200 bg-rose-50 text-rose-700' }
        : rsvpCapability === 'untracked'
          ? { label: 'Unavailable', className: 'border-gray-200 bg-gray-100 text-gray-700' }
          : { label: rsvpLabels[visibleRsvp], className: rsvpBadgeClasses[visibleRsvp] };
  const availabilitySummary = showTeamRsvpTools ? (staffRsvp.breakdown?.counts || event.rsvpSummary) : event.rsvpSummary;

  return (
    <section className="app-card overflow-hidden p-0">
      <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-3 py-2.5 sm:px-4">
        <div className="min-w-0">
          <h2 className="app-section-title">Availability</h2>
          <div className="mt-0.5 text-xs font-semibold text-gray-500">{formatRsvpSummary(availabilitySummary)}</div>
        </div>
        <span className={`mt-0.5 inline-flex min-h-6 flex-none items-center rounded-full border px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] ${availabilityPresentation.className}`}>
          {availabilityPresentation.label}
        </span>
      </div>
      {familyRsvpAvailable ? (
        <div data-testid="family-rsvp-controls" className="flex flex-wrap items-center justify-between gap-2 border-b border-primary-100 bg-primary-50 px-3 py-2.5 sm:px-4">
          <div className="min-w-0">
            <div className="text-xs font-black text-primary-900">{useFamilyRsvp ? 'Family response' : `Responding for ${event.childName}`}</div>
            <div className="mt-0.5 text-xs font-semibold text-primary-700">
              {useFamilyRsvp
                ? savedNotesDiffer
                  ? 'Choose one shared note before responding together.'
                  : `One choice updates ${familyNames.join(' and ')}.`
                : savedNotesDiffer
                  ? 'Saved notes differ, so responses start separately. Use the player switcher above to choose a child.'
                  : 'Use the player switcher above to choose a child.'}
            </div>
          </div>
          <button
            type="button"
            className="min-h-8 rounded-full border border-primary-200 bg-white px-3 text-xs font-black text-primary-700 transition hover:border-primary-300 hover:bg-primary-100"
            onClick={() => {
              if (useFamilyRsvp) {
                setIndividualMode(true);
                return;
              }
              if (savedNotesDiffer) {
                onAvailabilityNoteChange('');
                setSharedNoteExplicitlyChosen(false);
              }
              setIndividualMode(false);
            }}
          >
            {useFamilyRsvp ? 'Set individually' : 'Respond together'}
          </button>
        </div>
      ) : null}
      {rsvpWorkflow.canSubmit ? (
        <>
          {rsvpWorkflow.requiresSharedNoteChoice ? (
            <div className="border-b border-amber-200 bg-amber-50 px-3 py-2.5 text-xs font-semibold text-amber-900 sm:px-4">
              Enter a shared note below, or{' '}
              <button
                type="button"
                className="font-black underline underline-offset-2"
                onClick={() => setSharedNoteExplicitlyChosen(true)}
              >
                use no shared note
              </button>.
            </div>
          ) : null}
          <QuickAvailabilityPanel
            event={event}
            rsvp={visibleRsvp}
            canSubmitRsvp={!rsvpWorkflow.requiresSharedNoteChoice}
            canEditAvailabilityNote={rsvpWorkflow.canSubmit}
            submitting={rsvpWorkflow.submitting}
            availabilityNote={availabilityNote}
            onAvailabilityNoteChange={(note) => {
              onAvailabilityNoteChange(note);
              if (useFamilyRsvp && savedNotesDiffer) setSharedNoteExplicitlyChosen(true);
            }}
            onSubmit={rsvpWorkflow.submit}
            question={useFamilyRsvp ? familyQuestion : undefined}
          />
        </>
      ) : (
        <>
          <ReadOnlyAvailabilityPanel event={event} rsvp={visibleRsvp} />
          {isCalendarOnly ? (
            <div className="border-b border-gray-200 bg-white px-3 py-3 sm:px-4">
              {event.isTeamAdmin ? (
                <>
                  <p className="text-sm font-semibold leading-5 text-gray-600">Create a tracked copy of this event so families can respond. The imported calendar entry will be hidden after the tracked copy loads.</p>
                  <button
                    type="button"
                    className="secondary-button mt-3 !min-h-11 text-sm"
                    disabled={materializing}
                    onClick={async () => {
                      const eventLabel = event.type === 'practice' ? 'practice' : 'game';
                      if (!window.confirm(`Enable RSVP for this imported ${eventLabel}? This adds a tracked copy to the team schedule so families can respond.`)) return;
                      setMaterializationError('');
                      setMaterializing(true);
                      try {
                        const trackedEventId = await enableRsvpForImportedCalendarEvent(event, auth.user);
                        onEventMaterialized(trackedEventId);
                      } catch (nextError: any) {
                        setMaterializationError(nextError?.message || 'Unable to enable RSVP for this event.');
                      } finally {
                        setMaterializing(false);
                      }
                    }}
                  >
                    {materializing ? 'Enabling RSVP…' : 'Enable RSVP'}
                  </button>
                </>
              ) : (
                <p className="text-sm font-semibold leading-5 text-gray-600">Ask a team owner or admin to enable RSVP for this event.</p>
              )}
              {materializationError ? <div className="mt-2"><Status tone="error" message={materializationError} /></div> : null}
            </div>
          ) : null}
        </>
      )}
      <div className="px-3 pb-3 sm:px-4">
        {rsvpWorkflow.message ? <Status tone="success" message={rsvpWorkflow.message} /> : null}
        {rsvpWorkflow.error ? <div className="mt-2"><Status tone="error" message={rsvpWorkflow.error} /></div> : null}
        {attentionItems.length > 0 || visibleRsvp !== 'not_responded' ? (
          <AttentionPanel items={attentionItems} onSelectSection={onSelectSection} />
        ) : null}
        {showTeamRsvpTools ? (
          <TeamRsvpToolsDisclosure key={event.eventKey} summary={availabilitySummary}>
            <StaffRsvpBreakdownPanel
              breakdown={staffRsvp.breakdown}
              loading={staffRsvp.loading}
              error={staffRsvp.error}
              submittingPlayerId={staffRsvp.submittingPlayerId}
              status={staffRsvp.status}
              onOverride={staffRsvp.submitOverride}
            />
            <StaffRsvpReminderPanel refreshToken={staffRsvp.refreshToken} staffRsvpLoader={staffRsvpLoader} />
            <AvailabilityNotesList event={event} />
          </TeamRsvpToolsDisclosure>
        ) : (
          <AvailabilityNotesList event={event} />
        )}
      </div>
    </section>
  );
}


function formatAssignment(assignment?: { role?: string; value?: string; claim?: { claimedByName?: string } | null }) {
  if (!assignment) return 'None posted';
  if (assignment.claim?.claimedByName) return `${assignment.role || 'Role'}: ${assignment.claim.claimedByName}`;
  if (assignment.value) return `${assignment.role || 'Role'}: ${assignment.value}`;
  if (assignment.role) return `${assignment.role}: Open`;
  return 'None posted';
}

function getAttentionItems(event: ParentScheduleEvent, rsvp: RsvpResponse): AttentionItem[] {
  const items: AttentionItem[] = [];

  if (canSubmitScheduleEventRsvp(event) && rsvp === 'not_responded') {
    items.push({
      title: 'Set availability',
      detail: `${event.childName} still needs an RSVP for this ${event.type}.`,
      section: 'availability'
    });
  }

  const openAssignments = event.assignments.filter(isScheduleAssignmentOpen);
  if (openAssignments.length) {
    items.push({
      title: 'Review assignments',
      detail: `${openAssignments.length} ${openAssignments.length === 1 ? 'assignment is' : 'assignments are'} still open.`,
      section: 'assignments'
    });
  }

  if ((event.rideshareSummary?.requests || 0) > 0) {
    items.push({
      title: 'Check rideshare',
      detail: `${event.rideshareSummary?.requests || 0} ${event.rideshareSummary?.requests === 1 ? 'ride request needs' : 'ride requests need'} attention.`,
      section: 'rideshare'
    });
  }

  if (event.type === 'practice' && event.practiceHomePacketSummary) {
    items.push({
      title: 'Practice packet ready',
      detail: `${event.practiceHomePacketSummary}. Review the drills and mark completion for ${event.childName}.`,
      section: 'game'
    });
  }

  return items;
}

function getEventBriefPieces(event: ParentScheduleEvent) {
  const scoreLabel = getScoreLabel(event);
  const statusLabel = getEventStatusLabel(event);

  return [
    event.isCancelled ? 'Cancelled' : '',
    scoreLabel ? (statusLabel === 'Live now' ? scoreLabel : `Final ${scoreLabel}`) : '',
    event.isHome === true ? 'Home' : event.isHome === false ? 'Away' : '',
    event.kitColor ? `${event.kitColor} kit` : '',
    event.seasonLabel ? event.seasonLabel : '',
    event.competitionType ? event.competitionType : '',
    event.isImported ? 'Imported' : '',
    event.practiceHomePacketSummary ? `Packet: ${event.practiceHomePacketSummary}` : ''
  ].filter(Boolean).slice(0, 6);
}

function formatHeroTime(event: ParentScheduleEvent) {
  if (event.arrivalTime) {
    return `Arrive ${formatEventTimeLabel(event.arrivalTime)} · Starts ${formatEventTimeLabel(event.date)}`;
  }
  return `Starts ${formatEventTimeLabel(event.date)}`;
}

function getPracticePacketBlocks(packet?: ParentPracticePacket | null) {
  return Array.isArray(packet?.homePacket?.blocks) ? packet.homePacket.blocks : [];
}

function getPracticePacketTotalMinutes(packet: ParentPracticePacket) {
  const blocks = getPracticePacketBlocks(packet);
  return packet.homePacket.totalMinutes || blocks.reduce((sum, block) => sum + (Number.parseInt(String(block?.duration || 0), 10) || 0), 0);
}

function formatPracticePacketDuration(duration: unknown) {
  return Number.parseInt(String(duration || 0), 10) || 0;
}

function toDateInputValue(value: Date | string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    const normalized = value.trim();
    const utcCalendarDateMatch = normalized.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.\d+)?Z)?$/i);
    if (utcCalendarDateMatch) return utcCalendarDateMatch[1];
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const useUtcCalendarDate = date.getUTCHours() === 0
    && date.getUTCMinutes() === 0
    && date.getUTCSeconds() === 0
    && date.getUTCMilliseconds() === 0;
  if (useUtcCalendarDate) {
    return `${date.getUTCFullYear()}-${padDatePart(date.getUTCMonth() + 1)}-${padDatePart(date.getUTCDate())}`;
  }
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`;
}

function getCompletedPacketChildIds(completions: PracticePacketCompletion[]) {
  return new Set((Array.isArray(completions) ? completions : [])
    .filter((completion) => completion.status === 'completed')
    .map((completion) => completion.childId)
    .filter(Boolean) as string[]);
}

function upsertPacketCompletion(completions: PracticePacketCompletion[], completion: PracticePacketCompletion) {
  const next = (Array.isArray(completions) ? completions : [])
    .filter((existing) => !(existing.childId === completion.childId && existing.parentUserId === completion.parentUserId));
  next.push(completion);
  return next;
}

function getEventStatusLabel(event: ParentScheduleEvent) {
  const liveStatus = String(event.liveStatus || '').toLowerCase();
  const status = String(event.status || '').toLowerCase();
  if (event.isCancelled || status === 'cancelled' || status === 'canceled'
    || liveStatus === 'cancelled' || liveStatus === 'canceled') return 'Cancelled';
  if (isFinalGame(event) || isFinalGame(event.rawReplayLifecycle)) return 'Final';
  if (isActiveGameForLive(event)) return 'Live now';
  if (!event.isDbGame) return 'Calendar';
  return event.type === 'practice' ? 'Scheduled' : 'Upcoming';
}

function getEventStatusClasses(event: ParentScheduleEvent) {
  const label = getEventStatusLabel(event);
  if (label === 'Live now') return 'border-rose-200 bg-rose-50 text-rose-700';
  if (label === 'Final') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (label === 'Cancelled') return 'border-gray-200 bg-gray-100 text-gray-600';
  if (label === 'Calendar') return 'border-amber-200 bg-amber-50 text-amber-800';
  return 'border-primary-200 bg-primary-50 text-primary-700';
}

const pastScheduledGameScoreCutoffMs = 3 * 60 * 60 * 1000;

function getScoreLabel(event: ParentScheduleEvent) {
  if (event.type !== 'game') return '';
  if (event.homeScore === null || event.homeScore === undefined || event.awayScore === null || event.awayScore === undefined) return '';
  const status = String(event.status || '').trim().toLowerCase();
  const liveStatus = String(event.liveStatus || '').trim().toLowerCase();
  if (event.isCancelled || ['cancelled', 'canceled'].includes(status)
    || ['cancelled', 'canceled'].includes(liveStatus)) return '';
  const isLive = isScheduleEventLiveNow(event);
  const isCompleted = status === 'completed' || status === 'final' || liveStatus === 'completed' || liveStatus === 'final';
  const isPastScheduledResult = event.date.getTime() < Date.now() - pastScheduledGameScoreCutoffMs;
  if (!isLive && !isCompleted && !isPastScheduledResult) return '';
  return `${event.homeScore}-${event.awayScore}`;
}
