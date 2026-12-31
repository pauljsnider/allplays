import * as trackerWriteOrder from '../../js/tracker-write-order.js';
import * as statVisibility from '../../js/stat-leaderboards.js';
import { createFinishSummaryDraft } from '../../js/track-finish-summary.js';
import * as liveAggregateStats from '../../js/live-aggregate-stats.js';
import * as liveAggregatePersistence from '../../js/live-aggregate-persistence.js';
import { getTeamScorePair } from '../../js/season-record.js';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    readPersistedLiveTrackerPendingFinish,
    readPersistedLiveTrackerQueue,
    readPersistedLiveTrackerState,
    writePersistedLiveTrackerPendingFinish,
    writePersistedLiveTrackerQueue,
    writePersistedLiveTrackerState
} from '../../js/live-tracker-queue.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

class MockClassList {
    add() {}
    remove() {}
    toggle() {
        return false;
    }
}

class MockElement {
    constructor(id = '') {
        this.id = id;
        this.dataset = {};
        this.listeners = new Map();
        this.classList = new MockClassList();
        this.style = {};
        this.value = '';
        this.checked = false;
        this.disabled = false;
        this.textContent = '';
        this.innerHTML = '';
    }

    addEventListener(type, handler) {
        const handlers = this.listeners.get(type) || [];
        handlers.push(handler);
        this.listeners.set(type, handlers);
    }

    querySelector() {
        return null;
    }

    querySelectorAll() {
        return [];
    }
}

function createEnvironment() {
    const elements = new Map();

    function ensureElement(id) {
        if (!elements.has(id)) {
            elements.set(id, new MockElement(id));
        }
        return elements.get(id);
    }

    return {
        document: {
            querySelector(selector) {
                if (!selector.startsWith('#')) return null;
                return ensureElement(selector.slice(1));
            },
            querySelectorAll(selector) {
                if (selector === '.period-btn') return [];
                return [];
            },
            getElementById(id) {
                return ensureElement(id);
            }
        }
    };
}

function createStorage() {
    const state = {};
    return {
        state,
        getItem: vi.fn((key) => state[key] ?? null),
        setItem: vi.fn((key, value) => {
            state[key] = String(value);
        }),
        removeItem: vi.fn((key) => {
            delete state[key];
        })
    };
}

function replaceImport(source, pattern, replacement) {
    const updated = source.replace(pattern, replacement);
    if (updated === source) {
        throw new Error(`Failed to rewrite import for pattern: ${pattern}`);
    }
    return updated;
}

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceNamedImportByModulePath(source, modulePath, replacement) {
    const pattern = new RegExp(
        `import\\s*\\{[^}]*\\}\\s*from\\s*['"]${escapeRegex(modulePath)}(?:\\?v=[^'"]+)?['"];?\\s*`
    );
    return replaceImport(source, pattern, replacement);
}

function buildModuleSource(source = readFileSync(new URL('../../js/live-tracker.js', import.meta.url), 'utf8')) {
    const authHook = `checkAuth(async (user) => {\n  if (!user) {\n    window.location.href = 'login.html';\n    return;\n  }\n  currentUser = user;\n  await init();\n});`;

    source = source.replace(/import[^;]+from '\.\/stat-leaderboards\.js[^']*';/, 'const { splitPlayerStatsByVisibility, getPrivatePlayerStatIds, normalizeStoredStatKey } = deps.statVisibility;');
  source = source.replace(/import[^;]+from '\.\/live-aggregate-stats\.js[^']*';/, 'const { getLiveStatsEpoch, readLiveStatsForWrite } = deps.liveAggregateStats;')
    .replace(/import[^;]+from '\.\/live-aggregate-persistence\.js[^']*';/, 'const { persistLiveAggregateSnapshot, persistLiveEpochWrites, clearResetPrivateStats, resetLiveTrackerData } = deps.liveAggregatePersistence;');
  let rewritten = source.replace("import { getTeamScorePair } from './season-record.js';", `const getTeamScorePair = ${getTeamScorePair.toString()};`);
  rewritten = replaceNamedImportByModulePath(rewritten, './tracker-write-order.js', 'const { orderTrackerWrite, waitForTrackerWrites } = deps.trackerWriteOrder;');
  rewritten = replaceNamedImportByModulePath(rewritten, './track-finish-summary.js', 'const { createFinishSummaryDraft } = deps;');
    rewritten = replaceNamedImportByModulePath(
        rewritten,
        './db.js',
        'const { getTeam, getTeams, getGame, getPlayers, getConfigs, updateGame, collection, getDocs, deleteDoc, query, broadcastLiveEvent, subscribeLiveChat, postLiveChatMessage, setGameLiveStatus } = deps.db;'
    );
    rewritten = replaceImport(
        rewritten,
        /import\s*\{(?=[\s\S]*\bdb\b)[\s\S]*?\}\s*from\s*['"]\.\/firebase\.js(?:\?v=[^'"]+)?['"];?\s*/,
        'const { db, writeBatch, doc, setDoc, addDoc, onSnapshot, serverTimestamp, runTransaction } = deps.firebase;'
    );
    rewritten = replaceNamedImportByModulePath(rewritten, './utils.js', 'const { getUrlParams, escapeHtml } = deps.utils;');
    rewritten = replaceNamedImportByModulePath(rewritten, './auth.js', 'const { checkAuth } = deps.auth;');
    rewritten = replaceNamedImportByModulePath(rewritten, './safe-image-url.js', 'const { resolveSafeProfilePhotoWriteUrl } = deps.safeImageUrl;');
    rewritten = replaceImport(
        rewritten,
        /import\s*\{(?=[\s\S]*\bwriteBatch\b)(?=[\s\S]*\bonSnapshot\b)[\s\S]*?\}\s*from\s*['"]\.\/firebase\.js(?:\?v=[^'"]+)?['"];?\s*/,
        ''
    );
    rewritten = replaceNamedImportByModulePath(rewritten, './firebase-ai.js', 'const { getAI, getGenerativeModel, GoogleAIBackend } = deps.firebaseAi;');
    rewritten = replaceNamedImportByModulePath(rewritten, './vendor/firebase-app.js', 'const { getApp } = deps.firebaseApp;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-notes.js', 'const { isVoiceRecognitionSupported, normalizeGameNoteText, appendGameSummaryLine, buildGameNoteLogText } = deps.liveTrackerNotes;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-integrity.js', 'const { canApplySubstitution, applySubstitution } = deps.liveTrackerIntegrity;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-opponent-stats.js', 'const { hydrateOpponentStats } = deps.liveTrackerOpponentStats;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-resume.js', 'const { buildPersistedResumeClockState, deriveResumeClockState } = deps.liveTrackerResume;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-lineup.js', 'const { restoreLiveLineup } = deps.liveTrackerLineup;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-email.js', 'const { resolveFinalScore } = deps.liveTrackerEmail;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-reset.js', 'const { buildLiveResetEvent } = deps.liveTrackerReset;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-chat-unread.js', 'const { advanceLiveChatUnreadState } = deps.liveTrackerChatUnread;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-stream-utils.js', 'const { buildVideoTimestampMetadata, hasConfiguredLiveStream } = deps.liveStreamUtils;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-game-state.js', 'const { resolveLiveStatConfig, resolveLiveStatColumns } = deps.liveGameState;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-sport-config.js', 'const { getDefaultLivePeriod, getSportPeriodLabels } = deps.liveSportConfig;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-finish.js', 'const { buildOpponentStatsSnapshotFromEntries } = deps.liveTrackerFinish;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-queue.js', 'const { readPersistedLiveTrackerQueue, writePersistedLiveTrackerQueue, readPersistedLiveTrackerPendingFinish, writePersistedLiveTrackerPendingFinish, readPersistedLiveTrackerState, writePersistedLiveTrackerState } = deps.liveTrackerQueue;');
    rewritten = replaceNamedImportByModulePath(rewritten, './live-tracker-save-complete.js', 'const { commitFinishPlan, isTransientFinalizationFailure, runSaveAndCompleteWorkflow } = deps.liveTrackerSaveComplete;');
    rewritten = replaceNamedImportByModulePath(rewritten, './playing-time-visibility.js', 'const { appendExcludePlayingTimeAiInstruction = (p) => p, filterPlayingTimeStatColumns = (c) => c, isPlayingTimeExcluded = () => false } = deps.playingTimeVisibility || {};');

    return rewritten
        .replace(authHook, '').replace(/^export (?=function )/gm, '')
        .concat(`
return {
  state,
  liveState,
  scheduleRetry,
  retryPendingFinalizationNow,
  persistPendingEventQueue,
  persistPendingFinalization,
  persistLocalTrackerState,
  restoreLocalTrackerState,
  broadcastEvent,
  setContext(context = {}) {
    currentTeamId = context.teamId || null;
    currentGameId = context.gameId || null;
    currentGame = context.game || {};
  }
};`);
}

const moduleSource = buildModuleSource();
const runModule = new AsyncFunction(
    'deps',
    'window',
    'document',
    'console',
    'setTimeout',
    'clearTimeout',
    'alert',
    moduleSource
);

async function bootHarness({ broadcastImpl, commitImpl = async () => {}, setGameLiveStatusImpl = async () => {}, randomUUID = vi.fn(), storage = createStorage(), alertImpl = () => {} }) {
    const { document } = createEnvironment();
    const scheduledTimeouts = new Map();
    let nextTimeoutId = 1;
    const deps = { trackerWriteOrder, liveAggregateStats, liveAggregatePersistence: {
            ...liveAggregatePersistence,
            persistLiveEpochWrites: async ({ writes }) => broadcastImpl('team-1', 'game-9', writes[0].data)
        }, statVisibility,
        db: {
            getTeam: async () => ({}),
            getTeams: async () => [],
            getGame: async () => ({}),
            getPlayers: async () => [],
            getConfigs: async () => [],
            updateGame: async () => {},
            collection: () => ({}),
            getDocs: async () => ({ docs: [], size: 0, forEach() {} }),
            deleteDoc: async () => {},
            query: (value) => value,
            broadcastLiveEvent: broadcastImpl,
            subscribeLiveChat: () => () => {},
            postLiveChatMessage: async () => {},
            setGameLiveStatus: setGameLiveStatusImpl
        },
        firebase: {
            db: {},
            writeBatch: () => ({ set() {}, update() {}, commit: async () => {} }),
            doc: (_db, ...parts) => ({ path: parts.join('/') }),
            setDoc: async () => {},
            addDoc: async () => {},
            onSnapshot: () => () => {},
            serverTimestamp: () => ({ _methodName: 'serverTimestamp' }),
            runTransaction: async () => {}
        },
        utils: {
            getUrlParams: () => ({}),
            escapeHtml: (value) => String(value ?? '')
        },
        auth: {
            checkAuth: () => {}
        },
        safeImageUrl: {
            resolveSafeProfilePhotoWriteUrl: () => ''
        },
        firebaseAi: {
            getAI: () => ({}),
            getGenerativeModel: () => ({ generateContent: async () => ({ response: { text: () => '' } }) }),
            GoogleAIBackend: class {}
        },
        firebaseApp: {
            getApp: () => ({})
        },
        createFinishSummaryDraft,
        liveTrackerNotes: {
            isVoiceRecognitionSupported: () => false,
            normalizeGameNoteText: (text) => text,
            appendGameSummaryLine: (summary, line) => `${summary}\n${line}`.trim(),
            buildGameNoteLogText: (text) => text
        },
        liveTrackerIntegrity: {
            canApplySubstitution: () => true,
            applySubstitution: ({ onCourt = [], bench = [] } = {}) => ({ applied: false, onCourt, bench })
        },
        liveTrackerOpponentStats: {
            hydrateOpponentStats: () => ({ fouls: 0, time: 0 })
        },
        liveTrackerResume: {
            buildPersistedResumeClockState: () => ({}),
            deriveResumeClockState: () => ({ restored: false, period: 'Q1', clock: 0 })
        },
        liveTrackerLineup: {
            restoreLiveLineup: () => ({ onCourt: [], bench: [] })
        },
        liveTrackerEmail: {
            resolveFinalScore: (value) => Number(value || 0)
        },
        liveTrackerReset: {
            buildLiveResetEvent: () => ({})
        },
        liveTrackerChatUnread: {
            advanceLiveChatUnreadState: (state) => state
        },
        liveStreamUtils: {
            buildVideoTimestampMetadata: () => ({}),
            hasConfiguredLiveStream: () => false
        },
        liveGameState: {
            resolveLiveStatConfig: () => null,
            resolveLiveStatColumns: () => []
        },
        liveSportConfig: {
            getDefaultLivePeriod: () => 'Q1',
            getSportPeriodLabels: () => []
        },
        liveTrackerFinish: {
            buildOpponentStatsSnapshotFromEntries: () => ({})
        },
        liveTrackerQueue: {
            readPersistedLiveTrackerQueue,
            writePersistedLiveTrackerQueue,
            readPersistedLiveTrackerPendingFinish,
            writePersistedLiveTrackerPendingFinish,
            readPersistedLiveTrackerState,
            writePersistedLiveTrackerState
        },
        liveTrackerSaveComplete: {
            commitFinishPlan: commitImpl,
            isTransientFinalizationFailure: (error) => {
                if (error?.code === 'unavailable' || error?.code === 'deadline-exceeded') return true;
                if (error?.code === 'permission-denied' || error?.code === 'unauthenticated' || error?.code === 'invalid-argument') return false;
                return /offline|network/i.test(String(error?.message || ''));
            },
            runSaveAndCompleteWorkflow: async () => ({})
        }
    };
    const window = {
        location: { href: '' },
        localStorage: storage,
        crypto: { randomUUID },
        navigator: { onLine: true },
        addEventListener: () => {}
    };
    const setTimeoutStub = (callback) => {
        const timeoutId = nextTimeoutId++;
        scheduledTimeouts.set(timeoutId, callback);
        return timeoutId;
    };
    const clearTimeoutStub = (timeoutId) => {
        scheduledTimeouts.delete(timeoutId);
    };
    const flushOneTimer = async () => {
        const nextEntry = scheduledTimeouts.entries().next();
        if (nextEntry.done) return false;
        const [timeoutId, callback] = nextEntry.value;
        scheduledTimeouts.delete(timeoutId);
        await callback();
        await Promise.resolve();
        return true;
    };

    const page = await runModule(
        deps,
        window,
        document,
        console,
        setTimeoutStub,
        clearTimeoutStub,
        alertImpl
    );

    return {
        ...page,
        storage,
        flushOneTimer
    };
}

describe('live tracker retry queue persistence', () => {
    it('queues failed live events with stable client event IDs', async () => {
        const randomUUID = vi.fn(() => 'event-1');
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const attempts = [];
        const page = await bootHarness({
            randomUUID,
            broadcastImpl: async (_teamId, _gameId, event) => {
                attempts.push(event);
                throw new Error('offline');
            }
        });

        page.setContext({ teamId: 'team-1', gameId: 'game-9' });
        await page.broadcastEvent({ type: 'stat', statKey: 'pts', value: 2 });

        const queuedEvent = attempts[0];
        expect(queuedEvent).toMatchObject({
            type: 'stat',
            statKey: 'pts',
            value: 2,
            eventId: 'live-event-1'
        });
        expect(Date.parse(queuedEvent.clientCreatedAt)).toBeGreaterThan(0);
        expect(attempts).toEqual([queuedEvent]);
        expect(page.liveState.eventQueue).toHaveLength(1);
        expect(page.liveState.eventQueue[0]).toMatchObject({
            type: 'stat', statKey: 'pts', value: 2, eventId: 'live-event-1', liveStatsEpoch: ''
        });
        expect(readPersistedLiveTrackerQueue(page.storage, 'team-1', 'game-9')).toEqual(page.liveState.eventQueue);
        errorSpy.mockRestore();
    });

    it('keeps remaining pending events persisted until each replay succeeds', async () => {
        const firstEvent = { type: 'stat', statKey: 'pts', value: 2, liveStatsEpoch: '' };
        const secondEvent = { type: 'lineup', onCourt: ['p1', 'p2', 'p3', 'p4', 'p5'], liveStatsEpoch: '' };
        const randomUUID = vi.fn()
            .mockReturnValueOnce('event-1')
            .mockReturnValueOnce('event-2');
        const attempts = [];
        let secondEventAttempt = 0;

        const page = await bootHarness({
            randomUUID,
            broadcastImpl: async (_teamId, _gameId, event) => {
                attempts.push(event);
                if (event.type === 'lineup' && secondEventAttempt++ === 0) {
                    throw new Error('temporary network failure');
                }
            }
        });

        page.setContext({ teamId: 'team-1', gameId: 'game-9' });
        page.liveState.eventQueue = [firstEvent, secondEvent];
        page.persistPendingEventQueue();

        page.scheduleRetry({ resetBackoff: true });
        await page.flushOneTimer();

        const queuedSecondEvent = attempts[1];
        expect(queuedSecondEvent).toMatchObject({
            ...secondEvent,
            eventId: 'live-event-2'
        });
        expect(Date.parse(queuedSecondEvent.clientCreatedAt)).toBeGreaterThan(0);
        expect(attempts).toEqual([
            attempts[0],
            queuedSecondEvent
        ]);
        expect(attempts[0]).toMatchObject({ ...firstEvent, eventId: 'live-event-1' });
        expect(Date.parse(attempts[0].clientCreatedAt)).toBeGreaterThan(0);
        expect(page.liveState.eventQueue).toHaveLength(1);
        expect(page.liveState.eventQueue[0]).toMatchObject({
            ...secondEvent,
            eventId: 'live-event-2',
            liveStatsEpoch: ''
        });
        expect(readPersistedLiveTrackerQueue(page.storage, 'team-1', 'game-9')).toEqual(page.liveState.eventQueue);

        await page.flushOneTimer();

        expect(attempts).toEqual([
            attempts[0],
            queuedSecondEvent,
            queuedSecondEvent
        ]);
        expect(randomUUID).toHaveBeenCalledTimes(2);
        expect(page.liveState.eventQueue).toEqual([]);
        expect(readPersistedLiveTrackerQueue(page.storage, 'team-1', 'game-9')).toEqual([]);
    });

    it('restores local score, clock, period, queue, and undo history after refresh', async () => {
        const storage = createStorage();
        const firstPage = await bootHarness({
            storage,
            broadcastImpl: async () => {}
        });

        firstPage.setContext({ teamId: 'team-1', gameId: 'game-9' });
        firstPage.state.period = 'Q3';
        firstPage.state.clock = 185000;
        firstPage.state.running = true;
        firstPage.state.home = 21;
        firstPage.state.away = 19;
        firstPage.state.stats = { p1: { pts: 8, fouls: 1, time: 120000 } };
        firstPage.state.log = [{ text: '#1 PTS +2', period: 'Q3', clock: '03:05' }];
        firstPage.state.history = [{ action: '#1 PTS +2', home: 19, away: 19 }];
        firstPage.liveState.eventQueue = [{ type: 'stat', statKey: 'pts', value: 2, eventId: 'live-event-1' }];
        firstPage.persistPendingEventQueue();
        firstPage.persistLocalTrackerState();

        const refreshedPage = await bootHarness({
            storage,
            broadcastImpl: async () => {}
        });

        refreshedPage.setContext({ teamId: 'team-1', gameId: 'game-9' });
        refreshedPage.restoreLocalTrackerState();
        expect(readPersistedLiveTrackerQueue(storage, 'team-1', 'game-9')).toEqual([
            { type: 'stat', statKey: 'pts', value: 2, eventId: 'live-event-1' }
        ]);
        expect(refreshedPage.state).toMatchObject({
            period: 'Q3',
            clock: 185000,
            running: false,
            home: 21,
            away: 19,
            stats: { p1: { pts: 8, fouls: 1, time: 120000 } },
            log: [{ text: '#1 PTS +2', period: 'Q3', clock: '03:05' }],
            history: [{ action: '#1 PTS +2', home: 19, away: 19 }]
        });
        expect(refreshedPage.liveState.restoredLocalTrackerState).toBe(true);
    });

    it('drains queued scoring events before replaying a pending finalization', async () => {
        const operations = [];
        const pendingFinish = {
            version: 1,
            queuedAt: 123,
            finishPlan: {
                finalHome: 9,
                finalAway: 7,
                eventWrites: [],
                aggregatedStatsWrites: [],
                gameUpdate: { homeScore: 9, awayScore: 7, status: 'completed' }
            }
        };
        const page = await bootHarness({
            randomUUID: vi.fn(() => 'event-1'),
            broadcastImpl: async (_teamId, _gameId, event) => {
                operations.push({ type: 'live-event', event });
            },
            commitImpl: async ({ finishPlan }) => {
                operations.push({ type: 'finalization', finishPlan });
            },
            setGameLiveStatusImpl: async (_teamId, _gameId, status) => {
                operations.push({ type: 'live-status', status });
            }
        });

        page.setContext({ teamId: 'team-1', gameId: 'game-9' });
        page.liveState.eventQueue = [{ type: 'stat', statKey: 'pts', value: 2, liveStatsEpoch: '' }];
        page.persistPendingEventQueue();
        page.liveState.pendingFinish = pendingFinish;
        page.persistPendingFinalization();

        await page.retryPendingFinalizationNow({ resetBackoff: true });

        expect(operations[0]).toMatchObject({
            type: 'live-event',
            event: { type: 'stat', statKey: 'pts', value: 2, eventId: 'live-event-1' }
        });
        expect(Date.parse(operations[0].event.clientCreatedAt)).toBeGreaterThan(0);
        expect(operations).toEqual([
            operations[0],
            {
                type: 'finalization',
                finishPlan: pendingFinish.finishPlan
            },
            {
                type: 'live-status',
                status: 'completed'
            }
        ]);
        expect(page.liveState.eventQueue).toEqual([]);
        expect(page.liveState.pendingFinish).toBeNull();
        expect(readPersistedLiveTrackerQueue(page.storage, 'team-1', 'game-9')).toEqual([]);
        expect(readPersistedLiveTrackerPendingFinish(page.storage, 'team-1', 'game-9')).toBeNull();
    });


    it('does not keep auto-retrying pending finalization after a permanent permissions failure', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const alertCalls = [];
        const pendingFinish = {
            version: 1,
            queuedAt: 123,
            finishPlan: {
                finalHome: 9,
                finalAway: 7,
                eventWrites: [],
                aggregatedStatsWrites: [],
                gameUpdate: { homeScore: 9, awayScore: 7, status: 'completed' }
            }
        };
        const page = await bootHarness({
            broadcastImpl: async () => {},
            commitImpl: async () => {
                const error = new Error('Missing or insufficient permissions');
                error.code = 'permission-denied';
                throw error;
            },
            alertImpl: (message) => {
                alertCalls.push(message);
            }
        });

        page.setContext({ teamId: 'team-1', gameId: 'game-9' });
        page.liveState.pendingFinish = pendingFinish;
        page.persistPendingFinalization();

        await page.retryPendingFinalizationNow({ resetBackoff: true });

        expect(page.liveState.pendingFinish).toMatchObject({
            ...pendingFinish,
            lastError: 'Missing or insufficient permissions'
        });
        expect(page.liveState.finishRetryAttempt).toBe(0);
        expect(page.liveState.finishRetryTimeout).toBeNull();
        expect(alertCalls).toEqual(['Finalization sync failed: Missing or insufficient permissions']);
        expect(readPersistedLiveTrackerPendingFinish(page.storage, 'team-1', 'game-9')).toMatchObject({
            ...pendingFinish,
            lastError: 'Missing or insufficient permissions'
        });
        warnSpy.mockRestore();
    });

    it('keeps a failed pending finalization visible and retryable', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const pendingFinish = {
            version: 1,
            queuedAt: 123,
            finishPlan: {
                finalHome: 9,
                finalAway: 7,
                eventWrites: [],
                aggregatedStatsWrites: [],
                gameUpdate: { homeScore: 9, awayScore: 7, status: 'completed' }
            }
        };
        const page = await bootHarness({
            broadcastImpl: async () => {},
            commitImpl: async () => {
                throw new Error('still offline');
            }
        });

        page.setContext({ teamId: 'team-1', gameId: 'game-9' });
        page.liveState.pendingFinish = pendingFinish;
        page.persistPendingFinalization();

        await page.retryPendingFinalizationNow({ resetBackoff: true });

        expect(page.liveState.pendingFinish).toMatchObject({
            ...pendingFinish,
            lastError: 'still offline'
        });
        expect(page.liveState.finishRetryAttempt).toBe(1);
        expect(page.liveState.finishRetryTimeout).not.toBeNull();
        expect(readPersistedLiveTrackerPendingFinish(page.storage, 'team-1', 'game-9')).toMatchObject({
            ...pendingFinish,
            lastError: 'still offline'
        });
        warnSpy.mockRestore();
    });
});
