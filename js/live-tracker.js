import { createTrackerSnapshotRetry, orderTrackerWrite, waitForTrackerWrites } from './tracker-write-order.js?v=2';
import { splitPlayerStatsByVisibility, getPrivatePlayerStatIds, normalizeStoredStatKey } from './stat-leaderboards.js?v=10';
import { getLiveStatsEpoch, liveStatsMatchEpoch, readLiveStatsForWrite } from './live-aggregate-stats.js?v=2';
import { persistLiveAggregateSnapshot, persistLiveEpochWrites, resetLiveTrackerData } from './live-aggregate-persistence.js?v=6';
import { getTeamScorePair } from './season-record.js';
// Mobile-first basketball tracker, now backed by Firebase like track.html.
import { getTeam, getGameDayTeamContext, getTeams, getGame, getPlayers, getConfigs, updateGame, collection, getDocs, query, subscribeLiveChat, postLiveChatMessage, setGameLiveStatus } from './db.js?v=4433251';
import { auth, db } from './firebase.js?v=4433200';
import { getUrlParams, escapeHtml } from './utils.js?v=443426';
import { createFinishSummaryDraft } from './track-finish-summary.js?v=1';
import { checkAuth } from './auth.js?v=4433255';
import { writeBatch, doc, setDoc, addDoc, onSnapshot, serverTimestamp, runTransaction } from './firebase.js?v=4433200';
import { getAI, getGenerativeModel, GoogleAIBackend } from './firebase-ai.js?v=1';
import { getApp } from './vendor/firebase-app.js';
import { isVoiceRecognitionSupported, normalizeGameNoteText, appendGameSummaryLine, buildGameNoteLogText } from './live-tracker-notes.js?v=1';
import { canApplySubstitution, applySubstitution, canApplySubstitutionQueue, canApplyQueuedSubstitution, availableSubstitutionPlayers, removeQueuedSwap, buildSubstitutionHint, buildSubstitutionConfirm, buildQueuedSwapLabel } from './live-tracker-integrity.js?v=5';
import { hydrateOpponentStats } from './live-tracker-opponent-stats.js?v=1';
import { restoreBadgeScoreboard, buildPersistedResumeClockState, buildResumeLineupElapsedMs, buildResumeLogFromLiveEvents, deriveResumeClockState } from './live-tracker-resume.js?v=9';
import { restoreLiveLineup } from './live-tracker-lineup.js?v=1';
import { resolveFinalScore } from './live-tracker-email.js?v=2';
import { buildLiveResetEvent } from './live-tracker-reset.js?v=1';
import { advanceLiveChatUnreadState } from './live-tracker-chat-unread.js?v=2';
import { buildVideoTimestampMetadata, hasConfiguredLiveStream } from './live-stream-utils.js?v=3';
import { resolveLiveStatConfig, resolveLiveStatColumns } from './live-game-state.js?v=98';
import { getDefaultLivePeriod, getSportPeriodLabels } from './live-sport-config.js?v=1';
import { resolveSafeProfilePhotoWriteUrl } from './safe-image-url.js?v=1';
import { buildOpponentStatsSnapshotFromEntries } from './live-tracker-finish.js?v=16';
import {
  readPersistedLiveTrackerQueue,
  writePersistedLiveTrackerQueue,
  readPersistedLiveTrackerPendingFinish,
  writePersistedLiveTrackerPendingFinish,
  readPersistedLiveTrackerState,
  writePersistedLiveTrackerState
} from './live-tracker-queue.js?v=2';
import { commitFinishPlan, isTransientFinalizationFailure, runSaveAndCompleteWorkflow } from './live-tracker-save-complete.js?v=16';
import { appendExcludePlayingTimeAiInstruction, filterPlayingTimeStatColumns, isPlayingTimeExcluded } from './playing-time-visibility.js?v=1';

const arrivalBoot = window.trackerArrivalBoot;
let arrivalReady = false;
let arrivalRetired = false;
let markedPeriods = null;
const markedPlayable = () => !arrivalBoot || (arrivalReady && !arrivalRetired &&
  !arrivalBoot.generation() && location.href === arrivalBoot.original && auth.currentUser?.uid === currentUser?.uid);

const trackerGameWriteScope = arrivalBoot ? { isCurrent: markedPlayable } : undefined;

const markedSnapshotRetry = arrivalBoot ? createTrackerSnapshotRetry({
  isCurrent: markedPlayable,
  canRetry: () => !isFinishing && !finishSubmissionLock.active && !finishRetryInProgress && !liveState.pendingFinish,
  isRetryable: error => isTransientFinalizationFailure(error, { navigatorRef: null }),
  onRetryError: error => console.warn('Failed to retry live snapshot:', error)
}) : null;

async function writeLiveSnapshot(key, write) {
  if (!markedSnapshotRetry) return write();
  return markedSnapshotRetry.submit(key, () => {
    if (window.navigator?.onLine === false) {
      throw Object.assign(new Error('Live snapshot is offline.'), { code: 'unavailable' });
    }
    return write();
  });
}

function writeGameSnapshot(key, patch) {
  const teamId = currentTeamId;
  const gameId = currentGameId;
  return writeLiveSnapshot(key, () => updateGame(teamId, gameId, patch, trackerGameWriteScope));
}

// Firestore can retry the callback. It does not send the staged writes until
// the callback resolves, so check both before reading and before returning it.
const runTrackerTransaction = arrivalBoot ? (db, callback, options) =>
  runTransaction(db, async transaction => {
    if (!markedPlayable()) throw new Error('Tracker scope retired.');
    const result = await callback(transaction);
    if (!markedPlayable()) throw new Error('Tracker scope retired.');
    return result;
  }, options) : runTransaction;

let currentTeamId = null;
let currentGameId = null;
let currentTeam = null;
let currentGame = null;
let currentUser = null;
let currentConfig = null;

let roster = [];
let opponentTeam = null;
let opponentRoster = [];
let opponentRosterSelected = new Set();
let allTeamsCache = null;
let isFinishing = false;
const finishSubmissionLock = { active: false };
let pendingFinishSubmission;
let finishRetryInProgress = false;
let allowNavigation = false;

function statDefaults(columns) {
  const stats = { time: 0, fouls: 0 }; // Always track fouls
  columns.forEach(col => {
    stats[col.toLowerCase()] = 0;
  });
  return stats;
}

let state = {
  period: getDefaultLivePeriod(),
  clock: 0,
  running: false,
  clockStarted: false,
  lastTick: null,
  home: 0,
  away: 0,
  starters: [],
  bench: [],
  onCourt: [],
  stats: {},
  log: [],
  subs: [],
  opp: [],
  pendingOut: null,
  pendingIn: null,
  subQueue: [],
  queueMode: false,
  history: [],
  scoreLogIsComplete: true,
  voiceListening: false,
  activeVoiceRecognition: null
};

let liveState = {
  isLive: false,
  viewerCount: 0,
  chatExpanded: false,
  unreadChatCount: 0,
  lastChatSeenAt: Date.now(),
  lastChatSnapshotAt: Date.now(),
  lastChatSnapshotIds: [],
  chatInitialized: false,
  eventQueue: [],
  retryAttempt: 0,
  retryTimeout: null,
  pendingFinish: null,
  finishRetryAttempt: 0,
  finishRetryTimeout: null,
  unsubscribeChat: null,
  unsubscribeViewers: null,
  lastChatSentAt: 0,
  scoreSyncTimeout: null,
  lastSyncedHome: null,
  lastSyncedAway: null,
  lastClockSyncAt: 0,
  restoredLocalTrackerState: false,
  restoredLocalTrackerStateAt: null
};

const LIVE_CLOCK_SYNC_INTERVAL_MS = 5000;
let liveEventIdCounter = 0;

function createLiveEventId() {
  const randomId = window.crypto?.randomUUID?.();
  if (randomId) return `live-${randomId}`;

  liveEventIdCounter += 1;
  return `live-${Date.now().toString(36)}-${liveEventIdCounter}-${Math.random().toString(36).slice(2, 10)}`;
}

function withStableLiveEventId(eventData) {
  const event = (eventData && typeof eventData === 'object') ? eventData : {};
  const existingId = typeof event.eventId === 'string' ? event.eventId.trim() : '';
  const clientCreatedAt = event.clientCreatedAt || new Date().toISOString();
  if (existingId) {
    if (existingId === event.eventId && event.clientCreatedAt) return event;
    return { ...event, eventId: existingId, clientCreatedAt };
  }
  return {
    ...event,
    eventId: createLiveEventId(),
    clientCreatedAt
  };
}

let liveSync = {
  playerTimeouts: new Map(),
  opponentTimeout: null,
  liveFlagTimeout: null
};

function persistPendingEventQueue() {
  writePersistedLiveTrackerQueue(window.localStorage, currentTeamId, currentGameId, liveState.eventQueue);
}

function restorePendingEventQueue() {
  liveState.eventQueue = readPersistedLiveTrackerQueue(window.localStorage, currentTeamId, currentGameId);
  liveState.retryAttempt = 0;
  if (liveState.eventQueue.length > 0) {
    scheduleRetry();
  }
}

function clearPendingEventQueue() {
  liveState.eventQueue = [];
  liveState.retryAttempt = 0;
  if (liveState.retryTimeout) {
    clearTimeout(liveState.retryTimeout);
    liveState.retryTimeout = null;
  }
  persistPendingEventQueue();
}

function buildLocalTrackerStateSnapshot() {
  return {
    version: 1,
    savedAt: Date.now(),
    state: {
      period: state.period,
      clock: state.clock,
      running: state.running,
      clockStarted: state.clockStarted,
      liveStatsEpoch: getLiveStatsEpoch(currentGame),
      home: state.home,
      away: state.away,
      starters: [...state.starters],
      bench: [...state.bench],
      onCourt: [...state.onCourt],
      stats: JSON.parse(JSON.stringify(state.stats || {})),
      log: [...state.log],
      subs: [...state.subs],
      opp: JSON.parse(JSON.stringify(state.opp || [])),
      pendingOut: state.pendingOut,
      pendingIn: state.pendingIn,
      subQueue: [...state.subQueue],
      queueMode: state.queueMode,
      history: JSON.parse(JSON.stringify(state.history || [])),
      scoreLogIsComplete: state.scoreLogIsComplete !== false
    }
  };
}

function hasLocalTrackerStateToPersist() {
  return (
    state.clockStarted ||
    state.clock > 0 ||
    state.home > 0 ||
    state.away > 0 ||
    state.onCourt.length > 0 ||
    state.log.length > 0 ||
    state.subs.length > 0 ||
    state.subQueue.length > 0 ||
    state.history.length > 0 ||
    liveState.eventQueue.length > 0 ||
    Boolean(liveState.pendingFinish)
  );
}

function persistLocalTrackerState() {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId) return;
  if (!hasLocalTrackerStateToPersist()) {
    writePersistedLiveTrackerState(window.localStorage, currentTeamId, currentGameId, null);
    return;
  }
  writePersistedLiveTrackerState(window.localStorage, currentTeamId, currentGameId, buildLocalTrackerStateSnapshot());
}

function applyPersistedLocalTrackerState(persisted) {
  if (!persisted?.state) return false;

  const saved = persisted.state;
  state.period = saved.period || state.period;
  state.clock = Math.max(0, Number(saved.clock || 0));
  state.running = false;
  state.lastTick = null;
  if (state.tick) {
    clearInterval(state.tick);
    state.tick = null;
  }
  state.home = Math.max(0, Number(saved.home || 0));
  state.away = Math.max(0, Number(saved.away || 0));
  state.starters = Array.isArray(saved.starters) ? [...saved.starters] : [];
  state.bench = Array.isArray(saved.bench) ? [...saved.bench] : state.bench;
  state.onCourt = Array.isArray(saved.onCourt) ? [...saved.onCourt] : state.onCourt;
  state.stats = {
    ...state.stats,
    ...(saved.stats && typeof saved.stats === 'object' ? JSON.parse(JSON.stringify(saved.stats)) : {})
  };
  state.log = Array.isArray(saved.log) ? [...saved.log] : [];
  state.subs = Array.isArray(saved.subs) ? [...saved.subs] : [];
  state.opp = Array.isArray(saved.opp) ? JSON.parse(JSON.stringify(saved.opp)) : state.opp;
  state.pendingOut = saved.pendingOut ?? null;
  state.pendingIn = saved.pendingIn ?? null;
  state.subQueue = Array.isArray(saved.subQueue) ? [...saved.subQueue] : [];
  state.queueMode = Boolean(saved.queueMode);
  state.history = Array.isArray(saved.history) ? JSON.parse(JSON.stringify(saved.history)) : [];
  state.scoreLogIsComplete = saved.scoreLogIsComplete !== false;
  liveState.restoredLocalTrackerState = true;
  liveState.restoredLocalTrackerStateAt = persisted.savedAt || Date.now();
  return true;
}

function restoreLocalTrackerState() {
  const persisted = readPersistedLiveTrackerState(window.localStorage, currentTeamId, currentGameId);
  return applyPersistedLocalTrackerState(persisted);
}

function clearLocalTrackerState() {
  writePersistedLiveTrackerState(window.localStorage, currentTeamId, currentGameId, null);
  liveState.restoredLocalTrackerState = false;
  liveState.restoredLocalTrackerStateAt = null;
}

function persistPendingFinalization() {
  writePersistedLiveTrackerPendingFinish(window.localStorage, currentTeamId, currentGameId, liveState.pendingFinish);
}

function restorePendingFinalization() {
  pendingFinishSubmission = undefined;
  liveState.pendingFinish = readPersistedLiveTrackerPendingFinish(window.localStorage, currentTeamId, currentGameId);
  liveState.finishRetryAttempt = 0;
  renderFinishSummaryControls();
  if (liveState.pendingFinish && window.navigator?.onLine !== false) {
    schedulePendingFinalizationRetry({ resetBackoff: true });
  }
}

function queuePendingFinalization(finishPlan, error, submitted) {
  pendingFinishSubmission = submitted;
  liveState.pendingFinish = {
    version: 1,
    queuedAt: Date.now(),
    lastError: error?.message || '',
    finishPlan: {
      statsEpoch: finishPlan.statsEpoch,
      finalHome: finishPlan.finalHome,
      finalAway: finishPlan.finalAway,
      eventWrites: finishPlan.eventWrites,
      aggregatedStatsWrites: finishPlan.aggregatedStatsWrites,
      gameUpdate: finishPlan.gameUpdate,
      updateReportSummary: finishPlan.updateReportSummary
    }
  };
  liveState.finishRetryAttempt = 0;
  persistPendingFinalization();
  renderLiveSyncStatus();
  schedulePendingFinalizationRetry({ resetBackoff: true });
}

function clearPendingFinalization() {
  pendingFinishSubmission = undefined;
  liveState.pendingFinish = null;
  liveState.finishRetryAttempt = 0;
  if (liveState.finishRetryTimeout) {
    clearTimeout(liveState.finishRetryTimeout);
    liveState.finishRetryTimeout = null;
  }
  persistPendingFinalization();
  renderLiveSyncStatus();
}

let connectivityListenersBound = false;
let markedScoresInFlight = 0;

// Finish captures its own score and stat snapshots. Defer their debounces
// while it saves; if Finish fails, the live snapshots can still sync.
function deferMarkedSnapshot(reschedule) {
  if (!arrivalBoot) return false;
  if (isFinishing) return true;
  if (!finishSubmissionLock.active && !finishRetryInProgress) return false;
  reschedule();
  return true;
}

function scheduleScoreSync() {
  if (!markedPlayable()) return;
  if (!liveState.isLive || !currentTeamId || !currentGameId) return;
  if (liveState.scoreSyncTimeout) return;
  liveState.scoreSyncTimeout = setTimeout(async () => {
    if (!markedPlayable()) return;
    liveState.scoreSyncTimeout = null;
    if (deferMarkedSnapshot(scheduleScoreSync)) return;
    const homeScore = currentGame?.isHome === false && !currentGame?.sharedScheduleSourceTeamId ? state.away : state.home;
    const awayScore = currentGame?.isHome === false && !currentGame?.sharedScheduleSourceTeamId ? state.home : state.away;
    if (!markedScoresInFlight && !markedSnapshotRetry?.has('score') && homeScore === liveState.lastSyncedHome && awayScore === liveState.lastSyncedAway) return;
    if (arrivalBoot) markedScoresInFlight++;
    try {
      const scoreOrientation = currentGame?.sharedScheduleSourceTeamId ? 'team-opponent' : 'venue';
      const teamId = currentTeamId;
      const gameId = currentGameId;
      await writeLiveSnapshot('score', async () => {
        await updateGame(teamId, gameId, { homeScore, awayScore, scoreOrientation }, trackerGameWriteScope);
        if (!markedPlayable()) return;
        currentGame.scoreOrientation = scoreOrientation;
        liveState.lastSyncedHome = homeScore;
        liveState.lastSyncedAway = awayScore;
      });
    } catch (error) {
      console.warn('Failed to sync live scores:', error);
    } finally {
      if (arrivalBoot) markedScoresInFlight--;
    }
  }, 500);
}

function scheduleLiveHasData() {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId) return;
  if (currentGame?.liveHasData) return;
  if (liveSync.liveFlagTimeout) return;
  liveSync.liveFlagTimeout = setTimeout(async () => {
    if (!markedPlayable()) return;
    liveSync.liveFlagTimeout = null;
    try {
      const teamId = currentTeamId;
      const gameId = currentGameId;
      await writeLiveSnapshot('flag', async () => {
        await updateGame(teamId, gameId, { liveHasData: true }, trackerGameWriteScope);
        if (markedPlayable() && currentGame) currentGame.liveHasData = true;
      });
    } catch (error) {
      console.warn('Failed to mark live data flag:', error);
    }
  }, 500);
}

function schedulePlayerStatsSync(playerId) {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId) return;
  if (!playerId) return;
  if (liveSync.playerTimeouts.has(playerId)) return;
  const expectedEpoch = getLiveStatsEpoch(currentGame);
  const timeout = setTimeout(async () => {
    if (!markedPlayable()) return;
    liveSync.playerTimeouts.delete(playerId);
    if (expectedEpoch !== getLiveStatsEpoch(currentGame)) return;
    if (deferMarkedSnapshot(() => schedulePlayerStatsSync(playerId))) return;
    try {
      const player = roster.find(r => r.id === playerId);
      const statsObj = {};
      (currentConfig?.columns || []).forEach(col => {
        const key = col.toLowerCase();
        statsObj[key] = state.stats[playerId]?.[key] || 0;
      });
      statsObj.fouls = state.stats[playerId]?.fouls || 0;
      const { publicStats, privateStats } = splitPlayerStatsByVisibility(currentConfig || {}, statsObj);
      const statsRef = doc(db, `teams/${currentTeamId}/games/${currentGameId}/aggregatedStats`, playerId);
      const snapshot = { db, runTransaction: runTrackerTransaction, statsRef,
        gameRef: doc(db, `teams/${currentTeamId}/games/${currentGameId}`), expectedEpoch, payload: {
        playerName: player?.name || '',
        playerNumber: player?.num || '',
        stats: publicStats,
        timeMs: state.stats[playerId]?.time || 0
      }, privateRef: doc(db, `teams/${currentTeamId}/games/${currentGameId}/privatePlayerStats`, playerId),
      privatePayload: Object.keys(privateStats).length ? { stats: privateStats } : null };
      const key = 'player:' + playerId;
      const teamId = currentTeamId;
      const gameId = currentGameId;
      await writeLiveSnapshot(key, () => orderTrackerWrite(trackerGameWriteScope?.isCurrent, teamId, gameId,
        [key], () => persistLiveAggregateSnapshot(snapshot)));
    } catch (error) {
      console.warn('Failed to sync player stats:', error);
    }
  }, 500);
  liveSync.playerTimeouts.set(playerId, timeout);
}

function buildOpponentStatsSnapshot() {
  return buildOpponentStatsSnapshotFromEntries({
    opponentEntries: state.opp,
    columns: currentConfig?.columns || []
  });
}

function scheduleOpponentStatsSync() {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId) return;
  if (liveSync.opponentTimeout) return;
  liveSync.opponentTimeout = setTimeout(async () => {
    if (!markedPlayable()) return;
    liveSync.opponentTimeout = null;
    if (deferMarkedSnapshot(scheduleOpponentStatsSync)) return;
    try {
      const opponentStats = buildOpponentStatsSnapshot();
      await writeGameSnapshot('opponentStats', { opponentStats });
    } catch (error) {
      console.warn('Failed to sync opponent stats:', error);
    }
  }, 500);
}

const els = {
  scoreLine: q('#score-line'),
  periodChip: q('#period-chip'),
  clock: q('#clock-mobile'),
  fairness: q('#fairness-mobile'),
  liveSyncBanner: q('#live-sync-banner'),
  liveSyncStatusLabel: q('#live-sync-status-label'),
  liveSyncStatusDetail: q('#live-sync-status-detail'),
  liveSyncPendingPill: q('#live-sync-pending-pill'),
  videoTimestampStatus: q('#video-timestamp-status'),
  onCourtCount: q('#on-court-count-mobile'),
  startStop: q('#start-stop'),
  scoringLockedHint: q('#scoring-locked-hint'),
  undoMini: q('#undo-mini'),
  periodButtons: q('#period-buttons'),
  preTab: q('#pre-game-tab'),
  liveTab: q('#live-tab'),
  oppTab: q('#opponents-tab'),
  finTab: q('#finish-tab'),
  panelLineup: q('#panel-lineup'),
  panelLive: q('#panel-live'),
  panelOpp: q('#panel-opponents'),
  panelFin: q('#panel-finish'),
  starterHelper: q('#starter-helper'),
  lineupStarters: q('#lineup-starters'),
  lineupBench: q('#lineup-bench'),
  livePlayers: q('#live-players'),
  benchToggle: q('#toggle-bench-mobile'),
  benchGrid: q('#bench-mobile'),
  autoFill: q('#auto-fill-mobile'),
  subOpen: q('#sub-open'),
  fullLineSwap: q('#full-line-swap'),
  subModal: q('#sub-modal-mobile'),
  subClose: q('#close-sub-mobile'),
  subOut: q('#sub-out-mobile'),
  subIn: q('#sub-in-mobile'),
  subHint: q('#sub-hint-mobile'),
  subConfirm: q('#confirm-sub-mobile'),
  saveQueueLater: q('#save-queue-later'),
  queueList: q('#queue-list-mobile'),
  queueClear: q('#clear-queue-mobile'),
  queueDisplay: q('#queue-display'),
  queueCount: q('#queue-count'),
  queueQuickApply: q('#queue-quick-apply'),
  queueCountMain: q('#queue-count-main'),
  applyQueueNow: q('#apply-queue-now'),
  modeQuick: q('#mode-quick'),
  modeQueue: q('#mode-queue'),
  subModeTitle: q('#sub-mode-title'),
  oppTeamSection: q('#opp-team-section'),
  oppTeamSearch: q('#opp-team-search'),
  oppTeamResults: q('#opp-team-results'),
  oppTeamLinked: q('#opp-team-linked'),
  oppTeamName: q('#opp-team-name'),
  oppTeamPhoto: q('#opp-team-photo'),
  oppTeamClear: q('#opp-team-clear'),
  oppTeamSaveStatus: q('#opp-team-save-status'),
  oppRosterSection: q('#opp-roster-section'),
  oppRosterList: q('#opp-roster-list'),
  oppRosterAddSelected: q('#opp-roster-add-selected'),
  oppInput: q('#opp-input-mobile'),
  oppAdd: q('#opp-add-mobile'),
  oppCards: q('#opp-cards-mobile'),
  voiceNoteBtn: q('#voice-note-btn'),
  voiceNoteHint: q('#voice-note-hint'),
  liveNoteInput: q('#live-note-input'),
  liveNoteAdd: q('#live-note-add'),
  homeFinal: q('#home-final'),
  awayFinal: q('#away-final'),
  notesFinal: q('#notes-final'),
  updateReportSummary: q('#finish-update-report-summary'),
  finishSummaryStatus: q('#finish-summary-status'),
  finishPeriod: q('#finish-period'),
  finishClock: q('#finish-clock'),
  finishAI: q('#finish-ai'),
  finishEmail: q('#finish-email'),
  finishSave: q('#finish-save'),
  finishSendEmail: q('#finish-send-email'),
  aiSummaryOutput: q('#ai-summary-output'),
  aiSummaryText: q('#ai-summary-text'),
  closeAiSummary: q('#close-ai-summary'),
  emailOutput: q('#email-output'),
  emailText: q('#email-text'),
  closeEmail: q('#close-email'),
  copyEmail: q('#copy-email'),
  copyStatus: q('#copy-status'),
  finishTimeReport: q('#finish-time-report'),
  finishSubs: q('#finish-subs'),
  log: q('#log-mobile'),
  clearLog: q('#clear-log-mobile'),
  clearLineup: q('#clear-lineup-mobile'),
  chatToggle: q('#chat-toggle'),
  chatContent: q('#chat-content'),
  chatMessages: q('#chat-messages'),
  chatForm: q('#chat-form'),
  chatInput: q('#chat-input'),
  chatUnreadBadge: q('#chat-unread-badge'),
  chatViewerCount: q('#chat-viewer-count'),
  chatChevron: q('#chat-chevron'),
  viewerCount: q('#viewer-count')
};

function q(sel) { return document.querySelector(sel); }

async function safeGetDocs(ref, label = 'collection') {
  try {
    return await getDocs(ref);
  } catch (error) {
    console.warn(`Failed to read ${label}:`, error);
    return {
      docs: [],
      size: 0,
      forEach() {}
    };
  }
}

function setTab(tab) {
  if (tab !== 'live') {
    stopActiveVoiceRecognition();
  }
  els.panelLineup.classList.toggle('hidden', tab !== 'lineup');
  els.panelLive.classList.toggle('hidden', tab !== 'live');
  els.panelOpp.classList.toggle('hidden', tab !== 'opp');
  els.panelFin.classList.toggle('hidden', tab !== 'finish');

  if (tab === 'finish') {
    els.finishSendEmail.checked = false;
    renderFinish();
  }
}

function renderHeader() {
  els.scoreLine.textContent = `${state.home} — ${state.away}`;
  updateClockUI();
  renderLiveSyncStatus();
  persistLocalTrackerState();
}

function deriveLiveSyncStatus({
  isOnline = true,
  pendingCount = 0,
  retryAttempt = 0,
  isRetryScheduled = false,
  hasPendingFinalization = false,
  finishRetryAttempt = 0,
  isFinishRetryScheduled = false,
  hasRestoredLocalState = false
} = {}) {
  const normalizedPendingCount = Math.max(0, Number(pendingCount || 0));
  const pendingText = hasPendingFinalization
    ? (normalizedPendingCount > 0 ? `${normalizedPendingCount} event(s) + final` : 'Final pending')
    : (normalizedPendingCount > 0 ? `${normalizedPendingCount} pending` : '');

  if (!isOnline) {
    return {
      visible: true,
      tone: 'offline',
      label: hasPendingFinalization ? 'Offline finalization pending' : 'Offline tracking',
      detail: hasPendingFinalization
        ? 'Final score is saved locally and will sync after queued events reconnect.'
        : (normalizedPendingCount > 0
          ? 'Unsynced events are queued until connection returns.'
          : 'New live events will queue until connection returns.'),
      pendingText
    };
  }

  if (hasPendingFinalization) {
    return {
      visible: true,
      tone: 'warning',
      label: finishRetryAttempt > 0 ? 'Retrying finalization sync' : 'Finalization pending sync',
      detail: normalizedPendingCount > 0
        ? 'Queued live events will sync before the final score is finalized.'
        : (isFinishRetryScheduled ? 'Final score will retry in the background.' : 'Tap retry or wait for the next sync attempt.'),
      pendingText
    };
  }

  if (hasRestoredLocalState) {
    return {
      visible: true,
      tone: 'warning',
      label: 'Resumed saved tracker state',
      detail: normalizedPendingCount > 0
        ? 'Local score, clock, period, and undo history were restored. Queued events will sync in the background.'
        : 'Local score, clock, period, and undo history were restored on this device.',
      pendingText
    };
  }

  if (normalizedPendingCount > 0 || isRetryScheduled) {
    return {
      visible: true,
      tone: 'warning',
      label: retryAttempt > 0 ? 'Retrying live sync' : 'Syncing queued events',
      detail: normalizedPendingCount > 0
        ? 'Queued live events will continue syncing in the background.'
        : 'Waiting for the next retry window.',
      pendingText
    };
  }

  return {
    visible: false,
    tone: 'warning',
    label: '',
    detail: '',
    pendingText: ''
  };
}

function renderLiveSyncStatus() {
  if (!els.liveSyncBanner || !els.liveSyncStatusLabel || !els.liveSyncStatusDetail || !els.liveSyncPendingPill) return;

  const status = deriveLiveSyncStatus({
    isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    pendingCount: liveState.eventQueue.length,
    retryAttempt: liveState.retryAttempt,
    isRetryScheduled: Boolean(liveState.retryTimeout),
    hasPendingFinalization: Boolean(liveState.pendingFinish),
    finishRetryAttempt: liveState.finishRetryAttempt,
    isFinishRetryScheduled: Boolean(liveState.finishRetryTimeout),
    hasRestoredLocalState: Boolean(liveState.restoredLocalTrackerState)
  });
  renderFinishSyncControls();

  els.liveSyncBanner.classList.remove('hidden', 'sync-status--offline', 'sync-status--warning');
  els.liveSyncPendingPill.classList.remove('hidden', 'sync-pill--offline', 'sync-pill--warning');

  if (!status.visible) {
    els.liveSyncBanner.classList.add('hidden');
    els.liveSyncPendingPill.classList.add('hidden');
    return;
  }

  els.liveSyncBanner.classList.add(status.tone === 'offline' ? 'sync-status--offline' : 'sync-status--warning');
  els.liveSyncStatusLabel.textContent = status.label;
  els.liveSyncStatusDetail.textContent = status.detail;

  if (status.pendingText) {
    els.liveSyncPendingPill.textContent = status.pendingText;
    els.liveSyncPendingPill.classList.add(status.tone === 'offline' ? 'sync-pill--offline' : 'sync-pill--warning');
  } else {
    els.liveSyncPendingPill.classList.add('hidden');
  }
}

function renderVideoTimestampStatus() {
  if (!els.videoTimestampStatus) return;

  const hasStream = hasConfiguredLiveStream(currentTeam, currentGame);
  els.videoTimestampStatus.classList.remove('border-emerald-200', 'bg-emerald-50', 'text-emerald-700', 'border-amber-200', 'bg-amber-50', 'text-amber-700', 'border-slate/10', 'bg-white', 'text-slate-600');

  if (!hasStream) {
    els.videoTimestampStatus.textContent = 'Video timestamps unavailable: no stream configured.';
    els.videoTimestampStatus.classList.add('border-slate/10', 'bg-white', 'text-slate-600');
    return;
  }

  const timestampMs = buildVideoTimestampMetadata({
    team: currentTeam,
    game: currentGame,
    gameClockMs: state.clock,
    isScoringEvent: true
  }).streamRelativeTimestampMs;
  if (liveState.isLive && Number.isFinite(timestampMs)) {
    els.videoTimestampStatus.textContent = 'Video timestamps active for scoring events.';
    els.videoTimestampStatus.classList.add('border-emerald-200', 'bg-emerald-50', 'text-emerald-700');
    return;
  }

  els.videoTimestampStatus.textContent = liveState.isLive
    ? 'Video timestamps unavailable: stream start or offset missing.'
    : 'Video timestamps ready when live scoring starts.';
  els.videoTimestampStatus.classList.add('border-amber-200', 'bg-amber-50', 'text-amber-700');
}

let finishSummaryDraft;
if (!arrivalBoot) finishSummaryDraft = createFinishSummaryDraft(els.notesFinal, els.updateReportSummary);

function renderFinishSummaryControls() {
  const queued = Boolean(liveState.pendingFinish);
  const disabled = queued || finishSubmissionLock.active || isFinishing;
  els.notesFinal.disabled = disabled;
  els.updateReportSummary.disabled = disabled;
  els.finishAI.disabled = disabled;
  els.finishSummaryStatus.textContent = queued ? 'Retry uses the saved finish.' : '';
}

function resetFinishSummary() {
  finishSummaryDraft.reset();
  els.aiSummaryText.textContent = '';
  els.aiSummaryOutput.classList.add('hidden');
}

function renderFinishSyncControls() {
  renderFinishSummaryControls();
  if (!els.finishSave || isFinishing) return;
  if (liveState.pendingFinish) {
    els.finishSave.textContent = 'Retry Finalization Sync';
    els.finishSave.disabled = finishSubmissionLock.active || finishRetryInProgress;
    return;
  }
  if (!finishSubmissionLock.active && els.finishSave.textContent !== 'Save & Complete') {
    els.finishSave.textContent = 'Save & Complete';
    els.finishSave.disabled = false;
  }
}

function refreshConnectivity() {
  if (markedPlayable()) renderLiveSyncStatus();
}

function bindConnectivityListeners() {
  if (connectivityListenersBound || typeof window === 'undefined') return;
  connectivityListenersBound = true;
  window.addEventListener('online', refreshConnectivity);
  window.addEventListener('offline', refreshConnectivity);
}

function updateClockUI() {
  els.periodChip.textContent = `${state.period} · ${formatClock(state.clock)}`;
  els.clock.textContent = formatClock(state.clock);
}

function renderLineup() {
  els.onCourtCount.textContent = `${state.onCourt.length}/5`;
  els.lineupStarters.innerHTML = state.onCourt.map(id => playerChip(id, true)).join('');
  const bench = state.bench.map(id => playerChip(id, false)).join('');
  els.lineupBench.innerHTML = bench || '<div class="col-span-5 text-[10px] text-slate-500">No bench set</div>';
}

function getInitials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function avatarHtml(player, sizeClass = 'h-5 w-5', textClass = 'text-[9px]') {
  if (!player) return '';
  const url = player.photoUrl;
  if (url) {
    return `<img src="${escapeHtml(url)}" alt="${escapeHtml(player.name || '')}" class="${sizeClass} rounded-full object-cover border border-white/30">`;
  }
  const initials = getInitials(player.name || '');
  return `<div class="${sizeClass} rounded-full bg-slate text-white flex items-center justify-center ${textClass} font-semibold border border-white/30">${escapeHtml(initials || '#')}</div>`;
}

function playerChip(id, active) {
  const p = roster.find(r => r.id === id);
  const cls = active ? 'bg-teal text-ink' : 'bg-white';
  return `<button class="pill px-2 py-1.5 border border-slate/10 ${cls}" data-player="${escapeHtml(id)}" data-active="${active}">
    <div class="flex flex-col items-center gap-0.5 leading-none">
      ${avatarHtml(p, 'h-6 w-6', 'text-[10px]')}
      <span class="text-[10px] font-bold">#${escapeHtml(p?.num || '')}</span>
    </div>
  </button>`;
}

function renderLive() {
  const hasStarters = state.onCourt.length > 0;
  if (els.starterHelper) {
    els.starterHelper.classList.toggle('hidden', hasStarters);
  }
  els.livePlayers.innerHTML = state.onCourt.map(id => liveCard(id)).join('') || '<div class="col-span-2 text-xs text-slate-500 text-center py-4">Add starters to begin</div>';
  renderBench(!hasStarters);
}

const liveStatButtonKey = column => column.toUpperCase().toLowerCase();

function liveCard(id) {
  const p = roster.find(r => r.id === id);
  const s = state.stats[id];
  const cols = (currentConfig?.columns || []).map(c => c.toUpperCase());
  const row1Cols = cols.slice(0, 3);
  const row2Cols = cols.slice(3, 6);
  const row1Pills = row1Cols.map(col => statPill(col, s[col.toLowerCase()] || 0)).join('');
  const row2Pills = row2Cols.map(col => statPill(col, s[col.toLowerCase()] || 0)).join('');

  // Foul pill with warning colors
  const fouls = s.fouls || 0;
  const foulBgClass = fouls >= 5 ? 'bg-red-600 text-white' : fouls >= 4 ? 'bg-amber-500 text-white' : 'bg-sand';
  const foulWarning = fouls >= 5 ? ' FOULED OUT!' : fouls >= 4 ? ' ⚠️' : '';
  const foulPill = `<div class="${foulBgClass} rounded-lg py-1">FLS <span class="font-display text-sm">${fouls}${foulWarning}</span></div>`;

  const btnHtml = (currentConfig?.columns || []).map(column => {
    const col = column.toUpperCase();
    const key = liveStatButtonKey(column);
    if (isPointsColumn(col)) {
      return `${statBtn(id, key, 2, '+2')} ${statBtn(id, key, 3, '+3')} ${statBtn(id, key, 1, '+1')}`;
    }
    return statBtn(id, key, 1, col);
  }).join(' ');

  return `
    <div class="border border-slate/10 rounded-xl p-2 bg-white space-y-1">
      <div class="flex justify-between items-center">
        <div class="flex items-center gap-1 min-w-0">
          ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
          <div class="text-xs font-semibold truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</div>
        </div>
        <div class="text-[10px] text-slate-500" data-player-time="${escapeHtml(id)}">${formatClock(s.time)}</div>
      </div>
      <div class="grid grid-cols-3 gap-1 text-[10px] text-center">
        ${row1Pills}
      </div>
      <div class="grid grid-cols-3 gap-1 text-[10px] text-center">
        ${row2Pills}
      </div>
      <div class="grid grid-cols-3 gap-1 text-[10px] text-center">
        ${foulPill}
      </div>
      <div class="grid grid-cols-3 gap-1 text-[11px] font-semibold">
        ${btnHtml} ${statBtn(id, 'fouls', 1, 'FLS')}
      </div>
    </div>`;
}

function statPill(label, val) {
  return `<div class="bg-sand rounded-lg py-1">${escapeHtml(label)} <span class="font-display text-sm">${val}</span></div>`;
}

function updateScoringAvailability() {
  els.scoringLockedHint?.classList.toggle('hidden', state.clockStarted);
  for (const panel of [els.livePlayers, els.oppCards]) {
    panel?.querySelectorAll('button.stat-btn').forEach(button => {
      button.disabled = !state.clockStarted;
    });
  }
}

function statBtn(id, key, delta, label) {
  return `<button class="stat-btn bg-slate text-white rounded-lg py-1" data-stat="${escapeHtml(key)}" data-delta="${delta}" data-player="${escapeHtml(id)}"${state.clockStarted ? '' : ' disabled'}>${escapeHtml(label)}</button>`;
}

function renderBench(forceShow = false) {
  els.benchGrid.innerHTML = state.bench.map(id => {
    const p = roster.find(r => r.id === id);
    return `<button class="text-xs px-2 py-2 border border-slate/10 rounded-lg bg-white flex items-center gap-2" data-bench="${escapeHtml(id)}">
      ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
      <span class="truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</span>
    </button>`;
  }).join('') || '<div class="col-span-2 text-xs text-slate-500 text-center py-2">No bench</div>';
  if (forceShow) {
    els.benchGrid.classList.remove('hidden');
    els.benchToggle.textContent = 'Hide bench';
  }
}

function renderOpponents() {
  els.oppCards.innerHTML = state.opp.map((o, idx) => {
    const s = o.stats;
    const cols = (currentConfig?.columns || []).map(c => c.toUpperCase());
    const quickCols = cols.slice(0, 2);
    const quickLine = quickCols.map(col => `${escapeHtml(col)} ${s[col.toLowerCase()] || 0}`).join(' · ');

    // Add fouls to quick stats display
    const fouls = s.fouls || 0;
    const foulBgClass = fouls >= 5 ? 'bg-red-600 text-white' : fouls >= 4 ? 'bg-amber-500 text-white' : '';
    const foulWarning = fouls >= 5 ? ' FOULED OUT!' : fouls >= 4 ? ' ⚠️' : '';
    const foulDisplay = foulBgClass ? `<span class="${foulBgClass} px-1 rounded">FLS ${fouls}${foulWarning}</span>` : `FLS ${fouls}`;
    const quickLineWithFouls = quickLine ? `${quickLine} · ${foulDisplay}` : foulDisplay;

    const oppBtns = (currentConfig?.columns || []).map(column => {
      const col = column.toUpperCase();
      const key = liveStatButtonKey(column);
      if (isPointsColumn(col)) {
        return `${oppBtn(o.id, key, 2, '+2')} ${oppBtn(o.id, key, 3, '+3')} ${oppBtn(o.id, key, 1, '+1')}`;
      }
      return oppBtn(o.id, key, 1, col);
    }).join(' ');

    return `
      <div class="border border-slate/10 rounded-xl p-2 bg-white space-y-1">
        <div class="flex items-center gap-2 min-w-0">
          ${o.photoUrl || o.name ? avatarHtml({ name: o.name, photoUrl: o.photoUrl }, 'h-6 w-6', 'text-[10px]') : ''}
          ${o.number ? `<span class="text-[10px] font-bold text-slate-500 shrink-0">#${escapeHtml(o.number)}</span>` : ''}
          <input data-opp-edit="${escapeHtml(o.id)}" value="${escapeHtml(o.name)}" class="flex-1 min-w-0 text-xs px-2 py-1 rounded border border-slate/10 font-semibold" placeholder="Player name">
        </div>
        <div class="text-[11px] text-slate-500">${quickLineWithFouls || 'No stats yet'}</div>
        <div class="grid grid-cols-3 gap-1 text-[11px] font-semibold">
          ${oppBtns} ${oppBtn(o.id, 'fouls', 1, 'FLS')} <button data-opp-del="${escapeHtml(o.id)}" class="text-[11px] text-red-600">Remove</button>
        </div>
      </div>
    `;
  }).join('') || '<div class="text-xs text-slate-500 text-center py-4">Add opponent players</div>';

  els.oppCards.querySelectorAll('[data-opp-edit]').forEach(inp => {
    const syncOpponentName = () => {
      const target = state.opp.find(o => o.id === inp.dataset.oppEdit);
      if (target) target.name = inp.value.trim() || target.name;
      scheduleOpponentStatsSync();
      scheduleLiveHasData();
    };
    inp.addEventListener('input', syncOpponentName);
    inp.addEventListener('change', syncOpponentName);
  });
  els.oppCards.querySelectorAll('[data-opp-del]').forEach(btn => {
    btn.addEventListener('click', () => {
      removeOpponentEntry(btn.dataset.oppDel);
    });
  });
  els.oppCards.querySelectorAll('[data-opp-stat]').forEach(btn => {
    btn.addEventListener('click', () => {
      const { opp, stat, delta } = btn.dataset;
      addOppStat(opp, stat, Number(delta));
    });
  });
  updateOpponentLinkVisibility();
}

function updateSubtitle() {
  const subtitle = document.getElementById('game-subtitle');
  if (subtitle) {
    subtitle.textContent = `${currentTeam?.name || 'Team'} vs. ${currentGame?.opponent || (arrivalBoot && currentGame?.opponentTeamName) || 'Opponent'}`;
  }
}

function updateOpponentLinkVisibility() {
  if (!els.oppTeamSection) return;
  els.oppTeamSection.classList.remove('hidden');
}

function getOpponentRecordedPoints(opp) {
  if (!opp?.stats) return 0;
  return Object.entries(opp.stats).reduce((total, [key, value]) => {
    if (!isPointsColumn(key)) return total;
    return total + Number(value || 0);
  }, 0);
}

function removeOpponentEntry(opponentId) {
  const opp = state.opp.find(entry => entry.id === opponentId);
  if (!opp) return;

  saveHistory(`Remove opponent ${opp.name || opp.number || 'player'}`);

  const awayBefore = state.away;
  state.opp = state.opp.filter(entry => entry.id !== opponentId);
  state.away = safeDecrement(state.away, getOpponentRecordedPoints(opp));
  state.log = state.log.filter(entry => entry?.undoData?.playerId !== opponentId || !entry.undoData?.isOpponent);

  persistLocalTrackerState();
  if (state.away !== awayBefore) {
    scheduleScoreSync();
  }
  scheduleOpponentStatsSync();
  scheduleLiveHasData();
  renderHeader();
  renderOpponents();
  renderLog();
}

async function ensureTeamsCache() {
  if (!markedPlayable()) return;
  if (allTeamsCache) return;
  const teams = await getTeams();
  if (!markedPlayable()) return;
  allTeamsCache = (teams || []).filter(team => team.id !== currentTeamId);
}

function renderOpponentTeamResults(matches) {
  if (!els.oppTeamResults) return;
  if (!matches.length) {
    els.oppTeamResults.innerHTML = `<div class="px-3 py-2 text-slate-500">No teams found. Keep typing.</div>`;
  } else {
    els.oppTeamResults.innerHTML = matches.map(team => `
      <button class="w-full text-left px-3 py-2 hover:bg-sand/60 flex items-center gap-2" data-opp-team="${team.id}">
        ${team.photoUrl ? `<img src="${escapeHtml(team.photoUrl)}" class="w-6 h-6 rounded-full object-cover" alt="">`
          : `<div class="w-6 h-6 rounded-full bg-slate/10 text-slate-600 text-[10px] flex items-center justify-center font-semibold">${escapeHtml((team.name || '?')[0])}</div>`}
        <div>
          <div class="font-semibold text-slate-700">${escapeHtml(team.name || 'Unnamed Team')}</div>
          <div class="text-[10px] text-slate-500">${escapeHtml(team.sport || 'Sport not set')}</div>
        </div>
      </button>
    `).join('');
  }
  els.oppTeamResults.classList.remove('hidden');
  els.oppTeamResults.querySelectorAll('[data-opp-team]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const team = matches.find(t => t.id === btn.dataset.oppTeam);
      if (team) {
        await setLinkedOpponentTeam(team);
        if (!arrivalBoot) els.oppTeamResults.classList.add('hidden');
      }
    });
  });
}

let opponentSelectionRevision = 0;
let opponentSelectionSaving = false;

async function confirmMarkedOpponentEdit(patch, linking) {
  if (opponentSelectionSaving) return false;
  const revision = opponentSelectionRevision;
  const isCurrent = () => markedPlayable() && revision === opponentSelectionRevision;
  opponentSelectionSaving = true;
  els.oppTeamResults.classList.add('hidden');
  els.oppTeamSearch.disabled = els.oppTeamClear.disabled = true;
  els.oppTeamSaveStatus.textContent = 'Saving opponent change…';
  try {
    await updateGame(currentTeamId, currentGameId, patch, trackerGameWriteScope);
    if (!isCurrent()) return false;
    els.oppTeamSaveStatus.textContent = '';
    return true;
  } catch {
    if (isCurrent()) {
      els.oppTeamSaveStatus.textContent = linking
        ? 'Could not link the opponent. Search and select a team to try again.'
        : 'Could not clear the opponent. Select Clear to try again.';
    }
    return false;
  } finally {
    if (isCurrent()) {
      opponentSelectionSaving = false;
      els.oppTeamSearch.disabled = els.oppTeamClear.disabled = false;
    }
  }
}

async function setLinkedOpponentTeam(team) {
  if (!markedPlayable()) return;
  // Treat the transaction as the confirmation boundary on marked pages.
  // Do not queue an explicit link edit for reconnect, including denials.
  if (!arrivalBoot) opponentTeam = team || null;
  if (!currentGame) return;
  const name = team?.name || currentGame.opponent;
  const patch = team ? {
    opponent: name || 'Opponent',
    opponentTeamId: team.id,
    opponentTeamName: name,
    opponentTeamPhoto: team.photoUrl || null
  } : {
    opponentTeamId: null,
    opponentTeamName: null,
    opponentTeamPhoto: null
  };
  if (arrivalBoot) {
    if (!await confirmMarkedOpponentEdit(patch, !!team) || !markedPlayable()) return;
    ++opponentSelectionRevision;
    opponentTeam = team || null;
    opponentRoster = [];
    opponentRosterSelected = new Set();
  }
  if (opponentTeam) {
    Object.assign(currentGame, { ...patch, opponent: name });
    updateSubtitle();
    if (els.oppTeamName) els.oppTeamName.textContent = opponentTeam.name || 'Opponent';
    if (els.oppTeamPhoto) {
      if (opponentTeam.photoUrl) {
        els.oppTeamPhoto.src = opponentTeam.photoUrl;
        els.oppTeamPhoto.classList.remove('hidden');
      } else {
        els.oppTeamPhoto.classList.add('hidden');
      }
    }
    if (els.oppTeamLinked) els.oppTeamLinked.classList.remove('hidden');
    if (arrivalBoot) renderOpponentRoster();
    else await updateGame(currentTeamId, currentGameId, patch, trackerGameWriteScope);
    await loadOpponentRoster(team.id);
  } else {
    if (arrivalBoot) {
      Object.assign(currentGame, patch);
      clearLinkedOpponentTeam();
    }
    if (els.oppTeamLinked) els.oppTeamLinked.classList.add('hidden');
    if (els.oppTeamPhoto) els.oppTeamPhoto.classList.add('hidden');
    opponentRoster = [];
    opponentRosterSelected = new Set();
    renderOpponentRoster();
    if (!arrivalBoot) await updateGame(currentTeamId, currentGameId, patch, trackerGameWriteScope);
  }
}

function clearLinkedOpponentTeam() {
  opponentTeam = null;
  if (els.oppTeamName) els.oppTeamName.textContent = '';
  if (els.oppTeamPhoto) els.oppTeamPhoto.classList.add('hidden');
  if (els.oppTeamLinked) els.oppTeamLinked.classList.add('hidden');
}

async function loadOpponentRoster(teamId) {
  const revision = opponentSelectionRevision;
  const isCurrent = () => markedPlayable() && (!arrivalBoot || revision === opponentSelectionRevision);
  if (!isCurrent()) return;
  try {
    const oppPlayers = await getPlayers(teamId);
    if (!isCurrent()) return;
    opponentRoster = oppPlayers.map(p => ({
      id: p.id,
      name: p.name || '',
      number: p.number || p.num || '',
      photoUrl: p.photoUrl || p.photo || ''
    }));
    opponentRosterSelected = new Set(opponentRoster.map(p => p.id));
    const canAutoPopulate = state.opp.every(o => {
      const hasName = (o.name || '').trim().length > 0;
      const hasNumber = (o.number || '').trim().length > 0;
      const hasStats = o.stats && Object.values(o.stats).some(val => val > 0);
      return !hasName && !hasNumber && !hasStats;
    });
    if (canAutoPopulate) {
      state.opp = opponentRoster.map(player => ({
        id: player.id,
        playerId: player.id,
        name: player.name || '',
        number: player.number || '',
        photoUrl: player.photoUrl || '',
        stats: statDefaults(currentConfig.columns)
      }));
      renderOpponents();
    }
    renderOpponentRoster();
  } catch (e) {
    if (!isCurrent()) return;
    console.warn('Failed to load opponent roster:', e);
    opponentRoster = [];
    opponentRosterSelected = new Set();
    renderOpponentRoster();
  }
}

function renderOpponentRoster() {
  if (!els.oppRosterSection || !els.oppRosterList) return;
  const hasOppPlayers = state.opp.some(o => {
    const hasName = (o.name || '').trim().length > 0;
    const hasNumber = (o.number || '').trim().length > 0;
    const hasStats = o.stats && Object.values(o.stats).some(val => val > 0);
    return hasName || hasNumber || hasStats;
  });
  if (!opponentTeam || opponentRoster.length === 0 || hasOppPlayers) {
    els.oppRosterSection.classList.add('hidden');
    els.oppRosterList.innerHTML = '';
    return;
  }
  els.oppRosterSection.classList.remove('hidden');
  els.oppRosterList.innerHTML = opponentRoster.map(player => `
    <label class="flex items-center gap-2 border border-slate/10 rounded-lg px-2 py-1 bg-sand/40">
      <input type="checkbox" class="rounded text-red-600" data-opp-roster="${escapeHtml(player.id)}" ${opponentRosterSelected.has(player.id) ? 'checked' : ''}>
      ${avatarHtml(player, 'h-5 w-5', 'text-[9px]')}
      ${player.number ? `<span class="text-[10px] font-semibold text-slate-500">#${escapeHtml(player.number)}</span>` : ''}
      <span class="text-[10px] text-slate-700 truncate">${escapeHtml(player.name || 'Player')}</span>
    </label>
  `).join('');

  els.oppRosterList.querySelectorAll('[data-opp-roster]').forEach(input => {
    input.addEventListener('change', () => {
      const id = input.dataset.oppRoster;
      if (input.checked) {
        opponentRosterSelected.add(id);
      } else {
        opponentRosterSelected.delete(id);
      }
    });
  });
}

function addSelectedOpponentRoster() {
  if (!opponentRoster.length) return;
  const selectedIds = Array.from(opponentRosterSelected);
  if (!selectedIds.length) return;
  selectedIds.forEach(id => {
    const player = opponentRoster.find(p => p.id === id);
    if (!player) return;
    const existing = state.opp.find(o => o.id === player.id);
    if (existing) {
      existing.name = existing.name || player.name;
      existing.number = existing.number || player.number;
      existing.photoUrl = existing.photoUrl || player.photoUrl;
      existing.playerId = existing.playerId || player.id;
      return;
    }
    state.opp.push({
      id: player.id,
      playerId: player.id,
      name: player.name || '',
      number: player.number || '',
      photoUrl: player.photoUrl || '',
      stats: statDefaults(currentConfig.columns)
    });
  });
  scheduleOpponentStatsSync();
  scheduleLiveHasData();
  renderOpponents();
}

function oppBtn(id, key, delta, label) {
  return `<button class="stat-btn bg-red-600 text-white rounded-lg py-1" data-opp="${escapeHtml(id)}" data-opp-stat data-stat="${escapeHtml(key)}" data-delta="${delta}"${state.clockStarted ? '' : ' disabled'}>${escapeHtml(label)}</button>`;
}

function renderFairness() {
  const times = state.onCourt.map(id => state.stats[id].time);
  if (!times.length || !state.clock) {
    els.fairness.textContent = 'Needs data';
    els.fairness.className = 'pill px-2 py-1 bg-white/10 text-white font-semibold text-xs';
    return;
  }
  const max = Math.max(...times);
  const min = Math.min(...times);
  const spread = max ? (max - min) / max : 0;
  const balanced = spread <= 0.35;
  els.fairness.textContent = balanced ? 'Balanced' : 'Spread wide';
  els.fairness.className = `pill px-2 py-1 font-semibold text-xs ${balanced ? 'bg-white text-ink' : 'bg-accent text-ink'}`;
}

function renderLog() {
  els.log.innerHTML = state.log.slice(0, 40).map((ev, idx) => `
    <div class="flex justify-between items-center border rounded-lg p-2 ${ev.undoData?.isOpponent ? 'border-red-200 bg-red-50/40' : 'border-slate/10 bg-white'}">
      <div class="flex-1">
        <p class="text-xs font-semibold ${ev.undoData?.isOpponent ? 'text-red-700' : 'text-slate-800'}">${escapeHtml(ev.text)}</p>
        <p class="text-[10px] text-slate-500">${escapeHtml(ev.period)} · ${escapeHtml(ev.clock)}</p>
      </div>
      <div class="flex items-center gap-2">
        <span class="text-[10px] text-slate-400">${new Date(ev.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        <button class="w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate/10 text-slate-400 hover:text-slate-700 transition text-sm" data-remove-log="${idx}" title="Remove event">✕</button>
      </div>
    </div>
  `).join('') || '<div class="text-xs text-slate-500 text-center py-4">No events yet</div>';

  // Add event listeners for remove buttons
  els.log.querySelectorAll('button[data-remove-log]').forEach(btn => {
    btn.addEventListener('click', () => {
      const index = Number(btn.dataset.removeLog);
      if (!isNaN(index)) {
        const logEntry = state.log[index];

        // Reverse the stat change if undoData exists
        let scoreChanged = false;
        if (logEntry && logEntry.undoData) {
          const { type, playerId, statKey, value, isOpponent } = logEntry.undoData;

          if (type === 'stat') {
            if (isOpponent) {
              // Reverse opponent stat
              const opp = state.opp.find(o => o.id === playerId);
              if (opp && opp.stats && opp.stats[statKey] !== undefined) {
                opp.stats[statKey] = safeDecrement(opp.stats[statKey], value);
                if (isPointsColumn(statKey)) {
                  state.away = safeDecrement(state.away, value);
                  scoreChanged = true;
                }
              }
            } else {
              // Reverse team player stat
              if (state.stats[playerId] && state.stats[playerId][statKey] !== undefined) {
                state.stats[playerId][statKey] = safeDecrement(state.stats[playerId][statKey], value);
                if (isPointsColumn(statKey)) {
                  state.home = safeDecrement(state.home, value);
                  scoreChanged = true;
                }
              }
            }
          }
        }

        // Remove the log entry
        state.log.splice(index, 1);
        persistLocalTrackerState();

        // Re-render everything to reflect the changes
        renderAll();
        if (scoreChanged) scheduleScoreSync();
        if (logEntry?.undoData?.type === 'stat') {
          if (logEntry.undoData.isOpponent) {
            scheduleOpponentStatsSync();
          } else {
            schedulePlayerStatsSync(logEntry.undoData.playerId);
          }
          scheduleLiveHasData();
        }

        if (liveState.isLive) {
          const removeText = logEntry?.text ? `Removed: ${logEntry.text}` : 'Removed event';
          broadcastEvent(baseLiveEvent({
            type: 'log_remove',
            description: removeText
          }));
          if (logEntry?.undoData?.type === 'stat') {
            broadcastEvent(buildStatEvent({
              ...logEntry.undoData,
              value: -(logEntry.undoData.value || 0)
            }, `REMOVE ${logEntry.text || 'stat'}`));
          }
        }
      }
    });
  });
}

function saveHistory(action) {
  // Deep clone current state for undo
  const snapshot = {
    action,
    period: state.period,
    clock: state.clock,
    home: state.home,
    away: state.away,
    onCourt: [...state.onCourt],
    bench: [...state.bench],
    stats: JSON.parse(JSON.stringify(state.stats)),
    log: [...state.log],
    subs: [...state.subs],
    opp: JSON.parse(JSON.stringify(state.opp)),
    scoreLogIsComplete: state.scoreLogIsComplete
  };
  state.history.push(snapshot);
  // Keep only last 50 actions
  if (state.history.length > 50) state.history.shift();
  persistLocalTrackerState();
}

function undo() {
  if (!state.history.length) {
    addLog('Nothing to undo');
    return;
  }
  const lastLog = state.log[0];
  const prev = state.history.pop();
  state.period = prev.period;
  state.clock = prev.clock;
  state.home = prev.home;
  state.away = prev.away;
  state.onCourt = prev.onCourt;
  state.bench = prev.bench;
  state.stats = prev.stats;
  state.log = prev.log;
  state.subs = Array.isArray(prev.subs) ? prev.subs : [];
  state.opp = prev.opp;
  state.scoreLogIsComplete = prev.scoreLogIsComplete !== false;
  renderAll();
  addLog(`Undid: ${prev.action}`);
  if (lastLog?.undoData?.type === 'stat' && isPointsColumn(lastLog.undoData.statKey)) {
    scheduleScoreSync();
  }
  if (lastLog?.undoData?.type === 'stat') {
    if (lastLog.undoData.isOpponent) {
      scheduleOpponentStatsSync();
    } else {
      schedulePlayerStatsSync(lastLog.undoData.playerId);
    }
    scheduleLiveHasData();
  }
  persistLocalTrackerState();

  if (liveState.isLive) {
    const undoText = lastLog?.text ? `Undo: ${lastLog.text}` : `Undo: ${prev.action}`;
    broadcastEvent(baseLiveEvent({
      type: 'undo',
      description: undoText
    }));

    if (lastLog?.undoData?.type === 'stat') {
      broadcastEvent(buildStatEvent({
        ...lastLog.undoData,
        value: -(lastLog.undoData.value || 0)
      }, `UNDO ${lastLog.text}`));
    }
  }
}

async function syncClockToGameDoc() {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId) return;

  const updates = {
    liveClockMs: state.clock,
    liveClockRunning: state.running,
    liveClockPeriod: state.period,
    liveClockUpdatedAt: Date.now()
  };

  try {
    await writeGameSnapshot('clock', updates);
  } catch (error) {
    console.warn('Failed to sync live clock to game doc:', error);
  }
}

function renderAll() {
  renderHeader();
  renderLineup();
  renderLive();
  renderOpponents();
  renderLog();
  renderFairness();
}

function safeDecrement(currentValue, delta) {
  const base = Number(currentValue || 0);
  const change = Number(delta || 0);
  return Math.max(0, base - change);
}

function addLog(text, undoData = null) {
  state.log.unshift({ text, ts: Date.now(), period: state.period, clock: formatClock(state.clock), undoData });
  renderLog();
  persistLocalTrackerState();
}

function setVoiceNoteButtonLabel(isListening) {
  if (!els.voiceNoteBtn) return;
  els.voiceNoteBtn.textContent = isListening ? 'Stop voice note' : 'Start voice note';
}

function setVoiceNoteHint(isListening) {
  if (!els.voiceNoteHint) return;
  els.voiceNoteHint.textContent = isListening
    ? 'Recording... tap Stop voice note when finished.'
    : 'Tap Start voice note, speak, then tap Stop voice note.';
}

function stopActiveVoiceRecognition() {
  const recognition = state.activeVoiceRecognition;
  if (arrivalBoot && recognition) {
    state.activeVoiceRecognition = null;
    recognition.onresult = recognition.onerror = recognition.onend = null;
  }
  if (recognition && state.voiceListening) {
    try { recognition.stop(); } catch (_) {}
  }
  state.voiceListening = false;
  state.activeVoiceRecognition = null;
  setVoiceNoteButtonLabel(false);
  setVoiceNoteHint(false);
}

function appendGameNote(text, type = 'text') {
  const clean = normalizeGameNoteText(text);
  if (!clean) return false;
  if (els.notesFinal) {
    finishSummaryDraft.setAutomatic(appendGameSummaryLine(els.notesFinal.value, clean));
  }
  const logText = buildGameNoteLogText(clean, type);
  if (logText) {
    addLog(logText);
    if (liveState.isLive) {
      broadcastEvent(baseLiveEvent({
        type: 'note',
        description: logText,
        note: clean,
        noteType: type
      }));
    }
  }
  return true;
}

function addManualGameNote() {
  if (!els.liveNoteInput) return;
  const text = normalizeGameNoteText(els.liveNoteInput.value);
  if (!text) return;
  if (appendGameNote(text, 'text')) {
    els.liveNoteInput.value = '';
  }
}

function startVoiceNote() {
  if (!markedPlayable()) return;
  if (!isVoiceRecognitionSupported(window)) {
    addLog('Voice notes not supported in this browser');
    return;
  }

  if (state.voiceListening && state.activeVoiceRecognition) {
    try {
      state.activeVoiceRecognition.stop();
    } catch (err) {
      console.warn('Voice stop failed:', err);
    }
    return;
  }

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognition = new SR();
  state.activeVoiceRecognition = recognition;
  state.voiceListening = true;
  recognition.lang = 'en-US';
  recognition.interimResults = false;
  recognition.continuous = false;

  setVoiceNoteButtonLabel(true);
  setVoiceNoteHint(true);

  const isCurrent = () => markedPlayable() && (!arrivalBoot || state.activeVoiceRecognition === recognition);
  recognition.onresult = (e) => {
    if (!isCurrent()) return;
    const transcript = e.results?.[0]?.[0]?.transcript || '';
    if (!appendGameNote(transcript, 'voice')) {
      addLog('No speech detected');
    }
  };
  recognition.onerror = (event) => {
    if (!isCurrent()) return;
    console.warn('Voice recognition error:', event);
    if (event?.error !== 'no-speech' && event?.error !== 'aborted') {
      addLog('Voice recognition failed');
    }
  };
  recognition.onend = () => {
    if (!isCurrent()) return;
    state.voiceListening = false;
    state.activeVoiceRecognition = null;
    setVoiceNoteButtonLabel(false);
    setVoiceNoteHint(false);
  };

  recognition.start();
}

async function persistBroadcastEvent(eventData) {
  if (typeof eventData?.liveStatsEpoch !== 'string') {
    throw new Error('Missing live event reset epoch.');
  }
  const eventWithEpoch = {
    ...eventData,
    liveStatsVersion: 1
  };
  const eventWithId = withStableLiveEventId(eventWithEpoch);
  await persistLiveEpochWrites({
    db,
    runTransaction: runTrackerTransaction,
    gameRef: doc(db, `teams/${currentTeamId}/games`, currentGameId),
    expectedEpoch: eventWithId.liveStatsEpoch,
    writes: [{
      kind: 'set',
      ref: doc(db, `teams/${currentTeamId}/games/${currentGameId}/liveEvents`, eventWithId.eventId),
      data: { ...eventWithId, createdAt: serverTimestamp() }
    }]
  });
  return eventWithId;
}

async function broadcastEvent(eventData) {
  if (!markedPlayable()) return;
  const eventWithId = withStableLiveEventId({
    ...eventData,
    liveStatsEpoch: typeof eventData?.liveStatsEpoch === 'string'
      ? eventData.liveStatsEpoch
      : getLiveStatsEpoch(currentGame)
  });
  try {
    await persistBroadcastEvent(eventWithId);
    if (markedPlayable()) renderLiveSyncStatus();
  } catch (error) {
    if (!markedPlayable()) return;
    console.error('Broadcast failed (will retry):', error);
    liveState.eventQueue.push(eventWithId);
    persistPendingEventQueue();
    renderLiveSyncStatus();
    scheduleRetry();
  }
}

async function broadcastResetEvent(description = 'Tracker reset. Live viewer state cleared.') {
  if (!currentTeamId || !currentGameId) return;
  await broadcastEvent({ ...buildLiveResetEvent({
    period: state.period || getDefaultLivePeriod(periodContext()),
    gameClockMs: 0,
    homeScore: 0,
    awayScore: 0,
    onCourt: state.onCourt || [],
    bench: state.bench || roster.map((player) => player.id),
    sport: markedPeriods?.sport || currentTeam?.sport || currentGame?.sport || currentConfig?.baseType || '',
    periods: markedPeriods?.periods ?? currentConfig?.periods ?? null,
    createdBy: currentUser?.uid || null,
    description
  }), eventId: currentGame.liveResetEventId });
}

async function drainPendingLiveEventQueue() {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId) return;
  if (liveState.retryTimeout) {
    clearTimeout(liveState.retryTimeout);
    liveState.retryTimeout = null;
  }

  while (liveState.eventQueue.length > 0) {
    const event = withStableLiveEventId(liveState.eventQueue[0]);
    if (event !== liveState.eventQueue[0]) {
      liveState.eventQueue[0] = event;
      persistPendingEventQueue();
    }
    try {
      await persistBroadcastEvent(event);
      if (!markedPlayable()) return;
      liveState.eventQueue.shift();
      liveState.retryAttempt = 0;
      persistPendingEventQueue();
      renderLiveSyncStatus();
    } catch (error) {
      if (!markedPlayable()) return;
      persistPendingEventQueue();
      throw error;
    }
  }

  persistPendingEventQueue();
  renderLiveSyncStatus();
}

function scheduleRetry({ resetBackoff = false } = {}) {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId || liveState.eventQueue.length === 0) return;
  if (resetBackoff) {
    liveState.retryAttempt = 0;
  }
  if (liveState.retryTimeout) return;
  renderLiveSyncStatus();
  const delay = Math.min(1000 * Math.pow(2, liveState.retryAttempt), 30000);
  liveState.retryTimeout = setTimeout(async () => {
    if (!markedPlayable()) return;
    liveState.retryTimeout = null;
    renderLiveSyncStatus();

    try {
      await drainPendingLiveEventQueue();
    } catch {
      if (!markedPlayable()) return;
      liveState.retryAttempt += 1;
      scheduleRetry();
      return;
    }

    if (!markedPlayable()) return;
    persistPendingEventQueue();
    renderLiveSyncStatus();
    if (liveState.pendingFinish) {
      schedulePendingFinalizationRetry({ resetBackoff: true });
    }
  }, delay);
}

async function syncPendingFinalizationNow() {
  if (!liveState.pendingFinish?.finishPlan || !currentTeamId || !currentGameId) {
    return { skipped: true };
  }

  const pending = liveState.pendingFinish;
  const submitted = pendingFinishSubmission;
  const uid = currentUser?.uid;
  const isCurrent = () => markedPlayable() && liveState.pendingFinish === pending && currentUser?.uid === uid;
  await drainPendingLiveEventQueue();
  if (arrivalBoot) await waitForTrackerWrites(markedPlayable, currentTeamId, currentGameId);
  if (!isCurrent()) return { skipped: true };
  await commitFinishPlan({
    finishPlan: pending.finishPlan,
    db,
    currentTeamId,
    currentGameId,
    createBatch: writeBatch,
    createCollectionRef: collection,
    createDocRef: doc,
    persistFinishWrites,
    persistStats: persistFinishStats,
    isCurrent: arrivalBoot ? isCurrent : undefined
  });
  if (!isCurrent()) return { skipped: true };
  markedSnapshotRetry?.clear();
  if (submitted) finishSummaryDraft.consume(submitted);
  await endLiveBroadcast();
  if (!isCurrent()) return { skipped: true };
  clearPendingFinalization();
  clearLocalTrackerState();
  isFinishing = true;
  renderFinishSummaryControls();
  if (els.finishSave) {
    els.finishSave.textContent = 'Finalization Synced';
    els.finishSave.disabled = true;
  }
  return { skipped: false };
}

async function retryPendingFinalizationNow({ resetBackoff = false } = {}) {
  const pending = liveState.pendingFinish;
  if (!markedPlayable() || !pending || finishRetryInProgress || finishSubmissionLock.active) return;
  if (resetBackoff) {
    liveState.finishRetryAttempt = 0;
    if (liveState.finishRetryTimeout) {
      clearTimeout(liveState.finishRetryTimeout);
      liveState.finishRetryTimeout = null;
    }
  }

  finishRetryInProgress = true;
  renderFinishSyncControls();
  try {
    await syncPendingFinalizationNow();
  } catch (error) {
    if (!markedPlayable() || liveState.pendingFinish !== pending) return;
    console.warn('Pending finalization sync failed:', error);
    if (liveState.pendingFinish) {
      liveState.pendingFinish.lastError = error?.message || '';
      persistPendingFinalization();
    }
    renderLiveSyncStatus();

    if (!isTransientFinalizationFailure(error)) {
      if (typeof alert === 'function') {
        alert('Finalization sync failed: ' + (error?.message || 'Please sign in again or check your team access.'));
      }
      return;
    }

    if (liveState.pendingFinish) {
      liveState.finishRetryAttempt += 1;
      persistPendingFinalization();
    }
    schedulePendingFinalizationRetry();
  } finally {
    finishRetryInProgress = false;
    if (markedPlayable()) renderFinishSyncControls();
  }
}

function schedulePendingFinalizationRetry({ resetBackoff = false } = {}) {
  if (!markedPlayable()) return;
  if (!currentTeamId || !currentGameId || !liveState.pendingFinish) return;
  if (resetBackoff) {
    liveState.finishRetryAttempt = 0;
  }

  if (liveState.eventQueue.length > 0) {
    scheduleRetry({ resetBackoff });
    renderLiveSyncStatus();
    return;
  }

  if (liveState.finishRetryTimeout) return;
  renderLiveSyncStatus();
  const delay = Math.min(1000 * Math.pow(2, liveState.finishRetryAttempt), 30000);
  liveState.finishRetryTimeout = setTimeout(async () => {
    if (!markedPlayable()) return;
    liveState.finishRetryTimeout = null;
    renderLiveSyncStatus();
    await retryPendingFinalizationNow();
  }, delay);
}

function baseLiveEvent(extra = {}) {
  return {
    period: state.period,
    gameClockMs: state.clock,
    scoreOrientation: currentGame?.sharedScheduleSourceTeamId ? 'team-opponent' : 'venue',
    homeScore: currentGame?.isHome === false && !currentGame?.sharedScheduleSourceTeamId ? state.away : state.home,
    awayScore: currentGame?.isHome === false && !currentGame?.sharedScheduleSourceTeamId ? state.home : state.away,
    createdBy: currentUser?.uid || null,
    ...extra
  };
}

function lineupSnapshot() {
  return {
    onCourt: [...state.onCourt],
    bench: [...state.bench]
  };
}

function persistLiveLineup() {
  writeGameSnapshot('lineup', { liveLineup: lineupSnapshot() })
    .catch(err => console.warn('Failed to sync live lineup:', err));
}

function broadcastLineupUpdate(description = 'Lineup updated') {
  if (liveState.isLive) {
    broadcastEvent(baseLiveEvent({
      type: 'lineup',
      description,
      ...lineupSnapshot()
    }));
  }
  persistLiveLineup();
}

function buildVideoTimestampMetadataForStat(statKey) {
  return buildVideoTimestampMetadata({
    team: currentTeam,
    game: currentGame,
    gameClockMs: state.clock,
    isScoringEvent: isPointsColumn(statKey)
  });
}

function buildStatEvent(undoData, description) {
  const playerId = undoData?.playerId || null;
  const isOpponent = !!undoData?.isOpponent;
  const player = !isOpponent ? roster.find(r => r.id === playerId) : null;
  const opponent = isOpponent ? state.opp.find(o => o.id === playerId) : null;

  const statKey = undoData?.statKey || null;
  const hasExistingTimestampMetadata = Object.prototype.hasOwnProperty.call(undoData || {}, 'streamRelativeTimestampMs');
  const timestampMetadata = hasExistingTimestampMetadata
    ? {
        videoTimestampCaptureActive: undoData.videoTimestampCaptureActive,
        streamRelativeTimestampMs: undoData.streamRelativeTimestampMs,
        videoTimestampUnavailableReason: undoData.videoTimestampUnavailableReason
      }
    : buildVideoTimestampMetadataForStat(statKey);

  return baseLiveEvent({
    type: 'stat',
    playerId,
    playerName: player?.name || null,
    playerNumber: player?.num || '',
    statKey,
    value: undoData?.value || 0,
    isOpponent,
    opponentPlayerName: opponent?.name || null,
    opponentPlayerNumber: opponent?.number || '',
    opponentPlayerPhoto: opponent?.photoUrl || '',
    description,
    ...timestampMetadata
  });
}

function initChat() {
  if (!els.chatMessages || !els.chatForm) return;
  if (liveState.unsubscribeChat) liveState.unsubscribeChat();

  liveState.unsubscribeChat = subscribeLiveChat(currentTeamId, currentGameId, { limit: 100 }, (messages) => {
    if (!markedPlayable()) return;
    renderChatMessages(messages);
  }, (error) => {
    if (markedPlayable()) console.warn('Live chat subscription failed:', error);
  });
}

function renderChatMessages(messages) {
  liveState.chatMessages = messages;
  const container = els.chatMessages;
  if (!container) return;

  container.innerHTML = messages.slice().reverse().map(msg => `
    <div class="${msg.senderId === currentUser?.uid ? 'text-right' : ''}">
      <div class="text-[11px] text-teal/80">${escapeHtml(msg.senderName || 'Fan')}</div>
      <div class="text-sm text-sand">${escapeHtml(msg.text || '')}</div>
    </div>
  `).join('');

  container.scrollTop = container.scrollHeight;
  updateUnread(messages);
}

function updateUnread(messages) {
  const next = advanceLiveChatUnreadState({
    messages,
    chatInitialized: liveState.chatInitialized,
    chatExpanded: liveState.chatExpanded,
    unreadChatCount: liveState.unreadChatCount,
    lastChatSeenAt: liveState.lastChatSeenAt,
    lastChatSnapshotAt: liveState.lastChatSnapshotAt,
    lastChatSnapshotIds: liveState.lastChatSnapshotIds
  });
  const shouldRefreshBadge =
    next.unreadChatCount !== liveState.unreadChatCount ||
    next.chatInitialized !== liveState.chatInitialized ||
    next.lastChatSeenAt !== liveState.lastChatSeenAt ||
    next.lastChatSnapshotAt !== liveState.lastChatSnapshotAt;

  liveState.chatInitialized = next.chatInitialized;
  liveState.unreadChatCount = next.unreadChatCount;
  liveState.lastChatSeenAt = next.lastChatSeenAt;
  liveState.lastChatSnapshotAt = next.lastChatSnapshotAt;
  liveState.lastChatSnapshotIds = next.lastChatSnapshotIds;

  if (shouldRefreshBadge) {
    updateUnreadBadge();
  }
}

async function sendChatMessage(text) {
  if (!markedPlayable()) return;
  if (!text.trim()) return;
  if (Date.now() - liveState.lastChatSentAt < 1500) {
    if (els.chatInput) {
      const original = els.chatInput.placeholder;
      els.chatInput.placeholder = 'Slow down...';
      setTimeout(() => { if (markedPlayable()) els.chatInput.placeholder = original; }, 1200);
    }
    return;
  }
  liveState.lastChatSentAt = Date.now();
  try {
    await postLiveChatMessage(currentTeamId, currentGameId, {
      text: text.trim(),
      senderId: currentUser?.uid || null,
      senderName: currentUser?.displayName || currentUser?.email || 'Stat Keeper',
      senderPhotoUrl: resolveSafeProfilePhotoWriteUrl(currentUser?.photoURL) || null,
      isAnonymous: false
    });
  } catch (error) {
    console.warn('Chat send failed:', error);
  }
}

function toggleChat() {
  liveState.chatExpanded = !liveState.chatExpanded;
  if (els.chatContent) {
    els.chatContent.classList.toggle('hidden', !liveState.chatExpanded);
  }
  if (els.chatChevron) {
    els.chatChevron.classList.toggle('rotate-180', liveState.chatExpanded);
  }
  if (liveState.chatExpanded) {
    liveState.lastChatSeenAt = Date.now();
    liveState.lastChatSnapshotAt = liveState.lastChatSeenAt;
    liveState.lastChatSnapshotIds = [];
    liveState.unreadChatCount = 0;
    updateUnreadBadge();
  }
}

function updateUnreadBadge() {
  if (!els.chatUnreadBadge) return;
  if (liveState.unreadChatCount > 0 && !liveState.chatExpanded) {
    els.chatUnreadBadge.textContent = liveState.unreadChatCount > 99 ? '99+' : `${liveState.unreadChatCount}`;
    els.chatUnreadBadge.classList.remove('hidden');
  } else {
    els.chatUnreadBadge.classList.add('hidden');
  }
}

function initViewerCount() {
  if (liveState.unsubscribeViewers) liveState.unsubscribeViewers();
  const gameRef = doc(db, 'teams', currentTeamId, 'games', currentGameId);

  liveState.unsubscribeViewers = onSnapshot(gameRef, (snapshot) => {
    if (!markedPlayable()) return;
    const data = snapshot.data();
    const count = data?.liveViewerCount ?? liveState.viewerCount ?? 0;
    liveState.viewerCount = count;
    if (els.viewerCount) els.viewerCount.textContent = `${count} watching`;
    if (els.chatViewerCount) els.chatViewerCount.textContent = `${count} watching`;
  }, (error) => {
    if (markedPlayable()) console.warn('Viewer count subscription failed:', error);
  });
}

async function startLiveBroadcast() {
  if (!markedPlayable()) return;
  if (liveState.isLive) return;
  liveState.isLive = true;
  liveState.lastClockSyncAt = 0;
  const hasTimestampBasis = Number.isFinite(currentGame?.liveStreamStartedAtMs) ||
    currentGame?.liveStreamStartedAt ||
    currentGame?.liveStartedAt ||
    currentGame?.streamStartedAt ||
    Number.isFinite(currentGame?.liveStreamOffsetMs) ||
    Number.isFinite(currentGame?.videoTimestampOffsetMs);
  if (hasConfiguredLiveStream(currentTeam, currentGame) && !hasTimestampBasis) {
    const liveStreamStartedAtMs = Date.now();
    currentGame = {
      ...(currentGame || {}),
      liveStreamStartedAtMs,
      videoTimestampCaptureEnabled: true
    };
    writeGameSnapshot('video', {
      liveStreamStartedAtMs,
      videoTimestampCaptureEnabled: true
    }).catch(error => console.warn('Failed to set video timestamp start:', error));
  }
  renderVideoTimestampStatus();
  try {
    await setGameLiveStatus(currentTeamId, currentGameId, 'live');
  } catch (error) {
    console.warn('Failed to set live status:', error);
  }
  if (!markedPlayable()) return;
  syncClockToGameDoc();
  scheduleScoreSync();
  initChat();
  initViewerCount();
  broadcastLineupUpdate('Lineup set');
  if (liveState.eventQueue.length > 0 && window.navigator?.onLine !== false) {
    scheduleRetry({ resetBackoff: true });
  }
}

async function endLiveBroadcast() {
  if (!markedPlayable()) return;
  try {
    await setGameLiveStatus(currentTeamId, currentGameId, 'completed');
  } catch (error) {
    if (markedPlayable()) console.warn('Failed to set completed status:', error);
  }

  if (!markedPlayable()) return;
  if (liveState.isLive) {
    liveState.isLive = false;
    liveState.lastClockSyncAt = 0;
    if (liveState.unsubscribeChat) liveState.unsubscribeChat();
    if (liveState.unsubscribeViewers) liveState.unsubscribeViewers();
  }
  renderVideoTimestampStatus();
}

function renderFinish() {
  // Update final scores
  els.homeFinal.value = state.home;
  els.awayFinal.value = state.away;
  els.finishPeriod.textContent = state.period;
  els.finishClock.textContent = formatClock(state.clock);

  // Render playing time snapshot
  const allPlayers = roster.map(r => {
    const time = state.stats[r.id].time;
    const mins = Math.floor(time / 60000);
    const secs = Math.floor((time % 60000) / 1000);
    return {
      num: r.num,
      name: r.name,
      time,
      display: `${mins}:${secs.toString().padStart(2, '0')}`
    };
  }).sort((a, b) => b.time - a.time);

  els.finishTimeReport.innerHTML = allPlayers.map(p => `
    <div class="flex justify-between items-center py-1 border-b border-slate/10">
      <span class="font-medium">#${p.num} ${p.name}</span>
      <span class="font-mono text-slate-600">${p.display}</span>
    </div>
  `).join('');

  // Render substitution history
  if (state.subs.length === 0) {
    els.finishSubs.innerHTML = '<div class="text-slate-500">No substitutions recorded</div>';
  } else {
    els.finishSubs.innerHTML = state.subs.map(s => `
      <div class="flex justify-between items-center py-1 border-b border-slate/10">
        <span>#${getNum(s.out)} ${playerName(s.out)} → #${getNum(s.in)} ${playerName(s.in)}</span>
        <span class="text-slate-500">${s.period} ${s.clock}</span>
      </div>
    `).join('');
  }
}

async function generateAISummary() {
  if (!markedPlayable()) return;
  if (finishSubmissionLock.active || liveState.pendingFinish || isFinishing) return;
  const request = finishSummaryDraft.startAI((cancelled) => {
    if (cancelled) {
      els.aiSummaryText.textContent = '';
      els.aiSummaryOutput.classList.add('hidden');
    }
  });
  els.aiSummaryText.textContent = 'Generating AI summary…';
  els.aiSummaryOutput.classList.remove('hidden');

  try {
    const finalHome = resolveFinalScore(els.homeFinal.value, state.home);
    const finalAway = resolveFinalScore(els.awayFinal.value, state.away);

    let context = `Game: ${currentTeam.name} vs ${currentGame.opponent}\n`;
    context += `Final Score: ${finalHome} - ${finalAway}\n`;
    context += `Date: ${currentGame.date ? new Date(currentGame.date.seconds * 1000).toLocaleDateString() : new Date().toLocaleDateString()}\n`;
    context += `Sport: ${currentTeam.sport || (currentConfig?.baseType || 'Basketball')}\n\n`;

    const excludePlayingTime = isPlayingTimeExcluded({ team: currentTeam, game: currentGame });
    const summaryColumns = filterPlayingTimeStatColumns(currentConfig?.columns || [], excludePlayingTime);

    context += `${currentTeam.name.toUpperCase()} PLAYERS:\n`;
    roster.forEach(player => {
      context += `#${player.num || '-'} ${player.name}: `;
      const stats = [];
      summaryColumns.forEach(col => {
        const key = col.toLowerCase();
        const val = state.stats[player.id]?.[key] || 0;
        stats.push(`${col}:${val}`);
      });
      // Always include fouls
      const fouls = state.stats[player.id]?.fouls || 0;
      stats.push(`FOULS:${fouls}`);
      context += stats.join(', ') + `\n`;
    });

    context += `\nOPPONENT PLAYERS:\n`;
    state.opp.forEach(opp => {
      const hasAny = summaryColumns.some(col => (opp.stats?.[col.toLowerCase()] || 0) > 0);
      const hasFouls = (opp.stats?.fouls || 0) > 0;
      if (!opp.name && !hasAny && !hasFouls) return;
      context += `${opp.name || 'Opponent'}: `;
      const stats = [];
      summaryColumns.forEach(col => {
        const key = col.toLowerCase();
        const val = opp.stats?.[key] || 0;
        if (val > 0) stats.push(`${col}:${val}`);
      });
      // Always include fouls if present
      const fouls = opp.stats?.fouls || 0;
      if (fouls > 0) stats.push(`FOULS:${fouls}`);
      context += stats.join(', ') + `\n`;
    });

    if (state.log.length > 0) {
      context += `\nGAME LOG:\n`;
      state.log.slice().reverse().forEach(ev => {
        context += `${ev.period} ${ev.clock} - ${ev.text}\n`;
      });
    }

    const prompt = appendExcludePlayingTimeAiInstruction(`You are a sports reporter writing a match report for a youth sports game. 
Write a comprehensive but concise game summary in paragraph form (2-5 paragraphs).
Make it engaging and professional, as if it would appear in a sports publication. Focus on the narrative, not just listing stats.

GAME DATA:
${context}

Write the match report now:`, excludePlayingTime);

    const firebaseApp = getApp();
    const ai = getAI(firebaseApp, { backend: new GoogleAIBackend() });
    const model = getGenerativeModel(ai, { model: "gemini-2.5-flash" });
    const result = await model.generateContent(prompt);
    if (!markedPlayable() || !request.isCurrent()) return;
    const text = result.response.text();

    if (!request.accept(text)) return;
    els.aiSummaryText.textContent = text;
    addLog('AI summary generated');
  } catch (error) {
    if (!markedPlayable() || !request.isCurrent()) return;
    request.finish();
    console.error('AI summary error:', error);
    els.aiSummaryText.textContent = `Error generating AI summary: ${error.message}`;
  }
}

function generateEmailBody(finalHome, finalAway, summary = '', logEntries = state.log) {
  const gameData = {
    opponent: currentGame.opponent || 'Unknown Opponent',
    date: currentGame.date ? new Date(currentGame.date.seconds * 1000).toLocaleDateString() : new Date().toLocaleDateString(),
    gameTime: formatClock(state.clock),
    homeScore: finalHome,
    awayScore: finalAway
  };

  let body = `${currentTeam.name} Game Summary\n`;
  body += `Date: ${gameData.date}\n`;
  body += `Opponent: ${gameData.opponent}\n`;
  body += `Final Score: ${gameData.homeScore} - ${gameData.awayScore}\n`;
  body += `Game Time: ${gameData.gameTime}\n`;

  if (summary) {
    body += `\nSUMMARY:\n`;
    body += `${'='.repeat(40)}\n`;
    body += `${summary}\n`;
  }

  body += `\n${currentTeam.name.toUpperCase()} PLAYER STATS:\n`;
  body += `${'='.repeat(40)}\n`;
  roster.forEach(player => {
    body += `#${player.num || '-'} ${player.name}:\n`;
    (currentConfig?.columns || []).forEach(col => {
      const key = col.toLowerCase();
      const val = state.stats[player.id]?.[key] || 0;
      body += `  ${col}: ${val}\n`;
    });
    // Always include fouls
    const fouls = state.stats[player.id]?.fouls || 0;
    body += `  FOULS: ${fouls}\n`;
    body += `\n`;
  });

  body += `\nOPPONENT TEAM STATS:\n`;
  body += `${'='.repeat(40)}\n`;
  state.opp.forEach(opp => {
    const hasStats = opp.stats && Object.values(opp.stats).some(v => v > 0);
    if (!opp.name && !hasStats) return;
    body += `${opp.name || 'Opponent Player'}:\n`;
    (currentConfig?.columns || []).forEach(col => {
      const key = col.toLowerCase();
      const val = opp.stats?.[key] || 0;
      if (val > 0) body += `  ${col}: ${val}\n`;
    });
    // Always include fouls if present
    const fouls = opp.stats?.fouls || 0;
    if (fouls > 0) body += `  FOULS: ${fouls}\n`;
    body += `\n`;
  });

  if (logEntries.length > 0) {
    body += `\nGAME LOG:\n`;
    body += `${'='.repeat(40)}\n`;
    logEntries.slice().reverse().forEach(ev => {
      body += `${ev.period} ${ev.clock} - ${ev.text}\n`;
    });
  }

  return body;
}

function generateEmailRecap() {
  const finalHome = resolveFinalScore(els.homeFinal.value, state.home);
  const finalAway = resolveFinalScore(els.awayFinal.value, state.away);
  const summary = els.notesFinal.value.trim();

  const body = generateEmailBody(finalHome, finalAway, summary);
  els.emailText.textContent = body;
  els.emailOutput.classList.remove('hidden');
  addLog('Email recap generated');
}

async function persistFinishWrites(writes, expectedEpoch) {
  return persistLiveEpochWrites({ db, runTransaction: runTrackerTransaction, expectedEpoch, writes,
    gameRef: doc(db, `teams/${currentTeamId}/games/${currentGameId}`) });
}

async function persistFinishStats(write, expectedEpoch) {
  await persistLiveAggregateSnapshot({ db, runTransaction: runTrackerTransaction, expectedEpoch,
    gameRef: doc(db, `teams/${currentTeamId}/games/${currentGameId}`),
    statsRef: doc(db, `teams/${currentTeamId}/games/${currentGameId}/aggregatedStats`, write.playerId),
    payload: write.data,
    privateRef: doc(db, `teams/${currentTeamId}/games/${currentGameId}/privatePlayerStats`, write.playerId),
    privatePayload: write.privateData });
}

async function saveAndComplete() {
  if (!markedPlayable()) return;
  if (liveState.pendingFinish) {
    await retryPendingFinalizationNow({ resetBackoff: true });
    return;
  }

  const submission = runSaveAndCompleteWorkflow({
    finishSubmissionLock,
    finishButton: els.finishSave,
    homeFinalInput: els.homeFinal,
    awayFinalInput: els.awayFinal,
    notesFinalInput: els.notesFinal,
    finishSummaryDraft,
    finishSendEmailInput: els.finishSendEmail,
    state,
    currentTeam,
    currentGame,
    currentUser,
    currentConfig,
    currentTeamId,
    currentGameId,
    roster,
    db,
    createBatch: writeBatch,
    createCollectionRef: collection,
    createDocRef: doc,
    persistFinishWrites,
    persistStats: persistFinishStats,
    renderLog,
    endLiveBroadcast,
    generateEmailBody,
    formatClock,
    isCurrent: markedPlayable,
    encodeRedirectIds: Boolean(arrivalBoot),
    onFinishStateChange: (value) => {
      isFinishing = value;
      if (arrivalBoot && value) {
        markedSnapshotRetry.clear();
        clearLocalTrackerState();
      }
    },
    beforeFinalizationCommit: async () => {
      await drainPendingLiveEventQueue();
      if (arrivalBoot) await waitForTrackerWrites(markedPlayable, currentTeamId, currentGameId);
    },
    onCommitFailure: ({ error, finishPlan, submitted }) => {
      if (!isTransientFinalizationFailure(error)) {
        return { pending: false };
      }
      queuePendingFinalization(finishPlan, error, submitted);
      addLog('Finalization saved locally. It will sync when connection returns.');
      return { pending: true };
    }
  });
  renderFinishSummaryControls();
  const result = await submission.finally(() => { if (markedPlayable()) renderFinishSummaryControls(); });
  if (!arrivalBoot && !result?.pending && !result?.error && !result?.skipped) {
    clearLocalTrackerState();
  }
  return result;
}

function copyEmailToClipboard() {
  if (!markedPlayable()) return;
  const text = els.emailText.textContent;
  navigator.clipboard.writeText(text).then(() => {
    if (!markedPlayable()) return;
    els.copyStatus.classList.remove('hidden');
    setTimeout(() => { if (markedPlayable()) els.copyStatus.classList.add('hidden'); }, 2000);
    addLog('Email copied to clipboard');
  }).catch(err => {
    console.error('Copy failed:', err);
  });
}

function formatClock(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60).toString().padStart(2, '0');
  const sec = (s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
}

function getConfiguredPointsColumn(config = currentConfig) {
  const configured = String(config?.scoringColumn || '').trim();
  const columns = Array.isArray(config?.columns) ? config.columns : [];
  if (configured && columns.some((column) => String(column || '').trim().toLowerCase() === configured.toLowerCase())) {
    return configured;
  }
  return columns.find((column) => {
    const normalized = String(column || '').trim().toUpperCase();
    return normalized === 'PTS' || normalized === 'POINTS' || normalized === 'GOALS';
  }) || '';
}

function isPointsColumn(colOrKey, config = currentConfig) {
  const u = (colOrKey || '').toString().toUpperCase();
  const configured = getConfiguredPointsColumn(config);
  if (configured) {
    return u === configured.toUpperCase();
  }
  return u === 'PTS' || u === 'POINTS' || u === 'GOALS';
}

async function startStop() {
  if (!markedPlayable()) return;
  if (state.running) {
    state.running = false;
    els.startStop.textContent = 'Start';
    els.startStop.classList.remove('bg-red-600', 'border-red-700');
    els.startStop.classList.add('bg-emerald-600', 'border-emerald-700');
    clearInterval(state.tick);
    addLog('Game paused');
    broadcastEvent(baseLiveEvent({
      type: 'clock_pause',
      description: 'Game paused'
    }));
    syncClockToGameDoc();
  } else {
    // If no local activity yet, check for existing tracked data and offer to clear
    const hasLocalActivity = state.clockStarted || state.clock > 0 || state.home > 0 || state.away > 0 || state.log.length > 0;
    if (!hasLocalActivity && currentTeamId && currentGameId) {
      const eventsSnap = await getDocs(collection(db, `teams/${currentTeamId}/games/${currentGameId}/events`));
      if (!markedPlayable()) return;
      if (eventsSnap.size > 0) {
        const confirmClear = confirm(`This game already has ${eventsSnap.size} tracked event(s). Starting fresh will clear them. Continue?`);
        if (!confirmClear) return;

        const resetAt = Date.now();
        const resetLineup = { onCourt: [], bench: roster.map(player => player.id) };
        clearPendingEventQueue();
        clearPendingFinalization();
        const gameRef = doc(db, `teams/${currentTeamId}/games`, currentGameId);
        const resetPatch = await resetLiveTrackerData({
          db,
          runTransaction: runTrackerTransaction,
          gameRef,
          expectedEpoch: getLiveStatsEpoch(currentGame),
          resetAt: serverTimestamp(),
          gamePatch: {
            homeScore: 0,
            awayScore: 0,
            status: 'scheduled',
            summary: '',
            liveStatus: 'scheduled',
            liveHasData: false,
            opponentStats: {},
            liveClockMs: 0,
            liveClockRunning: false,
            liveClockPeriod: markedPeriods ? getDefaultLivePeriod(markedPeriods) : 'Q1',
            liveClockUpdatedAt: resetAt,
            liveLineup: resetLineup,
            // Preserve opponent fields.
            opponent: currentGame.opponent,
            opponentTeamId: currentGame.opponentTeamId,
            opponentTeamName: currentGame.opponentTeamName,
            opponentTeamPhoto: currentGame.opponentTeamPhoto
          },
          collectionRefs: [
            collection(db, `teams/${currentTeamId}/games/${currentGameId}/events`),
            collection(db, `teams/${currentTeamId}/games/${currentGameId}/aggregatedStats`),
            collection(db, `teams/${currentTeamId}/games/${currentGameId}/privatePlayerStats`),
            collection(db, `teams/${currentTeamId}/games/${currentGameId}/liveEvents`)
          ],
          getDocs
        });
        if (!markedPlayable()) return;
        markedSnapshotRetry?.clear();
        Object.assign(currentGame, resetPatch);
        resetFinishSummary();
        await broadcastResetEvent('Tracker reset before restart. Live viewer state cleared.');
      }
    }

    if (!markedPlayable()) return;
    if (arrivalBoot && !state.clockStarted) setupNavigationWarning();
    state.running = true;
    await startLiveBroadcast();
    if (!markedPlayable()) return;
    els.startStop.textContent = 'Pause';
    els.startStop.classList.remove('bg-emerald-600', 'border-emerald-700');
    els.startStop.classList.add('bg-red-600', 'border-red-700');
    addLog('Game started');
    broadcastEvent(baseLiveEvent({
      type: 'clock_start',
      description: 'Game started'
    }));
    state.lastTick = performance.now();
    state.tick = setInterval(tick, 500);
    state.clockStarted = true;
    updateScoringAvailability();
  }
  persistLocalTrackerState();
}

let markedStartPending = false;
async function startStopMarked() {
  if (!markedPlayable() || markedStartPending) return;
  markedStartPending = true;
  try { await startStop(); }
  catch {
    if (markedPlayable()) alert('Could not start tracking. Try again.');
  } finally { markedStartPending = false; }
}

function addElapsedPlayingTimeToActiveLineup(elapsedMs) {
  const safeElapsed = Math.max(0, Number(elapsedMs) || 0);
  if (!safeElapsed) return;
  state.onCourt.forEach(id => {
    if (!state.stats[id]) state.stats[id] = statDefaults(currentConfig.columns);
    state.stats[id].time += safeElapsed;
  });
}

function resumeRunningClock() {
  if (state.running) return;
  state.running = true;
  if (els.startStop) {
    els.startStop.textContent = 'Pause';
    els.startStop.classList.remove('bg-emerald-600', 'border-emerald-700');
    els.startStop.classList.add('bg-red-600', 'border-red-700');
  }
  if (state.tick) clearInterval(state.tick);
  state.lastTick = performance.now();
  state.tick = setInterval(tick, 500);
  liveState.lastClockSyncAt = Date.now();
  addLog('Game clock resumed after reconnect');
  syncClockToGameDoc();
  persistLocalTrackerState();
}

function tick() {
  if (!markedPlayable()) return;
  if (!state.running) return;
  const now = performance.now();
  const delta = now - state.lastTick;
  state.lastTick = now;
  state.clock += delta;
  state.onCourt.forEach(id => state.stats[id].time += delta);
  updateClockUI();
  updatePlayerTimes();
  renderFairness();
  persistLocalTrackerState();

  const wallNow = Date.now();
  if (
    liveState.isLive &&
    currentTeamId &&
    currentGameId &&
    (wallNow - liveState.lastClockSyncAt >= LIVE_CLOCK_SYNC_INTERVAL_MS)
  ) {
    liveState.lastClockSyncAt = wallNow;
    broadcastEvent(baseLiveEvent({
      type: 'clock_sync',
      description: 'Clock sync'
    }));
    syncClockToGameDoc();
  }
}

function updatePlayerTimes() {
  if (!els.livePlayers) return;
  state.onCourt.forEach(id => {
    const timeEl = els.livePlayers.querySelector(`[data-player-time="${CSS.escape(id)}"]`);
    if (timeEl) {
      timeEl.textContent = formatClock(state.stats[id].time);
    }
  });
}

function setPeriod(p) {
  const previousPeriod = state.period;
  state.period = p;
  document.querySelectorAll('.period-btn').forEach(b => {
    // Remove active state from all buttons
    b.classList.remove('bg-teal', 'text-ink', 'border-teal', 'font-bold');
    b.classList.add('bg-white', 'border-slate/10', 'font-semibold');

    // Add active state to selected button
    if (b.dataset.period === p) {
      b.classList.remove('bg-white', 'border-slate/10', 'font-semibold');
      b.classList.add('bg-teal', 'text-ink', 'border-teal', 'font-bold');
    }
  });

  // Persist and share period changes even while the clock is paused.
  if (previousPeriod !== p) {
    addLog(`Period changed: ${previousPeriod} → ${p}`);
    persistLocalTrackerState();
    syncClockToGameDoc();
    if (liveState.isLive) {
      broadcastEvent(baseLiveEvent({
        type: 'period_change',
        description: `Period changed: ${previousPeriod} → ${p}`
      }));
    }
  }

  renderHeader();
}

function applyPeriodButtons() {
  if (!els.periodButtons) return;

  const labels = getSportPeriodLabels(periodContext());
  const fallbackLabel = getDefaultLivePeriod(periodContext());
  const resolvedLabels = labels.length ? labels : [fallbackLabel];
  const activePeriod = resolvedLabels.includes(state.period) ? state.period : resolvedLabels[0];

  els.periodButtons.innerHTML = resolvedLabels.map((label) => `
    <button
      class="pill px-2 py-1.5 border period-btn ${label === activePeriod ? 'bg-teal text-ink border-teal font-bold' : 'bg-white border-slate/10 font-semibold'}"
      data-period="${escapeHtml(label)}"
    >${escapeHtml(label)}</button>
  `).join('');

  els.periodButtons.querySelectorAll('.period-btn').forEach((button) => {
    button.addEventListener('click', () => setPeriod(button.dataset.period));
  });
}

function addStat(id, key, delta) {
  if (!state.clockStarted) return;
  const logText = `#${getNum(id)} ${key.toUpperCase()} +${delta}`;
  saveHistory(logText);
  state.stats[id][key] += delta;
  if (isPointsColumn(key)) {
    state.home += delta;
    scheduleScoreSync();
  }
  addLog(logText, {
    type: 'stat',
    playerId: id,
    statKey: key,
    value: delta,
    isOpponent: false,
    ...buildVideoTimestampMetadataForStat(key)
  });
  schedulePlayerStatsSync(id);
  scheduleLiveHasData();
  if (liveState.isLive) {
    broadcastEvent(buildStatEvent({
      playerId: id,
      statKey: key,
      value: delta,
      isOpponent: false
    }, logText));
  }
  renderHeader();
  renderLive();
}

function addOppStat(id, key, delta) {
  const opp = state.opp.find(o => o.id === id);
  if (!opp) return;
  if (!state.clockStarted) return;
  const logText = `Opp ${opp.name} ${key.toUpperCase()} +${delta}`;
  saveHistory(logText);
  opp.stats[key] += delta;
  if (isPointsColumn(key)) {
    state.away += delta;
    scheduleScoreSync();
  }
  addLog(logText, {
    type: 'stat',
    playerId: id,
    statKey: key,
    value: delta,
    isOpponent: true,
    ...buildVideoTimestampMetadataForStat(key)
  });
  scheduleOpponentStatsSync();
  scheduleLiveHasData();
  if (liveState.isLive) {
    broadcastEvent(buildStatEvent({
      playerId: id,
      statKey: key,
      value: delta,
      isOpponent: true
    }, logText));
  }
  renderHeader();
  renderOpponents();
}

function getNum(id) {
  return roster.find(r => r.id === id)?.num || '';
}

function attachEvents() {
  els.preTab.addEventListener('click', () => setTab('lineup'));
  els.liveTab.addEventListener('click', () => setTab('live'));
  els.oppTab.addEventListener('click', () => setTab('opp'));
  els.finTab.addEventListener('click', () => setTab('finish'));
  els.startStop.addEventListener('click', arrivalBoot ? startStopMarked : startStop);
  els.undoMini.addEventListener('click', undo);
  els.lineupStarters.addEventListener('click', handleLineupClick);
  els.lineupBench.addEventListener('click', handleLineupClick);
  els.clearLineup.addEventListener('click', () => {
    state.onCourt = [];
    state.bench = roster.map(r => r.id);
    renderLineup();
    renderLive();
    persistLocalTrackerState();
    broadcastLineupUpdate('Lineup cleared');
  });
  els.livePlayers.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stat]');
    if (!btn) return;
    addStat(btn.dataset.player, btn.dataset.stat, Number(btn.dataset.delta));
  });
  els.benchGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-bench]');
    if (!btn) return;
    subIn(btn.dataset.bench);
  });
  els.benchToggle.addEventListener('click', () => {
    const hidden = els.benchGrid.classList.toggle('hidden');
    els.benchToggle.textContent = hidden ? 'Bench / Add starters' : 'Hide bench';
  });
  els.subOpen.addEventListener('click', openSubModal);
  els.subClose.addEventListener('click', closeSubModal);

  els.modeQuick.addEventListener('click', () => {
    setSubMode('quick');
    state.subQueue = [];
    state.pendingOut = null;
    state.pendingIn = null;
    renderSubPlayers();
    renderQueue();
  });

  els.modeQueue.addEventListener('click', () => {
    setSubMode('queue');
    state.pendingOut = null;
    state.pendingIn = null;
    renderSubPlayers();
    renderQueue();
  });

  els.subOut.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sub-out]');
    if (!btn) return;
    const id = btn.dataset.subOut;
    if (state.queueMode) {
      // Bench-first (#5258): a bench player is already selected, so tapping
      // an on-court player completes the pair.
      if (state.pendingIn && !state.pendingOut) {
        state.pendingOut = id;
        if (!canApplyPendingSubstitution()) {
          alert('That swap conflicts with the current queue. Choose a different player.');
          state.pendingOut = null;
          renderSubPlayers();
          updateSubHint();
          updateSubButton();
          return;
        }
        state.subQueue.push({ out: state.pendingOut, in: state.pendingIn });
        state.pendingOut = null;
        state.pendingIn = null;
        renderSubPlayers();
        renderQueue();
        updateSubHint();
        updateSubButton();
        return;
      }
      // Tapping the selected player again deselects him.
      state.pendingOut = state.pendingOut === id ? null : id;
      renderSubPlayers();
      updateSubHint();
      updateSubButton();
      return;
    }
    state.pendingOut = id;
    renderSubPlayers();
    updateSubHint();
    updateSubButton();
  });

  els.subIn.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sub-in]');
    if (!btn) return;
    const id = btn.dataset.subIn;
    if (state.queueMode && !state.pendingOut) {
      // Bench-first (#5258): select (or deselect) the incoming player; the
      // on-court player is picked next.
      state.pendingIn = state.pendingIn === id ? null : id;
      renderSubPlayers();
      updateSubHint();
      updateSubButton();
      return;
    }
    state.pendingIn = id;
    if (!canApplyPendingSubstitution()) {
      if (state.queueMode && state.pendingOut && state.pendingIn) {
        alert('That swap conflicts with the current queue. Choose a different player.');
      }
      state.pendingIn = null;
      renderSubPlayers();
      updateSubButton();
      return;
    }

    if (state.pendingOut && state.pendingIn) {
      if (state.queueMode) {
        // Queue mode: add to queue and reset
        state.subQueue.push({ out: state.pendingOut, in: state.pendingIn });
        state.pendingOut = null;
        state.pendingIn = null;
        renderSubPlayers();
        renderQueue();
        updateSubHint();
        updateSubButton();
      } else {
        // Quick mode: just update button state
        renderSubPlayers();
        updateSubButton();
      }
    }
  });

  els.subConfirm.addEventListener('click', () => {
    if (state.queueMode) {
      // Add pending swap to queue if exists
      if (canApplyPendingSubstitution()) {
        state.subQueue.push({ out: state.pendingOut, in: state.pendingIn });
        state.pendingOut = null;
        state.pendingIn = null;
      }
      applyQueue();
    } else {
      // Quick mode: apply single swap
      if (canApplySubstitution(state.onCourt, state.pendingOut, state.pendingIn)) {
        saveHistory(`Sub: #${getNum(state.pendingOut)} → #${getNum(state.pendingIn)}`);
        applySub(state.pendingOut, state.pendingIn);
        state.pendingOut = null;
        state.pendingIn = null;
        closeSubModal();
        updateSubsButton();
      }
    }
  });

  els.queueClear.addEventListener('click', () => {
    state.subQueue = [];
    state.pendingOut = null;
    state.pendingIn = null;
    renderSubPlayers();
    renderQueue();
    updateSubHint();
    updateSubButton();
  });

  // Remove one queued swap (#5258); both players return to their lists.
  els.queueList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-queue-remove]');
    if (!btn) return;
    state.subQueue = removeQueuedSwap(state.subQueue, Number(btn.dataset.queueRemove));
    renderSubPlayers();
    renderQueue();
    updateSubHint();
    updateSubButton();
  });

  els.applyQueueNow.addEventListener('click', () => {
    applyQueue(false); // Don't close modal since we're not in modal
  });

  els.saveQueueLater.addEventListener('click', () => {
    closeSubModal();
  });

  els.fullLineSwap.addEventListener('click', () => {
    if (state.bench.length < state.onCourt.length || !state.onCourt.length) return;
    saveHistory('Full line swap');
    const starters = [...state.onCourt];
    const newOn = state.bench.slice(0, starters.length);
    const remainder = state.bench.slice(starters.length);
    state.onCourt = newOn;
    state.bench = [...starters, ...remainder];
    addLog('Full line swap');
    if (liveState.isLive) {
      broadcastEvent(baseLiveEvent({
        type: 'substitution',
        description: 'Full line swap',
        ...lineupSnapshot()
      }));
    }
    renderLineup();
    renderLive();
  });

  if (els.oppTeamSearch) {
    els.oppTeamSearch.addEventListener('input', async () => {
      const term = els.oppTeamSearch.value.trim();
      if (!term) {
        els.oppTeamResults?.classList.add('hidden');
        return;
      }
      await ensureTeamsCache();
      if (!markedPlayable() || (arrivalBoot && (opponentSelectionSaving || els.oppTeamSearch.value.trim() !== term))) return;
      const matches = allTeamsCache
        .filter(team => (team.name || '').toLowerCase().includes(term.toLowerCase()))
        .slice(0, 6);
      renderOpponentTeamResults(matches);
    });
    els.oppTeamSearch.addEventListener('focus', () => {
      if (els.oppTeamResults?.innerHTML.trim()) {
        els.oppTeamResults.classList.remove('hidden');
      }
    });
    els.oppTeamSearch.addEventListener('blur', () => {
      setTimeout(() => { if (markedPlayable()) els.oppTeamResults?.classList.add('hidden'); }, 150);
    });
  }

  els.oppTeamClear?.addEventListener('click', async () => {
    if (!arrivalBoot) clearLinkedOpponentTeam();
    await setLinkedOpponentTeam(null);
  });

  els.oppRosterAddSelected?.addEventListener('click', () => {
    addSelectedOpponentRoster();
  });

  els.oppAdd.addEventListener('click', () => {
    const val = els.oppInput.value.trim();
    if (!val) return;
    let number = '';
    let name = val;
    const match = val.match(/^#?(\d+)\s*(.*)$/);
    if (match) {
      number = match[1] || '';
      name = match[2] ? match[2].trim() : '';
      if (!name) name = val;
    }
    const stats = statDefaults(currentConfig?.columns || []);
    state.opp.push({
      id: `o-${Date.now()}`,
      playerId: null,
      name,
      number,
      photoUrl: '',
      stats
    });
    els.oppInput.value = '';
    renderOpponents();
  });
  els.finishAI.addEventListener('click', generateAISummary);
  els.finishEmail.addEventListener('click', generateEmailRecap);
  els.finishSave.addEventListener('click', saveAndComplete);
  els.closeAiSummary.addEventListener('click', () => els.aiSummaryOutput.classList.add('hidden'));
  els.closeEmail.addEventListener('click', () => els.emailOutput.classList.add('hidden'));
  els.copyEmail.addEventListener('click', copyEmailToClipboard);
  els.clearLog.addEventListener('click', () => {
    state.log = [];
    state.scoreLogIsComplete = false;
    renderLog();
    persistLocalTrackerState();
  });
  if (els.voiceNoteBtn) {
    els.voiceNoteBtn.addEventListener('click', startVoiceNote);
  }
  if (els.liveNoteAdd) {
    els.liveNoteAdd.addEventListener('click', addManualGameNote);
  }
  if (els.liveNoteInput) {
    els.liveNoteInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addManualGameNote();
      }
    });
  }
  if (els.chatToggle) {
    els.chatToggle.addEventListener('click', toggleChat);
  }
  if (els.chatForm) {
    els.chatForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = els.chatInput?.value || '';
      if (!text.trim()) return;
      els.chatInput.value = '';
      await sendChatMessage(text);
    });
  }
  updateSubsButton();
  if (els.autoFill) {
    els.autoFill.addEventListener('click', autoFillStarters);
  }
  els.startStop.disabled = false;
}

function hasUnsavedActivity() {
  return !isFinishing && state.clock > 0;
}

let markedNavigation;
function setupNavigationWarning() {
  if (arrivalBoot) markedNavigation ??= new AbortController();
  const options = markedNavigation ? { signal: markedNavigation.signal } : undefined;
  window.addEventListener('beforeunload', (event) => {
    if (!markedPlayable() || !hasUnsavedActivity()) return;
    event.preventDefault();
    event.returnValue = '';
    return '';
  }, options);

  try {
    history.replaceState({ trackingPage: true }, '', window.location.href);
    history.pushState({ trackingPage: true }, '', window.location.href);
  } catch {
    // ignore
  }

  window.addEventListener('popstate', () => {
    if (allowNavigation) {
      allowNavigation = false;
      return;
    }

    if (!markedPlayable() || !hasUnsavedActivity()) return;

    const confirmLeave = confirm('Game in progress. Leaving now will lose unsaved changes. Leave this page?');
    if (!confirmLeave) {
      try {
        history.pushState({ trackingPage: true }, '', window.location.href);
      } catch {
        // ignore
      }
      return;
    }

    allowNavigation = true;
    history.back();
  }, options);
}

function handleLineupClick(e) {
  const btn = e.target.closest('[data-player]');
  if (!btn) return;
  const id = btn.dataset.player;
  const active = btn.dataset.active === 'true';
  if (active) {
    state.onCourt = state.onCourt.filter(p => p !== id);
    state.bench.push(id);
    addLog(`#${getNum(id)} ${playerName(id)} removed from court`);
  } else {
    if (state.onCourt.length >= 5) return;
    state.onCourt.push(id);
    state.bench = state.bench.filter(p => p !== id);
    addLog(`#${getNum(id)} ${playerName(id)} added to court`);
  }
  renderLineup();
  renderLive();
  updateSubsButton();
  broadcastLineupUpdate();
}

function setSubMode(mode) {
  state.queueMode = mode === 'queue';

  // Update mode buttons
  els.modeQuick.classList.toggle('bg-teal', !state.queueMode);
  els.modeQuick.classList.toggle('text-ink', !state.queueMode);
  els.modeQuick.classList.toggle('bg-white', state.queueMode);
  els.modeQuick.classList.toggle('border', state.queueMode);

  els.modeQueue.classList.toggle('bg-teal', state.queueMode);
  els.modeQueue.classList.toggle('text-ink', state.queueMode);
  els.modeQueue.classList.toggle('bg-white', !state.queueMode);
  els.modeQueue.classList.toggle('border', !state.queueMode);

  // Update title and queue display
  els.subModeTitle.textContent = state.queueMode ? 'Queue Multiple' : 'Quick Swap';
  els.queueDisplay.classList.toggle('hidden', !state.queueMode);

  // Update hint and button text
  updateSubHint();
  updateSubButton();
}

function updateSubHint() {
  els.subHint.textContent = buildSubstitutionHint({
    queueMode: state.queueMode,
    pendingOut: state.pendingOut,
    pendingIn: state.pendingIn,
    pendingOutLabel: state.pendingOut ? `#${getNum(state.pendingOut)} ${playerName(state.pendingOut)}` : ''
  });
}

function canApplyPendingSubstitution() {
  if (state.queueMode) {
    return canApplyQueuedSubstitution(state.onCourt, state.bench, state.subQueue, state.pendingOut, state.pendingIn);
  }
  return canApplySubstitution(state.onCourt, state.pendingOut, state.pendingIn);
}

function updateSubButton() {
  const pendingValid = canApplyPendingSubstitution();
  const confirm = buildSubstitutionConfirm({
    queueMode: state.queueMode,
    queueLength: state.subQueue.length,
    pendingValid
  });
  els.subConfirm.disabled = confirm.disabled;
  els.subConfirm.textContent = confirm.label;

  if (state.queueMode) {
    const hasQueue = state.subQueue.length > 0;
    // Show "Save for Later" button if there's a queue
    if (hasQueue) {
      els.saveQueueLater.classList.remove('hidden');
      els.subConfirm.classList.remove('w-full');
    } else {
      els.saveQueueLater.classList.add('hidden');
      els.subConfirm.classList.add('w-full');
    }
  } else {
    els.saveQueueLater.classList.add('hidden');
    els.subConfirm.classList.add('w-full');
  }
}

function openSubModal() {
  state.pendingIn = null;
  state.pendingOut = null;

  // If there's a queue, automatically switch to queue mode
  if (state.subQueue.length > 0) {
    state.queueMode = true;
  }

  setSubMode(state.queueMode ? 'queue' : 'quick');
  renderSubPlayers();
  els.subModal.classList.remove('hidden');
  els.subModal.classList.add('flex');
  renderQueue();
  updateSubsButton();
}

function renderSubPlayers() {
  // Queued players leave the pickable lists (#5258): the columns always show
  // exactly who is still available to swap.
  const available = state.queueMode
    ? availableSubstitutionPlayers(state.onCourt, state.bench, state.subQueue)
    : { onCourt: state.onCourt, bench: state.bench };

  // Render on-court players
  els.subOut.innerHTML = available.onCourt.map(id => {
    const selected = state.pendingOut === id;
    const cls = selected ? 'bg-teal text-ink border-teal' : 'bg-white border-slate/10';
    const p = roster.find(r => r.id === id);
    return `<button class="w-full px-3 py-2 text-left border-2 rounded-lg font-medium ${cls} flex items-center gap-2" data-sub-out="${escapeHtml(id)}">
      ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
      <span class="truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</span>
    </button>`;
  }).join('') || '<div class="text-xs text-slate-500 text-center py-2">No players on court</div>';

  // Render bench players
  els.subIn.innerHTML = available.bench.map(id => {
    const selected = state.pendingIn === id;
    const disabled = state.onCourt.includes(id);
    const cls = disabled
      ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
      : selected ? 'bg-teal text-ink border-teal' : 'bg-white border-slate/10';
    const p = roster.find(r => r.id === id);
    return `<button class="w-full px-3 py-2 text-left border-2 rounded-lg font-medium ${cls} flex items-center gap-2" data-sub-in="${escapeHtml(id)}" ${disabled ? 'disabled aria-disabled="true"' : ''}>
      ${avatarHtml(p, 'h-5 w-5', 'text-[9px]')}
      <span class="truncate">#${escapeHtml(p?.num || '')} ${escapeHtml(p?.name || '')}</span>
    </button>`;
  }).join('') || '<div class="text-xs text-slate-500 text-center py-2">No bench players</div>';
}

function closeSubModal() {
  els.subModal.classList.add('hidden');
  els.subModal.classList.remove('flex');
  state.pendingOut = null;
  state.pendingIn = null;
}

function applySub(outId, inId) {
  const result = applySubstitution(state.onCourt, state.bench, outId, inId);
  if (!result.applied) return;
  state.onCourt = result.onCourt;
  state.bench = result.bench;
  state.subs.push({ out: outId, in: inId, period: state.period, clock: formatClock(state.clock) });
  const logText = `Sub: #${getNum(outId)} ${playerName(outId)} → #${getNum(inId)} ${playerName(inId)}`;
  addLog(logText);
  if (liveState.isLive) {
    broadcastEvent(baseLiveEvent({
      type: 'substitution',
      description: logText,
      ...lineupSnapshot()
    }));
  }
  persistLocalTrackerState();
  persistLiveLineup();
  renderLineup();
  renderLive();
}

function applyQueue(closeModal = true) {
  if (!state.subQueue.length) {
    return;
  }
  if (!canApplySubstitutionQueue(state.onCourt, state.bench, state.subQueue)) {
    alert('Queued substitutions conflict. Fix the queue before applying.');
    renderSubPlayers();
    renderQueue();
    updateSubButton();
    return;
  }
  saveHistory(`Applied ${state.subQueue.length} sub${state.subQueue.length > 1 ? 's' : ''}`);

  // Log each individual swap for clarity
  state.subQueue.forEach(pair => {
    const result = applySubstitution(state.onCourt, state.bench, pair.out, pair.in);
    if (result.applied) {
      state.onCourt = result.onCourt;
      state.bench = result.bench;
      state.subs.push({ out: pair.out, in: pair.in, period: state.period, clock: formatClock(state.clock) });
      // Log each swap individually
      const logText = `Sub: #${getNum(pair.out)} ${playerName(pair.out)} → #${getNum(pair.in)} ${playerName(pair.in)}`;
      addLog(logText);
      if (liveState.isLive) {
        broadcastEvent(baseLiveEvent({
          type: 'substitution',
          description: logText,
          ...lineupSnapshot()
        }));
      }
    }
  });

  state.subQueue = [];
  persistLocalTrackerState();
  persistLiveLineup();
  renderQueue();
  if (closeModal) {
    closeSubModal();
  }
  renderLineup();
  renderLive();
  updateSubsButton();
}

function subIn(id) {
  if (state.onCourt.length >= 5) return;
  state.onCourt.push(id);
  state.bench = state.bench.filter(p => p !== id);
  renderLineup();
  renderLive();
  updateSubsButton();
  persistLocalTrackerState();
  broadcastLineupUpdate();
}

function renderQueue() {
  if (!els.queueList || !els.queueCount) return;

  els.queueCount.textContent = state.subQueue.length;

  // Update main UI quick apply button
  if (els.queueQuickApply && els.queueCountMain) {
    if (state.subQueue.length > 0) {
      els.queueQuickApply.classList.remove('hidden');
      els.queueCountMain.textContent = state.subQueue.length;
    } else {
      els.queueQuickApply.classList.add('hidden');
    }
  }

  if (!state.subQueue.length) {
    els.queueList.innerHTML = '<span class="text-slate-500">Build your queue...</span>';
  } else {
    els.queueList.innerHTML = state.subQueue.map((p, index) => {
      // Queue rows name both players (#5258): numbers alone are ambiguous
      // when two players share one, and useless when one is missing.
      const label = buildQueuedSwapLabel(p, (id) => roster.find(r => r.id === id) || null);
      return `<span class="pill px-2 py-1 bg-teal text-ink font-semibold inline-flex items-center gap-1">${escapeHtml(label)}<button type="button" class="font-bold leading-none px-0.5" data-queue-remove="${index}" aria-label="Remove swap ${escapeHtml(label)}">×</button></span>`;
    }).join(' ');
  }

  updateSubsButton();
  persistLocalTrackerState();
}

function autoFillStarters() {
  const needed = 5 - state.onCourt.length;
  if (needed <= 0) return;
  const add = state.bench.slice(0, needed);
  state.onCourt = [...state.onCourt, ...add];
  state.bench = state.bench.filter(id => !add.includes(id));
  add.forEach(id => addLog(`#${getNum(id)} ${playerName(id)} auto-added to court`));
  renderLineup();
  renderLive();
  updateSubsButton();
  persistLocalTrackerState();
  broadcastLineupUpdate('Lineup auto-filled');
}

function playerName(id) {
  return roster.find(r => r.id === id)?.name || '';
}

function periodContext() {
  return markedPeriods || { game: currentGame, team: currentTeam, config: currentConfig };
}

export function resolveMarkedSetup({ game, configs }) {
  const basketball = value => value?.trim().toLowerCase() === 'basketball';
  const assigned = configs.find(row => row.id === game.statTrackerConfigId);
  const explicitSport = game.sport?.trim();
  if (game.statTrackerConfigId != null && (!assigned || (assigned.baseType?.trim() && !basketball(assigned.baseType)))) return null;
  if (!basketball(assigned?.baseType) && explicitSport && !basketball(explicitSport)) return null;
  const sport = 'Basketball';
  const config = assigned || resolveLiveStatConfig({ configs: configs.filter(row => basketball(row.baseType)), game: { sport } })
    || { name: 'Default', baseType: sport, columns: resolveLiveStatColumns({ game: { sport } }) };
  if (config.scoringColumn != null && typeof config.scoringColumn !== 'string') return null;
  const selected = getConfiguredPointsColumn(config).trim().toLowerCase();
  const key = normalizeStoredStatKey(selected);
  const scoring = config.columns.filter(col => isPointsColumn(col, config) || isPointsColumn(liveStatButtonKey(col), config));
  if (scoring.length !== 1) return null;
  const [column] = scoring;
  const source = column.toLowerCase();
  const button = liveStatButtonKey(column);
  if (!key || ['time', 'fouls', '__proto__', 'prototype', 'constructor'].includes(key)
      || button !== source || !isPointsColumn(column, config) || !isPointsColumn(button, config)
      || normalizeStoredStatKey(source) !== key || config.columns.some(other => other !== column &&
        [other.toLowerCase(), liveStatButtonKey(other)].some(candidate => normalizeStoredStatKey(candidate) === key))) return null;
  const { publicStats, privateStats } = splitPlayerStatsByVisibility(config, statDefaults(config.columns));
  if ([...Object.keys(publicStats), ...Object.keys(privateStats)].some(field => /^__.*__$/.test(field))) return null;
  const labels = [config.periods, game.periods].find(value => value != null && (!Array.isArray(value) || value.length));
  if (labels !== undefined && !Array.isArray(labels)) return null;
  const periods = labels?.map(value => typeof value === 'string' ? value.trim() :
    typeof value?.label === 'string' ? value.label.trim() : '');
  return periods?.includes('') ? null : { config, periodOptions: { sport, periods } };
}

export function commitMarkedArrival({ teamId, gameId, team, game, user, config, periodOptions, players, opponent }) {
  currentTeamId = teamId;
  currentGameId = gameId;
  currentTeam = team;
  currentGame = game;
  currentUser = user;
  currentConfig = config;
  markedPeriods = periodOptions;
  roster = players.map(player => ({ ...player, num: player.number }));
  state.bench = roster.map(player => player.id);
  state.stats = Object.fromEntries(roster.map(player => [player.id, statDefaults(config.columns)]));
  state.period = getDefaultLivePeriod(periodOptions);
  opponentTeam = opponent?.team ?? null;
  opponentRoster = opponent?.players ?? [];
  opponentRosterSelected = new Set(opponentRoster.map(player => player.id));
  state.opp = (opponentRoster.length ? opponentRoster : [1, 2, 3].map(i => ({
    id: `opp${i}`, name: '', number: '', photoUrl: ''
  }))).map(player => ({ ...player, playerId: opponentRoster.length ? player.id : null, stats: statDefaults(config.columns) }));
  if (opponentTeam) {
    els.oppTeamName.textContent = opponentTeam.name;
    els.oppTeamLinked.classList.remove('hidden');
    if (opponentTeam.photoUrl) {
      els.oppTeamPhoto.src = opponentTeam.photoUrl;
      els.oppTeamPhoto.classList.remove('hidden');
    }
  }
  renderOpponentRoster();
  updateSubtitle();
  applyPeriodButtons();
  setTab('live');
  setPeriod(state.period);
  renderAll();
  updateScoringAvailability();
  renderVideoTimestampStatus();
  renderQueue();
  updateSubsButton();
  finishSummaryDraft = createFinishSummaryDraft(els.notesFinal, els.updateReportSummary);
  attachEvents();
  bindConnectivityListeners();
  window.addEventListener('online', retryOnReconnect);
  arrivalReady = true;
  initChat();
}

export function retireMarkedArrival() {
  arrivalRetired = true;
  markedSnapshotRetry?.clear();
  markedNavigation?.abort();
  stopActiveVoiceRecognition();
  for (const timer of [state.tick, liveState.retryTimeout, liveState.finishRetryTimeout, liveState.scoreSyncTimeout,
    liveSync.opponentTimeout, liveSync.liveFlagTimeout, ...liveSync.playerTimeouts.values()]) clearTimeout(timer);
  liveState.unsubscribeChat?.();
  liveState.unsubscribeViewers?.();
  window.removeEventListener('online', retryOnReconnect);
  window.removeEventListener('online', refreshConnectivity);
  window.removeEventListener('offline', refreshConnectivity);
  // Detach controls and their listeners while keeping the retired workspace inert.
  const workspace = document.getElementById('tracker-workspace');
  workspace.replaceWith(workspace.cloneNode(false));
}

if (!arrivalBoot) checkAuth(async (user) => {
  if (currentUser?.uid !== user?.uid) resetFinishSummary();
  if (!user) {
    currentUser = null;
    window.location.href = '/app/#/auth';
    return;
  }
  currentUser = user;
  await init();
});

async function init() {
  const { teamId, gameId } = getUrlParams();
  if (!teamId || !gameId) {
    window.location.href = 'dashboard.html';
    return;
  }
  if (currentTeamId !== teamId || currentGameId !== gameId) resetFinishSummary();
  currentTeamId = teamId;
  currentGameId = gameId;
  restorePendingEventQueue();
  restorePendingFinalization();
  bindConnectivityListeners();

  try {
    const [team, game, playersList] = await Promise.all([
      getGameDayTeamContext(teamId, gameId, { includeInactive: true }),
      getGame(teamId, gameId),
      getPlayers(teamId)
    ]);

    if (!game) {
      alert('Game not found');
      window.location.href = 'dashboard.html';
      return;
    }

    if (game.type === 'practice') {
      alert('Practice events cannot be tracked.');
      window.location.href = `edit-schedule.html#teamId=${teamId}`;
      return;
    }

    if (team?.delegatedAccess?.scorekeeping !== true) {
      alert('You do not have scorekeeping access for this game.');
      window.location.href = `team.html#teamId=${teamId}`;
      return;
    }

    currentTeam = team;
    currentGame = game;
    updateSubtitle();
    opponentTeam = null;
    if (els.oppTeamName) els.oppTeamName.textContent = '';
    if (els.oppTeamPhoto) els.oppTeamPhoto.classList.add('hidden');
    if (els.oppTeamLinked) els.oppTeamLinked.classList.add('hidden');
    updateOpponentLinkVisibility();

    if (game.opponentTeamId) {
      try {
        const linkedTeam = await getTeam(game.opponentTeamId, { includeInactive: true });
        opponentTeam = linkedTeam || {
          id: game.opponentTeamId,
          name: game.opponentTeamName || game.opponent || 'Opponent',
          photoUrl: game.opponentTeamPhoto || ''
        };
        if (els.oppTeamName) els.oppTeamName.textContent = opponentTeam.name || 'Opponent';
        if (els.oppTeamPhoto) {
          if (opponentTeam.photoUrl) {
            els.oppTeamPhoto.src = opponentTeam.photoUrl;
            els.oppTeamPhoto.classList.remove('hidden');
          } else {
            els.oppTeamPhoto.classList.add('hidden');
          }
        }
        if (els.oppTeamLinked) els.oppTeamLinked.classList.remove('hidden');
        updateOpponentLinkVisibility();
      } catch (e) {
        console.warn('Failed to load linked opponent team:', e);
      }
    }

    roster = (playersList || []).map(p => ({
      id: p.id,
      num: p.number || '',
      name: p.name || '',
      pos: p.position || p.pos || '',
      photoUrl: p.photoUrl || p.photo || ''
    }));

    const configs = await getConfigs(teamId);
    currentConfig = resolveLiveStatConfig({
      configs,
      game,
      team
    });
    const resolvedColumns = resolveLiveStatColumns({
      configs,
      game,
      team
    });

    if (!currentConfig) {
      currentConfig = {
        name: 'Default',
        baseType: team?.sport || 'Basketball',
        columns: resolvedColumns
      };
    }

    // Reset base state
    state.period = getDefaultLivePeriod({ game, team, config: currentConfig });
    state.clock = 0;
    state.running = false;
    state.clockStarted = false;
    state.lastTick = null;
    const scorePair = getTeamScorePair(game);
    state.home = scorePair.teamScore || 0;
    state.away = scorePair.opponentScore || 0;
    state.starters = [];
    state.bench = roster.map(r => r.id);
    state.onCourt = [];
    state.stats = roster.reduce((acc, r) => {
      acc[r.id] = statDefaults(currentConfig.columns);
      return acc;
    }, {});
    state.log = [];
    state.subs = [];
    state.history = [];
    state.subQueue = [];
    state.queueMode = false;
    state.scoreLogIsComplete = true;
    state.voiceListening = false;
    state.activeVoiceRecognition = null;
    setVoiceNoteButtonLabel(false);
    setVoiceNoteHint(false);
    applyPeriodButtons();

    const persistedLocalTrackerState = readPersistedLiveTrackerState(window.localStorage, teamId, gameId);
    let resumedLiveEventLog = [];
    let resumedLiveEvents = [];
    let resumeClockState = null;
    let shouldResume = true;
    const hasOpponentStats = !!(game.opponentStats && Object.keys(game.opponentStats).length > 0);

    try {
      const hasScores = (game.homeScore || 0) > 0 || (game.awayScore || 0) > 0;
      const hasLiveFlag = !!game.liveHasData || game.liveStatus === 'live';
      const hasSavedLocalState = Boolean(persistedLocalTrackerState);
      const shouldPromptResume = hasLiveFlag || hasScores || hasOpponentStats || hasSavedLocalState;

      if (shouldPromptResume) {
        shouldResume = confirm('This game already has tracked data. Continue where you left off?\n\nClick Cancel to start over and clear previous stats.');
      }

      if (!shouldResume) {
        clearPendingEventQueue();
        clearPendingFinalization();
        clearLocalTrackerState();
        const resetAt = Date.now();
        const resetLineup = { onCourt: [], bench: roster.map(r => r.id) };
        const resetPatch = await resetLiveTrackerData({
          db,
          runTransaction,
          gameRef: doc(db, `teams/${teamId}/games`, gameId),
          expectedEpoch: getLiveStatsEpoch(currentGame),
          resetAt: serverTimestamp(),
          gamePatch: {
            homeScore: 0,
            awayScore: 0,
            status: 'scheduled',
            summary: '',
            opponentStats: {},
            liveStatus: 'scheduled',
            liveHasData: false,
            liveClockMs: 0,
            liveClockRunning: false,
            liveClockPeriod: markedPeriods ? getDefaultLivePeriod(markedPeriods) : 'Q1',
            liveClockUpdatedAt: resetAt,
            liveLineup: resetLineup,
            // Preserve opponent fields.
            opponent: game.opponent,
            opponentTeamId: game.opponentTeamId,
            opponentTeamName: game.opponentTeamName,
            opponentTeamPhoto: game.opponentTeamPhoto
          },
          collectionRefs: [
            collection(db, `teams/${teamId}/games/${gameId}/events`),
            collection(db, `teams/${teamId}/games/${gameId}/aggregatedStats`),
            collection(db, `teams/${teamId}/games/${gameId}/privatePlayerStats`),
            collection(db, `teams/${teamId}/games/${gameId}/liveEvents`)
          ],
          getDocs
        });
        Object.assign(currentGame, resetPatch);
        resetFinishSummary();
        state.home = 0;
        state.away = 0;
        state.opp = [];
        state.onCourt = [];
        state.bench = [...resetLineup.bench];
        await broadcastResetEvent('Tracker restarted from zero. Live viewer state cleared.');
      }

      if (shouldResume) {
        const restoredLineup = restoreLiveLineup({
          liveLineup: game.liveLineup,
          roster
        });
        state.onCourt = restoredLineup.onCourt;
        state.bench = restoredLineup.bench;

        const statsSnapshot = await safeGetDocs(collection(db, `teams/${teamId}/games/${gameId}/aggregatedStats`), 'aggregatedStats');
        const hasAggregatedStats = statsSnapshot.size > 0;
        const liveEventsSnapshot = await safeGetDocs(collection(db, `teams/${teamId}/games/${gameId}/liveEvents`), 'liveEvents');
        const liveEvents = liveEventsSnapshot.docs.map(d => d.data());
        resumedLiveEvents = liveEvents;
        resumedLiveEventLog = buildResumeLogFromLiveEvents(liveEvents);
        const resumedFromPersistedData = hasScores || hasLiveFlag || hasOpponentStats || hasAggregatedStats || liveEvents.length > 0;
        state.scoreLogIsComplete = !resumedFromPersistedData;
        resumeClockState = deriveResumeClockState(
          liveEvents,
          { period: state.period, clock: state.clock },
          buildPersistedResumeClockState(currentGame)
        );
        if (resumeClockState.restored) {
          state.period = resumeClockState.period;
          state.clock = resumeClockState.clock;
        }

        // Load existing aggregated stats
        statsSnapshot.forEach(d => {
          if (!state.stats[d.id]) state.stats[d.id] = statDefaults(currentConfig.columns);
          const existing = readLiveStatsForWrite(d.data(), currentGame);
          Object.assign(state.stats[d.id], existing);
          if (typeof d.data().timeMs === 'number') {
            state.stats[d.id].time = d.data().timeMs;
          }
        });

        const privateSnapshot = getPrivatePlayerStatIds(currentConfig).size
          ? await getDocs(collection(db, `teams/${teamId}/games/${gameId}/privatePlayerStats`))
          : { forEach() {} };
        privateSnapshot.forEach(d => {
          if (!state.stats[d.id]) state.stats[d.id] = statDefaults(currentConfig.columns);
          Object.assign(state.stats[d.id], readLiveStatsForWrite(d.data(), currentGame));
        });

        // Recalculate home score if needed based on points column
        const pointsCol = (currentConfig.columns || []).find(column => isPointsColumn(column));
        if (pointsCol) {
          const pointsKey = pointsCol.toLowerCase();
          const totalPoints = roster.reduce((sum, r) => sum + (state.stats[r.id]?.[pointsKey] || 0), 0);
          if (totalPoints > 0 && state.home === 0) {
            state.home = totalPoints;
          }
        }

        if (!hasAggregatedStats && liveEvents.length) {
          liveEvents.forEach(ev => {
            if (ev.type !== 'stat' || ev.isOpponent) return;
            const playerId = ev.playerId;
            const key = (ev.statKey || '').toLowerCase();
            const value = Number(ev.value || 0);
            if (!playerId || !key) return;
            if (!state.stats[playerId]) state.stats[playerId] = statDefaults(currentConfig.columns);
            state.stats[playerId][key] = (state.stats[playerId][key] || 0) + value;
          });
          if (pointsCol) {
            const pointsKey = pointsCol.toLowerCase();
            state.home = roster.reduce((sum, r) => sum + (state.stats[r.id]?.[pointsKey] || 0), 0);
          }
        }

        if (!hasOpponentStats && liveEvents.length) {
          const oppMap = new Map();
          liveEvents.forEach(ev => {
            if (ev.type !== 'stat' || !ev.isOpponent) return;
            const playerId = ev.playerId || `opp-${oppMap.size + 1}`;
            if (!oppMap.has(playerId)) {
              oppMap.set(playerId, {
                id: playerId,
                playerId,
                name: ev.opponentPlayerName || '',
                number: ev.opponentPlayerNumber || '',
                photoUrl: ev.opponentPlayerPhoto || '',
                stats: statDefaults(currentConfig.columns)
              });
            }
            const opp = oppMap.get(playerId);
            const key = (ev.statKey || '').toLowerCase();
            const value = Number(ev.value || 0);
            if (key) opp.stats[key] = (opp.stats[key] || 0) + value;
          });
          if (oppMap.size) {
            state.opp = Array.from(oppMap.values());
            if (pointsCol) {
              const pointsKey = pointsCol.toLowerCase();
              state.away = state.opp.reduce((sum, o) => sum + (o.stats?.[pointsKey] || 0), 0);
            }
          }
        }

      }
    } catch (error) {
      console.warn('Resume/reset flow failed:', error);
    }

    // Initialize opponents from game or fresh
    if (shouldResume && hasOpponentStats) {
      state.opp = Object.entries(game.opponentStats).map(([id, data]) => {
        const stats = hydrateOpponentStats(data, currentConfig.columns || []);
        return {
          id,
          playerId: data.playerId || null,
          name: data.name || '',
          number: data.number || '',
          photoUrl: data.photoUrl || '',
          stats
        };
      });
    }

    if (shouldResume && persistedLocalTrackerState) {
      applyPersistedLocalTrackerState(persistedLocalTrackerState);
    }

    if (shouldResume && resumeClockState?.restored) {
      state.period = resumeClockState.period;
      state.clock = resumeClockState.clock;
      addElapsedPlayingTimeToActiveLineup(buildResumeLineupElapsedMs(resumeClockState, {
        localStateSavedAt: liveState.restoredLocalTrackerState ? liveState.restoredLocalTrackerStateAt : null
      }));
    }

    if (shouldResume) {
      const saved = persistedLocalTrackerState?.state;
      const currentEpoch = getLiveStatsEpoch(currentGame);
      const savedClockStarted = (saved?.liveStatsEpoch ?? '') === currentEpoch &&
        (saved?.clockStarted === true || saved?.running === true || Number(saved?.clock) > 0);
      const persistedClockStarted = currentGame.liveClockRunning === true ||
        Number(currentGame.liveClockMs ?? currentGame.gameClockMs ?? currentGame.clock) > 0;
      // A zero-time pause is still a started game. A schedule status, lineup
      // change, or period selected before tip-off is not evidence of a start.
      const startedEvent = resumedLiveEvents.some(event =>
        liveStatsMatchEpoch(event, currentGame) &&
        (event.type === 'clock_start' || event.type === 'clock_pause' || Number(event.gameClockMs) > 0)
      );
      state.clockStarted = savedClockStarted || persistedClockStarted || startedEvent;
    }

    if (shouldResume && state.log.length === 0 && resumedLiveEventLog.length > 0) {
      state.log = resumedLiveEventLog;
      state.scoreLogIsComplete = true;
      persistLocalTrackerState();
    }

    if (shouldResume) {
      if (restoreBadgeScoreboard(state, game, resumedLiveEvents, persistedLocalTrackerState)) {
        persistLocalTrackerState();
      }
    }

    if (!state.opp.length) {
      state.opp = [1, 2, 3].map(i => ({
        id: `opp${i}`,
        name: '',
        number: '',
        photoUrl: '',
        playerId: null,
        stats: statDefaults(currentConfig.columns)
      }));
    }

    if (opponentTeam?.id) {
      await loadOpponentRoster(opponentTeam.id);
    }

    updateSubtitle();

    setTab('live');
    setPeriod(state.period);
    renderAll();
    updateScoringAvailability();
    renderVideoTimestampStatus();
    renderQueue();
    attachEvents();
    updateSubsButton();
    initChat();
    updateGame(currentTeamId, currentGameId, { liveLineup: lineupSnapshot() })
      .catch(err => console.warn('Failed to sync initial lineup:', err));
    if (currentGame.liveStatus === 'live') {
      await startLiveBroadcast();
    }
    if (shouldResume && resumeClockState?.running) {
      resumeRunningClock();
    }
    if (liveState.eventQueue.length > 0 && window.navigator?.onLine !== false) {
      scheduleRetry({ resetBackoff: true });
    } else if (liveState.pendingFinish && window.navigator?.onLine !== false) {
      schedulePendingFinalizationRetry({ resetBackoff: true });
    }
    setupNavigationWarning();
  } catch (error) {
    console.error(error);
    alert('Error loading game data.');
    window.location.href = `edit-schedule.html#teamId=${teamId}`;
  }
}

function retryOnReconnect() {
  if (!markedPlayable()) return;
  markedSnapshotRetry?.reconnect();
  if (liveState.eventQueue.length > 0) {
    scheduleRetry({ resetBackoff: true });
    return;
  }
  if (liveState.pendingFinish) {
    schedulePendingFinalizationRetry({ resetBackoff: true });
  }
}
if (!arrivalBoot) window.addEventListener('online', retryOnReconnect);

function updateSubsButton() {
  if (!els.subOpen) return;
  if (state.subQueue.length) {
    els.subOpen.textContent = `Subs (${state.subQueue.length} queued)`;
    els.subOpen.classList.add('ring-2', 'ring-purple-300');
    els.subOpen.disabled = false;
  } else {
    els.subOpen.textContent = 'Subs';
    els.subOpen.classList.remove('ring-2', 'ring-purple-300');
    els.subOpen.disabled = false;
  }
}
