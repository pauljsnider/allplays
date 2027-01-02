import { basketballPlayDisplay, basketballPlaySide } from './live-basketball-play.js?v=1';

import { applyLiveAggregateTotals } from './live-aggregate-stats.js?v=2';
import { getTeamScorePair } from './season-record.js';
import {
  getGameDayTeamContext,
  getGame,
  getPlayers,
  subscribeLiveEvents,
  subscribeAggregatedStats,
  subscribeLiveChat,
  postLiveChatMessage,
  subscribeReactions,
  sendReaction,
  trackViewerPresence,
  getLiveEvents,
  getLiveChatHistory,
  getLiveReactions,
  getConfigs,
  getMyRsvp,
  subscribeGame,
  updateGame,
  uploadGameClip,
  deleteUploadedMediaObjects
} from './db.js?v=4433259';
import { getUrlParams, escapeHtml, renderHeader, renderFooter, formatShortDate, formatTime, shareOrCopy } from './utils.js?v=443434';
import { hasFullTeamAccess } from './team-access.js?v=44339';
import { buildScoreLinkedClipRecord, isScoredPlayEvent, validateGameClipFile } from './game-clips.js?v=1';
import { computePanelVisibility } from './live-stream-utils.js?v=2';
import { checkAuth } from './auth.js?v=4433263';
import { isViewerChatEnabled } from './live-game-chat.js?v=4';
import { createPlayAnnouncer } from './live-game-announcer.js?v=2';
import {
  buildReplaySessionState,
  collectReplayEventWindow,
  collectReplayStreamWindow,
  getReplayElapsedMs,
  getReplayStartTimeAfterSpeedChange,
  getReplayTimestampMs,
  rebaseReplayStartTimeMs
} from './live-game-replay.js?v=3';
import { BROADCAST_SETUP_STATUSES, BROADCAST_STREAM_STATUSES, MAX_HIGHLIGHT_CLIP_MS, buildBroadcastSetupSession, buildHighlightReelPlaylist, buildHighlightShareUrl, buildStreamScoreContext, canAccessNativeCameraCapture, canSaveBroadcastSetupSession, createHighlightClipDraft, hasActiveLiveLifecycle, hasCompletedReplayLifecycle, resolveBroadcastProviderMetadata, resolveBroadcastStreamControlState, resolveReplayVideoOptions, shouldReloadVideoPlayback } from './live-game-video.js?v=443322';
import { resolvePublicProjectionVideoOptions, getOverlayLiveClockMs } from './live-game-overlay-model.js?v=40';
import { buildGameReportShareUrl, buildGameWatchShareUrl } from './game-share-links.js?v=2';
import { TEAM_PASS_FEATURES, canAccessPremiumFanFeature, getTeamEntitlementStatus, isRecordedReplayTeamPassGateEnabled, resolveTeamEntitlementSeasonId } from './team-entitlements.js?v=14';
import { getAI, getGenerativeModel, GoogleAIBackend } from './firebase-ai.js?v=1';
import { getApp } from './vendor/firebase-app.js';
import { resolveOpponentDisplayName, normalizeLiveStatColumns, resolveLiveStatColumns, renderViewerLineupSections, renderOpponentStatsCards, applyResetEventState, applyViewerEventToState, shouldResetViewerFromGameDoc, collectVisibleLiveEventsSequentially } from './live-game-state.js?v=106';
import { getDefaultLivePeriod } from './live-sport-config.js?v=2';
import { BROADCAST_STREAM_HEARTBEAT_MS, buildBroadcastRuntimeSession } from './game-day-broadcast.js?v=5';
import { createSafeImageElement, resolveSafeProfilePhotoUrl, resolveSafeProfilePhotoWriteUrl } from './safe-image-url.js?v=1';
import { DIAMOND_ENGINE, buildDiamondViewerUrl } from './diamond-scorebook-routing.js?v=2';
import {
  getLiveChatHistory as getDiamondLiveChatHistory,
  getLiveReactions as getDiamondLiveReactions,
  postDiamondLiveChat,
  postDiamondLiveReaction,
  subscribeLiveChat as subscribeDiamondLiveChat,
  subscribeReactions as subscribeDiamondReactions
} from './diamond-live-engagement-subscriptions.js?v=7';
import {
  appendExcludePlayingTimeAiInstruction,
  filterPlayingTimeStatColumns,
  filterPlayingTimeStatsByPlayer,
  isPlayingTimeExcluded
} from './playing-time-visibility.js?v=1';

const DIAMOND_INSTANCE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const state = {
  teamId: null,
  gameId: null,
  team: null,
  game: null,
  players: [],
  user: null,
  anonName: null,

  isLive: false,
  isReplay: false,
  events: [],
  eventIds: new Set(),
  stats: {},
  opponentStats: {},
  onCourt: [],
  bench: [],
  statColumns: [],
  homeScore: 0,
  awayScore: 0,
  period: getDefaultLivePeriod(),
  gameClockMs: 0,
  liveClockSnapshot: null,
  liveClockTimer: null,
  sport: null,
  periods: null,

  chatMessages: [],
  unreadChatCount: 0,
  lastChatSeenAt: Date.now(),
  lastChatSentAt: 0,

  viewerCount: 0,
  engagementsActive: false,
  liveEventsActive: false,
  chatEnabled: false,

  replayEvents: [],
  replayChat: [],
  replayReactions: [],
  replayIndex: 0,
  replayChatIndex: 0,
  replayReactionIndex: 0,
  replaySpeed: 1,
  replayPlaying: false,
  replayStartTime: null,
  replayStartAt: null,

  activeTab: 'plays',
  hasUserSelectedTab: false,
  unsubscribers: [],

  lastStatChange: null,
  scoringRun: { team: null, points: 0 },
  lastRunAnnounced: 0,
  hasVideoStream: false,
  teamEntitlement: { active: false, reason: 'not-loaded' },
  nativeCameraStream: null,
  nativeBroadcastStatus: BROADCAST_STREAM_STATUSES.SETUP_REQUIRED,
  nativeBroadcastError: '',
  lastResetAt: 0,
  videoPlayback: null,
  clipStartMs: null,
  clipEndMs: null,
  highlightReelPlaylist: [],
  highlightReelIndex: -1,
  highlightReelActive: false,
  selectedClipEvent: null,
  savingBroadcastSession: false,
  broadcastRsvp: null,
  broadcastSetupRequested: false,
  broadcastHeartbeatTimer: null
};

const playAnnouncer = createPlayAnnouncer();
const ACTIVE_LIVE_EVENTS_LIMIT = 20;

const els = {
  homeTeamName: q('#home-team-name'),
  awayTeamName: q('#away-team-name'),
  homeTeamPhoto: q('#home-team-photo'),
  awayTeamPhoto: q('#away-team-photo'),
  homeScore: q('#home-score'),
  awayScore: q('#away-score'),
  period: q('#period'),
  clock: q('#clock'),
  clockUnavailable: q('#clock-unavailable'),
  liveBadge: q('#live-badge'),
  viewerCount: q('#viewer-count'),
  connectionBanner: q('#connection-banner'),

  playsFeed: q('#plays-feed'),
  announcerToggle: q('#announcer-toggle'),
  announcerPause: q('#announcer-pause'),
  announcerStatus: q('#announcer-status'),
  statsList: q('#stats-list'),
  opponentStats: q('#opponent-stats'),
  playerTotalsStatus: q('#player-totals-status'),
  lineupOnCourt: q('#lineup-oncourt'),
  lineupBench: q('#lineup-bench'),

  chatPanel: q('#chat-panel'),
  chatMessages: q('#chat-messages'),
  chatForm: q('#chat-form'),
  chatInput: q('#chat-input'),
  chatBadge: q('#chat-badge'),
  chatAnonNotice: q('#chat-anon-notice'),
  anonName: q('#anon-name'),
  anonChange: q('#anon-change-btn'),
  anonEdit: q('#anon-edit'),
  anonInput: q('#anon-input'),
  anonSave: q('#anon-save'),
  anonCancel: q('#anon-cancel'),
  chatLockedNotice: q('#chat-locked-notice'),
  mentionMenu: q('#mention-menu'),
  mentionAllPlays: q('#mention-allplays'),
  aiThinking: q('#ai-thinking'),

  reactionsBar: q('#reactions-bar'),
  reactionsOverlay: q('#reactions-overlay'),

  replayControls: q('#replay-controls'),
  replayProgress: q('#replay-progress'),
  replayCurrent: q('#replay-current'),
  replayDuration: q('#replay-duration'),
  replayPlay: q('#replay-play'),
  replayGameLink: q('#replay-game-link'),
  replayReportLink: q('#replay-report-link'),
  overlayViewLink: q('#overlay-view-link'),
  overlayViewLinkLabel: q('#overlay-view-link-label'),
  watchReportBtn: q('#watch-report-btn'),
  shareGameBtn: q('#share-game-btn'),

  notLiveOverlay: q('#not-live-overlay'),
  endedOverlay: q('#ended-overlay'),
  watchReplayBtn: q('#watch-replay-btn'),
  finalScore: q('#final-score'),
  gameStartTime: q('#game-start-time'),

  mobileTabs: document.querySelectorAll('#mobile-tabs [data-tab]'),
  videoPanel: q('#video-panel'),
  playsPanel: q('#plays-panel'),
  statsPanel: q('#stats-panel'),
  chatPanelMobile: q('#chat-panel'),
  recordedReplayVideo: q('#recorded-replay-video'),
  videoPaywall: q('#video-paywall'),
  recordedReplayTools: q('#recorded-replay-tools'),
  recordedReplayMeta: q('#recorded-replay-meta'),
  highlightStartInput: q('#highlight-start-input'),
  highlightEndInput: q('#highlight-end-input'),
  highlightTitleInput: q('#highlight-title-input'),
  highlightPlayerTags: q('#highlight-player-tags'),
  highlightSetStart: q('#highlight-set-start'),
  highlightSetEnd: q('#highlight-set-end'),
  highlightShareBtn: q('#highlight-share-btn'),
  highlightSaveBtn: q('#highlight-save-btn'),
  highlightReelStart: q('#highlight-reel-start'),
  highlightReelStop: q('#highlight-reel-stop'),
  highlightReelStatus: q('#highlight-reel-status'),
  savedHighlightsList: q('#saved-highlights-list'),
  videoEmptyState: q('#video-empty-state'),
  streamScoreStatus: q('#stream-score-status'),
  gameClipsSection: q('#game-clips-section'),
  gameClipsList: q('#game-clips-list'),
  nativeCameraPanel: q('#native-camera-panel'),
  nativeCameraPreview: q('#native-camera-preview'),
  nativeCameraPlaceholder: q('#native-camera-placeholder'),
  broadcastSessionName: q('#broadcast-session-name'),
  nativeCameraStartBtn: q('#native-camera-start-btn'),
  nativeCameraBeginStreamBtn: q('#native-camera-begin-stream-btn'),
  nativeCameraStopBtn: q('#native-camera-stop-btn'),
  nativeCameraStatus: q('#native-camera-status'),
  nativeBroadcastState: q('#native-broadcast-state'),
  nativeBroadcastError: q('#native-broadcast-error'),
  nativeBroadcastErrorMessage: q('#native-broadcast-error-message'),
  nativeBroadcastRetryBtn: q('#native-broadcast-retry-btn'),
  gameMediaHub: q('#game-media-hub'),
  gameMediaHubContent: q('#game-media-hub-content'),
  attachClipModal: q('#attach-clip-modal'),
  attachClipForm: q('#attach-clip-form'),
  attachClipTitle: q('#attach-clip-title'),
  attachClipCaption: q('#attach-clip-caption'),
  attachClipUrl: q('#attach-clip-url'),
  attachClipFile: q('#attach-clip-file'),
  attachClipPlayers: q('#attach-clip-players'),
  attachClipError: q('#attach-clip-error'),
  attachClipCancel: q('#attach-clip-cancel'),
  attachClipSubmit: q('#attach-clip-submit')
};

const mentionState = { active: false, atPos: null };
const statKeyMap = {
  PTS: 'pts',
  POINTS: 'pts',
  REB: 'reb',
  AST: 'ast',
  STL: 'stl',
  BLK: 'blk',
  BLOCK: 'blk',
  TO: 'to',
  TOV: 'to',
  GOALS: 'goals',
  GOAL: 'goals',
  FOUL: 'fouls',
  FOULS: 'fouls',
  FLS: 'fouls'
};

function q(selector) {
  return document.querySelector(selector);
}

function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'fixed bottom-6 right-6 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg shadow-lg z-50';
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2000);
}

function buildShareText(mode, url) {
  const teamName = state.team?.name || 'Team';
  const opponent = resolveOpponentDisplayName(state.game);
  const dateLabel = formatShortDate(state.game?.date);
  const timeLabel = formatTime(state.game?.date);
  if (mode === 'report') {
    return `Game report: ${teamName} vs ${opponent}${dateLabel ? ` — ${dateLabel}` : ''}\n${url}`;
  }
  const when = dateLabel ? `${dateLabel}${timeLabel ? ` at ${timeLabel}` : ''}` : '';
  return `Watch ${teamName} vs ${opponent}${when ? ` — ${when}` : ''}\n${url}`;
}

function hasReplayExperienceAvailable() {
  const liveStatus = String(state.game?.liveStatus || '').trim().toLowerCase();
  const hasCompletedLiveReplay = hasCompletedReplayLifecycle(state.game)
    && ['completed', 'final'].includes(liveStatus);
  const hasRecordedReplay = state.videoPlayback?.isRecordedReplay === true
    && state.videoPlayback?.hasVideo === true;
  return hasCompletedLiveReplay || hasRecordedReplay;
}

function updateShareButton() {
  if (!els.shareGameBtn) return;
  const isCompleted = hasCompletedReplayLifecycle(state.game);
  const isReport = state.isReplay || isCompleted;
  const hasReplayPlayback = hasReplayExperienceAvailable();
  const hasLivePlayback = !state.isReplay && (
    hasActiveLiveLifecycle(state.game)
    || (
      state.videoPlayback?.hasVideo === true
      && state.videoPlayback?.isRecordedReplay !== true
      && state.videoPlayback?.isAttachedClip !== true
    )
  );
  els.shareGameBtn.textContent = isReport ? 'Share Report' : 'Share';
  if (els.overlayViewLink && state.teamId && state.gameId) {
    const replayParam = hasReplayPlayback ? '&replay=true' : '';
    els.overlayViewLink.href = `live-game-overlay.html?teamId=${encodeURIComponent(state.teamId)}&gameId=${encodeURIComponent(state.gameId)}${replayParam}`;
    els.overlayViewLink.classList.toggle('hidden', !hasReplayPlayback && !hasLivePlayback);
    els.overlayViewLink.setAttribute('aria-label', hasReplayPlayback ? 'Watch Replay' : 'Watch Live');
    if (els.overlayViewLinkLabel) {
      els.overlayViewLinkLabel.textContent = hasReplayPlayback ? 'Watch Replay' : 'Watch Live';
    }
  }
  if (els.replayReportLink) {
    const reportUrl = `game.html#teamId=${state.teamId}&gameId=${state.gameId}`;
    els.replayReportLink.href = reportUrl;
    els.replayReportLink.classList.toggle('hidden', !isReport);
  }
  if (els.watchReportBtn) {
    els.watchReportBtn.href = `game.html#teamId=${state.teamId}&gameId=${state.gameId}`;
  }
}

function canAttachScoreLinkedClips() {
  return state.team?.delegatedAccess?.full === true || hasFullTeamAccess(state.user, state.team);
}

function renderAnnouncerControls() {
  if (!els.announcerToggle || !els.announcerPause || !els.announcerStatus) return;
  const supported = playAnnouncer.isSupported();
  const enabled = playAnnouncer.isEnabled();
  const paused = playAnnouncer.isPaused();

  els.announcerToggle.disabled = !supported;
  els.announcerToggle.textContent = enabled ? 'Stop announcer' : 'Listen live';
  els.announcerToggle.classList.toggle('bg-teal', enabled);
  els.announcerToggle.classList.toggle('text-ink', enabled);
  els.announcerPause.classList.toggle('hidden', !enabled);
  els.announcerPause.textContent = paused ? 'Resume' : 'Pause';

  if (!supported) {
    els.announcerStatus.textContent = 'Play Announcer is not supported in this browser.';
  } else if (!enabled) {
    els.announcerStatus.textContent = 'Opt in to hear new plays during live games and replay.';
  } else if (paused) {
    els.announcerStatus.textContent = 'Announcer paused.';
  } else {
    els.announcerStatus.textContent = state.isReplay ? 'Replay announcer on.' : 'Live announcer on.';
  }
}

function initAnnouncerControls() {
  renderAnnouncerControls();
  if (els.announcerToggle) {
    els.announcerToggle.addEventListener('click', () => {
      playAnnouncer.setEnabled(!playAnnouncer.isEnabled());
      renderAnnouncerControls();
    });
  }
  if (els.announcerPause) {
    els.announcerPause.addEventListener('click', () => {
      playAnnouncer.setPaused(!playAnnouncer.isPaused());
      renderAnnouncerControls();
    });
  }
}

function announcePlayEvent(event, shouldAnnounce = true) {
  if (!shouldAnnounce) return;
  playAnnouncer.announceEvent(event, { playbackSessionId: state.isReplay ? 'replay' : 'live' });
}

function initTabs() {
  els.mobileTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      state.activeTab = tab.dataset.tab;
      state.hasUserSelectedTab = true;
      updateTabs();
    });
  });
  window.addEventListener('resize', updateTabs);
  updateTabs();
}

function updateTabs() {
  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  const visibility = computePanelVisibility({
    isMobile,
    activeTab: state.activeTab,
    hasVideoStream: state.hasVideoStream,
    shouldDefaultToVideo: !state.hasUserSelectedTab
  });
  state.activeTab = visibility.activeTab;

  els.videoPanel?.classList.toggle('hidden', visibility.videoHidden);
  els.playsPanel?.classList.toggle('hidden', visibility.playsHidden);
  els.statsPanel?.classList.toggle('hidden', visibility.statsHidden);
  els.chatPanel?.classList.toggle('hidden', visibility.chatHidden);

  if (!isMobile) return;

  els.mobileTabs.forEach(tab => {
    const active = tab.dataset.tab === state.activeTab;
    tab.classList.toggle('text-teal', active);
    tab.classList.toggle('border-teal', active);
    tab.classList.toggle('text-sand/50', !active);
    tab.classList.toggle('border-transparent', !active);
  });
}

function resolveVideoPlayback() {
  const playback = resolveReplayVideoOptions({
    team: state.team,
    game: state.game,
    players: state.players,
    isReplay: state.isReplay,
    clipStartMs: state.clipStartMs,
    clipEndMs: state.clipEndMs
  });
  if (playback?.hasVideo || state.game?.isPublicProjection !== true) {
    return playback;
  }
  return resolvePublicProjectionVideoOptions(state.game, {
    parentHost: window.location.hostname
  }) || playback;
}

function userCanUseNativeCamera() {
  return canAccessNativeCameraCapture({
    user: state.user,
    team: state.team,
    game: state.game,
    rsvp: state.broadcastRsvp
  }) && canSaveBroadcastSetupSession({
    user: state.user,
    team: state.team,
    game: state.game,
    rsvp: state.broadcastRsvp
  });
}

function setNativeCameraStatus(message, tone = 'muted') {
  if (!els.nativeCameraStatus) return;
  els.nativeCameraStatus.textContent = message;
  els.nativeCameraStatus.classList.toggle('text-coral', tone === 'error');
  els.nativeCameraStatus.classList.toggle('text-teal', tone === 'success');
  els.nativeCameraStatus.classList.toggle('text-sand/55', tone === 'muted');
}

function getNativeCameraReadiness() {
  const tracks = state.nativeCameraStream?.getTracks?.() || [];
  const isReadyTrack = (track, kind) => track?.kind === kind && track.enabled !== false && track.readyState !== 'ended';
  return {
    cameraReady: tracks.some(track => isReadyTrack(track, 'video')),
    microphoneReady: tracks.some(track => isReadyTrack(track, 'audio'))
  };
}

function renderNativeBroadcastControls() {
  const controls = resolveBroadcastStreamControlState({
    status: state.nativeBroadcastStatus,
    ...getNativeCameraReadiness()
  });
  if (els.nativeCameraBeginStreamBtn) {
    els.nativeCameraBeginStreamBtn.classList.toggle('hidden', !controls.showBegin);
    els.nativeCameraBeginStreamBtn.disabled = controls.beginDisabled;
    els.nativeCameraBeginStreamBtn.textContent = controls.status === BROADCAST_STREAM_STATUSES.STARTING
      ? 'Starting...'
      : 'Begin Streaming';
  }
  if (els.nativeBroadcastState) {
    els.nativeBroadcastState.textContent = controls.label;
    els.nativeBroadcastState.dataset.state = controls.status;
    els.nativeBroadcastState.classList.toggle('text-coral', controls.status === BROADCAST_STREAM_STATUSES.FAILED);
    els.nativeBroadcastState.classList.toggle('text-teal', controls.status === BROADCAST_STREAM_STATUSES.READY);
    els.nativeBroadcastState.classList.toggle('text-red-400', controls.isLive);
  }
  els.nativeBroadcastError?.classList.toggle('hidden', controls.status !== BROADCAST_STREAM_STATUSES.FAILED);
  els.nativeBroadcastRetryBtn?.classList.toggle('hidden', !controls.showRetry);
  if (els.nativeCameraStopBtn) {
    els.nativeCameraStopBtn.textContent = controls.isLive ? 'Stop Device Stream' : 'Stop Preview';
  }
  if (els.nativeBroadcastErrorMessage && state.nativeBroadcastError) {
    els.nativeBroadcastErrorMessage.textContent = state.nativeBroadcastError;
  }
}

function setNativeBroadcastStatus(status, errorMessage = '') {
  state.nativeBroadcastStatus = status;
  state.nativeBroadcastError = errorMessage;
  renderNativeBroadcastControls();
}

function bindNativeCameraTrackRecovery(stream) {
  stream?.getTracks?.().forEach(track => {
    track.addEventListener?.('ended', () => {
      if (state.nativeCameraStream !== stream) return;
      const readiness = getNativeCameraReadiness();
      if (readiness.cameraReady && readiness.microphoneReady) return;
      const message = 'Camera or microphone access ended. Retry to restore setup and start again.';
      stopBroadcastHeartbeat();
      setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.FAILED, message);
      setNativeCameraStatus(message, 'error');
      void saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.FAILED).catch((error) => {
        console.warn('Failed to save ended device stream status:', error);
      });
    }, { once: true });
  });
}

function getDefaultBroadcastSessionName() {
  const teamName = state.team?.name || 'Team';
  const opponent = resolveOpponentDisplayName(state.game);
  return `${teamName}${opponent ? ` vs ${opponent}` : ''} broadcast setup`;
}

function getBroadcastSessionName() {
  return (els.broadcastSessionName?.value || '').trim() || getDefaultBroadcastSessionName();
}

function renderBroadcastSessionName() {
  if (!els.broadcastSessionName || els.broadcastSessionName.value.trim()) return;
  els.broadcastSessionName.value = state.game?.broadcastSession?.name || getDefaultBroadcastSessionName();
}

async function saveBroadcastSetupSession(status, options = {}) {
  if (!state.teamId || !state.gameId || !userCanUseNativeCamera()) {
    throw new Error('You do not have permission to save broadcast setup for this game.');
  }
  const setupSession = buildBroadcastSetupSession({
    existingSession: state.game?.broadcastSession,
    sessionName: getBroadcastSessionName(),
    user: state.user,
    status,
    provider: state.game?.broadcastSession?.provider || resolveBroadcastProviderMetadata(state.team),
    permissions: options.permissions || {},
    errorMessage: options.errorMessage || ''
  });
  const session = status === BROADCAST_SETUP_STATUSES.READY
    ? buildBroadcastRuntimeSession({ existingSession: setupSession, status: BROADCAST_STREAM_STATUSES.READY, user: state.user })
    : setupSession;
  state.savingBroadcastSession = true;
  try {
    await updateGame(state.teamId, state.gameId, {
      broadcastSession: session,
      updatedAt: new Date()
    });
    state.game = {
      ...(state.game || {}),
      broadcastSession: session,
      updatedAt: new Date()
    };
  } finally {
    state.savingBroadcastSession = false;
  }
  return session;
}

async function saveBroadcastRuntimeStatus(status) {
  if (!state.teamId || !state.gameId || !userCanUseNativeCamera()) {
    throw new Error('You do not have permission to update broadcast status for this game.');
  }
  const session = buildBroadcastRuntimeSession({
    existingSession: state.game?.broadcastSession,
    status,
    user: state.user
  });
  if (!session) throw new Error('Complete broadcast setup before updating stream status.');
  await updateGame(state.teamId, state.gameId, {
    broadcastSession: session,
    updatedAt: new Date()
  });
  state.game = {
    ...(state.game || {}),
    broadcastSession: session,
    updatedAt: new Date()
  };
  return session;
}

function stopBroadcastHeartbeat() {
  if (state.broadcastHeartbeatTimer !== null) {
    window.clearInterval(state.broadcastHeartbeatTimer);
    state.broadcastHeartbeatTimer = null;
  }
}

function startBroadcastHeartbeat() {
  stopBroadcastHeartbeat();
  state.broadcastHeartbeatTimer = window.setInterval(() => {
    if (state.nativeBroadcastStatus !== BROADCAST_STREAM_STATUSES.LIVE) {
      stopBroadcastHeartbeat();
      return;
    }
    void saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.LIVE).catch((error) => {
      console.warn('Failed to renew device stream lease:', error);
    });
  }, BROADCAST_STREAM_HEARTBEAT_MS);
}

async function saveAbortedNativeBroadcastStart(status, warningMessage) {
  stopBroadcastHeartbeat();
  try {
    await saveBroadcastRuntimeStatus(status);
  } catch (saveError) {
    console.warn(warningMessage, saveError);
  }
}

function stopNativeCameraPreview() {
  stopBroadcastHeartbeat();
  if (state.nativeCameraStream) {
    const stream = state.nativeCameraStream;
    state.nativeCameraStream = null;
    stream.getTracks().forEach(track => track.stop());
  }
  if (els.nativeCameraPreview) {
    els.nativeCameraPreview.pause();
    els.nativeCameraPreview.srcObject = null;
    els.nativeCameraPreview.classList.add('hidden');
  }
  els.nativeCameraPlaceholder?.classList.remove('hidden');
  els.nativeCameraStopBtn?.classList.add('hidden');
  els.nativeCameraStartBtn?.removeAttribute('disabled');
  setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.SETUP_REQUIRED);
}

function updateNativeCameraPanel() {
  const canUseNativeCamera = userCanUseNativeCamera();
  els.nativeCameraPanel?.classList.toggle('hidden', !canUseNativeCamera);
  if (!canUseNativeCamera) {
    stopNativeCameraPreview();
    return;
  }
  renderBroadcastSessionName();
  renderNativeBroadcastControls();
  if (!state.nativeCameraStream) {
    const session = state.game?.broadcastSession;
    if (session?.status === BROADCAST_SETUP_STATUSES.READY) {
      setNativeCameraStatus(`${session.name || 'Broadcast setup'} has saved camera and microphone setup. Start Camera/Mic Setup to restore the preview before beginning the device stream.`, 'success');
    } else if (session?.status === BROADCAST_SETUP_STATUSES.FAILED) {
      setNativeCameraStatus('Previous setup could not verify camera or microphone access. Retry when permissions are fixed.', 'error');
    } else {
      setNativeCameraStatus('Camera and microphone permission required before setup can be saved.');
    }
  }
}

function getNativeCameraRecoveryMessage(error) {
  if (!navigator.mediaDevices?.getUserMedia) {
    return 'Camera access is unavailable in this browser. Use a modern mobile browser over HTTPS and try again.';
  }
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Camera or microphone permission was denied. Allow camera and microphone access in your browser settings, then try again.';
  }
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') {
    return 'No usable camera or microphone was found. Check that the device is connected and not already in use.';
  }
  return 'Camera access failed. Check browser permissions, close other apps using the camera, and try again.';
}

async function startNativeCameraPreview() {
  if (!userCanUseNativeCamera()) return;
  stopNativeCameraPreview();
  if (!navigator.mediaDevices?.getUserMedia) {
    setNativeCameraStatus(getNativeCameraRecoveryMessage(), 'error');
    return;
  }

  try {
    els.nativeCameraStartBtn?.setAttribute('disabled', 'disabled');
    setNativeCameraStatus('Checking camera and microphone permissions...');
    try {
      await saveBroadcastSetupSession(BROADCAST_SETUP_STATUSES.CHECKING, {
        permissions: { camera: false, microphone: false }
      });
    } catch (saveError) {
      console.warn('Failed to save broadcast setup checking state:', saveError);
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: true
    });
    state.nativeCameraStream = stream;
    bindNativeCameraTrackRecovery(stream);
    if (els.nativeCameraPreview) {
      els.nativeCameraPreview.srcObject = stream;
      els.nativeCameraPreview.classList.remove('hidden');
      await els.nativeCameraPreview.play().catch(() => {});
    }
    els.nativeCameraPlaceholder?.classList.add('hidden');
    els.nativeCameraStopBtn?.classList.remove('hidden');
    els.nativeCameraStartBtn?.removeAttribute('disabled');
    try {
      await saveBroadcastSetupSession(BROADCAST_SETUP_STATUSES.READY, {
        permissions: { camera: true, microphone: true }
      });
      setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.READY);
      setNativeCameraStatus('Camera and microphone verified. Select Begin Streaming to start the live device preview; no external ingest or recording will start.', 'success');
    } catch (saveError) {
      console.warn('Failed to save broadcast setup ready state:', saveError);
      setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.SETUP_REQUIRED);
      setNativeCameraStatus('Camera and microphone verified, but the broadcast session status could not be saved. Retry setup before game time.', 'error');
    }
  } catch (error) {
    console.warn('Native camera preview failed:', error);
    stopNativeCameraPreview();
    const recoveryMessage = getNativeCameraRecoveryMessage(error);
    try {
      await saveBroadcastSetupSession(BROADCAST_SETUP_STATUSES.FAILED, {
        permissions: { camera: false, microphone: false },
        errorMessage: recoveryMessage
      });
    } catch (saveError) {
      console.warn('Failed to save broadcast setup failure state:', saveError);
    }
    setNativeCameraStatus(`${recoveryMessage} Retry broadcast setup after fixing permissions.`, 'error');
  }
}

async function beginNativeBroadcastStream() {
  if (!userCanUseNativeCamera()) return;
  if (
    state.nativeBroadcastStatus === BROADCAST_STREAM_STATUSES.STARTING ||
    state.nativeBroadcastStatus === BROADCAST_STREAM_STATUSES.LIVE
  ) return;
  const stream = state.nativeCameraStream;
  const readiness = getNativeCameraReadiness();
  if (!readiness.cameraReady || !readiness.microphoneReady || !stream) {
    const message = 'Camera and microphone are no longer ready. Retry to restore setup and start again.';
    setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.FAILED, message);
    setNativeCameraStatus(message, 'error');
    return;
  }

  setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.STARTING);
  setNativeCameraStatus('Starting the live device stream...');
  try {
    await saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.STARTING);
    if (!els.nativeCameraPreview) throw new Error('Camera preview is unavailable.');
    if (els.nativeCameraPreview.srcObject !== stream) {
      els.nativeCameraPreview.srcObject = stream;
    }
    await els.nativeCameraPreview.play();
    if (state.nativeCameraStream !== stream || els.nativeCameraPreview.srcObject !== stream) {
      await saveAbortedNativeBroadcastStart(
        BROADCAST_STREAM_STATUSES.READY,
        'Failed to clear aborted device stream start status:'
      );
      if (state.nativeBroadcastStatus === BROADCAST_STREAM_STATUSES.STARTING) {
        setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.READY);
      }
      return;
    }
    const postPlayReadiness = getNativeCameraReadiness();
    if (!postPlayReadiness.cameraReady || !postPlayReadiness.microphoneReady) {
      const message = 'Camera and microphone are no longer ready. Retry to restore setup and start again.';
      setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.FAILED, message);
      setNativeCameraStatus(message, 'error');
      await saveAbortedNativeBroadcastStart(
        BROADCAST_STREAM_STATUSES.FAILED,
        'Failed to save aborted device stream failure status:'
      );
      return;
    }
    await saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.LIVE);
    startBroadcastHeartbeat();
    setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.LIVE);
    setNativeCameraStatus('Live device stream is running from this preview. No backend ingest or cloud recording is active.', 'success');
  } catch (error) {
    stopBroadcastHeartbeat();
    console.warn('Failed to begin live device stream:', error);
    const message = 'The live device stream could not start. Check the preview and retry without refreshing the page.';
    setNativeBroadcastStatus(BROADCAST_STREAM_STATUSES.FAILED, message);
    setNativeCameraStatus(message, 'error');
    void saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.FAILED).catch((saveError) => {
      console.warn('Failed to save device stream failure status:', saveError);
    });
  }
}

async function retryNativeBroadcastStream() {
  const readiness = getNativeCameraReadiness();
  if (readiness.cameraReady && readiness.microphoneReady) {
    await beginNativeBroadcastStream();
    return;
  }
  await startNativeCameraPreview();
  if (state.nativeBroadcastStatus === BROADCAST_STREAM_STATUSES.READY) {
    await beginNativeBroadcastStream();
  }
}

function initNativeCameraControls() {
  if (els.nativeCameraStartBtn && !els.nativeCameraStartBtn.dataset.bound) {
    els.nativeCameraStartBtn.dataset.bound = 'true';
    els.nativeCameraStartBtn.addEventListener('click', startNativeCameraPreview);
  }
  if (els.nativeCameraStopBtn && !els.nativeCameraStopBtn.dataset.bound) {
    els.nativeCameraStopBtn.dataset.bound = 'true';
    els.nativeCameraStopBtn.addEventListener('click', async () => {
      const wasLive = state.nativeBroadcastStatus === BROADCAST_STREAM_STATUSES.LIVE;
      stopNativeCameraPreview();
      setNativeCameraStatus('Native camera preview stopped.');
      if (wasLive) {
        await saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.READY).catch((error) => {
          console.warn('Failed to save stopped device stream status:', error);
        });
      }
    });
  }
  if (els.nativeCameraBeginStreamBtn && !els.nativeCameraBeginStreamBtn.dataset.bound) {
    els.nativeCameraBeginStreamBtn.dataset.bound = 'true';
    els.nativeCameraBeginStreamBtn.addEventListener('click', beginNativeBroadcastStream);
  }
  if (els.nativeBroadcastRetryBtn && !els.nativeBroadcastRetryBtn.dataset.bound) {
    els.nativeBroadcastRetryBtn.dataset.bound = 'true';
    els.nativeBroadcastRetryBtn.addEventListener('click', retryNativeBroadcastStream);
  }
  renderNativeBroadcastControls();
  window.addEventListener('pagehide', () => {
    const wasLive = state.nativeBroadcastStatus === BROADCAST_STREAM_STATUSES.LIVE;
    stopNativeCameraPreview();
    // This is best-effort cleanup only. The bounded live lease expires even if
    // the browser discards this write while navigating away or losing power.
    if (wasLive) {
      void saveBroadcastRuntimeStatus(BROADCAST_STREAM_STATUSES.READY).catch(() => {});
    }
  }, { once: true });
}

let replayPlaybackRequestId = 0;
let replayPlaybackProjection = null;
let replayPlaybackRevalidator = null;
function refreshVideoPanel(options) {
  return replayPlaybackRevalidator
    ? replayPlaybackRevalidator.refresh()
    : refreshVideoPanelNow(options);
}
async function refreshVideoPanelNow({ force = false } = {}) {
  const requestId = ++replayPlaybackRequestId;
  let nextPlayback = resolveVideoPlayback();
  const projectedPlaybackMetadata = {
    savedHighlights: nextPlayback?.savedHighlights,
    mediaHub: nextPlayback?.mediaHub,
    gameClips: nextPlayback?.gameClips
  };
  if (state.game?.isPublicProjection === true && (state.game?.hasRecordedReplay === true
      || (typeof state.game?.hasRecordedReplay !== 'boolean' && !state.game?.videoUrl))
      && hasCompletedReplayLifecycle(state.game)) {
    const unavailable = {
      mode: 'none', hasVideo: false, sourceUrl: null, publicUrl: null,
      replayState: { status: 'unavailable', message: 'Checking replay access…' }
    };
    // Polls revalidate access even when the projection is unchanged. Keep the
    // current player during that lookup; changed data and raw auth events clear
    // it immediately, and a denied/failed result clears it below.
    const projection = JSON.stringify(state.game);
    if (projection !== replayPlaybackProjection) setupVideoPanel(unavailable);
    replayPlaybackProjection = projection;
    try {
      const { resolveAuthorizedReplayPlayback } = await import('./game-replay-playback.js?v=8');
      if (requestId !== replayPlaybackRequestId) return false;
      const authorizedPlayback = await resolveAuthorizedReplayPlayback({
        teamId: state.teamId, gameId: state.gameId,
        clipStartMs: state.clipStartMs, clipEndMs: state.clipEndMs
      });
      nextPlayback = {
        ...authorizedPlayback,
        savedHighlights: authorizedPlayback.savedHighlights ?? projectedPlaybackMetadata.savedHighlights,
        mediaHub: authorizedPlayback.mediaHub ?? projectedPlaybackMetadata.mediaHub,
        gameClips: authorizedPlayback.gameClips ?? projectedPlaybackMetadata.gameClips
      };
    } catch {
      nextPlayback = { ...unavailable, replayState: { status: 'unavailable', message: 'Replay video is temporarily unavailable. Reload to try again.' } };
    }
    if (requestId !== replayPlaybackRequestId) return false;
  }
  renderStreamScoreStatus();
  if (!force && !shouldReloadVideoPlayback(state.videoPlayback, nextPlayback)) {
    state.videoPlayback = nextPlayback;
    const recordedReplayGateEnabled = state.videoPlayback?.isPublicProjectionVideo !== true
      && isRecordedReplayTeamPassGateEnabled({ game: state.game, team: state.team });
    const videoUnlocked = canAccessPremiumFanFeature(TEAM_PASS_FEATURES.RECORDED_REPLAY, state.teamEntitlement);
    const isGatedRecordedReplay = state.videoPlayback?.isRecordedReplay === true && recordedReplayGateEnabled && !videoUnlocked;
    const hasStreamScoreContext = Boolean(buildStreamScoreContext(state.game));
    const shouldShowVideoPanel = Boolean(
      isGatedRecordedReplay ||
      userCanUseNativeCamera() ||
      hasMediaHubContent(state.videoPlayback?.mediaHub) ||
      state.videoPlayback?.gameClips?.length ||
      state.videoPlayback?.replayState ||
      hasStreamScoreContext
    );
    state.hasVideoStream = Boolean(state.videoPlayback?.hasVideo || shouldShowVideoPanel);
    const videoTab = document.querySelector('#mobile-tabs [data-tab="video"]');
    if (videoTab) videoTab.classList.toggle('hidden', !state.hasVideoStream);
    renderRecordedReplayTools();
    renderGameMediaHub();
    renderReplayAvailabilityState({ shouldShowVideoPanel });
    updateTabs();
    return false;
  }
  setupVideoPanel(nextPlayback);
  return true;
}

function setupVideoPanel(nextPlayback = resolveVideoPlayback()) {
  const videoTab = document.querySelector('#mobile-tabs [data-tab="video"]');
  const extLink = document.getElementById('stream-external-link');
  const iframe = document.getElementById('youtube-stream-iframe');
  const recordedVideo = els.recordedReplayVideo;
  const previousPlayback = state.videoPlayback;
  const shouldReloadPlayback = shouldReloadVideoPlayback(previousPlayback, nextPlayback);
  if (shouldReloadPlayback && state.highlightReelActive) {
    stopHighlightReel();
  }
  state.videoPlayback = nextPlayback;
  if (iframe) {
    iframe.title = state.videoPlayback?.isRecordedReplay === true
      ? 'Game replay video'
      : 'Live stream';
  }
  const recordedReplayGateEnabled = state.videoPlayback?.isPublicProjectionVideo !== true
    && isRecordedReplayTeamPassGateEnabled({ game: state.game, team: state.team });
  const videoUnlocked = canAccessPremiumFanFeature(TEAM_PASS_FEATURES.RECORDED_REPLAY, state.teamEntitlement);
  const isGatedRecordedReplay = state.videoPlayback?.isRecordedReplay === true && recordedReplayGateEnabled && !videoUnlocked;
  const canUseNativeCamera = userCanUseNativeCamera();
  const hasMediaHub = hasMediaHubContent(state.videoPlayback?.mediaHub);
  const hasGameClips = Boolean(state.videoPlayback?.gameClips?.length);
  const hasReplayAvailabilityState = Boolean(state.videoPlayback?.replayState);
  const hasStreamScoreContext = Boolean(buildStreamScoreContext(state.game));
  const shouldShowVideoPanel = isGatedRecordedReplay || canUseNativeCamera || hasMediaHub || hasGameClips || hasReplayAvailabilityState || hasStreamScoreContext;
  state.hasVideoStream = Boolean(state.videoPlayback?.hasVideo || shouldShowVideoPanel);
  renderStreamScoreStatus();
  updateNativeCameraPanel();
  renderGameClips();

  if (els.videoPaywall) {
    els.videoPaywall.classList.toggle('hidden', !isGatedRecordedReplay);
  }

  if (isGatedRecordedReplay) {
    if (recordedVideo) {
      recordedVideo.pause();
      if (recordedVideo.currentSrc || recordedVideo.getAttribute('src')) {
        recordedVideo.removeAttribute('src');
        recordedVideo.load();
      }
      recordedVideo.classList.add('hidden');
    }
    if (iframe) {
      if (iframe.getAttribute('src')) iframe.src = '';
      iframe.classList.add('hidden');
    }
    els.recordedReplayTools?.classList.add('hidden');
    if (videoTab) videoTab.classList.remove('hidden');
    if (extLink) {
      extLink.classList.add('hidden');
      extLink.removeAttribute('href');
    }
  } else if (state.videoPlayback?.mode === 'recorded') {
    if (iframe) {
      if (iframe.getAttribute('src')) iframe.src = '';
      iframe.classList.add('hidden');
    }
    if (recordedVideo) {
      if (shouldReloadPlayback) {
        recordedVideo.src = state.videoPlayback.sourceUrl || '';
      }
      recordedVideo.poster = state.videoPlayback.posterUrl || '';
      if (!isGatedRecordedReplay) {
        recordedVideo.classList.remove('hidden');
      }
      recordedVideo.removeAttribute('hidden');
    }
    renderRecordedReplayTools();
    if (videoTab) videoTab.classList.remove('hidden');
    if (extLink && state.videoPlayback.publicUrl) {
      extLink.href = state.videoPlayback.publicUrl;
      extLink.textContent = state.videoPlayback.publicLabel || 'Open replay video ↗';
      extLink.classList.remove('hidden');
    } else if (extLink) {
      extLink.classList.add('hidden');
      extLink.removeAttribute('href');
    }
  } else if (state.videoPlayback?.mode === 'embed') {
    els.videoPaywall?.classList.add('hidden');
    if (recordedVideo) {
      recordedVideo.pause();
      if (recordedVideo.currentSrc || recordedVideo.getAttribute('src')) {
        recordedVideo.removeAttribute('src');
        recordedVideo.load();
      }
      recordedVideo.classList.add('hidden');
    }
    els.recordedReplayTools?.classList.add('hidden');
    if (iframe) {
      if (shouldReloadPlayback) {
        iframe.src = state.videoPlayback.sourceUrl || '';
      }
      iframe.classList.remove('hidden');
    }
    if (videoTab) videoTab.classList.remove('hidden');
    if (extLink && state.videoPlayback.publicUrl) {
      extLink.href = state.videoPlayback.publicUrl;
      extLink.textContent = state.videoPlayback.publicLabel || '';
      extLink.classList.remove('hidden');
    }
  } else {
    els.videoPaywall?.classList.add('hidden');
    if (recordedVideo) {
      recordedVideo.pause();
      if (recordedVideo.currentSrc || recordedVideo.getAttribute('src')) {
        recordedVideo.removeAttribute('src');
        recordedVideo.load();
      }
      recordedVideo.classList.add('hidden');
    }
    if (iframe) {
      if (iframe.getAttribute('src')) iframe.src = '';
      iframe.classList.add('hidden');
    }
    els.recordedReplayTools?.classList.add('hidden');
    els.videoPanel?.classList.toggle('hidden', !shouldShowVideoPanel);
    if (videoTab) videoTab.classList.toggle('hidden', !shouldShowVideoPanel);
    if (extLink) {
      extLink.classList.add('hidden');
      extLink.removeAttribute('href');
    }
    if (state.activeTab === 'video' && !shouldShowVideoPanel) state.activeTab = 'plays';
  }

  renderReplayAvailabilityState({ shouldShowVideoPanel });

  renderGameMediaHub();
  updateTabs();
}

function renderReplayAvailabilityState({ shouldShowVideoPanel = false } = {}) {
  if (!els.videoEmptyState) return;
  const replayState = state.videoPlayback?.replayState;
  if (replayState && state.videoPlayback?.mode === 'none') {
    els.videoEmptyState.innerHTML = `
      <p class="text-[11px] uppercase tracking-[0.25em] text-teal/70">Replay</p>
      <h2 class="mt-2 text-lg font-display font-bold text-sand">${escapeHtml(replayState.title)}</h2>
      <p class="mt-2 text-sm text-sand/70">${escapeHtml(replayState.message)}</p>
    `;
    els.videoEmptyState.classList.remove('hidden');
    return;
  }

  els.videoEmptyState.textContent = 'No game video yet. Clips shared for this game will appear here.';
  els.videoEmptyState.classList.toggle('hidden', state.videoPlayback?.mode !== 'none' || shouldShowVideoPanel);
}

function renderStreamScoreStatus() {
  if (!els.streamScoreStatus) return;
  const context = buildStreamScoreContext(state.game);
  if (!context) {
    els.streamScoreStatus.classList.add('hidden');
    els.streamScoreStatus.textContent = '';
    return;
  }
  const provider = context.providerName ? `${context.providerName} · ` : '';
  const status = String(context.streamStatus || 'stream setup').replace(/[_-]+/g, ' ');
  const scoreUpdated = context.scoreUpdatedAt ? ' · score timestamp saved' : '';
  els.streamScoreStatus.textContent = `${provider}${status} · score ${context.score.home}-${context.score.away}${scoreUpdated}`;
  els.streamScoreStatus.classList.remove('hidden');
}

function hasMediaHubContent(mediaHub) {
  return Boolean(mediaHub?.liveStream || mediaHub?.replay || mediaHub?.highlights?.length);
}

function buildMediaHubHighlightUrl(clip) {
  if (clip?.videoUrl) return clip.videoUrl;
  if (!canPlayMediaHubHighlight(clip)) return null;
  return buildHighlightShareUrl({
    origin: 'https://share.allplays.ai',
    pathname: '/watch',
    teamId: state.teamId,
    gameId: state.gameId,
    startMs: clip.startMs,
    endMs: clip.endMs
  });
}

function buildSafeMediaHubHighlightUrl(clip) {
  const clipUrl = buildMediaHubHighlightUrl(clip);
  return clipUrl && isSafeUrl(clipUrl) ? clipUrl : null;
}

function areEquivalentVideoUrls(left, right) {
  if (!left || !right) return false;
  try {
    return new URL(left, window.location.href).href === new URL(right, window.location.href).href;
  } catch (error) {
    return String(left).trim() === String(right).trim();
  }
}

function isActiveMediaHubReplaySource() {
  return areEquivalentVideoUrls(
    state.videoPlayback?.sourceUrl,
    state.videoPlayback?.mediaHub?.replay?.sourceUrl
  );
}

function canPlayMediaHubHighlight(clip) {
  return Boolean(
    state.videoPlayback?.mode === 'recorded' &&
    state.videoPlayback?.sourceUrl &&
    state.videoPlayback?.mediaHub?.replay &&
    isActiveMediaHubReplaySource() &&
    Number.isFinite(clip?.startMs) &&
    Number.isFinite(clip?.endMs)
  );
}

function getHighlightPlayerLabels(clip) {
  const labels = [];
  if (Array.isArray(clip?.taggedPlayerIds)) {
    labels.push(...clip.taggedPlayerIds.map(getPlayerNameById).filter(Boolean));
  }
  if (Array.isArray(clip?.players)) {
    labels.push(...clip.players.map(player => {
      if (typeof player === 'string') return player;
      const number = player?.number || player?.jerseyNumber || '';
      return [number ? `#${number}` : '', player?.name || player?.displayName || player?.id || ''].filter(Boolean).join(' ');
    }).filter(Boolean));
  }
  return [...new Set(labels)];
}

function formatHighlightDuration(clip) {
  if (!Number.isFinite(clip?.startMs) || !Number.isFinite(clip?.endMs) || clip.endMs <= clip.startMs) return '';
  return `${Math.round((clip.endMs - clip.startMs) / 1000)}s`;
}

function renderHighlightContextMeta(clip) {
  const pieces = [
    Number.isFinite(clip?.startMs) ? formatVideoTimestamp(clip.startMs) : null,
    formatHighlightDuration(clip),
    clip?.period,
    clip?.gameTime,
    clip?.description && clip.description !== clip.title ? clip.description : null
  ].filter(Boolean);
  const players = getHighlightPlayerLabels(clip);
  const meta = pieces.length
    ? `<span class="block text-xs text-sand/55">${escapeHtml(pieces.join(' · '))}</span>`
    : '';
  const tags = players.length
    ? `<span class="mt-2 flex flex-wrap gap-1">${players.map(name => `<span class="rounded-full border border-teal/25 px-2 py-0.5 text-[11px] text-teal">${escapeHtml(name)}</span>`).join('')}</span>`
    : '';
  return `${meta}${tags}`;
}

function renderGameMediaHub() {
  if (!els.gameMediaHub || !els.gameMediaHubContent) return;
  const mediaHub = state.videoPlayback?.mediaHub || {};
  if (!hasMediaHubContent(mediaHub)) {
    els.gameMediaHub.classList.add('hidden');
    els.gameMediaHubContent.innerHTML = '';
    return;
  }

  const sections = [];
  if (mediaHub.liveStream) {
    sections.push(`
      <div class="rounded-lg border border-teal/15 bg-ink/45 px-3 py-2">
        <div class="text-[11px] uppercase tracking-[0.2em] text-teal/70">Live stream</div>
        <div class="mt-1 flex items-center justify-between gap-3">
          <span class="text-sm text-sand/75">External provider stream</span>
          ${mediaHub.liveStream.publicUrl ? `<a href="${escapeHtml(mediaHub.liveStream.publicUrl)}" target="_blank" rel="noopener noreferrer" class="text-xs text-teal hover:text-teal/80">${escapeHtml(mediaHub.liveStream.publicLabel || 'Open stream ↗')}</a>` : '<span class="text-xs text-sand/45">Embedded above</span>'}
        </div>
      </div>
    `);
  }
  if (mediaHub.replay) {
    const replayUrl = `live-game-overlay.html?teamId=${encodeURIComponent(state.teamId)}&gameId=${encodeURIComponent(state.gameId)}&replay=true`;
    sections.push(`
      <div class="rounded-lg border border-teal/15 bg-ink/45 px-3 py-2">
        <div class="text-[11px] uppercase tracking-[0.2em] text-teal/70">Replay</div>
        <div class="mt-1 flex items-center justify-between gap-3">
          <span class="text-sm text-sand/75">${escapeHtml(mediaHub.replay.title || 'Recorded game replay')}</span>
          <a href="${escapeHtml(replayUrl)}" class="text-xs text-teal hover:text-teal/80">Watch replay</a>
        </div>
      </div>
    `);
  }
  if (mediaHub.highlights?.length) {
    const highlights = mediaHub.highlights.map((clip, index) => {
      const clipUrl = buildSafeMediaHubHighlightUrl(clip);
      const canSeekReplay = canPlayMediaHubHighlight(clip);
      const playbackControl = canSeekReplay
        ? `<button type="button" data-media-highlight-play-index="${index}" class="text-xs text-teal hover:text-teal/80">Play</button>`
        : '<span class="text-xs text-sand/45">Replay unavailable</span>';
      return `
        <div class="rounded-lg border border-teal/15 bg-ink/45 px-3 py-2">
          <div class="flex items-start justify-between gap-3">
            <div>
              <div class="text-sm font-medium text-sand">${escapeHtml(clip.title || `Highlight ${index + 1}`)}</div>
              ${renderHighlightContextMeta(clip)}
            </div>
            <div class="flex shrink-0 gap-2">
              ${clipUrl ? `${playbackControl}<button type="button" data-media-highlight-index="${index}" class="text-xs text-teal hover:text-teal/80">Copy</button>` : playbackControl}
            </div>
          </div>
        </div>
      `;
    }).join('');
    sections.push(`
      <div>
        <div class="mb-2 text-[11px] uppercase tracking-[0.2em] text-teal/70">Saved highlights</div>
        <div class="space-y-2">${highlights}</div>
      </div>
    `);
  } else {
    sections.push('<div class="rounded-lg border border-dashed border-teal/20 px-3 py-3 text-sm text-sand/50">No replay highlights have been saved for this game yet.</div>');
  }

  els.gameMediaHubContent.innerHTML = sections.join('');
  els.gameMediaHub.classList.remove('hidden');
}

function formatVideoTimestamp(ms) {
  const totalSeconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function getCurrentReplayVideoDurationMs() {
  const video = els.recordedReplayVideo;
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    return Math.round(video.duration * 1000);
  }
  return state.videoPlayback?.durationMs ?? null;
}

function getPlayerDisplayName(player) {
  const number = player?.num || player?.number || player?.playerNumber || '';
  const name = player?.name || player?.displayName || 'Player';
  return `${number ? `#${number} ` : ''}${name}`;
}

function getPlayerNameById(playerId) {
  const player = state.players.find(p => p.id === playerId);
  return player ? getPlayerDisplayName(player) : null;
}

function getSelectedTaggedPlayerIds() {
  if (!els.highlightPlayerTags) return [];
  return Array.from(els.highlightPlayerTags.selectedOptions).map(option => option.value).filter(Boolean);
}

function setSelectedTaggedPlayerIds(taggedPlayerIds = []) {
  if (!els.highlightPlayerTags) return;
  const selectedIds = new Set(Array.isArray(taggedPlayerIds) ? taggedPlayerIds : []);
  Array.from(els.highlightPlayerTags.options).forEach(option => {
    option.selected = selectedIds.has(option.value);
  });
}

function renderHighlightPlayerTagOptions() {
  if (!els.highlightPlayerTags) return;
  const selectedIds = new Set(getSelectedTaggedPlayerIds());
  els.highlightPlayerTags.innerHTML = state.players
    .map(player => {
      if (!player?.id) return '';
      const selected = selectedIds.has(player.id) ? ' selected' : '';
      return `<option value="${escapeHtml(player.id)}"${selected}>${escapeHtml(getPlayerDisplayName(player))}</option>`;
    })
    .join('');
  els.highlightPlayerTags.disabled = !state.players.length;
}

function getHighlightDraftFromInputs() {
  return createHighlightClipDraft({
    startMs: Number(els.highlightStartInput?.value || 0) * 1000,
    endMs: Number(els.highlightEndInput?.value || 0) * 1000,
    durationMs: getCurrentReplayVideoDurationMs(),
    title: els.highlightTitleInput?.value || '',
    taggedPlayerIds: getSelectedTaggedPlayerIds()
  });
}

function syncHighlightUrl(startMs, endMs) {
  const url = new URL(window.location.href);
  url.searchParams.set('teamId', state.teamId);
  url.searchParams.set('gameId', state.gameId);
  url.searchParams.set('replay', state.isReplay ? 'true' : 'false');
  if (Number.isFinite(startMs)) {
    url.searchParams.set('clipStart', `${Math.max(0, Math.round(startMs))}`);
  } else {
    url.searchParams.delete('clipStart');
  }
  if (Number.isFinite(endMs)) {
    url.searchParams.set('clipEnd', `${Math.max(0, Math.round(endMs))}`);
  } else {
    url.searchParams.delete('clipEnd');
  }
  window.history.replaceState({}, '', url.toString());
}

function applyHighlightSelection(clip, { updateHistory = true, autoplay = false } = {}) {
  if (!clip) return;
  state.clipStartMs = clip.startMs;
  state.clipEndMs = clip.endMs;
  state.videoPlayback = {
    ...(state.videoPlayback || {}),
    clipStartMs: clip.startMs,
    clipEndMs: clip.endMs
  };
  if (els.highlightStartInput) els.highlightStartInput.value = `${Math.round(clip.startMs / 1000)}`;
  if (els.highlightEndInput) els.highlightEndInput.value = `${Math.round(clip.endMs / 1000)}`;
  if (updateHistory) {
    syncHighlightUrl(clip.startMs, clip.endMs);
  }
  const video = els.recordedReplayVideo;
  if (video) {
    const nextTime = clip.startMs / 1000;
    if (Math.abs(video.currentTime - nextTime) > 0.5) {
      video.currentTime = nextTime;
    }
    if (autoplay) {
      video.play().catch(() => {});
    }
  }
}

function getHighlightReelPlaylist() {
  if (state.videoPlayback?.mode !== 'recorded'
      || state.videoPlayback?.isRecordedReplay !== true
      || state.videoPlayback?.isAttachedClip === true
      || !state.videoPlayback?.sourceUrl) {
    return [];
  }

  return buildHighlightReelPlaylist(state.videoPlayback.savedHighlights, {
    durationMs: getCurrentReplayVideoDurationMs(),
    replaySourceUrl: state.videoPlayback.sourceUrl
  });
}

function resetHighlightReelState() {
  state.highlightReelActive = false;
  state.highlightReelPlaylist = [];
  state.highlightReelIndex = -1;
  state.clipStartMs = null;
  state.clipEndMs = null;
  if (state.videoPlayback) {
    state.videoPlayback = {
      ...state.videoPlayback,
      clipStartMs: null,
      clipEndMs: null
    };
  }
}

function renderHighlightReelControls() {
  const playlist = state.highlightReelActive
    ? state.highlightReelPlaylist
    : getHighlightReelPlaylist();
  const isEligible = playlist.length >= 2;
  const activeClip = state.highlightReelActive
    ? playlist[state.highlightReelIndex]
    : null;

  if (els.highlightReelStart) {
    els.highlightReelStart.disabled = !isEligible || state.highlightReelActive;
    els.highlightReelStart.classList.toggle('hidden', !isEligible || state.highlightReelActive);
  }
  els.highlightReelStop?.classList.toggle('hidden', !state.highlightReelActive);
  if (els.highlightReelStatus) {
    els.highlightReelStatus.textContent = activeClip
      ? `${activeClip.title || `Highlight ${state.highlightReelIndex + 1}`} · ${state.highlightReelIndex + 1} of ${playlist.length}`
      : '';
    els.highlightReelStatus.classList.toggle('hidden', !activeClip);
  }
}

function stopHighlightReel({ pause = true } = {}) {
  if (pause) {
    els.recordedReplayVideo?.pause();
  }
  resetHighlightReelState();
  renderHighlightReelControls();
}

function playHighlightReelItem(index) {
  const clip = state.highlightReelPlaylist[index];
  const video = els.recordedReplayVideo;
  if (!clip || !video) {
    stopHighlightReel();
    return;
  }

  state.highlightReelActive = true;
  state.highlightReelIndex = index;
  applyHighlightSelection(clip, { updateHistory: false, autoplay: false });
  renderHighlightReelControls();

  const pendingPlay = video.play();
  if (pendingPlay?.catch) {
    pendingPlay.catch(() => {
      if (state.highlightReelActive && state.highlightReelIndex === index) {
        stopHighlightReel({ pause: false });
      }
    });
  }
}

function startHighlightReel() {
  const playlist = getHighlightReelPlaylist();
  if (playlist.length < 2 || !els.recordedReplayVideo) return;

  const replaySourceUrl = state.videoPlayback.sourceUrl;
  const currentSourceUrl = els.recordedReplayVideo.currentSrc || els.recordedReplayVideo.src;
  if (currentSourceUrl !== replaySourceUrl) {
    els.recordedReplayVideo.src = replaySourceUrl;
    els.recordedReplayVideo.load();
  }

  state.highlightReelPlaylist = playlist;
  state.highlightReelIndex = -1;
  state.highlightReelActive = true;
  playHighlightReelItem(0);
}

function completeHighlightReel() {
  const clip = state.highlightReelPlaylist[state.highlightReelIndex];
  if (els.recordedReplayVideo) {
    els.recordedReplayVideo.pause();
    if (clip) {
      els.recordedReplayVideo.currentTime = clip.endMs / 1000;
    }
  }
  resetHighlightReelState();
  renderHighlightReelControls();
}

function renderSavedHighlights() {
  if (!els.savedHighlightsList) return;
  const clips = state.videoPlayback?.savedHighlights || [];
  if (!clips.length) {
    els.savedHighlightsList.innerHTML = '<div class="rounded-lg border border-dashed border-teal/20 px-3 py-3 text-sm text-sand/50">No saved highlights yet.</div>';
    return;
  }

  els.savedHighlightsList.innerHTML = clips.map((clip, index) => {
    const taggedNames = Array.isArray(clip.taggedPlayerIds)
      ? clip.taggedPlayerIds.map(getPlayerNameById).filter(Boolean)
      : [];
    const tags = taggedNames.length
      ? `<span class="mt-2 flex flex-wrap gap-1">${taggedNames.map(name => `<span class="rounded-full border border-teal/25 px-2 py-0.5 text-[11px] text-teal">${escapeHtml(name)}</span>`).join('')}</span>`
      : '';
    const score = clip.scoreContext && Number.isFinite(clip.scoreContext.homeScore) && Number.isFinite(clip.scoreContext.awayScore)
      ? `${clip.scoreContext.homeScore}-${clip.scoreContext.awayScore}`
      : '';
    const meta = clip.mediaUrl
      ? [score, clip.caption || 'Attached scored play clip'].filter(Boolean).join(' · ')
      : `${formatVideoTimestamp(clip.startMs)} - ${formatVideoTimestamp(clip.endMs)}`;

    return `
      <button
        type="button"
        data-highlight-index="${index}"
        class="flex w-full items-center justify-between rounded-lg border border-teal/20 bg-ink/50 px-3 py-2 text-left hover:bg-ink/80"
      >
        <span>
          <span class="block text-sm font-medium text-sand">${escapeHtml(clip.title || `Highlight ${index + 1}`)}</span>
          <span class="block text-xs text-sand/55">${escapeHtml(meta)}</span>
          ${tags}
        </span>
        <span class="text-xs text-teal">Load</span>
      </button>
    `;
  }).join('');
}

function renderGameClips() {
  if (!els.gameClipsList) return;
  const clips = state.videoPlayback?.gameClips || [];
  if (!clips.length) {
    els.gameClipsList.innerHTML = '<div class="rounded-lg border border-dashed border-teal/20 px-3 py-4 text-sm text-sand/50">No clips for this game yet.</div>';
    return;
  }

  els.gameClipsList.innerHTML = clips.map((clip, index) => `
    <article class="rounded-xl border border-teal/20 bg-ink/45 p-3">
      <video class="w-full rounded-lg bg-black" controls playsinline preload="metadata" src="${escapeHtml(clip.url)}"${clip.posterUrl ? ` poster="${escapeHtml(clip.posterUrl)}"` : ''}></video>
      <div class="mt-3 space-y-1">
        <h3 class="text-sm font-semibold text-sand">${escapeHtml(clip.title || `Clip ${index + 1}`)}</h3>
        ${clip.playDescription ? `<p class="text-sm text-sand/75">${escapeHtml(clip.playDescription)}</p>` : ''}
        <div class="flex flex-wrap gap-2 text-xs text-sand/55">
          ${clip.scoreContext ? `<span class="rounded-full border border-teal/20 px-2 py-1">${escapeHtml(clip.scoreContext)}</span>` : ''}
          ${clip.period ? `<span class="rounded-full border border-teal/20 px-2 py-1">${escapeHtml(clip.period)}</span>` : ''}
          ${clip.players.length ? `<span class="rounded-full border border-teal/20 px-2 py-1">${escapeHtml(clip.players.join(', '))}</span>` : ''}
        </div>
      </div>
      <div class="mt-3 flex flex-wrap gap-2 text-xs">
        <button type="button" data-game-clip-action="share" data-game-clip-index="${index}" class="rounded-lg bg-teal px-3 py-2 font-medium text-ink">Share</button>
        <a href="${escapeHtml(clip.url)}" download="${escapeHtml(clip.downloadName || 'game-clip.mp4')}" class="rounded-lg border border-teal/25 px-3 py-2 font-medium text-sand hover:bg-ink/80">Download</a>
        <button type="button" data-game-clip-action="copy" data-game-clip-index="${index}" class="rounded-lg border border-teal/25 px-3 py-2 font-medium text-sand hover:bg-ink/80">Copy link</button>
      </div>
    </article>
  `).join('');
}

async function handleGameClipAction(action, clip) {
  if (!clip) return;
  if (action === 'copy' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clip.url);
      showToast('Clip link copied!');
      return;
    } catch (error) {
      console.warn('Failed to copy clip link directly:', error);
    }
  }

  const result = await shareOrCopy({
    title: clip.title || 'Game clip',
    text: clip.playDescription || clip.scoreContext || 'Watch this game clip',
    url: clip.url,
    clipboardText: action === 'copy' ? clip.url : `${clip.title || 'Game clip'}\n${clip.url}`
  });
  if (result.status === 'shared') showToast('Clip share sheet opened!');
  if (result.status === 'copied') showToast('Clip link copied!');
  if (result.status === 'failed') showToast('Failed to share clip.');
}

function renderRecordedReplayTools() {
  if (state.videoPlayback?.mode !== 'recorded') {
    els.recordedReplayTools?.classList.add('hidden');
    renderHighlightReelControls();
    return;
  }

  const hasAttachedClipsOnly = (state.videoPlayback?.savedHighlights || []).some(clip => clip.mediaUrl) && !Number.isFinite(state.videoPlayback?.durationMs);
  const durationMs = getCurrentReplayVideoDurationMs();
  const defaultClipEndMs = Number.isFinite(durationMs)
    ? Math.min(durationMs, MAX_HIGHLIGHT_CLIP_MS)
    : MAX_HIGHLIGHT_CLIP_MS;

  if (els.recordedReplayMeta) {
    const pieces = [hasAttachedClipsOnly ? 'Attached score-linked clips are available below.' : 'Create a highlight clip up to 60 seconds.'];
    if (state.videoPlayback.title) {
      pieces.unshift(state.videoPlayback.title);
    }
    if (Number.isFinite(durationMs)) {
      pieces.push(`Replay length ${formatVideoTimestamp(durationMs)}.`);
    }
    els.recordedReplayMeta.textContent = pieces.join(' ');
  }

  if (els.highlightStartInput && document.activeElement !== els.highlightStartInput) {
    els.highlightStartInput.value = `${Math.round((state.videoPlayback.clipStartMs ?? 0) / 1000)}`;
    els.highlightStartInput.disabled = hasAttachedClipsOnly;
  }
  if (els.highlightEndInput && document.activeElement !== els.highlightEndInput) {
    els.highlightEndInput.value = `${Math.round((state.videoPlayback.clipEndMs ?? defaultClipEndMs) / 1000)}`;
    els.highlightEndInput.disabled = hasAttachedClipsOnly;
  }
  renderHighlightPlayerTagOptions();
  if (els.highlightPlayerTags) {
    els.highlightPlayerTags.disabled = hasAttachedClipsOnly || !state.players.length;
  }
  els.highlightSetStart?.classList.toggle('hidden', hasAttachedClipsOnly);
  els.highlightSetEnd?.classList.toggle('hidden', hasAttachedClipsOnly);
  els.highlightShareBtn?.classList.toggle('hidden', hasAttachedClipsOnly);
  els.highlightSaveBtn?.classList.toggle('hidden', hasAttachedClipsOnly);
  if (els.recordedReplayTools) {
    els.recordedReplayTools.classList.remove('hidden');
  }

  renderSavedHighlights();
  renderHighlightReelControls();
}

async function shareHighlightClip(clip) {
  const url = buildHighlightShareUrl({
    origin: 'https://share.allplays.ai',
    pathname: '/watch',
    teamId: state.teamId,
    gameId: state.gameId,
    startMs: clip.startMs,
    endMs: clip.endMs
  });
  const result = await shareOrCopy({
    title: clip.title || 'Game highlight',
    text: clip.title || 'Watch this highlight',
    url,
    clipboardText: `${clip.title || 'Game highlight'}\n${url}`
  });
  if (result.status === 'shared') showToast('Clip share sheet opened!');
  if (result.status === 'copied') showToast('Clip link copied!');
  if (result.status === 'failed') showToast('Failed to share clip.');
  return url;
}

async function saveHighlightClip() {
  const draft = getHighlightDraftFromInputs();
  if (!draft) {
    showToast('Pick a valid highlight range.');
    return;
  }

  stopHighlightReel();
  applyHighlightSelection(draft);
  if (!state.user) {
    await shareHighlightClip(draft);
    showToast('Sign in to save highlights. Clip link copied instead.');
    return;
  }

  const nextHighlights = [
    ...(state.videoPlayback?.savedHighlights || []).filter(clip => clip.startMs !== draft.startMs || clip.endMs !== draft.endMs || clip.title !== draft.title),
    draft
  ]
    .sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0))
    .slice(-12);

  try {
    await updateGame(state.teamId, state.gameId, {
      highlightClips: nextHighlights
    });
    state.game = {
      ...state.game,
      highlightClips: nextHighlights
    };
    state.videoPlayback = {
      ...state.videoPlayback,
      savedHighlights: nextHighlights,
      mediaHub: {
        ...(state.videoPlayback?.mediaHub || {}),
        highlights: nextHighlights
      }
    };
    renderRecordedReplayTools();
    renderGameMediaHub();
    showToast('Highlight saved.');
  } catch (error) {
    console.warn('Failed to save highlight clip:', error);
    await shareHighlightClip(draft);
    showToast('Save unavailable for this account. Clip link copied.');
  }
}

function openAttachClipModal(event) {
  if (!canAttachScoreLinkedClips() || !isScoredPlayEvent(event)) return;
  state.selectedClipEvent = event;
  if (els.attachClipTitle) els.attachClipTitle.value = event.description || '';
  if (els.attachClipCaption) els.attachClipCaption.value = '';
  if (els.attachClipUrl) els.attachClipUrl.value = '';
  if (els.attachClipFile) els.attachClipFile.value = '';
  if (els.attachClipError) els.attachClipError.textContent = '';
  if (els.attachClipPlayers) {
    const selected = new Set([event.playerId].filter(Boolean));
    els.attachClipPlayers.innerHTML = state.players.map((player) => `
      <label class="flex items-center gap-2 rounded-lg border border-teal/15 px-2 py-1 text-xs text-sand/75">
        <input type="checkbox" value="${escapeHtml(player.id)}" ${selected.has(player.id) ? 'checked' : ''}>
        <span>${escapeHtml([player.number ? `#${player.number}` : '', player.name || player.fullName || 'Player'].filter(Boolean).join(' '))}</span>
      </label>
    `).join('');
  }
  els.attachClipModal?.classList.remove('hidden');
}

function closeAttachClipModal() {
  state.selectedClipEvent = null;
  els.attachClipModal?.classList.add('hidden');
}

async function submitAttachedClip(event) {
  event.preventDefault();
  if (!state.selectedClipEvent || !canAttachScoreLinkedClips()) return;
  if (els.attachClipError) els.attachClipError.textContent = '';
  if (els.attachClipSubmit) els.attachClipSubmit.disabled = true;

  let newlyUploadedClip = null;
  let clipPersisted = false;
  try {
    const file = els.attachClipFile?.files?.[0] || null;
    const externalUrl = String(els.attachClipUrl?.value || '').trim();
    let media = null;
    if (file) {
      validateGameClipFile(file);
      media = await uploadGameClip(state.teamId, state.gameId, file);
      newlyUploadedClip = media?.path
        ? { path: media.path, storage: media.storage }
        : null;
    } else if (externalUrl) {
      media = { url: externalUrl, source: 'external' };
    } else {
      throw new Error('Choose a video file or enter an external video URL.');
    }

    const selectedPlayerIds = Array.from(els.attachClipPlayers?.querySelectorAll('input:checked') || []).map(input => input.value);
    const clip = buildScoreLinkedClipRecord({
      teamId: state.teamId,
      gameId: state.gameId,
      event: state.selectedClipEvent,
      playerIds: selectedPlayerIds,
      title: els.attachClipTitle?.value || '',
      caption: els.attachClipCaption?.value || '',
      media,
      createdBy: state.user?.uid || null
    });
    const nextHighlights = [
      ...(Array.isArray(state.game?.highlightClips) ? state.game.highlightClips : []),
      clip
    ].slice(-24);

    await updateGame(state.teamId, state.gameId, { highlightClips: nextHighlights });
    clipPersisted = true;
    state.game = { ...state.game, highlightClips: nextHighlights };
    refreshVideoPanel({ force: true });
    closeAttachClipModal();
    showToast('Clip attached to scored play.');
  } catch (error) {
    if (newlyUploadedClip && !clipPersisted) {
      await deleteUploadedMediaObjects([newlyUploadedClip]).catch(() => undefined);
    }
    console.warn('Failed to attach scored play clip:', error);
    if (els.attachClipError) els.attachClipError.textContent = error?.message || 'Unable to attach clip.';
  } finally {
    if (els.attachClipSubmit) els.attachClipSubmit.disabled = false; // Addressed PR #1033 feedback: button re-enabled after clip attachment attempt.
  }
}

function initRecordedReplayControls() {
  if (els.recordedReplayVideo && !els.recordedReplayVideo.dataset.bound) {
    els.recordedReplayVideo.dataset.bound = 'true';
    els.recordedReplayVideo.addEventListener('loadedmetadata', () => {
      renderRecordedReplayTools();
      if (Number.isFinite(state.videoPlayback?.clipStartMs)) {
        applyHighlightSelection({
          title: els.highlightTitleInput?.value || '',
          startMs: state.videoPlayback.clipStartMs,
          endMs: state.videoPlayback.clipEndMs ?? Math.min(getCurrentReplayVideoDurationMs() || MAX_HIGHLIGHT_CLIP_MS, MAX_HIGHLIGHT_CLIP_MS)
        }, { updateHistory: false });
      }
    });
    els.recordedReplayVideo.addEventListener('timeupdate', () => {
      if (state.highlightReelActive) {
        const clip = state.highlightReelPlaylist[state.highlightReelIndex];
        if (!clip || els.recordedReplayVideo.currentTime < clip.endMs / 1000) return;
        if (state.highlightReelIndex + 1 < state.highlightReelPlaylist.length) {
          playHighlightReelItem(state.highlightReelIndex + 1);
        } else {
          completeHighlightReel();
        }
        return;
      }

      if (!Number.isFinite(state.videoPlayback?.clipEndMs)) return;
      const clipEndSeconds = state.videoPlayback.clipEndMs / 1000;
      if (els.recordedReplayVideo.currentTime >= clipEndSeconds) {
        els.recordedReplayVideo.pause();
        els.recordedReplayVideo.currentTime = clipEndSeconds;
      }
    });
  }

  if (els.highlightReelStart && !els.highlightReelStart.dataset.bound) {
    els.highlightReelStart.dataset.bound = 'true';
    els.highlightReelStart.addEventListener('click', startHighlightReel);
  }
  if (els.highlightReelStop && !els.highlightReelStop.dataset.bound) {
    els.highlightReelStop.dataset.bound = 'true';
    els.highlightReelStop.addEventListener('click', () => stopHighlightReel());
  }

  if (els.highlightSetStart && !els.highlightSetStart.dataset.bound) {
    els.highlightSetStart.dataset.bound = 'true';
    els.highlightSetStart.addEventListener('click', () => {
      const currentSeconds = Math.floor(els.recordedReplayVideo?.currentTime || 0);
      if (els.highlightStartInput) els.highlightStartInput.value = `${currentSeconds}`;
    });
  }
  if (els.highlightSetEnd && !els.highlightSetEnd.dataset.bound) {
    els.highlightSetEnd.dataset.bound = 'true';
    els.highlightSetEnd.addEventListener('click', () => {
      const currentSeconds = Math.ceil(els.recordedReplayVideo?.currentTime || 0);
      if (els.highlightEndInput) els.highlightEndInput.value = `${currentSeconds}`;
    });
  }
  if (els.highlightShareBtn && !els.highlightShareBtn.dataset.bound) {
    els.highlightShareBtn.dataset.bound = 'true';
    els.highlightShareBtn.addEventListener('click', async () => {
      const draft = getHighlightDraftFromInputs();
      if (!draft) {
        showToast('Pick a valid highlight range.');
        return;
      }
      stopHighlightReel();
      applyHighlightSelection(draft);
      await shareHighlightClip(draft);
    });
  }
  if (els.highlightSaveBtn && !els.highlightSaveBtn.dataset.bound) {
    els.highlightSaveBtn.dataset.bound = 'true';
    els.highlightSaveBtn.addEventListener('click', saveHighlightClip);
  }
  if (els.savedHighlightsList && !els.savedHighlightsList.dataset.bound) {
    els.savedHighlightsList.dataset.bound = 'true';
    els.savedHighlightsList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-highlight-index]');
      if (!button) return;
      const clip = state.videoPlayback?.savedHighlights?.[Number(button.dataset.highlightIndex)];
      if (!clip) return;
      stopHighlightReel();
      if (clip.mediaUrl) {
        state.clipStartMs = null;
        state.clipEndMs = null;
        state.videoPlayback = {
          ...(state.videoPlayback || {}),
          sourceUrl: clip.mediaUrl,
          publicUrl: clip.mediaUrl,
          title: clip.title || state.videoPlayback?.title || null,
          isAttachedClip: true,
          durationMs: null,
          clipStartMs: null,
          clipEndMs: null
        };
        syncHighlightUrl(null, null);
        if (els.recordedReplayVideo) {
          els.recordedReplayVideo.src = clip.mediaUrl;
          els.recordedReplayVideo.load();
        }
        renderRecordedReplayTools();
        return;
      }
      if (els.highlightTitleInput) {
        els.highlightTitleInput.value = clip.title || '';
      }
      setSelectedTaggedPlayerIds(clip.taggedPlayerIds);
      applyHighlightSelection(clip, { autoplay: false });
    });
  }
  if (els.gameMediaHubContent && !els.gameMediaHubContent.dataset.bound) {
    els.gameMediaHubContent.dataset.bound = 'true';
    els.gameMediaHubContent.addEventListener('click', async (event) => {
      const playButton = event.target.closest('[data-media-highlight-play-index]');
      if (playButton) {
        const clip = state.videoPlayback?.mediaHub?.highlights?.[Number(playButton.dataset.mediaHighlightPlayIndex)];
        if (!canPlayMediaHubHighlight(clip)) return;
        stopHighlightReel();
        if (els.highlightTitleInput) {
          els.highlightTitleInput.value = clip.title || '';
        }
        setSelectedTaggedPlayerIds(clip.taggedPlayerIds);
        applyHighlightSelection(clip, { autoplay: false });
        state.activeTab = 'video';
        updateTabs();
        return;
      }

      const button = event.target.closest('[data-media-highlight-index]');
      if (!button) return;
      const clip = state.videoPlayback?.mediaHub?.highlights?.[Number(button.dataset.mediaHighlightIndex)];
      const clipUrl = buildSafeMediaHubHighlightUrl(clip);
      if (!clipUrl) return;
      const result = await shareOrCopy({
        title: clip.title || 'Game highlight',
        text: clip.title || 'Watch this highlight',
        url: clipUrl,
        clipboardText: `${clip.title || 'Game highlight'}\n${clipUrl}`
      });
      if (result.status === 'shared') showToast('Clip share sheet opened!');
      if (result.status === 'copied') showToast('Clip link copied!');
      if (result.status === 'failed') showToast('Failed to copy clip link.');
    });
  }
  if (els.gameClipsList && !els.gameClipsList.dataset.bound) {
    els.gameClipsList.dataset.bound = 'true';
    els.gameClipsList.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-game-clip-action]');
      if (!button) return;
      const clip = state.videoPlayback?.gameClips?.[Number(button.dataset.gameClipIndex)];
      await handleGameClipAction(button.dataset.gameClipAction, clip);
    });
  }
  if (els.attachClipCancel && !els.attachClipCancel.dataset.bound) {
    els.attachClipCancel.dataset.bound = 'true';
    els.attachClipCancel.addEventListener('click', closeAttachClipModal);
  }
  if (els.attachClipForm && !els.attachClipForm.dataset.bound) {
    els.attachClipForm.dataset.bound = 'true';
    els.attachClipForm.addEventListener('submit', submitAttachedClip);
  }
}

function isManagedTeamInAwaySlot(game) {
  return getTeamScorePair({ ...game, homeScore: 0, awayScore: 1 }).teamScore === 1;
}

function renderGameInfo() {
  const managedTeam = { name: state.team?.name || 'Home Team', photo: state.team?.photoUrl };
  const opponent = { name: resolveOpponentDisplayName(state.game), photo: state.game?.opponentTeamPhoto };
  const venueAway = isManagedTeamInAwaySlot(state.game);
  const [home, away] = venueAway ? [opponent, managedTeam] : [managedTeam, opponent];
  els.homeTeamName.textContent = home.name;
  els.awayTeamName.textContent = away.name;
  for (const [element, team] of [[els.homeTeamPhoto, home], [els.awayTeamPhoto, away]]) {
    if (!element) continue;
    if (team.photo) {
      element.src = team.photo;
      element.classList.remove('hidden');
    } else {
      element.classList.add('hidden');
    }
  }
  if (state.game?.date) {
    const date = state.game.date.toDate ? state.game.date.toDate() : new Date(state.game.date);
    els.gameStartTime.textContent = `Scheduled: ${date.toLocaleString()}`;
  }
  updateShareButton();
}

function syncViewerClock(snapshot = {}, receivedAt = Date.now()) {
  const clockMs = snapshot.gameClockMs ?? snapshot.liveClockMs;
  if (!Number.isFinite(clockMs)) return;
  const timestamp = snapshot.liveClockUpdatedAt ?? snapshot.createdAt ?? snapshot.timestamp;
  const snapshotAtMs = getTimestampMs(timestamp)
    || (timestamp instanceof Date ? timestamp.getTime() : Date.parse(timestamp))
    || receivedAt;
  if (snapshotAtMs < (state.liveClockSnapshot?.snapshotAtMs || 0)) return;
  const clockRunning = typeof snapshot.liveClockRunning === 'boolean'
    ? snapshot.liveClockRunning
    : snapshot.type === 'clock_start' ? true
    : ['clock_pause', 'reset'].includes(snapshot.type) ? false
    : state.liveClockSnapshot?.clockRunning === true;
  state.liveClockSnapshot = { snapshotClockMs: clockMs, snapshotAtMs, clockRunning };
}

function renderViewerClock() {
  const isActiveLive = !state.isReplay && hasActiveLiveLifecycle(state.game);
  if (!state.isReplay && state.liveClockSnapshot) {
    state.gameClockMs = getOverlayLiveClockMs({
      ...state.liveClockSnapshot,
      isCompleted: !isActiveLive
    });
  }

  // Match the overlay's display ceiling without changing the underlying clock.
  const clockUnavailable = isActiveLive && state.gameClockMs >= 6 * 60 * 60 * 1000;
  if (els.clockUnavailable) els.clockUnavailable.hidden = !clockUnavailable;
  if (els.clock) {
    els.clock.textContent = clockUnavailable ? '--:--' : formatClock(state.gameClockMs);
    if (clockUnavailable) els.clock.setAttribute('aria-hidden', 'true');
    else els.clock.removeAttribute('aria-hidden');
  }
}

function renderScoreboard(animate = false) {
  if (els.homeScore) els.homeScore.textContent = state.homeScore;
  if (els.awayScore) els.awayScore.textContent = state.awayScore;
  if (els.period) els.period.textContent = state.period;
  renderViewerClock();

  if (animate) {
    els.homeScore?.classList.add('score-pulse');
    els.awayScore?.classList.add('score-pulse');
    setTimeout(() => {
      els.homeScore?.classList.remove('score-pulse');
      els.awayScore?.classList.remove('score-pulse');
    }, 400);
  }
}

function getPlayScoreBadge(event, side, display) {
  if (display?.isPoints) {
    return display.pointsLabel
      ? { text: display.pointsLabel, color: display.points === 3 ? 'text-gold' : `${side}-color` }
      : null;
  }
  const statKey = String(event.statKey || '').toLowerCase();
  if (event.type === 'goal' || statKey === 'goals') return { text: 'GOAL', color: 'text-teal' };
  if (statKey === 'pts' && event.value) {
    return { text: `+${event.value}`, color: event.value === 3 ? 'text-gold' : 'text-teal' };
  }
  return null;
}

function renderPlayByPlay(event, isNew = false) {
  if (!els.playsFeed) return;
  const placeholder = els.playsFeed.querySelector('[data-placeholder="plays"]');
  if (placeholder) placeholder.remove();
  const keepAtTop = els.playsFeed.scrollTop < 10;
  const card = document.createElement('div');

  // System events (clock, period changes) don't have a side
  const isSystemEvent = ['clock_pause', 'clock_start', 'period_change', 'undo', 'log_remove', 'clock_sync'].includes(event.type);
  const display = basketballPlayDisplay(state.game, state.team, event);
  const side = display?.side ?? (event.isOpponent ? 'away' : 'home');
  const sideClass = isSystemEvent ? 'border-slate' : `event-${side}`;
  card.className = `bg-slate/50 rounded-lg p-3 border-l-4 ${sideClass} ${isNew ? 'event-slide' : ''}`;
  if (event.id) card.dataset.eventId = event.id;
  const opponentLabel = [
    event.opponentPlayerNumber ? `#${escapeHtml(event.opponentPlayerNumber)}` : '',
    event.opponentPlayerName ? escapeHtml(event.opponentPlayerName) : ''
  ].filter(Boolean).join(' ');

  // Only show side badge for stat/substitution events, not system events
  let sideBadge = '';
  if (!isSystemEvent) {
    sideBadge = side === 'away'
      ? '<span class="event-side-tag away-color">AWAY</span>'
      : '<span class="event-side-tag home-color">HOME</span>';
  }
  const badge = getPlayScoreBadge(event, side, display);

  card.innerHTML = `
    <div class="flex justify-between items-start">
      <div>
        <div class="flex items-center gap-2">
          <span class="text-teal text-xs">${escapeHtml(event.period || state.period)} · ${formatClock(event.gameClockMs || 0)}</span>
          ${sideBadge}
        </div>
        <p class="text-sand font-medium">${escapeHtml(event.description || '')}</p>
        ${event.playerName ? `<p class="text-sand/60 text-sm">#${escapeHtml(event.playerNumber || '')} ${escapeHtml(event.playerName)}</p>` : ''}
        ${event.isOpponent && (event.opponentPlayerName || event.opponentPlayerNumber) ? `<p class="text-sand/60 text-sm">${opponentLabel}</p>` : ''}
      </div>
      <div class="flex flex-col items-end gap-2" data-play-actions>
        ${badge ? `<span data-play-score class="text-2xl font-bold ${badge.color}">${escapeHtml(badge.text)}</span>` : ''}
        ${canAttachScoreLinkedClips() && isScoredPlayEvent(event) ? `
          <button type="button" data-attach-clip-event-id="${escapeHtml(event.id || '')}" class="rounded-lg border border-teal/25 px-2 py-1 text-xs text-teal hover:bg-ink/80">Attach clip</button>
        ` : ''}
      </div>
    </div>
  `;

  const attachButton = card.querySelector('[data-attach-clip-event-id]');
  if (attachButton) {
    attachButton.addEventListener('click', () => openAttachClipModal(event));
  }

  els.playsFeed.insertBefore(card, els.playsFeed.firstChild);
  if (keepAtTop) els.playsFeed.scrollTop = 0;
  while (els.playsFeed.children.length > 60) {
    els.playsFeed.removeChild(els.playsFeed.lastChild);
  }
}

function refreshPlayFeedPresentation() {
  if (!els.playsFeed) return;
  const byId = new Map(state.events.slice(-60).map(event => [String(event.id), event]));
  for (const card of els.playsFeed.children) {
    const event = byId.get(card.dataset.eventId);
    if (event?.type !== 'stat') continue;
    const display = basketballPlayDisplay(state.game, state.team, event);
    const side = display?.side ?? (event.isOpponent ? 'away' : 'home');
    card.classList.toggle('event-away', side === 'away');
    card.classList.toggle('event-home', side === 'home');
    const sideTag = card.querySelector('.event-side-tag');
    if (sideTag.textContent !== side.toUpperCase()) {
      sideTag.textContent = side.toUpperCase();
      sideTag.classList.toggle('away-color', side === 'away');
      sideTag.classList.toggle('home-color', side === 'home');
    }
    let score = card.querySelector('[data-play-score]');
    const badge = getPlayScoreBadge(event, side, display);
    if (!badge) {
      score?.remove();
      continue;
    }
    if (!score) {
      score = document.createElement('span');
      score.dataset.playScore = '';
      card.querySelector('[data-play-actions]').prepend(score);
    }
    const scoreClass = `text-2xl font-bold ${badge.color}`;
    if (score.className !== scoreClass) score.className = scoreClass;
    if (score.textContent !== badge.text) score.textContent = badge.text;
  }
}

function rerenderPlayFeed() {
  if (!els.playsFeed || !state.events.length) return;
  els.playsFeed.innerHTML = '';
  state.events.slice(-60).forEach((event) => renderPlayByPlay(event, false));
}

function renderStats() {
  if (!els.opponentStats) return;
  const excludePlayingTime = isPlayingTimeExcluded({ team: state.team, game: state.game });
  els.opponentStats.innerHTML = renderOpponentStatsCards({
    opponentStats: state.opponentStats,
    statColumns: filterPlayingTimeStatColumns(state.statColumns, excludePlayingTime),
    lastStatChange: state.lastStatChange
  });
}

function renderLineup() {
  if (state.isLive && state.aggregateRows) {
    // Use the same authoritative game epoch as aggregate producers, including
    // timestamp-only historical resets whose event marker was written later.
    applyLiveAggregateTotals(state, state.aggregateRows);
  }
  if (els.playerTotalsStatus) {
    const incomplete = state.isLive && state.game?.trackingEngine !== DIAMOND_ENGINE &&
      (state.aggregateTotalsError || state.aggregateTotalsStatus !== 'ready');
    els.playerTotalsStatus.textContent = incomplete ? 'Full-game player totals are not confirmed. Displayed totals may be incomplete.' : '';
    els.playerTotalsStatus.classList.toggle('hidden', !incomplete);
  }
  if (!els.lineupOnCourt || !els.lineupBench) return;
  const excludePlayingTime = isPlayingTimeExcluded({ team: state.team, game: state.game });
  const rendered = renderViewerLineupSections({
    players: state.players,
    stats: filterPlayingTimeStatsByPlayer(state.stats, excludePlayingTime),
    statColumns: filterPlayingTimeStatColumns(state.statColumns, excludePlayingTime),
    onCourt: state.onCourt,
    bench: state.bench,
    lastStatChange: state.lastStatChange
  });
  els.lineupOnCourt.innerHTML = rendered.onCourtHtml;
  els.lineupBench.innerHTML = rendered.benchHtml;
}

function renderChat() {
  if (!els.chatMessages) return;
  const fragment = document.createDocumentFragment();
  state.chatMessages.slice().reverse().forEach((msg) => {
    const row = document.createElement('div');
    row.className = `flex gap-2 ${msg.ai ? 'bg-teal/10 -mx-3 px-3 py-2 rounded' : ''}`.trim();

    const fallback = document.createElement('div');
    fallback.className = `w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold ${msg.ai ? 'bg-teal text-ink' : 'bg-teal/20 text-teal'}`;
    fallback.textContent = msg.ai ? 'AP' : String(msg.senderName || 'F').charAt(0);

    const avatar = createSafeImageElement({
      url: msg.senderPhotoUrl,
      resolveUrl: resolveSafeProfilePhotoUrl,
      alt: `${msg.senderName || 'Fan'} profile photo`,
      className: 'w-7 h-7 rounded-full object-cover',
      onLoadError: (image) => image.replaceWith(fallback)
    });
    row.appendChild(avatar || fallback);

    const content = document.createElement('div');
    content.className = 'flex-1 min-w-0';
    const sender = document.createElement('span');
    sender.className = 'text-teal text-xs font-medium';
    sender.textContent = msg.ai ? 'ALL PLAYS' : String(msg.senderName || 'Fan');
    const message = document.createElement('p');
    message.className = 'text-sand text-sm break-words';
    message.innerHTML = formatChatMessage(msg.text || '');
    content.append(sender, message);
    row.appendChild(content);
    fragment.appendChild(row);
  });
  els.chatMessages.replaceChildren(fragment);
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  updateChatUnread();
}

function updateChatUnread() {
  if (!state.chatMessages.length) return;
  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  if (!isMobile || state.activeTab === 'chat') {
    state.lastChatSeenAt = Date.now();
    state.unreadChatCount = 0;
    updateChatBadge();
    return;
  }

  const newlyUnread = state.chatMessages.reduce((count, msg) => {
    const ts = msg.createdAt?.toMillis ? msg.createdAt.toMillis() : null;
    if (!ts || ts > state.lastChatSeenAt) return count + 1;
    return count;
  }, 0);

  state.unreadChatCount = newlyUnread;
  updateChatBadge();
}

function updateChatBadge() {
  if (!els.chatBadge) return;
  if (state.unreadChatCount > 0) {
    els.chatBadge.textContent = state.unreadChatCount > 99 ? '99+' : `${state.unreadChatCount}`;
    els.chatBadge.classList.remove('hidden');
  } else {
    els.chatBadge.classList.add('hidden');
  }
}

function initChat() {
  if (!els.chatForm) return;
  if (els.chatInput) {
    els.chatInput.addEventListener('input', handleMentionInput);
    els.chatInput.addEventListener('keydown', handleMentionKeydown);
  }
  if (els.mentionAllPlays) {
    els.mentionAllPlays.addEventListener('click', insertMention);
  }
  document.addEventListener('click', (event) => {
    if (!els.mentionMenu || !els.chatInput) return;
    if (els.mentionMenu.contains(event.target) || event.target === els.chatInput) return;
    hideMentionMenu();
  });
  els.chatForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.isReplay) return;
    if (!state.chatEnabled || !state.user) {
      showFloatingText(state.chatEnabled ? 'Sign in to chat' : 'Chat is disabled', 'text-sand/70 text-sm');
      return;
    }
    const text = els.chatInput.value.trim();
    if (!text) return;
    if (Date.now() - state.lastChatSentAt < 1500) {
      showFloatingText('Slow down', 'text-sand/70 text-sm');
      return;
    }
    state.lastChatSentAt = Date.now();
    els.chatInput.value = '';
    hideMentionMenu();

    const hasAiMention = /@all\s*plays/i.test(text);
    try {
      await postCurrentLiveChatMessage(text, {
        text,
        senderId: state.user?.uid || null,
        senderName: state.user?.displayName || state.anonName,
        senderPhotoUrl: resolveSafeProfilePhotoWriteUrl(state.user?.photoURL) || null,
        isAnonymous: !state.user
      });
    } catch (error) {
      console.warn('Chat send failed:', error);
      els.chatInput.value = text;
      showFloatingText('Message failed', 'text-sand/70 text-sm');
      return;
    }

    if (hasAiMention && state.game?.trackingEngine !== DIAMOND_ENGINE) {
      await generateAiResponse(text);
    } else if (hasAiMention) {
      showFloatingText('AI replies are available in the Diamond viewer', 'text-sand/70 text-sm');
    }
  });
}

function getDiamondInteractionInstanceId() {
  if (state.game?.trackingEngine !== DIAMOND_ENGINE) return null;
  const instanceId = String(state.game?.diamondScorebookInstanceId || '')
    .trim()
    .toLowerCase();
  return DIAMOND_INSTANCE_ID_PATTERN.test(instanceId) ? instanceId : '';
}

async function postCurrentLiveChatMessage(text, legacyPayload) {
  const instanceId = getDiamondInteractionInstanceId();
  if (instanceId === null) {
    return postLiveChatMessage(state.teamId, state.gameId, legacyPayload);
  }
  if (!instanceId || !state.user?.uid) {
    throw new Error('The Diamond live-chat identity is unavailable.');
  }
  return postDiamondLiveChat(state.teamId, state.gameId, instanceId, text);
}

async function postCurrentLiveReaction(type) {
  const instanceId = getDiamondInteractionInstanceId();
  if (instanceId === null) {
    return sendReaction(state.teamId, state.gameId, {
      type,
      senderId: state.user.uid
    });
  }
  if (!instanceId || !state.user?.uid) {
    throw new Error('The Diamond live-reaction identity is unavailable.');
  }
  return postDiamondLiveReaction(state.teamId, state.gameId, instanceId, type);
}

function openAnonNameEditor() {
  if (!els.anonEdit || !els.anonInput) return;
  els.anonEdit.classList.remove('hidden');
  els.anonInput.value = state.anonName || '';
  els.anonInput.focus();
}

function closeAnonNameEditor() {
  if (!els.anonEdit) return;
  els.anonEdit.classList.add('hidden');
}

function saveAnonName() {
  if (!els.anonInput) return;
  const cleaned = els.anonInput.value.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 2) {
    showFloatingText('Name is too short', 'text-sand/70 text-sm');
    return;
  }
  state.anonName = cleaned.slice(0, 20);
  sessionStorage.setItem('liveChatAnonName', state.anonName);
  if (els.anonName) els.anonName.textContent = state.anonName;
  closeAnonNameEditor();
  showFloatingText('Name updated', 'text-teal text-sm');
}

function handleMentionInput(event) {
  if (!els.chatInput || !els.mentionMenu) return;
  const text = els.chatInput.value;
  const cursor = els.chatInput.selectionStart || text.length;
  const atPos = text.lastIndexOf('@', cursor - 1);
  if (atPos === -1) {
    hideMentionMenu();
    return;
  }
  const token = text.slice(atPos, cursor);
  if (!/^[^\s@]*$/.test(token.slice(1))) {
    hideMentionMenu();
    return;
  }
  const mentionPrefix = token.slice(1).toLowerCase();
  if (token.length > 1 && !'allplays'.startsWith(mentionPrefix)) {
    hideMentionMenu();
    return;
  }
  if (token.length > 20) {
    hideMentionMenu();
    return;
  }
  mentionState.active = true;
  mentionState.atPos = atPos;
  els.mentionMenu.classList.remove('hidden');
}

function handleMentionKeydown(event) {
  if (!mentionState.active || !els.mentionMenu) return;
  if (event.key === 'Escape') {
    hideMentionMenu();
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    insertMention();
  }
}

function hideMentionMenu() {
  if (!els.mentionMenu) return;
  mentionState.active = false;
  mentionState.atPos = null;
  els.mentionMenu.classList.add('hidden');
}

function insertMention() {
  if (!els.chatInput || mentionState.atPos === null) return;
  const text = els.chatInput.value;
  const cursor = els.chatInput.selectionStart || text.length;
  const before = text.slice(0, mentionState.atPos);
  const after = text.slice(cursor);
  const mentionText = '@ALL PLAYS ';
  els.chatInput.value = `${before}${mentionText}${after}`;
  const newCursor = (before + mentionText).length;
  els.chatInput.setSelectionRange(newCursor, newCursor);
  hideMentionMenu();
  els.chatInput.focus();
}

function initReactions() {
  if (!els.reactionsBar) return;
  els.reactionsBar.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-reaction]');
    if (!btn) return;
    if (btn.disabled) return;

    btn.disabled = true;
    setTimeout(() => { btn.disabled = false; }, 1000);

    const type = btn.dataset.reaction;
    postCurrentLiveReaction(type).catch(err => console.warn('Reaction failed:', err));

    if (state.chatEnabled) {
      const emoji = getReactionEmoji(type);
      postCurrentLiveChatMessage(emoji, {
        text: emoji,
        senderId: state.user?.uid || null,
        senderName: state.user?.displayName || state.anonName,
        senderPhotoUrl: resolveSafeProfilePhotoWriteUrl(state.user?.photoURL) || null,
        isAnonymous: !state.user
      }).catch(err => console.warn('Reaction chat failed:', err));
    }
  });
}

function showFloatingReaction(reaction) {
  if (!els.reactionsOverlay) return;
  const emoji = getReactionEmoji(reaction.type);
  const el = document.createElement('div');
  el.className = 'absolute text-4xl reaction-float';
  el.style.left = `${Math.random() * 80 + 10}%`;
  el.style.bottom = '100px';
  el.textContent = emoji;
  els.reactionsOverlay.appendChild(el);
  setTimeout(() => el.remove(), 2000);
}

function showScoreCelebration(event) {
  const flash = document.createElement('div');
  flash.className = 'fixed inset-0 bg-teal/10 pointer-events-none z-40';
  document.body.appendChild(flash);
  setTimeout(() => flash.remove(), 200);

  if (event.type === 'goal' || String(event.statKey || '').toLowerCase() === 'goals') {
    showFloatingText('Goal!', event.isOpponent ? 'text-coral text-4xl font-bold' : 'text-teal text-4xl font-bold');
    return;
  }

  if (event.value === 3) {
    showFloatingText('+3!', 'text-gold text-4xl font-bold');
  }
}

function showEventCelebration(event) {
  if (!event) return;
  const key = (event.statKey || '').toLowerCase();
  if (event.type === 'goal' || (event.type === 'stat' && ['pts', 'points', 'goals'].includes(key))) return;

  const type = event.type;
  let text = '';
  let classes = event.isOpponent ? 'text-coral text-2xl font-semibold' : 'text-teal text-2xl font-semibold';

  if (type === 'stat') {
    if (key === 'reb') text = 'Board!';
    else if (key === 'ast') text = 'Dime!';
    else if (key === 'stl') text = 'Steal!';
    else if (key === 'blk' || key === 'block') text = 'Swat!';
    else if (key === 'to' || key === 'turnover') {
      text = 'Turnover';
      classes = 'text-coral text-2xl font-semibold';
    } else if (key === 'fouls' || key === 'foul') {
      text = 'Foul';
      classes = 'text-coral text-2xl font-semibold';
    } else {
      text = `${key.toUpperCase()}!`;
    }
  } else if (type === 'substitution') {
    text = 'Sub!';
    classes = 'text-gold text-2xl font-semibold';
  } else if (type === 'period_change') {
    text = `New ${event.period || 'Period'}`;
    classes = 'text-gold text-2xl font-semibold';
  } else if (type === 'clock_pause') {
    text = 'Paused';
    classes = 'text-sand text-xl font-semibold';
  } else if (type === 'clock_start') {
    text = 'Game On';
    classes = 'text-teal text-2xl font-semibold';
  } else if (type === 'undo') {
    text = 'Undo';
    classes = 'text-coral text-2xl font-semibold';
  } else if (type === 'log_remove') {
    text = 'Removed';
    classes = 'text-coral text-2xl font-semibold';
  }

  if (text) {
    showFloatingText(text, classes);
  }
}

function showFloatingText(text, classes) {
  const el = document.createElement('div');
  el.className = `fixed top-1/3 left-1/2 -translate-x-1/2 pointer-events-none z-50 ${classes}`;
  el.textContent = text;
  el.style.animation = 'float-up 1.5s ease-out forwards';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1500);
}

function updateMomentum(event) {
  const scoringTeam = event.isOpponent ? 'away' : 'home';
  if (state.scoringRun.team !== scoringTeam) {
    state.scoringRun.team = scoringTeam;
    state.scoringRun.points = 0;
    state.lastRunAnnounced = 0;
  }

  const eventValue = event.value || 0;
  if (eventValue < 0) {
    // Point deduction for the current scoring team, reset the run.
    // If it's a deduction for the other team, it will already reset in the `if (state.scoringRun.team !== scoringTeam)` block.
    state.scoringRun.team = null; // Clear team to ensure it resets next score
    state.scoringRun.points = 0;
    state.lastRunAnnounced = 0;
  } else if (eventValue > 0) {
    // Only add positive points to the scoring run
    state.scoringRun.points += eventValue;
  }

  if (state.scoringRun.points >= 5 && state.scoringRun.points !== state.lastRunAnnounced) {
    state.lastRunAnnounced = state.scoringRun.points;
    showFloatingText(`${state.scoringRun.points}-0 Run!`, 'text-coral text-3xl font-bold');
  }
}

function resetViewerStateFromGameDoc(gameDoc, placeholder = 'Game reset. Waiting for plays...') {
  const liveLineup = gameDoc?.liveLineup || {};
  const next = applyResetEventState(state, {
    period: gameDoc?.period || getDefaultLivePeriod({ game: gameDoc, team: state.team }),
    homeScore: gameDoc?.homeScore || 0,
    awayScore: gameDoc?.awayScore || 0,
    gameClockMs: Number.isFinite(gameDoc?.liveClockMs) ? gameDoc.liveClockMs : 0,
    sport: gameDoc?.sport || state.sport,
    onCourt: Array.isArray(liveLineup.onCourt) ? liveLineup.onCourt : [],
    bench: Array.isArray(liveLineup.bench) ? liveLineup.bench : []
  });
  Object.assign(state, next);
  syncViewerClock({ ...gameDoc, liveClockRunning: false });
  if (els.playsFeed) {
    els.playsFeed.innerHTML = `<div data-placeholder="plays" class="text-center text-sand/40 py-8">${placeholder}</div>`;
  }
  renderScoreboard();
  renderStats();
  renderLineup();
}

function processNewEvents(events, { announce = true, preserveSeededOpponentGoalStats = false } = {}) {
  const newEvents = collectVisibleLiveEventsSequentially(events, {
    seenIds: state.eventIds,
    resetBoundaryMs: state.lastResetAt
  });
  newEvents.forEach(event => {
    state.eventIds.add(event.id);
    syncViewerClock(event);
    if (event.type === 'reset') {
      const resetAt = getTimestampMs(event.createdAt) || Date.now();
      if (resetAt > (state.lastResetAt || 0)) {
        state.lastResetAt = resetAt;
      }
      const next = applyResetEventState(state, event);
      Object.assign(state, next);
      state.eventIds.add(event.id);
      if (els.playsFeed) {
        els.playsFeed.innerHTML = '<div data-placeholder="plays" class="text-center text-sand/40 py-8">Game reset. Waiting for plays...</div>';
      }
      renderScoreboard();
      renderStats();
      renderLineup();
      return;
    }
    const transition = applyViewerEventToState(state, event, { preserveSeededOpponentGoalStats });
    Object.assign(state, transition.state);

    if (transition.shouldRenderLineup) {
      renderLineup();
    }
    if (transition.shouldRenderScoreboard) {
      renderScoreboard(transition.animateScoreboard);
    }
    if (transition.shouldRenderPlayByPlay) {
      renderPlayByPlay(event, true);
      announcePlayEvent(event, announce);
    }
    if (transition.shouldRenderStats) {
      renderStats();
    }

    if (transition.shouldCelebrateScore) {
      showScoreCelebration(event);
      updateMomentum(event);
    } else if (transition.shouldCelebrateEvent) {
      showEventCelebration(event);
    }
  });
}

function retainActiveLiveEventWindow() {
  if (state.events.length <= ACTIVE_LIVE_EVENTS_LIMIT) return;
  state.events = state.events.slice(-ACTIVE_LIVE_EVENTS_LIMIT);
  rerenderPlayFeed();
}

function startLiveMode() {
  state.isLive = true;
  if (!state.liveClockTimer) state.liveClockTimer = window.setInterval(renderViewerClock, 250);
  els.liveBadge?.classList.remove('hidden');

  startEngagements();
  startLiveEvents();
  setConnectionBanner(false);
}

function startEngagements() {
  if (state.engagementsActive) return;
  state.engagementsActive = true;

  const instanceId = getDiamondInteractionInstanceId();
  if (instanceId === '') {
    setConnectionBanner(true, 'Diamond live interactions require a fresh game link.');
    return;
  }
  const subscribeChat = instanceId === null
    ? (callback, onError) => subscribeLiveChat(
        state.teamId,
        state.gameId,
        { limit: 100 },
        callback,
        onError
      )
    : (callback, onError) => subscribeDiamondLiveChat(
        state.teamId,
        state.gameId,
        { limit: 100, instanceId },
        callback,
        onError
      );
  const subscribeReactionStream = instanceId === null
    ? (callback, onError) => subscribeReactions(
        state.teamId,
        state.gameId,
        callback,
        onError
      )
    : (callback, onError) => subscribeDiamondReactions(
        state.teamId,
        state.gameId,
        { instanceId },
        callback,
        onError
      );

  const unsubChat = subscribeChat((messages) => {
    setConnectionBanner(false);
    state.chatMessages = messages;
    renderChat();
  }, (error) => {
    console.warn('Live chat subscription failed:', error);
    setConnectionBanner(true, formatFirestoreError(error));
  });
  state.unsubscribers.push(unsubChat);

  const unsubReactions = subscribeReactionStream((reaction) => {
    setConnectionBanner(false);
    showFloatingReaction(reaction);
  }, (error) => {
    console.warn('Live reactions subscription failed:', error);
    setConnectionBanner(true, formatFirestoreError(error));
  });
  state.unsubscribers.push(unsubReactions);

  // Public viewers read a sanitized projection and cannot write or listen to
  // the canonical game document. Presence needs a dedicated public endpoint;
  // do not generate a guaranteed permission denial in the meantime.
  if (!state.game?.isPublicProjection) {
    const unsubPresence = trackViewerPresence(state.teamId, state.gameId, (count) => {
      state.viewerCount = count;
      if (els.viewerCount) els.viewerCount.textContent = `${count} watching`;
    });
    state.unsubscribers.push(unsubPresence);
  }
}

let aggregateGeneration = 0;
let unsubscribeAggregateTotals = null;
function startAggregateTotals() {
  const generation = ++aggregateGeneration;
  unsubscribeAggregateTotals?.();
  state.aggregateRows = null;
  state.hasAggregateTotals = false;
  if (!state.isLive || state.game?.trackingEngine === DIAMOND_ENGINE) return;
  unsubscribeAggregateTotals = subscribeAggregatedStats(state.teamId, state.gameId, rows => {
    if (generation !== aggregateGeneration || !state.isLive) return;
    state.aggregateRows = rows;
    state.aggregateTotalsError = false;
    renderLineup();
  }, error => {
    if (generation !== aggregateGeneration) return;
    state.aggregateTotalsError = true;
    renderLineup();
  });
}

function startLiveEvents() {
  // Diamond plays come from the sanitized revisioned projection. Never attach
  // the classic flat listener, where a same-path recreation could expose an
  // earlier legacy game's events.
  if (state.game?.trackingEngine === DIAMOND_ENGINE) return;
  if (state.liveEventsActive) return;
  state.liveEventsActive = true;
  startAggregateTotals();
  state.liveEventsFirstLoad = true;
  const unsubEvents = subscribeLiveEvents(state.teamId, state.gameId, (events) => {
    setConnectionBanner(false);
    const isInitialLiveEventsLoad = state.liveEventsFirstLoad;
    if (state.liveEventsFirstLoad && events.length === 0) {
      // Show a message while waiting for first events
      const placeholder = els.playsFeed?.querySelector?.('[data-placeholder="plays"]');
      if (placeholder) placeholder.textContent = 'Connected. Waiting for plays...';
    }
    if (!state.liveEventsFirstLoad && events.length === 0) {
      const hadLiveState = state.events.length > 0 ||
        Object.keys(state.stats || {}).length > 0 ||
        Object.keys(state.opponentStats || {}).length > 0;
      if (hadLiveState) {
        resetViewerStateFromGameDoc(state.game, 'Game reset. Waiting for plays...');
      }
    }
    state.liveEventsFirstLoad = false;
    processNewEvents(events, {
      announce: !isInitialLiveEventsLoad,
      preserveSeededOpponentGoalStats: isInitialLiveEventsLoad
    });
    retainActiveLiveEventWindow();
  }, (error) => {
    console.warn('Live events subscription failed:', error);
    setConnectionBanner(true, formatFirestoreError(error));
    // Also show error in plays feed if no events have loaded yet
    if (state.events.length === 0 && els.playsFeed) {
      const placeholder = els.playsFeed?.querySelector?.('[data-placeholder="plays"]');
      if (placeholder) placeholder.textContent = 'Unable to connect to live data. Try refreshing.';
    }
  });
  state.unsubscribers.push(unsubEvents);
}

function stopLiveMode() {
  aggregateGeneration += 1;
  unsubscribeAggregateTotals?.();
  unsubscribeAggregateTotals = null;
  state.aggregateRows = null;
  state.hasAggregateTotals = false;
  state.isLive = false;
  if (state.liveClockTimer) window.clearInterval(state.liveClockTimer);
  state.liveClockTimer = null;
  state.unsubscribers.forEach(unsub => {
    try {
      unsub();
    } catch {
      // ignore
    }
  });
  state.unsubscribers = [];
  state.engagementsActive = false;
  state.liveEventsActive = false;
}

function showNotLiveOverlay() {
  els.notLiveOverlay?.classList.remove('hidden');
  els.endedOverlay?.classList.add('hidden');
  els.liveBadge?.classList.add('hidden');
}

function showEndedOverlay() {
  els.notLiveOverlay?.classList.add('hidden');
  els.endedOverlay?.classList.remove('hidden');
  els.liveBadge?.classList.add('hidden');
  const hasReplayPlayback = hasReplayExperienceAvailable();
  els.watchReplayBtn?.classList.toggle('hidden', !hasReplayPlayback);
  // Use game doc scores as authoritative for completed games
  const homeScore = state.game?.homeScore ?? state.homeScore;
  const awayScore = state.game?.awayScore ?? state.awayScore;
  state.homeScore = homeScore;
  state.awayScore = awayScore;
  renderScoreboard();
  if (els.finalScore) {
    els.finalScore.textContent = `${homeScore} - ${awayScore}`;
  }
}

async function startReplay() {
  state.isReplay = true;
  state.isLive = false;
  state.unsubscribers.forEach(unsub => {
    try {
      unsub();
    } catch {
      // ignore
    }
  });
  state.unsubscribers = [];
  state.engagementsActive = false;
  state.liveEventsActive = false;
  updateChatAvailability();

  // Show REPLAY badge instead of LIVE
  if (els.liveBadge) {
    els.liveBadge.classList.remove('hidden');
    const dot = document.getElementById('live-badge-dot');
    const text = document.getElementById('live-badge-text');
    if (dot) { dot.classList.remove('bg-red-500', 'animate-pulse'); dot.classList.add('bg-teal'); }
    if (text) { text.textContent = 'REPLAY'; text.classList.remove('text-red-400'); text.classList.add('text-teal'); }
  }

  if (els.playsFeed) els.playsFeed.innerHTML = '<div data-placeholder="plays" class="text-center text-sand/40 py-8">Loading replay data...</div>';

  let replayEvents, replayChat, replayReactions;
  try {
    const instanceId = getDiamondInteractionInstanceId();
    if (instanceId === '') {
      throw new Error('Diamond replay interaction identity is unavailable.');
    }
    [replayEvents, replayChat, replayReactions] = await Promise.all([
      getLiveEvents(state.teamId, state.gameId),
      instanceId === null
        ? getLiveChatHistory(state.teamId, state.gameId)
        : getDiamondLiveChatHistory(state.teamId, state.gameId, instanceId),
      instanceId === null
        ? getLiveReactions(state.teamId, state.gameId)
        : getDiamondLiveReactions(state.teamId, state.gameId, instanceId)
    ]);
  } catch (error) {
    console.warn('Failed to load replay data:', error);
    if (els.playsFeed) els.playsFeed.innerHTML = '<div class="text-center text-sand/60 py-8">Failed to load replay data. Try refreshing the page.</div>';
    return;
  }

  const replaySession = buildReplaySessionState({
    teamId: state.teamId,
    gameId: state.gameId,
    game: state.game,
    defaultPeriod: getDefaultLivePeriod({ game: state.game, team: state.team }),
    replayEvents,
    replayChat,
    replayReactions
  });

  state.replayEvents = replaySession.replayEvents;
  state.replayChat = replaySession.replayChat;
  state.replayReactions = replaySession.replayReactions;
  state.homeScore = replaySession.scoreboard.homeScore;
  state.awayScore = replaySession.scoreboard.awayScore;
  state.period = replaySession.scoreboard.period;
  state.gameClockMs = replaySession.scoreboard.gameClockMs;
  state.replayIndex = 0;
  state.replayChatIndex = 0;
  state.replayReactionIndex = 0;
  state.replayStartAt = replaySession.replayStartAt;

  els.replayControls?.classList.toggle('hidden', !replaySession.showReplayControls);
  els.reactionsBar?.classList.toggle('hidden', replaySession.hideReactionsBar);
  els.endedOverlay?.classList.toggle('hidden', replaySession.hideEndedOverlay);
  if (els.replayGameLink) {
    els.replayGameLink.href = replaySession.replayGameHref;
  }
  updateChatAvailability();

  if (!replaySession.hasReplayEvents) {
    if (els.playsFeed) els.playsFeed.innerHTML = `<div class="text-center text-sand/60 py-8">${replaySession.emptyStateMessage}</div>`;
    if (els.chatMessages) els.chatMessages.innerHTML = '';
    if (els.replayDuration) els.replayDuration.textContent = formatClock(0);
    if (els.replayCurrent) els.replayCurrent.textContent = formatClock(0);
    renderScoreboard();
    return;
  }

  state.events = [];
  state.eventIds = new Set();
  state.stats = {};
  state.opponentStats = {};

  renderScoreboard();
  if (els.playsFeed) els.playsFeed.innerHTML = '';
  if (els.chatMessages) els.chatMessages.innerHTML = '';

  const totalDuration = state.replayEvents[state.replayEvents.length - 1]?.gameClockMs || 0;
  if (els.replayDuration) els.replayDuration.textContent = formatClock(totalDuration);

  playReplay();
}

function playReplay() {
  state.replayPlaying = true;
  state.replayStartTime = Date.now();
  requestAnimationFrame(replayTick);
}

function replayTick() {
  if (!state.replayPlaying) return;
  const elapsed = getReplayElapsedMs(Date.now(), state.replayStartTime, state.replaySpeed);
  const replayWindow = collectReplayEventWindow({
    replayEvents: state.replayEvents,
    replayIndex: state.replayIndex,
    elapsedMs: elapsed
  });
  if (replayWindow.events.length) {
    processNewEvents(replayWindow.events);
  }
  state.replayIndex = replayWindow.nextReplayIndex;

  state.gameClockMs = elapsed;
  renderScoreboard();
  advanceReplayStreams(elapsed);
  if (els.replayCurrent) els.replayCurrent.textContent = formatClock(elapsed);

  const totalDuration = state.replayEvents[state.replayEvents.length - 1]?.gameClockMs || 0;
  if (els.replayProgress && totalDuration > 0) {
    els.replayProgress.value = (elapsed / totalDuration) * 100;
  }

  if (state.replayIndex < state.replayEvents.length) {
    requestAnimationFrame(replayTick);
  } else {
    state.replayPlaying = false;
  }
}

function advanceReplayStreams(elapsed) {
  const replayWindow = collectReplayStreamWindow({
    replayChat: state.replayChat,
    replayReactions: state.replayReactions,
    replayChatIndex: state.replayChatIndex,
    replayReactionIndex: state.replayReactionIndex,
    replayStartAt: state.replayStartAt
  }, elapsed);

  if (replayWindow.chatMessages.length) {
    state.chatMessages.push(...replayWindow.chatMessages);
  }
  state.replayChatIndex = replayWindow.nextReplayChatIndex;

  replayWindow.reactions.forEach((reaction) => {
    showFloatingReaction(reaction);
  });
  state.replayReactionIndex = replayWindow.nextReplayReactionIndex;

  if (state.chatMessages.length) {
    renderChat();
  }
}

function seekReplay(targetMs) {
  if (state.replayPlaying) {
    state.replayStartTime = rebaseReplayStartTimeMs(Date.now(), targetMs, state.replaySpeed);
  }

  if (!Array.isArray(state.replayEvents) || state.replayEvents.length === 0) {
    state.gameClockMs = targetMs;
    renderScoreboard();
    if (els.replayCurrent) els.replayCurrent.textContent = formatClock(targetMs);
    return;
  }
  state.events = [];
  state.eventIds = new Set();
  state.stats = {};
  state.opponentStats = {};
  state.onCourt = [];
  state.bench = [];
  state.homeScore = 0;
  state.awayScore = 0;
  state.period = getDefaultLivePeriod({ game: state.game, team: state.team });
  state.gameClockMs = targetMs;
  state.replayIndex = 0;
  state.replayChatIndex = 0;
  state.replayReactionIndex = 0;
  state.chatMessages = [];
  state.lastStatChange = null;
  state.scoringRun = { team: null, points: 0 };
  state.lastRunAnnounced = 0;

  if (els.playsFeed) els.playsFeed.innerHTML = '';
  if (els.chatMessages) {
    els.chatMessages.innerHTML = '';
  }

  const replayWindow = collectReplayEventWindow({
    replayEvents: state.replayEvents,
    replayIndex: state.replayIndex,
    elapsedMs: targetMs
  });
  if (replayWindow.events.length) {
    processNewEvents(replayWindow.events, { announce: false });
  }
  state.replayIndex = replayWindow.nextReplayIndex;

  advanceReplayStreams(targetMs);
  renderScoreboard();
  renderStats();
  renderLineup();
  if (els.replayCurrent) els.replayCurrent.textContent = formatClock(targetMs);
}

function getTimestampMs(ts) {
  return getReplayTimestampMs(ts);
}

function initReplayControls() {
  if (!els.replayPlay || !els.replayProgress) return;

  els.replayPlay.addEventListener('click', () => {
    state.replayPlaying = !state.replayPlaying;
    if (state.replayPlaying) {
      state.replayStartTime = Date.now() - (state.gameClockMs / state.replaySpeed);
      requestAnimationFrame(replayTick);
    }
  });

  document.querySelectorAll('[data-speed]').forEach(btn => {
    btn.addEventListener('click', () => {
      const speed = Number(btn.dataset.speed);
      if (!Number.isFinite(speed) || speed <= 0) return;
      if (state.replayPlaying) {
        const nowMs = Date.now();
        const currentElapsedMs = Number.isFinite(state.replayStartTime) && Number.isFinite(state.replaySpeed) && state.replaySpeed > 0
          ? getReplayElapsedMs(nowMs, state.replayStartTime, state.replaySpeed)
          : state.gameClockMs;
        state.gameClockMs = currentElapsedMs;
        if (els.replayCurrent) {
          els.replayCurrent.textContent = formatClock(currentElapsedMs);
        }
        state.replayStartTime = getReplayStartTimeAfterSpeedChange(
          nowMs,
          state.replayStartTime,
          state.replaySpeed,
          speed,
          currentElapsedMs
        );
      }
      state.replaySpeed = speed;
      document.querySelectorAll('.speed-btn').forEach(b => b.classList.remove('bg-teal', 'text-ink'));
      btn.classList.add('bg-teal', 'text-ink');
    });
  });

  els.replayProgress.addEventListener('input', (event) => {
    const totalDuration = state.replayEvents[state.replayEvents.length - 1]?.gameClockMs || 0;
    const ratio = Number(event.target.value) / 100;
    const target = totalDuration * ratio;
    seekReplay(target);
  });
}

async function generateAiResponse(question) {
  if (!state.user || state.game?.trackingEngine === DIAMOND_ENGINE) return;
  showAiThinking();
  try {
    const app = getApp();
    const ai = getAI(app, { backend: new GoogleAIBackend() });
    const model = getGenerativeModel(ai, { model: 'gemini-2.5-flash' });

    const prompt = buildAiPrompt(question);
    const result = await model.generateContent(prompt);
    const text = result.response.text();

    await postCurrentLiveChatMessage(text, {
      text,
      senderId: state.user?.uid || null,
      senderName: 'ALL PLAYS',
      senderPhotoUrl: null,
      isAnonymous: false
    });
  } catch (error) {
    console.warn('AI response failed:', error);
    await postCurrentLiveChatMessage('ALL PLAYS is unavailable right now.', {
      text: 'ALL PLAYS is unavailable right now.',
      senderId: state.user?.uid || null,
      senderName: 'ALL PLAYS',
      senderPhotoUrl: null,
      isAnonymous: false
    });
  } finally {
    hideAiThinking();
  }
}

function buildAiPrompt(question) {
  const excludePlayingTime = isPlayingTimeExcluded({ team: state.team, game: state.game });
  const recentEvents = state.events.slice(-20).map(ev => `${ev.period || ''} ${formatClock(ev.gameClockMs || 0)} - ${ev.description}`).join('\n');
  const statLines = state.players.map(p => {
    const stats = state.stats[p.id] || {};
    return `#${p.num || ''} ${p.name}: ${stats.pts || 0} PTS, ${stats.reb || 0} REB, ${stats.ast || 0} AST`;
  }).join('\n');
  const chatContext = state.chatMessages.slice(-10).map(m => `${m.senderName || 'Fan'}: ${m.text}`).join('\n');

  return appendExcludePlayingTimeAiInstruction(
    `You are ALL PLAYS, a helpful game assistant for a live basketball broadcast.\n\nCurrent score: ${state.homeScore} - ${state.awayScore}\nPeriod: ${state.period}\nClock: ${formatClock(state.gameClockMs)}\n\nRecent plays:\n${recentEvents || 'No events yet.'}\n\nPlayer stats:\n${statLines || 'No stats yet.'}\n\nRecent chat:\n${chatContext || 'No chat yet.'}\n\nQuestion: ${question}\n\nRespond in a concise, friendly broadcast tone.`,
    excludePlayingTime
  );
}

function showAiThinking() {
  if (els.aiThinking) {
    els.aiThinking.classList.remove('hidden');
    return;
  }
}

function hideAiThinking() {
  if (els.aiThinking) {
    els.aiThinking.classList.add('hidden');
    return;
  }
}

function getReactionEmoji(type) {
  const map = {
    fire: '\u{1F525}',
    clap: '\u{1F44F}',
    wow: '\u{1F632}',
    heart: '\u2764\uFE0F',
    hundred: '\u{1F4AF}'
  };
  return map[type] || '\u{1F525}';
}

function formatClock(ms) {
  const totalSeconds = Math.floor((ms || 0) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function formatChatMessage(text) {
  let formatted = escapeHtml(text);

  formatted = formatted.replace(
    /(^|\n)\s*[-*]\s+(?=\S)/g,
    '$1&bull; '
  );

  formatted = formatted.replace(
    /@all\s*plays/gi,
    '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal/20 text-teal font-semibold text-xs">@ALL PLAYS</span>'
  );

  formatted = formatted.replace(
    /(\bhttps?:\/\/[^\s<]+[^\s<.,;:!?"'\])>]|\bwww\.[^\s<]+[^\s<.,;:!?"'\])>])/gi,
    (url) => {
      const href = url.startsWith('www.') ? `https://${url}` : url;
      if (!isSafeUrl(href)) return url;
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="text-teal underline">${url}</a>`;
    }
  );

  formatted = formatted.replace(
    /`([^`]+)`/g,
    '<code class="bg-slate/70 text-sand px-1 py-0.5 rounded text-xs font-mono">$1</code>'
  );

  formatted = formatted.replace(
    /\*([^*]+)\*/g,
    '<strong>$1</strong>'
  );

  formatted = formatted.replace(
    /\b_([^_]+)_\b/g,
    '<em>$1</em>'
  );

  formatted = formatted.replace(
    /~([^~]+)~/g,
    '<del class="text-sand/60">$1</del>'
  );

  return formatted;
}

function isSafeUrl(href) {
  try {
    const url = new URL(href, window.location.origin);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function setConnectionBanner(show, message = 'Connection lost. Reconnecting...') {
  if (!els.connectionBanner) return;
  els.connectionBanner.textContent = message;
  els.connectionBanner.classList.toggle('hidden', !show);
}

function formatFirestoreError(error) {
  if (!error) return 'Connection lost. Reconnecting...';
  const code = error.code || '';
  if (code === 'permission-denied') return 'Live data unavailable (permission denied).';
  if (code === 'unavailable') return 'Live data unavailable (network).';
  return error.message || 'Connection lost. Reconnecting...';
}

function handleGameUpdate(gameDoc) {
  if (!gameDoc) return;
  syncViewerClock(gameDoc);
  const gameStatus = String(gameDoc.status || '').trim().toLowerCase();
  const isCancelled = gameStatus === 'cancelled' || gameStatus === 'canceled';
  const hasActiveLifecycle = hasActiveLiveLifecycle(gameDoc) && !isCancelled;
  const placementChanged = hasActiveLifecycle
    && !state.isReplay
    && state.game?.trackingEngine !== DIAMOND_ENGINE
    && gameDoc.trackingEngine !== DIAMOND_ENGINE
    && isManagedTeamInAwaySlot(state.game) !== isManagedTeamInAwaySlot(gameDoc);
  const presentationChanged = basketballPlaySide(state.game, state.team) !== basketballPlaySide(gameDoc, state.team);
  state.game = isCancelled && gameDoc.liveStatus === 'live'
    ? { ...gameDoc, liveStatus: 'cancelled' }
    : gameDoc;
  refreshVideoPanel();
  renderGameInfo();
  const resetAt = getTimestampMs(gameDoc.liveResetAt) || 0;
  const hasNewReset = resetAt > state.lastResetAt;
  if (hasNewReset || shouldResetViewerFromGameDoc(gameDoc, state)) {
    if (hasNewReset) state.lastResetAt = resetAt;
    resetViewerStateFromGameDoc(gameDoc, 'Game reset. Waiting for plays...');
  } else if (placementChanged) {
    // The retained scores belong to the teams, not the previous DOM slots.
    [state.homeScore, state.awayScore] = [state.awayScore, state.homeScore];
  }
  if (presentationChanged) refreshPlayFeedPresentation();
  if (gameDoc.liveLineup) {
    state.onCourt = Array.isArray(gameDoc.liveLineup.onCourt) ? gameDoc.liveLineup.onCourt : state.onCourt;
    state.bench = Array.isArray(gameDoc.liveLineup.bench) ? gameDoc.liveLineup.bench : state.bench;
    renderLineup();
  }
  if (!state.events.length) {
    state.homeScore = gameDoc.homeScore ?? state.homeScore;
    state.awayScore = gameDoc.awayScore ?? state.awayScore;
    state.period = gameDoc.period || state.period;
    if (Number.isFinite(gameDoc.liveClockMs)) {
      state.gameClockMs = gameDoc.liveClockMs;
    } else if (Number.isFinite(gameDoc.gameClockMs)) {
      state.gameClockMs = gameDoc.gameClockMs;
    }
    renderScoreboard();
  } else if (placementChanged) {
    renderScoreboard();
  }

  const canUseEngagements = !state.isReplay
    && !isCancelled
    && isViewerChatEnabled(gameDoc, { isReplay: false });
  if (canUseEngagements) {
    startEngagements();
  } else if (state.isLive || state.engagementsActive || state.liveEventsActive) {
    stopLiveMode();
  }

  if (hasActiveLifecycle) {
    if (!state.isLive && !state.isReplay) {
      els.notLiveOverlay?.classList.add('hidden');
      els.endedOverlay?.classList.add('hidden');
      startLiveMode();
    }
  } else if (hasCompletedReplayLifecycle(gameDoc)) {
    showEndedOverlay();
  } else {
    showNotLiveOverlay();
  }

  updateChatAvailability();
}

function updateChatAvailability() {
  state.chatEnabled = isViewerChatEnabled(state.game, { isReplay: state.isReplay });
  const diamondInstanceId = getDiamondInteractionInstanceId();
  const canWriteToChat = state.chatEnabled && !!state.user && diamondInstanceId !== '';

  if (els.chatInput) {
    if (canWriteToChat) {
      els.chatInput.removeAttribute('disabled');
      els.chatInput.placeholder = 'Send a message...';
    } else {
      els.chatInput.setAttribute('disabled', 'disabled');
      els.chatInput.placeholder = state.chatEnabled ? 'Sign in to join chat' : 'Chat disabled';
    }
  }
  if (els.chatAnonNotice) {
    els.chatAnonNotice.classList.toggle('hidden', !state.chatEnabled || !!state.user);
  }
  if (els.chatLockedNotice) {
    els.chatLockedNotice.textContent = state.chatEnabled
      ? 'Sign in to join live chat and reactions.'
      : 'Chat is disabled until game time.';
    els.chatLockedNotice.classList.toggle('hidden', canWriteToChat);
  }
  if (els.reactionsBar) {
    els.reactionsBar.classList.toggle('hidden', !canWriteToChat);
  }
}

async function init() {
  renderFooter(document.getElementById('footer-container'));

  const params = getUrlParams();
  state.teamId = params.teamId;
  state.gameId = params.gameId;
  state.isReplay = params.replay === 'true';
  state.broadcastSetupRequested = params.broadcast === 'setup';
  state.clipStartMs = Number.isFinite(Number(params.clipStart)) ? Number(params.clipStart) : null;
  state.clipEndMs = Number.isFinite(Number(params.clipEnd)) ? Number(params.clipEnd) : null;

  if (!state.teamId || !state.gameId) {
    if (els.playsFeed) els.playsFeed.innerHTML = '<div class="text-sand/60 text-center py-6">Invalid game link.</div>';
    return;
  }

  let team, game, players, configs;
  let teamContextError = null;
  let configsError = null;
  let playersError = null;
  try {
    const playersPromise = (state.isReplay
      ? getPlayers(state.teamId, { includeInactive: true })
      : getPlayers(state.teamId)
    ).catch((error) => {
      const code = String(error?.code || '');
      if (!['permission-denied', 'firestore/permission-denied'].includes(code)) {
        playersError = error;
      }
      console.warn('Failed to load optional roster for live game viewer:', error);
      return [];
    });
    [team, game, players, configs] = await Promise.all([
      // Replay/live links should still load team metadata for inactive teams.
      getGameDayTeamContext(state.teamId, state.gameId, { includeInactive: true }).catch((error) => {
        teamContextError = error;
        return null;
      }),
      getGame(state.teamId, state.gameId),
      playersPromise,
      getConfigs(state.teamId).catch((error) => {
        configsError = error;
        return [];
      })
    ]);
    if (game?.trackingEngine === DIAMOND_ENGINE && params.classic !== '1') {
      window.location.replace(buildDiamondViewerUrl({
        teamId: state.teamId,
        gameId: state.gameId,
        replay: state.isReplay,
        clipStart: state.clipStartMs,
        clipEnd: state.clipEndMs
      }));
      return;
    }
    if (game && game.isPublicProjection !== true && (teamContextError || configsError || playersError)) {
      throw teamContextError || configsError || playersError;
    }
  } catch (error) {
    console.warn('Failed to load game data:', error);
    if (els.playsFeed) els.playsFeed.innerHTML = '<div class="text-sand/60 text-center py-6">Failed to load game data. Check your connection and try refreshing.</div>';
    return;
  }

  if (!game) {
    if (els.playsFeed) els.playsFeed.innerHTML = '<div class="text-sand/60 text-center py-6">Game not found.</div>';
    return;
  }

  state.team = team || {
    id: state.teamId,
    name: game.teamName || game.homeTeamName || 'Home Team',
    sport: game.sport || null,
    photoUrl: game.teamPhotoUrl || game.homeTeamPhoto || null
  };
  state.game = game;
  state.players = players || [];
  state.sport = game?.sport || team?.sport || null;
  state.periods = null;
  state.statColumns = resolveLiveStatColumns({
    columns: state.statColumns,
    configs,
    game,
    team
  });
  state.opponentStats = game.opponentStats || {};
  if (game.liveLineup) {
    state.onCourt = Array.isArray(game.liveLineup.onCourt) ? game.liveLineup.onCourt : [];
    state.bench = Array.isArray(game.liveLineup.bench) ? game.liveLineup.bench : [];
  }
  state.homeScore = game.homeScore || 0;
  state.awayScore = game.awayScore || 0;
  state.period = game.period || getDefaultLivePeriod({ game, team });
  state.lastResetAt = getTimestampMs(game.liveResetAt) || 0;
  syncViewerClock(game);

  const seasonId = resolveTeamEntitlementSeasonId({ game, team: state.team });
  if (isRecordedReplayTeamPassGateEnabled({ game, team: state.team })) {
    try {
      state.teamEntitlement = await getTeamEntitlementStatus({ teamId: state.teamId, seasonId });
    } catch (error) {
      console.warn('Failed to load team entitlement:', error);
      state.teamEntitlement = { active: false, reason: 'load-failed', seasonId, tier: 'team-pass' };
    }
  } else {
    state.teamEntitlement = { active: false, reason: 'feature-disabled', seasonId, tier: 'team-pass' };
  }

  if (game.isPublicProjection === true) {
    const { observeReplayPlaybackAuth, unavailableReplayPlayback, createReplayPlaybackRevalidator } = await import('./game-replay-playback.js?v=8');
    if (state.isReplay && game.hasRecordedReplay !== false && hasCompletedReplayLifecycle(game)) {
      replayPlaybackRevalidator = createReplayPlaybackRevalidator({
        refresh: () => refreshVideoPanelNow(),
        invalidate: (message) => {
          ++replayPlaybackRequestId;
          setupVideoPanel(unavailableReplayPlayback(message));
        }
      });
    }
    const unsubscribePlaybackAuth = await observeReplayPlaybackAuth(() => {
      if (replayPlaybackRevalidator) {
        void replayPlaybackRevalidator.invalidateAndRefresh();
        return;
      }
      if (!hasCompletedReplayLifecycle(state.game)) return;
      ++replayPlaybackRequestId;
      setupVideoPanel(unavailableReplayPlayback('Checking replay access…'));
      void refreshVideoPanel({ force: true });
    });
    // Keep this observer through startReplay/stopLiveMode, which clear live
    // subscriptions. Its lifetime is the page, not the live event timeline.
    if (replayPlaybackRevalidator) {
      window.addEventListener('pagehide', (event) => {
        if (!event.persisted) unsubscribePlaybackAuth();
      });
    } else window.addEventListener('pagehide', unsubscribePlaybackAuth, { once: true });
  }
  refreshVideoPanel({ force: true });
  renderGameInfo();
  renderScoreboard();
  renderLineup();
  initTabs();
  initChat();
  initReactions();
  initReplayControls();
  initRecordedReplayControls();
  initNativeCameraControls();
  initAnnouncerControls();
  if (els.shareGameBtn) {
    els.shareGameBtn.addEventListener('click', async () => {
      const isReport = state.isReplay || hasCompletedReplayLifecycle(state.game);
      const url = isReport
        ? buildGameReportShareUrl({ teamId: state.teamId, gameId: state.gameId })
        : buildGameWatchShareUrl({ teamId: state.teamId, gameId: state.gameId });
      const shareText = buildShareText(isReport ? 'report' : 'live', url);
      const result = await shareOrCopy({
        title: isReport ? 'Game report' : 'Watch game',
        text: shareText.split('\n')[0],
        url,
        clipboardText: shareText
      });
      if (result.status === 'shared') showToast('Share sheet opened!');
      if (result.status === 'copied') showToast('Share text copied!');
      if (result.status === 'failed') showToast('Failed to share.');
    });
  }

  checkAuth(async (user) => {
    const changedPrincipal = state.user?.uid !== user?.uid;
    state.user = user;
    if (changedPrincipal && state.isLive) {
      state.aggregateRows = null; state.hasAggregateTotals = false; state.stats = {};
      renderLineup();
      startAggregateTotals();
    }
    state.broadcastRsvp = null;
    const streamingMode = String(state.team?.teamPermissions?.streaming?.mode || '').toLowerCase();
    const legacyStreamingMode = String(state.team?.streamAccessMode || '').toLowerCase();
    if (user && (streamingMode === 'all_confirmed' || ['confirmed_members', 'all_confirmed'].includes(legacyStreamingMode))) {
      state.broadcastRsvp = await getMyRsvp(state.teamId, state.gameId, user.uid).catch(() => null);
    }
    if (state.broadcastSetupRequested) {
      state.activeTab = 'video';
      state.hasUserSelectedTab = true;
    }
    renderHeader(document.getElementById('header-container'), user);
    if (!user) {
      const saved = sessionStorage.getItem('liveChatAnonName');
      state.anonName = saved || `Fan${Math.floor(1000 + Math.random() * 9000)}`;
      sessionStorage.setItem('liveChatAnonName', state.anonName);
      if (els.anonName) els.anonName.textContent = state.anonName;
      if (els.anonChange && !els.anonChange.dataset.bound) {
        els.anonChange.dataset.bound = 'true';
        els.anonChange.addEventListener('click', openAnonNameEditor);
      }
      if (els.anonSave && !els.anonSave.dataset.bound) {
        els.anonSave.dataset.bound = 'true';
        els.anonSave.addEventListener('click', saveAnonName);
      }
      if (els.anonCancel && !els.anonCancel.dataset.bound) {
        els.anonCancel.dataset.bound = 'true';
        els.anonCancel.addEventListener('click', closeAnonNameEditor);
      }
    } else {
      if (els.chatAnonNotice) els.chatAnonNotice.classList.add('hidden');
      closeAnonNameEditor();
    }
    rerenderPlayFeed();
    refreshVideoPanel({ force: true });
    if (state.broadcastSetupRequested && userCanUseNativeCamera()) {
      window.requestAnimationFrame(() => els.nativeCameraPanel?.scrollIntoView({ block: 'start' }));
    }
  }, { skipEmailVerificationCheck: true });

  if (state.isReplay) {
    await startReplay();
    return;
  }

  handleGameUpdate(game);
  const unsubGame = subscribeGame(state.teamId, state.gameId, (updated) => {
    handleGameUpdate(updated);
  }, (error) => {
    console.warn('Game subscription failed:', error);
    setConnectionBanner(true, formatFirestoreError(error));
  }, { publicProjection: game.isPublicProjection === true });
  state.unsubscribers.push(unsubGame);

  if (els.watchReplayBtn) {
    els.watchReplayBtn.addEventListener('click', () => {
      window.location.href = `live-game-overlay.html?teamId=${state.teamId}&gameId=${state.gameId}&replay=true`;
    });
  }

  if (els.replayGameLink) {
    els.replayGameLink.href = `game.html#teamId=${state.teamId}&gameId=${state.gameId}`;
  }
}

init().catch(error => {
  console.error('Live game init failed:', error);
  const feed = document.querySelector('#plays-feed');
  if (feed) feed.innerHTML = '<div class="text-sand/60 text-center py-6">Something went wrong loading the game. Try refreshing the page.</div>';
});
