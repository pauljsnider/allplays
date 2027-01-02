import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, ClipboardCheck, ExternalLink, FileText, Radio, RefreshCw, Share2, Users, Video, type LucideIcon } from 'lucide-react';
import {
  cancelPracticeOccurrenceForApp,
  cancelScheduledGameForApp,
  isGameLiveStatusStuck,
  loadScheduleStatTrackerConfigsForApp,
  loadScheduledPracticeSeriesForEdit,
  repairStuckLiveGameStatusForApp,
  updateScheduledGameForApp,
  updateScheduledPracticeForApp,
  revertScheduledPracticeOccurrenceForApp,
  type DeleteScheduledEventResult,
  type ScheduleGameFormInput,
  type SchedulePracticeFormInput,
  type PracticeRecurrenceFormInput,
  type ScheduleStatTrackerConfigOption,
  onPracticePacketConfirmed,
  loadStaffPracticePacket,
  loadStaffPracticeAttendance,
  markScopedParentPracticePacketComplete,
  loadHomeScoringPlayers,
  saveStaffPracticeAttendance,
  saveStaffPracticePacket,
  updateGameScore,
  type PracticeAttendancePlayer,
  type StaffPracticeAttendance,
  type StaffPracticePacket,
  type StaffPracticePacketBlock,
  type ParentPracticePacket,
  type ScopedParentPracticePacket,
  type ScheduleHomeScoringPlayer,
} from '../../lib/scheduleService';
import { readPublishedPractice } from '../../lib/standalonePractice';
import { assertPacketSession, capturePacketSession } from '../../lib/authService';
import { getLiveScoreBlockReason, isFinalGame, LiveScorePublishingClosedError } from '../../lib/liveScoreEligibility';
import type { PlayerGameStatResult, LineupDraftPreviewResult } from '../../lib/scheduleGameDayService';
import { openPublicUrl, sharePublicUrl } from '../../lib/publicActions';
import {
  buildGameHubDestinations,
  buildPracticeHubDestinations,
  type ScheduleHubDestination,
  type ScheduleHubIcon
} from '../../lib/scheduleHub';
import { useShellLayout } from '../../lib/useShellLayout';
import { CompactMeta } from '../../components/schedule/CompactMeta';
import { EventDeleteControl } from '../../components/schedule/EventDeleteControl';
import { Modal } from '../../components/Modal';
import { GameReplayEditor, canManageGameReplay } from '../../components/schedule/GameReplayEditor';
import {
  buildCoachesOnlyGameNoteScopeKey,
  CoachesOnlyGameNotesPanel
} from '../../components/schedule/CoachesOnlyGameNotesPanel';
import { PracticeAttendancePanel } from '../../components/schedule/PracticeAttendancePanel';
import { ReportMarkdownText } from '../../components/schedule/ReportMarkdownText';
import { ScoreStepper } from '../../components/schedule/ScoreStepper';
import { Status } from '../../components/schedule/ScheduleStatus';
import {
  formatEventDateLabel,
  formatEventTimeLabel,
  getScheduleLocationLabel,
  getScheduleTitle,
  getLiveClockViewModel,
  isScheduleEventLiveNow,
  type ParentScheduleEvent,
  type PracticePacketCompletion,
} from '../../lib/scheduleLogic';
import { DEFAULT_TEAM_CONVERSATION_ID } from '../../lib/chatLogic';
import type { LiveGameChatMessage } from '../../lib/liveGameChatService';
import type { LiveGameReaction, LiveGameReactionType } from '../../lib/liveGameReactionsService';
import { loadApprovedMobileVoiceNotes, type GameWrapupArtifacts, type PracticeFeedItem } from '../../lib/gameWrapupService';
import type { PracticeTimelineBlock, PracticeTimelineDrillOption } from '../../lib/practiceTimelineService';
import type { TrackStatsheetReviewRow } from '../../lib/statsheetImportService';
import type { AuthState } from '../../lib/types';
import { isActiveGameForLive, type ReplayArchiveState, type YouTubeReplayVideo } from '../../lib/youtubeReplay';
import { isDiamondScorebookUiEnabled } from '../../lib/launchFeatures';
import { createLogger } from '../../lib/logger';
import { isLegacyTrackingEngine } from '../../lib/trackingEngine';
import { useScheduleEventDetailContext } from './ScheduleEventDetailContext';

const logger = createLogger('schedule-event-detail');
const DIAMOND_INSTANCE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getDiamondLiveEngagementContext(
  event: Pick<ParentScheduleEvent, 'trackingEngine' | 'diamondScorebookInstanceId'>,
) {
  if (event.trackingEngine !== 'diamond-v2') return null;
  const instanceId = String(event.diamondScorebookInstanceId || '').trim().toLowerCase();
  return DIAMOND_INSTANCE_ID_PATTERN.test(instanceId)
    ? { trackingEngine: 'diamond-v2' as const, instanceId }
    : null;
}

type LiveGameChatModule = typeof import('../../lib/liveGameChatService');
type LiveGameReactionsModule = typeof import('../../lib/liveGameReactionsService');
type DiamondLiveEngagementModule = typeof import('../../lib/diamondLiveEngagementService');
type GameDayLineupBuilderModule = typeof import('../../lib/gameDayLineupBuilder');
type GameWrapupServiceModule = typeof import('../../lib/gameWrapupService');
type PracticeTimelineServiceModule = typeof import('../../lib/practiceTimelineService');
type StatsheetImportServiceModule = typeof import('../../lib/statsheetImportService');
type LegacyScheduleHelpersModule = typeof import('../../lib/adapters/legacyScheduleHelpers');
type GameReportSectionsModule = typeof import('../../components/schedule/GameReportSections');
type ScheduleGameDayServiceModule = typeof import('../../lib/scheduleGameDayService');
type DiamondScorebookServiceModule = typeof import('../../lib/diamondScorebookService');

let liveGameChatModulePromise: Promise<LiveGameChatModule> | null = null;
let liveGameReactionsModulePromise: Promise<LiveGameReactionsModule> | null = null;
let diamondLiveEngagementModulePromise: Promise<DiamondLiveEngagementModule> | null = null;
let gameDayLineupBuilderModulePromise: Promise<GameDayLineupBuilderModule> | null = null;
let gameWrapupServiceModulePromise: Promise<GameWrapupServiceModule> | null = null;
let practiceTimelineServiceModulePromise: Promise<PracticeTimelineServiceModule> | null = null;
let statsheetImportServiceModulePromise: Promise<StatsheetImportServiceModule> | null = null;
let legacyScheduleHelpersModulePromise: Promise<LegacyScheduleHelpersModule> | null = null;
let gameReportSectionsModulePromise: Promise<GameReportSectionsModule> | null = null;
let scheduleGameDayServiceModulePromise: Promise<ScheduleGameDayServiceModule> | null = null;
let diamondScorebookServiceModulePromise: Promise<DiamondScorebookServiceModule> | null = null;
let scheduleGameDayServiceImporter = () => import('../../lib/scheduleGameDayService');

function loadLiveGameChatModule() {
  if (!liveGameChatModulePromise) liveGameChatModulePromise = import('../../lib/liveGameChatService');
  return liveGameChatModulePromise;
}

function loadLiveGameReactionsModule() {
  if (!liveGameReactionsModulePromise) liveGameReactionsModulePromise = import('../../lib/liveGameReactionsService');
  return liveGameReactionsModulePromise;
}

function loadDiamondLiveEngagementModule() {
  if (!diamondLiveEngagementModulePromise) diamondLiveEngagementModulePromise = import('../../lib/diamondLiveEngagementService');
  return diamondLiveEngagementModulePromise;
}

export function loadGameDayLineupBuilderModule() {
  if (!gameDayLineupBuilderModulePromise) gameDayLineupBuilderModulePromise = import('../../lib/gameDayLineupBuilder');
  return gameDayLineupBuilderModulePromise;
}

export function loadGameWrapupServiceModule() {
  if (!gameWrapupServiceModulePromise) gameWrapupServiceModulePromise = import('../../lib/gameWrapupService');
  return gameWrapupServiceModulePromise;
}

export function loadPracticeTimelineServiceModule() {
  if (!practiceTimelineServiceModulePromise) practiceTimelineServiceModulePromise = import('../../lib/practiceTimelineService');
  return practiceTimelineServiceModulePromise;
}

export function loadStatsheetImportServiceModule() {
  if (!statsheetImportServiceModulePromise) statsheetImportServiceModulePromise = import('../../lib/statsheetImportService');
  return statsheetImportServiceModulePromise;
}

export function loadLegacyScheduleHelpersModule() {
  if (!legacyScheduleHelpersModulePromise) legacyScheduleHelpersModulePromise = import('../../lib/adapters/legacyScheduleHelpers');
  return legacyScheduleHelpersModulePromise;
}

export function loadGameReportSectionsModule() {
  if (!gameReportSectionsModulePromise) gameReportSectionsModulePromise = import('../../components/schedule/GameReportSections');
  return gameReportSectionsModulePromise;
}

export function loadScheduleGameDayService() {
  if (!scheduleGameDayServiceModulePromise) scheduleGameDayServiceModulePromise = scheduleGameDayServiceImporter();
  return scheduleGameDayServiceModulePromise;
}

export function loadDiamondScorebookService() {
  if (!diamondScorebookServiceModulePromise) diamondScorebookServiceModulePromise = import('../../lib/diamondScorebookService');
  return diamondScorebookServiceModulePromise;
}

export function setScheduleGameDayServiceImporterForTest(importer?: () => Promise<ScheduleGameDayServiceModule>) {
  scheduleGameDayServiceModulePromise = null;
  scheduleGameDayServiceImporter = importer || (() => import('../../lib/scheduleGameDayService'));
}

export function shouldCheckDiamondActivation(
  event?: ParentScheduleEvent | null,
  canUpdateScore = false,
  diamondScorebookUiEnabled = isDiamondScorebookUiEnabled()
) {
  const sport = String(event?.sport || '').trim().toLowerCase();
  const isDiamondSport = sport === 'baseball'
    || sport === 'softball'
    || sport === 'fastpitch'
    || sport === 'fastpitch softball';
  return Boolean(
    event
    && diamondScorebookUiEnabled === true
    && canUpdateScore
    && event.type === 'game'
    && event.isDbGame
    && !event.isCancelled
    && isLegacyTrackingEngine(event.trackingEngine)
    && Boolean(event.statTrackerConfigId)
    && isDiamondSport
  );
}

const DeferredGameReportSections = lazy(() => (
  loadGameReportSectionsModule().then((module) => ({ default: module.GameReportSections }))
));

export type GameHubPanelId = 'foul' | 'chat' | 'reactions' | 'wrapup' | 'statsheet' | 'lineup' | 'substitutions' | 'report';
type HomeScoringPlayersUpdater = (players: ScheduleHomeScoringPlayer[]) => ScheduleHomeScoringPlayer[];
type ActiveLiveReaction = LiveGameReaction & { localId: string; emoji: string };
type DiamondInteractionWindowGate = {
  isOpen: boolean;
  isChecking: boolean;
  hasError: boolean;
  revalidate: () => Promise<boolean>;
};

const DIAMOND_TERMINAL_INTERACTION_STATES = new Set([
  'completed',
  'final',
  'correction',
  'cancelled',
  'canceled',
  'deleted',
]);

function isLocallyTerminalDiamondEvent(event: ParentScheduleEvent) {
  const statuses = [event.status, event.liveStatus]
    .map((value) => String(value || '').trim().toLowerCase());
  return event.isCancelled === true
    || statuses.some((status) => DIAMOND_TERMINAL_INTERACTION_STATES.has(status));
}

function useDiamondInteractionWindowGate(
  event: ParentScheduleEvent,
  active: boolean,
  authUserId: string | null | undefined,
): DiamondInteractionWindowGate {
  const trackingEngine = event.trackingEngine;
  const scorebookInstanceId = event.diamondScorebookInstanceId;
  const normalizedAuthUserId = typeof authUserId === 'string' ? authUserId.trim() : '';
  const context = useMemo(
    () => getDiamondLiveEngagementContext({
      trackingEngine,
      diamondScorebookInstanceId: scorebookInstanceId,
    }),
    [scorebookInstanceId, trackingEngine],
  );
  const localLifecycleKey = JSON.stringify([
    event.isCancelled === true,
    event.status || null,
    event.liveStatus || null,
  ]);
  const identityKey = context
    ? JSON.stringify([event.teamId, event.id, context.instanceId, normalizedAuthUserId, localLifecycleKey])
    : '';
  const identityKeyRef = useRef(identityKey);
  identityKeyRef.current = identityKey;
  const requestSequenceRef = useRef(0);
  const locallyTerminal = isLocallyTerminalDiamondEvent(event);
  const [snapshot, setSnapshot] = useState({
    identityKey: '',
    isOpen: false,
    isChecking: false,
    hasError: false,
  });

  const revalidate = useCallback(async () => {
    if (!context || !identityKey || !normalizedAuthUserId || locallyTerminal) return false;
    const requestSequence = requestSequenceRef.current + 1;
    requestSequenceRef.current = requestSequence;
    setSnapshot({ identityKey, isOpen: false, isChecking: true, hasError: false });
    try {
      const service = await loadDiamondLiveEngagementModule();
      const isOpen = await service.loadDiamondLiveInteractionWindow({
        teamId: event.teamId,
        gameId: event.id,
        instanceId: context.instanceId,
      });
      if (identityKeyRef.current !== identityKey || requestSequenceRef.current !== requestSequence) return false;
      setSnapshot({ identityKey, isOpen: isOpen === true, isChecking: false, hasError: false });
      return isOpen === true;
    } catch {
      if (identityKeyRef.current === identityKey && requestSequenceRef.current === requestSequence) {
        setSnapshot({ identityKey, isOpen: false, isChecking: false, hasError: true });
      }
      return false;
    }
  }, [context, event.id, event.teamId, identityKey, locallyTerminal, normalizedAuthUserId]);

  useEffect(() => {
    if (!active || !context || !normalizedAuthUserId || locallyTerminal) return undefined;
    void revalidate();
    return () => {
      requestSequenceRef.current += 1;
    };
  }, [active, context, locallyTerminal, normalizedAuthUserId, revalidate]);

  const isCurrent = snapshot.identityKey === identityKey;
  return {
    isOpen: Boolean(isCurrent && snapshot.isOpen && !locallyTerminal),
    isChecking: Boolean(isCurrent && snapshot.isChecking),
    hasError: Boolean(isCurrent && snapshot.hasError),
    revalidate,
  };
}

function getDiamondInteractionWindowNotice(
  gate: DiamondInteractionWindowGate,
  interactionLabel: 'chat' | 'reactions',
) {
  if (gate.isChecking) return `Checking the server game window for live ${interactionLabel}…`;
  if (gate.hasError) return `Unable to verify the server game window. Live ${interactionLabel} stays locked until you retry.`;
  if (!gate.isOpen) return `Live ${interactionLabel} is closed outside the server-verified game window.`;
  return null;
}

const gameHubPanelDetails: Record<GameHubPanelId, { label: string; elementId: string }> = {
  foul: { label: 'Foul tracker', elementId: 'game-hub-foul-panel' },
  chat: { label: 'Live chat', elementId: 'game-hub-chat-panel' },
  reactions: { label: 'Live reactions', elementId: 'game-hub-reactions-panel' },
  wrapup: { label: 'Post-game wrap-up', elementId: 'game-hub-wrapup-panel' },
  statsheet: { label: 'Statsheet import', elementId: 'game-hub-statsheet-panel' },
  lineup: { label: 'Lineup builder', elementId: 'game-hub-lineup-panel' },
  substitutions: { label: 'Live substitutions', elementId: 'game-hub-substitutions-panel' },
  report: { label: 'Report sections', elementId: 'game-hub-report-panel' }
};

const hubIconComponents: Record<ScheduleHubIcon, LucideIcon> = {
  video: Video,
  radio: Radio,
  'file-text': FileText,
  share: Share2,
  'clipboard-check': ClipboardCheck,
  users: Users
};

export function shouldShowLiveScoreControls(event?: ParentScheduleEvent | null, user?: AuthState['user'] | null) {
  return Boolean(event && event.type !== 'practice' && event.isDbGame && !event.isCancelled && event.canUpdateScore && user);
}

export function supportsBasketballGameTools(event?: ParentScheduleEvent | null) {
  const sport = String(event?.sport || '').trim().toLowerCase();
  return !sport || sport.includes('basketball');
}

export function shouldPersistLineupDraft(user: AuthState['user'] | null | undefined, formationId: string, _lineups: Record<string, string>) {
  return Boolean(user?.uid && String(formationId || '').trim());
}

export function shouldAutosaveLineupDraft(isDirty: boolean, formationId: string, _lineups: Record<string, string>) {
  return Boolean(isDirty && String(formationId || '').trim());
}

export function shouldAutosaveGeneratedLineupDraft(existingGamePlan: Record<string, any> | null | undefined, previewGamePlan: Record<string, any> | null | undefined) {
  const hasExistingDraft = Boolean(existingGamePlan?.lineups && typeof existingGamePlan.lineups === 'object' && Object.keys(existingGamePlan.lineups).length);
  const hasPreviewDraft = Boolean(previewGamePlan?.lineups && typeof previewGamePlan.lineups === 'object' && Object.keys(previewGamePlan.lineups).length);
  return !hasExistingDraft && hasPreviewDraft;
}

function padDatePart(value: number) {
  return String(value).padStart(2, '0');
}
function toDatetimeLocalInputValue(value: Date | string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}T${padDatePart(date.getHours())}:${padDatePart(date.getMinutes())}`;
}
function getDefaultPracticeEndDate(startDate: Date) {
  return new Date(startDate.getTime() + 90 * 60000);
}

function buildPracticeFormFromEvent(event: ParentScheduleEvent): SchedulePracticeFormInput {
  const startDate = event.date instanceof Date ? event.date : new Date(event.date);
  const endDate = event.endDate instanceof Date ? event.endDate : (event.endDate ? new Date(event.endDate) : getDefaultPracticeEndDate(startDate));
  return {
    title: event.title || 'Practice',
    startDate,
    endDate,
    location: event.location || '',
    notes: event.notes || '',
    recurrence: { isRecurring: event.id.includes('__') }
  };
}

function buildGameFormFromEvent(event: ParentScheduleEvent): ScheduleGameFormInput {
  const startDate = event.date instanceof Date ? event.date : new Date(event.date);
  const endDate = event.endDate instanceof Date ? event.endDate : (event.endDate ? new Date(event.endDate) : null);
  const arrivalTime = event.arrivalTime instanceof Date ? event.arrivalTime : (event.arrivalTime ? new Date(event.arrivalTime) : null);
  return {
    opponent: event.opponent || event.title || '',
    startDate,
    endDate,
    location: event.location || '',
    arrivalTime,
    isHome: event.isHome === false ? false : event.isHome === true ? true : null,
    notes: event.notes || '',
    statTrackerConfigId: event.statTrackerConfigId || '',
    competitionType: event.competitionType || 'league',
    countsTowardSeasonRecord: event.countsTowardSeasonRecord !== false,
    opponentTeamId: event.opponentTeamId || null,
    opponentTeamName: event.opponentTeamName || null,
    opponentTeamPhoto: event.opponentTeamPhoto || null
  };
}

function toScheduleEditDateKey(value: Date | string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function buildGameFormResetKey(event: ParentScheduleEvent) {
  return [
    event.eventKey,
    event.opponent || '',
    event.title || '',
    toScheduleEditDateKey(event.date),
    toScheduleEditDateKey(event.endDate),
    event.location || '',
    toScheduleEditDateKey(event.arrivalTime),
    event.isHome === false ? 'away' : event.isHome === true ? 'home' : 'neutral',
    event.notes || '',
    event.statTrackerConfigId || '',
    event.competitionType || 'league',
    event.countsTowardSeasonRecord !== false ? 'counts' : 'exhibition',
    event.opponentTeamId || '',
    event.opponentTeamName || '',
    event.opponentTeamPhoto || ''
  ].join('\u001f');
}

function GameScheduleEditPanel({ auth, event, onEventRefresh, onDeleted }: { auth: AuthState; event: ParentScheduleEvent; onEventRefresh?: () => Promise<void> | void; onDeleted?: (result: DeleteScheduledEventResult) => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ScheduleGameFormInput>(() => buildGameFormFromEvent(event));
  const [configs, setConfigs] = useState<ScheduleStatTrackerConfigOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const hasPinnedDiamondFields = event.trackingEngine === 'diamond-v2';
  const trackerConfigId = form.statTrackerConfigId || '';
  const showAssignedTrackerOption = !hasPinnedDiamondFields && trackerConfigId
    && !configs.some((config) => config.id === trackerConfigId);
  const formResetKey = buildGameFormResetKey(event);
  const eventRef = useRef(event);
  eventRef.current = event;

  useEffect(() => {
    setForm(buildGameFormFromEvent(eventRef.current));
  }, [formResetKey]);

  useEffect(() => {
    if (!open || !auth.user) return;
    let cancelled = false;
    setConfigError(null);
    loadScheduleStatTrackerConfigsForApp(event.teamId, auth.user)
      .then((nextConfigs) => {
        if (!cancelled) setConfigs(nextConfigs);
      })
      .catch((error: any) => {
        if (!cancelled) setConfigError(error?.message || 'Unable to load tracker configs.');
      });
    return () => {
      cancelled = true;
    };
  }, [auth.user, event.teamId, open]);

  const updateField = (field: keyof ScheduleGameFormInput, value: string | Date | boolean | null) => {
    setForm((current) => ({ ...current, [field]: value }));
    setStatus(null);
  };

  const saveGame = async (submitEvent: FormEvent<HTMLFormElement>) => {
    submitEvent.preventDefault();
    if (!auth.user || saving) return;
    setSaving(true);
    setStatus(null);
    try {
      if (hasPinnedDiamondFields) {
        await updateScheduledGameForApp(event.teamId, event.id, form, auth.user, { preservePinnedDiamondFields: true });
      } else {
        await updateScheduledGameForApp(event.teamId, event.id, form, auth.user);
      }
      // Refresh the parent's event state before announcing success, so the
      // game header shows the saved gym/location instead of the stale one
      // until reload (#5311). A refresh failure must not mask the save.
      try {
        await onEventRefresh?.();
      } catch {
        // The save landed; the event-details cache was invalidated, so the
        // next load still shows the saved values.
      }
      setStatus({ tone: 'success', message: 'Game schedule was updated.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to update game.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="app-card p-3 sm:p-4" aria-label="Edit game schedule">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-black uppercase tracking-[0.04em] text-primary-700">Schedule management</div>
          <h2 className="mt-1 text-base font-black text-gray-950">Edit game</h2>
          <p className="mt-1 text-sm font-semibold text-gray-500">{hasPinnedDiamondFields
            ? 'Update opponent, timing, location, and other schedule details without changing pinned Diamond fields.'
            : 'Update opponent, timing, location, home/away, and tracker config without touching score data.'}</p>
        </div>
        <button type="button" className="secondary-button" onClick={() => setOpen((current) => !current)}>{open ? 'Hide editor' : 'Edit game'}</button>
        <EventDeleteControl event={event} auth={auth} onDeleted={onDeleted} />
      </div>
      {canManageGameReplay(event, auth) ? (
        <button type="button" className="secondary-button mt-3" onClick={() => {
          const heading = document.getElementById('game-replay-heading');
          heading?.scrollIntoView({ block: 'center' });
          heading?.focus({ preventScroll: true });
        }}>Edit recording link</button>
      ) : null}
      {open ? (
        <form className="mt-3" onSubmit={saveGame}>
          <fieldset className="min-w-0 space-y-3" disabled={saving}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Opponent<input className="auth-input mt-1" value={form.opponent} onChange={(e) => updateField('opponent', e.target.value)} /></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Location<input className="auth-input mt-1" value={form.location || ''} onChange={(e) => updateField('location', e.target.value)} /></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Starts<input type="datetime-local" className="auth-input mt-1" value={toDatetimeLocalInputValue(form.startDate)} onChange={(e) => updateField('startDate', new Date(e.target.value))} /></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Ends<input type="datetime-local" className="auth-input mt-1" value={toDatetimeLocalInputValue(form.endDate)} onChange={(e) => updateField('endDate', e.target.value ? new Date(e.target.value) : null)} /></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Arrival<input type="datetime-local" className="auth-input mt-1" value={toDatetimeLocalInputValue(form.arrivalTime)} onChange={(e) => updateField('arrivalTime', e.target.value ? new Date(e.target.value) : null)} /></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Home / away<select className="auth-input mt-1 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-500" value={form.isHome === false ? 'away' : form.isHome === true ? 'home' : 'neutral'} onChange={(e) => updateField('isHome', e.target.value === 'neutral' ? null : e.target.value === 'home')} disabled={hasPinnedDiamondFields} aria-describedby={hasPinnedDiamondFields ? 'diamond-pinned-game-fields-note' : undefined}><option value="home">Home</option><option value="away">Away</option><option value="neutral">Neutral</option></select></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Tracker config<select className="auth-input mt-1 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-500" value={trackerConfigId} onChange={(e) => updateField('statTrackerConfigId', e.target.value)} disabled={hasPinnedDiamondFields} aria-describedby={hasPinnedDiamondFields ? 'diamond-pinned-game-fields-note' : undefined}><option value="">No tracker config</option>{showAssignedTrackerOption ? <option value={trackerConfigId}>Assigned tracker config: {trackerConfigId}</option> : null}{configs.map((config) => <option key={config.id} value={config.id}>{config.name}</option>)}</select></label>
              <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Competition<select className="auth-input mt-1" value={form.competitionType || 'league'} onChange={(e) => updateField('competitionType', e.target.value)}><option value="league">League</option><option value="tournament">Tournament</option><option value="scrimmage">Scrimmage</option><option value="friendly">Friendly</option></select></label>
            </div>
            {hasPinnedDiamondFields ? <p id="diamond-pinned-game-fields-note" className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-semibold text-sky-800">Home/away and tracker config are locked after Diamond activation.</p> : null}
            <label className="flex items-center gap-2 text-sm font-black text-gray-800"><input type="checkbox" checked={form.countsTowardSeasonRecord !== false} onChange={(e) => updateField('countsTowardSeasonRecord', e.target.checked)} /> Counts toward season record</label>
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Notes<textarea className="auth-input mt-1 min-h-20" value={form.notes || ''} onChange={(e) => updateField('notes', e.target.value)} /></label>
            <button type="submit" className="primary-button">{saving ? 'Saving' : 'Save game'}</button>
            {configError ? <div className="rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-700">{configError}</div> : null}
          </fieldset>
        </form>
      ) : null}
      {status ? <div className={`mt-3 rounded-2xl border px-3 py-2 text-sm font-bold ${status.tone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700'}`}>{status.message}</div> : null}
    </section>
  );
}

function PracticeScheduleEditPanel({ auth, event, onDeleted }: { auth: AuthState; event: ParentScheduleEvent; onDeleted?: (result: DeleteScheduledEventResult) => void }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<'occurrence' | 'series'>(event.id.includes('__') ? 'occurrence' : 'series');
  const [form, setForm] = useState<SchedulePracticeFormInput>(() => buildPracticeFormFromEvent(event));
  const [seriesId, setSeriesId] = useState<string | null>(null);
  const [seriesEventId, setSeriesEventId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    setForm(buildPracticeFormFromEvent(event));
    setScope(event.id.includes('__') ? 'occurrence' : 'series');
    setSeriesId(null);
    setSeriesEventId(null);
    setStatus(null);
  }, [event, event.eventKey]);

  const updateField = (field: keyof SchedulePracticeFormInput, value: string | Date | PracticeRecurrenceFormInput) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const loadSeries = async () => {
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      const loaded = await loadScheduledPracticeSeriesForEdit(event.teamId, event.id, auth.user);
      setForm(loaded.input);
      setSeriesId(loaded.seriesId || null);
      setSeriesEventId(loaded.eventId);
      setScope('series');
      setOpen(true);
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to load practice series.' });
    } finally {
      setSaving(false);
    }
  };

  const savePractice = async (submitEvent: FormEvent<HTMLFormElement>) => {
    submitEvent.preventDefault();
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      await updateScheduledPracticeForApp(event.teamId, form, auth.user, {
        eventId: scope === 'series' ? (seriesEventId || event.id) : event.id,
        seriesId,
        scope
      });
      setStatus({ tone: 'success', message: scope === 'occurrence' ? 'This practice occurrence was updated.' : 'Practice series was updated.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to update practice.' });
    } finally {
      setSaving(false);
    }
  };

  const revertOccurrence = async () => {
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      await revertScheduledPracticeOccurrenceForApp(event.teamId, event.id, auth.user);
      setStatus({ tone: 'success', message: 'This occurrence now follows the series again.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to revert this occurrence.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="app-card p-3 sm:p-4" aria-label="Edit practice schedule">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-black uppercase tracking-[0.04em] text-primary-700">Schedule management</div>
          <h2 className="mt-1 text-base font-black text-gray-950">Edit practice</h2>
          <p className="mt-1 text-sm font-semibold text-gray-500">
            {event.id.includes('__')
              ? 'Change just this practice or the whole weekly series. Saved changes show up on the team schedule for coaches and families.'
              : 'Change the time, location, or notes. Saved changes show up on the team schedule for coaches and families.'}
          </p>
        </div>
        <button type="button" className="secondary-button" onClick={() => setOpen((current) => !current)}>{open ? 'Hide editor' : 'Edit practice'}</button>
        <EventDeleteControl event={event} auth={auth} onDeleted={onDeleted} />
      </div>
      {open ? (
        <form className="mt-3 space-y-3" onSubmit={savePractice}>
          {event.id.includes('__') ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <button type="button" className={scope === 'occurrence' ? 'primary-button' : 'secondary-button'} onClick={() => { setScope('occurrence'); setForm(buildPracticeFormFromEvent(event)); }}>This occurrence</button>
              <button type="button" className={scope === 'series' ? 'primary-button' : 'secondary-button'} onClick={loadSeries} disabled={saving}>Entire series</button>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Title<input className="auth-input mt-1" value={form.title} onChange={(e) => updateField('title', e.target.value)} /></label>
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Location<input className="auth-input mt-1" value={form.location || ''} onChange={(e) => updateField('location', e.target.value)} /></label>
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Starts<input type="datetime-local" className="auth-input mt-1" value={toDatetimeLocalInputValue(form.startDate)} onChange={(e) => updateField('startDate', new Date(e.target.value))} /></label>
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Ends<input type="datetime-local" className="auth-input mt-1" value={toDatetimeLocalInputValue(form.endDate)} onChange={(e) => updateField('endDate', new Date(e.target.value))} /></label>
          </div>
          <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Notes<textarea className="auth-input mt-1 min-h-20" value={form.notes || ''} onChange={(e) => updateField('notes', e.target.value)} /></label>
          {scope === 'series' ? <PracticeRecurrenceFields form={form} onChange={setForm} /> : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Saving' : 'Save practice'}</button>
            {event.id.includes('__') ? <button type="button" className="secondary-button" disabled={saving} onClick={revertOccurrence}>Revert occurrence</button> : null}
          </div>
        </form>
      ) : null}
      {status ? <div className={`mt-3 rounded-2xl border px-3 py-2 text-sm font-bold ${status.tone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-rose-200 bg-rose-50 text-rose-700'}`}>{status.message}</div> : null}
    </section>
  );
}

function PracticeRecurrenceFields({ form, onChange }: { form: SchedulePracticeFormInput; onChange: (form: SchedulePracticeFormInput) => void }) {
  const recurrence = form.recurrence || { isRecurring: false };
  const byDays = new Set(recurrence.byDays || []);
  const setRecurrence = (next: Partial<PracticeRecurrenceFormInput>) => onChange({ ...form, recurrence: { ...recurrence, ...next } });
  const days = [['MO', 'Mon'], ['TU', 'Tue'], ['WE', 'Wed'], ['TH', 'Thu'], ['FR', 'Fri'], ['SA', 'Sat'], ['SU', 'Sun']];
  return (
    <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3">
      <label className="flex items-center gap-2 text-sm font-black text-gray-800"><input type="checkbox" checked={recurrence.isRecurring === true} onChange={(e) => setRecurrence({ isRecurring: e.target.checked })} /> Weekly recurrence</label>
      {recurrence.isRecurring ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            {days.map(([value, label]) => (
              <label key={value} className="rounded-full border border-gray-200 bg-white px-3 py-1 text-xs font-black text-gray-700"><input className="mr-1" type="checkbox" checked={byDays.has(value)} onChange={(e) => { const next = new Set(byDays); if (e.target.checked) next.add(value); else next.delete(value); setRecurrence({ byDays: Array.from(next) }); }} />{label}</label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Every<input type="number" min="1" className="auth-input mt-1" value={recurrence.interval || 1} onChange={(e) => setRecurrence({ interval: Number(e.target.value) || 1 })} /></label>
            <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Ends<select className="auth-input mt-1" value={recurrence.endType || 'never'} onChange={(e) => setRecurrence({ endType: e.target.value as PracticeRecurrenceFormInput['endType'] })}><option value="never">Never</option><option value="until">On date</option><option value="count">After count</option></select></label>
            {recurrence.endType === 'until' ? <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Until<input type="date" className="auth-input mt-1" value={recurrence.untilValue || ''} onChange={(e) => setRecurrence({ untilValue: e.target.value })} /></label> : null}
            {recurrence.endType === 'count' ? <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Count<input type="number" min="1" className="auth-input mt-1" value={recurrence.countValue || 10} onChange={(e) => setRecurrence({ countValue: Number(e.target.value) || 10 })} /></label> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function LiveGameReactionsPanel({ auth, event, diamondInteractionWindow }: {
  auth: AuthState;
  event: ParentScheduleEvent;
  diamondInteractionWindow: DiamondInteractionWindowGate;
}) {
  const [reactionsModule, setReactionsModule] = useState<LiveGameReactionsModule | null>(null);
  const [activeReactions, setActiveReactions] = useState<ActiveLiveReaction[]>([]);
  const [sendStatus, setSendStatus] = useState<string | null>(null);
  const [sendingReactionKey, setSendingReactionKey] = useState<LiveGameReactionType | null>(null);
  const timeoutIdsRef = useRef<number[]>([]);

  useEffect(() => {
    void loadLiveGameReactionsModule().then(setReactionsModule);
  }, []);

  const isDiamondGame = event.trackingEngine === 'diamond-v2';
  const diamondTrackingEngine = event.trackingEngine;
  const diamondScorebookInstanceId = event.diamondScorebookInstanceId;
  const diamondContext = useMemo(
    () => getDiamondLiveEngagementContext({ trackingEngine: diamondTrackingEngine, diamondScorebookInstanceId }),
    [diamondTrackingEngine, diamondScorebookInstanceId]
  );
  const canReact = reactionsModule
    ? isDiamondGame
      ? Boolean(diamondContext && auth.user?.uid && diamondInteractionWindow.isOpen)
      : reactionsModule.canUseLiveGameReactions(event, { now: new Date() })
    : false;
  const reactionNotice = reactionsModule
    ? isDiamondGame
      ? getDiamondInteractionWindowNotice(diamondInteractionWindow, 'reactions')
      : reactionsModule.getLiveGameReactionNotice(event, { now: new Date() })
    : null;
  const reactionOptions = reactionsModule ? reactionsModule.liveGameReactionOptions : [];
  const reactionsReady = Boolean(reactionsModule && reactionOptions.length);

  useEffect(() => {
    if (!reactionsModule || !event.isDbGame || !event.teamId || !event.id) return undefined;
    if (isDiamondGame && !diamondContext) {
      setSendStatus('The Diamond game generation is unavailable. Refresh before reacting.');
      return undefined;
    }

    const { subscribeToLiveGameReactions, liveGameReactionOptions: options } = reactionsModule;
    const handleReaction = (reaction: LiveGameReaction) => {
      const normalizedType = options.some((option) => option.key === reaction.type)
        ? reaction.type
        : 'fire';
      const emoji = options.find((r) => r.key === normalizedType)?.emoji || '🔥';
      const nextReaction: ActiveLiveReaction = {
        ...reaction,
        type: normalizedType,
        localId: `${reaction.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        emoji
      };
      setActiveReactions((current) => [...current, nextReaction].slice(-12));
      const timeoutId = window.setTimeout(() => {
        setActiveReactions((current) => current.filter((item) => item.localId !== nextReaction.localId));
        timeoutIdsRef.current = timeoutIdsRef.current.filter((item) => item !== timeoutId);
      }, 2400);
      timeoutIdsRef.current.push(timeoutId);
    };
    const handleError = (error: any) => {
      setSendStatus(error?.message || 'Live reactions disconnected.');
    };
    const unsubscribe = diamondContext
      ? subscribeToLiveGameReactions(
          event.teamId,
          event.id,
          handleReaction,
          handleError,
          { diamond: diamondContext }
        )
      : subscribeToLiveGameReactions(
          event.teamId,
          event.id,
          handleReaction,
          handleError
        );

    return () => {
      unsubscribe?.();
      timeoutIdsRef.current.forEach((timeoutId) => window.clearTimeout(timeoutId));
      timeoutIdsRef.current = [];
    };
  }, [
    reactionsModule,
    event.id,
    event.isDbGame,
    event.teamId,
    isDiamondGame,
    diamondTrackingEngine,
    diamondScorebookInstanceId,
    diamondContext,
  ]);

  const sendReaction = async (type: LiveGameReactionType) => {
    if (!reactionsModule || !canReact || !event.teamId || !event.id || !auth.user?.uid || sendingReactionKey === type) return;
    setSendingReactionKey(type);
    setSendStatus(null);
    try {
      if (isDiamondGame && !(await diamondInteractionWindow.revalidate())) {
        setSendStatus('Live reactions are locked until the server confirms the game window.');
        return;
      }
      await reactionsModule.sendLiveGameReaction(event.teamId, event.id, {
        type,
        user: auth.user,
        ...(diamondContext ? { diamond: diamondContext } : {}),
      });
    } catch (error: any) {
      setSendStatus(error?.message || 'Unable to send reaction.');
    } finally {
      window.setTimeout(() => setSendingReactionKey((current) => (current === type ? null : current)), 1000);
    }
  };

  if (!event.isDbGame) return null;

  return (
    <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-3" data-testid="live-game-reactions-panel">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-amber-700">Live reactions</div>
          <div className="mt-1 text-sm font-semibold text-gray-900">Send the same quick emoji bursts the web live viewer uses.</div>
        </div>
        <div className="rounded-full bg-white px-3 py-1 text-xs font-black text-amber-700 shadow-sm">
          {activeReactions.length ? `${activeReactions.length} live` : 'Ready'}
        </div>
      </div>

      <div className="relative mt-3 min-h-24 overflow-hidden rounded-2xl border border-white/80 bg-gradient-to-br from-white via-white to-amber-50 px-3 py-3">
        <div className="flex flex-wrap gap-2" aria-label="Live reaction stream">
          {activeReactions.length ? activeReactions.map((reaction) => (
            <span
              key={reaction.localId}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-amber-100 bg-white text-2xl shadow-sm"
              aria-label={`Live reaction ${reaction.type}`}
            >
              {reaction.emoji}
            </span>
          )) : (
            <span className="text-sm font-semibold text-gray-500">Reactions from the app and web viewer will pop in here during the game.</span>
          )}
        </div>
      </div>

      <div className="mt-3 flex min-h-11 flex-wrap gap-2">
        {reactionsReady ? reactionOptions.map((reaction) => {
          const disabled = !canReact || sendingReactionKey === reaction.key;
          return (
            <button
              key={reaction.key}
              type="button"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-amber-200 bg-white px-3 text-2xl shadow-sm transition hover:border-amber-300 hover:bg-amber-100 disabled:opacity-50"
              onClick={() => sendReaction(reaction.key)}
              disabled={disabled}
              aria-label={reaction.label}
            >
              {reaction.emoji}
            </button>
          );
        }) : Array.from({ length: 5 }).map((_, index) => (
          <span
            key={`reaction-loading-${index}`}
            className="inline-flex min-h-11 min-w-11 animate-pulse items-center justify-center rounded-full border border-amber-100 bg-white/80 px-3"
            aria-hidden="true"
          />
        ))}
      </div>

      <div className="mt-2 text-xs font-semibold text-gray-500">
        {reactionsReady
          ? (reactionNotice || 'Shared Firestore stream. App and web viewers see the same reactions in real time.')
          : 'Loading reaction controls…'}
      </div>
      {isDiamondGame && diamondInteractionWindow.hasError ? (
        <button
          type="button"
          className="mt-2 min-h-10 rounded-full border border-amber-300 bg-white px-3 text-xs font-black text-amber-800"
          onClick={() => void diamondInteractionWindow.revalidate()}
          disabled={diamondInteractionWindow.isChecking}
        >
          Retry live interaction check
        </button>
      ) : null}
      {sendStatus ? <div className="mt-2 text-xs font-bold text-rose-700">{sendStatus}</div> : null}
    </div>
  );
}

function LiveGameChatPanel({ auth, event, diamondInteractionWindow }: {
  auth: AuthState;
  event: ParentScheduleEvent;
  diamondInteractionWindow: DiamondInteractionWindowGate;
}) {
  const [chatModule, setChatModule] = useState<LiveGameChatModule | null>(null);
  const [messages, setMessages] = useState<LiveGameChatMessage[]>([]);
  const [messageText, setMessageText] = useState('');
  const [anonymousDisplayName, setAnonymousDisplayName] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [removingMessageId, setRemovingMessageId] = useState('');
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const stickToLatestRef = useRef(true);
  const shouldFollowLatestRef = useRef(true);

  useEffect(() => {
    void loadLiveGameChatModule().then(setChatModule);
  }, []);

  const isDiamondGame = event.trackingEngine === 'diamond-v2';
  const diamondTrackingEngine = event.trackingEngine;
  const diamondScorebookInstanceId = event.diamondScorebookInstanceId;
  const diamondContext = useMemo(
    () => getDiamondLiveEngagementContext({ trackingEngine: diamondTrackingEngine, diamondScorebookInstanceId }),
    [diamondTrackingEngine, diamondScorebookInstanceId]
  );
  const canChat = chatModule
    ? isDiamondGame
      ? Boolean(diamondContext && auth.user?.uid && diamondInteractionWindow.isOpen)
      : chatModule.canUseLiveGameChat(event, { now: new Date() })
    : false;
  const chatNotice = chatModule
    ? isDiamondGame
      ? getDiamondInteractionWindowNotice(diamondInteractionWindow, 'chat')
      : chatModule.getLiveGameChatNotice(event, { now: new Date() })
    : null;
  const canSend = canChat && Boolean(messageText.trim()) && !sending;
  const latestMessageId = messages[messages.length - 1]?.id || '';

  const scrollToLatest = useCallback(() => {
    const container = messagesScrollRef.current;
    if (!container) return;

    container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    stickToLatestRef.current = true;
  }, []);

  const followLatestIfNeeded = useCallback(() => {
    const container = messagesScrollRef.current;
    if (!container) return;
    if (stickToLatestRef.current || isLiveGameChatNearBottom(container)) {
      scrollToLatest();
    }
  }, [scrollToLatest]);

  const scrollScheduler = useMemo(
    () => createLiveGameChatScrollScheduler(followLatestIfNeeded),
    [followLatestIfNeeded]
  );

  const handleMessagesScroll = useCallback(() => {
    stickToLatestRef.current = isLiveGameChatNearBottom(messagesScrollRef.current);
  }, []);

  useLayoutEffect(() => {
    if (!messages.length || !shouldFollowLatestRef.current) return;
    scrollScheduler.schedule();
  }, [latestMessageId, messages.length, scrollScheduler]);

  useEffect(() => () => scrollScheduler.cancel(), [scrollScheduler]);

  useEffect(() => {
    if (!chatModule || !event.isDbGame || !event.teamId || !event.id) return undefined;

    setLoading(true);
    setStatus(null);
    stickToLatestRef.current = true;
    shouldFollowLatestRef.current = true;
    if (isDiamondGame && !diamondContext) {
      setStatus({ tone: 'error', message: 'The Diamond game generation is unavailable. Refresh before using chat.' });
      setLoading(false);
      return undefined;
    }
    const handleMessages = (nextMessages: LiveGameChatMessage[]) => {
      shouldFollowLatestRef.current = stickToLatestRef.current || isLiveGameChatNearBottom(messagesScrollRef.current);
      setMessages(sortLiveGameChatMessages(nextMessages));
      setLoading(false);
    };
    const handleError = (subscribeError: any) => {
      setStatus({ tone: 'error', message: subscribeError?.message || 'Unable to load live chat.' });
      setLoading(false);
    };
    const unsubscribe = diamondContext
      ? chatModule.subscribeToLiveGameChat(
          event.teamId,
          event.id,
          handleMessages,
          handleError,
          { diamond: diamondContext }
        )
      : chatModule.subscribeToLiveGameChat(
          event.teamId,
          event.id,
          handleMessages,
          handleError
        );

    return () => {
      scrollScheduler.cancel();
      unsubscribe?.();
    };
  }, [
    chatModule,
    event.id,
    event.isDbGame,
    event.teamId,
    isDiamondGame,
    diamondTrackingEngine,
    diamondScorebookInstanceId,
    diamondContext,
    scrollScheduler,
  ]);

  const sendMessage = async (submitEvent: FormEvent) => {
    submitEvent.preventDefault();
    if (!chatModule || !canChat || !event.teamId || !event.id || !messageText.trim() || sending) return;

    shouldFollowLatestRef.current = stickToLatestRef.current || isLiveGameChatNearBottom(messagesScrollRef.current);
    setSending(true);
    setStatus(null);
    try {
      if (isDiamondGame && !(await diamondInteractionWindow.revalidate())) {
        setStatus({ tone: 'error', message: 'Live chat is locked until the server confirms the game window.' });
        return;
      }
      await chatModule.sendLiveGameChatMessage(event.teamId, event.id, {
        text: messageText,
        user: auth.user || undefined,
        anonymousDisplayName,
        ...(diamondContext ? { diamond: diamondContext } : {}),
      });
      setMessageText('');
      setStatus({ tone: 'success', message: 'Message sent.' });
    } catch (sendError: any) {
      setStatus({ tone: 'error', message: sendError?.message || 'Unable to send message.' });
    } finally {
      setSending(false);
    }
  };

  const removeMessage = async (message: LiveGameChatMessage) => {
    if (
      !chatModule
      || !diamondContext
      || !event.isTeamAdmin
      || !auth.user?.uid
      || !message.id
      || removingMessageId
    ) return;
    if (!window.confirm('Remove this message from the live game chat?')) return;
    setRemovingMessageId(message.id);
    setStatus(null);
    try {
      await chatModule.moderateLiveGameChatMessage(event.teamId, event.id, message.id, {
        user: auth.user,
        diamond: diamondContext,
      });
      setStatus({ tone: 'success', message: 'Message removed.' });
    } catch (removeError: any) {
      setStatus({ tone: 'error', message: removeError?.message || 'Unable to remove the message.' });
    } finally {
      setRemovingMessageId('');
    }
  };

  if (!event.isDbGame) return null;

  return (
    <div className="mt-3 rounded-2xl border border-sky-200 bg-sky-50/60 p-3" data-testid="live-game-chat-panel">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-sky-700">Live chat</div>
          <div className="mt-1 text-sm font-semibold text-gray-900">Read and send game-day chat without leaving this screen.</div>
        </div>
        <div className="rounded-full bg-white px-3 py-1 text-xs font-black text-sky-700 shadow-sm">
          {messages.length ? `${messages.length} messages` : 'Ready'}
        </div>
      </div>

      <div className="mt-3 rounded-2xl border border-white/80 bg-white p-3 shadow-sm">
        <div
          ref={messagesScrollRef}
          className="max-h-64 overflow-y-auto pr-1"
          aria-label="Live chat messages"
          data-testid="live-game-chat-messages"
          onScroll={handleMessagesScroll}
        >
          <div className="space-y-2">
            {loading ? (
              <div className="text-sm font-semibold text-gray-500">Loading live chat…</div>
            ) : messages.length ? messages.map((message) => (
              <article key={message.id} className="rounded-xl border border-gray-100 bg-gray-50 p-2.5" data-testid={`live-chat-message-${message.id}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-sm font-black text-gray-950">{message.senderName || 'Fan'}</div>
                  <div className="text-[11px] font-semibold text-gray-500">{formatLiveGameChatTimestamp(message.createdAt)}</div>
                </div>
                <div className="mt-1 text-sm font-semibold leading-5 text-gray-700">{String(message.text || '').trim() || ' '}</div>
                {isDiamondGame && event.isTeamAdmin ? (
                  <button
                    type="button"
                    className="mt-2 min-h-8 rounded-lg px-2 text-xs font-black text-red-700 transition hover:bg-red-50 disabled:opacity-60"
                    aria-label={`Remove live chat message from ${message.senderName || 'Fan'}`}
                    disabled={Boolean(removingMessageId)}
                    onClick={() => void removeMessage(message)}
                  >
                    {removingMessageId === message.id ? 'Removing…' : 'Remove'}
                  </button>
                ) : null}
              </article>
            )) : (
              <div className="text-sm font-semibold text-gray-500">No messages yet. Start the game-day chat.</div>
            )}
          </div>
        </div>

        <form className="mt-3 space-y-2" onSubmit={sendMessage}>
          {!auth.user ? (
            <label className="block">
              <span className="app-label">Display name</span>
              <input
                className="auth-input mt-1 min-h-10 !px-3 !py-2 text-sm"
                value={anonymousDisplayName}
                onChange={(changeEvent) => setAnonymousDisplayName(changeEvent.target.value)}
                maxLength={60}
                placeholder="Your name"
                disabled={!canChat || sending}
              />
            </label>
          ) : null}
          <label className="block">
            <span className="sr-only">Live chat message</span>
            <textarea
              aria-label="Live chat message"
              className="auth-input min-h-24 resize-none !px-3 !py-2 text-sm font-semibold"
              value={messageText}
              onChange={(changeEvent) => setMessageText(changeEvent.target.value)}
              placeholder={canChat ? 'Send a message to fans and parents' : 'Live chat is locked'}
              maxLength={280}
              disabled={!canChat || sending}
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-gray-500">{chatNotice || 'Shared with the same live-game chat stream as the web viewer.'}</div>
            <button
              type="submit"
              className="primary-button min-h-10 px-4 text-sm disabled:opacity-60"
              disabled={!canSend}
            >
              {sending ? 'Sending' : 'Send'}
            </button>
          </div>
          {isDiamondGame && diamondInteractionWindow.hasError ? (
            <button
              type="button"
              className="min-h-10 rounded-full border border-sky-300 bg-white px-3 text-xs font-black text-sky-800"
              onClick={() => void diamondInteractionWindow.revalidate()}
              disabled={diamondInteractionWindow.isChecking}
            >
              Retry live interaction check
            </button>
          ) : null}
        </form>
      </div>

      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}
    </div>
  );
}

function LazyGameHubPanel({
  panelId,
  title,
  description,
  open,
  onToggle,
  keepMounted = false,
  children
}: {
  panelId: string;
  title: string;
  description: string;
  open: boolean;
  onToggle: () => void;
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const [hasOpened, setHasOpened] = useState(open);

  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);

  return (
    <div className="mt-3">
      <button
        type="button"
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 text-left transition hover:border-primary-200 hover:bg-primary-50"
        onClick={onToggle}
        aria-label={title}
        aria-expanded={open}
        aria-controls={panelId}
      >
        <div className="min-w-0">
          <div className="text-sm font-black text-gray-950">{title}</div>
          <div className="mt-1 text-xs font-semibold text-gray-500">{description}</div>
        </div>
        <ChevronDown className={`h-4 w-4 flex-none text-gray-500 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open || (keepMounted && hasOpened) ? (
        <div id={panelId} className="scroll-mt-40" hidden={!open}>{children}</div>
      ) : null}
    </div>
  );
}

const LiveGameClockNowContext = createContext<Date | null>(null);

function LiveGameClockTickerProvider({ event, children }: { event: ParentScheduleEvent; children: ReactNode }) {
  const [clockNow, setClockNow] = useState(() => new Date());

  useEffect(() => {
    setClockNow(new Date());
    if (!event.liveClockRunning) return undefined;
    const intervalId = window.setInterval(() => setClockNow(new Date()), 1000);
    return () => window.clearInterval(intervalId);
  }, [event.eventKey, event.liveClockMs, event.liveClockRunning, event.liveClockPeriod, event.liveClockUpdatedAt]);

  return <LiveGameClockNowContext.Provider value={clockNow}>{children}</LiveGameClockNowContext.Provider>;
}

function useLiveGameClockNow() {
  return useContext(LiveGameClockNowContext) || new Date();
}

function GameHubLiveClockBadge({ event }: { event: ParentScheduleEvent }) {
  const clockNow = useLiveGameClockNow();
  const liveClockView = getLiveClockViewModel(event, clockNow);

  if (!liveClockView) return null;

  return (
    <div className="inline-flex min-h-6 items-center rounded-full border border-rose-200 bg-rose-50 px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] text-rose-700 tabular-nums" aria-label="Live game clock">
      {liveClockView.label}
    </div>
  );
}

function DiamondActivationCard({ event, canUpdateScore, diamondScorebookUiEnabled }: {
  event: ParentScheduleEvent;
  canUpdateScore: boolean;
  diamondScorebookUiEnabled: boolean;
}) {
  const navigate = useNavigate();
  const [access, setAccess] = useState<Awaited<ReturnType<DiamondScorebookServiceModule['getDiamondAccess']>> | null>(null);
  const [captureMode, setCaptureMode] = useState<'quick' | 'full'>('quick');
  const [activating, setActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shouldCheck = shouldCheckDiamondActivation(event, canUpdateScore, diamondScorebookUiEnabled);

  useEffect(() => {
    let cancelled = false;
    setAccess(null);
    setError(null);
    if (!shouldCheck) return undefined;
    void loadDiamondScorebookService()
      .then((service) => service.getDiamondAccess(event.teamId, { gameId: event.id }))
      .then((result) => {
        if (!cancelled) setAccess(result);
      })
      .catch(() => {
        // Access and rollout reads fail closed. In disabled/unreadable mode this
        // optional card stays absent and the existing legacy tools remain intact.
      });
    return () => {
      cancelled = true;
    };
  }, [event.eventKey, event.id, event.teamId, shouldCheck]);

  if (!shouldCheck || !access?.eligible || !access.canManage || !access.teamOptIn || access.policyMode === 'disabled') {
    return null;
  }

  const activate = async () => {
    if (activating || !isDiamondScorebookUiEnabled()) return;
    const confirmed = window.confirm(
      `Use Diamond ${captureMode === 'full' ? 'Full' : 'Quick'} capture for this game? `
      + 'This permanently assigns this untracked game to the Diamond ledger; the legacy tracker will remain available for every other game.'
    );
    if (!confirmed) return;
    setActivating(true);
    setError(null);
    try {
      const service = await loadDiamondScorebookService();
      await service.activateDiamondGame({ teamId: event.teamId, gameId: event.id, captureMode });
      navigate(`/schedule/${encodeURIComponent(event.teamId)}/${encodeURIComponent(event.id)}/diamond-v2`);
    } catch (activationError: any) {
      setError(activationError?.message || 'Diamond could not claim this game. The legacy tracker is still available.');
    } finally {
      setActivating(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-3" data-testid="diamond-activation-card">
      <div className="text-sm font-black text-emerald-950">Diamond scorebook</div>
      <p className="mt-1 text-xs font-semibold leading-5 text-emerald-900">
        Quick keeps taps minimal. Full records pitches, fielding chains, and scoring judgments for complete stats.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="Diamond capture mode">
        {(['quick', 'full'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            className={`min-h-11 rounded-xl border px-3 text-sm font-black ${captureMode === mode ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-emerald-300 bg-white text-emerald-900'}`}
            aria-pressed={captureMode === mode}
            onClick={() => setCaptureMode(mode)}
            disabled={activating}
          >
            {mode === 'quick' ? 'Quick capture' : 'Full capture'}
          </button>
        ))}
      </div>
      <button type="button" className="primary-button mt-3 min-h-11 w-full justify-center px-4 text-sm" onClick={() => void activate()} disabled={activating}>
        <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
        {activating ? 'Starting Diamond…' : 'Start Diamond scorebook'}
      </button>
      {error ? <div className="mt-2 text-xs font-bold text-red-700" role="alert">{error}</div> : null}
    </div>
  );
}

function getDestinationShare(destination: ScheduleHubDestination) {
  if (destination.actionKind !== 'share' && destination.hideShareButton) return null;
  return {
    id: destination.id,
    label: destination.shareLabel,
    title: destination.shareTitle,
    text: destination.shareText,
    url: destination.shareUrl === null ? undefined : (destination.shareUrl || destination.url)
  };
}

export function ScheduleGameHubSection({ auth, event, childEvents, packetChildId, packetRows = childEvents, familyIncomplete, standalone, shareRowsCurrent, requestedPanel, onPanelChange, onScoreUpdated, onLiveClockUpdated, onWrapupCompleted, onStatsheetImported, onGameCancelled, onPracticeOccurrenceCancelled, onGamePlanPublished, onReplayVideoUpdated, onEventRefresh, onEventDeleted }: {
  auth: AuthState;
  event: ParentScheduleEvent;
  childEvents: ParentScheduleEvent[];
  packetChildId?: string;
  familyIncomplete?: boolean;
  packetRows?: ParentScheduleEvent[] | null;
  standalone?: ParentScheduleEvent;
  shareRowsCurrent: boolean;
  requestedPanel: GameHubPanelId | null;
  onPanelChange: (panel: GameHubPanelId | null) => void;
  onScoreUpdated: (homeScore: number, awayScore: number) => void;
  onLiveClockUpdated: (payload: Partial<ParentScheduleEvent> & { period?: string | null }) => void;
  onWrapupCompleted: (payload: { homeScore: number; awayScore: number; postGameNotes: string; summary?: string; practiceFeedItems?: PracticeFeedItem[] }) => void;
  onStatsheetImported: (payload: { homeScore: number; awayScore: number; statSheetPhotoUrl?: string | null }) => void;
  onGameCancelled: () => void;
  onPracticeOccurrenceCancelled: () => void;
  onGamePlanPublished: (gamePlan: Record<string, any>) => void;
  onReplayVideoUpdated: (replayVideo: YouTubeReplayVideo | null, replayState: ReplayArchiveState) => void;
  onEventRefresh: () => Promise<void> | void;
  onEventDeleted?: (result: DeleteScheduledEventResult) => void;
}) {
  const { isDesktopWeb } = useShellLayout();
  const { teamId: routeTeamId, eventId: routeEventId } = useParams();
  const shareAttempt = useRef(0);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [cancelStatus, setCancelStatus] = useState<{ tone: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // In-app confirm (#5325): window.confirm never surfaces in automated
  // browsers and embedded webviews, so the Cancel button silently did
  // nothing. The confirm now renders as a Modal in the app itself.
  const [confirmingCancel, setConfirmingCancel] = useState<'game' | 'practice' | null>(null);
  const [openPanels, setOpenPanels] = useState<Record<string, boolean>>({});
  const [homeScoringPlayers, setHomeScoringPlayers] = useState<ScheduleHomeScoringPlayer[]>([]);
  const [loadingHomeScoringPlayers, setLoadingHomeScoringPlayers] = useState(false);
  const statusLabel = getEventStatusLabel(event);
  const scoreLabel = getScoreLabel(event);
  const isPractice = event.type === 'practice';
  const showAdminPracticeTimeline = Boolean(isPractice && event.isTeamAdmin);
  const showNonAdminPracticePacketFirst = Boolean(isPractice && !event.isTeamAdmin);
  const canUpdateScore = shouldShowLiveScoreControls(event, auth.user);
  const diamondScorebookUiEnabled = isDiamondScorebookUiEnabled();
  const isDiamondOwned = event.trackingEngine === 'diamond-v2';
  const isLegacyOwned = isLegacyTrackingEngine(event.trackingEngine);
  const hasUnknownTrackingEngine = !isDiamondOwned && !isLegacyOwned;
  const canUseLegacyScoring = canUpdateScore && isLegacyOwned;
  const canLaunchStandardTracker = canUseLegacyScoring && Boolean(event.statTrackerConfigId);
  const hasBasketballGameTools = supportsBasketballGameTools(event);
  const canWrapup = canUseLegacyScoring;
  const canCancelGame = Boolean(
    !isPractice && event.isDbGame && !event.isCancelled && event.canUpdateScore && (!isDiamondOwned || event.isTeamAdmin) && auth.user
  );
  const repairedStuckLiveStatusRef = useRef<string | null>(null);
  useEffect(() => {
    // Repair path (#5321): a game stamped live by an early score/stat write
    // shows as live before it starts. When a team admin opens the hub,
    // reset it to scheduled once and refresh; the display guard already
    // hides the false live label everywhere else.
    if (!auth.user || !canUpdateScore || !event.isTeamAdmin || !event.isDbGame || isPractice) return;
    if (repairedStuckLiveStatusRef.current === event.eventKey) return;
    if (!isGameLiveStatusStuck(event as Record<string, any>)) return;
    repairedStuckLiveStatusRef.current = event.eventKey;
    void repairStuckLiveGameStatusForApp(event.teamId, event.id, event as Record<string, any>, auth.user)
      .then((repaired) => { if (repaired) void onEventRefresh(); })
      .catch((error) => logger.warn('Unable to repair stuck live game status.', { error }));
  }, [auth.user, canUpdateScore, event, isPractice, onEventRefresh]);
  const isRecurringPracticeOccurrence = Boolean(isPractice && event.id.includes('__'));
  const canCancelPracticeOccurrence = Boolean(isRecurringPracticeOccurrence && event.isDbGame && !event.isCancelled && event.isTeamAdmin && auth.user);
  const canPublishLineup = Boolean(!isPractice && event.isDbGame && event.isTeamStaff && isLegacyOwned);
  const notifiesCounterpartTeam = Boolean(event.sharedScheduleOpponentTeamId);
  const diamondInteractionWindow = useDiamondInteractionWindowGate(
    event,
    isDiamondOwned && Boolean(openPanels.chat || openPanels.reactions),
    auth.user?.uid,
  );
  const hubDestinations = isPractice ? buildPracticeHubDestinations(event) : buildGameHubDestinations(event);
  const sharePayloads = hubDestinations.map(getDestinationShare);
  const shareScope = JSON.stringify([
    auth.user?.uid, routeTeamId, routeEventId, event.teamId, event.id, event.eventKey, event.childId, event.type,
    shareRowsCurrent, sharePayloads.filter((payload) => payload !== null).sort((a, b) => a.id.localeCompare(b.id))
  ]);
  useLayoutEffect(() => {
    setShareStatus(null);
    return () => { shareAttempt.current += 1; };
  }, [shareScope]);
  const standardTrackerHref = `/schedule/${encodeURIComponent(event.teamId)}/${encodeURIComponent(event.id)}/track`;
  const diamondScorebookHref = `/schedule/${encodeURIComponent(event.teamId)}/${encodeURIComponent(event.id)}/diamond-v2`;
  const availablePanelIds = useMemo(() => {
    const panels: GameHubPanelId[] = [];
    if (canUseLegacyScoring && hasBasketballGameTools) panels.push('foul');
    if (!isPractice) panels.push('reactions', 'chat');
    if (canWrapup) panels.push('wrapup', 'statsheet');
    if (canPublishLineup) panels.push('lineup', 'substitutions');
    if (!isPractice) panels.push('report');
    return panels;
  }, [canPublishLineup, canUseLegacyScoring, canWrapup, hasBasketballGameTools, isPractice]);
  const requestedPanelAvailable = requestedPanel && availablePanelIds.includes(requestedPanel)
    ? requestedPanel
    : null;
  const requestedPanelOpen = requestedPanelAvailable
    ? Boolean(openPanels[requestedPanelAvailable])
    : false;

  useEffect(() => {
    setOpenPanels({});
  }, [event.eventKey]);

  useEffect(() => {
    if (!requestedPanelAvailable) return undefined;

    setOpenPanels((current) => current[requestedPanelAvailable]
      ? current
      : { ...current, [requestedPanelAvailable]: true });

    return undefined;
  }, [requestedPanelAvailable]);

  useLayoutEffect(() => {
    if (!requestedPanelAvailable || !requestedPanelOpen) return;
    const panel = document.getElementById(gameHubPanelDetails[requestedPanelAvailable].elementId);
    if (panel && typeof panel.scrollIntoView === 'function') {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [requestedPanelAvailable, requestedPanelOpen]);

  useEffect(() => {
    let cancelled = false;
    if (!canUseLegacyScoring || !hasBasketballGameTools) {
      setHomeScoringPlayers([]);
      setLoadingHomeScoringPlayers(false);
      return undefined;
    }
    async function loadPlayers() {
      setLoadingHomeScoringPlayers(true);
      try {
        const players = await loadHomeScoringPlayers(event.teamId, event.id);
        if (!cancelled) setHomeScoringPlayers(Array.isArray(players) ? players : []);
      } catch (error) {
        logger.warn('Unable to load home scoring players.', { error });
        if (!cancelled) setHomeScoringPlayers([]);
      } finally {
        if (!cancelled) setLoadingHomeScoringPlayers(false);
      }
    }
    void loadPlayers();
    return () => {
      cancelled = true;
    };
  }, [canUseLegacyScoring, event.teamId, event.id, event.eventKey, hasBasketballGameTools]);

  const updateHomeScoringPlayers = useCallback((updater: HomeScoringPlayersUpdater) => {
    setHomeScoringPlayers(updater);
  }, []);

  const openPanel = useCallback((panelId: GameHubPanelId) => {
    setOpenPanels((current) => current[panelId] ? current : { ...current, [panelId]: true });
    onPanelChange(panelId);
  }, [onPanelChange]);

  const togglePanel = useCallback((panelId: GameHubPanelId) => {
    const nextOpen = !openPanels[panelId];
    setOpenPanels((current) => ({ ...current, [panelId]: nextOpen }));
    onPanelChange(nextOpen ? panelId : requestedPanel === panelId ? null : requestedPanel);
  }, [onPanelChange, openPanels, requestedPanel]);

  const cancelGame = async () => {
    if (!auth.user) return;
    setConfirmingCancel(null);
    setCancelling(true);
    setCancelStatus(null);
    try {
      const result = await cancelScheduledGameForApp(event, auth.user);
      onGameCancelled();
      setCancelStatus(result.notificationError
        ? { tone: 'warning', message: `Game cancelled, but team chat notification failed: ${result.notificationError}` }
        : { tone: 'success', message: notifiesCounterpartTeam ? 'Game cancelled and both team chats notified.' : 'Game cancelled and team chat notified.' });
    } catch (error: any) {
      setCancelStatus({ tone: 'error', message: error?.message || 'Unable to cancel game.' });
    } finally {
      setCancelling(false);
    }
  };

  const cancelPracticeOccurrence = async () => {
    if (!auth.user) return;
    setConfirmingCancel(null);
    setCancelling(true);
    setCancelStatus(null);
    try {
      await cancelPracticeOccurrenceForApp(event, auth.user);
      onPracticeOccurrenceCancelled();
      setCancelStatus({ tone: 'success', message: 'Practice occurrence cancelled for this date only.' });
    } catch (error: any) {
      setCancelStatus({ tone: 'error', message: error?.message || 'Unable to cancel practice occurrence.' });
    } finally {
      setCancelling(false);
    }
  };

  const sharePublicDestination = async (destination: NonNullable<ReturnType<typeof getDestinationShare>>) => {
    if (!shareRowsCurrent) return;
    const attempt = ++shareAttempt.current;
    const isCurrent = () => shareAttempt.current === attempt;
    setShareStatus(null);
    const { title, text, url, label } = destination;
    const clipboardText = url ? `${text}\n${url}` : text;
    const result = await sharePublicUrl({ title, text, url, clipboardText }, { isCurrent }).catch(() => 'failed');
    if (!isCurrent()) return;
    if (result === 'shared') {
      setShareStatus(`${label} share sheet opened.`);
    } else if (result === 'copied') {
      setShareStatus(url ? `${label} link copied.` : `${label} details copied.`);
    } else if (result === 'failed') {
      setShareStatus(`Unable to share ${label.toLowerCase()} from this device.`);
    }
  };

  return (
    <section className={`space-y-3 ${canUseLegacyScoring && !isDesktopWeb ? 'mobile-live-score-tray-offset' : ''}`}>
      {showNonAdminPracticePacketFirst ? <PracticePacketSection familyIncomplete={familyIncomplete} standalone={standalone} requested={packetChildId} auth={auth} event={event} childEvents={packetRows} refreshDetail={onEventRefresh} /> : null}
      {showAdminPracticeTimeline ? <PracticeTimelineSection key={`${event.teamId}/${event.id}`} auth={auth} event={event} /> : null}
      {!isPractice && event.isTeamAdmin && event.isDbGame && !event.isCancelled ? (
        <GameScheduleEditPanel key={`${event.teamId}/${event.id}`} auth={auth} event={event} onEventRefresh={onEventRefresh} onDeleted={onEventDeleted} />
      ) : null}
      {!isPractice ? <GameReplayEditor auth={auth} event={event} onReplayVideoUpdated={onReplayVideoUpdated} /> : null}
      {isPractice && event.isTeamAdmin && event.isDbGame && !event.isCancelled ? <PracticeScheduleEditPanel auth={auth} event={event} onDeleted={onEventDeleted} /> : null}
      {isPractice && event.isTeamAdmin && event.isDbGame && !event.isCancelled ? <StaffPracticePacketEditor auth={auth} event={event} childEvents={childEvents} /> : null}
      {isPractice && !showNonAdminPracticePacketFirst ? <PracticePacketSection familyIncomplete={familyIncomplete} standalone={standalone} requested={packetChildId} auth={auth} event={event} childEvents={packetRows} refreshDetail={onEventRefresh} /> : null}
      <div className="app-card overflow-hidden p-0">
        <div className="border-b border-gray-100 px-3 py-3 sm:px-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="app-section-title">{isPractice ? 'Practice hub' : 'Game hub'}</h2>
              <div className="mt-1 text-xs font-semibold text-gray-500">{event.teamName} · {event.childName}</div>
            </div>
            <span className={`inline-flex min-h-6 flex-none items-center rounded-full border px-2 text-[11px] font-extrabold uppercase tracking-[0.04em] ${getEventStatusClasses(event)}`}>
              {statusLabel}
            </span>
          </div>
          {!isPractice && availablePanelIds.length ? (
            <div
              className="-mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1 sm:hidden"
              aria-label="Game hub tools"
              data-testid="game-hub-mobile-tools"
            >
              {availablePanelIds.map((panelId) => (
                <button
                  key={panelId}
                  type="button"
                  className={`min-h-9 flex-none rounded-full border px-3 text-xs font-black transition ${requestedPanelAvailable === panelId ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-primary-200 hover:text-primary-700'}`}
                  onClick={() => openPanel(panelId)}
                  aria-label={`Open ${gameHubPanelDetails[panelId].label} tool`}
                  aria-pressed={requestedPanelAvailable === panelId}
                >
                  {gameHubPanelDetails[panelId].label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="px-3 py-3 sm:px-4">
          <LiveGameClockTickerProvider event={event}>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-black text-gray-950">{getScheduleTitle(event)}</div>
                <div className="mt-1 flex min-w-0 flex-wrap gap-x-2 gap-y-1 text-xs font-semibold text-gray-500">
                  <span>{formatEventDateLabel(event.date)} · {formatEventTimeLabel(event.date)}</span>
                  <span className="min-w-0 truncate">{getScheduleLocationLabel(event, 'Location TBD')}</span>
                </div>
              </div>
              <div className="flex flex-none flex-col items-end gap-1 text-right">
                {scoreLabel ? <div className="text-2xl font-black tabular-nums text-gray-950">{scoreLabel}</div> : null}
                <GameHubLiveClockBadge event={event} />
              </div>
            </div>

            {canUseLegacyScoring ? <LiveGameClockPanel auth={auth} event={event} onLiveClockUpdated={onLiveClockUpdated} /> : null}
          </LiveGameClockTickerProvider>
          <DiamondActivationCard
            event={event}
            canUpdateScore={canUpdateScore}
            diamondScorebookUiEnabled={diamondScorebookUiEnabled}
          />
          {isDiamondOwned && canUpdateScore ? (
            <Link to={diamondScorebookHref} className="primary-button mt-3 min-h-11 w-full justify-center px-4 text-sm" data-testid="diamond-scorebook-launch">
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              Open Diamond scorebook
            </Link>
          ) : null}
          {isDiamondOwned ? (
            <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-900" role="status">
              Score, plays, lineups, and corrections are controlled by the Diamond ledger.
            </div>
          ) : null}
          {hasUnknownTrackingEngine ? (
            <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900" role="alert">
              Update ALL PLAYS before editing this game’s scorebook.
            </div>
          ) : null}
          {canLaunchStandardTracker ? (
            <Link to={standardTrackerHref} className="secondary-button mt-3 min-h-11 w-full justify-center px-4 text-sm" data-testid="standard-tracker-launch">
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              Standard tracker
            </Link>
          ) : null}
          {canUseLegacyScoring && !event.statTrackerConfigId ? (
            <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-800" role="status">
              {diamondScorebookUiEnabled
                ? 'Assign a tracker config in Edit game before opening Standard or Diamond scoring.'
                : 'Assign a tracker config in Edit game before opening Standard scoring.'}
            </div>
          ) : null}
          {canUseLegacyScoring ? (
            <LiveScoreEditor
              key={JSON.stringify([auth.user?.uid, event.teamId, event.id])}
              auth={auth}
              event={event}
              homePlayers={homeScoringPlayers}
              loadingHomePlayers={loadingHomeScoringPlayers}
              showStickyControls={!isDesktopWeb}
              onHomePlayersUpdated={updateHomeScoringPlayers}
              onScoreUpdated={onScoreUpdated}
              onLiveStatusUpdated={() => onLiveClockUpdated({ liveStatus: 'live' })}
            />
          ) : null}
          {canUseLegacyScoring && hasBasketballGameTools ? (
            <LazyGameHubPanel
              panelId="game-hub-foul-panel"
              title="Foul tracker"
              description="Load foul history only when the scorekeeper needs it."
              open={Boolean(openPanels.foul)}
              onToggle={() => togglePanel('foul')}
              keepMounted
            >
              <GameDayFoulTrackerPanel
                auth={auth}
                event={event}
                homePlayers={homeScoringPlayers}
                loadingHomePlayers={loadingHomeScoringPlayers}
                onHomePlayersUpdated={updateHomeScoringPlayers}
                onLiveStatusUpdated={() => onLiveClockUpdated({ liveStatus: 'live' })}
              />
            </LazyGameHubPanel>
          ) : null}

          {!isPractice ? (
            <LazyGameHubPanel
              panelId="game-hub-reactions-panel"
              title="Live reactions"
              description="Start the shared reaction stream only when you need it."
              open={Boolean(openPanels.reactions)}
              onToggle={() => togglePanel('reactions')}
            >
              <LiveGameReactionsPanel
                auth={auth}
                event={event}
                diamondInteractionWindow={diamondInteractionWindow}
              />
            </LazyGameHubPanel>
          ) : null}
          {!isPractice ? (
            <LazyGameHubPanel
              panelId="game-hub-chat-panel"
              title="Live chat"
              description="Open chat on demand instead of subscribing during first paint."
              open={Boolean(openPanels.chat)}
              onToggle={() => togglePanel('chat')}
            >
              <LiveGameChatPanel
                auth={auth}
                event={event}
                diamondInteractionWindow={diamondInteractionWindow}
              />
            </LazyGameHubPanel>
          ) : null}

          {canWrapup ? (
            <LazyGameHubPanel
              panelId="game-hub-wrapup-panel"
              title="Post-game wrap-up"
              description="Load wrap-up tools only when staff is ready to finish the game."
              open={Boolean(openPanels.wrapup)}
              onToggle={() => togglePanel('wrapup')}
            >
              <GameSummaryReviewPanel auth={auth} event={event} onEventRefresh={onEventRefresh} />
              <GameWrapupPanel auth={auth} event={event} onScoreUpdated={onScoreUpdated} onWrapupCompleted={onWrapupCompleted} />
            </LazyGameHubPanel>
          ) : null}

          {canWrapup ? (
            <LazyGameHubPanel
              panelId="game-hub-statsheet-panel"
              title="Statsheet import"
              description="Defer photo analysis and roster context until someone opens import."
              open={Boolean(openPanels.statsheet)}
              onToggle={() => togglePanel('statsheet')}
            >
              <StatsheetImportPanel event={event} onImported={onStatsheetImported} />
            </LazyGameHubPanel>
          ) : null}

          {canPublishLineup ? (
            <LazyGameHubPanel
              panelId="game-hub-lineup-panel"
              title="Lineup builder"
              description="Only load lineup preview data after staff opens lineup tools."
              open={Boolean(openPanels.lineup)}
              onToggle={() => togglePanel('lineup')}
            >
              <GameHubLineupBuilderPanel auth={auth} event={event} onGamePlanSaved={onGamePlanPublished} />
            </LazyGameHubPanel>
          ) : null}

          {canPublishLineup ? (
            <LazyGameHubPanel
              panelId="game-hub-substitutions-panel"
              title="Live substitutions"
              description="Keep substitution planning idle until the bench actually needs it."
              open={Boolean(openPanels.substitutions)}
              onToggle={() => togglePanel('substitutions')}
            >
              <GameDaySubstitutionPanel auth={auth} event={event} />
            </LazyGameHubPanel>
          ) : null}

          {canCancelGame ? (
            <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-black uppercase tracking-[0.04em] text-rose-700">Schedule management</div>
                  <div className="mt-1 text-sm font-semibold text-rose-900">{notifiesCounterpartTeam ? 'Cancel this game and notify both team chats.' : 'Cancel this game and notify the team chat.'}</div>
                </div>
                <button
                  type="button"
                  className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white shadow-sm transition hover:bg-rose-700 disabled:opacity-60"
                  onClick={() => setConfirmingCancel('game')}
                  disabled={cancelling}
                >
                  {cancelling ? 'Cancelling game' : 'Cancel game'}
                </button>
              </div>
            </div>
          ) : null}

          {canCancelPracticeOccurrence ? (
            <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-black uppercase tracking-[0.04em] text-rose-700">Schedule management</div>
                  <div className="mt-1 text-sm font-semibold text-rose-900">Cancel only this recurring practice occurrence.</div>
                </div>
                <button
                  type="button"
                  className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white shadow-sm transition hover:bg-rose-700 disabled:opacity-60"
                  onClick={() => setConfirmingCancel('practice')}
                  disabled={cancelling}
                >
                  {cancelling ? 'Cancelling occurrence' : 'Cancel this occurrence'}
                </button>
              </div>
            </div>
          ) : null}

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {hubDestinations.map((destination, index) => (
              <GameHubDestinationCard
                key={destination.id}
                destination={destination}
                onShare={() => {
                  const payload = sharePayloads[index];
                  if (payload) void sharePublicDestination(payload);
                }}
              />
            ))}
          </div>
        </div>
      </div>

      <div role="status" aria-live="polite" className={shareStatus ? undefined : 'sr-only'}>
        {shareStatus ? <Status tone={shareStatus.startsWith('Unable') ? 'error' : 'success'} message={shareStatus} /> : null}
      </div>
      {cancelStatus ? <Status tone={cancelStatus.tone} message={cancelStatus.message} /> : null}
      {confirmingCancel ? (
        <Modal ariaLabel={confirmingCancel === 'game' ? 'Confirm cancel game' : 'Confirm cancel practice occurrence'} onClose={() => { if (!cancelling) setConfirmingCancel(null); }}>
          <section className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <h2 className="text-lg font-black text-gray-950">{confirmingCancel === 'game' ? 'Cancel this game?' : 'Cancel this occurrence?'}</h2>
            <p className="mt-2 text-sm font-semibold text-gray-600">
              {confirmingCancel === 'game'
                ? `Cancel ${event.opponent || event.title || 'this game'} on ${formatEventDateLabel(event.date)}? This marks the game cancelled and notifies ${notifiesCounterpartTeam ? 'both team chats' : 'the team in chat'}.`
                : `Cancel only ${event.title || 'this practice'} on ${formatEventDateLabel(event.date)}? This cancels just this occurrence, not the full recurring series.`}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" className="ghost-button min-h-11 px-4 text-sm" onClick={() => setConfirmingCancel(null)} disabled={cancelling}>
                {confirmingCancel === 'game' ? 'Keep game' : 'Keep practice'}
              </button>
              <button
                type="button"
                className="min-h-11 rounded-full bg-rose-600 px-4 text-sm font-black text-white shadow-sm transition hover:bg-rose-700 disabled:opacity-60"
                onClick={() => { if (confirmingCancel === 'game') void cancelGame(); else void cancelPracticeOccurrence(); }}
                disabled={cancelling}
              >
                {cancelling ? 'Cancelling…' : confirmingCancel === 'game' ? 'Cancel game' : 'Cancel this occurrence'}
              </button>
            </div>
          </section>
        </Modal>
      ) : null}
      {!isPractice ? (
        <LazyGameHubPanel
          panelId="game-hub-report-panel"
          title="Report sections"
          description="Load reports and live play refreshes only when someone opens reports."
          open={Boolean(openPanels.report)}
          onToggle={() => togglePanel('report')}
        >
          <Suspense fallback={<div className="mt-3 rounded-2xl border border-gray-200 bg-gray-50 p-3 text-sm font-semibold text-gray-500">Loading report sections...</div>}>
            <DeferredGameReportSections event={event} onRefreshEvent={onEventRefresh} />
          </Suspense>
        </LazyGameHubPanel>
      ) : null}
    </section>
  );
}

export function ScheduleGameHubPrivateNotes({
  auth,
  event,
  sharedGamePath = ''
}: {
  auth: AuthState;
  event: ParentScheduleEvent;
  sharedGamePath?: string;
}) {
  if (auth.loading || !auth.user || event.type === 'practice' || !event.isTeamAdmin || !event.isDbGame) return null;

  return (
    <CoachesOnlyGameNotesPanel
      key={buildCoachesOnlyGameNoteScopeKey(auth.user.uid, event.teamId, event.id, sharedGamePath)}
      teamId={event.teamId}
      gameId={event.id}
      userId={auth.user.uid}
      sharedGamePath={sharedGamePath}
    />
  );
}

function StatsheetImportPanel({ event, onImported }: { event: ParentScheduleEvent; onImported: (payload: { homeScore: number; awayScore: number; statSheetPhotoUrl?: string | null }) => void }) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const previewUrlRef = useRef<string>('')
  const [file, setFile] = useState<File | null>(null)
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState('')
  const [roster, setRoster] = useState<any[]>([])
  const [columns, setColumns] = useState<string[]>([])
  const [homeRows, setHomeRows] = useState<TrackStatsheetReviewRow[]>([])
  const [visitorRows, setVisitorRows] = useState<TrackStatsheetReviewRow[]>([])
  const [homeScore, setHomeScore] = useState(Math.max(0, Number(event.homeScore ?? 0)))
  const [awayScore, setAwayScore] = useState(Math.max(0, Number(event.awayScore ?? 0)))
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null)
  const [matchHint, setMatchHint] = useState('')
  const [analyzing, setAnalyzing] = useState(false)
  const [applying, setApplying] = useState(false)
  const [loadingContext, setLoadingContext] = useState(false)
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState('')

  useEffect(() => () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  const ensureContext = useCallback(async () => {
    if (roster.length && columns.length) {
      return { roster, columns }
    }
    setLoadingContext(true)
    try {
      const { loadTrackStatsheetContextForApp } = await loadStatsheetImportServiceModule()
      const context = await loadTrackStatsheetContextForApp(event.teamId, event.id)
      const nextRoster = Array.isArray(context.roster) ? context.roster : []
      const nextColumns = Array.isArray(context.config?.columns) ? context.config.columns : []
      setRoster(nextRoster)
      setColumns(nextColumns)
      return { roster: nextRoster, columns: nextColumns }
    } finally {
      setLoadingContext(false)
    }
  }, [columns, event.id, event.teamId, roster])

  const setPreviewFile = useCallback((nextFile: File | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
    setFile(nextFile)
    if (!nextFile) {
      setPhotoPreviewUrl('')
      return
    }
    const nextPreviewUrl = URL.createObjectURL(nextFile)
    previewUrlRef.current = nextPreviewUrl
    setPhotoPreviewUrl(nextPreviewUrl)
  }, [])

  useEffect(() => {
    setPreviewFile(null)
    setRoster([])
    setColumns([])
    setHomeRows([])
    setVisitorRows([])
    setHomeScore(Math.max(0, Number(event.homeScore ?? 0)))
    setAwayScore(Math.max(0, Number(event.awayScore ?? 0)))
    setMatchHint('')
    setStatus(null)
    setUploadedPhotoUrl('')
  }, [event.eventKey, event.homeScore, event.awayScore, setPreviewFile])

  const handlePhotoSelection = useCallback((nextFile: File | null) => {
    if (!nextFile) return
    if (!nextFile.type.startsWith('image/')) {
      setStatus({ tone: 'error', message: 'Choose an image file.' })
      return
    }
    setPreviewFile(nextFile)
    setUploadedPhotoUrl('')
    setHomeRows([])
    setVisitorRows([])
    setMatchHint('')
    setStatus(null)
  }, [setPreviewFile])

  const handleNativePhotoChoice = async (source: 'camera' | 'photos') => {
    setStatus(null)
    try {
      const { acquireTrackStatsheetPhoto } = await loadStatsheetImportServiceModule()
      const nextFile = await acquireTrackStatsheetPhoto(source)
      handlePhotoSelection(nextFile)
    } catch (error: any) {
      if (error?.code === 'cancelled') return
      if (error?.code === 'unavailable' && source === 'photos') {
        fileInputRef.current?.click()
        return
      }
      const message = error?.code === 'permission-denied'
        ? source === 'camera'
          ? 'Camera permission was denied. Allow camera access to capture a statsheet.'
          : 'Photo permission was denied. Allow photo library access to choose a statsheet.'
        : error?.message || 'Statsheet photo could not be loaded right now.'
      setStatus({ tone: 'error', message })
    }
  }

  const handleAnalyze = async () => {
    if (!file) {
      setStatus({ tone: 'error', message: 'Choose a statsheet photo first.' })
      return
    }
    setAnalyzing(true)
    setStatus(null)
    try {
      const context = await ensureContext()
      const { analyzeTrackStatsheetPhoto } = await loadStatsheetImportServiceModule()
      const review = await analyzeTrackStatsheetPhoto(file, context.roster)
      setHomeRows(review.homeRows)
      setVisitorRows(review.visitorRows)
      setHomeScore((value) => (value > 0 ? value : review.shouldSwap ? review.awayScore : review.homeScore))
      setAwayScore((value) => (value > 0 ? value : review.shouldSwap ? review.homeScore : review.awayScore))
      setMatchHint(`Roster matches: home ${review.homeMatches}, visitor ${review.visitorMatches}.`)
      setStatus({ tone: 'success', message: 'Analysis complete. Review and adjust before applying.' })
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Failed to analyze this statsheet.' })
    } finally {
      setAnalyzing(false)
    }
  }

  const updateRow = (side: 'home' | 'visitor', index: number, patch: Partial<TrackStatsheetReviewRow>) => {
    const setter = side === 'home' ? setHomeRows : setVisitorRows
    setter((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)))
  }

  const handleApply = async (replaceExisting = false) => {
    if (!file) {
      setStatus({ tone: 'error', message: 'Choose a statsheet photo first.' })
      return
    }
    setApplying(true)
    setStatus(null)
    try {
      const context = await ensureContext()
      const { applyTrackStatsheetImportForApp } = await loadStatsheetImportServiceModule()
      const result = await applyTrackStatsheetImportForApp({
        teamId: event.teamId,
        gameId: event.id,
        roster: context.roster,
        columns: context.columns,
        homeRows,
        visitorRows,
        homeScore,
        awayScore,
        file,
        uploadedPhotoUrl,
        replaceExisting
      })

      if (result.requiresReplaceConfirmation) {
        if (replaceExisting) {
          setStatus({ tone: 'error', message: 'Replacement confirmation could not be completed. Please try again later.' })
          return
        }
        const confirmed = window.confirm('This game already has tracked data. Replace it with the stat sheet results?')
        if (confirmed) {
          await handleApply(true)
        }
        return
      }

      setUploadedPhotoUrl(result.uploadedPhotoUrl || '')
      onImported({
        homeScore,
        awayScore,
        statSheetPhotoUrl: result.uploadedPhotoUrl || null
      })
      setStatus({ tone: 'success', message: 'Stats applied to the game.' })
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to apply statsheet stats.' })
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3" data-testid="statsheet-import-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-emerald-700">Statsheet import</div>
          <div className="mt-1 text-sm font-semibold text-gray-950">Capture or upload a paper scoresheet, review the mapped stats, then apply the same legacy statsheet writes inside the app.</div>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          handlePhotoSelection(event.target.files?.[0] || null)
          event.target.value = ''
        }}
      />

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="primary-button min-h-11 px-4 text-sm" onClick={() => void handleNativePhotoChoice('camera')} disabled={analyzing || applying || loadingContext}>
          Take photo
        </button>
        <button type="button" className="secondary-button min-h-11 px-4 text-sm" onClick={() => void handleNativePhotoChoice('photos')} disabled={analyzing || applying || loadingContext}>
          Choose from library
        </button>
        <button type="button" className="secondary-button min-h-11 px-4 text-sm" onClick={() => fileInputRef.current?.click()} disabled={analyzing || applying || loadingContext}>
          Upload file
        </button>
        <button type="button" className="secondary-button min-h-11 px-4 text-sm" onClick={() => void handleAnalyze()} disabled={!file || analyzing || applying || loadingContext}>
          {analyzing ? 'Analyzing' : 'Analyze photo'}
        </button>
      </div>

      {photoPreviewUrl ? (
        <div className="mt-3 rounded-2xl border border-gray-200 bg-white p-3">
          <img src={photoPreviewUrl} alt="Statsheet preview" loading="lazy" decoding="async" className="max-h-72 w-full rounded-xl object-contain" />
        </div>
      ) : null}

      {matchHint ? <div className="mt-3 text-xs font-semibold text-gray-500">{matchHint}</div> : null}

      {homeRows.length ? (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <ScoreStepper label="Final home" value={homeScore} onDecrease={() => setHomeScore((value) => Math.max(0, value - 1))} onIncrease={() => setHomeScore((value) => value + 1)} disabled={applying} />
            <ScoreStepper label="Final away" value={awayScore} onDecrease={() => setAwayScore((value) => Math.max(0, value - 1))} onIncrease={() => setAwayScore((value) => value + 1)} disabled={applying} />
          </div>

          <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
            <div className="border-b border-gray-100 px-3 py-2 text-xs font-black uppercase tracking-[0.04em] text-gray-500">Home rows</div>
            <div className="divide-y divide-gray-100">
              {homeRows.map((row, index) => (
                <div key={`home-${index}`} className="grid gap-2 px-3 py-3 sm:grid-cols-[auto_minmax(0,1fr)_88px_88px_88px_minmax(0,1fr)] sm:items-center">
                  <label className="flex items-center gap-2 text-xs font-semibold text-gray-600">
                    <input type="checkbox" checked={row.include} onChange={(event) => updateRow('home', index, { include: event.target.checked })} />
                    Include
                  </label>
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" value={row.name} onChange={(event) => updateRow('home', index, { name: event.target.value })} aria-label={`Home player ${index + 1} name`} />
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" value={row.number} onChange={(event) => updateRow('home', index, { number: event.target.value })} aria-label={`Home player ${index + 1} number`} />
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" type="number" min="0" value={row.totalPoints} onChange={(event) => updateRow('home', index, { totalPoints: Number(event.target.value || 0) })} aria-label={`Home player ${index + 1} points`} />
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" type="number" min="0" value={row.fouls} onChange={(event) => updateRow('home', index, { fouls: Number(event.target.value || 0) })} aria-label={`Home player ${index + 1} fouls`} />
                  <select className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" value={row.mappedPlayerId} onChange={(event) => updateRow('home', index, { mappedPlayerId: event.target.value })} aria-label={`Home player ${index + 1} roster match`}>
                    <option value="">Unmatched</option>
                    {roster.map((player) => <option key={player.id} value={player.id}>{`#${player.number || '-'} ${player.name || 'Player'}`}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
            <div className="border-b border-gray-100 px-3 py-2 text-xs font-black uppercase tracking-[0.04em] text-gray-500">Visitor rows</div>
            <div className="divide-y divide-gray-100">
              {visitorRows.map((row, index) => (
                <div key={`visitor-${index}`} className="grid gap-2 px-3 py-3 sm:grid-cols-[auto_minmax(0,1fr)_88px_88px_88px] sm:items-center">
                  <label className="flex items-center gap-2 text-xs font-semibold text-gray-600">
                    <input type="checkbox" checked={row.include} onChange={(event) => updateRow('visitor', index, { include: event.target.checked })} />
                    Include
                  </label>
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" value={row.name} onChange={(event) => updateRow('visitor', index, { name: event.target.value })} aria-label={`Visitor player ${index + 1} name`} />
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" value={row.number} onChange={(event) => updateRow('visitor', index, { number: event.target.value })} aria-label={`Visitor player ${index + 1} number`} />
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" type="number" min="0" value={row.totalPoints} onChange={(event) => updateRow('visitor', index, { totalPoints: Number(event.target.value || 0) })} aria-label={`Visitor player ${index + 1} points`} />
                  <input className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-900" type="number" min="0" value={row.fouls} onChange={(event) => updateRow('visitor', index, { fouls: Number(event.target.value || 0) })} aria-label={`Visitor player ${index + 1} fouls`} />
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="primary-button min-h-11 px-4 text-sm" onClick={() => void handleApply()} disabled={applying || analyzing || loadingContext}>
              {applying ? 'Applying' : 'Apply to game'}
            </button>
            <span className="text-xs font-semibold text-gray-500">Existing tracked data will require replacement confirmation.</span>
          </div>
        </div>
      ) : null}

      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}
    </div>
  )
}

function GameSummaryReviewPanel({ auth, event, onEventRefresh }: {
  auth: AuthState;
  event: ParentScheduleEvent;
  onEventRefresh: () => Promise<void> | void;
}) {
  const [summary, setSummary] = useState(String(event.summary || ''));
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const [voiceNotes, setVoiceNotes] = useState<ReturnType<typeof loadApprovedMobileVoiceNotes>>([]);
  const [selectedVoiceNoteIds, setSelectedVoiceNoteIds] = useState<string[]>([]);
  useEffect(() => {
    setVoiceNotes(
      auth.user ? loadApprovedMobileVoiceNotes(event.teamId, event.id, auth.user.uid).filter((note) => note.audience === 'shared') : []
    );
    setSelectedVoiceNoteIds([]);
  }, [auth.user, event.eventKey, event.id, event.teamId]);

  useEffect(() => {
    setSummary(String(event.summary || ''));
  }, [event.eventKey, event.summary]);

  const generateDraft = async () => {
    if (!auth.user) return;
    if (String(event.summary || '').trim()) {
      setStatus({ tone: 'warning', message: 'An existing saved summary was kept. Edit it manually or clear it before generating a new draft.' });
      return;
    }
    setGenerating(true);
    setStatus(null);
    try {
      const { generateGameWrapupArtifactsForApp } = await loadGameWrapupServiceModule();
      const artifacts = await generateGameWrapupArtifactsForApp({
        teamId: event.teamId,
        gameId: event.id,
        score: { home: Number(event.homeScore || 0), away: Number(event.awayScore || 0) },
        notes: [
          String(event.postGameNotes || ''),
          ...voiceNotes.filter((note) => selectedVoiceNoteIds.includes(note.id)).map((note) => `[Shared voice note] ${note.text}`)
        ]
          .filter(Boolean)
          .join('\n\n')
      });
      setSummary(artifacts.summary);
      setStatus({ tone: 'success', message: 'Draft ready for review. Nothing has been saved yet.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to generate a summary draft. Try again.' });
    } finally {
      setGenerating(false);
    }
  };

  const saveSummary = async () => {
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      const { saveGameSummaryDraftForApp } = await loadScheduleGameDayService();
      await saveGameSummaryDraftForApp(event.teamId, event.id, {
        summary
      }, auth.user);
      await onEventRefresh();
      setStatus({ tone: 'success', message: 'Summary saved. Scores, stats, events, and notes were unchanged.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to save the summary. Try again.' });
    } finally {
      setSaving(false);
    }
  };

  const busy = generating || saving;
  return (
    <div className="mt-3 rounded-2xl border border-sky-200 bg-sky-50/70 p-3" data-testid="game-summary-review">
      <div className="text-xs font-black uppercase tracking-[0.04em] text-sky-700">Game summary review</div>
      <div className="mt-1 text-sm font-semibold text-gray-950">Saving this summary keeps the current game status. Use Post-game wrap-up to mark the game completed.</div>
      <label className="mt-3 block text-xs font-black uppercase tracking-[0.04em] text-gray-500" htmlFor="game-summary-draft">Summary draft</label>
      <textarea
        id="game-summary-draft"
        className="mt-1 min-h-32 w-full rounded-2xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-900"
        value={summary}
        onChange={(changeEvent) => setSummary(changeEvent.target.value)}
        placeholder="Write a game summary, or generate a draft to review."
        disabled={busy}
      />
      {voiceNotes.length ? (
        <fieldset className="mt-3 rounded-2xl border border-gray-200 bg-white p-3">
          <legend className="px-1 text-xs font-black uppercase tracking-[0.04em] text-gray-500">
            Approved mobile notes for this summary
          </legend>
          {voiceNotes.map((note) => (
            <label key={note.id} className="mt-2 flex items-start gap-2 text-sm font-semibold text-gray-800">
              <input
                type="checkbox"
                checked={selectedVoiceNoteIds.includes(note.id)}
                onChange={(changeEvent) =>
                  setSelectedVoiceNoteIds((current) =>
                    changeEvent.target.checked ? [...current, note.id] : current.filter((id) => id !== note.id)
                  )
                }
              />
              <span>
                <span className="font-black">Shared</span> · {note.text}
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="secondary-button min-h-11 px-4 text-sm" onClick={() => void generateDraft()} disabled={busy} data-testid="generate-summary-draft">
          {generating ? 'Generating draft' : 'Generate summary draft'}
        </button>
        <button type="button" className="primary-button min-h-11 px-4 text-sm" onClick={() => void saveSummary()} disabled={busy}>
          {saving ? 'Saving summary' : 'Review and save summary'}
        </button>
        <span className="text-xs font-semibold text-gray-500">AI is optional. Review the text before saving.</span>
      </div>
      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}
    </div>
  );
}

function GameWrapupPanel({ auth, event, onScoreUpdated, onWrapupCompleted }: {
  auth: AuthState;
  event: ParentScheduleEvent;
  onScoreUpdated: (homeScore: number, awayScore: number) => void;
  onWrapupCompleted: (payload: { homeScore: number; awayScore: number; postGameNotes: string; summary?: string; practiceFeedItems?: PracticeFeedItem[] }) => void;
}) {
  const savedHomeScore = Math.max(0, Number(event.homeScore ?? 0));
  const savedAwayScore = Math.max(0, Number(event.awayScore ?? 0));
  const [homeScore, setHomeScore] = useState(savedHomeScore);
  const [awayScore, setAwayScore] = useState(savedAwayScore);
  const [persistedHomeScore, setPersistedHomeScore] = useState(savedHomeScore);
  const [persistedAwayScore, setPersistedAwayScore] = useState(savedAwayScore);
  const [postGameNotes, setPostGameNotes] = useState(String(event.postGameNotes || ''));
  const [practiceFeedItems, setPracticeFeedItems] = useState<PracticeFeedItem[]>(Array.isArray(event.practiceFeedItems) ? event.practiceFeedItems : []);
  const [summary, setSummary] = useState(String(event.summary || ''));
  const [shouldGenerateSummary, setShouldGenerateSummary] = useState(true);
  const [shouldSendEmail, setShouldSendEmail] = useState(false);
  const [saving, setSaving] = useState(false);
  const completionInFlight = useRef(false);
  const [sharingFinalScore, setSharingFinalScore] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'warning' | 'error'; message: string } | null>(null);

  useEffect(() => {
    setHomeScore(savedHomeScore);
    setAwayScore(savedAwayScore);
    setPersistedHomeScore(savedHomeScore);
    setPersistedAwayScore(savedAwayScore);
    setPostGameNotes(String(event.postGameNotes || ''));
    setPracticeFeedItems(Array.isArray(event.practiceFeedItems) ? event.practiceFeedItems : []);
    setSummary(String(event.summary || ''));
  }, [event.eventKey, event.homeScore, event.awayScore, event.postGameNotes, event.summary, event.practiceFeedItems, savedHomeScore, savedAwayScore]);

  useEffect(() => {
    setShouldGenerateSummary(true);
    setShouldSendEmail(false);
  }, [event.teamId, event.id]);

  const busy = saving || sharingFinalScore;

  const buildFinalScoreShareMessage = (nextHomeScore: number, nextAwayScore: number) => {
    const opponentName = String(event.opponent || event.title || 'Opponent').trim() || 'Opponent';
    const teamName = String(event.teamName || 'Team').trim() || 'Team';
    const teamScore = event.isHome === false ? nextAwayScore : nextHomeScore;
    const opponentScore = event.isHome === false ? nextHomeScore : nextAwayScore;
    return `Final vs. ${opponentName}: ${teamName} ${teamScore}, ${opponentName} ${opponentScore}.`;
  };

  const shareFinalScoreToTeamChat = async () => {
    if (!auth.user) return;
    setSharingFinalScore(true);
    setStatus(null);

    let nextHomeScore = homeScore;
    let nextAwayScore = awayScore;
    let scoreSaved = false;

    try {
      if (homeScore !== persistedHomeScore || awayScore !== persistedAwayScore) {
        const scorePayload = await updateGameScore(event.teamId, event.id, { homeScore, awayScore }, auth.user);
        nextHomeScore = Number(scorePayload.homeScore ?? homeScore);
        nextAwayScore = Number(scorePayload.awayScore ?? awayScore);
        setHomeScore(nextHomeScore);
        setAwayScore(nextAwayScore);
        setPersistedHomeScore(nextHomeScore);
        setPersistedAwayScore(nextAwayScore);
        onScoreUpdated(nextHomeScore, nextAwayScore);
        scoreSaved = true;
      }

      const { sendTeamChatMessage } = await import('../../lib/chatService');
      await sendTeamChatMessage({
        teamId: event.teamId,
        user: auth.user,
        profile: auth.profile || {},
        text: buildFinalScoreShareMessage(nextHomeScore, nextAwayScore),
        selectedConversation: null,
        selectedConversationId: DEFAULT_TEAM_CONVERSATION_ID,
        selectedRecipientTarget: 'full_team',
        selectedRecipientIds: []
      });
      setStatus({ tone: 'success', message: 'Final score posted to team chat.' });
    } catch (error: any) {
      const message = error?.message || 'Unable to post final score to team chat. Try again.';
      setStatus({
        tone: scoreSaved ? 'warning' : 'error',
        message: scoreSaved
          ? `Final score saved, but team chat share failed: ${message}`
          : message
      });
    } finally {
      setSharingFinalScore(false);
    }
  };

  const completeWrapup = async () => {
    if (!auth.user || busy || completionInFlight.current) return;
    completionInFlight.current = true;
    const previousScore = { homeScore: persistedHomeScore, awayScore: persistedAwayScore };
    const trimmedNotes = postGameNotes.trim();
    setSaving(true);
    setStatus(null);
    let generatedArtifacts: GameWrapupArtifacts | undefined;
    let liveBroadcastFailure = false;

    try {
      const scorePayload = await updateGameScore(event.teamId, event.id, { homeScore, awayScore }, auth.user);
      const nextHomeScore = Number(scorePayload.homeScore ?? homeScore);
      const nextAwayScore = Number(scorePayload.awayScore ?? awayScore);
      setPersistedHomeScore(nextHomeScore);
      setPersistedAwayScore(nextAwayScore);

      if ((nextHomeScore !== previousScore.homeScore || nextAwayScore !== previousScore.awayScore) && !getLiveScoreBlockReason(event)) {
        try {
          const { publishLiveScoreUpdateEvent } = await loadScheduleGameDayService();
          await publishLiveScoreUpdateEvent(event.teamId, event.id, { homeScore: nextHomeScore, awayScore: nextAwayScore }, auth.user, previousScore);
        } catch (publishError) {
          if (!(publishError instanceof LiveScorePublishingClosedError)) {
            liveBroadcastFailure = true;
            logger.warn('Wrap-up score saved but live play-by-play posting failed.', { error: publishError });
          }
        }
      }

      let aiFailure = false;
      if (shouldGenerateSummary) {
        try {
          const { generateGameWrapupArtifactsForApp } = await loadGameWrapupServiceModule();
          generatedArtifacts = await generateGameWrapupArtifactsForApp({
            teamId: event.teamId,
            gameId: event.id,
            score: { home: nextHomeScore, away: nextAwayScore },
            notes: trimmedNotes
          });
        } catch (aiError) {
          aiFailure = true;
          logger.warn('Wrap-up AI failed.', { error: aiError });
        }
      }

      const { buildAppWrapupCompletionPayload, buildGameWrapupEmailDraft } = await loadGameWrapupServiceModule();
      const completionPayload = buildAppWrapupCompletionPayload({
        homeScore: nextHomeScore,
        awayScore: nextAwayScore,
        postGameNotes: trimmedNotes
      });
      const { completeGameWrapupForApp } = await loadScheduleGameDayService();
      // Only write artifacts generated by this run; the screen may have an older snapshot.
      const artifactPatch = generatedArtifacts ?? {};
      await completeGameWrapupForApp(event.teamId, event.id, {
        ...completionPayload,
        ...artifactPatch
      }, auth.user);
      if (generatedArtifacts) {
        setSummary(generatedArtifacts.summary);
        setPracticeFeedItems(generatedArtifacts.practiceFeedItems);
      }
      onWrapupCompleted({
        homeScore: nextHomeScore,
        awayScore: nextAwayScore,
        postGameNotes: trimmedNotes,
        ...artifactPatch
      });

      if (shouldSendEmail) {
        const emailDraft = buildGameWrapupEmailDraft({
          teamName: event.teamName,
          opponentName: event.opponent || event.title || 'Opponent',
          gameDate: event.date,
          score: { home: nextHomeScore, away: nextAwayScore },
          summary: generatedArtifacts?.summary,
          postGameNotes: trimmedNotes,
          teamNotificationEmail: event.teamNotificationEmail,
          userEmail: auth.user.email
        });
        if (emailDraft) {
          window.location.href = emailDraft.mailto;
        }
      }

      const practiceCount = generatedArtifacts?.practiceFeedItems.length ?? 0;
      setStatus({
        tone: liveBroadcastFailure ? 'warning' : 'success',
        message: liveBroadcastFailure
          ? 'Game completed. Wrap-up saved, but the live score post failed.'
          : aiFailure
            ? 'Game completed. Wrap-up saved.'
            : generatedArtifacts
              ? `Wrap-up saved with ${practiceCount} practice focus ${practiceCount === 1 ? 'item' : 'items'}.`
              : shouldSendEmail
                ? 'Wrap-up saved and email recap opened.'
                : 'Wrap-up saved without AI summary.'
      });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to complete wrap-up.' });
    } finally {
      completionInFlight.current = false;
      setSaving(false);
    }
  };

  const isCompleted = isFinalGame(event);

  return (
    <div className="mt-3 rounded-2xl border border-violet-200 bg-violet-50/70 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-violet-700">Post-game wrap-up</div>
          <div className="mt-1 text-sm font-semibold text-gray-950">Confirm the final score, save notes, and write the same AI summary and practice focus fields the web command center uses.</div>
        </div>
        {isCompleted ? <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-violet-700 shadow-sm">Completed</span> : null}
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <ScoreStepper label="Final home" value={homeScore} onDecrease={() => setHomeScore((value) => Math.max(0, value - 1))} onIncrease={() => setHomeScore((value) => value + 1)} disabled={busy} />
        <ScoreStepper label="Final away" value={awayScore} onDecrease={() => setAwayScore((value) => Math.max(0, value - 1))} onIncrease={() => setAwayScore((value) => value + 1)} disabled={busy} />
      </div>

      <label className="mt-3 block text-xs font-black uppercase tracking-[0.04em] text-gray-500" htmlFor="game-wrapup-notes">Post-game notes</label>
      <textarea
        id="game-wrapup-notes"
        className="mt-1 min-h-28 w-full rounded-2xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-900"
        value={postGameNotes}
        onChange={(changeEvent) => setPostGameNotes(changeEvent.target.value)}
        placeholder="What changed the game? What should practice fix next?"
        disabled={busy}
      />

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="flex items-center gap-2 rounded-2xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-900">
          <input type="checkbox" checked={shouldGenerateSummary} onChange={(changeEvent) => setShouldGenerateSummary(changeEvent.target.checked)} disabled={busy} />
          <span>Generate AI summary</span>
        </label>
        <label className="flex items-center gap-2 rounded-2xl border border-gray-200 bg-white px-3 py-3 text-sm font-semibold text-gray-900">
          <input type="checkbox" checked={shouldSendEmail} onChange={(changeEvent) => setShouldSendEmail(changeEvent.target.checked)} disabled={busy} />
          <span>Email recap after save</span>
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="primary-button min-h-11 px-4 text-sm"
          onClick={completeWrapup}
          disabled={busy}
        >
          {saving ? 'Saving wrap-up' : isCompleted ? 'Run wrap-up again' : 'Complete wrap-up'}
        </button>
        <button
          type="button"
          className="secondary-button min-h-11 px-4 text-sm"
          onClick={shareFinalScoreToTeamChat}
          disabled={busy}
        >
          {sharingFinalScore ? 'Posting to team chat' : 'Share final score to team chat'}
        </button>
        <span className="text-xs font-semibold text-gray-500">AI summaries are optional.</span>
      </div>

      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}

      {practiceFeedItems.length ? (
        <div className="mt-3 rounded-2xl border border-gray-200 bg-white p-3">
          <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-gray-500">Suggested practice focus</div>
          <div className="mt-2 space-y-2">
            {practiceFeedItems.slice(0, 4).map((item, index) => (
              <div key={`${item.weakness}-${index}`} className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-black text-gray-950">{item.weakness || 'Practice focus'}</div>
                  <span className="rounded-full bg-white px-2 py-1 text-[10px] font-black uppercase text-gray-600">{item.urgency || 'medium'}</span>
                </div>
                {item.evidence ? <div className="mt-1 text-sm font-semibold text-gray-700">{item.evidence}</div> : null}
                {item.drillCategory ? <div className="mt-1 text-xs font-semibold text-gray-500">Drill category: {item.drillCategory}</div> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {summary ? (
        <div className="mt-3 rounded-2xl border border-gray-200 bg-white p-3">
          <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-gray-500">Saved summary</div>
          <ReportMarkdownText text={summary} compact />
        </div>
      ) : null}
    </div>
  );
}

type GameDayLogEntry = {
  id: string;
  createdAtMs: number;
  timeLabel: string;
  period: string;
  kind: 'substitution' | 'score' | 'stat' | 'note';
  text: string;
};

function toGameDayTimestamp(value: unknown) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  if (typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  const parsed = new Date(String(value)).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatGameDayTimeLabel(value: unknown) {
  const timestamp = toGameDayTimestamp(value);
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function buildGameDayLogEntries(coachingNotes: ParentScheduleEvent['coachingNotes'] = [], liveEvents: ParentScheduleEvent['liveEvents'] = []) {
  const noteEntries: GameDayLogEntry[] = (Array.isArray(coachingNotes) ? coachingNotes : []).map((note, index) => ({
    id: `note-${index}-${String(note?.createdAt || '')}`,
    createdAtMs: toGameDayTimestamp(note?.createdAt),
    timeLabel: formatGameDayTimeLabel(note?.createdAt),
    period: String(note?.period || '').trim(),
    kind: note?.type === 'substitution' ? 'substitution' : 'note',
    text: String(note?.text || '').trim()
  }));

  const liveEntries: GameDayLogEntry[] = (Array.isArray(liveEvents) ? liveEvents : []).map((entry, index) => ({
    id: String(entry?.eventId || entry?.id || `event-${index}`),
    createdAtMs: toGameDayTimestamp(entry?.createdAt),
    timeLabel: formatGameDayTimeLabel(entry?.createdAt),
    period: String(entry?.period || '').trim(),
    kind: entry?.type === 'score_update' ? 'score' : 'stat',
    text: String(entry?.description || '').trim() || [entry?.playerName, entry?.stat || entry?.type].filter(Boolean).join(' ')
  }));

  return [...noteEntries, ...liveEntries]
    .filter((entry) => entry.text)
    .sort((left, right) => right.createdAtMs - left.createdAtMs || left.id.localeCompare(right.id));
}

function formatSubstitutionPlayer(player: { name?: string; number?: string | null } | null | undefined) {
  if (!player) return 'Player';
  return `${player.number ? `#${player.number} ` : ''}${player.name || 'Player'}`;
}

function GameDaySubstitutionPanel({ auth, event }: { auth: AuthState; event: ParentScheduleEvent }) {
  const formationId = event.gamePlan?.publishedFormationId || event.gamePlan?.formationId || '';
  const eventRef = useRef(event);
  const [lineupBuilderModule, setLineupBuilderModule] = useState<GameDayLineupBuilderModule | null>(null);
  const [legacyHelpersModule, setLegacyHelpersModule] = useState<LegacyScheduleHelpersModule | null>(null);
  const [players, setPlayers] = useState<Array<{ id: string; name: string; number?: string | null }>>([]);
  const [rotationPlan, setRotationPlan] = useState<Record<string, any>>(() => event.rotationPlan || {});
  const [rotationActual, setRotationActual] = useState<Record<string, any>>(() => event.rotationActual || {});
  const [coachingNotes, setCoachingNotes] = useState<any[]>(() => Array.isArray(event.coachingNotes) ? event.coachingNotes : []);
  const [liveEvents, setLiveEvents] = useState<any[]>(() => Array.isArray(event.liveEvents) ? event.liveEvents : []);
  const [period, setPeriod] = useState('');
  const [outPlayerId, setOutPlayerId] = useState('');
  const [inPlayerId, setInPlayerId] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);

  const periods = useMemo(() => Object.keys(rotationPlan || {}), [rotationPlan]);
  const activePeriod = period || periods[0] || '';
  const projectedTime = useMemo(() => (
    lineupBuilderModule ? lineupBuilderModule.buildProjectedPlayingTimeSummary(formationId, event.gamePlan || null, players as any) : []
  ), [lineupBuilderModule, formationId, event.gamePlan, players]);
  const subOptions = useMemo(() => legacyHelpersModule ? legacyHelpersModule.getSubstitutionOptions({
    period: activePeriod,
    rotationPlan,
    rotationActual,
    players
  }) : { onFieldPlayers: [], offFieldPlayers: [] }, [legacyHelpersModule, activePeriod, rotationPlan, rotationActual, players]);
  const logEntries = useMemo(() => buildGameDayLogEntries(coachingNotes, liveEvents), [coachingNotes, liveEvents]);

  useEffect(() => {
    eventRef.current = event;
  }, [event]);

  useEffect(() => {
    void loadGameDayLineupBuilderModule().then(setLineupBuilderModule);
    void loadLegacyScheduleHelpersModule().then((module) => {
      setLegacyHelpersModule(module);
      setRotationPlan((current) => Object.keys(current || {}).length ? current : module.buildRotationPlanFromGamePlan(event.gamePlan || {}));
    });
  }, [event.gamePlan]);

  useEffect(() => {
    const nextPlan = event.rotationPlan || legacyHelpersModule?.buildRotationPlanFromGamePlan(event.gamePlan || {}) || {};
    setRotationPlan(nextPlan);
    setRotationActual(event.rotationActual || {});
    setCoachingNotes(Array.isArray(event.coachingNotes) ? event.coachingNotes : []);
    setPeriod('');
    setOutPlayerId('');
    setInPlayerId('');
    setStatus(null);
  }, [legacyHelpersModule, event.eventKey, event.gamePlan, event.rotationPlan, event.rotationActual, event.coachingNotes, event.liveEvents]);

  useEffect(() => {
    setLiveEvents(Array.isArray(event.liveEvents) ? event.liveEvents : []);
  }, [event.eventKey, event.liveEvents]);

  useEffect(() => {
    const currentEvent = eventRef.current;
    if (!auth.user || !formationId || currentEvent.isCancelled) {
      setPlayers([]);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all([
      loadScheduleGameDayService(),
      loadGameDayLineupBuilderModule()
    ])
      .then(async ([gameDayService, builder]) => {
        const [preview, loadedLiveEvents] = await Promise.all([
          gameDayService.loadAutoFilledLineupDraftPreviewForApp(currentEvent, auth.user, formationId),
          gameDayService.loadGameDayLiveEventsForApp(currentEvent.teamId, currentEvent.id)
        ]);
        return { preview, loadedLiveEvents, builder };
      })
      .then(({ preview, loadedLiveEvents, builder }) => {
        if (cancelled) return;
        const loadedPlayers = builder.buildLineupEditorPlayers(preview?.availablePlayers || [], preview?.goingPlayers || []);
        setPlayers(loadedPlayers.map((player) => ({ id: player.id, name: player.name, number: player.number || null })));
        setLiveEvents(Array.isArray(loadedLiveEvents) ? loadedLiveEvents : []);
      })
      .catch((error: any) => {
        if (cancelled) return;
        setPlayers([]);
        setStatus({ tone: 'error', message: error?.message || 'Unable to load substitution data.' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [auth.user, event.teamId, event.id, event.eventKey, event.gamePlan, event.isCancelled, event.isDbGame, event.isTeamStaff, event.type, formationId]);

  useEffect(() => {
    if (period && periods.includes(period)) return;
    setPeriod(periods[0] || '');
  }, [period, periods]);

  useEffect(() => {
    if (!subOptions.onFieldPlayers.some((player: any) => player.id === outPlayerId)) {
      setOutPlayerId(subOptions.onFieldPlayers[0]?.id || '');
    }
    if (!subOptions.offFieldPlayers.some((player: any) => player.id === inPlayerId)) {
      setInPlayerId(subOptions.offFieldPlayers[0]?.id || '');
    }
  }, [subOptions.onFieldPlayers, subOptions.offFieldPlayers, outPlayerId, inPlayerId]);

  const executeSubstitution = async () => {
    if (!auth.user || !activePeriod || !outPlayerId || !inPlayerId) return;
    const { applyLiveSubstitution } = await loadLegacyScheduleHelpersModule();
    const now = new Date();
    const result = applyLiveSubstitution({
      period: activePeriod,
      outId: outPlayerId,
      inId: inPlayerId,
      rotationPlan,
      rotationActual,
      players,
      now
    });
    if (!result) {
      setStatus({ tone: 'error', message: 'Choose an on-field player and an available substitute.' });
      return;
    }

    const note = {
      type: 'substitution',
      period: activePeriod,
      text: `${formatSubstitutionPlayer(result.inPlayer)} for ${formatSubstitutionPlayer(result.outPlayer)} at ${result.position}`,
      createdAt: now.toISOString(),
      createdBy: auth.user.uid,
      createdByName: auth.user.displayName || auth.user.email || 'Staff'
    };
    const nextNotes = [...coachingNotes, note];
    setSaving(true);
    setStatus(null);
    try {
      const { saveGameDaySubstitutionForApp } = await loadScheduleGameDayService();
      const saved = await saveGameDaySubstitutionForApp(event.teamId, event.id, auth.user, {
        rotationPlan: result.rotationPlan,
        rotationActual: result.rotationActual,
        coachingNotes: nextNotes
      });
      setRotationPlan(saved.rotationPlan || result.rotationPlan);
      setRotationActual(saved.rotationActual || result.rotationActual);
      setCoachingNotes(saved.coachingNotes || nextNotes);
      setStatus({ tone: 'success', message: 'Substitution saved to the shared game-day log.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to save substitution.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-cyan-200 bg-cyan-50/70 p-3" data-testid="game-day-substitution-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-cyan-700">Substitution plan</div>
          <div className="mt-1 text-sm font-semibold text-gray-950">Run the published lineup rotation and live log from the same game-day fields as the web command center.</div>
        </div>
        <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-cyan-700 shadow-sm">{loading ? 'Loading' : `${periods.length} periods`}</span>
      </div>

      {periods.length && players.length ? (
        <>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <label className="text-xs font-black uppercase tracking-[0.04em] text-cyan-700">
              Period
              <select className="mt-1 min-h-11 w-full rounded-xl border border-cyan-200 bg-white px-3 text-sm font-semibold text-gray-900" value={activePeriod} onChange={(changeEvent) => setPeriod(changeEvent.target.value)} disabled={saving}>
                {periods.map((candidate) => <option key={candidate} value={candidate}>{candidate}</option>)}
              </select>
            </label>
            <label className="text-xs font-black uppercase tracking-[0.04em] text-cyan-700">
              Out
              <select className="mt-1 min-h-11 w-full rounded-xl border border-cyan-200 bg-white px-3 text-sm font-semibold text-gray-900" value={outPlayerId} onChange={(changeEvent) => setOutPlayerId(changeEvent.target.value)} disabled={saving || !subOptions.onFieldPlayers.length}>
                {subOptions.onFieldPlayers.map((player: any) => <option key={player.id} value={player.id}>{formatSubstitutionPlayer(player)}</option>)}
              </select>
            </label>
            <label className="text-xs font-black uppercase tracking-[0.04em] text-cyan-700">
              In
              <select className="mt-1 min-h-11 w-full rounded-xl border border-cyan-200 bg-white px-3 text-sm font-semibold text-gray-900" value={inPlayerId} onChange={(changeEvent) => setInPlayerId(changeEvent.target.value)} disabled={saving || !subOptions.offFieldPlayers.length}>
                {subOptions.offFieldPlayers.map((player: any) => <option key={player.id} value={player.id}>{formatSubstitutionPlayer(player)}</option>)}
              </select>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="primary-button min-h-11 px-4 text-sm" onClick={executeSubstitution} disabled={saving || !outPlayerId || !inPlayerId}>
              {saving ? 'Saving sub' : 'Execute sub'}
            </button>
            <span className="text-xs font-semibold text-gray-500">Writes rotationPlan, rotationActual, and coachingNotes for web/app handoff.</span>
          </div>
        </>
      ) : (
        <div className="mt-3 rounded-xl border border-cyan-100 bg-white p-3 text-sm font-semibold text-gray-600">
          Publish a lineup first to enable live substitution planning.
        </div>
      )}

      {projectedTime.length ? (
        <div className="mt-3 rounded-xl border border-cyan-100 bg-white p-3">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">Projected playing time</div>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {projectedTime.slice(0, 8).map((row) => (
              <div key={row.playerId} className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 px-2 py-2 text-sm font-semibold">
                <span className="min-w-0 truncate">{row.playerNumber ? `#${row.playerNumber} ` : ''}{row.playerName}</span>
                <span className="flex-none tabular-nums text-gray-700">{Math.round(row.minutes)} min</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mt-3 rounded-xl border border-cyan-100 bg-white p-3">
        <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">Live log</div>
        <div className="mt-2 space-y-2">
          {logEntries.length ? logEntries.slice(0, 8).map((entry) => (
            <div key={entry.id} className="rounded-lg border border-gray-100 bg-gray-50 px-2 py-2">
              <div className="text-[11px] font-black uppercase tracking-[0.04em] text-gray-500">{entry.kind}{entry.period ? ` · ${entry.period}` : ''}{entry.timeLabel ? ` · ${entry.timeLabel}` : ''}</div>
              <div className="mt-0.5 text-sm font-semibold text-gray-900">{entry.text}</div>
            </div>
          )) : <div className="text-sm font-semibold text-gray-500">Subs and score events will appear here in game order.</div>}
        </div>
      </div>

      {status ? <div className={`mt-3 text-sm font-semibold ${status.tone === 'success' ? 'text-emerald-700' : 'text-rose-700'}`}>{status.message}</div> : null}
    </div>
  );
}

const LINEUP_PICKER_RSVP_ORDER = { going: 0, maybe: 1, not_responded: 2, not_going: 3 };

function GameHubLineupBuilderPanel({ auth, event, onGamePlanSaved }: { auth: AuthState; event: ParentScheduleEvent; onGamePlanSaved: (gamePlan: Record<string, any>) => void }) {
  const publishNoticeId = useId();
  const eventRef = useRef(event);
  const [gameDayService, setGameDayService] = useState<ScheduleGameDayServiceModule | null>(null);
  const [lineupBuilderModule, setLineupBuilderModule] = useState<GameDayLineupBuilderModule | null>(null);
  const eventFormationId = event.gamePlan?.formationId || '';
  const [formationId, setFormationId] = useState(eventFormationId);
  const [preview, setPreview] = useState<LineupDraftPreviewResult | null>(null);
  const [draftLineups, setDraftLineups] = useState<Record<string, string>>({});
  const [selectedPlayerId, setSelectedPlayerId] = useState('');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const saveTimeoutRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const latestDraftRef = useRef<Record<string, string>>({});
  const latestPreviewRef = useRef<LineupDraftPreviewResult | null>(null);
  const latestFormationIdRef = useRef(formationId);
  const previousEventKeyRef = useRef(event.eventKey);
  const locallyHydratedGamePlanRef = useRef<Record<string, any> | null>(null);

  const formation = gameDayService?.LINEUP_FORMATIONS[formationId] || null;
  const lineupPeriods = useMemo(() => (
    lineupBuilderModule ? lineupBuilderModule.getOrderedLineupPeriods(formationId, preview?.gamePlan || event.gamePlan || null) : []
  ), [lineupBuilderModule, formationId, preview?.gamePlan, event.gamePlan]);
  const editorPlayers = useMemo(() => (
    lineupBuilderModule ? lineupBuilderModule.buildLineupEditorPlayers(preview?.availablePlayers || [], preview?.goingPlayers || []) : []
  ), [lineupBuilderModule, preview?.availablePlayers, preview?.goingPlayers]);
  const pickerPlayers = useMemo(() => [...editorPlayers].sort((left, right) =>
    LINEUP_PICKER_RSVP_ORDER[left.rsvpStatus] - LINEUP_PICKER_RSVP_ORDER[right.rsvpStatus]
  ), [editorPlayers]);
  const playerById = useMemo(() => new Map(editorPlayers.map((player) => [player.id, player])), [editorPlayers]);
  const staleAssignments = useMemo(() => (
    lineupBuilderModule ? lineupBuilderModule.findStaleLineupAssignments(formationId, draftLineups, editorPlayers) : []
  ), [lineupBuilderModule, formationId, draftLineups, editorPlayers]);
  const staleSlotMap = useMemo(() => new Map(staleAssignments.map((item) => [item.slotKey, item])), [staleAssignments]);
  const hasSavedDraft = gameDayService?.hasLineupDraft(preview?.gamePlan ?? event.gamePlan) || false;
  const hasDraft = Object.keys(draftLineups).length > 0 || (!dirtyRef.current && hasSavedDraft);
  const statusCopy = gameDayService?.getLineupPublishStatus(event.gamePlan) || null;

  useEffect(() => {
    eventRef.current = event;
  }, [event]);

  useEffect(() => {
    void Promise.all([
      loadScheduleGameDayService(),
      loadGameDayLineupBuilderModule()
    ]).then(([service, builder]) => {
      setGameDayService(service);
      setLineupBuilderModule(builder);
    });
  }, []);

  const resetLineupBuilderState = useCallback((nextFormationId: string) => {
    setFormationId(nextFormationId);
    setPreview(null);
    setDraftLineups({});
    setSelectedPlayerId('');
    setStatus(null);
    dirtyRef.current = false;
    latestDraftRef.current = {};
    latestPreviewRef.current = null;
    locallyHydratedGamePlanRef.current = null;
  }, []);

  useEffect(() => {
    latestFormationIdRef.current = formationId;
  }, [formationId]);

  useEffect(() => {
    const eventChanged = previousEventKeyRef.current !== event.eventKey;
    previousEventKeyRef.current = event.eventKey;
    if (!eventChanged && eventFormationId === latestFormationIdRef.current) return;
    resetLineupBuilderState(eventFormationId);
  }, [event.eventKey, eventFormationId, resetLineupBuilderState]);

  useEffect(() => {
    if (eventFormationId && eventFormationId !== formationId && !dirtyRef.current) {
      resetLineupBuilderState(eventFormationId);
    }
  }, [eventFormationId, formationId, resetLineupBuilderState]);

  useEffect(() => {
    let cancelled = false;
    const currentEvent = eventRef.current;
    if (currentEvent.gamePlan && locallyHydratedGamePlanRef.current === currentEvent.gamePlan) {
      locallyHydratedGamePlanRef.current = null;
      return undefined;
    }
    if (!auth.user || !formationId || currentEvent.isCancelled) {
      setPreview(null);
      setDraftLineups({});
      return undefined;
    }

    setLoadingPreview(true);
    Promise.all([
      loadScheduleGameDayService(),
      loadGameDayLineupBuilderModule()
    ])
      .then(async ([service, builder]) => {
        const result = await service.loadAutoFilledLineupDraftPreviewForApp(currentEvent, auth.user, formationId);
        return { result, builder, service };
      })
      .then(({ result, builder, service }) => {
        if (cancelled) return;
        setGameDayService(service);
        setPreview(result);
        latestPreviewRef.current = result;
        const seeded = builder.buildLineupEditorAssignments(formationId, result.gamePlan || currentEvent.gamePlan || null);
        setDraftLineups(seeded);
        latestDraftRef.current = seeded;
        dirtyRef.current = shouldAutosaveGeneratedLineupDraft(currentEvent.gamePlan, result.gamePlan);
      })
      .catch((error: any) => {
        if (cancelled) return;
        setPreview(null);
        setDraftLineups({});
        setStatus({ tone: 'error', message: error?.message || 'Unable to load the lineup builder.' });
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => { cancelled = true; };
  }, [auth.user, event.teamId, event.id, event.eventKey, event.gamePlan, event.isCancelled, event.isDbGame, event.isTeamStaff, event.type, formationId]);

  useEffect(() => {
    latestDraftRef.current = draftLineups;
  }, [draftLineups]);

  const persistDraft = useCallback(async (lineups: Record<string, string>, reason: 'autosave' | 'manual' | 'publish') => {
    if (!shouldPersistLineupDraft(auth.user, formationId, lineups)) return true;
    setSaving(true);
    if (reason !== 'autosave') setStatus(null);
    try {
      const { saveScheduledGameLineupDraftForApp } = await loadScheduleGameDayService();
      const result = await saveScheduledGameLineupDraftForApp(event, auth.user, formationId, { lineups });
      setPreview(result);
      latestPreviewRef.current = result;
      if (result.gamePlan) {
        locallyHydratedGamePlanRef.current = result.gamePlan;
        onGamePlanSaved(result.gamePlan);
      }
      dirtyRef.current = false;
      if (reason !== 'publish') {
        setStatus({ tone: 'success', message: reason === 'autosave' ? 'Lineup draft autosaved.' : 'Lineup draft saved.' });
      }
      return true;
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to save lineup draft.' });
      return false;
    } finally {
      setSaving(false);
    }
  }, [auth.user, event, formationId, onGamePlanSaved]);

  useEffect(() => {
    if (!shouldAutosaveLineupDraft(dirtyRef.current, formationId, draftLineups)) return undefined;
    if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = window.setTimeout(() => {
      void persistDraft(latestDraftRef.current, 'autosave');
    }, 800);
    return () => {
      if (saveTimeoutRef.current) window.clearTimeout(saveTimeoutRef.current);
    };
  }, [draftLineups, formationId, persistDraft]);

  const updateDraft = (nextLineups: Record<string, string>) => {
    dirtyRef.current = true;
    setDraftLineups(nextLineups);
  };

  const applySelectedPlayerToSlot = (slotKey: string) => {
    if (!selectedPlayerId) return;
    if (!lineupBuilderModule) return;
    updateDraft(lineupBuilderModule.assignLineupPlayer(draftLineups, slotKey, selectedPlayerId));
  };

  const runAiSuggestion = async () => {
    if (!formation || !preview?.goingPlayers?.length || !lineupBuilderModule) return;
    setAiLoading(true);
    setStatus(null);
    try {
      const model = await lineupBuilderModule.getLineupAiModel();
      const prompt = lineupBuilderModule.buildLineupAiPrompt({
        periods: lineupPeriods,
        positions: formation.positions,
        goingPlayers: preview.goingPlayers,
        formationId: formation.id
      });
      const result = await model.generateContent(prompt);
      const suggestion = lineupBuilderModule.parseAiLineupPlan(result?.response?.text?.() || '', lineupPeriods, formation.positions, preview.goingPlayers)
        || lineupBuilderModule.buildRoundRobinLineup(lineupPeriods, formation.positions, preview.goingPlayers);
      updateDraft(suggestion);
      setStatus({ tone: 'success', message: 'AI lineup suggestion applied. You can still edit every slot.' });
    } catch {
      updateDraft(lineupBuilderModule.buildRoundRobinLineup(lineupPeriods, formation.positions, preview?.goingPlayers || []));
      setStatus({ tone: 'warning', message: 'AI was unavailable, so a balanced local lineup was applied instead.' });
    } finally {
      setAiLoading(false);
    }
  };

  const publishLineup = async () => {
    if (!auth.user || !hasDraft || publishing) return;
    const saved = await persistDraft(latestDraftRef.current, 'publish');
    if (!saved) return;
    setPublishing(true);
    try {
      const { publishGamePlanForApp } = await loadScheduleGameDayService();
      const result = await publishGamePlanForApp({ ...event, gamePlan: latestPreviewRef.current?.gamePlan || event.gamePlan }, auth.user);
      onGamePlanSaved(result.gamePlan);
      const version = Number.parseInt(String(result.gamePlan?.publishedVersion || ''), 10) || 0;
      setStatus(result.notificationError
        ? { tone: 'warning', message: `Lineup saved${version ? ` as v${version}` : ''}, but team chat notification failed: ${result.notificationError}` }
        : { tone: 'success', message: `Lineup published${version ? ` as v${version}` : ''}. Team chat notified.` });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to publish lineup.' });
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-emerald-700">Lineup builder</div>
          <div className="mt-1 text-sm font-semibold text-gray-950">Build, autosave, and publish the shared game-day lineup.</div>
          <label className="mt-3 block text-xs font-black uppercase tracking-[0.04em] text-gray-500" htmlFor="game-hub-lineup-formation">Formation</label>
          <select
            id="game-hub-lineup-formation"
            className="mt-1 min-h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-900"
            value={formationId}
            onChange={(changeEvent) => setFormationId(changeEvent.target.value)}
            disabled={!auth.user || event.isCancelled || saving || publishing}
          >
            <option value="">Select formation</option>
            {Object.values(gameDayService?.LINEUP_FORMATIONS || {}).map((option) => (
              <option key={option.id} value={option.id}>{option.name}</option>
            ))}
          </select>
        </div>
        <div className="flex max-w-full flex-wrap items-start gap-2">
          <button
            type="button"
            className="min-h-11 rounded-full border border-gray-200 bg-white px-4 text-sm font-black text-gray-700 shadow-sm disabled:opacity-60"
            onClick={runAiSuggestion}
            disabled={!formation || !preview?.goingPlayers?.length || aiLoading || saving || publishing}
          >
            {aiLoading ? 'Suggesting lineup' : 'AI suggest'}
          </button>
          <div className="flex w-48 max-w-full flex-col items-start gap-1">
            <button
              type="button"
              className="min-h-11 rounded-full bg-primary-600 px-4 text-sm font-black text-white shadow-sm transition hover:bg-primary-700 disabled:opacity-60"
              aria-describedby={publishNoticeId}
              onClick={publishLineup}
              disabled={!auth.user || !hasDraft || event.isCancelled || publishing || saving}
            >
              {publishing ? 'Publishing lineup' : 'Publish lineup'}
            </button>
            <p id={publishNoticeId} className="text-xs font-semibold text-gray-700">
              Publishing posts a message to team chat.
            </p>
          </div>
        </div>
      </div>
      <div className="mt-3 text-sm font-semibold text-gray-700">{statusCopy}</div>
      {loadingPreview ? <div className="mt-3 text-sm font-semibold text-gray-500">Loading lineup builder…</div> : null}
      {formation && preview ? (
        <>
          <div className="mt-3 rounded-2xl border border-white/80 bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">Available players</div>
              <div className="text-xs font-semibold text-gray-500">Tap a player, then tap a slot. Drag and drop also works.</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {pickerPlayers.map((player) => {
                const selected = selectedPlayerId === player.id;
                const rsvpLabel = lineupBuilderModule?.getLineupPlayerRsvpLabel(player.rsvpStatus) || (player.availability === 'going' ? 'Going' : 'No response');
                const badgeClassName = player.rsvpStatus === 'going'
                  ? 'bg-emerald-100 text-emerald-700'
                  : player.rsvpStatus === 'maybe'
                    ? 'bg-amber-100 text-amber-800'
                    : player.rsvpStatus === 'not_going'
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-gray-100 text-gray-600';
                return (
                  <button
                    key={player.id}
                    type="button"
                    draggable
                    onDragStart={(dragEvent) => dragEvent.dataTransfer.setData('text/plain', JSON.stringify({ playerId: player.id }))}
                    onClick={() => setSelectedPlayerId(selected ? '' : player.id)}
                    className={`rounded-full border px-3 py-2 text-xs font-black ${selected ? 'border-primary-300 bg-primary-50 text-primary-700' : 'border-gray-200 bg-white text-gray-700'}`}
                  >
                    {player.number ? `#${player.number} ` : ''}{player.name}{' '}
                    <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] ${badgeClassName}`}>
                      {rsvpLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {staleAssignments.length ? (
            <div
              data-testid="lineup-stale-warning"
              className="mt-3 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
            >
              <div className="text-xs font-black uppercase tracking-[0.04em] text-amber-800">
                Lineup availability warning
              </div>
              <div role="status" className="mt-1 font-semibold">
                {staleAssignments.length === 1
                  ? '1 assigned slot includes a player not marked Going. Replace them or keep the manual override before saving or publishing.'
                  : `${staleAssignments.length} assigned slots include players not marked Going. Replace them or keep the manual overrides before saving or publishing.`}
              </div>
              <details className="mt-2 text-xs font-semibold text-amber-900">
                <summary className="cursor-pointer">View affected slots</summary>
                <ul className="mt-2 space-y-1">
                  {staleAssignments.map((item) => (
                    <li key={item.slotKey}>
                      {item.playerNumber ? `#${item.playerNumber} ` : ''}{item.playerName} — {item.period} {item.positionName} ({item.rsvpLabel})
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          ) : null}
          <div className="mt-3 overflow-x-auto rounded-2xl border border-white/80 bg-white p-3">
            <table className="min-w-full border-separate border-spacing-2">
              <thead>
                <tr>
                  <th className="text-left text-[11px] font-black uppercase tracking-[0.04em] text-gray-500">Position</th>
                  {lineupPeriods.map((period) => <th key={period} className="text-left text-[11px] font-black uppercase tracking-[0.04em] text-gray-500">{period}</th>)}
                </tr>
              </thead>
              <tbody>
                {formation.positions.map((position) => (
                  <tr key={position.id}>
                    <td className="pr-2 text-sm font-black text-gray-900">{position.name}</td>
                    {lineupPeriods.map((period) => {
                      const slotKey = lineupBuilderModule?.getLineupSlotKey(period, position.id) || `${period}-${position.id}`;
                      const player = playerById.get(draftLineups[slotKey] || '');
                      const staleItem = staleSlotMap.get(slotKey);
                      return (
                        <td key={slotKey}>
                          <button
                            type="button"
                            aria-label={`${period} ${position.name}`}
                            data-testid={`lineup-slot-${slotKey}`}
                            data-stale-assignment={staleItem ? 'true' : undefined}
                            className={`min-h-20 w-full min-w-28 rounded-2xl border px-3 py-2 text-left shadow-sm ${
                              staleItem
                                ? 'border-amber-300 bg-amber-50/80'
                                : 'border-gray-200 bg-gray-50'
                            }`}
                            onClick={() => applySelectedPlayerToSlot(slotKey)}
                            onDoubleClick={() => lineupBuilderModule ? updateDraft(lineupBuilderModule.clearLineupPlayer(draftLineups, slotKey)) : undefined}
                            onDragOver={(dragEvent) => dragEvent.preventDefault()}
                            onDrop={(dropEvent) => {
                              dropEvent.preventDefault();
                              if (!lineupBuilderModule) return;
                              try {
                                const payload = JSON.parse(dropEvent.dataTransfer.getData('text/plain') || '{}');
                                if (payload.sourceKey) {
                                  updateDraft(lineupBuilderModule.moveLineupPlayer(draftLineups, payload.sourceKey, slotKey));
                                } else if (payload.playerId) {
                                  updateDraft(lineupBuilderModule.assignLineupPlayer(draftLineups, slotKey, payload.playerId));
                                }
                              } catch {
                                // ignore invalid drops
                              }
                            }}
                          >
                            <div className="text-[11px] font-black uppercase tracking-[0.04em] text-gray-500">{period}</div>
                            {player ? (
                              <div
                                draggable
                                onDragStart={(dragEvent) => dragEvent.dataTransfer.setData('text/plain', JSON.stringify({ playerId: player.id, sourceKey: slotKey }))}
                                className="mt-1 rounded-xl bg-white px-2 py-2"
                              >
                                <div className="text-sm font-black text-gray-950">{player.number ? `#${player.number} ` : ''}{player.name}</div>
                                {staleItem ? (
                                  <div className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-black ${
                                    staleItem.rsvpStatus === 'not_going'
                                      ? 'bg-rose-100 text-rose-700'
                                      : staleItem.rsvpStatus === 'maybe'
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-gray-100 text-gray-600'
                                  }`}>
                                    {staleItem.rsvpLabel}
                                  </div>
                                ) : null}
                                <div className="mt-1 text-[11px] font-semibold text-gray-500">Double tap to clear</div>
                              </div>
                            ) : (
                              <div className="mt-2 text-sm font-semibold text-gray-400">Open</div>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!preview.goingPlayers.length ? <div className="mt-3 text-sm font-semibold text-amber-800">No Going players are available to auto-fill this lineup. Manual roster edits still work.</div> : null}
        </>
      ) : null}
      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}
    </div>
  );
}

type ScoreSnapshot = {
  homeScore: number;
  awayScore: number;
};

function LiveGameClockPanel({ auth, event, onLiveClockUpdated }: { auth: AuthState; event: ParentScheduleEvent; onLiveClockUpdated: (payload: Partial<ParentScheduleEvent> & { period?: string | null }) => void }) {
  const clockNow = useLiveGameClockNow();
  const [gameDayService, setGameDayService] = useState<ScheduleGameDayServiceModule | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  useEffect(() => {
    void loadScheduleGameDayService().then(setGameDayService);
  }, []);
  const fallbackPeriods = useMemo(() => (
    Number((event.gamePlan as Record<string, any> | null | undefined)?.numPeriods) === 4 ? ['Q1', 'Q2', 'Q3', 'Q4'] : ['H1', 'H2']
  ), [event.gamePlan]);
  const periods = useMemo(() => gameDayService?.buildLiveGameClockPeriods(event as Record<string, any>) || fallbackPeriods, [event, fallbackPeriods, gameDayService]);
  const clockState = useMemo(() => {
    const serviceSnapshot = gameDayService?.resolveLiveGameClockSnapshot(event as Record<string, any>, clockNow);
    if (serviceSnapshot) return serviceSnapshot;

    const persistedClockMs = Math.max(0, Number(event.liveClockMs || 0));
    const parsedUpdatedAt = event.liveClockUpdatedAt ? new Date(event.liveClockUpdatedAt as any) : clockNow;
    const updatedAt = Number.isFinite(parsedUpdatedAt.getTime()) ? parsedUpdatedAt : clockNow;
    const elapsedClockMs = event.liveClockRunning === true ? Math.max(0, clockNow.getTime() - updatedAt.getTime()) : 0;
    return {
      persistedClockMs,
      effectiveClockMs: persistedClockMs + elapsedClockMs,
      running: event.liveClockRunning === true,
      period: event.liveClockPeriod || (event as Record<string, any>).period || periods[0] || 'H1',
      updatedAt
    };
  }, [event, clockNow, periods, gameDayService]);
  const activePeriodIndex = Math.max(0, periods.indexOf(clockState.period));
  const activePeriod = periods[activePeriodIndex] || clockState.period;
  const hasNextPeriod = activePeriodIndex < periods.length - 1;
  const liveClockView = getLiveClockViewModel({
    ...event,
    liveClockMs: clockState.persistedClockMs,
    liveClockRunning: clockState.running,
    liveClockPeriod: activePeriod,
    liveClockUpdatedAt: clockState.updatedAt
  } as ParentScheduleEvent, clockNow);

  const persistClock = async (next: { running: boolean; period: string }) => {
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      const { updateLiveGameClockState } = await loadScheduleGameDayService();
      const payload = await updateLiveGameClockState(event.teamId, event.id, {
        liveClockMs: clockState.effectiveClockMs,
        liveClockRunning: next.running,
        liveClockPeriod: next.period,
        currentGame: event
      }, auth.user);
      onLiveClockUpdated(payload as Partial<ParentScheduleEvent> & { period?: string | null });
      setStatus({ tone: 'success', message: next.running ? 'Clock running.' : `Clock saved${next.period !== activePeriod ? ` for ${next.period}.` : '.'}` });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to update the live clock.' });
    } finally {
      setSaving(false);
    }
  };

  const toggleClock = async () => {
    await persistClock({ running: !clockState.running, period: activePeriod });
  };

  const advancePeriod = async () => {
    if (!hasNextPeriod) {
      setStatus({ tone: 'error', message: 'Already at the final configured period.' });
      return;
    }
    await persistClock({ running: clockState.running, period: periods[activePeriodIndex + 1] || activePeriod });
  };

  return (
    <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50/70 p-3" data-testid="live-game-clock-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-rose-700">Live game clock</div>
          <div className="mt-1 text-sm font-semibold text-gray-950">Start or pause the clock, then advance the period as the game progresses.</div>
        </div>
        <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-rose-700 shadow-sm">{liveClockView?.label || activePeriod}</span>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
        <label className="text-xs font-black uppercase tracking-[0.04em] text-rose-700">
          Current period
          <div className="mt-1 min-h-11 rounded-xl border border-rose-200 bg-white px-3 py-3 text-sm font-semibold text-gray-900">{activePeriod}</div>
        </label>
        <button
          type="button"
          className="primary-button min-h-11 px-4 text-sm"
          onClick={() => void toggleClock()}
          disabled={saving}
        >
          {saving ? 'Saving clock' : clockState.running ? 'Pause clock' : 'Start clock'}
        </button>
        <button
          type="button"
          className="ghost-button min-h-11 px-4 text-sm"
          onClick={() => void advancePeriod()}
          disabled={saving || !hasNextPeriod}
        >
          Advance period
        </button>
      </div>

      <div className="mt-2 text-xs font-semibold text-gray-500">The clock stays accurate if you leave the app and come back.</div>
      {status ? <div className={`mt-2 text-xs font-bold ${status.tone === 'error' ? 'text-rose-700' : 'text-emerald-700'}`}>{status.message}</div> : null}
    </div>
  );
}

function getFoulWarningState(fouls: number) {
  if (fouls >= 5) {
    return {
      pillClass: 'border-rose-200 bg-rose-100 text-rose-800',
      label: 'FOULED OUT'
    };
  }
  if (fouls >= 4) {
    return {
      pillClass: 'border-amber-200 bg-amber-100 text-amber-800',
      label: 'Warning'
    };
  }
  return {
    pillClass: 'border-gray-200 bg-gray-100 text-gray-700',
    label: 'Eligible'
  };
}

function getBonusState(teamFouls: number) {
  if (teamFouls >= 10) {
    return {
      label: 'Double bonus',
      detail: `${teamFouls} team fouls this period`,
      className: 'border-rose-200 bg-rose-50 text-rose-700'
    };
  }
  if (teamFouls >= 7) {
    return {
      label: 'Bonus',
      detail: `${teamFouls} team fouls this period`,
      className: 'border-amber-200 bg-amber-50 text-amber-700'
    };
  }
  return {
    label: 'No bonus',
    detail: `${teamFouls} team fouls this period`,
    className: 'border-gray-200 bg-gray-50 text-gray-600'
  };
}

function LiveScoreEditor({ auth, event, homePlayers, loadingHomePlayers, showStickyControls, onHomePlayersUpdated, onScoreUpdated, onLiveStatusUpdated }: { auth: AuthState; event: ParentScheduleEvent; homePlayers: ScheduleHomeScoringPlayer[]; loadingHomePlayers: boolean; showStickyControls: boolean; onHomePlayersUpdated: (updater: HomeScoringPlayersUpdater) => void; onScoreUpdated: (homeScore: number, awayScore: number) => void; onLiveStatusUpdated: () => void }) {
  const autosaveDelayMs = 700;
  const hasBasketballGameTools = supportsBasketballGameTools(event);
  const savedHomeScore = Math.max(0, Number(event.homeScore ?? 0));
  const savedAwayScore = Math.max(0, Number(event.awayScore ?? 0));
  const [homeScore, setHomeScore] = useState(savedHomeScore);
  const [awayScore, setAwayScore] = useState(savedAwayScore);
  const [previousScoreSnapshots, setPreviousScoreSnapshots] = useState<ScoreSnapshot[]>([]);
  const [playerScoringId, setPlayerScoringId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autosaveScheduled, setAutosaveScheduled] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const lastSavedScoreRef = useRef({ eventKey: event.eventKey, homeScore: savedHomeScore, awayScore: savedAwayScore });
  const pendingLocalSaveRef = useRef<ScoreSnapshot | null>(null);
  const autosaveTimeoutRef = useRef<number | null>(null);
  const lastAutosaveFailureRef = useRef<ScoreSnapshot | null>(null);
  const mountedRef = useRef(false);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const pendingLocalSave = pendingLocalSaveRef.current;
    const isLocalSaveEcho = Boolean(
      pendingLocalSave
        && lastSavedScoreRef.current.eventKey === event.eventKey
        && pendingLocalSave.homeScore === savedHomeScore
        && pendingLocalSave.awayScore === savedAwayScore
    );

    if (!isLocalSaveEcho) {
      setHomeScore(savedHomeScore);
      setAwayScore(savedAwayScore);
      setPreviousScoreSnapshots([]);
    }

    pendingLocalSaveRef.current = null;
    lastAutosaveFailureRef.current = null;
    if (autosaveTimeoutRef.current !== null) {
      window.clearTimeout(autosaveTimeoutRef.current);
      autosaveTimeoutRef.current = null;
    }
    setAutosaveScheduled(false);
    lastSavedScoreRef.current = { eventKey: event.eventKey, homeScore: savedHomeScore, awayScore: savedAwayScore };
  }, [event.eventKey, savedHomeScore, savedAwayScore]);

  const dirty = homeScore !== savedHomeScore || awayScore !== savedAwayScore;
  const adjust = (side: 'home' | 'away', delta: number) => {
    const nextHomeScore = side === 'home' ? Math.max(0, homeScore + delta) : homeScore;
    const nextAwayScore = side === 'away' ? Math.max(0, awayScore + delta) : awayScore;
    if (nextHomeScore === homeScore && nextAwayScore === awayScore) return;
    setPreviousScoreSnapshots((snapshots) => [...snapshots, { homeScore, awayScore }]);
    setHomeScore(nextHomeScore);
    setAwayScore(nextAwayScore);
    lastAutosaveFailureRef.current = null;
    setStatus(null);
  };

  const undoLastScoreChange = () => {
    setPreviousScoreSnapshots((snapshots) => {
      const latestSnapshot = snapshots[snapshots.length - 1];
      if (!latestSnapshot) return snapshots;
      setHomeScore(latestSnapshot.homeScore);
      setAwayScore(latestSnapshot.awayScore);
      lastAutosaveFailureRef.current = null;
      setStatus(null);
      return snapshots.slice(0, -1);
    });
  };

  const { date, status: gameStatus, liveStatus } = event;
  // Autosave-only editor (#5321): the manual Save button was dead because the
  // 700ms autosave cleared dirty state before it could be clicked. Scores save
  // automatically; only a Retry button appears, after a failed autosave.
  const saveScore = useCallback(async (scoreOverride?: ScoreSnapshot) => {
    if (!auth.user || !mountedRef.current) return;
    const nextScore = scoreOverride || { homeScore, awayScore };
    if (nextScore.homeScore === savedHomeScore && nextScore.awayScore === savedAwayScore) return;
    if (autosaveTimeoutRef.current !== null) {
      window.clearTimeout(autosaveTimeoutRef.current);
      autosaveTimeoutRef.current = null;
    }
    setAutosaveScheduled(false);
    const previousScore = { homeScore: savedHomeScore, awayScore: savedAwayScore };
    setSaving(true);
    setStatus(null);
    let assertCurrent: (() => void) | undefined;
    const isCurrent = () => {
      try {
        assertCurrent?.();
        return true;
      } catch {
        return false;
      }
    };
    try {
      // Navigation can remove the editor without ending the signed-in session.
      const session = capturePacketSession(auth.user.uid);
      assertCurrent = () => assertPacketSession(session);
      const payload = await updateGameScore(event.teamId, event.id, nextScore, auth.user);
      if (!isCurrent()) return;
      const nextHomeScore = Number(payload.homeScore ?? nextScore.homeScore);
      const nextAwayScore = Number(payload.awayScore ?? nextScore.awayScore);
      if (mountedRef.current) {
        pendingLocalSaveRef.current = { homeScore: nextHomeScore, awayScore: nextAwayScore };
        lastAutosaveFailureRef.current = null;
        onScoreUpdated(nextHomeScore, nextAwayScore);
      }
      if ((nextHomeScore !== previousScore.homeScore || nextAwayScore !== previousScore.awayScore) && !getLiveScoreBlockReason({ date, status: gameStatus, liveStatus })) {
        try {
          const { publishLiveScoreUpdateEvent } = await loadScheduleGameDayService();
          if (!isCurrent()) return;
          const published = await publishLiveScoreUpdateEvent(event.teamId, event.id, { homeScore: nextHomeScore, awayScore: nextAwayScore }, auth.user, previousScore, assertCurrent);
          if (!mountedRef.current || !isCurrent()) return;
          if (published?.committedLifecycle?.liveStatus === 'live') onLiveStatusUpdated();
          setStatus({ tone: 'success', message: published?.committedLifecycle ? 'Score autosaved and posted to live play-by-play.' : 'Score autosaved.' });
          return;
        } catch (publishError) {
          if (!isCurrent()) return;
          if (!(publishError instanceof LiveScorePublishingClosedError)) {
            logger.warn('Score saved but live play-by-play posting failed.', { error: publishError });
            if (mountedRef.current) setStatus({ tone: 'warning', message: 'Score autosaved. Live play-by-play post failed.' });
            return;
          }
        }
      }
      if (mountedRef.current) setStatus({ tone: 'success', message: 'Score autosaved.' });
    } catch (error: any) {
      if (!mountedRef.current || !isCurrent()) return;
      lastAutosaveFailureRef.current = nextScore;
      setStatus({ tone: 'error', message: error?.message || 'Unable to autosave score.' });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [auth.user, awayScore, date, event.id, event.teamId, gameStatus, homeScore, liveStatus, onLiveStatusUpdated, onScoreUpdated, savedAwayScore, savedHomeScore]);

  useEffect(() => {
    if (!auth.user || !dirty || saving || playerScoringId) return undefined;
    const failedAutosave = lastAutosaveFailureRef.current;
    if (failedAutosave && failedAutosave.homeScore === homeScore && failedAutosave.awayScore === awayScore) {
      setAutosaveScheduled(false);
      return undefined;
    }
    setAutosaveScheduled(true);
    autosaveTimeoutRef.current = window.setTimeout(() => {
      autosaveTimeoutRef.current = null;
      setAutosaveScheduled(false);
      void saveScore({ homeScore, awayScore });
    }, autosaveDelayMs);

    return () => {
      if (autosaveTimeoutRef.current !== null) {
        window.clearTimeout(autosaveTimeoutRef.current);
        autosaveTimeoutRef.current = null;
      }
      setAutosaveScheduled(false);
    };
  }, [auth.user, awayScore, dirty, homeScore, playerScoringId, saveScore, saving]);

  const showRetrySave = status?.tone === 'error' && dirty;
  const scoreSaveLockNotice = 'Saving score. Taps now won’t count. Tap again when enabled.';
  const helperText = autosaveScheduled
    ? 'Player stats unlock after the score saves.'
    : 'Retry or undo score changes before recording player stats.';
  const scoreStatusMessage = saving
    ? scoreSaveLockNotice
    : status?.message || (autosaveScheduled
      ? 'Autosaving score change…'
      : dirty ? 'Unsaved score changes.' : 'Score saved.');

  const recordPlayerTwo = async (player: ScheduleHomeScoringPlayer) => {
    if (!auth.user || !mountedRef.current || saving || playerScoringId || dirty) return;
    setPlayerScoringId(player.id);
    setStatus(null);
    try {
      const { recordPlayerScoringStat } = await loadScheduleGameDayService();
      if (!mountedRef.current) return;
      const result = await recordPlayerScoringStat(event.teamId, event.id, player.id, {
        statKey: 'pts',
        value: 2,
        playerName: player.name,
        playerNumber: player.number,
        teamSide: event.isHome === false ? 'away' : 'home'
      }, auth.user);
      if (!mountedRef.current) return;
      setHomeScore(result.homeScore);
      setAwayScore(result.awayScore);
      pendingLocalSaveRef.current = { homeScore: result.homeScore, awayScore: result.awayScore };
      onScoreUpdated(result.homeScore, result.awayScore);
      if (result.committedLifecycle?.liveStatus === 'live') onLiveStatusUpdated();
      onHomePlayersUpdated((players) => players.map((candidate) => (
        candidate.id === player.id ? { ...candidate, points: result.playerPoints } : candidate
      )));
      setPreviousScoreSnapshots([]);
      setStatus({ tone: 'success', message: result.committedLifecycle ? `${player.name} +2 recorded and posted to live play-by-play.` : `${player.name} +2 recorded.` });
    } catch (error: any) {
      if (mountedRef.current) setStatus({ tone: 'error', message: error?.message || 'Unable to record player scoring.' });
    } finally {
      if (mountedRef.current) setPlayerScoringId(null);
    }
  };

  return (
    <>
      <div data-testid="live-score-editor" className={`mt-3 rounded-2xl border p-3 ${dirty ? 'border-amber-200 bg-amber-50' : 'border-gray-100 bg-gray-50'}`}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">Live score</div>
          <div className="mt-0.5 text-xs font-semibold text-gray-600">{dirty ? 'Unsaved score changes' : 'Saved score controls'}</div>
        </div>
        <div className="rounded-full bg-white px-3 py-1 text-xl font-black tabular-nums text-gray-950 shadow-sm">{homeScore}-{awayScore}</div>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <ScoreStepper label="Home" value={homeScore} onDecrease={() => adjust('home', -1)} onIncrease={() => adjust('home', 1)} disabled={saving || Boolean(playerScoringId)} />
        <ScoreStepper label="Away" value={awayScore} onDecrease={() => adjust('away', -1)} onIncrease={() => adjust('away', 1)} disabled={saving || Boolean(playerScoringId)} />
      </div>
      {hasBasketballGameTools ? <div className="mt-3 rounded-xl border border-gray-200 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">Team player +2</div>
            <div className="mt-0.5 text-xs font-semibold text-gray-500">Record a player-attributed made two.</div>
          </div>
          {loadingHomePlayers ? <span className="text-xs font-bold text-gray-500">Loading roster</span> : null}
        </div>
        {homePlayers.length ? (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {homePlayers.map((player) => {
              const label = `${player.number ? `#${player.number} ` : ''}${player.name}`;
              const busy = playerScoringId === player.id;
              return (
                <button
                  key={player.id}
                  type="button"
                  className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-gray-200 px-3 text-left text-sm font-black text-gray-900 disabled:opacity-50"
                  onClick={() => recordPlayerTwo(player)}
                  disabled={saving || Boolean(playerScoringId) || dirty}
                  aria-label={`${label} plus 2 points`}
                >
                  <span className="min-w-0 truncate">{label}</span>
                  <span className="flex-none rounded-full bg-primary-50 px-2 py-1 text-xs text-primary-700">{busy ? 'Saving' : `+2 · ${player.points} pts`}</span>
                </button>
              );
            })}
          </div>
        ) : !loadingHomePlayers ? <div className="mt-2 text-xs font-semibold text-gray-500">No active team roster players found.</div> : null}
        {dirty && !saving ? <div className="mt-2 text-xs font-semibold text-amber-700">{helperText}</div> : null}
      </div> : null}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {showRetrySave ? (
              <button
                type="button"
                className="primary-button min-h-11 px-4 text-sm"
                onClick={() => void saveScore()}
                disabled={saving || Boolean(playerScoringId) || !dirty}
              >
                Retry save
              </button>
            ) : null}
            {previousScoreSnapshots.length ? (
              <button
                type="button"
                className="ghost-button min-h-11 px-4 text-sm"
                onClick={undoLastScoreChange}
                disabled={saving || Boolean(playerScoringId) || !previousScoreSnapshots.length}
                aria-label="Undo last score change"
              >
                Undo last score change
              </button>
            ) : null}
          </div>
          <span aria-live={showStickyControls ? undefined : 'polite'} className={`text-xs font-bold ${saving ? 'text-gray-700' : status?.tone === 'error' ? 'text-rose-700' : status?.tone === 'warning' || dirty ? 'text-amber-700' : 'text-emerald-700'}`}>{scoreStatusMessage}</span>
        </div>
      </div>
      {showStickyControls ? <div className="mobile-live-score-tray" data-testid="mobile-live-score-tray" role="region" aria-label="Mobile live score controls">
        <div className={`mobile-live-score-tray__surface rounded-2xl border p-2 shadow-xl ${dirty ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-white'}`}>
          <div className="flex items-center justify-between gap-2 px-1 pb-1.5">
            <div className="text-xs font-black uppercase tracking-[0.04em] text-gray-600">Live score</div>
            <div className="rounded-full bg-gray-950 px-2.5 py-1 text-sm font-black tabular-nums text-white">{homeScore}-{awayScore}</div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <ScoreStepper compact label="Home" controlLabel="Sticky home" value={homeScore} onDecrease={() => adjust('home', -1)} onIncrease={() => adjust('home', 1)} disabled={saving || Boolean(playerScoringId)} />
            <ScoreStepper compact label="Away" controlLabel="Sticky away" value={awayScore} onDecrease={() => adjust('away', -1)} onIncrease={() => adjust('away', 1)} disabled={saving || Boolean(playerScoringId)} />
          </div>
          <div className="mt-2 flex min-h-11 items-center justify-between gap-2 px-1">
            <span className={`min-w-0 text-xs font-bold ${saving ? 'text-gray-700' : status?.tone === 'error' ? 'text-rose-700' : status?.tone === 'warning' || dirty ? 'text-amber-700' : 'text-emerald-700'}`} aria-live="polite">
              {scoreStatusMessage}
            </span>
            {showRetrySave ? (
              <button
                type="button"
                className="primary-button min-h-11 flex-none px-3 text-xs"
                onClick={() => void saveScore()}
                disabled={saving || Boolean(playerScoringId) || !dirty}
                aria-label="Retry save from sticky controls"
              >
                Retry save
              </button>
            ) : null}
          </div>
        </div>
      </div> : null}
    </>
  );
}

function GameDayFoulTrackerPanel({ auth, event, homePlayers, loadingHomePlayers, onHomePlayersUpdated, onLiveStatusUpdated }: { auth: AuthState; event: ParentScheduleEvent; homePlayers: ScheduleHomeScoringPlayer[]; loadingHomePlayers: boolean; onHomePlayersUpdated: (updater: HomeScoringPlayersUpdater) => void; onLiveStatusUpdated: () => void }) {
  const [loading, setLoading] = useState(false);
  const [savingPlayerId, setSavingPlayerId] = useState<string | null>(null);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const [liveEvents, setLiveEvents] = useState<any[]>(() => Array.isArray(event.liveEvents) ? event.liveEvents : []);
  const [recordedFouls, setRecordedFouls] = useState<PlayerGameStatResult[]>([]);
  const [foulHistoryLoadFailed, setFoulHistoryLoadFailed] = useState(false);

  useEffect(() => {
    setLiveEvents(Array.isArray(event.liveEvents) ? event.liveEvents : []);
    setRecordedFouls([]);
    setFoulHistoryLoadFailed(false);
    setStatus(null);
  }, [event.eventKey, event.liveEvents]);

  useEffect(() => {
    let cancelled = false;
    async function loadLiveEvents() {
      setLoading(true);
      setFoulHistoryLoadFailed(false);
      try {
        const { loadGameDayLiveEventsForApp } = await loadScheduleGameDayService();
        const loadedLiveEvents = await loadGameDayLiveEventsForApp(event.teamId, event.id, { fullHistory: true });
        if (cancelled) return;
        setLiveEvents(Array.isArray(loadedLiveEvents) ? loadedLiveEvents : []);
      } catch (error) {
        if (!cancelled) {
          logger.warn('Unable to load foul tracker state.', { error });
          setLiveEvents([]);
          setFoulHistoryLoadFailed(true);
          setStatus({ tone: 'error', message: 'Foul history could not be loaded. Refresh before recording fouls.' });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadLiveEvents();
    return () => {
      cancelled = true;
    };
  }, [event.teamId, event.id, event.eventKey]);

  const activePeriod = event.liveClockPeriod || (event as Record<string, any>).period || 'Q1';
  const homeTeamFouls = useMemo(() => Math.max(0,
    (Array.isArray(liveEvents) ? liveEvents : []).reduce((total, entry) => {
      if (entry?.type !== 'stat' || entry?.isOpponent === true) return total;
      if (String(entry?.statKey || '').toLowerCase() !== 'fouls') return total;
      if (String(entry?.period || '') !== String(activePeriod || '')) return total;
      return total + (Number(entry?.value || 0) || 0);
    }, 0)
  ), [activePeriod, liveEvents]);
  const bonusState = getBonusState(homeTeamFouls);
  const foulEntryDisabled = loading || foulHistoryLoadFailed;

  const recordFoul = async (player: ScheduleHomeScoringPlayer) => {
    if (!auth.user || savingPlayerId || foulEntryDisabled) return;
    setSavingPlayerId(player.id);
    setStatus(null);
    try {
      const { recordPlayerGameStat } = await loadScheduleGameDayService();
      const result = await recordPlayerGameStat(event.teamId, event.id, player.id, {
        statKey: 'fouls',
        value: 1,
        teamSide: event.isHome === false ? 'away' : 'home',
        playerName: player.name,
        playerNumber: player.number
      }, auth.user);
      onHomePlayersUpdated((players) => players.map((candidate) => (
        candidate.id === player.id ? { ...candidate, fouls: result.playerStatTotal } : candidate
      )));
      setLiveEvents((entries) => [...entries, result.liveEvent]);
      setRecordedFouls((entries) => [...entries, result]);
      if (result.committedLifecycle?.liveStatus === 'live') onLiveStatusUpdated();
      setStatus({ tone: 'success', message: result.playerStatTotal >= 5 ? `${player.name} reached 5 fouls. Use the substitution panel if they must come off.` : `${player.name} foul recorded.` });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to record the foul.' });
    } finally {
      setSavingPlayerId(null);
    }
  };

  const undoLastFoul = async () => {
    const latest = recordedFouls[recordedFouls.length - 1];
    if (!auth.user || !latest || savingPlayerId) return;
    setSavingPlayerId(latest.playerId);
    setStatus(null);
    try {
      const { undoRecordedPlayerGameStat } = await loadScheduleGameDayService();
      const result = await undoRecordedPlayerGameStat(event.teamId, event.id, {
        trackerEventId: latest.trackerEventId,
        liveEventId: latest.liveEventId,
        playerId: latest.playerId,
        playerName: latest.playerName,
        playerNumber: latest.playerNumber,
        statKey: 'fouls',
        value: 1,
        teamSide: event.isHome === false ? 'away' : 'home'
      }, auth.user);
      onHomePlayersUpdated((players) => players.map((candidate) => (
        candidate.id === latest.playerId ? { ...candidate, fouls: result.playerStatTotal } : candidate
      )));
      setLiveEvents((entries) => result.liveEvent ? [...entries, result.liveEvent] : entries);
      setRecordedFouls((entries) => entries.slice(0, -1));
      setStatus({ tone: 'success', message: 'Last foul undone.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to undo the foul.' });
    } finally {
      setSavingPlayerId(null);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-3" data-testid="game-day-foul-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-black uppercase tracking-[0.04em] text-amber-700">Basketball fouls</div>
          <div className="mt-1 text-sm font-semibold text-gray-950">Track personal fouls, team fouls, and the current-period bonus state from the app game hub.</div>
        </div>
        <div className={`rounded-full border px-3 py-1 text-xs font-black ${bonusState.className}`} aria-label="Team foul bonus state">
          {activePeriod} · {bonusState.label}
        </div>
      </div>
      <div className="mt-2 text-xs font-semibold text-gray-600">{bonusState.detail}</div>
      {homePlayers.length ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {homePlayers.map((player) => {
            const foulState = getFoulWarningState(player.fouls || 0);
            const label = `${player.number ? `#${player.number} ` : ''}${player.name}`;
            const busy = savingPlayerId === player.id;
            return (
              <div key={player.id} className="rounded-xl border border-amber-100 bg-white p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-black text-gray-950">{label}</div>
                    <div className="mt-1 text-xs font-semibold text-gray-500">{player.points} pts · {player.fouls} fouls</div>
                  </div>
                  <span className={`rounded-full border px-2 py-1 text-[11px] font-black ${foulState.pillClass}`}>{foulState.label}</span>
                </div>
                <button
                  type="button"
                  className="primary-button mt-3 min-h-11 w-full px-4 text-sm disabled:opacity-60"
                  onClick={() => recordFoul(player)}
                  disabled={busy || Boolean(savingPlayerId) || foulEntryDisabled}
                  aria-label={`${label} add foul`}
                >
                  {busy ? 'Saving foul' : '+ Foul'}
                </button>
              </div>
            );
          })}
        </div>
      ) : !(loading || loadingHomePlayers) ? <div className="mt-3 text-xs font-semibold text-gray-500">No active team roster players found.</div> : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-gray-500">Team fouls reset when the live clock advances to a new period.</div>
        <button
          type="button"
          className="ghost-button min-h-11 px-4 text-sm"
          onClick={undoLastFoul}
          disabled={Boolean(savingPlayerId) || !recordedFouls.length}
        >
          Undo last foul
        </button>
      </div>
      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}
    </div>
  );
}

function PracticeTimelineSection({ auth, event }: { auth: AuthState; event: ParentScheduleEvent }) {
  const [timelineModule, setTimelineModule] = useState<PracticeTimelineServiceModule | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(event.practiceSessionId || null);
  const [blocks, setBlocks] = useState<PracticeTimelineBlock[]>([]);
  const [drillOptions, setDrillOptions] = useState<PracticeTimelineDrillOption[]>([]);
  const [teamSport, setTeamSport] = useState('Soccer');
  const [selectedDrillId, setSelectedDrillId] = useState('');
  const [activeDrillIndex, setActiveDrillIndex] = useState(0);
  const [liveNote, setLiveNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  // A failed drill-library load is tracked separately from an empty library
  // (#5320): a load failure keeps the previous options and shows a retry,
  // while an empty library invites the coach to create a drill inline.
  const [timelineLoadError, setTimelineLoadError] = useState<string | null>(null);
  const [showCreateDrill, setShowCreateDrill] = useState(false);
  const [newDrillTitle, setNewDrillTitle] = useState('');
  const [newDrillType, setNewDrillType] = useState('Technical');
  const [newDrillDuration, setNewDrillDuration] = useState('10');
  const [newDrillDescription, setNewDrillDescription] = useState('');
  const [creatingDrill, setCreatingDrill] = useState(false);
  const canManageTimeline = Boolean(auth.user && event.isDbGame && event.isTeamAdmin && !event.isCancelled);
  const timelineEditsDisabled = !canManageTimeline || loading || Boolean(timelineLoadError) || saving || creatingDrill;
  const totalMinutes = timelineModule ? timelineModule.getPracticeTimelineTotalMinutes(blocks) : blocks.reduce((sum, block) => sum + (Number(block.duration) || 0), 0);
  const activeBlock = blocks[activeDrillIndex] || null;

  const refreshTimeline = useCallback(async () => {
    if (!auth.user || !event.isTeamAdmin) {
      setBlocks([]);
      setDrillOptions([]);
      setSessionId(event.practiceSessionId || null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setStatus(null);
    setTimelineLoadError(null);
    try {
      const service = await loadPracticeTimelineServiceModule();
      const model = await service.loadPracticeTimelineModel(event.teamId, event.id, auth.user);
      setTimelineModule(service);
      setSessionId(model.sessionId);
      setBlocks(model.blocks);
      setDrillOptions(model.drillOptions);
      setTeamSport(model.teamSport || 'Soccer');
      setSelectedDrillId((current) => current || model.drillOptions[0]?.id || '');
      setActiveDrillIndex((current) => Math.min(current, Math.max(0, model.blocks.length - 1)));
    } catch (error: any) {
      // Keep the previous blocks/options: a failed load must not look like
      // an empty drill library.
      setTimelineLoadError(error?.message || 'Unable to load the practice timeline.');
    } finally {
      setLoading(false);
    }
  }, [auth.user, event.id, event.isTeamAdmin, event.practiceSessionId, event.teamId]);

  useEffect(() => {
    setActiveDrillIndex(0);
    setLiveNote('');
    void refreshTimeline();
  }, [refreshTimeline]);

  const persistTimeline = async (nextBlocks: PracticeTimelineBlock[], successMessage: string) => {
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      const { savePracticeTimelineForApp } = await loadPracticeTimelineServiceModule();
      const nextSessionId = await savePracticeTimelineForApp({
        teamId: event.teamId,
        eventId: event.id,
        user: auth.user,
        sessionId,
        blocks: nextBlocks,
        date: event.date,
        location: event.location,
        title: event.title || 'Practice'
      });
      setSessionId(nextSessionId);
      setBlocks(nextBlocks.map((block, index) => ({ ...block, order: index })));
      setStatus({ tone: 'success', message: successMessage });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to save the practice timeline.' });
    } finally {
      setSaving(false);
    }
  };

  const appendDrill = async (option: PracticeTimelineDrillOption) => {
    if (!timelineModule) return;
    const { createPracticeTimelineBlockFromOption } = timelineModule;
    const nextBlocks = [...blocks, createPracticeTimelineBlockFromOption(option, blocks.length)];
    setActiveDrillIndex(nextBlocks.length - 1);
    await persistTimeline(nextBlocks, `${option.title} added to the practice timeline.`);
  };

  const addDrill = async () => {
    if (timelineEditsDisabled) return;
    const option = drillOptions.find((candidate) => candidate.id === selectedDrillId) || drillOptions[0];
    if (option) await appendDrill(option);
  };

  const createAndAddDrill = async () => {
    if (!auth.user || timelineEditsDisabled || !timelineModule) return;
    const title = newDrillTitle.trim();
    if (!title) {
      setStatus({ tone: 'error', message: 'Enter a drill name.' });
      return;
    }
    setCreatingDrill(true);
    setStatus(null);
    try {
      const option = await timelineModule.createTeamDrillForApp({
        teamId: event.teamId,
        user: auth.user,
        title,
        type: newDrillType,
        duration: newDrillDuration,
        description: newDrillDescription,
        sport: teamSport
      });
      setDrillOptions((current) => [...current, option]);
      setSelectedDrillId(option.id);
      setNewDrillTitle('');
      setNewDrillDescription('');
      setShowCreateDrill(false);
      await appendDrill(option);
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to create the drill.' });
    } finally {
      setCreatingDrill(false);
    }
  };

  const updateBlock = (index: number, updater: (block: PracticeTimelineBlock) => PracticeTimelineBlock) => {
    setBlocks((current) => current.map((block, currentIndex) => (
      currentIndex === index ? { ...updater(block), order: currentIndex } : block
    )));
  };

  const commitBlock = async (index: number, updater: (block: PracticeTimelineBlock) => PracticeTimelineBlock, successMessage: string) => {
    if (timelineEditsDisabled) return;
    const nextBlocks = blocks.map((block, currentIndex) => (
      currentIndex === index ? { ...updater(block), order: currentIndex } : block
    ));
    setBlocks(nextBlocks);
    await persistTimeline(nextBlocks, successMessage);
  };

  const moveBlock = async (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= blocks.length) return;
    const nextBlocks = blocks.slice();
    const [moved] = nextBlocks.splice(index, 1);
    nextBlocks.splice(targetIndex, 0, moved);
    setActiveDrillIndex(targetIndex);
    await persistTimeline(nextBlocks, 'Practice order updated.');
  };

  const removeBlock = async (index: number) => {
    const nextBlocks = blocks.filter((_, currentIndex) => currentIndex !== index);
    setActiveDrillIndex((current) => Math.min(current, Math.max(0, nextBlocks.length - 1)));
    await persistTimeline(nextBlocks, 'Practice drill removed.');
  };

  const saveLiveNote = async () => {
    if (!auth.user || timelineEditsDisabled || !activeBlock || !liveNote.trim()) return;
    setSaving(true);
    setStatus(null);
    try {
      const { appendPracticeTimelineLiveNoteForApp } = await loadPracticeTimelineServiceModule();
      const result = await appendPracticeTimelineLiveNoteForApp({
        teamId: event.teamId,
        eventId: event.id,
        user: auth.user,
        sessionId,
        blocks,
        blockIndex: activeDrillIndex,
        text: liveNote,
        type: 'text',
        date: event.date,
        location: event.location,
        title: event.title || 'Practice'
      });
      setSessionId(result.sessionId);
      setBlocks(result.blocks);
      setLiveNote('');
      setStatus({ tone: 'success', message: 'Live practice note saved.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to save the live practice note.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="app-card overflow-hidden p-0 scroll-mt-28" data-testid="practice-timeline-panel">
      <div className="border-b border-violet-100 bg-violet-50 px-3 py-3 sm:px-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-black text-violet-800">Practice timeline</div>
            <h3 className="mt-1 text-base font-black text-gray-950">Plan it on your phone, run it at the field.</h3>
            <div className="mt-0.5 text-xs font-semibold text-gray-600">
              {blocks.length ? `${blocks.length} drill${blocks.length === 1 ? '' : 's'} · ${totalMinutes} min planned` : 'Add drills, set durations, and save live notes during practice.'}
            </div>
          </div>
          {loading ? <RefreshCw className="mt-1 h-4 w-4 flex-none animate-spin text-violet-600" aria-hidden="true" /> : null}
        </div>
      </div>

      <div className="space-y-3 p-3 sm:p-4">
        {status ? <Status tone={status.tone} message={status.message} /> : null}
        {canManageTimeline ? (
          <div className="rounded-2xl border border-violet-100 bg-violet-50/70 p-3">
            {timelineLoadError ? (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700" role="alert">
                <span>{timelineLoadError}</span>
                <button type="button" className="secondary-button !min-h-9 px-3 text-xs" onClick={() => void refreshTimeline()} disabled={loading || saving || creatingDrill}>
                  Retry loading drills
                </button>
              </div>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="min-w-0 flex-1 text-xs font-black uppercase tracking-[0.04em] text-violet-700">
                Add drill
                <select
                  className="mt-1 min-h-11 w-full rounded-xl border border-violet-200 bg-white px-3 text-sm font-semibold text-gray-900"
                  value={selectedDrillId}
                  onChange={(changeEvent) => setSelectedDrillId(changeEvent.target.value)}
                  disabled={timelineEditsDisabled || !drillOptions.length}
                >
                  {drillOptions.length ? drillOptions.map((option) => (
                    <option key={option.id} value={option.id}>{option.title} · {option.duration} min</option>
                  )) : <option value="">{timelineLoadError ? 'Drills could not load' : `No ${teamSport} drills yet`}</option>}
                </select>
              </label>
              <button
                type="button"
                className="primary-button min-h-11 px-4 text-sm disabled:opacity-60"
                onClick={() => void addDrill()}
                disabled={timelineEditsDisabled || !drillOptions.length}
              >
                {saving ? 'Saving drill' : 'Add drill'}
              </button>
            </div>
            {!loading && !timelineLoadError && !drillOptions.length ? (
              <p className="mt-2 text-xs font-semibold text-gray-600">No {teamSport} drills in the library yet — create one for this team below.</p>
            ) : null}
            <div className="mt-2">
              <button type="button" className="ghost-button min-h-9 px-3 text-xs" onClick={() => setShowCreateDrill((current) => !current)} disabled={timelineEditsDisabled}>
                {showCreateDrill ? 'Close new drill form' : 'Create a new drill'}
              </button>
              {showCreateDrill ? (
                <div className="mt-2 space-y-2 rounded-xl border border-violet-200 bg-white p-3">
                  <label className="block text-xs font-black uppercase tracking-[0.04em] text-violet-700">
                    Drill name
                    <input
                      className="mt-1 min-h-11 w-full rounded-xl border border-violet-200 bg-white px-3 text-sm font-semibold text-gray-900"
                      value={newDrillTitle}
                      onChange={(changeEvent) => setNewDrillTitle(changeEvent.target.value)}
                      placeholder="e.g. Three-man weave"
                      disabled={timelineEditsDisabled}
                      aria-label="New drill name"
                    />
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <label className="min-w-0 flex-1 text-xs font-black uppercase tracking-[0.04em] text-violet-700">
                      Type
                      <select
                        className="mt-1 min-h-11 w-full rounded-xl border border-violet-200 bg-white px-3 text-sm font-semibold text-gray-900"
                        value={newDrillType}
                        onChange={(changeEvent) => setNewDrillType(changeEvent.target.value)}
                        disabled={timelineEditsDisabled}
                        aria-label="New drill type"
                      >
                        {(timelineModule?.PRACTICE_TIMELINE_DRILL_TYPES ?? ['Technical']).map((type) => (
                          <option key={type} value={type}>{type}</option>
                        ))}
                      </select>
                    </label>
                    <label className="w-full text-xs font-black uppercase tracking-[0.04em] text-violet-700 sm:w-28">
                      Minutes
                      <input
                        type="number"
                        min={1}
                        className="mt-1 min-h-11 w-full rounded-xl border border-violet-200 bg-white px-3 text-sm font-semibold text-gray-900"
                        value={newDrillDuration}
                        onChange={(changeEvent) => setNewDrillDuration(changeEvent.target.value)}
                        disabled={timelineEditsDisabled}
                        aria-label="New drill duration in minutes"
                      />
                    </label>
                  </div>
                  <label className="block text-xs font-black uppercase tracking-[0.04em] text-violet-700">
                    Description <span className="font-semibold normal-case text-gray-500">(optional)</span>
                    <input
                      className="mt-1 min-h-11 w-full rounded-xl border border-violet-200 bg-white px-3 text-sm font-semibold text-gray-900"
                      value={newDrillDescription}
                      onChange={(changeEvent) => setNewDrillDescription(changeEvent.target.value)}
                      placeholder="What should players practice?"
                      disabled={timelineEditsDisabled}
                      aria-label="New drill description"
                    />
                  </label>
                  <button
                    type="button"
                    className="primary-button min-h-11 px-4 text-sm disabled:opacity-60"
                    onClick={() => void createAndAddDrill()}
                    disabled={timelineEditsDisabled || !newDrillTitle.trim()}
                  >
                    {creatingDrill ? 'Creating drill…' : 'Create and add drill'}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {blocks.length ? (
          <div className="space-y-2">
            {blocks.map((block, index) => {
              const isActive = index === activeDrillIndex;
              return (
                <article key={`${block.drillId || block.drillTitle}-${index}`} className={`rounded-2xl border p-3 ${isActive ? 'border-violet-300 bg-violet-50' : 'border-gray-200 bg-white'}`}>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => setActiveDrillIndex(index)}
                    >
                      <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-gray-500">Drill {index + 1} · {block.type}</div>
                      <div className="mt-1 text-sm font-black text-gray-950">{block.drillTitle}</div>
                      {block.description ? <div className="mt-1 text-xs font-semibold leading-5 text-gray-600">{block.description}</div> : null}
                    </button>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-xs font-black uppercase tracking-[0.04em] text-gray-500">
                        Minutes
                        <input
                          type="number"
                          min={1}
                          className="ml-2 min-h-9 w-20 rounded-full border border-gray-200 bg-white px-3 text-sm font-semibold text-gray-900"
                          value={block.duration}
                          onChange={(changeEvent) => updateBlock(index, (current) => ({ ...current, duration: Math.max(1, Number.parseInt(changeEvent.target.value, 10) || 1) }))}
                          onBlur={(blurEvent) => { void commitBlock(index, (current) => ({ ...current, duration: Math.max(1, Number.parseInt(blurEvent.target.value, 10) || 1) }), 'Practice duration updated.'); }}
                          disabled={timelineEditsDisabled}
                          aria-label={`Minutes for ${block.drillTitle}`}
                        />
                      </label>
                      {canManageTimeline ? (
                        <>
                          <button type="button" className="ghost-button min-h-9 px-3 text-xs" onClick={() => { void moveBlock(index, -1); }} disabled={timelineEditsDisabled || index === 0}>Up</button>
                          <button type="button" className="ghost-button min-h-9 px-3 text-xs" onClick={() => { void moveBlock(index, 1); }} disabled={timelineEditsDisabled || index === blocks.length - 1}>Down</button>
                          <button type="button" className="ghost-button min-h-9 px-3 text-xs text-rose-700" onClick={() => { void removeBlock(index); }} disabled={timelineEditsDisabled}>Remove</button>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <label className="mt-3 block text-xs font-black uppercase tracking-[0.04em] text-gray-500">
                    Coach notes
                    <textarea
                      className="mt-1 min-h-[88px] w-full rounded-2xl border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-900"
                      value={block.notes}
                      onChange={(changeEvent) => updateBlock(index, (current) => ({ ...current, notes: changeEvent.target.value }))}
                      onBlur={(blurEvent) => { if (canManageTimeline) void commitBlock(index, (current) => ({ ...current, notes: blurEvent.target.value }), 'Practice notes updated.'); }}
                      disabled={timelineEditsDisabled}
                    />
                  </label>
                  {block.notesLog.length ? (
                    <div className="mt-3 rounded-xl border border-violet-100 bg-white p-3">
                      <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-violet-700">Live notes</div>
                      <div className="mt-2 space-y-2">
                        {block.notesLog.map((note, noteIndex) => (
                          <div key={`${note.createdAt}-${noteIndex}`} className="text-xs font-semibold text-gray-700">
                            <span className="font-black text-gray-900">{note.type === 'voice' ? 'Voice' : 'Note'}:</span> {note.text}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : !loading && !timelineLoadError ? (
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm font-semibold text-gray-500">
            No practice timeline yet. Add drills above to build this practice plan.
          </div>
        ) : null}

        {activeBlock ? (
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs font-black uppercase tracking-[0.04em] text-emerald-700">Run mode</div>
                <div className="mt-1 text-sm font-black text-gray-950">{activeBlock.drillTitle}</div>
                <div className="mt-1 text-xs font-semibold text-gray-600">Drill {activeDrillIndex + 1} of {blocks.length} · {activeBlock.duration} min</div>
              </div>
              <div className="flex gap-2">
                <button type="button" className="ghost-button min-h-11 px-4 text-sm" onClick={() => setActiveDrillIndex((current) => Math.max(0, current - 1))} disabled={activeDrillIndex === 0}>Previous</button>
                <button type="button" className="primary-button min-h-11 px-4 text-sm" onClick={() => setActiveDrillIndex((current) => Math.min(blocks.length - 1, current + 1))} disabled={activeDrillIndex >= blocks.length - 1}>Next drill</button>
              </div>
            </div>
            <label className="mt-3 block text-xs font-black uppercase tracking-[0.04em] text-gray-500">
              Live note
              <textarea
                className="mt-1 min-h-[88px] w-full rounded-2xl border border-emerald-200 bg-white px-3 py-2 text-sm font-medium text-gray-900"
                value={liveNote}
                onChange={(changeEvent) => setLiveNote(changeEvent.target.value)}
                placeholder="Capture what changed at the field."
                disabled={timelineEditsDisabled}
              />
            </label>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-gray-500">Saved to the same practice session the web command center reads.</div>
              <button type="button" className="primary-button min-h-11 px-4 text-sm" onClick={saveLiveNote} disabled={timelineEditsDisabled || !liveNote.trim()}>
                {saving ? 'Saving note' : 'Save live note'}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function StaffPracticePacketEditor({ auth, event, childEvents }: { auth: AuthState; event: ParentScheduleEvent; childEvents: ParentScheduleEvent[] }) {
  const [packet, setPacket] = useState<StaffPracticePacket | null>(null);
  const [packetTitle, setPacketTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [blocks, setBlocks] = useState<StaffPracticePacketBlock[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    if (!auth.user) return;
    let cancelled = false;
    setLoading(true);
    setStatus(null);
    loadStaffPracticePacket(event, childEvents, auth.user)
      .then((loaded) => {
        if (cancelled) return;
        setPacket(loaded);
        setPacketTitle(loaded.packetTitle || `${event.title || 'Practice'} home packet`);
        setDueDate(toDateInputValue(loaded.dueDate));
        setBlocks(getPracticePacketBlocks(loaded).map((block, index) => ({
          drillId: block.drillId || null,
          drillTitle: block.drillTitle || block.title || `Home Drill ${index + 1}`,
          type: block.type || 'Technical',
          duration: Number.parseInt(String(block.duration || 10), 10) || 10,
          description: block.description || '',
          notes: block.notes || ''
        })));
      })
      .catch((error: any) => {
        if (!cancelled) setStatus({ tone: 'error', message: error?.message || 'Unable to load practice packet.' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [auth.user, childEvents, event, event.eventKey]);

  const updateBlock = (index: number, patch: Partial<StaffPracticePacketBlock>) => {
    setBlocks((current) => current.map((block, blockIndex) => blockIndex === index ? { ...block, ...patch } : block));
  };

  const addBlock = () => {
    setBlocks((current) => ([
      ...current,
      { drillTitle: `Home Drill ${current.length + 1}`, type: 'Technical', duration: 10, description: '', notes: '' }
    ]));
  };

  const removeBlock = (index: number) => {
    setBlocks((current) => current.filter((_block, blockIndex) => blockIndex !== index));
  };

  const savePacket = async (submitEvent: FormEvent<HTMLFormElement>) => {
    submitEvent.preventDefault();
    if (!auth.user) return;
    setSaving(true);
    setStatus(null);
    try {
      const saved = await saveStaffPracticePacket(event, auth.user, { packetTitle, dueDate: dueDate || null, blocks }, childEvents);
      setPacket(saved);
      setPacketTitle(saved.packetTitle);
      setDueDate(toDateInputValue(saved.dueDate));
      setBlocks(getPracticePacketBlocks(saved).map((block, index) => ({
        drillId: block.drillId || null,
        drillTitle: block.drillTitle || block.title || `Home Drill ${index + 1}`,
        type: block.type || 'Technical',
        duration: Number.parseInt(String(block.duration || 10), 10) || 10,
        description: block.description || '',
        notes: block.notes || ''
      })));
      setStatus({ tone: 'success', message: 'Practice packet saved.' });
    } catch (error: any) {
      setStatus({ tone: 'error', message: error?.message || 'Unable to save practice packet.' });
    } finally {
      setSaving(false);
    }
  };

  const completedChildIds = getCompletedPacketChildIds(packet?.completions || []);
  const childCount = packet?.children.length || childEvents.length || 0;
  const totalMinutes = blocks.reduce((sum, block) => sum + (Number.parseInt(String(block.duration || 0), 10) || 0), 0);

  return (
    <section className="app-card p-3 sm:p-4" aria-label="Manage practice packet">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-black uppercase tracking-[0.04em] text-blue-700">Home packet</div>
          <h2 className="mt-1 text-base font-black text-gray-950">Assign practice packet</h2>
          <p className="mt-1 text-sm font-semibold text-gray-500">{completedChildIds.size}/{Math.max(childCount, completedChildIds.size)} completions · {totalMinutes} min</p>
        </div>
        <button type="button" className="secondary-button" onClick={addBlock}>Add packet drill</button>
      </div>
      <form className="mt-3 space-y-3" onSubmit={savePacket}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Packet title<input className="auth-input mt-1" value={packetTitle} onChange={(e) => setPacketTitle(e.target.value)} /></label>
          <label className="text-xs font-bold uppercase tracking-wide text-gray-600">Due date<input type="date" className="auth-input mt-1" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
        </div>
        <div className="space-y-2">
          {blocks.length ? blocks.map((block, index) => (
            <div key={`staff-packet-block-${index}`} className="rounded-2xl border border-blue-100 bg-blue-50/70 p-3">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
                <label className="text-xs font-bold uppercase tracking-wide text-blue-700">Drill<input className="auth-input mt-1" value={block.drillTitle} onChange={(e) => updateBlock(index, { drillTitle: e.target.value })} /></label>
                <label className="text-xs font-bold uppercase tracking-wide text-blue-700">Minutes<input type="number" min="1" className="auth-input mt-1" value={block.duration} onChange={(e) => updateBlock(index, { duration: Number.parseInt(e.target.value, 10) || 1 })} /></label>
              </div>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-bold uppercase tracking-wide text-blue-700">Type<input className="auth-input mt-1" value={block.type || ''} onChange={(e) => updateBlock(index, { type: e.target.value })} /></label>
                <label className="text-xs font-bold uppercase tracking-wide text-blue-700">Notes<input className="auth-input mt-1" value={block.notes || ''} onChange={(e) => updateBlock(index, { notes: e.target.value })} /></label>
              </div>
              <label className="mt-2 block text-xs font-bold uppercase tracking-wide text-blue-700">Description<textarea className="auth-input mt-1 min-h-16" value={block.description || ''} onChange={(e) => updateBlock(index, { description: e.target.value })} /></label>
              <button type="button" className="secondary-button mt-2" onClick={() => removeBlock(index)}>Remove drill</button>
            </div>
          )) : (
            <div className="rounded-2xl border border-gray-200 bg-gray-50 p-3 text-sm font-semibold text-gray-500">No home drills yet.</div>
          )}
        </div>
        <button type="submit" className="primary-button" disabled={saving || loading}>{saving ? 'Saving packet' : 'Save packet'}</button>
      </form>
      {status ? <div className="mt-3"><Status tone={status.tone} message={status.message} /></div> : null}
    </section>
  );
}

type PracticePanelProps = {
  familyIncomplete?: boolean;
  standalone?: ParentScheduleEvent;
  auth: AuthState;
  event: ParentScheduleEvent;
  childEvents: ParentScheduleEvent[] | null;
  requested?: string;
  refreshDetail: () => Promise<void> | void;
};

function PracticePacketSection({ familyIncomplete, standalone, auth, event, childEvents, requested, refreshDetail }: PracticePanelProps) {
  const [attendance, setAttendance] = useState<StaffPracticeAttendance | null>(null);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [attendanceStatus, setAttendanceStatus] = useState<string | null>(null);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [savingAttendance, setSavingAttendance] = useState(false);
  const [savingAttendancePlayerId, setSavingAttendancePlayerId] = useState<string | null>(null);
  const canManageAttendance = Boolean(auth.user && event.isTeamAdmin && event.type === 'practice' && event.isDbGame);

  const refreshAttendance = useCallback(async (showLoading = true) => {
    if (!canManageAttendance || !auth.user) {
      setAttendance(null);
      setAttendanceError(null);
      setLoadingAttendance(false);
      return;
    }
    if (showLoading) setLoadingAttendance(true);
    setAttendanceError(null);
    try {
      setAttendance(await loadStaffPracticeAttendance(event, auth.user));
    } catch (error: any) {
      setAttendance(null);
      setAttendanceError(error?.message || 'Unable to load practice attendance.');
    } finally {
      if (showLoading) setLoadingAttendance(false);
    }
  }, [auth.user, canManageAttendance, event]);

  useEffect(() => {
    setAttendanceStatus(null);
    void refreshAttendance();
  }, [refreshAttendance]);

  const updateAttendanceStatus = async (player: PracticeAttendancePlayer, status: 'present' | 'late' | 'absent') => {
    if (!auth.user || !attendance) return;
    const nextPlayers = attendance.players.map((candidate) => (
      candidate.playerId === player.playerId
        ? {
          ...candidate,
          status,
          checkedInAt: status === 'present' || status === 'late' ? (candidate.checkedInAt || new Date()) : null
        }
        : candidate
    ));
    const nextAttendance = {
      ...attendance,
      checkedInCount: nextPlayers.filter((candidate) => candidate.status === 'present' || candidate.status === 'late').length,
      players: nextPlayers
    };
    setSavingAttendance(true);
    setSavingAttendancePlayerId(player.playerId);
    setAttendanceStatus(null);
    setAttendanceError(null);
    setAttendance(nextAttendance);
    try {
      const saved = await saveStaffPracticeAttendance(event, auth.user, nextAttendance);
      setAttendance(saved);
      setAttendanceStatus(`${player.displayName} marked ${status}.`);
    } catch (error: any) {
      setAttendance(attendance);
      setAttendanceError(error?.message || 'Unable to save practice attendance.');
    } finally {
      setSavingAttendance(false);
      setSavingAttendancePlayerId(null);
    }
  };

  const user = auth.user;
  let session;
  try { session = user && capturePacketSession(user.uid); } catch { session = null; }
  // Optional rideshare hydration replaces display rows, not the current packet detail.
  const anchor = childEvents?.find(row => row.childId === event.childId && row.teamId === event.teamId &&
    row.id === event.id && (row.practiceSessionId ?? row.id) === (event.practiceSessionId ?? event.id)) ?? event;
  const key = JSON.stringify([user?.uid, session?.epoch, session?.generation, requested, anchor.teamId, anchor.id,
    anchor.practiceSessionId, anchor.childId, childEvents?.map(row => row.childId)]);
  return (
    <ParentPacketPanel familyIncomplete={familyIncomplete} standalone={standalone} key={key} auth={auth} event={anchor} childEvents={childEvents} requested={requested} refreshDetail={refreshDetail}>
        {attendanceStatus ? <Status tone="success" message={attendanceStatus} /> : null}
        {attendanceError ? <div className="mt-2"><Status tone="error" message={attendanceError} /></div> : null}
        {canManageAttendance ? (
          <PracticeAttendancePanel
            attendance={attendance}
            loading={loadingAttendance}
            saving={savingAttendance}
            savingPlayerId={savingAttendancePlayerId}
            onSelectStatus={updateAttendanceStatus}
          />
        ) : null}
    </ParentPacketPanel>
  );
}

function ParentPacketPanel({ familyIncomplete, standalone, auth, event, childEvents, requested, children, refreshDetail }: PracticePanelProps & { children: ReactNode }) {
  const [packet, setPacket] = useState<ScopedParentPracticePacket | null>(null);
  const [confirmed, setConfirmed] = useState<PracticePacketCompletion[]>([]);
  const [retry, setRetry] = useState(0);
  const current = useRef<() => boolean>(() => false);
  const [loadingPacket, setLoadingPacket] = useState(true);
  const [packetStatus, setPacketStatus] = useState<string | null>(null);
  const [packetError, setPacketError] = useState<string | null>(null);
  const [busyChildId, setBusyChildId] = useState<string | null>(null);
  const uid = auth.user?.uid;
  const staffAnchor = event.isStaffTeamScope || event.childId?.startsWith('staff-team-');
  const explicitChildId = requested && !requested.startsWith('staff-team-') ? requested : null;
  const selectedId = explicitChildId ?? (staffAnchor ? null : event.childId);

  const matches = useMemo(() => {
    const sessionId = event.practiceSessionId ?? event.id;
    return childEvents?.filter(row => row.teamId === event.teamId && row.id === event.id &&
      (row.practiceSessionId ?? row.id) === sessionId && row.type === 'practice');
  }, [childEvents, event]);

  useLayoutEffect(() => {
    let active = true;
    setLoadingPacket(true);
    setConfirmed([]);
    setPacket(null);
    setPacketError(null);
    setPacketStatus(null);
    setBusyChildId(null);
    let unsubscribe: (() => void) | undefined;
    async function refreshPacket() {
      let live = () => active;
      try {
        if (!uid) throw Error();
        const session = capturePacketSession(uid);
        live = () => {
          try { assertPacketSession(session); return active; } catch { return false; }
        };
        current.current = live;
        const sessionId = event.practiceSessionId ?? event.id;
        const anchor = !matches ? standalone : staffAnchor ? matches.find(row => row.isLinkedParentChild &&
          !row.isStaffTeamScope && row.practiceHomePacketSummary && row.practiceHomePacket &&
          (!selectedId || row.childId === selectedId)) || event : event;
        if (!anchor) throw Error();
        // A roster link or incomplete detail can show drills, never a substitute child.
        const rows = matches && (!selectedId || anchor.childId === selectedId) ? matches : [];
        if (rows.length) unsubscribe = onPracticePacketConfirmed((team, id, practice, completion) => {
          if (live() && team === event.teamId && id === event.id && practice === sessionId && completion.parentUserId === uid) {
            setConfirmed(rows => upsertPacketCompletion(rows, completion));
          }
        });
        const loaded = await readPublishedPractice(anchor, rows, session);
        if (live()) setPacket(loaded);
      } catch {
        if (live()) setPacketError('Unable to load the practice packet.');
      } finally {
        if (live()) setLoadingPacket(false);
      }
    }
    void refreshPacket();
    return () => { active = false; unsubscribe?.(); };
  }, [event, matches, retry, selectedId, staffAnchor, standalone, uid]);

  // The displayed event can default to the first available row, even during a partial load.
  const needsChoice = !explicitChildId && (familyIncomplete || packet?.statusUnavailable);
  const selectedChild = needsChoice ? null
    : selectedId ? packet?.children.find(child => child.id === selectedId)
    : packet?.children.length === 1 ? packet.children[0] : null;
  // A confirmed mark wins even if a status read started earlier and finishes later.
  const completionChildIds = getCompletedPacketChildIds(packet?.completions || []);
  for (const row of confirmed) {
    if (row.childId && packet?.children.some(child => child.id === row.childId)) completionChildIds.add(row.childId);
  }
  const selectedComplete = Boolean(selectedChild && completionChildIds.has(selectedChild.id));
  const unavailable = new Set(packet?.unavailableChildIds.filter(id => !completionChildIds.has(id)));
  const statusUnavailable = packet && (familyIncomplete || !matches || packet.statusUnavailable);
  if (packetError && selectedChild && !selectedComplete) unavailable.add(selectedChild.id);
  const totalMinutes = packet ? getPracticePacketTotalMinutes(packet) : 0;
  const blocks = getPracticePacketBlocks(packet);

  const markComplete = async () => {
    const live = current.current;
    if (!auth.user || !packet || !selectedChild || busyChildId || !live()) return;
    setBusyChildId(selectedChild.id);
    setPacketStatus(null);
    setPacketError(null);
    try {
      await markScopedParentPracticePacketComplete(packet, auth.user, selectedChild);
      if (live()) setPacketStatus(`${selectedChild.name} marked complete.`);
    } catch {
      if (live()) setPacketError('Unable to mark the packet complete.');
    } finally {
      if (live()) setBusyChildId(null);
    }
  };

  return (
    <section id="practice-packet-panel" className="app-card overflow-hidden p-0 scroll-mt-28">
      <div className={`border-b px-3 py-3 sm:px-4 ${packet ? selectedComplete ? 'border-emerald-100 bg-emerald-50' : 'border-blue-100 bg-blue-50' : 'border-gray-100 bg-white'}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className={`flex items-center gap-2 text-sm font-black ${packet ? selectedComplete ? 'text-emerald-800' : 'text-blue-800' : 'text-gray-700'}`}>
              <ClipboardCheck className="h-5 w-5" aria-hidden="true" />
              Practice packet
            </div>
            <h3 className="mt-1 text-base font-black text-gray-950">
              {packet ? selectedComplete ? 'Packet completed' : 'Packet ready' : loadingPacket ? 'Practice packet' : packetError ? 'Practice packet unavailable' : 'No packet posted yet'}
            </h3>
            <div className="mt-0.5 text-xs font-semibold text-gray-600">
              {packet ? `${blocks.length} drill${blocks.length === 1 ? '' : 's'} · ${totalMinutes} min · ${packet.location}` : loadingPacket || packetError ? null : 'Packets appear here when coaches publish home drills for this practice.'}
            </div>
          </div>
          {loadingPacket ? <RefreshCw className="mt-1 h-4 w-4 flex-none animate-spin text-primary-600" aria-hidden="true" /> : null}
        </div>
      </div>

      <div className="p-3 sm:p-4">
        {children}
        <div role="status">
          {packetStatus ? <Status tone="success" message={packetStatus} /> : null}
          {statusUnavailable ? <Status tone="error" message="Status unavailable" /> : null}
          {packetError ? <Status tone="error" message={packetError} /> : null}
          {packet?.children.filter(child => child !== selectedChild).map(child => (
            <div key={child.id} className="text-xs font-semibold">
              {child.name}: {completionChildIds.has(child.id) ? 'Completed' : unavailable.has(child.id) ? 'Status unavailable' : 'Needs completion'}
            </div>
          ))}
          {packetError || statusUnavailable || unavailable.size ? (
            <button
              type="button"
              className="app-btn-secondary focus-visible:ring-2"
              disabled={!!busyChildId}
              onClick={() => childEvents && !familyIncomplete ? setRetry(n => n + 1) : void refreshDetail()}
            >
              Retry
            </button>
          ) : null}
        </div>
        {loadingPacket ? (
          <div className="mt-2 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm font-semibold text-gray-500">Loading packet...</div>
        ) : packet ? (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <DetailRow label="Drills" value={String(blocks.length)} />
              <DetailRow label="Minutes" value={String(totalMinutes)} />
              {packet.children.length > 0 && !statusUnavailable && !unavailable.size && <DetailRow label="Complete" value={`${completionChildIds.size}/${packet.children.length}`} />}
            </div>
            {event.practiceAttendanceSummary ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
                <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-amber-700">Practice attendance</div>
                <div className="mt-1">{event.practiceAttendanceSummary}</div>
              </div>
            ) : null}
            {selectedChild ? (
              <div className={`rounded-xl border p-3 ${selectedComplete ? 'border-emerald-200 bg-emerald-50' : 'border-blue-200 bg-white'}`}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="text-sm font-black text-gray-950">{selectedChild.name}</div>
                    <div role="status" className={`mt-0.5 text-xs font-black ${selectedComplete ? 'text-emerald-700' : 'text-blue-700'}`}>
                      {selectedComplete ? 'Completed' : unavailable.has(selectedChild.id) ? 'Status unavailable' : 'Needs completion'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`min-h-9 rounded-full border px-3 text-xs font-black ${selectedComplete ? 'border-emerald-200 bg-white text-emerald-700' : 'border-blue-200 bg-blue-50 text-blue-800'}`}
                    onClick={markComplete}
                    disabled={selectedComplete || Boolean(busyChildId)}
                  >
                    {busyChildId === selectedChild.id ? 'Saving' : selectedComplete ? 'Completed' : `Mark complete: ${selectedChild.name}`}
                  </button>
                </div>
              </div>
            ) : null}
            <div className="space-y-2">
              {blocks.map((block, index) => (
                <article key={`${block.drillTitle || block.title || index}-${index}`} className="rounded-xl border border-gray-200 bg-gray-50 p-3">
                  <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-gray-500">
                    {block.type || 'Drill'} · {formatPracticePacketDuration(block.duration)} min
                  </div>
                  <div className="mt-1 text-sm font-black text-gray-950">{block.drillTitle || block.title || `Drill ${index + 1}`}</div>
                  {block.description ? <p className="mt-1 text-xs font-semibold leading-5 text-gray-600">{block.description}</p> : null}
                </article>
              ))}
            </div>
          </div>
        ) : packetError ? null : (
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm font-semibold text-gray-500">
            No home packet has been published for this practice yet.
          </div>
        )}
      </div>
    </section>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
      <div className="text-[11px] font-extrabold uppercase tracking-[0.04em] text-gray-500">{label}</div>
      <div className="mt-1 text-sm font-black text-gray-950">{value}</div>
    </div>
  );
}

function GameHubDestinationCard({ destination, onShare }: {
  destination: ScheduleHubDestination;
  onShare: () => void;
}) {
  const Icon = hubIconComponents[destination.icon];
  const primaryShares = destination.actionKind === 'share';
  return (
    <article className="rounded-xl border border-primary-100 bg-primary-50 p-3">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-white text-primary-700">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="truncate text-sm font-black text-gray-950">{destination.title}</h3>
            {destination.badge ? <span className="inline-flex min-h-5 flex-none items-center rounded-full bg-white px-2 text-[10px] font-extrabold uppercase tracking-[0.04em] text-gray-600">{destination.badge}</span> : null}
          </div>
          <p className="mt-0.5 text-xs font-semibold leading-5 text-gray-500">{destination.detail}</p>
        </div>
      </div>
      <div className={`mt-3 grid gap-2 ${destination.hideShareButton ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_auto]'}`}>
        <button
          type="button"
          className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary-600 px-3 text-sm font-black text-white shadow-sm transition hover:bg-primary-700"
          onClick={primaryShares ? onShare : () => destination.url && openPublicUrl(destination.url)}
        >
          {destination.actionLabel}
          {primaryShares ? <Share2 className="h-4 w-4" aria-hidden="true" /> : <ExternalLink className="h-4 w-4" aria-hidden="true" />}
        </button>
        {!destination.hideShareButton ? (
          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-primary-200 bg-white text-primary-700 shadow-sm transition hover:border-primary-300 hover:bg-primary-50"
            onClick={onShare}
            aria-label={`Share ${destination.shareLabel.toLowerCase()}`}
          >
            <Share2 className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </article>
  );
}

function sortLiveGameChatMessages(messages: LiveGameChatMessage[]) {
  return [...messages].sort((left, right) => getLiveGameChatTimestampValue(left.createdAt) - getLiveGameChatTimestampValue(right.createdAt));
}

export function createLiveGameChatScrollScheduler(
  adjustScroll: () => void,
  requestFrame: (callback: FrameRequestCallback) => number = (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (frameId: number) => void = (frameId) => window.cancelAnimationFrame(frameId)
) {
  let pendingFrameId: number | null = null;

  return {
    schedule() {
      if (pendingFrameId !== null) {
        cancelFrame(pendingFrameId);
      }
      pendingFrameId = requestFrame(() => {
        pendingFrameId = null;
        adjustScroll();
      });
    },
    cancel() {
      if (pendingFrameId === null) return;
      cancelFrame(pendingFrameId);
      pendingFrameId = null;
    }
  };
}

export function isLiveGameChatNearBottom(
  container: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'> | null,
  threshold = 96
) {
  if (!container) return true;
  const distanceFromBottom = Math.max(0, container.scrollHeight - container.scrollTop - container.clientHeight);
  return distanceFromBottom <= threshold;
}

function getLiveGameChatTimestampValue(value: unknown) {
  if (value && typeof value === 'object' && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  const parsed = new Date(value as any);
  const timestamp = parsed.getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function formatLiveGameChatTimestamp(value: unknown) {
  const timestamp = getLiveGameChatTimestampValue(value);
  if (!timestamp) return 'Now';
  return new Date(timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit'
  });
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
