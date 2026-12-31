import { JSDOM } from 'jsdom';
import * as liveBasketballPlay from '../../js/live-basketball-play.js';
import * as liveGameState from '../../js/live-game-state.js';
import * as liveAggregateStats from '../../js/live-aggregate-stats.js';
import { getOverlayLiveClockMs } from '../../js/live-game-overlay-model.js';
import { getTeamScorePair } from '../../js/season-record.js';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DIAMOND_ENGINE, buildDiamondViewerUrl } from '../../js/diamond-scorebook-routing.js';
import { isViewerChatEnabled } from '../../js/live-game-chat.js';
import { isRecordedReplayTeamPassGateEnabled, resolveTeamEntitlementSeasonId } from '../../js/team-entitlements-core.js';
import * as playingTimeVisibility from '../../js/playing-time-visibility.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

class MockClassList {
    constructor(initial = []) {
        this.tokens = new Set(initial);
    }

    add(...tokens) {
        tokens.forEach((token) => this.tokens.add(token));
    }

    remove(...tokens) {
        tokens.forEach((token) => this.tokens.delete(token));
    }

    contains(token) {
        return this.tokens.has(token);
    }

    toggle(token, force) {
        if (force === undefined) {
            if (this.tokens.has(token)) {
                this.tokens.delete(token);
                return false;
            }
            this.tokens.add(token);
            return true;
        }
        if (force) {
            this.tokens.add(token);
            return true;
        }
        this.tokens.delete(token);
        return false;
    }
}

class MockElement {
    constructor(id = '', tagName = 'div') {
        this.id = id;
        this.tagName = tagName.toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.dataset = {};
        this.style = {};
        this.attributes = new Map();
        this.listeners = new Map();
        const initiallyHidden = new Set([
            'chat-locked-notice',
            'replay-controls',
            'ended-overlay',
            'highlight-reel-start',
            'highlight-reel-stop',
            'highlight-reel-status'
        ]);
        this.classList = new MockClassList(initiallyHidden.has(id) ? ['hidden'] : []);
        this._textContent = '';
        this._innerHTML = '';
        this.value = '';
        this.selectedOptions = [];
        this.disabled = false;
        this.href = '';
        this.src = '';
        this.currentSrc = '';
        this.currentTime = 0;
        this.duration = Number.NaN;
        this.paused = true;
        this.playCalls = 0;
        this.pauseCalls = 0;
        this.scrollTop = 0;
    }

    set textContent(value) {
        this._textContent = String(value);
    }

    get textContent() {
        return this._textContent;
    }

    addEventListener(type, handler) {
        const handlers = this.listeners.get(type) || [];
        handlers.push(handler);
        this.listeners.set(type, handlers);
    }

    dispatchEvent(event) {
        const nextEvent = typeof event === 'string' ? { type: event } : event;
        if (!nextEvent?.type) return false;
        if (!nextEvent.target) nextEvent.target = this;
        if (!nextEvent.currentTarget) nextEvent.currentTarget = this;
        (this.listeners.get(nextEvent.type) || []).forEach((handler) => handler(nextEvent));
        return true;
    }

    click() {
        this.dispatchEvent({ type: 'click' });
    }

    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    removeChild(child) {
        this.children = this.children.filter((candidate) => candidate !== child);
        child.parentNode = null;
        return child;
    }

    insertBefore(child, before) {
        child.parentNode = this;
        if (!before) {
            this.children.push(child);
            return child;
        }
        const index = this.children.indexOf(before);
        if (index === -1) {
            this.children.push(child);
            return child;
        }
        this.children.splice(index, 0, child);
        return child;
    }

    remove() {
        if (this.parentNode) {
            this.parentNode.removeChild(this);
        }
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'disabled') {
            this.disabled = true;
        }
        if (name === 'href') {
            this.href = String(value);
        }
        if (name === 'src') {
            this.src = String(value);
            this.currentSrc = String(value);
        }
    }

    getAttribute(name) {
        return this.attributes.get(name) ?? null;
    }

    removeAttribute(name) {
        this.attributes.delete(name);
        if (name === 'disabled') {
            this.disabled = false;
        }
        if (name === 'href') {
            this.href = '';
        }
        if (name === 'src') {
            this.src = '';
            this.currentSrc = '';
        }
    }

    querySelector(selector) {
        if (selector === '[data-placeholder="plays"]') {
            return this.children.find((child) => child.dataset.placeholder === 'plays') || null;
        }
        return null;
    }

    querySelectorAll() {
        return [];
    }

    focus() {}

    setSelectionRange() {}

    play() {
        this.playCalls += 1;
        this.paused = false;
        return Promise.resolve();
    }

    pause() {
        this.pauseCalls += 1;
        this.paused = true;
    }

    load() {}

    set innerHTML(value) {
        this._innerHTML = String(value);
        this._textContent = this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        this.children = [];
        if (this._innerHTML.includes('data-placeholder="plays"')) {
            const placeholder = new MockElement('', 'div');
            placeholder.dataset.placeholder = 'plays';
            this.appendChild(placeholder);
        }
    }

    get innerHTML() {
        return this._innerHTML;
    }
}

function createEnvironment(realPlays) {
    const elements = new Map();
    const playDocument = realPlays ? new JSDOM('<div id="plays-feed"></div>').window.document : null;
    if (playDocument) elements.set('plays-feed', playDocument.getElementById('plays-feed'));

    const document = {
        body: playDocument?.body ?? new MockElement('body', 'body'),
        createElement(tagName) {
            return playDocument ? playDocument.createElement(tagName) : new MockElement('', tagName);
        },
        addEventListener() {},
        removeEventListener() {},
        getElementById(id) {
            return ensureElement(id);
        },
        querySelector(selector) {
            if (selector.startsWith('#')) {
                return ensureElement(selector.slice(1));
            }
            return null;
        },
        querySelectorAll(selector) {
            if (selector === '#mobile-tabs [data-tab]') {
                return [];
            }
            return [];
        }
    };

    function ensureElement(id) {
        if (!elements.has(id)) {
            elements.set(id, new MockElement(id));
        }
        return elements.get(id);
    }

    return { document, elements, ensureElement };
}

function buildModuleSource() {
    return readFileSync(new URL('../../js/live-game.js', import.meta.url), 'utf8')
        .replace(
            "import { basketballPlayDisplay, basketballPlaySide } from './live-basketball-play.js?v=1';",
            'const { basketballPlayDisplay, basketballPlaySide } = deps.liveBasketballPlay;'
        )
        .replace(/import[^;]+from '\.\/live-aggregate-stats\.js[^']*';/, 'const { applyLiveAggregateTotals } = deps.liveAggregateStats;')
        .replace("import { getTeamScorePair } from './season-record.js';", `const getTeamScorePair = ${getTeamScorePair.toString()};`)
        .replace(
            /import\s+\{[\s\S]*?deleteUploadedMediaObjects\s*\}\s+from\s+'\.\/db\.js\?v=\d+';/,
            'const { getGameDayTeamContext, getGame, getPlayers, subscribeAggregatedStats, subscribeLiveEvents, subscribeLiveChat, postLiveChatMessage, subscribeReactions, sendReaction, trackViewerPresence, getLiveEvents, getLiveChatHistory, getLiveReactions, getConfigs, getMyRsvp, subscribeGame, updateGame, uploadGameClip, deleteUploadedMediaObjects } = deps.db;'
        )
        .replace(
            /import \{ getUrlParams, escapeHtml, renderHeader, renderFooter, formatShortDate, formatTime, shareOrCopy \} from '\.\/utils\.js\?v=\d+';/,
            'const { getUrlParams, escapeHtml, renderHeader, renderFooter, formatShortDate, formatTime, shareOrCopy } = deps.utils;'
        )
        .replace(
            "import { computePanelVisibility } from './live-stream-utils.js?v=2';",
            'const { computePanelVisibility } = deps.liveStreamUtils;'
        )
        .replace(
            "import { hasFullTeamAccess } from './team-access.js?v=44339';",
            'const { hasFullTeamAccess } = deps.teamAccess;'
        )
        .replace(
            "import { buildScoreLinkedClipRecord, isScoredPlayEvent, validateGameClipFile } from './game-clips.js?v=1';",
            'const { buildScoreLinkedClipRecord, isScoredPlayEvent, validateGameClipFile } = deps.gameClips;'
        )
        .replace(
            /import\s+\{\s*checkAuth\s*\}\s+from\s+'\.\/auth\.js\?v=\d+';/,
            'const { checkAuth } = deps.auth;'
        )
        .replace(
            /import \{ isViewerChatEnabled \} from '\.\/live-game-chat\.js\?v=\d+';/,
            'const { isViewerChatEnabled } = deps.liveGameChat;'
        )
        .replace(
            /import \{ createSafeImageElement, resolveSafeProfilePhotoUrl, resolveSafeProfilePhotoWriteUrl \} from '\.\/safe-image-url\.js\?v=\d+';/,
            'const { createSafeImageElement, resolveSafeProfilePhotoUrl, resolveSafeProfilePhotoWriteUrl } = deps.safeImage;'
        )
        .replace(
            /import \{ DIAMOND_ENGINE, buildDiamondViewerUrl \} from '\.\/diamond-scorebook-routing\.js\?v=\d+';/,
            'const { DIAMOND_ENGINE, buildDiamondViewerUrl } = deps.diamondScorebookRouting;'
        )
        .replace(
            /import\s+\{\s*getLiveChatHistory as getDiamondLiveChatHistory,[\s\S]*?\}\s+from\s+'\.\/diamond-live-engagement-subscriptions\.js\?v=\d+';/,
            'const { getLiveChatHistory: getDiamondLiveChatHistory, getLiveReactions: getDiamondLiveReactions, postDiamondLiveChat, postDiamondLiveReaction, subscribeLiveChat: subscribeDiamondLiveChat, subscribeReactions: subscribeDiamondReactions } = deps.diamondLiveEngagement;'
        )
        .replace(
            "import { createPlayAnnouncer } from './live-game-announcer.js?v=2';",
            'const { createPlayAnnouncer } = deps.liveGameAnnouncer;'
        )
        .replace(
            "import {\n  buildReplaySessionState,\n  collectReplayEventWindow,\n  collectReplayStreamWindow,\n  getReplayElapsedMs,\n  getReplayStartTimeAfterSpeedChange,\n  getReplayTimestampMs,\n  rebaseReplayStartTimeMs\n} from './live-game-replay.js?v=3';",
            'const { buildReplaySessionState, collectReplayEventWindow, collectReplayStreamWindow, getReplayElapsedMs, getReplayStartTimeAfterSpeedChange, getReplayTimestampMs, rebaseReplayStartTimeMs } = deps.liveGameReplay;'
        )
        .replace(
            /import\s+\{\s*BROADCAST_SETUP_STATUSES,\s*BROADCAST_STREAM_STATUSES,\s*MAX_HIGHLIGHT_CLIP_MS,\s*buildBroadcastSetupSession,\s*buildHighlightReelPlaylist,\s*buildHighlightShareUrl,\s*buildStreamScoreContext,\s*canAccessNativeCameraCapture,\s*canSaveBroadcastSetupSession,\s*createHighlightClipDraft,\s*hasActiveLiveLifecycle,\s*hasCompletedReplayLifecycle,\s*resolveBroadcastProviderMetadata,\s*resolveBroadcastStreamControlState,\s*resolveReplayVideoOptions,\s*shouldReloadVideoPlayback\s*\}\s+from\s+'\.\/live-game-video\.js\?v=\d+';/,
            'const { BROADCAST_SETUP_STATUSES, BROADCAST_STREAM_STATUSES, MAX_HIGHLIGHT_CLIP_MS, buildBroadcastSetupSession, buildHighlightReelPlaylist, buildHighlightShareUrl, buildStreamScoreContext, canAccessNativeCameraCapture, canSaveBroadcastSetupSession, createHighlightClipDraft, hasActiveLiveLifecycle, hasCompletedReplayLifecycle, resolveBroadcastProviderMetadata, resolveBroadcastStreamControlState, resolveReplayVideoOptions, shouldReloadVideoPlayback } = deps.liveGameVideo;'
        )
        .replaceAll(
            "import('./game-replay-playback.js?v=8')",
            'Promise.resolve(deps.replayPlayback)'
        )
        .replace(
            /import \{ resolvePublicProjectionVideoOptions, getOverlayLiveClockMs \} from '\.\/live-game-overlay-model\.js\?v=\d+';/,
            'const { resolvePublicProjectionVideoOptions, getOverlayLiveClockMs } = deps.liveGameOverlayModel;'
        )
        .replace(
            /import \{ buildGameReportShareUrl, buildGameWatchShareUrl \} from '\.\/game-share-links\.js\?v=\d+';/,
            'const { buildGameReportShareUrl, buildGameWatchShareUrl } = deps.gameShareLinks;'
        )
        .replace(
            /import \{ TEAM_PASS_FEATURES, canAccessPremiumFanFeature, getTeamEntitlementStatus, isRecordedReplayTeamPassGateEnabled, resolveTeamEntitlementSeasonId \} from '\.\/team-entitlements\.js\?v=\d+';/,
            'const { TEAM_PASS_FEATURES, canAccessPremiumFanFeature, getTeamEntitlementStatus, isRecordedReplayTeamPassGateEnabled, resolveTeamEntitlementSeasonId } = deps.teamEntitlements;'
        )
        .replace(
            /import \{ TEAM_PASS_FEATURES, canAccessPremiumFanFeature, getTeamEntitlementStatus, isRecordedReplayTeamPassGateEnabled, resolveTeamEntitlementSeasonId \} from '\.\/team-entitlements\.js\?v=\d+';/,
            'const { TEAM_PASS_FEATURES, canAccessPremiumFanFeature, getTeamEntitlementStatus, isRecordedReplayTeamPassGateEnabled, resolveTeamEntitlementSeasonId } = deps.teamEntitlements;'
        )
        .replace(
            "import { getAI, getGenerativeModel, GoogleAIBackend } from './firebase-ai.js?v=1';",
            'const { getAI, getGenerativeModel, GoogleAIBackend } = deps.firebaseAi;'
        )
        .replace(
            "import { getApp } from './vendor/firebase-app.js';",
            'const { getApp } = deps.firebaseApp;'
        )
        .replace(
            /import\s+\{([\s\S]*?)\}\s+from\s+'\.\/live-game-state\.js\?v=\d+';/,
            (_, imports) => `const { ${imports.replace(/\s+/g, ' ').trim()} } = deps.liveGameState;`
        )
        .replace(
            /import\s+\{\s*getDefaultLivePeriod\s*\}\s+from\s+'\.\/live-sport-config\.js\?v=\d+';/,
            'const { getDefaultLivePeriod } = deps.liveSportConfig;'
        )
        .replace(
            /import\s+\{\s*BROADCAST_STREAM_HEARTBEAT_MS,\s*buildBroadcastRuntimeSession\s*\}\s+from\s+'\.\/game-day-broadcast\.js\?v=\d+';/,
            'const { BROADCAST_STREAM_HEARTBEAT_MS, buildBroadcastRuntimeSession } = deps.gameDayBroadcast;'
        )
        .replace(
            /import\s+\{[\s\S]*?\}\s+from\s+'\.\/playing-time-visibility\.js\?v=\d+';/,
            'const { appendExcludePlayingTimeAiInstruction, filterPlayingTimeStatColumns, filterPlayingTimeStatsByPlayer, isPlayingTimeExcluded } = deps.playingTimeVisibility;'
        )
        .replace(
            "init().catch(error => {\n  console.error('Live game init failed:', error);\n  const feed = document.querySelector('#plays-feed');\n  if (feed) feed.innerHTML = '<div class=\"text-sand/60 text-center py-6\">Something went wrong loading the game. Try refreshing the page.</div>';\n});",
            "const __initPromise = init().catch(error => {\n  console.error('Live game init failed:', error);\n  const feed = document.querySelector('#plays-feed');\n  if (feed) feed.innerHTML = '<div class=\"text-sand/60 text-center py-6\">Something went wrong loading the game. Try refreshing the page.</div>';\n});\nreturn { state, els, initPromise: __initPromise, seekReplay, handleGameUpdate, canAttachScoreLinkedClips, renderPlayByPlay };"
        );
}

const moduleSource = buildModuleSource();
const runModule = new AsyncFunction(
    'deps',
    'window',
    'document',
    'sessionStorage',
    'localStorage',
    'navigator',
    'URL',
    'URLSearchParams',
    'console',
    'setTimeout',
    'clearTimeout',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    moduleSource
);

async function bootReplayPage({
    config,
    replayEvents = [],
    game: gameOverrides = {},
    replay = true,
    useLiveState = false,
    classic,
    team: teamOverrides = {},
    teamContextError = null,
    waitForTeamContext,
    gameNotFound = false,
    useRealTeamEntitlementChecks = false,
    configsError = null,
    playersError = null,
    videoOptions = null,
    authorizedVideoOptions = videoOptions,
    publicProjectionVideoOptions = null,
    teamPassGateEnabled = false,
    videoUnlocked = false,
    realPlays = false
} = {}) {
    const { document, ensureElement } = createEnvironment(realPlays);
    const storage = new Map();
    const sessionStorage = {
        getItem(key) {
            return storage.has(key) ? storage.get(key) : null;
        },
        setItem(key, value) {
            storage.set(key, String(value));
        }
    };
    const configQuery = config ? `&config=${encodeURIComponent(config)}` : '';
    const location = new URL(`https://allplays.example/live-game.html?teamId=T1&gameId=G1&replay=${replay}${configQuery}`);
    const window = {
        document,
        setInterval: vi.fn(() => 1),
        clearInterval: vi.fn(),
        location,
        history: { replaceState() {} },
        navigator: { share: undefined, clipboard: { writeText: async () => {} } },
        matchMedia() {
            return {
                matches: false,
                addEventListener() {},
                removeEventListener() {}
            };
        },
        addEventListener() {},
        removeEventListener() {}
    };
    const game = {
        id: 'G1',
        date: '2026-03-21',
        liveStatus: 'completed',
        homeScore: 63,
        awayScore: 58,
        period: 'Final',
        recordedVideo: null,
        streamUrl: '',
        sport: 'basketball',
        ...gameOverrides
    };
    const replayStartRebaseCalls = [];
    const subscribeLiveChat = vi.fn(() => () => {});
    const subscribeReactions = vi.fn(() => () => {});
    const trackViewerPresence = vi.fn(() => () => {});
    const subscriptions = {};
    const captureSubscription = (source) => (_teamId, _gameId, next, error) => {
        subscriptions[source] = { next, error };
        return () => {};
    };
    const announceEvent = vi.fn(() => false);
    const deps = {
        liveAggregateStats,
        liveBasketballPlay,
        playingTimeVisibility,
        db: {
            subscribeAggregatedStats: () => () => {},
            getGameDayTeamContext: async () => {
                await waitForTeamContext;
                if (teamContextError) throw teamContextError;
                if (teamOverrides === null) return null;
                return { id: 'T1', name: 'Raptors', sport: 'basketball', ...teamOverrides };
            },
            getGame: async () => gameNotFound ? null : game,
            getPlayers: async () => {
                if (playersError) throw playersError;
                return [];
            },
            subscribeLiveEvents: captureSubscription('events'),
            subscribeLiveChat,
            postLiveChatMessage: async () => {},
            subscribeReactions,
            sendReaction: async () => {},
            trackViewerPresence,
            getLiveEvents: async () => replayEvents,
            getLiveChatHistory: async () => [],
            getLiveReactions: async () => [],
            getConfigs: async () => {
                if (configsError) throw configsError;
                return [];
            },
            subscribeGame: captureSubscription('game'),
            updateGame: async () => {},
            uploadGameClip: async () => ({ url: '' }),
            deleteUploadedMediaObjects: async () => undefined
        },
        utils: {
            getUrlParams: () => ({ teamId: 'T1', gameId: 'G1', replay: String(replay), config, classic }),
            escapeHtml: (value) => String(value ?? ''),
            renderHeader() {},
            renderFooter() {},
            formatShortDate: () => 'Mar 21',
            formatTime: () => '8:25 PM',
            shareOrCopy: async () => ({ status: 'copied' })
        },
        liveStreamUtils: {
            computePanelVisibility: () => ({
                showVideoPanel: false,
                showVideoTab: false,
                showExternalLink: false
            })
        },
        teamAccess: { hasFullTeamAccess: () => false },
        gameClips: {
            buildScoreLinkedClipRecord: () => ({}),
            isScoredPlayEvent: () => false,
            validateGameClipFile: () => {}
        },
        auth: {
            checkAuth(callback) {
                callback(null);
            }
        },
        liveGameChat: { isViewerChatEnabled },
        safeImage: {
            createSafeImageElement: () => null,
            resolveSafeProfilePhotoUrl: () => '',
            resolveSafeProfilePhotoWriteUrl: () => ''
        },
        liveGameAnnouncer: {
            createPlayAnnouncer: () => ({
                isSupported: () => true,
                isEnabled: () => false,
                isPaused: () => false,
                setEnabled: () => false,
                setPaused: () => false,
                announceEvent
            })
        },
        liveGameReplay: {
            buildReplaySessionState: ({ teamId, gameId, game = {}, defaultPeriod = 'Q1', replayEvents = [], replayChat = [], replayReactions = [] } = {}) => ({
                hasReplayEvents: replayEvents.length > 0,
                showReplayControls: true,
                hideReactionsBar: true,
                hideEndedOverlay: true,
                replayGameHref: `game.html#teamId=${teamId}&gameId=${gameId}`,
                emptyStateMessage: 'No play-by-play data available for this game.',
                scoreboard: {
                    homeScore: replayEvents.length ? 0 : (game.homeScore ?? 0),
                    awayScore: replayEvents.length ? 0 : (game.awayScore ?? 0),
                    period: replayEvents.length ? defaultPeriod : (game.period || defaultPeriod),
                    gameClockMs: 0
                },
                replayEvents: [...replayEvents].sort((a, b) => (a?.gameClockMs || 0) - (b?.gameClockMs || 0)),
                replayChat: [...replayChat],
                replayReactions: [...replayReactions],
                replayStartAt: 0
            }),
            collectReplayEventWindow: ({ replayEvents = [], replayIndex = 0, elapsedMs = 0 } = {}) => {
                const events = [];
                let nextReplayIndex = replayIndex;
                while (nextReplayIndex < replayEvents.length && (replayEvents[nextReplayIndex]?.gameClockMs || 0) <= elapsedMs) {
                    events.push(replayEvents[nextReplayIndex]);
                    nextReplayIndex += 1;
                }
                return { events, nextReplayIndex };
            },
            collectReplayStreamWindow: ({ replayChat = [], replayReactions = [], replayChatIndex = 0, replayReactionIndex = 0, replayStartAt = 0 } = {}, elapsedMs = 0) => {
                const replayTime = replayStartAt + elapsedMs;
                const chatMessages = [];
                let nextReplayChatIndex = replayChatIndex;
                while (nextReplayChatIndex < replayChat.length) {
                    const message = replayChat[nextReplayChatIndex];
                    const timestamp = message?.createdAt?.toMillis?.() ?? message?.createdAt ?? null;
                    if (timestamp != null && timestamp > replayTime) break;
                    chatMessages.push(message);
                    nextReplayChatIndex += 1;
                }

                const reactions = [];
                let nextReplayReactionIndex = replayReactionIndex;
                while (nextReplayReactionIndex < replayReactions.length) {
                    const reaction = replayReactions[nextReplayReactionIndex];
                    const timestamp = reaction?.createdAt?.toMillis?.() ?? reaction?.createdAt ?? null;
                    if (timestamp != null && timestamp > replayTime) break;
                    reactions.push(reaction);
                    nextReplayReactionIndex += 1;
                }

                return { chatMessages, nextReplayChatIndex, reactions, nextReplayReactionIndex };
            },
            getReplayElapsedMs: () => 0,
            getReplayStartTimeAfterSpeedChange: () => 0,
            getReplayTimestampMs: (value) => value?.toMillis?.() ?? value ?? null,
            rebaseReplayStartTimeMs: (nowMs, currentElapsedMs, replaySpeed) => {
                replayStartRebaseCalls.push({ nowMs, currentElapsedMs, replaySpeed });
                return 12345;
            }
        },
        liveGameVideo: {
            BROADCAST_SETUP_STATUSES: {
                CHECKING: 'checking_permissions',
                READY: 'ready_for_managed_stream',
                FAILED: 'permission_failed'
            },
            BROADCAST_STREAM_STATUSES: {
                SETUP_REQUIRED: 'setup_required',
                READY: 'ready',
                STARTING: 'starting',
                LIVE: 'live',
                FAILED: 'failed'
            },
            MAX_HIGHLIGHT_CLIP_MS: 60000,
            buildBroadcastSetupSession: () => ({}),
            buildHighlightReelPlaylist: (clips = [], { durationMs, replaySourceUrl } = {}) => clips
                .map((clip, index) => ({ clip, index }))
                .filter(({ clip }) => !clip?.mediaUrl && (!clip?.videoUrl || clip.videoUrl === replaySourceUrl))
                .map(({ clip, index }) => {
                    const startMs = Number(clip?.startMs);
                    const rawEndMs = Number(clip?.endMs);
                    const endMs = Math.min(rawEndMs, startMs + 60000, Number.isFinite(durationMs) ? durationMs : rawEndMs);
                    if (!Number.isFinite(startMs) || !Number.isFinite(rawEndMs) || startMs < 0 || endMs <= startMs) return null;
                    return { title: clip.title || `Highlight ${index + 1}`, startMs, endMs };
                })
                .filter(Boolean),
            buildHighlightShareUrl: () => '',
            buildStreamScoreContext: () => null,
            canAccessNativeCameraCapture: () => false,
            canSaveBroadcastSetupSession: () => false,
            createHighlightClipDraft: () => ({ startMs: 0, endMs: 0, title: '' }),
            hasActiveLiveLifecycle: (game = {}) => {
                const activeStatuses = new Set(['live', 'in_progress', 'in-progress']);
                const compatibleStatuses = new Set(['scheduled', ...activeStatuses]);
                const status = String(game.status || '').trim().toLowerCase();
                const liveStatus = String(game.liveStatus || '').trim().toLowerCase();
                return activeStatuses.has(liveStatus || status)
                    && [status, liveStatus].filter(Boolean).every((value) => compatibleStatuses.has(value))
                    && game.isCancelled !== true
                    && game.deleted !== true
                    && game.isDeleted !== true;
            },
            hasCompletedReplayLifecycle: (game = {}) => {
                const completedStatuses = new Set(['completed', 'final']);
                const status = String(game.status || '').trim().toLowerCase();
                const liveStatus = String(game.liveStatus || '').trim().toLowerCase();
                return (completedStatuses.has(status)
                        && (!liveStatus || completedStatuses.has(liveStatus) || liveStatus === 'scheduled'))
                    || (!status && completedStatuses.has(liveStatus));
            },
            resolveBroadcastStreamControlState: ({ status = 'setup_required', cameraReady = false, microphoneReady = false } = {}) => ({
                status,
                label: status,
                mediaReady: cameraReady && microphoneReady,
                showBegin: cameraReady && microphoneReady && status === 'ready',
                beginDisabled: !(cameraReady && microphoneReady && status === 'ready'),
                showRetry: status === 'failed',
                isLive: status === 'live'
            }),
            resolveReplayVideoOptions: () => videoOptions,
            shouldReloadVideoPlayback: (current, next) => current?.mode !== next?.mode
                || current?.sourceUrl !== next?.sourceUrl
                || current?.isRecordedReplay !== next?.isRecordedReplay
        },
        replayPlayback: {
            createReplayPlaybackRevalidator: ({ refresh }) => ({ refresh, invalidateAndRefresh: refresh, stop: () => {} }),
            observeReplayPlaybackAuth: async () => () => {},
            unavailableReplayPlayback: () => ({ mode: 'none', hasVideo: false, sourceUrl: null }),
            resolveAuthorizedReplayPlayback: async () => authorizedVideoOptions
        },
        liveGameOverlayModel: {
            getOverlayLiveClockMs,
            resolvePublicProjectionVideoOptions: () => publicProjectionVideoOptions
        },
        gameShareLinks: {
            buildGameReportShareUrl: () => 'https://share.allplays.ai/report?teamId=T1&gameId=G1',
            buildGameWatchShareUrl: () => 'https://share.allplays.ai/watch?teamId=T1&gameId=G1'
        },
        teamEntitlements: {
            TEAM_PASS_FEATURES: { RECORDED_REPLAY: 'recorded-replay' },
            canAccessPremiumFanFeature: () => videoUnlocked,
            getTeamEntitlementStatus: () => ({ active: videoUnlocked, isActive: videoUnlocked }),
            isRecordedReplayTeamPassGateEnabled: useRealTeamEntitlementChecks
                ? isRecordedReplayTeamPassGateEnabled
                : () => teamPassGateEnabled,
            resolveTeamEntitlementSeasonId: useRealTeamEntitlementChecks
                ? resolveTeamEntitlementSeasonId
                : () => null
        },
        firebaseAi: {
            getAI: () => ({}),
            getGenerativeModel: () => ({ generateContent: async () => ({ response: { text: () => '' } }) }),
            GoogleAIBackend: {}
        },
        firebaseApp: { getApp: () => ({}) },
        liveGameState: useLiveState ? liveGameState : {
            resolveOpponentDisplayName: () => 'Opponent',
            normalizeLiveStatColumns: (columns) => columns || [],
            resolveLiveStatColumns: () => [],
            renderViewerLineupSections: () => ({
                onCourtIds: [],
                benchIds: [],
                onCourtHtml: '',
                benchHtml: ''
            }),
            renderOpponentStatsCards: () => '',
            applyResetEventState() {},
            applyViewerEventToState: () => ({
                state: {},
                shouldRenderLineup: false,
                shouldRenderScoreboard: false,
                shouldRenderPlayByPlay: false,
                shouldRenderStats: false,
                shouldCelebrateScore: false,
                shouldCelebrateEvent: false
            }),
            shouldResetViewerFromGameDoc: () => false,
            collectVisibleLiveEventsSequentially: (events) => events
        },
        liveSportConfig: {
            getDefaultLivePeriod: () => 'Final'
        },
        gameDayBroadcast: {
            BROADCAST_STREAM_HEARTBEAT_MS: 15000,
            buildBroadcastRuntimeSession: ({ existingSession = {}, status = 'ready' } = {}) => ({
                ...existingSession,
                localStreamStatus: status
            })
        },
        diamondScorebookRouting: {
            DIAMOND_ENGINE,
            buildDiamondViewerUrl
        },
        diamondLiveEngagement: {
            getLiveChatHistory: async () => [],
            getLiveReactions: async () => [],
            postDiamondLiveChat: async () => {},
            postDiamondLiveReaction: async () => {},
            subscribeLiveChat,
            subscribeReactions
        }
    };

    const moduleInstance = await runModule(
        deps,
        window,
        document,
        sessionStorage,
        sessionStorage,
        window.navigator,
        URL,
        URLSearchParams,
        console,
        setTimeout,
        clearTimeout,
        () => 1,
        () => {}
    );
    await moduleInstance.initPromise;

    return {
        subscriptions,
        announceEvent,
        element: ensureElement,
        finalScore: ensureElement('final-score'),
        homeScore: ensureElement('home-score'),
        awayScore: ensureElement('away-score'),
        chatInput: ensureElement('chat-input'),
        chatLockedNotice: ensureElement('chat-locked-notice'),
        engagementSubscriptions: { subscribeLiveChat, subscribeReactions, trackViewerPresence },
        replayControls: ensureElement('replay-controls'),
        replayStartRebaseCalls,
        canAttachScoreLinkedClips: moduleInstance.canAttachScoreLinkedClips,
        seekReplay: moduleInstance.seekReplay,
        handleGameUpdate: moduleInstance.handleGameUpdate,
        renderPlayByPlay: moduleInstance.renderPlayByPlay,
        opponentStats: ensureElement('opponent-stats'),
        lineupOnCourt: ensureElement('lineup-oncourt'),
        lineupBench: ensureElement('lineup-bench'),
        endedOverlay: ensureElement('ended-overlay'),
        watchReplayBtn: ensureElement('watch-replay-btn'),
        overlayViewLink: ensureElement('overlay-view-link'),
        overlayViewLinkLabel: ensureElement('overlay-view-link-label'),
        videoPaywall: ensureElement('video-paywall'),
        videoIframe: ensureElement('youtube-stream-iframe'),
        recordedReplayVideo: ensureElement('recorded-replay-video'),
        highlightReelStart: ensureElement('highlight-reel-start'),
        highlightReelStop: ensureElement('highlight-reel-stop'),
        highlightReelStatus: ensureElement('highlight-reel-status'),
        state: moduleInstance.state
    };
}

describe('live game replay initialization', () => {
    const recordedReplayWithHighlights = (savedHighlights) => ({
        mode: 'recorded',
        isRecordedReplay: true,
        isPublicProjectionVideo: false,
        hasVideo: true,
        sourceUrl: 'https://cdn.example.com/games/game-1.mp4',
        publicUrl: 'https://video.example.com/games/game-1',
        durationMs: 120_000,
        clipStartMs: null,
        clipEndMs: null,
        savedHighlights,
        mediaHub: { highlights: savedHighlights },
        gameClips: [],
        replayState: null
    });

    it('plays two stored timestamp highlights sequentially and completes the reel', async () => {
        const page = await bootReplayPage({
            videoOptions: recordedReplayWithHighlights([
                { title: 'Opening steal', startMs: 5_000, endMs: 15_000 },
                { title: 'Winning shot', startMs: 30_000, endMs: 40_000 },
                { title: 'Uploaded interview', mediaUrl: 'https://cdn.example.com/interview.mp4' }
            ])
        });

        expect(page.highlightReelStart.classList.contains('hidden')).toBe(false);
        page.highlightReelStart.click();
        await Promise.resolve();

        expect(page.recordedReplayVideo.currentTime).toBe(5);
        expect(page.recordedReplayVideo.playCalls).toBe(1);
        expect(page.highlightReelStatus.textContent).toContain('Opening steal');
        expect(page.highlightReelStatus.textContent).toContain('1 of 2');
        expect(page.highlightReelStop.classList.contains('hidden')).toBe(false);

        page.recordedReplayVideo.currentTime = 15;
        page.recordedReplayVideo.dispatchEvent('timeupdate');
        await Promise.resolve();

        expect(page.recordedReplayVideo.currentTime).toBe(30);
        expect(page.recordedReplayVideo.playCalls).toBe(2);
        expect(page.highlightReelStatus.textContent).toContain('Winning shot');
        expect(page.highlightReelStatus.textContent).toContain('2 of 2');

        page.recordedReplayVideo.currentTime = 40;
        page.recordedReplayVideo.dispatchEvent('timeupdate');

        expect(page.recordedReplayVideo.paused).toBe(true);
        expect(page.recordedReplayVideo.currentTime).toBe(40);
        expect(page.highlightReelStart.classList.contains('hidden')).toBe(false);
        expect(page.highlightReelStop.classList.contains('hidden')).toBe(true);
        expect(page.highlightReelStatus.classList.contains('hidden')).toBe(true);
        expect(page.state.videoPlayback.clipEndMs).toBeNull();
    });

    it('stops a reel without advancing on later time updates', async () => {
        const page = await bootReplayPage({
            videoOptions: recordedReplayWithHighlights([
                { title: 'First range', startMs: 10_000, endMs: 20_000 },
                { title: 'Second range', startMs: 50_000, endMs: 60_000 }
            ])
        });

        page.highlightReelStart.click();
        await Promise.resolve();
        page.highlightReelStop.click();
        page.recordedReplayVideo.currentTime = 20;
        page.recordedReplayVideo.dispatchEvent('timeupdate');

        expect(page.recordedReplayVideo.currentTime).toBe(20);
        expect(page.recordedReplayVideo.playCalls).toBe(1);
        expect(page.recordedReplayVideo.paused).toBe(true);
        expect(page.highlightReelStart.classList.contains('hidden')).toBe(false);
        expect(page.state.videoPlayback.clipEndMs).toBeNull();
    });

    it('hides the reel action when external clips leave fewer than two playable ranges', async () => {
        const page = await bootReplayPage({
            videoOptions: recordedReplayWithHighlights([
                { title: 'Only replay range', startMs: 10_000, endMs: 20_000 },
                { title: 'Standalone upload', mediaUrl: 'https://cdn.example.com/upload.mp4' },
                { title: 'Different source', startMs: 30_000, endMs: 40_000, videoUrl: 'https://cdn.example.com/other.mp4' }
            ])
        });

        expect(page.highlightReelStart.classList.contains('hidden')).toBe(true);
        expect(page.highlightReelStart.disabled).toBe(true);
    });

    it('preserves sanitized highlights when an authorized public replay source is released', async () => {
        const savedHighlights = [
            { title: 'First public range', startMs: 5_000, endMs: 15_000 },
            { title: 'Second public range', startMs: 20_000, endMs: 30_000 }
        ];
        const page = await bootReplayPage({
            game: {
                status: 'completed',
                liveStatus: 'scheduled',
                isPublicProjection: true,
                hasRecordedReplay: true
            },
            videoOptions: {
                mode: 'none',
                hasVideo: false,
                sourceUrl: null,
                savedHighlights,
                mediaHub: { highlights: savedHighlights },
                gameClips: []
            },
            authorizedVideoOptions: {
                mode: 'recorded',
                isRecordedReplay: true,
                isPublicProjectionVideo: true,
                hasVideo: true,
                sourceUrl: 'https://cdn.example.com/authorized/game-1.mp4',
                durationMs: 120_000,
                replayState: null
            }
        });

        expect(page.state.videoPlayback.savedHighlights).toEqual(savedHighlights);
        expect(page.highlightReelStart.classList.contains('hidden')).toBe(false);
    });

    it.each(['team-pass-enabled', 'team-pass-disabled'])('does not let the public %s query override replay authorization config', async (config) => {
        const page = await bootReplayPage({
            config,
            team: { teamPassConfig: { recordedReplayPaywallEnabled: true } }
        });

        expect(page.state.game).not.toHaveProperty('recordedReplayPaywallEnabled');
    });

    it('honors server-authoritative full access for projected owner and admin controls', async () => {
        const page = await bootReplayPage({
            team: {
                delegatedAccess: { full: true }
            }
        });

        expect(page.canAttachScoreLinkedClips()).toBe(true);
    });

    it('trusts a sanitized public replay projection after the server applies the Team Pass override', async () => {
        const page = await bootReplayPage({
            replay: true,
            teamPassGateEnabled: true,
            videoOptions: {
                mode: 'embed',
                isRecordedReplay: true,
                isPublicProjectionVideo: true,
                hasVideo: true,
                sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
                publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
            }
        });

        expect(page.videoPaywall.classList.contains('hidden')).toBe(true);
        expect(page.videoIframe.classList.contains('hidden')).toBe(false);
        expect(page.videoIframe.src).toBe('https://www.youtube.com/embed/PK1HyC37doc');
    });

    it('boots a sanitized public replay when private-team enrichment is unavailable', async () => {
        const page = await bootReplayPage({
            replay: true,
            team: null,
            useRealTeamEntitlementChecks: true,
            configsError: Object.assign(new Error('private configs'), { code: 'permission-denied' }),
            playersError: Object.assign(new Error('roster temporarily unavailable'), { code: 'unavailable' }),
            game: {
                status: 'completed',
                liveStatus: 'scheduled',
                isPublicProjection: true,
                season: 'legacy-season',
                teamName: 'Private Raptors'
            },
            videoOptions: {
                mode: 'embed',
                isRecordedReplay: true,
                isPublicProjectionVideo: true,
                hasVideo: true,
                sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
                publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
            }
        });

        expect(page.state.team).toMatchObject({ id: 'T1', name: 'Private Raptors' });
        expect(page.state.game.isPublicProjection).toBe(true);
        expect(page.state.teamEntitlement).toMatchObject({ seasonId: 'legacy-season', reason: 'feature-disabled' });
        expect(page.videoIframe.classList.contains('hidden')).toBe(false);
        expect(page.videoIframe.src).toBe('https://www.youtube.com/embed/PK1HyC37doc');
    });

    it('plays an active sanitized public video when private-team enrichment is unavailable', async () => {
        const page = await bootReplayPage({
            replay: false,
            teamContextError: Object.assign(new Error('private team'), { code: 'functions/not-found' }),
            configsError: Object.assign(new Error('private configs'), { code: 'permission-denied' }),
            playersError: Object.assign(new Error('roster temporarily unavailable'), { code: 'unavailable' }),
            game: {
                status: 'scheduled',
                liveStatus: 'live',
                isPublicProjection: true,
                teamName: 'Private Raptors',
                videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
            },
            videoOptions: {
                mode: 'none',
                isRecordedReplay: false,
                hasVideo: false,
                sourceUrl: null,
                publicUrl: null
            },
            publicProjectionVideoOptions: {
                mode: 'embed',
                isRecordedReplay: false,
                isPublicProjectionVideo: true,
                hasVideo: true,
                sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1',
                publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
            }
        });

        expect(page.state.team).toMatchObject({ id: 'T1', name: 'Private Raptors' });
        expect(page.state.game.isPublicProjection).toBe(true);
        expect(page.videoIframe.classList.contains('hidden')).toBe(false);
        expect(page.videoIframe.src).toBe('https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1');
    });

    it('renders public baseball scores and plays after a delayed private-team lookup failure', async () => {
        let finishTeamLookup;
        const waitForTeamContext = new Promise(resolve => { finishTeamLookup = resolve; });
        const denied = Object.assign(new Error('permission denied'), { code: 'permission-denied' });
        const boot = bootReplayPage({
            replay: false,
            useLiveState: true,
            useRealTeamEntitlementChecks: true,
            waitForTeamContext,
            teamContextError: denied,
            playersError: denied,
            configsError: denied,
            game: {
                status: 'live', liveStatus: 'live', sport: 'baseball', period: 'Top 1',
                isPublicProjection: true, isHome: true, teamName: 'Public Team',
                homeScore: 1, awayScore: 0
            }
        });
        await Promise.resolve();
        finishTeamLookup();
        const page = await boot;
        const feed = page.element('plays-feed');

        expect([page.homeScore.textContent, page.awayScore.textContent]).toEqual(['1', '0']);
        expect(page.state.team).toEqual({ id: 'T1', name: 'Public Team', sport: 'baseball', photoUrl: null });
        expect(page.state.teamEntitlement).toMatchObject({ seasonId: '2026', reason: 'feature-disabled' });
        expect(page.state.players).toEqual([]);
        expect(page.engagementSubscriptions.trackViewerPresence).not.toHaveBeenCalled();
        expect(feed.textContent).not.toContain('Something went wrong loading the game');
        page.subscriptions.events.next([{
            id: 'home-run', type: 'stat', statKey: 'hr', value: 1,
            description: 'Home run', homeScore: 1, awayScore: 0, createdAt: { toMillis: () => 1000 }
        }]);
        const cards = feed.children.filter(card => card.dataset.eventId);
        expect(cards).toHaveLength(1);
        expect(cards[0].textContent).toContain('Home run');
    });

    it('keeps a private game without a public projection unavailable to signed-out viewers', async () => {
        const page = await bootReplayPage({
            replay: false,
            team: null,
            gameNotFound: true,
            useRealTeamEntitlementChecks: true
        });

        expect(page.element('plays-feed').textContent).toBe('Game not found.');
        expect(page.homeScore.textContent).toBe('');
        expect(page.awayScore.textContent).toBe('');
        expect(page.subscriptions.events).toBeUndefined();
        expect(page.engagementSubscriptions.trackViewerPresence).not.toHaveBeenCalled();
    });

    it('keeps a scoped private viewer available when roster access is denied', async () => {
        const page = await bootReplayPage({
            replay: false,
            playersError: Object.assign(new Error('roster denied'), { code: 'permission-denied' }),
            game: { status: 'scheduled', liveStatus: 'live' }
        });

        expect(page.state.game).toMatchObject({ status: 'scheduled', liveStatus: 'live' });
        expect(page.state.players).toEqual([]);
    });

    it('does not start engagement subscriptions for an initially cancelled stale-live game', async () => {
        const page = await bootReplayPage({
            replay: false,
            game: {
                date: new Date(),
                status: 'cancelled',
                liveStatus: 'live'
            }
        });

        expect(page.state.isLive).toBe(false);
        expect(page.state.chatEnabled).toBe(false);
        expect(page.chatInput.disabled).toBe(true);
        expect(page.engagementSubscriptions.subscribeLiveChat).not.toHaveBeenCalled();
        expect(page.engagementSubscriptions.subscribeReactions).not.toHaveBeenCalled();
        expect(page.engagementSubscriptions.trackViewerPresence).not.toHaveBeenCalled();
    });

    it('does not advertise an overlay for a contradictory completed-live lifecycle', async () => {
        const page = await bootReplayPage({
            replay: false,
            game: { status: 'completed', liveStatus: 'live' },
            videoOptions: { mode: 'none', hasVideo: false, isRecordedReplay: false }
        });

        expect(page.overlayViewLink.classList.contains('hidden')).toBe(true);
    });

    it('does not open canonical presence tracking for a public projection viewer', async () => {
        const page = await bootReplayPage({
            replay: false,
            game: {
                date: new Date(),
                status: 'live',
                liveStatus: 'live',
                isPublicProjection: true
            }
        });

        expect(page.engagementSubscriptions.subscribeLiveChat).toHaveBeenCalledOnce();
        expect(page.engagementSubscriptions.subscribeReactions).toHaveBeenCalledOnce();
        expect(page.engagementSubscriptions.trackViewerPresence).not.toHaveBeenCalled();
    });

    it('stops an active viewer when a stale-live game is cancelled', async () => {
        const page = await bootReplayPage({ replayEvents: [] });
        const unsubscribers = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()];
        page.state.isReplay = false;
        page.state.isLive = true;
        page.state.engagementsActive = true;
        page.state.liveEventsActive = true;
        page.state.unsubscribers = unsubscribers;

        page.handleGameUpdate({
            ...page.state.game,
            status: 'cancelled',
            liveStatus: 'live'
        });

        expect(page.state.isLive).toBe(false);
        expect(page.state.game.liveStatus).toBe('cancelled');
        expect(page.state.engagementsActive).toBe(false);
        expect(page.state.liveEventsActive).toBe(false);
        expect(page.state.unsubscribers).toEqual([]);
        unsubscribers.forEach(unsubscribe => expect(unsubscribe).toHaveBeenCalledOnce());
    });

    it('preserves live-session timeline replay while requiring video for a statsheet-only completion', async () => {
        const completedLiveSession = await bootReplayPage({
            replay: false,
            game: { status: 'completed', liveStatus: 'completed' },
            videoOptions: { mode: 'none', isRecordedReplay: false, hasVideo: false }
        });

        expect(completedLiveSession.endedOverlay.classList.contains('hidden')).toBe(false);
        expect(completedLiveSession.watchReplayBtn.classList.contains('hidden')).toBe(false);
        expect(completedLiveSession.overlayViewLink.classList.contains('hidden')).toBe(false);
        expect(completedLiveSession.overlayViewLink.href).toContain('&replay=true');
        expect(completedLiveSession.overlayViewLinkLabel.textContent).toBe('Watch Replay');

        const reportOnly = await bootReplayPage({
            replay: false,
            game: { status: 'completed', liveStatus: 'scheduled' },
            videoOptions: { mode: 'none', isRecordedReplay: false, hasVideo: false }
        });

        expect(reportOnly.endedOverlay.classList.contains('hidden')).toBe(false);
        expect(reportOnly.watchReplayBtn.classList.contains('hidden')).toBe(true);
        expect(reportOnly.overlayViewLink.classList.contains('hidden')).toBe(true);

        const linkedReplay = await bootReplayPage({
            replay: false,
            game: { status: 'completed', liveStatus: 'scheduled' },
            videoOptions: {
                mode: 'embed',
                isRecordedReplay: true,
                hasVideo: true,
                sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc',
                publicUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
            }
        });

        expect(linkedReplay.watchReplayBtn.classList.contains('hidden')).toBe(false);
        expect(linkedReplay.overlayViewLink.classList.contains('hidden')).toBe(false);
        expect(linkedReplay.overlayViewLink.href).toContain('&replay=true');
        expect(linkedReplay.overlayViewLinkLabel.textContent).toBe('Watch Replay');
    });

    it('keeps no-reload video refreshes from exposing the generic empty state over media content', () => {
        const source = readFileSync(new URL('../../js/live-game.js', import.meta.url), 'utf8');
        const noReloadStart = source.indexOf('if (!force && !shouldReloadVideoPlayback(state.videoPlayback, nextPlayback)) {');
        const fullReloadStart = source.indexOf('setupVideoPanel(nextPlayback);', noReloadStart);
        const noReloadBranch = source.slice(noReloadStart, fullReloadStart);

        expect(noReloadBranch).toContain('const shouldShowVideoPanel = Boolean(');
        expect(noReloadBranch).toContain('hasMediaHubContent(state.videoPlayback?.mediaHub)');
        expect(noReloadBranch).toContain('state.videoPlayback?.gameClips?.length');
        expect(noReloadBranch).toContain('if (videoTab) videoTab.classList.toggle(\'hidden\', !state.hasVideoStream);');
        expect(noReloadBranch).toContain('renderReplayAvailabilityState({ shouldShowVideoPanel });');
        expect(noReloadBranch).not.toContain('renderReplayAvailabilityState();');
    });

    it('locks chat for replay pages with no saved events', async () => {
        const page = await bootReplayPage({ replayEvents: [] });

        expect(page.homeScore.textContent).toBe('63');
        expect(page.awayScore.textContent).toBe('58');
        expect(page.chatInput.disabled).toBe(true);
        expect(page.chatLockedNotice.classList.contains('hidden')).toBe(false);
        expect(page.replayControls.classList.contains('hidden')).toBe(false);
    });

    it('rebases active replay playback when the scrubber seeks', async () => {
        const page = await bootReplayPage({
            replayEvents: [
                {
                    id: 'event-1',
                    type: 'stat',
                    statKey: 'pts',
                    value: 2,
                    period: 'Q1',
                    gameClockMs: 1000,
                    description: 'Basket',
                    createdAt: { toMillis: () => 1000 }
                }
            ]
        });

        page.state.replayPlaying = true;
        page.state.replaySpeed = 4;
        page.state.replayStartTime = 1000;

        page.seekReplay(30_000);

        expect(page.replayStartRebaseCalls).toHaveLength(1);
        expect(page.replayStartRebaseCalls[0]).toMatchObject({
            currentElapsedMs: 30_000,
            replaySpeed: 4
        });
        expect(page.state.replayStartTime).toBe(12345);
        expect(page.state.gameClockMs).toBe(30_000);
    });

    it('reconciles stats and lineup when seeking before replay events', async () => {
        const page = await bootReplayPage({
            replayEvents: [
                {
                    id: 'event-1',
                    type: 'stat',
                    statKey: 'pts',
                    value: 2,
                    playerId: 'player-1',
                    period: 'Q1',
                    gameClockMs: 10_000,
                    description: 'Basket',
                    createdAt: { toMillis: () => 10_000 }
                }
            ]
        });

        page.state.stats = { 'player-1': { pts: 2 } };
        page.state.opponentStats = { 'opp-1': { name: 'Future Opponent', pts: 2 } };
        page.state.onCourt = ['player-1'];
        page.state.bench = ['player-2'];
        page.opponentStats.innerHTML = '<div>Future Opponent 2 PTS</div>';
        page.lineupOnCourt.innerHTML = '<div>Future Player 2 PTS</div>';
        page.lineupBench.innerHTML = '<div>Future Bench</div>';

        page.seekReplay(0);

        expect(page.state.stats).toEqual({});
        expect(page.state.opponentStats).toEqual({});
        expect(page.state.onCourt).toEqual([]);
        expect(page.state.bench).toEqual([]);
        expect(page.opponentStats.innerHTML).toBe('');
        expect(page.lineupOnCourt.innerHTML).toBe('');
        expect(page.lineupBench.innerHTML).toBe('');
    });

    it('applies the same replay chat lockout whether replay events exist or not', async () => {
        const emptyReplayPage = await bootReplayPage({ replayEvents: [] });
        const populatedReplayPage = await bootReplayPage({
            replayEvents: [
                {
                    id: 'event-1',
                    type: 'stat',
                    statKey: 'pts',
                    value: 2,
                    period: 'Q1',
                    gameClockMs: 1000,
                    description: 'Basket',
                    createdAt: { toMillis: () => 1000 }
                }
            ]
        });

        expect(emptyReplayPage.chatInput.disabled).toBe(true);
        expect(populatedReplayPage.chatInput.disabled).toBe(true);
        expect(emptyReplayPage.chatLockedNotice.classList.contains('hidden')).toBe(false);
        expect(populatedReplayPage.chatLockedNotice.classList.contains('hidden')).toBe(false);
    });
});

describe('classic live scoreboard placement', () => {
    const venue = { scoreOrientation: 'venue' };
    const teamOrder = { scoreOrientation: 'team-opponent' };
    const stamp = (ms) => ({ toMillis: () => ms });
    const hr = {
        id: 'hr', type: 'stat', playerId: 'batter', statKey: 'hr', value: 1,
        description: 'Home run', homeScore: 1, awayScore: 0, createdAt: stamp(1000)
    };
    const game = {
        isHome: false, liveStatus: 'live', sport: 'baseball', period: 'Top 1',
        opponent: 'Host', opponentTeamPhoto: '/host.png', homeScore: 0, awayScore: 0
    };
    const open = (fields = {}) => bootReplayPage({
        replay: false, useLiveState: true, game: { ...game, ...fields },
        team: { name: 'Visitor', photoUrl: '/visitor.png', sport: 'baseball' }
    });
    const deliver = (viewer, fields) => viewer.subscriptions.game.next({ ...game, ...fields });
    const events = (viewer, ...plays) => viewer.subscriptions.events.next(plays);
    const cards = (viewer) => viewer.element('plays-feed').children.filter((card) => card.dataset.eventId);
    function board(viewer, teamFirst, managed, opponent, { hostPhoto = true } = {}) {
        const visitor = ['Visitor', String(managed), '/visitor.png'];
        const host = ['Host', String(opponent), hostPhoto ? '/host.png' : null];
        const expected = teamFirst ? [visitor, host] : [host, visitor];
        expect(['home', 'away'].map((side) => {
            const photo = viewer.element(`${side}-team-photo`);
            return [
                viewer.element(`${side}-team-name`).textContent,
                viewer.element(`${side}-score`).textContent,
                photo.classList.contains('hidden') ? null : photo.src
            ];
        })).toEqual(expected);
        expect([viewer.state.homeScore, viewer.state.awayScore]).toEqual(expected.map((side) => Number(side[1])));
    }

    it.each([
        ['inferred venue to team order', {}, false, teamOrder, true],
        ['team order to explicit venue', teamOrder, true, venue, false],
        ['unchanged team order', teamOrder, true, teamOrder, true]
    ])('%s keeps the same scorer in both delivery orders and on fresh load', async (_, start, before, end, after) => {
        const snapshot = { ...end, homeScore: after ? 1 : 0, awayScore: after ? 0 : 1 };
        for (const playFirst of [true, false]) {
            const viewer = await open(start);
            board(viewer, before, 0, 0);
            if (playFirst) {
                events(viewer, hr);
                board(viewer, before, 1, 0);
                deliver(viewer, snapshot);
            } else {
                deliver(viewer, snapshot);
                board(viewer, after, 1, 0);
                expect(cards(viewer)).toHaveLength(0);
                events(viewer, hr);
            }
            board(viewer, after, 1, 0);
            const [card] = cards(viewer);
            expect(card.textContent).toContain('Home run');
            deliver(viewer, snapshot);
            events(viewer, hr);
            board(viewer, after, 1, 0);
            expect(cards(viewer)).toEqual([card]);
        }
        const fresh = await open(snapshot);
        board(fresh, after, 1, 0);
        events(fresh, hr);
        board(fresh, after, 1, 0);
        expect(cards(fresh)).toHaveLength(1);
    });

    it.each([
        ['inferred flip', {}, true],
        ['app venue metadata', { liveStartedAt: stamp(500) }, false],
        ['home game', { isHome: true }, true],
        ['shared mirror', { sharedScheduleSourceTeamId: 'source' }, true]
    ])('uses actual placement for %s and keeps missing photos hidden', async (_, fields, after) => {
        const viewer = await open({ ...fields, opponentTeamPhoto: null });
        events(viewer, hr);
        board(viewer, fields.isHome === true || !!fields.sharedScheduleSourceTeamId, 1, 0, { hostPhoto: false });
        deliver(viewer, { ...fields, opponentStats: {}, opponentTeamPhoto: null });
        board(viewer, after, 1, 0, { hostPhoto: false });
        expect(cards(viewer)).toHaveLength(1);
    });

    it('leaves Diamond classic fallback on snapshot scores without subscribing to classic plays', async () => {
        const diamond = { trackingEngine: DIAMOND_ENGINE };
        const viewer = await bootReplayPage({
            replay: false, classic: '1', useLiveState: true,
            game: { ...game, ...diamond, ...venue, homeScore: 2, awayScore: 5 },
            team: { name: 'Visitor', photoUrl: '/visitor.png', sport: 'baseball' }
        });
        board(viewer, false, 5, 2);
        expect(viewer.subscriptions.events).toBeUndefined();
        deliver(viewer, { ...diamond, ...teamOrder, homeScore: 6, awayScore: 2 });
        board(viewer, true, 6, 2);
        expect(cards(viewer)).toHaveLength(0);
        expect(viewer.subscriptions.events).toBeUndefined();
    });

    it('retains the newest partial event totals across stale snapshots, duplicates and listener errors', async () => {
        const viewer = await open();
        const scored = { ...hr, homeScore: 5, awayScore: 2 };
        events(viewer, scored);
        events(viewer, scored, { id: 'app-live-clock', type: 'clock_sync', awayScore: 7 });
        board(viewer, false, 7, 2);
        const [card] = cards(viewer);
        const stats = viewer.state.stats;
        const announcements = viewer.announceEvent.mock.calls.length;
        for (const source of ['events', 'game']) {
            viewer.subscriptions[source].error({ code: 'unavailable' });
            board(viewer, false, 7, 2);
            expect(cards(viewer)).toEqual([card]);
            expect(viewer.element('connection-banner').classList.contains('hidden')).toBe(false);
            events(viewer, scored);
            expect(viewer.element('connection-banner').classList.contains('hidden')).toBe(true);
        }
        for (let i = 0; i < 2; i++) {
            deliver(viewer, { ...teamOrder, homeScore: 5, awayScore: 2 });
            board(viewer, true, 7, 2);
            events(viewer, scored);
        }
        events(viewer, scored, { id: 'partial', type: 'clock_sync', awayScore: 3 });
        board(viewer, true, 7, 3);
        deliver(viewer, venue);
        board(viewer, false, 7, 3);
        expect(cards(viewer)).toEqual([card]);
        expect(viewer.state.stats).toBe(stats);
        expect(viewer.announceEvent).toHaveBeenCalledTimes(announcements);
        expect(viewer.homeScore.classList.contains('score-pulse')).toBe(false);
        expect(viewer.awayScore.classList.contains('score-pulse')).toBe(false);
    });

    it.each([true, false])('reset and placement change agree (reset event first: %s)', async (eventFirst) => {
        const viewer = await open();
        events(viewer, { ...hr, homeScore: 5, awayScore: 2 });
        const reset = { id: 'reset', type: 'reset', homeScore: 0, awayScore: 0, createdAt: stamp(2000) };
        if (eventFirst) {
            events(viewer, hr, reset);
            board(viewer, false, 0, 0);
        }
        deliver(viewer, { ...teamOrder, liveResetAt: stamp(2000) });
        board(viewer, true, 0, 0);
        expect(cards(viewer)).toHaveLength(0);
        expect(viewer.state.stats).toEqual({});
        events(viewer, hr, reset, { ...hr, id: 'late', createdAt: stamp(1500) }, { ...hr, id: 'new', createdAt: stamp(3000) });
        board(viewer, true, 1, 0);
        expect(cards(viewer).map((e) => e.dataset.eventId)).toEqual(['new']);
    });

    it.each(['scheduled', 'empty window', 'completed'])('preserves the %s branch', async (mode) => {
        const viewer = await open(teamOrder);
        events(viewer, hr);
        if (mode === 'scheduled') {
            deliver(viewer, { ...venue, liveStatus: 'scheduled' });
            board(viewer, false, 0, 0);
            expect(cards(viewer)).toHaveLength(0);
        } else if (mode === 'empty window') {
            events(viewer);
            board(viewer, true, 0, 0);
            expect(cards(viewer)).toHaveLength(0);
        } else {
            deliver(viewer, { ...venue, liveStatus: 'completed', homeScore: 2, awayScore: 5 });
            board(viewer, false, 5, 2);
            expect(viewer.finalScore.textContent).toBe('2 - 5');
            return;
        }
        deliver(viewer, venue);
        events(viewer, { ...hr, id: 'new' });
        board(viewer, false, 1, 0);
        expect(cards(viewer)).toHaveLength(1);
    });

    it.each([
        ['one missing', { homeScore: 0 }, 0, 2],
        ['both missing', {}, 5, 2],
        ['both zero', { homeScore: 0, awayScore: 0 }, 0, 0],
        ['complete pair', { homeScore: 5, awayScore: 2 }, 5, 2]
    ])('accepts snapshot scores with no plays: %s', async (_, scores, managed, opponent) => {
        const viewer = await open({ homeScore: 2, awayScore: 5 });
        deliver(viewer, { ...teamOrder, ...scores, homeScore: scores.homeScore, awayScore: scores.awayScore });
        board(viewer, true, managed, opponent);
        deliver(viewer, { ...teamOrder, homeScore: 0, awayScore: undefined });
        board(viewer, true, 0, opponent);
        expect(cards(viewer)).toHaveLength(0);
    });
});

it('keeps the visiting basketball correction signed and refreshes its venue side without replaying the event', async () => {
    const correction = {
        id: 'correction', type: 'stat', statKey: 'PtS', value: '-2', isOpponent: true,
        opponentPlayerName: 'Fixture Opponent', opponentPlayerNumber: '0',
        playerId: 'opponent', homeScore: 7, awayScore: 12, description: 'Fixture correction', period: 'Q1', gameClockMs: 1000, createdAt: 1000
    };
    const page = await bootReplayPage({
        useLiveState: true, replay: false, realPlays: true,
        game: { status: 'live', liveStatus: 'live', isHome: false, scoreOrientation: 'team-opponent' }
    });
    const card = () => [...page.element('plays-feed').children].find(row => row.dataset.eventId === correction.id);
    page.subscriptions.events.next([correction]);
    expect(card().className).toContain('event-home');
    expect(card().innerHTML).toContain('home-color">HOME');
    expect(card().innerHTML).toContain('home-color">Undo -2');
    expect(card().innerHTML).toContain('#0 Fixture Opponent');
    const scores = [page.state.homeScore, page.state.awayScore];
    const stats = JSON.stringify(page.state.stats);
    const retained = card();
    const wasSliding = retained.classList.contains('event-slide');
    page.handleGameUpdate({ ...page.state.game, isHome: true });
    expect(card()).toBe(retained);
    expect(card().className).toContain('event-away');
    expect(card().classList.contains('event-slide')).toBe(wasSliding);
    expect(card().innerHTML).toContain('away-color">Undo -2');
    expect([page.state.homeScore, page.state.awayScore]).toEqual(scores);
    expect(JSON.stringify(page.state.stats)).toBe(stats);
    page.handleGameUpdate({ ...page.state.game, isHome: false });
    expect(card().innerHTML).toContain('home-color">Undo -2');
    page.handleGameUpdate({ ...page.state.game, sport: 'soccer' });
    expect(card().innerHTML).toContain('away-color">AWAY');
    expect(card().innerHTML).not.toContain('Undo -2');
    expect(correction.isOpponent).toBe(true);
});

it('renders Classic basketball badges for each venue, keeping zero blank and three gold', async () => {
    const page = await bootReplayPage({ replay: false, useLiveState: true, realPlays: true, team: { sport: ' Basketball ' } });
    const feed = page.element('plays-feed');
    for (const game of [{ isHome: false, scoreOrientation: 'venue' }, { isHome: false, scoreOrientation: 'team-opponent' },
        { isHome: true }, { isHome: null }, {}]) {
        page.state.game = { ...game, sport: ' ', homeScore: 7, awayScore: 12 };
        for (const isOpponent of [undefined, true]) {
            const side = Boolean(isOpponent) !== (game.isHome === false) ? 'away' : 'home';
            for (const [statKey, value, label, color] of [
                ['REB', 1, ''], ['PtS', -1, 'Undo -1'], ['PoInTs', '-2', 'Undo -2'],
                ['pts', 1, '+1'], ['pts', '2', '+2'], ['pts', 3, '+3', 'text-gold'],
                ...[0, '0', undefined, '  ', 'invalid', NaN, Infinity].map(value => ['pts', value, ''])
            ]) {
                const event = Object.freeze({ type: 'stat', statKey, isOpponent, value, description: 'Fixture play' });
                feed.innerHTML = '';
                page.renderPlayByPlay(event);
                const [card] = feed.children;
                expect(card.className).toContain(`event-${side}`);
                expect(card.innerHTML).toContain(`${side}-color">${side.toUpperCase()}`);
                expect(card.innerHTML).toContain('Fixture play');
                if (label) expect(card.innerHTML).toContain(`text-2xl font-bold ${color || side + '-color'}">${label}`);
                else expect(card.innerHTML).not.toContain('text-2xl');
            }
        }
    }
});
