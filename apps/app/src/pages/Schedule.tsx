import { ResourcePacketQueue } from '../components/schedule/ResourcePacketQueue';
import { EventDeleteControl } from '../components/schedule/EventDeleteControl';
import { resourcePacketsAvailable } from '../lib/resourcePacketsService';
import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { AlertCircle, CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, Copy, Download, Filter, ListChecks, MapPin, MessageCircle, RefreshCw, Sparkles } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Modal } from '../components/Modal';
import { SchedulePageSkeleton } from '../components/PageSkeletons';
import { PullToRefresh } from '../components/PullToRefresh';
import { hasFamilyScheduleAccess, hasStaffScheduleAccess, ScheduleRoleSubmenu } from '../components/ScheduleRoleSubmenu';
import { useScheduleAccessReporter } from '../components/ScheduleAccessReporting';
import {
  hydrateParentScheduleRsvps,
  loadParentSchedule,
  loadParentScheduleScope,
  submitParentScheduleRsvp,
  submitParentScheduleRsvpForChildren,
  type ParentScheduleChild,
  type ParentScheduleLoadResult,
  type ParentScheduleStaffTeam
} from '../lib/scheduleService';
import { getCachedAppData, getParentScheduleSummaryCacheKey, loadCachedAppData } from '../lib/appDataCache';
import { toAppServiceError, type AppServiceError } from '../lib/appErrors';
import { createLogger } from '../lib/logger';
import { startAppInitialLoadTimer } from '../lib/telemetry';
import { recordFirstMeaningfulRender, startScreenMountTimer } from '../lib/uxTiming';
import { completeParentCoreWorkflowTimer } from '../lib/parentWorkflowTiming';
import { exportCalendarIcsFile, openPublicUrl } from '../lib/publicActions';
import { useViewLoadTimer } from '../lib/viewLoadTiming';
import { buildPrivateAiLaunchPath } from '../lib/privateAiLaunch';
import { useAsyncOperation } from '../lib/useAsyncOperation';
import { useRefreshOnResume } from '../lib/useRefreshOnResume';
import { useShellLayout } from '../lib/useShellLayout';
import {
  buildScheduleIcs,
  buildScheduleAgendaText,
  getScheduleEventRsvpCapability,
  filterParentScheduleEvents,
  formatEventDateLabel,
  formatEventTimeLabel,
  getCalendarScheduleEntries,
  getEventOpenAssignmentCount,
  getGenericEventDetailPath,
  getScheduledEventDeleteKind,
  getManageableScheduleTeamOptions,
  getParentScheduleTeamOptions,
  getScheduleEventDetailPath,
  getScheduleLocationLabel,
  getWindowedCalendarScheduleEntries,
  getWindowedPracticePacketRows,
  isScheduleEventAvailabilityNeeded,
  getScheduleTitle,
  getScheduleTournamentInfo,
  getScheduleMapHref,
  getScheduleForecastHref,
  normalizeRsvpResponse,
  type CalendarScheduleEntry,
  type ParentScheduleEvent,
  type ParentScheduleFilter,
  type ParentScheduleTeamOption,
  type PracticePacketScheduleRow,
  type RsvpResponse,
  type ScheduleTimeRange,
  type ScheduleTournamentInfo,
  type ScheduleTournamentStandingRow,
  type ScheduleViewMode
} from '../lib/scheduleLogic';
import type { AuthState } from '../lib/types';
import { loadScheduleStaffTools } from '../components/schedule/loadScheduleStaffTools';
import {
  applyBulkRsvpResponse,
  getBulkRsvpCandidates,
  getInitialBulkRsvpCandidates,
  getBulkRsvpNoteReadyCandidates,
  getBulkRsvpResultMessage,
  getNeededBulkRsvpEventKeys,
  groupBulkRsvpSubmissions,
  maxBulkRsvpEvents,
  runBulkRsvpSubmissionQueue
} from '../lib/bulkRsvp';

const logger = createLogger('schedule');

const filterOptions: Array<{ value: ParentScheduleFilter; label: string }> = [
  { value: 'upcoming-all', label: 'All Upcoming' },
  { value: 'upcoming-games', label: 'Upcoming Games' },
  { value: 'upcoming-practices', label: 'Upcoming Practices' },
  { value: 'availability', label: 'Availability' },
  { value: 'recent-results', label: 'Recent Results' },
  { value: 'past-all', label: 'Past Events' }
];

const timeRangeOptions: Array<{ value: ScheduleTimeRange; label: string }> = [
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'all', label: 'All' }
];
const scheduleViewModes: ScheduleViewMode[] = ['list', 'compact', 'calendar', 'packets'];
const scheduleFilterValues = filterOptions.map((option) => option.value);
const scheduleTimeRangeValues = timeRangeOptions.map((option) => option.value);

const upcomingListPageSize = 10;
const pastListPageSize = 10;
const pastScheduleCutoffMs = 3 * 60 * 60 * 1000;
const pastScheduleHistoryPageWindowMs = 365 * 24 * 60 * 60 * 1000;
const pastScheduleInitialHistoryWindowMs = 400 * 24 * 60 * 60 * 1000;

type ScheduleScope = 'family' | 'staff';

const rsvpLabels: Record<RsvpResponse, string> = {
  going: 'Going',
  maybe: 'Maybe',
  not_going: "Can't go",
  not_responded: 'RSVP needed'
};

const rsvpBadgeClasses: Record<RsvpResponse, string> = {
  going: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  maybe: 'border-amber-200 bg-amber-50 text-amber-700',
  not_going: 'border-rose-200 bg-rose-50 text-rose-700',
  not_responded: 'border-primary-200 bg-primary-50 text-primary-700'
};

function getScheduleViewFromQuery(value: string | null): ScheduleViewMode | null {
  const normalized = String(value || '').trim().toLowerCase();
  return scheduleViewModes.includes(normalized as ScheduleViewMode) ? normalized as ScheduleViewMode : null;
}

function getScheduleFilterFromQuery(value: string | null): ParentScheduleFilter | null {
  const normalized = String(value || '').trim().toLowerCase();
  return scheduleFilterValues.includes(normalized as ParentScheduleFilter) ? normalized as ParentScheduleFilter : null;
}

function getScheduleTimeRangeFromQuery(value: string | null): ScheduleTimeRange | null {
  const normalized = String(value || '').trim().toLowerCase();
  return scheduleTimeRangeValues.includes(normalized as ScheduleTimeRange) ? normalized as ScheduleTimeRange : null;
}

function applyAuthoritativeScheduleScope(
  events: ParentScheduleEvent[],
  children: ParentScheduleChild[],
  staffTeams: ParentScheduleStaffTeam[]
) {
  // A retained sibling or a staff role can keep a team accessible after
  // one child's link was revoked. A family row still needs that exact link.
  const linkedPlayers = new Map<string, Set<string>>();
  for (const child of children) {
    const players = linkedPlayers.get(child.teamId) ?? new Set<string>();
    players.add(child.playerId);
    linkedPlayers.set(child.teamId, players);
  }
  const staffTeamIds = new Set(staffTeams.map((team) => team.teamId));
  return events
    .filter((event) => {
      if (event.isLinkedParentChild === false) return staffTeamIds.has(event.teamId);
      const players = linkedPlayers.get(event.teamId);
      // Legacy team-wide rows have neither a child ID nor a linkage flag.
      if (event.isLinkedParentChild == null && !event.childId) return !!players || staffTeamIds.has(event.teamId);
      return players?.has(event.childId);
    })
    .map((event) => {
      const isTeamStaff = staffTeamIds.has(event.teamId);
      return event.isTeamStaff === isTeamStaff ? event : { ...event, isTeamStaff };
    });
}

function mergePartialScheduleScope(
  currentChildren: ParentScheduleChild[],
  currentEvents: ParentScheduleEvent[],
  currentStaffTeams: ParentScheduleStaffTeam[],
  partialChildren: ParentScheduleChild[],
  partialStaffTeams: ParentScheduleStaffTeam[]
) {
  const childrenByKey = new Map(
    currentChildren.map((child) => [`${child.teamId}::${child.playerId}`, child])
  );
  partialChildren.forEach((child) => {
    childrenByKey.set(`${child.teamId}::${child.playerId}`, child);
  });

  const staffTeamsById = new Map(currentStaffTeams.map((team) => [team.teamId, team]));
  partialStaffTeams.forEach((team) => {
    staffTeamsById.set(team.teamId, team);
  });
  const mergedStaffTeams = [...staffTeamsById.values()];
  const discoveredStaffTeamIds = new Set(partialStaffTeams.map((team) => team.teamId));

  return {
    children: [...childrenByKey.values()],
    events: currentEvents.map((event) => (
      discoveredStaffTeamIds.has(event.teamId) && event.isTeamStaff !== true
        ? { ...event, isTeamStaff: true }
        : event
    )),
    staffTeams: mergedStaffTeams
  };
}

function resolveScheduleScope(
  auth: AuthState,
  requestedScope: string | null,
  childCount: number,
  staffTeamCount: number
): ScheduleScope {
  const hasFamilyAccess = hasFamilyScheduleAccess(auth) || childCount > 0;
  const hasStaffAccess = hasStaffScheduleAccess(auth) || staffTeamCount > 0;
  if (requestedScope === 'staff' && hasStaffAccess) return 'staff';
  if (requestedScope === 'family' && hasFamilyAccess) return 'family';
  return hasStaffAccess && !hasFamilyAccess ? 'staff' : 'family';
}

export function Schedule({ auth }: { auth: AuthState }) {
  const [searchParams] = useSearchParams();
  const { isDesktopWeb } = useShellLayout();
  const reportScheduleAccess = useScheduleAccessReporter();
  const requestedScheduleScope = searchParams.get('scope');
  const staffSection = String(searchParams.get('staffSection') || '').trim();
  const [filter, setFilter] = useState<ParentScheduleFilter>(() => getScheduleFilterFromQuery(searchParams.get('filter')) || 'upcoming-all');
  const [view, setView] = useState<ScheduleViewMode>(() => getScheduleViewFromQuery(searchParams.get('view')) || 'list');
  const [selectedPlayerId, setSelectedPlayerId] = useState(() => String(searchParams.get('playerId') || '').trim());
  const [selectedTeamId, setSelectedTeamId] = useState(() => String(searchParams.get('teamId') || '').trim());
  const [timeRange, setTimeRange] = useState<ScheduleTimeRange>(() => getScheduleTimeRangeFromQuery(searchParams.get('range')) || 'all');
  const [children, setChildren] = useState<ParentScheduleChild[]>([]);
  const [events, setEvents] = useState<ParentScheduleEvent[]>([]);
  const [staffTeams, setStaffTeams] = useState<ParentScheduleStaffTeam[]>([]);
  const hasFamilyAccess = hasFamilyScheduleAccess(auth) || children.length > 0;
  const hasStaffAccess = hasStaffScheduleAccess(auth) || staffTeams.length > 0;
  const scheduleScope = resolveScheduleScope(
    auth,
    requestedScheduleScope,
    children.length,
    staffTeams.length
  );
  const [scheduleLoadError, setScheduleLoadError] = useState<AppServiceError | null>(null);
  const {
    loading: scheduleReadLoading,
    error: scheduleReadError,
    clearError: clearScheduleReadError,
    run: runScheduleRead
  } = useAsyncOperation();
  const {
    loading: loadingPastHistory,
    run: runPastHistoryRead
  } = useAsyncOperation();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportPending, setExportPending] = useState(false);
  const [visibleListCount, setVisibleListCount] = useState(upcomingListPageSize);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const today = new Date();
    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [desktopAdvancedControlsOpen, setDesktopAdvancedControlsOpen] = useState(false);
  const [desktopStaffToolsOpen, setDesktopStaffToolsOpen] = useState(false);
  const [mobileStaffToolsOpen, setMobileStaffToolsOpen] = useState(false);
  const [staffToolsRequested, setStaffToolsRequested] = useState(false);
  const [bulkRsvpOpen, setBulkRsvpOpen] = useState(false);
  const [bulkRsvpResult, setBulkRsvpResult] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const [bulkRsvpFullScopeRequested, setBulkRsvpFullScopeRequested] = useState(false);
  const [bulkRsvpFullScopePending, setBulkRsvpFullScopePending] = useState(false);
  const [bulkRsvpFullScopeKey, setBulkRsvpFullScopeKey] = useState('');
  const [attemptedRsvpEventKeys, setAttemptedRsvpEventKeys] = useState<Set<string>>(() => new Set());
  const [bulkRsvpOpenRequested, setBulkRsvpOpenRequested] = useState(false);
  const [rsvpHydrationPending, setRsvpHydrationPending] = useState(true);
  const [loadedScheduleUserId, setLoadedScheduleUserId] = useState<string | null>(null);
  const [pastHistoryHasMore, setPastHistoryHasMore] = useState(false);
  const hasLoadedScheduleRef = useRef(false);
  const hasStartedInitialScheduleLoadRef = useRef(false);
  const pastHistoryLoadedRef = useRef(false);
  const childrenRef = useRef<ParentScheduleChild[]>([]);
  const eventsRef = useRef<ParentScheduleEvent[]>([]);
  const staffTeamsRef = useRef<ParentScheduleStaffTeam[]>([]);
  const activeScheduleScopeRef = useRef<ScheduleScope>(scheduleScope);
  activeScheduleScopeRef.current = scheduleScope;
  const activeUserIdRef = useRef<string | null>(auth.user?.uid || null);
  const scheduleRefreshVersionRef = useRef(0);
  activeUserIdRef.current = auth.user?.uid || null;
  const rsvpHydrationScopeVersionRef = useRef(0);
  const lastRsvpHydrationScopeRef = useRef('');
  const hydratedRsvpEventKeysRef = useRef(new Set<string>());
  const inFlightRsvpEventKeysRef = useRef(new Map<string, string>());
  const activeRsvpHydrationCountsRef = useRef(new Map<string, number>());
  const bulkRsvpQueryHandledRef = useRef(false);
  const bulkRsvpScopeRef = useRef<{ key: string; eventKeys: string[] }>({ key: '', eventKeys: [] });
  const pendingRsvpEventKeysRef = useRef(new Set<string>());
  const exportPendingRef = useRef(false);
  const updateScheduleEvents = (updater: (current: ParentScheduleEvent[]) => ParentScheduleEvent[]) => {
    const nextEvents = updater(eventsRef.current);
    eventsRef.current = nextEvents;
    setEvents(nextEvents);
  };
  const applyScheduleResult = (data: { children: ParentScheduleChild[]; events: ParentScheduleEvent[]; staffTeams?: ParentScheduleStaffTeam[]; }) => {
    childrenRef.current = data.children;
    eventsRef.current = data.events;
    staffTeamsRef.current = data.staffTeams ?? [];
    activeScheduleScopeRef.current = resolveScheduleScope(
      auth,
      requestedScheduleScope,
      data.children.length,
      staffTeamsRef.current.length
    );
    setChildren(data.children);
    setEvents(data.events);
    setStaffTeams(staffTeamsRef.current);
  };

  const updateScheduleStaffTeams = (
    updater: (current: ParentScheduleStaffTeam[]) => ParentScheduleStaffTeam[]
  ) => {
    const nextStaffTeams = updater(staffTeamsRef.current);
    staffTeamsRef.current = nextStaffTeams;
    activeScheduleScopeRef.current = resolveScheduleScope(
      auth,
      requestedScheduleScope,
      childrenRef.current.length,
      nextStaffTeams.length
    );
    setStaffTeams(nextStaffTeams);
  };

  useEffect(() => {
    const userId = auth.user?.uid;
    if (!userId) {
      reportScheduleAccess(null);
      return;
    }
    reportScheduleAccess({
      userId,
      hasFamily: hasFamilyAccess,
      hasStaff: hasStaffAccess
    });
  }, [auth.user?.uid, hasFamilyAccess, hasStaffAccess, reportScheduleAccess]);

  useEffect(() => () => {
    reportScheduleAccess(null);
  }, [reportScheduleAccess]);

  const mergeScheduleResult = (data: { children: ParentScheduleChild[]; events: ParentScheduleEvent[]; }) => {
    const mergedChildren = [...childrenRef.current];
    const childKeys = new Set(mergedChildren.map((child) => `${child.teamId}::${child.playerId}`));
    data.children.forEach((child) => {
      const key = `${child.teamId}::${child.playerId}`;
      if (!childKeys.has(key)) {
        childKeys.add(key);
        mergedChildren.push(child);
      }
    });

    const mergedEvents = [...eventsRef.current];
    const eventKeys = new Set(mergedEvents.map((event) => event.eventKey));
    data.events.forEach((event) => {
      if (!eventKeys.has(event.eventKey)) {
        eventKeys.add(event.eventKey);
        mergedEvents.push(event);
      }
    });
    mergedEvents.sort((a, b) => a.date.getTime() - b.date.getTime());
    childrenRef.current = mergedChildren;
    eventsRef.current = mergedEvents;
    setChildren(mergedChildren);
    setEvents(mergedEvents);
  };

  const hydrateScheduleRsvpsInBackground = (
    result: { children: ParentScheduleChild[]; events: ParentScheduleEvent[] },
    {
      groupLimit = upcomingListPageSize,
      fullScope = false,
      candidateScope
    }: { groupLimit?: number; fullScope?: boolean; candidateScope?: ParentScheduleEvent[] } = {}
  ) => {
    const user = auth.user;
    if (!user) {
      setRsvpHydrationPending(false);
      return Promise.resolve(result);
    }
    const hydrationScopeKey = `${user.uid}::${selectedTeamId}::${selectedPlayerId}`;
    if (lastRsvpHydrationScopeRef.current !== hydrationScopeKey) {
      lastRsvpHydrationScopeRef.current = hydrationScopeKey;
      rsvpHydrationScopeVersionRef.current += 1;
    }
    const hydrationScopeVersion = rsvpHydrationScopeVersionRef.current;
    const hydrationRequestScopeKey = `${hydrationScopeKey}::${hydrationScopeVersion}`;
    const scopedEvents = candidateScope ?? filterParentScheduleEvents(result.events, {
      filter: 'upcoming-all',
      playerId: selectedPlayerId,
      teamId: selectedTeamId,
      timeRange: 'all'
    });
    const candidateEvents = getInitialBulkRsvpCandidates(
      scopedEvents,
      fullScope ? maxBulkRsvpEvents : groupLimit
    );
    const rsvpEvents = candidateEvents.filter((event) => {
      if (
        hydratedRsvpEventKeysRef.current.has(event.eventKey)
        || inFlightRsvpEventKeysRef.current.get(event.eventKey) === hydrationRequestScopeKey
      ) return false;
      return true;
    });
    if (!rsvpEvents.length) {
      setRsvpHydrationPending((activeRsvpHydrationCountsRef.current.get(hydrationRequestScopeKey) || 0) > 0);
      return Promise.resolve(result);
    }
    const reservedEventKeys = rsvpEvents.map((event) => event.eventKey);
    reservedEventKeys.forEach((eventKey) => {
      inFlightRsvpEventKeysRef.current.set(eventKey, hydrationRequestScopeKey);
    });
    activeRsvpHydrationCountsRef.current.set(
      hydrationRequestScopeKey,
      (activeRsvpHydrationCountsRef.current.get(hydrationRequestScopeKey) || 0) + 1
    );
    setRsvpHydrationPending(true);

    const mergeHydratedEvents = (hydratedEvents: ParentScheduleEvent[]) => {
      if (
        hydrationScopeVersion !== rsvpHydrationScopeVersionRef.current
        || lastRsvpHydrationScopeRef.current !== hydrationScopeKey
        || activeUserIdRef.current !== user.uid
      ) return;
      const hydratedByKey = new Map(hydratedEvents.map((event) => [event.eventKey, event]));
      updateScheduleEvents((current) => current.map((event) => {
        if (pendingRsvpEventKeysRef.current.has(event.eventKey)) return event;
        const hydrated = hydratedByKey.get(event.eventKey);
        return hydrated
          ? {
              ...event,
              myRsvp: hydrated.myRsvp,
              myRsvpNote: hydrated.myRsvpNote,
              myRsvpNoteHydrated: hydrated.myRsvpNoteHydrated
            }
          : event;
      }));
    };

    const hydrationPromise = (async () => {
      try {
        const hydrated = await hydrateParentScheduleRsvps(
          { children: result.children, events: rsvpEvents },
          user,
          { onProgress: mergeHydratedEvents }
        );
        if (
          hydrationScopeVersion === rsvpHydrationScopeVersionRef.current
          && lastRsvpHydrationScopeRef.current === hydrationScopeKey
          && activeUserIdRef.current === user.uid
        ) {
          reservedEventKeys.forEach((eventKey) => hydratedRsvpEventKeysRef.current.add(eventKey));
          mergeHydratedEvents(hydrated.events);
        }
        return hydrated;
      } catch (error) {
        logger.warn('Unable to hydrate schedule RSVPs in the background.', { error });
        return null;
      } finally {
        reservedEventKeys.forEach((eventKey) => {
          if (inFlightRsvpEventKeysRef.current.get(eventKey) === hydrationRequestScopeKey) {
            inFlightRsvpEventKeysRef.current.delete(eventKey);
          }
        });
        const remainingCount = Math.max(
          (activeRsvpHydrationCountsRef.current.get(hydrationRequestScopeKey) || 0) - 1,
          0
        );
        if (remainingCount) {
          activeRsvpHydrationCountsRef.current.set(hydrationRequestScopeKey, remainingCount);
        } else {
          activeRsvpHydrationCountsRef.current.delete(hydrationRequestScopeKey);
        }
        if (
          hydrationScopeVersion === rsvpHydrationScopeVersionRef.current
          && lastRsvpHydrationScopeRef.current === hydrationScopeKey
          && activeUserIdRef.current === user.uid
        ) {
          // A completed attempt can still leave notes unread. Track only rows
          // sent to hydration so untouched pages do not trigger a warning.
          setAttemptedRsvpEventKeys((current) => new Set([...current, ...reservedEventKeys]));
          setRsvpHydrationPending(remainingCount > 0);
        }
      }
    })();
    return hydrationPromise;
  };

  const buildPastScheduleRangeByTeam = () => {
    const cutoff = new Date(Date.now() - pastScheduleCutoffMs);
    const defaultHistoryBoundary = new Date(Date.now() - pastScheduleInitialHistoryWindowMs);
    const oldestPastEventByTeam = new Map<string, Date>();
    eventsRef.current.forEach((event) => {
      if (event.date >= cutoff) return;
      const currentOldest = oldestPastEventByTeam.get(event.teamId);
      if (!currentOldest || event.date < currentOldest) {
        oldestPastEventByTeam.set(event.teamId, event.date);
      }
    });

    const teamIds = Array.from(new Set([
      ...childrenRef.current.map((child) => child.teamId),
      ...(activeScheduleScopeRef.current === 'staff'
        ? staffTeamsRef.current.map((team) => team.teamId)
        : [])
    ].filter(Boolean)));
    if (!teamIds.length) {
      return null;
    }

    return Object.fromEntries(
      teamIds.map((teamId) => {
        const boundaryDate = oldestPastEventByTeam.get(teamId) || defaultHistoryBoundary;
        const endDate = new Date(boundaryDate.getTime() - 1);
        return [teamId, {
          startDate: new Date(endDate.getTime() - pastScheduleHistoryPageWindowMs),
          endDate
        }];
      })
    );
  };

  const loadPastSchedulePage = async () => {
    const user = auth.user;
    if (!user || loadingPastHistory) return false;
    const scheduleRangeByTeam = buildPastScheduleRangeByTeam();
    if (!scheduleRangeByTeam) {
      setPastHistoryHasMore(false);
      return false;
    }

    const loaded = await runPastHistoryRead(
      async () => {
        const beforeKeys = new Set(eventsRef.current.map((event) => event.eventKey));
        const result = await loadParentSchedule(user, {
          hydrateDetails: false,
          expandStaffPlayers: false,
          scheduleRangeByTeam
        });
        return {
          children: result.children,
          events: result.events.filter((event) => !beforeKeys.has(event.eventKey))
        };
      },
      {
        clearError: false,
        rethrow: false,
        onSuccess: (result) => {
          if (!result.events.length) {
            setPastHistoryHasMore(false);
            return;
          }
          mergeScheduleResult({ children: result.children, events: result.events });
          setPastHistoryHasMore(true);
        }
      }
    );

    return Boolean(loaded?.events.length);
  };

  const ensurePastSchedulePageLoaded = async (force = false) => {
    if (pastHistoryLoadedRef.current && !force) return;
    pastHistoryLoadedRef.current = true;
    setPastHistoryHasMore(true);
    const loaded = await loadPastSchedulePage();
    if (!loaded) {
      setPastHistoryHasMore(false);
    }
  };

  const hasLoadedSchedule = Boolean(auth.user?.uid) && loadedScheduleUserId === auth.user?.uid && hasLoadedScheduleRef.current;
  const isInitialScheduleLoad = Boolean(auth.user?.uid) && loadedScheduleUserId !== auth.user?.uid;

  useEffect(() => {
    const nextFilter = getScheduleFilterFromQuery(searchParams.get('filter'));
    if (nextFilter) setFilter(nextFilter);

    const nextView = getScheduleViewFromQuery(searchParams.get('view'));
    if (nextView) setView(nextView);

    const nextRange = getScheduleTimeRangeFromQuery(searchParams.get('range'));
    if (nextRange) setTimeRange(nextRange);

    setSelectedTeamId(String(searchParams.get('teamId') || '').trim());
    setSelectedPlayerId(String(searchParams.get('playerId') || '').trim());
  }, [searchParams]);

  const refreshSchedule = async (force = false, { forceStaffDiscovery = force } = {}) => {
    if (!auth.user) return null;
    rsvpHydrationScopeVersionRef.current += 1;
    lastRsvpHydrationScopeRef.current = '';
    hydratedRsvpEventKeysRef.current.clear();
    setAttemptedRsvpEventKeys(new Set());
    inFlightRsvpEventKeysRef.current.clear();
    activeRsvpHydrationCountsRef.current.clear();
    setBulkRsvpFullScopeKey('');
    clearScheduleReadError();
    setScheduleLoadError(null);
    setStatusMessage(null);
    const hasExistingSchedule = hasLoadedScheduleRef.current;
    const initialLoadTimer = !hasExistingSchedule
      ? startAppInitialLoadTimer('schedule', { route: 'schedule' })
      : null;
    const timer = startScreenMountTimer('schedule', {
      force,
      hasExistingSchedule
    });
    const cacheKey = getParentScheduleSummaryCacheKey(auth.user.uid);
    const scheduleCacheTtlMs = 60 * 1000 * 5;
    const scheduleCacheOptions = { ttlMs: scheduleCacheTtlMs, force };
    const cached = getCachedAppData(cacheKey);
    const requestedUserId = auth.user.uid;
    const refreshVersion = ++scheduleRefreshVersionRef.current;
    let refreshedChildren: ParentScheduleChild[] | null = null;
    let refreshedStaffTeams: ParentScheduleStaffTeam[] | null = null;
    let partialScopeChildren: ParentScheduleChild[] = [];
    let partialScopeStaffTeams: ParentScheduleStaffTeam[] = [];
    // Event freshness is independent of the verified staff discovery TTL.
    const parentScopePromise = loadParentScheduleScope(auth.user, { force: forceStaffDiscovery }).catch(() => null);
    void parentScopePromise
      .then((parentScope) => {
        if (!parentScope) return;
        if (activeUserIdRef.current !== requestedUserId) return;
        if (scheduleRefreshVersionRef.current !== refreshVersion) return;
        if (parentScope.isPartial === true || parentScope.staffTeamsPartial === true) {
          partialScopeChildren = parentScope.children ?? [];
          partialScopeStaffTeams = parentScope.staffTeams ?? [];
          const mergedScope = mergePartialScheduleScope(
            childrenRef.current,
            eventsRef.current,
            [],
            partialScopeChildren,
            partialScopeStaffTeams
          );
          childrenRef.current = mergedScope.children;
          setChildren(mergedScope.children);
          updateScheduleStaffTeams((currentStaffTeams) => (
            mergePartialScheduleScope(
              childrenRef.current,
              eventsRef.current,
              currentStaffTeams,
              [],
              partialScopeStaffTeams
            ).staffTeams
          ));
          updateScheduleEvents(() => mergedScope.events);
          return;
        }
        refreshedChildren = parentScope.children ?? [];
        refreshedStaffTeams = parentScope.staffTeams ?? [];
        childrenRef.current = refreshedChildren;
        staffTeamsRef.current = refreshedStaffTeams;
        activeScheduleScopeRef.current = resolveScheduleScope(
          auth,
          requestedScheduleScope,
          refreshedChildren.length,
          refreshedStaffTeams.length
        );
        setChildren(refreshedChildren);
        setStaffTeams(refreshedStaffTeams);
        updateScheduleEvents((currentEvents) => applyAuthoritativeScheduleScope(
          currentEvents,
          refreshedChildren!,
          refreshedStaffTeams!
        ));
        if (
          hasLoadedScheduleRef.current
          && selectedTeamId
          && !refreshedChildren.some((child) => child.teamId === selectedTeamId)
          && !eventsRef.current.some((event) => event.teamId === selectedTeamId)
          && !refreshedStaffTeams.some((team) => team.teamId === selectedTeamId)
        ) {
          setSelectedTeamId('');
        }
      });

    const reconcileScope = (result: ParentScheduleLoadResult) => refreshedStaffTeams === null
      ? mergePartialScheduleScope(
          result.children,
          result.events,
          result.staffTeams ?? [],
          partialScopeChildren,
          partialScopeStaffTeams
        )
      : {
          ...result,
          children: refreshedChildren!,
          events: applyAuthoritativeScheduleScope(result.events, refreshedChildren!, refreshedStaffTeams),
          staffTeams: refreshedStaffTeams
        };

    return runScheduleRead(
      () => loadCachedAppData(
          cacheKey,
          async () => {
            const parentScope = await parentScopePromise;
            return loadParentSchedule(auth.user, {
              hydrateDetails: false,
              expandStaffPlayers: false,
              force: forceStaffDiscovery,
              ...(parentScope && parentScope.isPartial !== true && parentScope.staffTeamsPartial !== true ? { parentScope } : {}),
              onPartial: (partialResult) => {
                if (activeUserIdRef.current !== requestedUserId) return;
                if (scheduleRefreshVersionRef.current !== refreshVersion) return;
                if (!partialResult.events.length && eventsRef.current.length) return;
                applyScheduleResult(partialResult);
              }
            });
          },
          {
            ...scheduleCacheOptions,
            shouldCache: (loadedResult) => loadedResult?.isPartial !== true
          }
        ),
      {
        getErrorMessage: (loadError) => {
          return getScheduleLoadErrorMessage(toAppServiceError(loadError, 'Unable to load schedule.'), hasExistingSchedule);
        },
        rethrow: false,
        onSuccess: (result) => {
          if (
            activeUserIdRef.current !== requestedUserId
            || scheduleRefreshVersionRef.current !== refreshVersion
          ) {
            timer.cancel({ reason: 'superseded' });
            initialLoadTimer?.cancel({ reason: 'superseded' });
            return;
          }
          const authoritativeResult = reconcileScope(result);
          hasLoadedScheduleRef.current = true;
          setLoadedScheduleUserId(auth.user?.uid || null);
          setScheduleLoadError(null);
          applyScheduleResult(authoritativeResult);
          hydrateScheduleRsvpsInBackground(authoritativeResult);
          completeParentCoreWorkflowTimer('schedule', {
            targetPage: 'schedule',
            teamId: selectedTeamId || '',
            playerId: selectedPlayerId || '',
            filter,
            view,
            eventCount: result.events.length,
            completedRoute: '/schedule'
          });

          if (filter === 'past-all') {
            pastHistoryLoadedRef.current = false;
            setPastHistoryHasMore(true);
            void ensurePastSchedulePageLoaded(true);
          }

          if (selectedPlayerId && !authoritativeResult.children.some((child) => child.playerId === selectedPlayerId)) {
            setSelectedPlayerId('');
          }
          if (
            selectedTeamId
            && refreshedStaffTeams !== null
            && !authoritativeResult.children.some((child) => child.teamId === selectedTeamId)
            && !authoritativeResult.events.some((event) => event.teamId === selectedTeamId)
            && !refreshedStaffTeams.some((team) => team.teamId === selectedTeamId)
          ) {
            setSelectedTeamId('');
          }
          const firstUpcoming = filterParentScheduleEvents(result.events, { filter: 'upcoming-all' })[0];
          if (firstUpcoming) {
            setCalendarMonth(new Date(firstUpcoming.date.getFullYear(), firstUpcoming.date.getMonth(), 1));
          }

          timer.end({
            cacheHit: Boolean(cached) && !force,
            force,
            childCount: result.children.length,
            eventRowCount: result.events.length,
            groupedEventCount: getCalendarScheduleEntries(result.events).length
          });
          initialLoadTimer?.end({
            cacheHit: Boolean(cached) && !force,
            force,
            children: result.children.length,
            eventRows: result.events.length,
            groupedEvents: getCalendarScheduleEntries(result.events).length
          });
        },
        onError: (loadError) => {
          if (
            activeUserIdRef.current !== requestedUserId
            || scheduleRefreshVersionRef.current !== refreshVersion
          ) {
            timer.cancel({ reason: 'superseded' });
            initialLoadTimer?.cancel({ reason: 'superseded' });
            return;
          }
          const mappedError = toAppServiceError(loadError, 'Unable to load schedule.');
          setScheduleLoadError(mappedError);
          if (!hasExistingSchedule) {
            // Read at failure time so an expired or invalidated snapshot cannot be restored.
            const fallback = mappedError.type === 'network'
              ? getCachedAppData<ParentScheduleLoadResult>(cacheKey)
              : null;
            hasLoadedScheduleRef.current = Boolean(fallback);
            applyScheduleResult(fallback ? reconcileScope(fallback) : { children: [], events: [] });
          }
          setLoadedScheduleUserId(auth.user?.uid || null);
          setRsvpHydrationPending(false);
          timer.end({
            force,
            error: mappedError.message
          });
          initialLoadTimer?.end({
            force,
            error: mappedError
          });
        }
      }
    );
  };

  useEffect(() => {
    rsvpHydrationScopeVersionRef.current += 1;
    lastRsvpHydrationScopeRef.current = '';
    hasLoadedScheduleRef.current = false;
    hasStartedInitialScheduleLoadRef.current = false;
    hydratedRsvpEventKeysRef.current.clear();
    setAttemptedRsvpEventKeys(new Set());
    inFlightRsvpEventKeysRef.current.clear();
    activeRsvpHydrationCountsRef.current.clear();
    pastHistoryLoadedRef.current = false;
    setPastHistoryHasMore(false);
    setRsvpHydrationPending(Boolean(auth.user?.uid));
    if (!auth.user?.uid) {
      setLoadedScheduleUserId(null);
      applyScheduleResult({ children: [], events: [] });
      return;
    }
    hasStartedInitialScheduleLoadRef.current = true;
    void refreshSchedule(true, { forceStaffDiscovery: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.user?.uid]);

  useEffect(() => {
    const user = auth.user;
    if (!user?.uid || !hasLoadedSchedule || scheduleReadLoading) return;
    const hydrationScopeKey = `${user.uid}::${selectedTeamId}::${selectedPlayerId}`;
    if (lastRsvpHydrationScopeRef.current === hydrationScopeKey) return;
    hydrateScheduleRsvpsInBackground({
      children: childrenRef.current,
      events: eventsRef.current
    });
    // The hydration helper intentionally reads the latest refs and owns its
    // stale-request guard. Filter changes are the only trigger needed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.user?.uid, hasLoadedSchedule, scheduleReadLoading, selectedPlayerId, selectedTeamId]);

  useEffect(() => {
    if (filter === 'past-all' && hasLoadedSchedule) {
      void ensurePastSchedulePageLoaded();
      return;
    }
    setPastHistoryHasMore(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, hasLoadedSchedule]);

  useRefreshOnResume(() => refreshSchedule(true, { forceStaffDiscovery: false }), { enabled: Boolean(auth.user?.uid), staleAfterMs: 0 });

  useEffect(() => {
    if (!hasStartedInitialScheduleLoadRef.current || scheduleReadLoading || isInitialScheduleLoad) {
      return;
    }
    recordFirstMeaningfulRender('schedule');
  }, [isInitialScheduleLoad, scheduleReadLoading]);

  const scopedEvents = useMemo(() => {
    if (scheduleScope === 'staff') {
      const staffTeamIds = new Set(staffTeams.map((team) => team.teamId));
      return events.filter((event) => event.isTeamStaff === true || staffTeamIds.has(event.teamId));
    }
    // Product decision (#5316): the family agenda is the combined "All my
    // teams" agenda — it includes events of teams the user coaches, not just
    // events of parent-linked children. A Parent+Coach user lands here by
    // default, and staff-team events were invisible until now even though
    // they were already loaded. This is reversible: the alternative (keep the
    // split and show a "N events on teams you coach" notice) is still open.
    // The inclusion is deliberately narrow: only the synthetic team-scope
    // rows (childId "staff-team-<teamId>", stamped isLinkedParentChild false
    // at both ends) and unmarked legacy rows on coached teams come in —
    // another player's explicitly non-linked row on a coached team stays out
    // of the family view (see "keeps explicitly non-linked same-team rows
    // out of family views"). RSVP/child semantics are unchanged: the player
    // filter still selects a real child (staff-team rows are excluded when a
    // player is picked), and bulk RSVP already excludes staff-team children
    // (bulkRsvp.ts).
    const familyTeamIds = new Set(children.map((child) => child.teamId));
    const staffTeamIds = new Set(staffTeams.map((team) => team.teamId));
    return events.filter((event) => (
      event.isLinkedParentChild === true
      || (event.isLinkedParentChild == null && familyTeamIds.has(event.teamId))
      || (event.isLinkedParentChild == null && staffTeamIds.has(event.teamId))
      || isStaffTeamScheduleRow(event)
    ));
  }, [children, events, scheduleScope, staffTeams]);
  const scopeChildren = useMemo(
    () => (scheduleScope === 'family' ? children : []),
    [children, scheduleScope]
  );
  const activeSelectedPlayerId = scheduleScope === 'family' ? selectedPlayerId : '';
  const visibleEvents = useMemo(() => (
    filterParentScheduleEvents(
      filter === 'availability' ? scopedEvents.filter((event) => showsScheduleRsvp(event, scheduleScope)) : scopedEvents,
      { filter, playerId: activeSelectedPlayerId, teamId: selectedTeamId, timeRange }
    )
  ), [activeSelectedPlayerId, filter, scheduleScope, scopedEvents, selectedTeamId, timeRange]);
  const hasFilteredRsvpView = filter === 'upcoming-games' || filter === 'upcoming-practices' || filter === 'availability';
  useEffect(() => {
    if (!hasFilteredRsvpView || !hasLoadedSchedule || scheduleReadLoading) return;
    void hydrateScheduleRsvpsInBackground({
      children: childrenRef.current,
      events: eventsRef.current
    }, { candidateScope: visibleEvents });
    // Recheck on view scope changes, not on hydration progress. The helper
    // deduplicates requests by event key and keeps bulk review separate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasFilteredRsvpView, hasLoadedSchedule, scheduleReadLoading, filter, scheduleScope, activeSelectedPlayerId, selectedTeamId, timeRange]);

  const allBulkRsvpCandidates = useMemo(() => getBulkRsvpCandidates(filterParentScheduleEvents(scopedEvents, {
    filter: 'upcoming-all',
    playerId: activeSelectedPlayerId,
    teamId: selectedTeamId,
    timeRange: 'all'
  })), [activeSelectedPlayerId, scopedEvents, selectedTeamId]);
  const bulkRsvpCandidates = useMemo(
    () => getBulkRsvpNoteReadyCandidates(allBulkRsvpCandidates),
    [allBulkRsvpCandidates]
  );
  const unavailableBulkRsvpCount = allBulkRsvpCandidates.filter((event) => (
    attemptedRsvpEventKeys.has(event.eventKey) && event.myRsvpNoteHydrated !== true
  )).length;
  const bulkRsvpCandidateKey = JSON.stringify(allBulkRsvpCandidates.map((event) => event.eventKey));
  const bulkRsvpScopeKey = `${auth.user?.uid || ''}::${selectedTeamId}::${selectedPlayerId}::${scheduleRefreshVersionRef.current}::${bulkRsvpCandidateKey}`;
  bulkRsvpScopeRef.current = {
    key: bulkRsvpScopeKey,
    eventKeys: allBulkRsvpCandidates.map((event) => event.eventKey)
  };
  useEffect(() => {
    if (!bulkRsvpFullScopeRequested || bulkRsvpFullScopePending || !hasLoadedSchedule || scheduleReadLoading) return;
    const requestedScopeKey = bulkRsvpScopeKey;
    const requestedScheduleGeneration = scheduleRefreshVersionRef.current;
    setBulkRsvpFullScopePending(true);
    void hydrateScheduleRsvpsInBackground({
      children: childrenRef.current,
      events: eventsRef.current
    }, { fullScope: true }).then((hydrated) => {
      const currentScope = bulkRsvpScopeRef.current;
      if (
        scheduleRefreshVersionRef.current !== requestedScheduleGeneration
        || currentScope.key !== requestedScopeKey
      ) {
        setBulkRsvpFullScopeRequested(false);
        setBulkRsvpOpenRequested(false);
        return;
      }
      const currentEventsByKey = new Map(eventsRef.current.map((event) => [event.eventKey, event]));
      const hydratedCandidates = currentScope.eventKeys
        .map((eventKey) => currentEventsByKey.get(eventKey))
        .filter((event): event is ParentScheduleEvent => Boolean(event));
      const fullScopeComplete = hydrated !== null
        && hydratedCandidates.length === currentScope.eventKeys.length
        && getBulkRsvpNoteReadyCandidates(hydratedCandidates).length === hydratedCandidates.length;
      if (!fullScopeComplete) {
        setBulkRsvpFullScopeRequested(false);
        setBulkRsvpOpenRequested(false);
        return;
      }
      setBulkRsvpFullScopeKey(currentScope.key);
      setBulkRsvpFullScopeRequested(false);
      if (bulkRsvpOpenRequested && allBulkRsvpCandidates.length >= 2) {
        setBulkRsvpOpenRequested(false);
        setBulkRsvpResult(null);
        setBulkRsvpOpen(true);
      }
    }).finally(() => setBulkRsvpFullScopePending(false));
    // The hydration helper intentionally reads the latest refs and owns its
    // stale-request guard. The current bulk scope is the only trigger needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allBulkRsvpCandidates, bulkRsvpFullScopeRequested, bulkRsvpFullScopePending, bulkRsvpOpenRequested, bulkRsvpScopeKey, hasLoadedSchedule, scheduleReadLoading, searchParams]);

  useEffect(() => {
    if (searchParams.get('bulkRsvp') !== '1') {
      bulkRsvpQueryHandledRef.current = false;
      return;
    }
    if (bulkRsvpQueryHandledRef.current || rsvpHydrationPending || scheduleReadLoading) return;
    if (bulkRsvpFullScopeKey !== bulkRsvpScopeKey) {
      bulkRsvpQueryHandledRef.current = true;
      setBulkRsvpOpenRequested(true);
      setBulkRsvpFullScopeRequested(true);
      return;
    }
    bulkRsvpQueryHandledRef.current = true;
    if (bulkRsvpCandidates.length < 2) return;
    setBulkRsvpResult(null);
    setBulkRsvpOpen(true);
  }, [bulkRsvpCandidates.length, bulkRsvpFullScopeKey, bulkRsvpScopeKey, rsvpHydrationPending, scheduleReadLoading, searchParams]);

  const requestBulkRsvpOpen = () => {
    if (rsvpHydrationPending || bulkRsvpFullScopePending) return;
    if (bulkRsvpFullScopeKey !== bulkRsvpScopeKey) {
      setBulkRsvpOpenRequested(true);
      setBulkRsvpFullScopeRequested(true);
      return;
    }
    setBulkRsvpResult(null);
    setBulkRsvpOpen(true);
  };

  const scheduleRoute = `/schedule${searchParams.toString() ? `?${searchParams.toString()}` : ''}`;

  useViewLoadTimer({
    viewName: 'schedule',
    route: scheduleRoute,
    ready: hasLoadedSchedule && !scheduleReadLoading && !isInitialScheduleLoad,
    resetKey: `${auth.user?.uid || 'anonymous'}:${scheduleRoute}`,
    disabled: !auth.user,
    getBaseMeta: () => ({
      page: 'schedule',
      filter,
      view,
      selectedTeamId,
      selectedPlayerId,
      timeRange
    }),
    getCompleteMeta: () => ({
      eventCount: events.length,
      visibleEventCount: visibleEvents.length,
      childCount: children.length,
      filter,
      view,
      selectedTeamId,
      selectedPlayerId,
      timeRange
    })
  });

  const listPageSize = filter === 'past-all' ? pastListPageSize : upcomingListPageSize;

  useEffect(() => {
    setVisibleListCount(filter === 'past-all' ? pastListPageSize : upcomingListPageSize);
  }, [filter, scheduleScope, selectedPlayerId, selectedTeamId, timeRange, view]);

  const listWindowLimit = visibleListCount + 1;
  const calendarEntries = useMemo(() => (
    view === 'calendar' ? getCalendarScheduleEntries(visibleEvents) : []
  ), [visibleEvents, view]);
  const packetWindow = useMemo(() => (
    getWindowedPracticePacketRows(visibleEvents, view === 'packets' ? listWindowLimit : 0)
  ), [listWindowLimit, visibleEvents, view]);
  const windowedListEntries = useMemo(() => (
    view === 'calendar'
      ? {
          entries: calendarEntries,
          totalCount: calendarEntries.length,
          gameCount: calendarEntries.filter((event) => event.type === 'game').length,
          practiceCount: calendarEntries.filter((event) => event.type === 'practice').length,
          hasMore: false,
          nextEvent: calendarEntries.find((event) => !event.isCancelled) || null,
          packetsReady: packetWindow.readyCount,
          openAssignments: calendarEntries.reduce((total, event) => total + getEventOpenAssignmentCount(event), 0),
          rideRequests: calendarEntries.reduce((total, event) => total + (event.rideshareSummary?.requests || 0), 0)
        }
      : getWindowedCalendarScheduleEntries(visibleEvents, listWindowLimit)
  ), [calendarEntries, listWindowLimit, packetWindow.readyCount, visibleEvents, view]);
  const listEntries = windowedListEntries.entries;
  const packetRows = packetWindow.rows;
  const canLoadMorePastHistory = filter === 'past-all' && (pastHistoryHasMore || visibleListCount < windowedListEntries.totalCount);
  const canLoadMorePacketRows = (filter === 'past-all' && pastHistoryHasMore) || visibleListCount < packetWindow.totalCount;

  const handleShowMore = async () => {
    if (visibleListCount < windowedListEntries.totalCount) {
      const nextVisibleCount = Math.min(visibleListCount + listPageSize, windowedListEntries.totalCount);
      setVisibleListCount(nextVisibleCount);
      hydrateScheduleRsvpsInBackground({
        children: childrenRef.current,
        events: eventsRef.current
      }, {
        groupLimit: nextVisibleCount,
        candidateScope: hasFilteredRsvpView ? visibleEvents : undefined
      });
      return;
    }
    if (filter !== 'past-all' || !pastHistoryHasMore || loadingPastHistory) {
      return;
    }
    const loaded = await loadPastSchedulePage();
    if (loaded) {
      setVisibleListCount((current) => current + listPageSize);
    }
  };
  const handleShowMorePackets = async () => {
    if (visibleListCount < packetWindow.totalCount) {
      const nextVisibleCount = Math.min(visibleListCount + listPageSize, packetWindow.totalCount);
      setVisibleListCount(nextVisibleCount);
      hydrateScheduleRsvpsInBackground({
        children: childrenRef.current,
        events: eventsRef.current
      }, { groupLimit: nextVisibleCount });
      return;
    }
    if (filter !== 'past-all' || !pastHistoryHasMore || loadingPastHistory) {
      return;
    }
    const loaded = await loadPastSchedulePage();
    if (loaded) {
      setVisibleListCount((current) => current + listPageSize);
    }
  };
  const teamOptions = useMemo(
    () => getParentScheduleTeamOptions(
      scopedEvents,
      scopeChildren,
      staffTeams
    ),
    [scopeChildren, scopedEvents, staffTeams]
  );
  useEffect(() => {
    if (!hasLoadedSchedule || scheduleReadLoading) return;
    if (scheduleScope === 'staff' && selectedPlayerId) {
      setSelectedPlayerId('');
    } else if (
      scheduleScope === 'family'
      && selectedPlayerId
      && !scopeChildren.some((child) => child.playerId === selectedPlayerId)
    ) {
      setSelectedPlayerId('');
    }
    if (selectedTeamId && !teamOptions.some((team) => team.teamId === selectedTeamId)) {
      setSelectedTeamId('');
    }
  }, [hasLoadedSchedule, scheduleReadLoading, scheduleScope, scopeChildren, selectedPlayerId, selectedTeamId, teamOptions]);
  const selectedDayEntries = useMemo(() => {
    if (!selectedDay) return [];
    return calendarEntries.filter((event) =>
      event.date.getFullYear() === selectedDay.getFullYear() &&
      event.date.getMonth() === selectedDay.getMonth() &&
      event.date.getDate() === selectedDay.getDate()
    );
  }, [calendarEntries, selectedDay]);

  const counts = useMemo(() => ({
    total: windowedListEntries.totalCount,
    games: windowedListEntries.gameCount,
    practices: windowedListEntries.practiceCount,
    rsvpNeeded: visibleEvents.filter((event) => isScheduleAvailabilityNeeded(event, scheduleScope)).length,
    packetsReady: packetWindow.readyCount
  }), [packetWindow.readyCount, scheduleScope, visibleEvents, windowedListEntries.gameCount, windowedListEntries.practiceCount, windowedListEntries.totalCount]);
  const rsvpCountDisplay = rsvpHydrationPending
    ? '…'
    : visibleEvents.some((event) => (
        showsScheduleRsvp(event, scheduleScope)
        && event.isLinkedParentChild === true
        && getScheduleEventRsvpCapability(event) === 'editable'
        && event.myRsvpNoteHydrated !== true
      )) ? 'Partial' : String(counts.rsvpNeeded);
  const rsvpCountDescriptionId = useId();
  const webInsights = useMemo(() => ({
    nextEvent: windowedListEntries.nextEvent,
    rsvpNeeded: rsvpCountDisplay,
    packetsReady: counts.packetsReady,
    openAssignments: windowedListEntries.openAssignments,
    rideRequests: windowedListEntries.rideRequests
  }), [counts.packetsReady, rsvpCountDisplay, windowedListEntries.nextEvent, windowedListEntries.openAssignments, windowedListEntries.rideRequests]);
  const manageableTeamOptions = useMemo(() => (
    getManageableScheduleTeamOptions(teamOptions, events, staffTeams)
  ), [events, staffTeams, teamOptions]);
  const hasManageableScheduleTeams = manageableTeamOptions.length > 0;
  const staffToolsTeamName = useMemo(() => {
    const selectedManageableTeam = selectedTeamId
      ? manageableTeamOptions.find((team) => team.teamId === selectedTeamId)
      : null;
    return selectedManageableTeam?.teamName
      || (manageableTeamOptions.length === 1 ? manageableTeamOptions[0].teamName : null);
  }, [manageableTeamOptions, selectedTeamId]);
  const staffAiTeam = useMemo(() => {
    const selectedManageableTeam = selectedTeamId
      ? manageableTeamOptions.find((team) => team.teamId === selectedTeamId)
      : null;
    return selectedManageableTeam
      || (manageableTeamOptions.length === 1 ? manageableTeamOptions[0] : null);
  }, [manageableTeamOptions, selectedTeamId]);

  useEffect(() => {
    if (isDesktopWeb || !hasManageableScheduleTeams) setMobileStaffToolsOpen(false);
  }, [hasManageableScheduleTeams, isDesktopWeb]);

  useEffect(() => {
    if (!isDesktopWeb || !hasManageableScheduleTeams) setDesktopStaffToolsOpen(false);
  }, [hasManageableScheduleTeams, isDesktopWeb]);

  // A cold staff link can arrive before discovery finds the first manageable team.
  useEffect(() => {
    if (!hasManageableScheduleTeams || searchParams.get('staffTools') !== '1') return;
    setStaffToolsRequested(true);
    if (isDesktopWeb) {
      setDesktopStaffToolsOpen(true);
    } else {
      setMobileStaffToolsOpen(true);
    }
  }, [hasManageableScheduleTeams, isDesktopWeb, searchParams]);

  const handleExport = async () => {
    if (exportPendingRef.current) return;
    setStatusMessage(null);
    setExportError(null);
    const exportEvents = filterParentScheduleEvents(scopedEvents, {
      filter: 'upcoming-all',
      playerId: activeSelectedPlayerId,
      teamId: selectedTeamId,
      timeRange: 'all'
    });
    if (!exportEvents.length) {
      setStatusMessage('No schedule events to export yet.');
      return;
    }

    const selectedChild = scopeChildren.find((child) => child.playerId === activeSelectedPlayerId);
    const playerSlug = String(selectedChild?.playerName || 'player')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'player';
    const filename = selectedChild
      ? `${playerSlug}-schedule.ics`
      : scheduleScope === 'staff' ? 'team-schedule.ics' : 'family-schedule.ics';
    exportPendingRef.current = true;
    setExportPending(true);
    try {
      const result = await exportCalendarIcsFile(filename, buildScheduleIcs(exportEvents));
      setStatusMessage(result === 'shared' ? 'Calendar file ready to share.' : 'Calendar download started.');
    } catch (calendarError: any) {
      setExportError(calendarError?.message || 'Unable to export the calendar file. Try again or use another calendar option.');
    } finally {
      exportPendingRef.current = false;
      setExportPending(false);
    }
  };

  const handleCopyAgenda = async () => {
    const agendaEvents = visibleEvents.length ? visibleEvents : filterParentScheduleEvents(scopedEvents, {
      filter: 'upcoming-all',
      playerId: activeSelectedPlayerId,
      teamId: selectedTeamId,
      timeRange
    });
    const text = buildScheduleAgendaText(agendaEvents);
    if (!text) {
      setStatusMessage('No schedule details to copy yet.');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setStatusMessage('Schedule details copied.');
    } catch {
      setStatusMessage('Copy is not available in this browser.');
    }
  };

  const handleBulkRsvp = async (
    selectedEventKeys: string[],
    response: Exclude<RsvpResponse, 'not_responded'>
  ) => {
    const user = auth.user;
    if (!user || !selectedEventKeys.length) return { failedEventKeys: selectedEventKeys };

    const selectedKeySet = new Set(selectedEventKeys);
    const targetEvents = bulkRsvpCandidates.filter((event) => selectedKeySet.has(event.eventKey));
    if (targetEvents.length !== selectedEventKeys.length) {
      setBulkRsvpResult({
        tone: 'error',
        message: 'Some RSVP notes are still unavailable. Refresh before updating those events.'
      });
      return { failedEventKeys: selectedEventKeys };
    }
    const previousByKey = new Map(targetEvents.map((event) => [event.eventKey, {
      response: normalizeRsvpResponse(event.myRsvp),
      note: event.myRsvpNote || null
    }]));
    selectedEventKeys.forEach((eventKey) => pendingRsvpEventKeysRef.current.add(eventKey));
    updateScheduleEvents((current) => applyBulkRsvpResponse(current, selectedKeySet, response));

    const settledGroups = await runBulkRsvpSubmissionQueue(groupBulkRsvpSubmissions(targetEvents, eventsRef.current), async (group) => {
      try {
        const savedNote = String(group[0]?.myRsvpNote || '');
        if (group.length > 1) {
          await submitParentScheduleRsvpForChildren(group, user, response, savedNote);
        } else if (group[0]) {
          await submitParentScheduleRsvp(group[0], user, response, savedNote);
        }
        return { ok: true as const, eventKeys: group.map((event) => event.eventKey) };
      } catch {
        return { ok: false as const, eventKeys: group.map((event) => event.eventKey) };
      }
    });
    const failedEventKeys = settledGroups.filter((result) => !result.ok).flatMap((result) => result.eventKeys);
    const failedKeySet = new Set(failedEventKeys);
    updateScheduleEvents((current) => current.map((event) => {
      if (!selectedKeySet.has(event.eventKey)) return event;
      if (failedKeySet.has(event.eventKey)) {
        const previous = previousByKey.get(event.eventKey);
        return previous ? { ...event, myRsvp: previous.response, myRsvpNote: previous.note } : event;
      }
      return { ...event, myRsvp: response };
    }));
    selectedEventKeys.forEach((eventKey) => pendingRsvpEventKeysRef.current.delete(eventKey));

    const savedCount = targetEvents.length - failedEventKeys.length;
    setBulkRsvpResult({
      tone: failedEventKeys.length ? 'error' : 'success',
      message: getBulkRsvpResultMessage(savedCount, failedEventKeys.length, response)
    });
    return { failedEventKeys };
  };

  return (
    <PullToRefresh onRefresh={() => refreshSchedule(true)} disabled={!auth.user?.uid || scheduleReadLoading}>
    <div className="schedule-page space-y-4">
      <section className="schedule-header app-card p-3 sm:hidden">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg font-black leading-tight text-gray-950">Schedule</h1>
            <div className="mt-0.5 text-xs font-bold text-gray-500">
              {formatCount(counts.total, 'event')} · {renderScheduleCount(rsvpCountDisplay)} RSVP needed in this view · {counts.packetsReady} packets
            </div>
          </div>
          <div className="flex flex-none gap-1.5">
            <button type="button" className="ghost-button !h-11 !min-h-11 !w-11 !p-0" onClick={() => refreshSchedule(true)} disabled={scheduleReadLoading} aria-label="Refresh schedule">
              <RefreshCw className={`h-4 w-4 ${scheduleReadLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button type="button" className="secondary-button !h-11 !min-h-11 !w-11 !p-0" onClick={handleExport} disabled={exportPending} aria-label="Export calendar">
              <Download className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

      </section>

      <section className="schedule-header app-card hidden p-3 sm:block sm:p-4">
        <div className="schedule-web-hero-layout">
          <div className="min-w-0 flex-1">
            <div className="app-label">Schedule</div>
            <h1 className="mt-1 text-xl font-black text-gray-950 sm:text-2xl">
              {scheduleScope === 'staff' ? 'Team schedule management' : 'Games, practices, RSVP'}
            </h1>
            <p className="mt-2 hidden text-sm font-semibold leading-6 text-gray-600 sm:block">
              {scheduleScope === 'staff'
                ? 'Review team events, add games and practices, track attendance, or open import and AI tools.'
                : 'A family command center for what is next, what needs a parent decision, and what can wait.'}
            </p>

            <div className="mt-3 grid grid-cols-5 gap-1.5 sm:mt-4 sm:gap-2">
              <Metric label="Events" value={String(counts.total)} onClick={() => { setFilter('upcoming-all'); setView('list'); }} active={filter === 'upcoming-all' && view !== 'packets'} />
              <Metric label="Games" value={String(counts.games)} onClick={() => { setFilter('upcoming-games'); setView('list'); }} active={filter === 'upcoming-games' && view !== 'packets'} />
              <Metric label="Practices" value={String(counts.practices)} onClick={() => { setFilter('upcoming-practices'); setView('list'); }} active={filter === 'upcoming-practices' && view !== 'packets'} />
              <Metric label="RSVP · this view" mobileLabel="RSVP" value={renderScheduleCount(rsvpCountDisplay, rsvpCountDescriptionId)} valueDescriptionId={rsvpCountDisplay === 'Partial' ? rsvpCountDescriptionId : undefined} onClick={() => { setFilter('availability'); setView('list'); }} active={filter === 'availability' && view !== 'packets'} />
              <Metric label="Packets" value={String(counts.packetsReady)} onClick={() => setView('packets')} active={view === 'packets'} />
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="ghost-button !min-h-11 !px-3 !py-2 !text-xs sm:!text-sm" onClick={() => refreshSchedule(true)} disabled={scheduleReadLoading}>
                <RefreshCw className={`h-4 w-4 ${scheduleReadLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </button>
              {!isDesktopWeb ? (
                <>
                  <button type="button" className="secondary-button !min-h-11 !px-3 !py-2 !text-xs sm:!text-sm" onClick={handleExport} disabled={exportPending}>
                    <Download className="h-4 w-4" aria-hidden="true" />
                    .ics
                  </button>
                  <button type="button" className="secondary-button !min-h-11 !px-3 !py-2 !text-xs sm:!text-sm" onClick={handleCopyAgenda}>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    Copy agenda
                  </button>
                </>
              ) : null}
            </div>
          </div>

          <ScheduleNextUpCard scope={scheduleScope} event={webInsights.nextEvent} preferGameHubForStaff={!isDesktopWeb} />
        </div>

      </section>

      {!isDesktopWeb ? (
        <ScheduleRoleSubmenu
          auth={auth}
          selectedTeamId={selectedTeamId}
          variant="page"
          activeState={{ scope: scheduleScope, view, filter, staffSection }}
          access={{ hasFamily: hasFamilyAccess, hasStaff: hasStaffAccess }}
        />
      ) : null}

      {!isDesktopWeb && (scheduleScope === 'family' || !staffSection) ? (
        <section className="schedule-mobile-controls app-card p-3" aria-label="Schedule view and filters">
          <div className="app-label">{scheduleScope === 'staff' ? 'Team schedule view' : 'Refine schedule'}</div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {scheduleScope === 'staff' ? (
              <label className="min-w-0 sm:min-w-36 sm:max-w-44">
                <span className="sr-only">Schedule view</span>
                <select
                  aria-label="Schedule view"
                  className="auth-input min-h-11 truncate !px-3 !py-2 text-xs font-black sm:text-sm"
                  value={view === 'calendar' || view === 'packets' ? view : 'list'}
                  onChange={(event) => setView(event.target.value as ScheduleViewMode)}
                >
                  <option value="list">List</option>
                  <option value="calendar">Calendar</option>
                  <option value="packets">Packets</option>
                </select>
              </label>
            ) : null}
            <label className="min-w-0 sm:min-w-40 sm:max-w-48">
              <span className="sr-only">Schedule filter</span>
              <select
                aria-label="Schedule filter"
                className="auth-input min-h-11 truncate !px-3 !py-2 text-xs font-black sm:text-sm"
                value={filter}
                onChange={(event) => setFilter(event.target.value as ParentScheduleFilter)}
              >
                {filterOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="min-w-0 sm:min-w-32 sm:max-w-40">
              <span className="sr-only">Schedule range</span>
              <select aria-label="Schedule range" className="auth-input min-h-11 truncate !px-3 !py-2 text-xs font-black sm:text-sm" value={timeRange} onChange={(event) => setTimeRange(event.target.value as ScheduleTimeRange)}>
                {timeRangeOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="min-w-0 sm:min-w-48 sm:max-w-64">
              <span className="sr-only">Team filter</span>
              <select aria-label="Team filter" className="auth-input min-h-11 truncate !px-3 !py-2 text-xs font-black sm:text-sm" value={selectedTeamId} onChange={(event) => setSelectedTeamId(event.target.value)}>
                <option value="">All Teams</option>
                {teamOptions.map((team) => (
                  <option key={team.teamId} value={team.teamId}>{team.teamName}</option>
                ))}
              </select>
            </label>
            {scheduleScope === 'family' ? (
              <label className="min-w-0 sm:min-w-48 sm:max-w-64">
                <span className="sr-only">Player filter</span>
                <select aria-label="Player filter" className="auth-input min-h-11 truncate !px-3 !py-2 text-xs font-black sm:text-sm" value={activeSelectedPlayerId} onChange={(event) => setSelectedPlayerId(event.target.value)}>
                  <option value="">All Players</option>
                  {scopeChildren.map((child) => (
                    <option key={`${child.teamId}-${child.playerId}`} value={child.playerId}>{child.playerName}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="schedule-workbench">
        {isDesktopWeb ? (
          <aside className="schedule-web-sidebar space-y-3">
            <ScheduleWebControls
              scope={scheduleScope}
              filter={filter}
              view={view}
              selectedPlayerId={activeSelectedPlayerId}
              selectedTeamId={selectedTeamId}
              timeRange={timeRange}
              players={scopeChildren}
              teamOptions={teamOptions}
              loading={scheduleReadLoading}
              exportPending={exportPending}
              insights={webInsights}
              onFilterChange={setFilter}
              onViewChange={setView}
              onPlayerChange={setSelectedPlayerId}
              onTeamChange={setSelectedTeamId}
              onTimeRangeChange={setTimeRange}
              onRefresh={() => refreshSchedule(true)}
              onExport={handleExport}
              advancedControlsOpen={desktopAdvancedControlsOpen}
              onAdvancedControlsOpenChange={setDesktopAdvancedControlsOpen}
              onCopyAgenda={handleCopyAgenda}
              onResetFilters={() => {
                setFilter('upcoming-all');
                setView('list');
                setSelectedPlayerId('');
                setSelectedTeamId('');
                setTimeRange('all');
              }}
            />
            <ScheduleActionQueue scope={scheduleScope} events={visibleEvents} />
          </aside>
        ) : null}

        <div className="schedule-content-pane space-y-3">
          {!isDesktopWeb ? (
            <div className="schedule-filters hidden gap-2 overflow-x-auto pb-1 sm:flex">
              {filterOptions.map((option) => (
                <ScheduleFilterButton
                  key={option.value}
                  option={option}
                  active={filter === option.value}
                  onClick={() => setFilter(option.value)}
                />
              ))}
            </div>
          ) : null}
          {statusMessage ? <Status tone="success" message={statusMessage} /> : null}
          {exportError ? <Status tone="error" message={exportError} /> : null}
          {bulkRsvpResult ? <Status tone={bulkRsvpResult.tone} message={bulkRsvpResult.message} /> : null}
          {!rsvpHydrationPending && unavailableBulkRsvpCount > 0 ? (
            <Status tone="error" message={`${unavailableBulkRsvpCount} ${unavailableBulkRsvpCount === 1 ? 'RSVP is' : 'RSVPs are'} waiting for private note data. Refresh before updating ${unavailableBulkRsvpCount === 1 ? 'it' : 'them'}.`} />
          ) : null}
          {scheduleReadError ? <Status tone="error" message={scheduleLoadError ? getScheduleLoadErrorMessage(scheduleLoadError, hasLoadedSchedule) : scheduleReadError} /> : null}
          {bulkRsvpCandidates.length > 1 ? (
            <BulkRsvpLauncher
              eventCount={bulkRsvpCandidates.length}
              neededCount={getNeededBulkRsvpEventKeys(bulkRsvpCandidates).length}
              hydrating={rsvpHydrationPending || bulkRsvpFullScopePending || bulkRsvpFullScopeRequested}
              onOpen={requestBulkRsvpOpen}
            />
          ) : null}
          {!isDesktopWeb && !scheduleReadLoading && !isInitialScheduleLoad ? (
            <ScheduleActionQueue scope={scheduleScope} events={visibleEvents} compact hideWhenEmpty preferGameHubForStaff />
          ) : null}

          {scheduleReadLoading && events.length ? <ScheduleProgressLoading /> : null}

          {scheduleScope === 'staff' && hasManageableScheduleTeams ? (
            <ScheduleAiManagerCard
              teamId={staffAiTeam?.teamId || ''}
              teamName={staffAiTeam?.teamName || ''}
            />
          ) : null}

          {(scheduleReadLoading || isInitialScheduleLoad) && !events.length ? (
            <LoadingSchedule />
          ) : view === 'calendar' ? (
            <CalendarSchedule
              scope={scheduleScope}
              month={calendarMonth}
              entries={calendarEntries}
              selectedDay={selectedDay}
              selectedDayEntries={selectedDayEntries}
              preferGameHubForStaff={!isDesktopWeb}
              onMonthChange={setCalendarMonth}
              onDaySelect={setSelectedDay}
              onDayClose={() => setSelectedDay(null)}
            />
          ) : view === 'packets' ? (
            <>
            {resourcePacketsAvailable() && auth.user && <ResourcePacketQueue uid={auth.user.uid} children={children} staffTeams={staffTeams} />}
            <PracticePacketsPanel
              rows={packetRows}
              totalCount={packetWindow.totalCount}
              readyCount={packetWindow.readyCount}
              visibleCount={visibleListCount}
              pageSize={listPageSize}
              canShowMore={canLoadMorePacketRows}
              loadingMore={filter === 'past-all' && loadingPastHistory}
              onShowMore={handleShowMorePackets}
            />
            </>
          ) : view === 'compact' ? (
            <CompactScheduleList
              scope={scheduleScope}
              events={listEntries}
              totalCount={windowedListEntries.totalCount}
              visibleCount={visibleListCount}
              pageSize={listPageSize}
              canShowMore={canLoadMorePastHistory || visibleListCount < windowedListEntries.totalCount}
              loadingMore={filter === 'past-all' && loadingPastHistory}
              preferGameHubForStaff={!isDesktopWeb}
              onShowMore={handleShowMore}
            />
          ) : (
            <ScheduleList
              scope={scheduleScope}
              events={listEntries}
              totalCount={windowedListEntries.totalCount}
              visibleCount={visibleListCount}
              pageSize={listPageSize}
              canShowMore={canLoadMorePastHistory || visibleListCount < windowedListEntries.totalCount}
              loadingMore={filter === 'past-all' && loadingPastHistory}
              preferGameHubForStaff={!isDesktopWeb}
              onShowMore={handleShowMore}
              auth={auth}
              onDeleted={() => void refreshSchedule(true)}
            />
          )}

          {isDesktopWeb && hasManageableScheduleTeams ? (
            <ScheduleStaffToolsSection
              open={desktopStaffToolsOpen}
              teamName={staffToolsTeamName}
              contentId="desktop-schedule-staff-tools"
              onToggle={() => setDesktopStaffToolsOpen((current) => {
                const nextOpen = !current;
                if (nextOpen) setStaffToolsRequested(true);
                return nextOpen;
              })}
            >
              {staffToolsRequested ? (
                <DeferredScheduleStaffTools
                  open={desktopStaffToolsOpen}
                  auth={auth}
                  manageableTeamOptions={manageableTeamOptions}
                  selectedTeamId={selectedTeamId}
                  initialSection={staffSection}
                  onRefresh={() => refreshSchedule(true)}
                  onStatusMessage={setStatusMessage}
                  onClearError={clearScheduleReadError}
                />
              ) : null}
            </ScheduleStaffToolsSection>
          ) : null}

          {!isDesktopWeb && hasManageableScheduleTeams ? (
            <ScheduleStaffToolsSection
              open={mobileStaffToolsOpen}
              teamName={staffToolsTeamName}
              contentId="mobile-schedule-staff-tools"
              onToggle={() => setMobileStaffToolsOpen((current) => {
                const nextOpen = !current;
                if (nextOpen) setStaffToolsRequested(true);
                return nextOpen;
              })}
            >
              {staffToolsRequested ? (
                <DeferredScheduleStaffTools
                  open={mobileStaffToolsOpen}
                  auth={auth}
                  manageableTeamOptions={manageableTeamOptions}
                  selectedTeamId={selectedTeamId}
                  initialSection={staffSection}
                  onRefresh={() => refreshSchedule(true)}
                  onStatusMessage={setStatusMessage}
                  onClearError={clearScheduleReadError}
                />
              ) : null}
            </ScheduleStaffToolsSection>
          ) : null}
        </div>
      </div>
      {bulkRsvpOpen ? (
        <BulkRsvpModal
          events={bulkRsvpCandidates}
          onClose={() => setBulkRsvpOpen(false)}
          onSubmit={handleBulkRsvp}
        />
      ) : null}
    </div>
    </PullToRefresh>
  );
}

type DeferredScheduleStaffToolsProps = {
  auth: AuthState;
  manageableTeamOptions: ParentScheduleTeamOption[];
  selectedTeamId: string;
  initialSection?: string;
  open: boolean;
  onRefresh: () => Promise<unknown>;
  onStatusMessage: (message: string | null) => void;
  onClearError: () => void;
};

function DeferredScheduleStaffTools(props: DeferredScheduleStaffToolsProps) {
  const [StaffTools, setStaffTools] = useState<ComponentType<DeferredScheduleStaffToolsProps> | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void loadScheduleStaffTools()
      .then((module) => {
        if (!cancelled) setStaffTools(() => module.default);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  if (loadError) {
    return (
      <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm font-bold text-rose-700">
        <p>Unable to load schedule tools. Check your connection and try again.</p>
        <button
          type="button"
          className="mt-3 rounded-xl border border-rose-300 bg-white px-3 py-2 text-xs font-black text-rose-700"
          onClick={() => setLoadAttempt((current) => current + 1)}
        >
          Retry schedule tools
        </button>
      </div>
    );
  }
  if (!StaffTools) {
    return <div role="status" className="rounded-2xl border border-gray-200 bg-gray-50 p-3 text-sm font-bold text-gray-500">Loading schedule tools…</div>;
  }
  return <StaffTools {...props} />;
}

function ScheduleAiManagerCard({ teamId, teamName }: { teamId: string; teamName: string }) {
  const teamLabel = teamName || 'your managed teams';
  const launchPath = buildPrivateAiLaunchPath({
    intent: 'schedule-import',
    teamId,
    teamName: teamName || 'my teams'
  });

  return (
    <section id="schedule-staff-ai" className="app-card scroll-mt-24 overflow-hidden border-violet-200 bg-gradient-to-br from-violet-100 via-white to-primary-50 p-4 shadow-sm" aria-label="Manage schedule with AI">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 flex-none items-center justify-center rounded-xl bg-violet-100 text-violet-700">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="app-label text-violet-700">Your AI schedule manager</div>
            <h2 className="mt-1 text-lg font-black text-gray-950">Manage the whole schedule in chat</h2>
            <p className="mt-1 text-xs font-semibold leading-5 text-gray-600">
              Tell AI what the schedule needs for {teamLabel}: add or update games, create one-time or recurring practices, cancel events, send RSVP reminders, or import a CSV, image, or PDF.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] font-black text-violet-700">
              <span className="rounded-full bg-white px-2 py-1">Games</span>
              <span className="rounded-full bg-white px-2 py-1">Recurring practices</span>
              <span className="rounded-full bg-white px-2 py-1">Updates & cancellations</span>
              <span className="rounded-full bg-white px-2 py-1">RSVP reminders</span>
              <span className="rounded-full bg-white px-2 py-1">Bulk imports</span>
            </div>
            <div className="mt-2 text-[11px] font-bold text-gray-500">
              {teamId ? `${teamName} is preselected` : 'AI will resolve the team from your request'} · nothing saves or sends before you reply yes
            </div>
          </div>
        </div>
        <Link className="primary-button !min-h-10 flex-none text-xs" to={launchPath}>
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
          Manage with AI
        </Link>
      </div>
    </section>
  );
}

function ScheduleStaffToolsSection({ open, teamName, contentId, onToggle, children }: { open: boolean; teamName: string | null; contentId: string; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="app-card p-3" aria-label="Manage schedule tools">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 text-left"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={onToggle}
      >
        <div className="min-w-0">
          <div className="app-label">Staff schedule tools</div>
          <h2 className="mt-1 text-base font-black text-gray-950">Manage schedule</h2>
          <p className="mt-1 text-xs font-semibold leading-5 text-gray-500">{teamName ? `Add games and recurring practices, manage attendance, or connect calendar feeds for ${teamName}.` : 'Choose a team here to unlock its schedule tools without relying on the page-level team filter.'}</p>
        </div>
        <ChevronDown className={`h-5 w-5 flex-none text-gray-500 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {children ? (
        <div id={contentId} className="mt-3 space-y-3" hidden={!open}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

function Segment({ active, onClick, icon: Icon, label }: { active: boolean; onClick: () => void; icon: typeof CalendarDays; label: string }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-black transition sm:rounded-xl sm:px-4 sm:text-sm ${
        active ? 'border-primary-200 bg-primary-50 text-primary-700' : 'border-gray-200 bg-white text-gray-600'
      }`}
      onClick={onClick}
      aria-pressed={active}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );
}

function formatCount(value: number, label: string) {
  return `${value} ${label}${value === 1 ? '' : 's'}`;
}

function BulkRsvpLauncher({ eventCount, neededCount, hydrating, onOpen }: {
  eventCount: number;
  neededCount: number;
  hydrating: boolean;
  onOpen: () => void;
}) {
  return (
    <section className="app-card flex items-center justify-between gap-3 border-primary-100 bg-primary-50 p-3 sm:p-4" aria-label="Family RSVP">
      <div className="min-w-0">
        <div className="app-label text-primary-700">Family RSVP</div>
        <h2 className="mt-1 text-sm font-black text-gray-950 sm:text-base">Respond to multiple events</h2>
        <p className="mt-0.5 text-xs font-semibold leading-5 text-gray-600">
          {hydrating
            ? 'Checking your current responses before selecting events.'
            : neededCount
            ? `${formatCount(neededCount, 'event')} ready for your RSVP. Review up to ${eventCount} games and practices.`
            : `Review or update ${eventCount} upcoming games and practices together.`}
        </p>
      </div>
      <button type="button" className="primary-button min-h-10 flex-none px-3 py-2 text-xs sm:text-sm" onClick={onOpen} disabled={hydrating}>
        {hydrating ? 'Checking…' : 'Review RSVPs'}
      </button>
    </section>
  );
}

function BulkRsvpModal({ events, onClose, onSubmit }: {
  events: ParentScheduleEvent[];
  onClose: () => void;
  onSubmit: (
    eventKeys: string[],
    response: Exclude<RsvpResponse, 'not_responded'>
  ) => Promise<{ failedEventKeys: string[] }>;
}) {
  const neededEventKeys = getNeededBulkRsvpEventKeys(events);
  const [selectedEventKeys, setSelectedEventKeys] = useState(() => new Set(neededEventKeys));
  const [submitting, setSubmitting] = useState<Exclude<RsvpResponse, 'not_responded'> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const setSelected = (eventKey: string, selected: boolean) => {
    setSelectedEventKeys((current) => {
      const next = new Set(current);
      if (selected) next.add(eventKey);
      else next.delete(eventKey);
      return next;
    });
  };

  const submit = async (response: Exclude<RsvpResponse, 'not_responded'>) => {
    if (!selectedEventKeys.size || submitting) return;
    setSubmitting(response);
    setError(null);
    try {
      const result = await onSubmit([...selectedEventKeys], response);
      if (!result.failedEventKeys.length) {
        onClose();
        return;
      }
      setSelectedEventKeys(new Set(result.failedEventKeys));
      setError(`${result.failedEventKeys.length} ${result.failedEventKeys.length === 1 ? 'RSVP was' : 'RSVPs were'} not saved. The failed ${result.failedEventKeys.length === 1 ? 'event remains' : 'events remain'} selected so you can try again.`);
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <Modal
      ariaLabel="Respond to multiple events"
      overlayClassName="z-[70] flex items-end justify-center bg-gray-950/45 p-0 sm:items-center sm:p-6"
      onClose={() => { if (!submitting) onClose(); }}
    >
      <section className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:max-h-[86vh] sm:rounded-3xl">
        <header className="border-b border-gray-100 px-4 py-4 sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="app-label text-primary-700">Family RSVP</div>
              <h2 className="mt-1 text-xl font-black text-gray-950">Respond to multiple events</h2>
              <p className="mt-1 text-sm font-semibold text-gray-600">Choose events, then apply one response. Existing responses can be updated.</p>
            </div>
            <button type="button" className="ghost-button min-h-9 px-3 py-2 text-xs" onClick={onClose} disabled={Boolean(submitting)}>Close</button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="secondary-button min-h-9 px-3 py-2 text-xs" onClick={() => setSelectedEventKeys(new Set(events.map((event) => event.eventKey)))} disabled={Boolean(submitting)}>Select all</button>
            <button type="button" className="secondary-button min-h-9 px-3 py-2 text-xs" onClick={() => setSelectedEventKeys(new Set(neededEventKeys))} disabled={Boolean(submitting) || !neededEventKeys.length}>Select needed</button>
            <button type="button" className="ghost-button min-h-9 px-3 py-2 text-xs" onClick={() => setSelectedEventKeys(new Set())} disabled={Boolean(submitting) || !selectedEventKeys.size}>Clear</button>
            <span className="ml-auto text-xs font-black text-gray-600">{selectedEventKeys.size} selected</span>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2 sm:px-5">
          {events.map((event) => {
            const currentRsvp = normalizeRsvpResponse(event.myRsvp);
            return (
              <label key={event.eventKey} className="flex cursor-pointer items-start gap-3 border-b border-gray-100 py-3 last:border-b-0">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 rounded border-gray-300 text-primary-600"
                  checked={selectedEventKeys.has(event.eventKey)}
                  onChange={(changeEvent) => setSelected(event.eventKey, changeEvent.target.checked)}
                  disabled={Boolean(submitting)}
                  aria-label={`Select ${event.childName} ${getScheduleTitle(event)} on ${formatEventDateLabel(event.date)}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-black text-gray-950">{getScheduleTitle(event)}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-black uppercase ${rsvpBadgeClasses[currentRsvp]}`}>{rsvpLabels[currentRsvp]}</span>
                  </span>
                  <span className="mt-0.5 block text-xs font-bold text-gray-600">{formatEventDateLabel(event.date)} · {formatEventTimeLabel(event.date)} · {event.childName}</span>
                  <span className="mt-0.5 block truncate text-xs font-semibold text-gray-500">{event.teamName} · {getScheduleLocationLabel(event, 'Location TBD')}</span>
                </span>
              </label>
            );
          })}
        </div>

        <footer className="border-t border-gray-100 bg-gray-50 px-4 py-4 sm:px-5">
          {error ? <div role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold text-rose-800">{error}</div> : null}
          <div className="grid grid-cols-3 gap-2">
            {(['going', 'maybe', 'not_going'] as const).map((response) => (
              <button
                key={response}
                type="button"
                className={response === 'going' ? 'primary-button min-h-11 px-2 py-2 text-xs sm:text-sm' : 'secondary-button min-h-11 px-2 py-2 text-xs sm:text-sm'}
                onClick={() => submit(response)}
                disabled={!selectedEventKeys.size || Boolean(submitting)}
              >
                {submitting === response ? 'Saving…' : response === 'not_going' ? "Can't go" : response === 'going' ? 'Going' : 'Maybe'}
              </button>
            ))}
          </div>
        </footer>
      </section>
    </Modal>
  );
}

function renderScheduleCount(value: string | number, descriptionId?: string) {
  if (value !== 'Partial') return value;
  return <><span aria-hidden="true">Partial</span><span className="sr-only" id={descriptionId}>RSVP count incomplete</span></>;
}

function Metric({ label, mobileLabel, value, valueDescriptionId, onClick, active = false }: { label: string; mobileLabel?: string; value: ReactNode; valueDescriptionId?: string; onClick?: () => void; active?: boolean }) {
  const body = (
    <>
      <div className="text-base font-black leading-none text-gray-950 sm:text-xl sm:leading-normal">{value}</div>
      <div className="mt-1 text-[10px] font-extrabold uppercase leading-tight text-gray-500 sm:text-xs sm:tracking-[0.04em]">
        {mobileLabel ? (
          <>
            <span className="sm:hidden">{mobileLabel}</span>
            <span className="hidden sm:inline">{label}</span>
          </>
        ) : label}
      </div>
    </>
  );
  const className = `schedule-metric rounded-lg border px-2 py-2 text-center transition sm:rounded-xl sm:p-3 sm:text-left ${
    active ? 'border-primary-200 bg-primary-50' : 'border-gray-200 bg-gray-50 hover:border-primary-200 hover:bg-primary-50/40'
  }`;
  return onClick ? (
    <button type="button" className={className} onClick={onClick} aria-pressed={active} aria-label={`Show ${label.toLowerCase()}`} aria-describedby={valueDescriptionId}>
      {body}
    </button>
  ) : (
    <div className={className}>{body}</div>
  );
}

function Status({ tone, message }: { tone: 'success' | 'error'; message: string }) {
  const isError = tone === 'error';
  return (
    <div className={`flex items-start gap-2 rounded-xl border p-3 text-sm font-semibold ${isError ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
      {isError ? <AlertCircle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />}
      {message}
    </div>
  );
}

function getScheduleLoadErrorMessage(error: AppServiceError, hasExistingSchedule: boolean) {
  if (hasExistingSchedule) {
    if (error.type === 'network') return 'Unable to refresh schedule while offline. Showing the last loaded schedule.';
    if (error.type === 'permission') return 'Unable to refresh schedule because access was denied. Showing the last loaded schedule.';
    if (error.type === 'not_found') return 'Unable to refresh schedule because the requested data was not found. Showing the last loaded schedule.';
    if (error.type === 'validation') return error.message;
    return 'Unable to refresh schedule. Showing the last loaded schedule. Try again.';
  }
  if (error.type === 'network') return 'Unable to load schedule while offline. Check your connection and try again.';
  if (error.type === 'permission') return 'You do not have permission to load this schedule.';
  if (error.type === 'not_found') return 'Schedule data was not found. Try again after refreshing your team access.';
  if (error.type === 'validation') return error.message;
  return error.message || 'Unable to load schedule. Try again.';
}

type ScheduleWebInsights = {
  nextEvent: ParentScheduleEvent | null;
  rsvpNeeded: string;
  packetsReady: number;
  openAssignments: number;
  rideRequests: number;
};

function ScheduleNextUpCard({ event, preferGameHubForStaff, scope }: { event: ParentScheduleEvent | null; preferGameHubForStaff: boolean; scope: ScheduleScope }) {
  if (!event) {
    return (
      <div className="schedule-next-card rounded-xl border border-dashed border-gray-300 bg-gray-50 p-4">
        <div className="app-label">Next up</div>
        <div className="mt-2 text-lg font-black text-gray-950">Nothing scheduled</div>
        <div className="mt-1 text-sm font-semibold leading-6 text-gray-500">Try another filter or player.</div>
      </div>
    );
  }

  const rsvpBadge = getScheduleRsvpBadge(event, scope);
  const actionText = getEventPrimaryActionText(event, scope);
  const tournamentInfo = getScheduleTournamentInfo(event);

  return (
    <Link to={getGenericEventDetailPath(event, preferGameHubForStaff)} state={{ scheduleScope: scope }} className="schedule-next-card block rounded-xl border border-primary-100 bg-primary-50 p-4 transition hover:border-primary-200 hover:bg-primary-100">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="app-label text-primary-700">Next up</div>
          <div className="mt-1 truncate text-lg font-black text-gray-950">{getScheduleTitle(event)}</div>
          {tournamentInfo.isTournament ? (
            <div className="mt-0.5 truncate text-xs font-black text-indigo-700">{tournamentInfo.label}</div>
          ) : null}
          <div className="mt-1 text-sm font-bold text-gray-700">{formatEventDateLabel(event.date)} · {formatEventTimeLabel(event.date)}</div>
          <div className="mt-0.5 truncate text-xs font-semibold text-gray-600">{event.childName} · {getScheduleLocationLabel(event, 'Location TBD')}</div>
        </div>
        {rsvpBadge ? <span className={`inline-flex min-h-6 flex-none items-center rounded-full border px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] ${rsvpBadge.className}`}>
          {rsvpBadge.label}
        </span> : null}
      </div>
      <div className="mt-3 inline-flex min-h-8 items-center gap-2 rounded-full bg-white px-3 text-xs font-black text-primary-700 shadow-sm">
        {actionText}
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </div>
    </Link>
  );
}

function ScheduleWebControls({ scope, filter, view, selectedPlayerId, selectedTeamId, timeRange, players, teamOptions, loading, exportPending, insights, advancedControlsOpen, onFilterChange, onViewChange, onPlayerChange, onTeamChange, onTimeRangeChange, onRefresh, onExport, onCopyAgenda, onAdvancedControlsOpenChange, onResetFilters }: {
  scope: ScheduleScope;
  filter: ParentScheduleFilter;
  view: ScheduleViewMode;
  selectedPlayerId: string;
  selectedTeamId: string;
  timeRange: ScheduleTimeRange;
  players: ParentScheduleChild[];
  teamOptions: ParentScheduleTeamOption[];
  loading: boolean;
  exportPending: boolean;
  insights: ScheduleWebInsights;
  advancedControlsOpen: boolean;
  onFilterChange: (filter: ParentScheduleFilter) => void;
  onViewChange: (view: ScheduleViewMode) => void;
  onPlayerChange: (playerId: string) => void;
  onTeamChange: (teamId: string) => void;
  onTimeRangeChange: (range: ScheduleTimeRange) => void;
  onRefresh: () => void;
  onExport: () => void;
  onCopyAgenda: () => void;
  onAdvancedControlsOpenChange: (open: boolean) => void;
  onResetFilters: () => void;
}) {
  const filterLabel = filterOptions.find((option) => option.value === filter)?.label || 'Schedule';
  const rangeLabel = timeRangeOptions.find((option) => option.value === timeRange)?.label || 'All';
  const teamLabel = teamOptions.find((team) => team.teamId === selectedTeamId)?.teamName || 'All teams';
  const playerLabel = players.find((player) => player.playerId === selectedPlayerId)?.playerName || 'All players';
  const activeFilterLabels = scope === 'staff'
    ? [filterLabel, rangeLabel, teamLabel]
    : [filterLabel, rangeLabel, teamLabel, playerLabel];

  return (
    <section className="app-card schedule-control-panel p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="app-label">Plan view</div>
          <h2 className="mt-1 text-base font-black text-gray-950">{scope === 'staff' ? 'Team plan' : 'Family agenda'}</h2>
        </div>
        <button type="button" className="ghost-button !h-11 !min-h-11 !w-11 !p-0" onClick={onRefresh} disabled={loading} aria-label="Refresh schedule">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-3">
        <div className="app-label">Active filters</div>
        <div className="mt-1 text-sm font-black text-gray-950">{activeFilterLabels.join(' · ')}</div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            className="secondary-button w-full"
            onClick={() => onAdvancedControlsOpenChange(!advancedControlsOpen)}
            aria-expanded={advancedControlsOpen}
          >
            Filters and views
          </button>
          <button type="button" className="ghost-button w-full" onClick={onResetFilters}>
            Reset
          </button>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <Segment active={view === 'list'} onClick={() => onViewChange('list')} icon={ListChecks} label="List" />
        <Segment active={view === 'calendar'} onClick={() => onViewChange('calendar')} icon={CalendarDays} label="Calendar" />
        <Segment active={view === 'packets'} onClick={() => onViewChange('packets')} icon={ClipboardCheck} label="Packets" />
      </div>

      <div className="mt-4 space-y-2" aria-label="Primary schedule filters">
        {filterOptions.map((option) => (
          <ScheduleFilterButton
            key={option.value}
            option={option}
            active={filter === option.value}
            onClick={() => onFilterChange(option.value)}
            fullWidth
          />
        ))}
      </div>

      <label className="mt-4 block">
        <span className="app-label">Team</span>
        <select aria-label="Team" className="auth-input mt-1 min-h-10 truncate !px-3 !py-2 text-sm font-black" value={selectedTeamId} onChange={(event) => onTeamChange(event.target.value)}>
          <option value="">All Teams</option>
          {teamOptions.map((team) => (
            <option key={team.teamId} value={team.teamId}>{team.teamName}</option>
          ))}
        </select>
      </label>

      {scope === 'family' ? (
        <label className="mt-3 block">
          <span className="app-label">Player</span>
          <select aria-label="Player" className="auth-input mt-1 min-h-10 truncate !px-3 !py-2 text-sm font-black" value={selectedPlayerId} onChange={(event) => onPlayerChange(event.target.value)}>
            <option value="">All Players</option>
            {players.map((player) => (
              <option key={`${player.teamId}-${player.playerId}`} value={player.playerId}>{player.playerName}</option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="mt-4 grid grid-cols-2 gap-2">
        <button type="button" className="secondary-button w-full" onClick={onExport} disabled={exportPending}>
          <Download className="h-4 w-4" aria-hidden="true" />
          .ics
        </button>
        <button type="button" className="secondary-button w-full" onClick={onCopyAgenda}>
          <Copy className="h-4 w-4" aria-hidden="true" />
          Copy agenda
        </button>
      </div>

      {advancedControlsOpen ? (
        <>
      <button
        type="button"
        className={`mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-black transition ${
          view === 'compact' ? 'border-primary-200 bg-primary-50 text-primary-700' : 'border-gray-200 bg-white text-gray-600'
        }`}
        onClick={() => onViewChange('compact')}
        aria-pressed={view === 'compact'}
      >
        <ListChecks className="h-4 w-4" aria-hidden="true" />
        Compact
      </button>

      <label className="mt-4 block">
        <span className="app-label">Range</span>
        <select aria-label="Time range" className="auth-input mt-1 min-h-10 truncate !px-3 !py-2 text-sm font-black" value={timeRange} onChange={(event) => onTimeRangeChange(event.target.value as ScheduleTimeRange)}>
          {timeRangeOptions.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>

      <div className="mt-4 grid grid-cols-2 gap-2">
        <ScheduleInsightMini label="RSVP" value={insights.rsvpNeeded} />
        <ScheduleInsightMini label="Packets" value={insights.packetsReady} />
        <ScheduleInsightMini label="Tasks" value={insights.openAssignments} />
        <ScheduleInsightMini label="Ride asks" value={insights.rideRequests} />
      </div>
        </>
      ) : null}
    </section>
  );
}

function ScheduleFilterButton({ option, active, onClick, fullWidth = false }: {
  option: { value: ParentScheduleFilter; label: string };
  active: boolean;
  onClick: () => void;
  fullWidth?: boolean;
}) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-11 flex-none items-center gap-2 rounded-full border px-3 text-sm font-black transition ${
        active ? 'border-primary-200 bg-primary-50 text-primary-700' : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50'
      } ${fullWidth ? 'w-full justify-start rounded-xl' : ''}`}
      onClick={onClick}
      aria-pressed={active}
    >
      <Filter className="h-4 w-4" aria-hidden="true" />
      {option.label}
    </button>
  );
}

function ScheduleInsightMini({ label, value }: { label: string; value: number | string }) {
  const active = Number(value) > 0;
  return (
    <div className={`rounded-xl border p-3 ${active ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-gray-50'}`}>
      <div className={`text-lg font-black leading-none ${active ? 'text-amber-900' : 'text-gray-950'}`}>{renderScheduleCount(value)}</div>
      <div className={`mt-1 text-[10px] font-extrabold uppercase tracking-[0.04em] ${active ? 'text-amber-700' : 'text-gray-500'}`}>{label}</div>
    </div>
  );
}

function ScheduleActionQueue({ events, scope, compact = false, hideWhenEmpty = false, preferGameHubForStaff = false }: {
  events: ParentScheduleEvent[];
  scope: ScheduleScope;
  compact?: boolean;
  hideWhenEmpty?: boolean;
  preferGameHubForStaff?: boolean;
}) {
  const actionEvents = events
    .map((event) => ({ event, action: getEventActionSummary(event, scope) }))
    .filter((item) => item.action)
    .slice(0, 5);

  if (hideWhenEmpty && !actionEvents.length) return null;

  return (
    <section className={`app-card schedule-action-queue ${compact ? 'schedule-action-queue-mobile min-w-0 overflow-hidden p-3' : 'p-4'}`}>
      <div className="flex items-center justify-between gap-3">
        <div>
          {compact ? (
            <h2 className="text-sm font-black text-gray-950">Needs attention</h2>
          ) : (
            <>
              <div className="app-label">Needs attention</div>
              <h2 className="mt-1 text-base font-black text-gray-950">Parent queue</h2>
            </>
          )}
        </div>
        <ClipboardCheck className="h-5 w-5 text-primary-600" aria-hidden="true" />
      </div>
      <div className={`${compact ? 'mt-2 max-h-56 overflow-y-auto overscroll-contain' : 'mt-3'} space-y-2`}>
        {actionEvents.length ? actionEvents.map(({ event, action }) => (
          <Link key={event.eventKey} to={getGenericEventDetailPath(event, preferGameHubForStaff)} state={{ scheduleScope: scope }} className={`block rounded-xl border border-gray-200 bg-white transition hover:border-primary-200 hover:bg-primary-50 ${compact ? 'min-h-11 p-2.5' : 'p-3'}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-black text-gray-950">{action}</div>
                <div className="mt-0.5 truncate text-xs font-semibold text-gray-500">{event.childName} · {getScheduleTitle(event)}</div>
              </div>
              <ChevronRight className="mt-0.5 h-4 w-4 flex-none text-gray-400" aria-hidden="true" />
            </div>
          </Link>
        )) : (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">
            Nothing needs action for this filter.
          </div>
        )}
      </div>
    </section>
  );
}

function LoadingSchedule() {
  return <SchedulePageSkeleton />;
}

function ScheduleProgressLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading remaining schedule"
      className="flex items-center gap-2 rounded-xl border border-primary-100 bg-primary-50 px-3 py-2 text-xs font-bold text-primary-700"
    >
      <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
      Loading remaining teams…
    </div>
  );
}

function ScheduleList({ events, totalCount, visibleCount, pageSize, canShowMore, loadingMore, preferGameHubForStaff, onShowMore, scope, auth, onDeleted }: {
  events: CalendarScheduleEntry[];
  totalCount: number;
  visibleCount: number;
  pageSize: number;
  canShowMore: boolean;
  loadingMore: boolean;
  preferGameHubForStaff: boolean;
  onShowMore: () => void;
  scope: ScheduleScope;
  auth?: AuthState;
  onDeleted?: () => void;
}) {
  if (!totalCount) {
    return (
      <div className="app-card p-8 text-center">
        <CalendarDays className="mx-auto h-10 w-10 text-gray-300" aria-hidden="true" />
        <div className="mt-3 text-sm font-black text-gray-900">No events in this filter</div>
        <div className="mt-1 text-xs font-semibold text-gray-500">Try another player or switch between upcoming and past events.</div>
      </div>
    );
  }

  const renderedEvents = events.slice(0, visibleCount);
  const remainingCount = Math.max(totalCount - renderedEvents.length, 0);

  return (
    <div className="space-y-3">
      <div className="schedule-list overflow-hidden rounded-xl border border-gray-200 bg-white shadow-app sm:space-y-3 sm:overflow-visible sm:border-0 sm:bg-transparent sm:shadow-none">
        {renderedEvents.map((event) => (
          <ScheduleEventCard scope={scope} key={event.eventKey} event={event} preferGameHubForStaff={preferGameHubForStaff} auth={auth} onDeleted={onDeleted} />
        ))}
      </div>
      {canShowMore ? (
        <div className="rounded-xl border border-gray-200 bg-white p-3 text-center shadow-sm">
          <div className="text-xs font-bold text-gray-500">
            Showing {renderedEvents.length} of {totalCount} events
          </div>
          <button type="button" className="secondary-button mt-2 min-h-9 px-3 py-2 text-xs" onClick={onShowMore} disabled={loadingMore}>
            {loadingMore ? 'Loading more…' : `Show ${Math.min(pageSize, remainingCount || pageSize)} more`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function CompactScheduleList({ events, totalCount, visibleCount, pageSize, canShowMore, loadingMore, preferGameHubForStaff, onShowMore, scope }: {
  events: CalendarScheduleEntry[];
  totalCount: number;
  visibleCount: number;
  pageSize: number;
  canShowMore: boolean;
  loadingMore: boolean;
  preferGameHubForStaff: boolean;
  onShowMore: () => void;
  scope: ScheduleScope;
}) {
  if (!totalCount) {
    return (
      <div className="app-card p-8 text-center">
        <CalendarDays className="mx-auto h-10 w-10 text-gray-300" aria-hidden="true" />
        <div className="mt-3 text-sm font-black text-gray-900">No events in this filter</div>
        <div className="mt-1 text-xs font-semibold text-gray-500">Try another team, player, range, or schedule type.</div>
      </div>
    );
  }

  const renderedEvents = events.slice(0, visibleCount);
  const remainingCount = Math.max(totalCount - renderedEvents.length, 0);

  return (
    <section className="space-y-3">
      <div className="app-card overflow-hidden">
        <div className="border-b border-gray-100 bg-gray-50 px-3 py-2">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">Compact schedule</div>
        </div>
        <div className="divide-y divide-gray-100">
          {renderedEvents.map((event) => {
            const rsvpBadge = getScheduleRsvpBadge(event, scope);
            const tournamentInfo = getScheduleTournamentInfo(event);
            return (
              <Link key={event.eventKey} to={getGenericEventDetailPath(event, preferGameHubForStaff)} state={{ scheduleScope: scope }} className="compact-schedule-row grid grid-cols-[82px_minmax(0,1fr)_auto] gap-3 px-3 py-2.5 transition hover:bg-primary-50">
                <div className="text-xs font-black text-gray-700">
                  <div>{formatEventDateLabel(event.date)}</div>
                  <div className="mt-0.5 text-gray-500">{formatEventTimeLabel(event.date)}</div>
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-black text-gray-950">{getScheduleTitle(event)}</div>
                  <div className="mt-0.5 truncate text-xs font-semibold text-gray-500">{getScheduleChildLabel(event)} · {event.teamName} · {getScheduleLocationLabel(event)}</div>
                  {tournamentInfo.isTournament ? (
                    <div className="mt-0.5 truncate text-xs font-bold text-indigo-700">{tournamentInfo.label}</div>
                  ) : null}
                </div>
                {rsvpBadge ? <span className={`self-center rounded-full border px-2 py-1 text-[10px] font-extrabold uppercase tracking-[0.04em] ${rsvpBadge.className}`}>
                  {rsvpBadge.label}
                </span> : null}
              </Link>
            );
          })}
        </div>
      </div>
      {canShowMore ? (
        <div className="rounded-xl border border-gray-200 bg-white p-3 text-center shadow-sm">
          <div className="text-xs font-bold text-gray-500">
            Showing {renderedEvents.length} of {totalCount} events
          </div>
          <button type="button" className="secondary-button mt-2 min-h-9 px-3 py-2 text-xs" onClick={onShowMore} disabled={loadingMore}>
            {loadingMore ? 'Loading more…' : `Show ${Math.min(pageSize, remainingCount || pageSize)} more`}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function PracticePacketsPanel({ rows, totalCount, readyCount, visibleCount, pageSize, canShowMore, loadingMore, onShowMore }: {
  rows: PracticePacketScheduleRow[];
  totalCount: number;
  readyCount: number;
  visibleCount: number;
  pageSize: number;
  canShowMore: boolean;
  loadingMore: boolean;
  onShowMore: () => void;
}) {
  if (!totalCount) {
    return (
      <div className="app-card p-8 text-center">
        <ClipboardCheck className="mx-auto h-10 w-10 text-gray-300" aria-hidden="true" />
        <div className="mt-3 text-sm font-black text-gray-900">No practice packets in this filter</div>
        <div className="mt-1 text-xs font-semibold text-gray-500">Packets appear when a practice has home drills or follow-up work.</div>
      </div>
    );
  }

  const renderedRows = rows.slice(0, visibleCount);
  const remainingCount = Math.max(totalCount - renderedRows.length, 0);

  return (
    <section className="space-y-3">
      <div className={`rounded-xl border p-3 ${readyCount ? 'border-blue-200 bg-blue-50' : 'border-emerald-200 bg-emerald-50'}`}>
        <div className={`text-sm font-black ${readyCount ? 'text-blue-950' : 'text-emerald-900'}`}>
          {readyCount ? `${readyCount} practice ${readyCount === 1 ? 'packet needs' : 'packets need'} review` : 'All visible packets are handled'}
        </div>
        <div className={`mt-0.5 text-xs font-semibold ${readyCount ? 'text-blue-800' : 'text-emerald-700'}`}>
          Open a packet to review drills and mark the right player complete.
        </div>
      </div>
      <div className="schedule-list overflow-hidden rounded-xl border border-gray-200 bg-white shadow-app sm:space-y-3 sm:overflow-visible sm:border-0 sm:bg-transparent sm:shadow-none">
        {renderedRows.map((row) => (
          <Link key={`${row.event.eventKey}-packet`} to={getGenericEventDetailPath(row.event)} className="block border-b border-gray-100 px-3 py-3 transition last:border-b-0 hover:bg-gray-50 sm:rounded-xl sm:border sm:border-blue-100 sm:bg-white sm:shadow-sm sm:hover:border-blue-200 sm:hover:bg-blue-50">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 flex-none rounded-full ${row.needsAction ? 'bg-blue-600' : row.status === 'completed' ? 'bg-emerald-500' : 'bg-gray-400'}`} aria-hidden="true" />
                  <h2 className="truncate text-sm font-black text-gray-950">{getScheduleTitle(row.event)}</h2>
                </div>
                <div className="mt-1 truncate text-xs font-semibold text-gray-500">
                  {row.event.childName} · {formatEventDateLabel(row.event.date)} {formatEventTimeLabel(row.event.date)} · {getScheduleLocationLabel(row.event)}
                </div>
                <div className="mt-1 truncate text-xs font-bold text-blue-800">
                  {row.event.practiceHomePacketSummary}
                </div>
              </div>
              <span className={`flex-none rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.04em] ${row.needsAction ? 'bg-blue-100 text-blue-800' : row.status === 'completed' ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-600'}`}>
                {row.needsAction ? 'Open' : row.status}
              </span>
            </div>
          </Link>
        ))}
      </div>
      {canShowMore ? (
        <div className="rounded-xl border border-gray-200 bg-white p-3 text-center shadow-sm">
          <div className="text-xs font-bold text-gray-500">
            Showing {renderedRows.length} of {totalCount} packets
          </div>
          <button type="button" className="secondary-button mt-2 min-h-9 px-3 py-2 text-xs" onClick={onShowMore} disabled={loadingMore}>
            {loadingMore ? 'Loading more…' : `Show ${Math.min(pageSize, remainingCount || pageSize)} more`}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function ScheduleEventCard({ event, preferGameHubForStaff, scope, auth, onDeleted }: {
  event: ParentScheduleEvent | CalendarScheduleEntry;
  preferGameHubForStaff: boolean;
  scope: ScheduleScope;
  auth?: AuthState;
  onDeleted?: () => void;
}) {
  const rsvpBadge = getScheduleRsvpBadge(event, scope);
  const eventTitle = getScheduleTitle(event);
  const defaultDetailPath = getScheduleEventDetailPath(event);
  const detailPath = getGenericEventDetailPath(event, preferGameHubForStaff) || defaultDetailPath;
  const isRsvpNeeded = isScheduleAvailabilityNeeded(event, scope);
  const hasPracticePacket = event.type === 'practice' && Boolean(event.practiceHomePacketSummary);
  const actionPills = getEventCardActionPills(event, scope);
  const mobileActionPills = actionPills
    .filter((pill) => pill !== 'Availability needed' && !pill.startsWith('Packet:'))
    .slice(0, 2);
  const metadataPills = getEventMetadataPills(event);
  const mapHref = getScheduleMapHref(event.location);
  const forecastHref = getScheduleForecastHref(event.location, event.date);
  const childLabel = getScheduleChildLabel(event);
  const tournamentInfo = getScheduleTournamentInfo(event);

  return (
    <>
      <div className={`schedule-event-row-mobile border-b border-gray-100 last:border-b-0 sm:hidden ${event.isCancelled ? 'opacity-65' : ''}`}>
        <Link to={detailPath} state={{ scheduleScope: scope }} className="schedule-event-row-detail block px-3 py-2 transition hover:bg-gray-50">
          <div className="flex items-center gap-2.5">
            <div className="flex h-12 w-11 flex-none flex-col items-center justify-center rounded-lg bg-gray-50 ring-1 ring-gray-100">
              <div className="text-[10px] font-black uppercase leading-none tracking-[0.04em] text-gray-500">{event.date.toLocaleDateString('en-US', { month: 'short' })}</div>
              <div className="mt-0.5 text-lg font-black leading-none text-gray-950">{event.date.getDate()}</div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className={`h-2.5 w-2.5 flex-none rounded-full ${event.type === 'practice' ? 'bg-amber-500' : 'bg-primary-600'}`} aria-hidden="true" />
                <h2 className={`truncate text-[15px] font-black leading-tight text-gray-950 ${event.isCancelled ? 'line-through' : ''}`}>{eventTitle}</h2>
              </div>
              <div className="mt-0.5 truncate text-xs font-bold leading-5 text-gray-600">
                {childLabel} · {event.teamName}
              </div>
              <div className="truncate text-xs font-semibold leading-5 text-gray-500">
                {getScheduleLocationLabel(event)}
              </div>
              {tournamentInfo.isTournament ? (
                <div className="truncate text-xs font-bold leading-5 text-indigo-700">
                  {tournamentInfo.label}{tournamentInfo.details ? ` - ${tournamentInfo.details}` : ''}
                </div>
              ) : null}
              {mobileActionPills.length ? (
                <div className="mt-1 flex max-h-5 flex-wrap gap-1 overflow-hidden">
                  {mobileActionPills.map((pill) => (
                    <span key={pill} className="inline-flex min-h-5 items-center rounded-full border border-gray-200 bg-white px-1.5 text-[10px] font-black leading-none text-gray-700">
                      {pill}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="flex w-[72px] flex-none flex-col items-end gap-1 text-right">
              <span className="text-xs font-black text-gray-700">{formatEventTimeLabel(event.date)}</span>
              {isRsvpNeeded ? <span className="rounded-full bg-primary-50 px-2 py-0.5 text-[10px] font-black uppercase text-primary-700">RSVP</span> : null}
              {hasPracticePacket ? <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-black uppercase text-blue-700">Packet</span> : null}
              {event.type === 'game' && getScoreLabel(event) ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-black uppercase text-emerald-700">{getScoreLabel(event)}</span> : null}
            </div>
          </div>
        </Link>
        {mapHref ? (
          <button
            type="button"
            aria-label={`Directions to ${eventTitle} at ${event.location}`}
            className="schedule-event-directions flex min-h-11 w-full items-center justify-center gap-1.5 border-t border-gray-100 px-3 text-xs font-black text-primary-700 transition hover:bg-primary-50"
            onClick={() => void openPublicUrl(mapHref)}
          >
            <MapPin className="h-4 w-4" aria-hidden="true" />
            Directions
          </button>
        ) : null}
        {auth && getScheduledEventDeleteKind(event, auth.user) ? (
          <div className="border-t border-gray-100 px-3 py-2">
            <EventDeleteControl event={event} auth={auth} onDeleted={onDeleted} buttonClassName="flex min-h-9 w-full items-center justify-center gap-1.5 rounded-full border border-rose-200 px-3 text-xs font-black text-rose-700 transition hover:bg-rose-50" />
          </div>
        ) : null}
      </div>

      <article className={`app-card schedule-event-card hidden p-4 transition sm:block ${event.isCancelled ? 'opacity-65' : ''}`}>
        <div className="flex items-start gap-3">
          <div className="schedule-card-date flex h-16 w-16 flex-none flex-col items-center justify-center rounded-2xl bg-gray-50 shadow-inner ring-1 ring-gray-200">
            <div className="text-2xl font-black leading-none text-gray-950">{event.date.getDate()}</div>
            <div className="mt-1 text-[10px] font-black uppercase tracking-[0.08em] text-gray-500">{event.date.toLocaleDateString('en-US', { weekday: 'short' })}</div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex min-h-6 items-center rounded-full px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] ${event.type === 'practice' ? 'bg-amber-100 text-amber-800' : 'bg-primary-100 text-primary-800'}`}>
              {event.type}
            </span>
            {event.isCancelled ? <span className="inline-flex min-h-6 items-center rounded-full bg-rose-100 px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] text-rose-800">Cancelled</span> : null}
            {hasPracticePacket ? <span className="inline-flex min-h-6 items-center rounded-full bg-blue-50 px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] text-blue-700">Packet ready</span> : null}
            {rsvpBadge ? <span className={`inline-flex min-h-6 items-center rounded-full border px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] ${rsvpBadge.className}`}>
              {rsvpBadge.label}
            </span> : null}
            {metadataPills.map((pill) => (
              <span key={pill} className="inline-flex min-h-6 items-center rounded-full bg-gray-100 px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] text-gray-600">
                {pill}
              </span>
            ))}
          </div>

            <h2 className={`mt-2 text-lg font-black leading-tight text-gray-950 ${event.isCancelled ? 'line-through' : ''}`}>{eventTitle}</h2>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm font-semibold text-gray-600">
              <span>{formatEventTimeLabel(event.date)}</span>
              <span className="inline-flex min-w-0 items-center gap-1">
                <MapPin className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                <span className="truncate">{getScheduleLocationLabel(event)}</span>
                {mapHref ? (
                  <a href={mapHref} target="_blank" rel="noreferrer" className="ml-1 flex-none text-xs font-black text-primary-700 hover:underline" onClick={(clickEvent) => clickEvent.stopPropagation()}>
                    Map
                  </a>
                ) : null}
                {forecastHref ? (
                  <a href={forecastHref} target="_blank" rel="noreferrer" className="ml-1 flex-none text-xs font-black text-primary-700 hover:underline" onClick={(clickEvent) => clickEvent.stopPropagation()}>
                    Forecast
                  </a>
                ) : null}
              </span>
            </div>
            <div className="mt-1 text-xs font-semibold text-gray-500">For {childLabel} · {event.teamName}</div>

            <TournamentScheduleSummary info={tournamentInfo} />

            {actionPills.length ? (
              <div className="schedule-card-pills mt-3 flex flex-wrap gap-1.5">
                {actionPills.map((pill) => (
                  <span key={pill} className="inline-flex min-h-7 items-center rounded-full border border-gray-200 bg-white px-2.5 text-xs font-black text-gray-700">
                    {pill}
                  </span>
                ))}
              </div>
            ) : null}

            <div className="schedule-card-actions mt-3 flex items-center justify-between gap-3">
              <Link to={detailPath} state={{ scheduleScope: scope }} className="secondary-button min-h-9 px-3 py-2 text-xs">
                {event.type === 'practice' ? 'Event details' : 'Game details'}
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              {auth ? <EventDeleteControl event={event} auth={auth} onDeleted={onDeleted} buttonClassName="secondary-button min-h-9 px-3 py-2 text-xs !border-rose-200 !text-rose-700 hover:!bg-rose-50" /> : null}
              <div className="hidden text-xs font-bold text-gray-400 xl:block">
                {formatEventDateLabel(event.date)}
              </div>
            </div>
          </div>
        </div>
      </article>
    </>
  );
}

function TournamentScheduleSummary({ info }: { info: ScheduleTournamentInfo }) {
  if (!info.isTournament) return null;

  const standingsRows = info.standings?.rows.slice(0, 4) || [];
  const hiddenStandingCount = Math.max((info.standings?.rows.length || 0) - standingsRows.length, 0);
  const showMatchup = Boolean(info.matchupLabel && !info.details.includes(info.matchupLabel));

  return (
    <div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50 px-3 py-2" aria-label="Tournament information">
      <div className="text-xs font-black text-indigo-950">{info.label}</div>
      {info.details ? <div className="mt-0.5 text-xs font-semibold text-indigo-800">{info.details}</div> : null}
      {showMatchup ? <div className="mt-0.5 text-xs font-semibold text-indigo-800">{info.matchupLabel}</div> : null}
      {info.standings ? (
        <div className="mt-2 border-t border-indigo-100 pt-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-black uppercase tracking-[0.04em] text-indigo-900">
            <span>{info.standings.groupName} standings</span>
            {info.standings.note ? <span className="rounded-full bg-white px-2 py-0.5 text-indigo-700">{info.standings.note}</span> : null}
          </div>
          <div className="mt-1 grid gap-1 sm:grid-cols-2">
            {standingsRows.map((row) => (
              <div key={`${row.rank}-${row.teamName}`} className="truncate text-xs font-semibold text-indigo-900">
                #{row.rank} {row.teamName}{formatTournamentStandingMeta(row)}
              </div>
            ))}
            {hiddenStandingCount ? (
              <div className="text-xs font-semibold text-indigo-700">+{hiddenStandingCount} more</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function formatTournamentStandingMeta(row: ScheduleTournamentStandingRow) {
  const parts = [
    row.record,
    row.points !== null ? `${row.points} pts` : ''
  ].filter(Boolean);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

export { getGenericEventDetailPath } from '../lib/scheduleLogic';

function getScheduleChildLabel(event: ParentScheduleEvent | CalendarScheduleEntry) {
  const names = 'childNames' in event && event.childNames.length ? event.childNames : [];
  if (names.length > 2) return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
  if (names.length) return names.join(', ');
  return event.childName || 'Player';
}

function getEventPrimaryActionText(event: ParentScheduleEvent, scope: ScheduleScope) {
  if (isScheduleAvailabilityNeeded(event, scope)) return 'Set availability';
  if (event.type === 'practice' && event.practiceHomePacketSummary) return 'Review packet';
  if (getEventOpenAssignmentCount(event) > 0) return 'Review assignments';
  if ((event.rideshareSummary?.requests || 0) > 0) return 'Check ride requests';
  return event.type === 'practice' ? 'Open practice' : 'Open game';
}

function getEventActionSummary(event: ParentScheduleEvent, scope: ScheduleScope) {
  if (isScheduleAvailabilityNeeded(event, scope)) return `RSVP needed for ${event.childName}`;
  if (event.type === 'practice' && event.practiceHomePacketSummary) return `Packet ready: ${event.practiceHomePacketSummary}`;
  const openAssignments = getEventOpenAssignmentCount(event);
  if (openAssignments > 0) return `${openAssignments} open ${openAssignments === 1 ? 'assignment' : 'assignments'}`;
  const rideRequests = event.rideshareSummary?.requests || 0;
  if (rideRequests > 0) return `${rideRequests} ride ${rideRequests === 1 ? 'request' : 'requests'}`;
  return '';
}

function getEventCardActionPills(event: ParentScheduleEvent | CalendarScheduleEntry, scope: ScheduleScope) {
  const pills: string[] = [];
  if (isScheduleAvailabilityNeeded(event, scope)) pills.push('Availability needed');
  if (event.type === 'practice' && event.practiceHomePacketSummary) pills.push(`Packet: ${event.practiceHomePacketSummary}`);
  const openAssignments = getEventOpenAssignmentCount(event);
  if (openAssignments > 0) pills.push(`${openAssignments} task${openAssignments === 1 ? '' : 's'} open`);
  const seatsLeft = event.rideshareSummary?.seatsLeft || 0;
  const rideRequests = event.rideshareSummary?.requests || 0;
  if (seatsLeft > 0) pills.push(`${seatsLeft} seats open`);
  if (rideRequests > 0) pills.push(`${rideRequests} ride ${rideRequests === 1 ? 'request' : 'requests'}`);
  return pills.slice(0, 4);
}

function isScheduleAvailabilityNeeded(event: ParentScheduleEvent | CalendarScheduleEntry, scope: ScheduleScope) {
  if (!showsScheduleRsvp(event, scope)) return false;
  if (scope === 'staff' && event.isLinkedParentChild !== true) {
    // Staff rows never read private parent notes. Keep their availability
    // indicators without relaxing the readiness gate for linked children.
    return getScheduleEventRsvpCapability(event) === 'editable'
      && normalizeRsvpResponse(event.myRsvp) === 'not_responded';
  }
  return isScheduleEventAvailabilityNeeded(event);
}

function showsScheduleRsvp(event: Pick<ParentScheduleEvent, 'childId'>, scope: ScheduleScope) {
  // Team-scope rows represent a coached team, not a child who can RSVP.
  return scope === 'staff' || !isStaffTeamScheduleRow(event);
}

function isStaffTeamScheduleRow(event: Pick<ParentScheduleEvent, 'childId'>) {
  return Boolean(event.childId?.startsWith('staff-team-'));
}

function getScheduleRsvpBadge(event: ParentScheduleEvent | CalendarScheduleEntry, scope: ScheduleScope) {
  const capability = getScheduleEventRsvpCapability(event);
  if (capability === 'calendar_only') {
    return { label: 'Calendar only', className: 'border-gray-200 bg-gray-100 text-gray-700' };
  }
  if (!showsScheduleRsvp(event, scope)) return null;
  if (capability === 'locked') {
    return { label: 'Availability closed', className: 'border-gray-200 bg-gray-100 text-gray-700' };
  }
  if (capability === 'ended') {
    return { label: 'Event ended', className: 'border-gray-200 bg-gray-100 text-gray-700' };
  }
  if (capability !== 'editable') return null;
  const rsvp = normalizeRsvpResponse(event.myRsvp);
  if (rsvp === 'not_responded' && !isScheduleAvailabilityNeeded(event, scope)) return null;
  return { label: rsvpLabels[rsvp], className: rsvpBadgeClasses[rsvp] };
}

function getEventMetadataPills(event: ParentScheduleEvent | CalendarScheduleEntry) {
  return [
    event.type === 'game' && getScoreLabel(event) ? `Final ${getScoreLabel(event)}` : '',
    event.isHome === true ? 'Home' : event.isHome === false ? 'Away' : '',
    event.seasonLabel ? event.seasonLabel : '',
    event.competitionType ? event.competitionType : '',
    event.isImported ? 'Imported' : ''
  ].filter(Boolean).slice(0, 3);
}

function getScoreLabel(event: ParentScheduleEvent | CalendarScheduleEntry) {
  if (event.type !== 'game') return '';
  if (event.homeScore === null || event.homeScore === undefined || event.awayScore === null || event.awayScore === undefined) return '';
  const status = String(event.status || '').trim().toLowerCase();
  const liveStatus = String(event.liveStatus || '').trim().toLowerCase();
  const isCompleted = status === 'completed' || status === 'final' || liveStatus === 'completed' || liveStatus === 'final';
  const isPastScheduledResult = event.date.getTime() < Date.now() - pastScheduleCutoffMs;
  if (!isCompleted && !isPastScheduledResult) return '';
  return `${event.homeScore}-${event.awayScore}`;
}

function CalendarSchedule({ month, entries, selectedDay, selectedDayEntries, preferGameHubForStaff, onMonthChange, onDaySelect, onDayClose, scope }: {
  month: Date;
  entries: CalendarScheduleEntry[];
  selectedDay: Date | null;
  selectedDayEntries: CalendarScheduleEntry[];
  preferGameHubForStaff: boolean;
  onMonthChange: (month: Date) => void;
  onDaySelect: (day: Date) => void;
  onDayClose: () => void;
  scope: ScheduleScope;
}) {
  const monthLabel = month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthStart = new Date(month.getFullYear(), month.getMonth(), 1);
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const startDow = monthStart.getDay();
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7;
  const entriesByDay = new Map<number, CalendarScheduleEntry[]>();
  entries.forEach((entry) => {
    if (entry.date.getFullYear() !== month.getFullYear() || entry.date.getMonth() !== month.getMonth()) return;
    const day = entry.date.getDate();
    entriesByDay.set(day, [...(entriesByDay.get(day) || []), entry]);
  });

  return (
    <div className="space-y-3">
      <section className="app-card overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-gray-100 bg-white p-3">
          <button type="button" className="ghost-button min-h-9 px-3" onClick={() => onMonthChange(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Prev
          </button>
          <div className="text-sm font-black text-gray-950">{monthLabel}</div>
          <button type="button" className="ghost-button min-h-9 px-3" onClick={() => onMonthChange(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
            Next
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="grid grid-cols-7 border-b border-gray-200 bg-gray-50">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
            <div key={day} className="py-2 text-center text-[11px] font-black uppercase text-gray-500">{day}</div>
          ))}
        </div>
        <div className="calendar-schedule-grid grid grid-cols-7">
          {Array.from({ length: totalCells }, (_, index) => {
            const dayNumber = index - startDow + 1;
            const inMonth = dayNumber >= 1 && dayNumber <= daysInMonth;
            const dayEntries = inMonth ? entriesByDay.get(dayNumber) || [] : [];
            const isSelected = selectedDay && selectedDay.getFullYear() === month.getFullYear() && selectedDay.getMonth() === month.getMonth() && selectedDay.getDate() === dayNumber;
            const daySummary = dayEntries.length
              ? `${dayEntries.length} ${dayEntries.length === 1 ? 'event' : 'events'}`
              : '';
            return (
              <button
                key={index}
                type="button"
                className={`min-h-24 border border-gray-100 p-1.5 text-left align-top ${inMonth ? 'bg-white hover:bg-gray-50' : 'bg-gray-50 text-gray-300'} ${isSelected ? 'ring-2 ring-primary-300' : ''}`}
                disabled={!inMonth || dayEntries.length === 0}
                onClick={() => onDaySelect(new Date(month.getFullYear(), month.getMonth(), dayNumber))}
                aria-label={inMonth ? `${monthLabel} ${dayNumber}${daySummary ? `, ${daySummary}` : ''}` : undefined}
              >
                {inMonth ? <div className="text-xs font-black text-gray-700">{dayNumber}</div> : null}
                <div className="mt-1 space-y-1">
                  {dayEntries.slice(0, 2).map((entry) => (
                    <div key={entry.eventKey} className={`truncate rounded px-1 py-0.5 text-[10px] font-bold ${entry.type === 'practice' ? 'bg-amber-100 text-amber-800' : 'bg-primary-100 text-primary-800'}`}>
                      {getScheduleTitle(entry)}
                    </div>
                  ))}
                  {dayEntries.length > 2 ? <div className="text-[10px] font-semibold text-gray-400">+{dayEntries.length - 2} more</div> : null}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <CalendarEventPicker
        scope={scope}
        day={selectedDay}
        entries={selectedDayEntries}
        preferGameHubForStaff={preferGameHubForStaff}
        onClose={onDayClose}
      />
    </div>
  );
}

function CalendarEventPicker({ day, entries, preferGameHubForStaff, onClose, scope }: {
  day: Date | null;
  entries: CalendarScheduleEntry[];
  preferGameHubForStaff: boolean;
  onClose: () => void;
  scope: ScheduleScope;
}) {
  if (!day) return null;

  const dayLabel = day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const eventCountLabel = `${entries.length} ${entries.length === 1 ? 'event' : 'events'}`;

  return (
    <Modal overlayClassName="z-[70] flex items-end bg-gray-950/40 p-0 sm:items-center sm:p-6" ariaLabelledBy="calendar-event-picker-title" onClose={onClose}>
      <section className="relative w-full overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:mx-auto sm:max-w-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-4 py-3">
          <div className="min-w-0">
            <div className="app-label">Calendar</div>
            <h2 id="calendar-event-picker-title" className="mt-1 truncate text-lg font-black text-gray-950">{dayLabel}</h2>
            <div className="mt-0.5 text-xs font-semibold text-gray-500">{eventCountLabel}</div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white text-lg font-black leading-none text-gray-500 transition hover:border-gray-300 hover:text-gray-700"
              aria-label="Close calendar events"
              onClick={onClose}
            >
              <span aria-hidden="true">×</span>
            </button>
            <button type="button" className="ghost-button !min-h-9 !px-3 !py-2 !text-xs" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {entries.length ? (
          <div className="max-h-[65vh] overflow-y-auto p-3 sm:max-h-[70vh]">
            <div className="space-y-2">
              {entries.map((entry) => (
                <CalendarEventPickerRow scope={scope} key={entry.eventKey} entry={entry} preferGameHubForStaff={preferGameHubForStaff} />
              ))}
            </div>
          </div>
        ) : (
          <div className="p-5 text-sm font-semibold text-gray-500">No events on this day.</div>
        )}
      </section>
    </Modal>
  );
}

function CalendarEventPickerRow({ entry, preferGameHubForStaff, scope }: { entry: CalendarScheduleEntry; preferGameHubForStaff: boolean; scope: ScheduleScope }) {
  const needsRsvp = entry.childRsvps.length
    ? entry.childRsvps.some((child) => isScheduleAvailabilityNeeded({ ...entry, ...child }, scope))
    : isScheduleAvailabilityNeeded(entry, scope);
  const childLabel = entry.childNames.length ? entry.childNames.join(', ') : entry.childName;
  const actionLabel = entry.type === 'practice' ? 'Open practice' : 'Open game';
  const tournamentInfo = getScheduleTournamentInfo(entry);

  return (
    <Link to={getGenericEventDetailPath(entry, preferGameHubForStaff)} state={{ scheduleScope: scope }} className="block rounded-2xl border border-gray-200 bg-white p-3 shadow-sm transition hover:border-primary-200 hover:bg-primary-50" onClick={(event) => event.stopPropagation()}>
      <div className="flex items-start gap-3">
        <div className="flex h-12 w-16 flex-none flex-col items-center justify-center rounded-xl bg-gray-50 ring-1 ring-gray-100">
          <div className="text-sm font-black leading-none text-gray-950">{formatEventTimeLabel(entry.date)}</div>
          <div className="mt-1 text-[10px] font-black uppercase tracking-[0.04em] text-gray-500">{entry.type}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className={`h-2.5 w-2.5 flex-none rounded-full ${entry.type === 'practice' ? 'bg-amber-500' : 'bg-primary-600'}`} aria-hidden="true" />
            <h3 className="truncate text-sm font-black text-gray-950">{getScheduleTitle(entry)}</h3>
          </div>
          <div className="mt-1 truncate text-xs font-bold text-gray-600">{childLabel} · {entry.teamName}</div>
          <div className="mt-0.5 truncate text-xs font-semibold text-gray-500">{getScheduleLocationLabel(entry, 'Location TBD')}</div>
          {tournamentInfo.isTournament ? (
            <div className="mt-0.5 truncate text-xs font-bold text-indigo-700">{tournamentInfo.label}</div>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {needsRsvp ? <span className="rounded-full bg-primary-50 px-2 py-0.5 text-[10px] font-black uppercase text-primary-700">RSVP needed</span> : null}
            {entry.practiceHomePacketSummary ? <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-black uppercase text-blue-700">Packet</span> : null}
            {entry.childNames.length > 1 ? <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-black uppercase text-gray-600">Average {entry.childNames.length} players</span> : null}
          </div>
        </div>
        <span className="mt-1 flex-none rounded-full bg-gray-950 px-3 py-1.5 text-[11px] font-black text-white">{actionLabel}</span>
      </div>
    </Link>
  );
}
