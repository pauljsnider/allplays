import * as trackerWriteOrder from '../../js/tracker-write-order.js';
import { releaseVersion } from '../helpers/browser-release.js';
import * as statVisibility from '../../js/stat-leaderboards.js';
import { createFinishSummaryDraft } from '../../js/track-finish-summary.js';
import * as liveAggregateStats from '../../js/live-aggregate-stats.js';
import * as liveAggregatePersistence from '../../js/live-aggregate-persistence.js';
import { getTeamScorePair } from '../../js/season-record.js';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { hydrateOpponentStats } from '../../js/live-tracker-opponent-stats.js';
import { resolveSafeProfilePhotoWriteUrl } from '../../js/safe-image-url.js';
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
  constructor() {
    this.tokens = new Set();
  }

  add(...tokens) {
    tokens.forEach(token => this.tokens.add(token));
  }

  remove(...tokens) {
    tokens.forEach(token => this.tokens.delete(token));
  }

  toggle(token, force) {
    if (force === true) {
      this.tokens.add(token);
      return true;
    }
    if (force === false) {
      this.tokens.delete(token);
      return false;
    }
    if (this.tokens.has(token)) {
      this.tokens.delete(token);
      return false;
    }
    this.tokens.add(token);
    return true;
  }
}

class MockElement {
  constructor(id = '') {
    this.id = id;
    this.dataset = {};
    this.listeners = new Map();
    this.classList = new MockClassList();
    this._innerHTML = '';
    this.queryGroups = {
      '[data-opp-edit]': [],
      '[data-opp-del]': [],
      '[data-opp-stat]': []
    };
  }

  addEventListener(type, handler) {
    const handlers = this.listeners.get(type) || [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }

  click() {
    (this.listeners.get('click') || []).forEach(handler => handler());
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this.queryGroups = {
      '[data-opp-edit]': [...this._innerHTML.matchAll(/data-opp-edit="([^"]+)"/g)].map(([, id]) => {
        const element = new MockElement();
        element.dataset.oppEdit = id;
        element.value = '';
        return element;
      }),
      '[data-opp-del]': [...this._innerHTML.matchAll(/data-opp-del="([^"]+)"/g)].map(([, id]) => {
        const element = new MockElement();
        element.dataset.oppDel = id;
        return element;
      }),
      '[data-opp-stat]': []
    };
  }

  get innerHTML() {
    return this._innerHTML;
  }

  querySelectorAll(selector) {
    return this.queryGroups[selector] || [];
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
      getElementById(id) {
        return ensureElement(id);
      }
    }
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
    .replace(/import[^;]+from '\.\/live-aggregate-persistence\.js[^']*';/, 'const { persistLiveAggregateSnapshot, persistLiveEpochWrites, clearResetPrivateStats } = deps.liveAggregatePersistence;');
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
    'const { db, writeBatch, doc, setDoc, addDoc, onSnapshot, runTransaction } = deps.firebase;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './utils.js',
    'const { getUrlParams, escapeHtml } = deps.utils;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './auth.js',
    'const { checkAuth } = deps.auth;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './safe-image-url.js',
    'const { resolveSafeProfilePhotoWriteUrl } = deps.safeImageUrl;'
  );
  rewritten = replaceImport(
    rewritten,
    /import\s*\{(?=[\s\S]*\bwriteBatch\b)(?=[\s\S]*\bonSnapshot\b)[\s\S]*?\}\s*from\s*['"]\.\/firebase\.js(?:\?v=[^'"]+)?['"];?\s*/,
    ''
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './firebase-ai.js',
    'const { getAI, getGenerativeModel, GoogleAIBackend } = deps.firebaseAi;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './vendor/firebase-app.js',
    'const { getApp } = deps.firebaseApp;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-notes.js',
    'const { isVoiceRecognitionSupported, normalizeGameNoteText, appendGameSummaryLine, buildGameNoteLogText } = deps.liveTrackerNotes;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-integrity.js',
    'const { canApplySubstitution, applySubstitution, resolveFinalScoreForCompletion, acquireSingleFlightLock, releaseSingleFlightLock } = deps.liveTrackerIntegrity;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-opponent-stats.js',
    'const { hydrateOpponentStats } = deps.liveTrackerOpponentStats;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-resume.js',
    'const { buildPersistedResumeClockState, deriveResumeClockState } = deps.liveTrackerResume;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-lineup.js',
    'const { restoreLiveLineup } = deps.liveTrackerLineup;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-email.js',
    'const { resolveFinalScore, resolveSummaryRecipient } = deps.liveTrackerEmail;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-reset.js',
    'const { buildLiveResetEvent } = deps.liveTrackerReset;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-chat-unread.js',
    'const { advanceLiveChatUnreadState } = deps.liveTrackerChatUnread;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-stream-utils.js',
    'const { buildVideoTimestampMetadata, hasConfiguredLiveStream } = deps.liveStreamUtils;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-game-state.js',
    'const { resolveLiveStatConfig, resolveLiveStatColumns } = deps.liveGameState;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-sport-config.js',
    'const { getDefaultLivePeriod, getSportPeriodLabels } = deps.liveSportConfig;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-finish.js',
    'const { buildOpponentStatsSnapshotFromEntries, buildFinishCompletionPlan, executeFinishNavigationPlan } = deps.liveTrackerFinish;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-queue.js',
    'const { readPersistedLiveTrackerQueue, writePersistedLiveTrackerQueue, readPersistedLiveTrackerPendingFinish, writePersistedLiveTrackerPendingFinish, readPersistedLiveTrackerState, writePersistedLiveTrackerState } = deps.liveTrackerQueue;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './live-tracker-save-complete.js',
    'const { commitFinishPlan, runSaveAndCompleteWorkflow } = deps.liveTrackerSaveComplete;'
  );
  rewritten = replaceNamedImportByModulePath(
    rewritten,
    './playing-time-visibility.js',
    'const { appendExcludePlayingTimeAiInstruction = (p) => p, filterPlayingTimeStatColumns = (c) => c, isPlayingTimeExcluded = () => false } = deps.playingTimeVisibility || {};'
  );

  return rewritten
    .replace(authHook, '').replace(/^export (?=function )/gm, '')
    .concat(`
return {
  state,
  els,
  renderOpponents,
  addSelectedOpponentRoster,
  setLinkedOpponentTeam,
  loadOpponentRoster,
  sendChatMessage,
  setContext(context = {}) {
    currentTeamId = context.teamId || null;
    currentGameId = context.gameId || null;
    currentConfig = context.config || null;
    currentGame = context.game || null;
  },
  setChatContext(context = {}) {
    currentTeamId = context.teamId || null;
    currentGameId = context.gameId || null;
    currentUser = context.user || null;
  },
  setOpponentRoster(players = [], selectedIds = []) {
    opponentRoster = players;
    opponentRosterSelected = new Set(selectedIds);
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

async function bootLiveTracker({
  updateGame,
  getPlayers = async () => [],
  postLiveChatMessage = async () => {},
  resolveProfilePhotoWriteUrl = resolveSafeProfilePhotoWriteUrl
}) {
  const { document } = createEnvironment();
  const scheduledTimeouts = new Map();
  let nextTimeoutId = 1;
  const deps = { trackerWriteOrder,
    liveAggregateStats, liveAggregatePersistence, statVisibility,
    db: {
      getTeam: async () => ({}),
      getTeams: async () => [],
      getGame: async () => ({}),
      getPlayers,
      getConfigs: async () => [],
      updateGame,
      collection: () => ({}),
      getDocs: async () => ({ docs: [], size: 0, forEach() {} }),
      deleteDoc: async () => {},
      query: () => ({}),
      broadcastLiveEvent: async () => {},
      subscribeLiveChat: () => () => {},
      postLiveChatMessage,
      setGameLiveStatus: async () => {}
    },
    firebase: {
      db: {},
      runTransaction: async (_db, callback) => callback({}),
      writeBatch: () => ({ set() {}, update() {}, commit: async () => {} }),
      doc: () => ({}),
      setDoc: async () => {},
      addDoc: async () => {},
      onSnapshot: () => () => {}
    },
    utils: {
      getUrlParams: () => ({}),
      escapeHtml: value => String(value ?? '')
    },
    auth: {
      checkAuth: () => {}
    },
    safeImageUrl: {
      resolveSafeProfilePhotoWriteUrl: resolveProfilePhotoWriteUrl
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
      normalizeGameNoteText: text => text,
      appendGameSummaryLine: (summary, line) => `${summary}\n${line}`.trim(),
      buildGameNoteLogText: text => text
    },
    liveTrackerIntegrity: {
      canApplySubstitution: () => true,
      applySubstitution: ({ onCourt = [], bench = [] } = {}) => ({ applied: false, onCourt, bench }),
      resolveFinalScoreForCompletion: () => ({}),
      acquireSingleFlightLock: () => true,
      releaseSingleFlightLock: () => {}
    },
    liveTrackerOpponentStats: {
      hydrateOpponentStats
    },
    liveTrackerResume: {
      buildPersistedResumeClockState: () => ({}),
      deriveResumeClockState: () => ({ restored: false, period: 'Q1', clock: 0 })
    },
    liveTrackerLineup: {
      restoreLiveLineup: () => ({ onCourt: [], bench: [] })
    },
    liveTrackerEmail: {
      resolveFinalScore: value => Number(value || 0),
      resolveSummaryRecipient: () => ''
    },
    liveTrackerReset: {
      buildLiveResetEvent: () => ({})
    },
    liveTrackerChatUnread: {
      advanceLiveChatUnreadState: state => state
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
      buildOpponentStatsSnapshotFromEntries: ({ opponentEntries = [], columns = [] } = {}) => {
        const opponentStats = {};
        opponentEntries.forEach((opp) => {
          opponentStats[opp.id] = {
            name: opp.name || '',
            number: opp.number || '',
            playerId: opp.playerId || null,
            photoUrl: opp.photoUrl || ''
          };
          columns.forEach((col) => {
            const key = col.toLowerCase();
            opponentStats[opp.id][key] = opp.stats?.[key] || 0;
          });
          opponentStats[opp.id].fouls = opp.stats?.fouls || 0;
        });
        return opponentStats;
      },
      buildFinishCompletionPlan: () => ({}),
      executeFinishNavigationPlan: () => {}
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
      commitFinishPlan: async () => {},
      runSaveAndCompleteWorkflow: async () => ({})
    }
  };
  const localStorageData = new Map();
  const window = {
    location: { href: '' },
    localStorage: {
      getItem: (key) => (localStorageData.has(key) ? localStorageData.get(key) : null),
      setItem: (key, value) => {
        localStorageData.set(key, String(value));
      },
      removeItem: (key) => {
        localStorageData.delete(key);
      }
    },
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
  const flushTimers = async () => {
    while (scheduledTimeouts.size) {
      const pending = [...scheduledTimeouts.entries()];
      scheduledTimeouts.clear();
      for (const [, callback] of pending) {
        await callback();
      }
      await Promise.resolve();
    }
  };

  const page = await runModule(
    deps,
    window,
    document,
    console,
    setTimeoutStub,
    clearTimeoutStub,
    () => {}
  );

  return {
    ...page,
    flushTimers,
    readPersistedState(teamId, gameId) {
      return readPersistedLiveTrackerState(window.localStorage, teamId, gameId);
    }
  };
}

describe('live tracker opponent stats harness', () => {
  it('rewrites module imports when cache-buster versions and formatting change', () => {
    let source = readFileSync(new URL('../../js/live-tracker.js', import.meta.url), 'utf8');
    const names = 'getTeam, getGameDayTeamContext, getTeams, getGame, getPlayers, getConfigs, updateGame, collection, getDocs, query, subscribeLiveChat, postLiveChatMessage, setGameLiveStatus';
    const declaration = `import { ${names} } from './db.js?v=${releaseVersion('js/db.js')}';`;
    expect(source).toContain(declaration);
    const multiline = declaration.replace(names, names.split(', ').join(',\n  '));
    source = source.replace(declaration, multiline);
    expect(source).toContain(multiline);
    for (const [name, count] of Object.entries({ db: 1, firebase: 2, utils: 1, auth: 1 })) {
      const id = `./${name}.js?v=${releaseVersion(`js/${name}.js`)}`, alternate = `./${name}.js?v=1`;
      expect(source.split(id)).toHaveLength(count + 1);
      source = source.replaceAll(id, alternate);
      expect(source).not.toContain(id);
      expect(source.split(alternate)).toHaveLength(count + 1);
    }
    expect(source).toContain(multiline.replace(/\?v=\d+/, '?v=1'));
    const rewritten = buildModuleSource(source);

    expect(rewritten).toContain('const { getTeam, getTeams, getGame, getPlayers, getConfigs, updateGame, collection, getDocs, deleteDoc, query, broadcastLiveEvent, subscribeLiveChat, postLiveChatMessage, setGameLiveStatus } = deps.db;');
    expect(rewritten).toContain('const { db, writeBatch, doc, setDoc, addDoc, onSnapshot, runTransaction } = deps.firebase;');
    expect(rewritten).not.toMatch(/import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/(?:db|firebase|utils|auth)\.js\?v=/);
  });

  it('falls back to a null avatar without blocking scorer chat writes', async () => {
    const writes = [];
    const page = await bootLiveTracker({
      updateGame: async () => {},
      postLiveChatMessage: async (...args) => writes.push(args)
    });
    page.setChatContext({
      teamId: 'team-1',
      gameId: 'game-1',
      user: {
        uid: 'scorekeeper-1',
        displayName: 'Score Keeper',
        photoURL: 'https://firebasestorage.googleapis.com/v0/b/attacker-owned.firebasestorage.app/o/avatar.png?alt=media'
      }
    });

    await page.sendChatMessage(' Go team! ');

    expect(writes).toEqual([[
      'team-1',
      'game-1',
      {
        text: 'Go team!',
        senderId: 'scorekeeper-1',
        senderName: 'Score Keeper',
        senderPhotoUrl: null,
        isAnonymous: false
      }
    ]]);
  });

  it('preserves a first-party scorer avatar in the chat write', async () => {
    const writes = [];
    const trustedPhotoUrl = 'https://firebasestorage.googleapis.com/v0/b/game-flow-img.firebasestorage.app/o/avatar.png?alt=media';
    const page = await bootLiveTracker({
      updateGame: async () => {},
      postLiveChatMessage: async (...args) => writes.push(args)
    });
    page.setChatContext({
      teamId: 'team-1',
      gameId: 'game-1',
      user: {
        uid: 'scorekeeper-1',
        displayName: 'Score Keeper',
        photoURL: trustedPhotoUrl
      }
    });

    await page.sendChatMessage('Defense!');

    expect(writes[0][2].senderPhotoUrl).toBe(trustedPhotoUrl);
  });
});

describe('live tracker opponent stats hydration', () => {
  it('keeps linked opponent controls visible after roster auto-populates players', async () => {
    const page = await bootLiveTracker({
      updateGame: async () => {},
      getPlayers: async () => [
        { id: 'opp10', name: 'Taylor Guard', number: '10', photoUrl: 'https://img/10.png' },
        { id: 'opp22', name: 'Jordan Wing', number: '22', photoUrl: '' }
      ]
    });

    page.setContext({
      teamId: 'team-1',
      gameId: 'game-1',
      config: { columns: ['PTS'] },
      game: { opponent: 'Rivals', opponentTeamId: null }
    });
    page.state.opp = [];

    await page.setLinkedOpponentTeam({ id: 'opp-team-1', name: 'Rivals', photoUrl: '' });

    expect(page.state.opp).toHaveLength(2);
    expect(page.els.oppTeamLinked.classList.tokens.has('hidden')).toBe(false);
    expect(page.els.oppTeamSection.classList.tokens.has('hidden')).toBe(false);
  });

  it('preserves linked opponent roster additions so resume restores selected players', async () => {
    const updateCalls = [];
    const page = await bootLiveTracker({
      updateGame: async (_teamId, _gameId, payload) => {
        updateCalls.push(payload);
      }
    });

    page.setContext({
      teamId: 'team-1',
      gameId: 'game-1',
      config: { columns: ['PTS'] },
      game: { liveHasData: false }
    });
    page.state.opp = [];
    page.setOpponentRoster([
      { id: 'opp10', name: 'Taylor Guard', number: '10', photoUrl: 'https://img/10.png' },
      { id: 'opp22', name: 'Jordan Wing', number: '22', photoUrl: '' }
    ], ['opp10', 'opp22']);

    page.addSelectedOpponentRoster();
    await page.flushTimers();

    expect(page.state.opp).toEqual([
      {
        id: 'opp10',
        playerId: 'opp10',
        name: 'Taylor Guard',
        number: '10',
        photoUrl: 'https://img/10.png',
        stats: { pts: 0, fouls: 0, time: 0 }
      },
      {
        id: 'opp22',
        playerId: 'opp22',
        name: 'Jordan Wing',
        number: '22',
        photoUrl: '',
        stats: { pts: 0, fouls: 0, time: 0 }
      }
    ]);
    expect(updateCalls).toContainEqual({
      opponentStats: {
        opp10: {
          name: 'Taylor Guard',
          number: '10',
          playerId: 'opp10',
          photoUrl: 'https://img/10.png',
          pts: 0,
          fouls: 0
        },
        opp22: {
          name: 'Jordan Wing',
          number: '22',
          playerId: 'opp22',
          photoUrl: '',
          pts: 0,
          fouls: 0
        }
      }
    });
    expect(updateCalls).toContainEqual({ liveHasData: true });
  });

  it('preserves persisted fouls when resuming opponent stats', () => {
    const hydrated = hydrateOpponentStats({ pts: 8, ast: 2, fouls: 3 }, ['PTS', 'AST']);
    expect(hydrated.pts).toBe(8);
    expect(hydrated.ast).toBe(2);
    expect(hydrated.fouls).toBe(3);
  });

  it('syncs opponent name edits before later resume-sensitive stat updates', async () => {
    const updateCalls = [];
    const page = await bootLiveTracker({
      updateGame: async (_teamId, _gameId, payload) => {
        updateCalls.push(payload);
      }
    });

    page.setContext({
      teamId: 'team-1',
      gameId: 'game-1',
      config: { columns: ['PTS'] },
      game: { liveHasData: false }
    });
    page.state.opp = [
      {
        id: 'opp1',
        name: '',
        number: '',
        playerId: null,
        photoUrl: '',
        stats: { pts: 0, fouls: 1, time: 0 }
      }
    ];

    page.renderOpponents();
    const [nameInput] = page.els.oppCards.querySelectorAll('[data-opp-edit]');
    nameInput.value = 'Rival Guard';
    (nameInput.listeners.get('input') || []).forEach((handler) => handler());
    await page.flushTimers();

    expect(page.state.opp[0].name).toBe('Rival Guard');
    expect(updateCalls).toContainEqual({
      opponentStats: {
        opp1: {
          name: 'Rival Guard',
          number: '',
          playerId: null,
          photoUrl: '',
          pts: 0,
          fouls: 1
        }
      }
    });
    expect(updateCalls).toContainEqual({ liveHasData: true });
  });

  it('defaults fouls to zero when persisted fouls are missing', () => {
    const hydrated = hydrateOpponentStats({ pts: 4 }, ['PTS']);
    expect(hydrated.pts).toBe(4);
    expect(hydrated.fouls).toBe(0);
  });

  it('reverses removed opponent scoring and clears that player\'s stat log entries', async () => {
    const updateCalls = [];
    const page = await bootLiveTracker({
      updateGame: async (_teamId, _gameId, payload) => {
        updateCalls.push(payload);
      }
    });

    page.setContext({
      teamId: 'team-1',
      gameId: 'game-1',
      config: { columns: ['PTS'] },
      game: { liveHasData: false }
    });
    page.state.away = 11;
    page.state.opp = [
      {
        id: 'opp1',
        name: 'Removed Player',
        number: '10',
        playerId: null,
        photoUrl: '',
        stats: { pts: 4, fouls: 1, time: 0 }
      },
      {
        id: 'opp2',
        name: 'Remaining Player',
        number: '12',
        playerId: null,
        photoUrl: '',
        stats: { pts: 7, fouls: 0, time: 0 }
      }
    ];
    page.state.log = [
      {
        text: 'Opp Remaining Player PTS +7',
        undoData: { type: 'stat', playerId: 'opp2', statKey: 'pts', value: 7, isOpponent: true }
      },
      {
        text: 'Opp Removed Player PTS +4',
        undoData: { type: 'stat', playerId: 'opp1', statKey: 'pts', value: 4, isOpponent: true }
      },
      {
        text: 'Opp Removed Player FOULS +1',
        undoData: { type: 'stat', playerId: 'opp1', statKey: 'fouls', value: 1, isOpponent: true }
      }
    ];

    page.renderOpponents();
    page.els.oppCards.querySelectorAll('[data-opp-del]')[0].click();
    await page.flushTimers();

    expect(page.state.opp.map((opp) => opp.id)).toEqual(['opp2']);
    expect(page.state.away).toBe(7);
    expect(page.state.log).toEqual([
      {
        text: 'Opp Remaining Player PTS +7',
        undoData: { type: 'stat', playerId: 'opp2', statKey: 'pts', value: 7, isOpponent: true }
      }
    ]);
    expect(page.state.history).toHaveLength(1);
    expect(page.readPersistedState('team-1', 'game-1')).toMatchObject({
      state: {
        away: 7,
        opp: [
          {
            id: 'opp2',
            name: 'Remaining Player',
            number: '12',
            playerId: null,
            photoUrl: '',
            stats: { pts: 7, fouls: 0, time: 0 }
          }
        ],
        log: [
          {
            text: 'Opp Remaining Player PTS +7',
            undoData: { type: 'stat', playerId: 'opp2', statKey: 'pts', value: 7, isOpponent: true }
          }
        ]
      }
    });
    expect(updateCalls).toContainEqual({
      opponentStats: {
        opp2: {
          name: 'Remaining Player',
          number: '12',
          playerId: null,
          photoUrl: '',
          pts: 7,
          fouls: 0
        }
      }
    });
    expect(updateCalls).toContainEqual({ liveHasData: true });
  });
});
