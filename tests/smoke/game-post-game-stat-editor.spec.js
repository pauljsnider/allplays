import { analyticsTest, fixture, primary, framePath, sdkUrl, property, tag } from "../helpers/analytics-browser.js";
import { browserSpecifier, releaseVersion } from "../helpers/browser-release.js";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { commitStandardTrackerFinishData } from "../../js/track-finish.js";
import { getLiveStatsEpoch } from "../../js/live-aggregate-stats.js";
import { buildDiamondStatConfigSnapshotHash } from "../../js/diamond-stat-presentation.js";

import { splitPlayerStatsByVisibility } from "../../js/stat-leaderboards.js";
import { catalogEntries, exactReportCatalogCases } from "../fixtures/report-stat-catalog.js";

import { dbWriter, storeFixture } from "../fixtures/completed-game-writer.js";

const STORE_KEY = "__gamePostGameStatEditorStore";

function createScenario() {
  return {
    team: {
      id: "team-1",
      name: "Comets",
      ownerId: "owner-1",
      adminEmails: ["coach@example.com", "second@example.com"],
      sport: "Basketball",
    },
    game: {
      id: "game-1",
      opponent: "Rockets",
      date: "2026-04-03",
      status: "completed",
      liveStatus: "completed",
      statTrackerConfigId: "cfg-1",
      homeScore: 38,
      awayScore: 32,
      opponentStats: {},
      summary: "Completed game.",
    },
    players: [
      { id: "p1", name: "Ava Cole", number: "3" },
      { id: "p2", name: "Mia Diaz", number: "5" },
    ],
    config: {
      id: "cfg-1",
      name: "Basketball",
      columns: ["PTS", "REB", "AST"],
      statDefinitions: [
        {
          id: "pts",
          label: "PTS",
          scope: "player",
          visibility: "public",
          type: "base",
        },
        {
          id: "reb",
          label: "REB",
          scope: "player",
          visibility: "public",
          type: "base",
        },
        {
          id: "ast",
          label: "AST",
          scope: "player",
          visibility: "public",
          type: "base",
        },
        {
          id: "effort",
          label: "EFFORT",
          scope: "player",
          visibility: "private",
          type: "base",
        },
        {
          id: "turnovers",
          label: "TURNOVERS",
          scope: "team",
          visibility: "public",
          type: "base",
        },
      ],
    },
    aggregatedStats: {
      p1: {
        playerName: "Ava Cole",
        playerNumber: "3",
        stats: { pts: 10, reb: 4, ast: 2 },
        timeMs: 540000,
        didNotPlay: false,
        participated: true,
      },
      p2: {
        playerName: "Mia Diaz",
        playerNumber: "5",
        stats: { pts: 6, reb: 1, ast: 3 },
        timeMs: 420000,
        didNotPlay: false,
        participated: true,
      },
    },
    privatePlayerStats: {
      p1: { stats: { effort: 7 } },
      p2: { stats: { effort: 5 } },
    },
    teamStats: { turnovers: 8 },
    profiles: { "global-admin": { isAdmin: true }, "coach-2": { isAdmin: true } },
    setCompletedGamePlayerStatsCalls: [],
  };
}

function createManagerDiamondScenario() {
  const scenario = createScenario();
  scenario.team.sport = "Baseball";
  scenario.config = {
    id: "cfg-1",
    baseType: "Baseball",
    columns: ["H"],
    statDefinitions: [
      { id: "h", label: "Hits", scope: "player", visibility: "public" },
      { id: "pitches", label: "Pitch count", scope: "player", visibility: "private" },
      { id: "r", label: "Runs", scope: "team", visibility: "public" },
      { id: "lob", label: "Left on base", scope: "team", visibility: "private" },
    ],
  };
  const instanceId = "00000000-0000-4000-8000-000000000001";
  const checkpointHash = `sha256:${"a".repeat(64)}`;
  const configHash = buildDiamondStatConfigSnapshotHash({
    teamId: scenario.team.id,
    configId: scenario.config.id,
    config: scenario.config,
  });
  const projectionHash = `sha256:${"c".repeat(64)}`;
  scenario.game = {
    ...scenario.game,
    teamId: scenario.team.id,
    trackingEngine: "diamond-v2",
    diamondProjectionStatus: "current",
    diamondProjectionRevision: 8,
    diamondProjectionComplete: true,
    diamondScorebookInstanceId: instanceId,
    diamondProjectionCheckpointHash: checkpointHash,
    diamondStatConfigSnapshotHash: configHash,
    diamondProjectionHash: projectionHash,
    diamondPublicTeamStats: {
      trackingEngine: "diamond-v2",
      projectionSchemaVersion: 1,
      sourceRevision: 8,
      checkpointHash,
      coverage: { batting: "complete" },
      publicStatIds: ["r"],
      side: "home",
      complete: true,
      stats: { r: 4 },
      observedStats: {},
      statCoverage: { r: "complete" },
      teamId: scenario.team.id,
      diamondGameId: scenario.game.id,
      instanceId,
      diamondScorebookInstanceId: instanceId,
      projectionGeneration: instanceId,
      statConfigSnapshotHash: configHash,
      projectionHash,
    },
  };
  const commonPlayer = {
    trackingEngine: "diamond-v2",
    projectionSchemaVersion: 1,
    playerId: "p1",
    playerName: "Ava At Game Time",
    playerNumber: "3",
    participated: true,
    participationStatus: "appeared",
    participationSource: "diamond-v2",
    sourceRevision: 8,
    checkpointHash,
    complete: true,
    coverage: { batting: "complete" },
    teamId: scenario.team.id,
    diamondGameId: scenario.game.id,
    instanceId,
    diamondScorebookInstanceId: instanceId,
    projectionGeneration: instanceId,
    statConfigSnapshotHash: configHash,
    projectionHash,
  };
  scenario.aggregatedStats = {
    p1: {
      schemaVersion: 1,
      ...commonPlayer,
      publicStatIds: ["h"],
      stats: { h: 2 },
      observedStats: {},
      derivedStats: {},
      observedDerivedStats: {},
      statCoverage: { h: "complete" },
      statSources: {},
      sourcePlayIds: [],
      unavailableDerivedStats: [],
      missingStatFamilies: [],
    },
    "manual-private-source-id": {
      schemaVersion: 1,
      ...commonPlayer,
      playerId: "manual-private-source-id",
      playerName: "Guest Public Identity",
      playerNumber: "18",
      publicStatIds: ["h"],
      stats: { h: 1 },
      observedStats: {},
      derivedStats: {},
      observedDerivedStats: {},
      statCoverage: { h: "complete" },
      statSources: {},
      sourcePlayIds: [],
      unavailableDerivedStats: [],
      missingStatFamilies: [],
    },
  };
  const privatePlayer = {
    ...commonPlayer,
    side: "home",
    authoritative: true,
    stats: { h: 2, pitches: 73 },
    observedStats: {},
    derivedStats: {},
    observedDerivedStats: {},
    statCoverage: { h: "complete", pitches: "complete" },
    unavailableDerivedStats: [],
    missingStatFamilies: [],
    statSources: {},
    sourcePlayIds: [],
  };
  const privateTeam = {
    trackingEngine: "diamond-v2",
    teamId: scenario.team.id,
    diamondGameId: scenario.game.id,
    side: "home",
    complete: true,
    projectionSchemaVersion: 1,
    instanceId,
    diamondScorebookInstanceId: instanceId,
    projectionGeneration: instanceId,
    sourceRevision: 8,
    checkpointHash,
    statConfigSnapshotHash: configHash,
    projectionHash,
    stats: { r: 4, lob: 5 },
    observedStats: {},
    statCoverage: { r: "complete", lob: "complete" },
    coverage: { batting: "complete" },
    inningLines: { home: [1, 0, 3], away: [0, 1, 0] },
  };
  scenario.managerStatsResponse = {
    schemaVersion: 1,
    trackingEngine: "diamond-v2",
    visibility: "manager-internal",
    status: "complete",
    complete: true,
    truncated: false,
    requestedGameCount: 1,
    requestedPlayerCount: 2,
    expectedDocumentCount: 2,
    documentCount: 2,
    missingDocumentCount: 0,
    absenceConfirmed: false,
    documents: [
      {
        gameId: scenario.game.id,
        playerId: "p1",
        data: { ...privatePlayer, timeMs: 540_000 },
      },
      {
        gameId: scenario.game.id,
        playerId: "manual-private-source-id",
        data: {
          ...privatePlayer,
          playerId: "manual-private-source-id",
          playerName: "Guest Private Identity",
          playerNumber: "18",
          stats: { h: 1, pitches: 41 },
          timeMs: 300_000,
        },
      },
    ],
    expectedTeamDocumentCount: 1,
    teamDocumentCount: 1,
    missingTeamDocumentCount: 0,
    teamDocuments: [{ gameId: scenario.game.id, data: privateTeam }],
    responseByteLimit: 7_000_000,
    responseByteCount: 2_048,
  };
  scenario.diamondReplay = {
    instanceId,
    game: { trackingEngine: "diamond-v2" },
    events: [{
      id: "event-8",
      revision: 8,
      inning: 4,
      half: "top",
      description: "Authorized replay event",
      createdAt: "2026-04-03T20:00:00.000Z",
      isCorrection: false,
      isScoringPlay: false,
      score: { home: 4, away: 1 },
    }],
    nextCursor: null,
    complete: true,
    truncated: false,
    sourceRevision: 8,
    projectionToken: `current:8:${projectionHash}`,
    diamondStats: { status: "complete" },
  };
  return scenario;
}

async function installMocks(
  page,
  scenario,
  {
    analytics = false,
    delayedAuth = false,
    controllableAuth = false,
    anonymousAuth = false,
    accessLevel = "full",
    directAccess = true,
    realAccess = false,
    seedOnce = false,
    callDelegatedContext,
    initialAuthUser = { uid: "coach-1", email: "coach@example.com", emailVerified: true },
  } = {},
) {
  await page.addInitScript(
    ({ storeKey, value, seedOnce }) => {
      if (seedOnce && localStorage.getItem(storeKey)) return;
      localStorage.setItem(storeKey, JSON.stringify(value));
    },
    { storeKey: STORE_KEY, value: scenario, seedOnce },
  );

  await page.addInitScript((key) => {
    window.__GAME_RAW_AUTH_LISTENERS__ = new Set();
    window.__GAME_RAW_AUTH__ = (user) => {
      if (user && window.watches) user.getIdTokenResult = async () => ({
        claims: { sub: user.uid, email: user.email, email_verified: user.emailVerified },
        signInProvider: window.provider || 'password',
      });
      window.__GAME_LIVE_USER__ = user;
      window.__GAME_TEST_AUTH_UID__ = user?.uid || "";
      window.__GAME_RAW_AUTH_LISTENERS__.forEach(listener => listener(user));
    };
    window.__GAME_CLASSIC_RELEASE__ = {};
    window.__GAME_CLASSIC_WRITE_RELEASE__ = {};
    window.__GAME_CLASSIC_READ__ = (source, snapshot) => {
      const store = JSON.parse(localStorage.getItem(key));
      const control = store.classicReads?.[source];
      const calls = store.classicReadCalls ??= [];
      calls.push({ source, uid: window.__GAME_TEST_AUTH_UID__ || "" });
      if (control) delete store.classicReads[source];
      localStorage.setItem(key, JSON.stringify(store));
      if (source === "teamStats" && !control) snapshot.metadata = { fromCache: false, hasPendingWrites: false };
      if (!control) return snapshot;
      snapshot.metadata = control.metadata === "missing" ? undefined
        : control.metadata ?? { fromCache: false, hasPendingWrites: false };
      if (control.reject) throw new Error("Synthetic read unavailable");
      if (!control.hold) return snapshot;
      return new Promise((resolve, reject) => {
        window.__GAME_CLASSIC_RELEASE__[source] = (fail = false) => {
          delete window.__GAME_CLASSIC_RELEASE__[source];
          if (fail) reject(new Error("Synthetic held read unavailable"));
          else resolve(snapshot);
        };
      });
    };
  }, STORE_KEY);

  if (!analytics) await page.route("https://www.googletagmanager.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: "",
    }),
  );

  if (callDelegatedContext) {
    await page.exposeFunction("__CALL_DELEGATED_CONTEXT__", callDelegatedContext);
    await page.route("**/js/db.js?delegated-adapter", route => route.fulfill({
      contentType: "application/javascript",
      path: new URL("../../js/db.js", import.meta.url).pathname,
    }));
    await page.route(/\/js\/firebase-images\.js(?:\?.*)?$/, route => route.fulfill({
      contentType: "application/javascript",
      body: "export const imageStorage = {}, ensureImageAuth = () => {}, requireImageAuth = () => {};",
    }));
    await page.route("**/js/vendor/firebase-storage.js", route => route.fulfill({
      contentType: "application/javascript",
      body: "export function uploadBytesResumable() { throw new Error('Unexpected storage call'); }",
    }));
  }

  const dbModule = `
        import { splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=${releaseVersion("js/stat-leaderboards.js")}';
        import { getLiveStatsEpoch, liveStatsMetadata } from './live-aggregate-stats.js?v=2';
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        function clone(value) {
            return JSON.parse(JSON.stringify(value));
        }

        function currentActorUid() {
            return String(window.__GAME_TEST_AUTH_UID__ || '');
        }

        function gateDataLoad() {
            const store = loadStore();
            if (store.holdDataLoads === true) return new Promise(() => {});
            if (store.failDataLoads === true) throw new Error('replacement load failed');
            return null;
        }

        async function canonicalRead(source, path, options) {
            const control = loadStore().receipts?.[source];
            const receipt = await window.__GAME_CLASSIC_READ__(source + 'Receipt', {
                path: control?.path ?? path,
                metadata: control?.metadata ?? { fromCache: false, hasPendingWrites: false }
            });
            if (!control?.omit) options?.onCanonicalRead?.(receipt);
        }

        export async function getTeam(teamId, options) {
            await gateDataLoad();
            const team = clone(loadStore().team);
            if (!team?.isPublicProjection) await canonicalRead('team', 'teams/' + teamId, options);
            if (!${JSON.stringify(directAccess)}) team.__denyTestAccess = true;
            return team;
        }

        ${callDelegatedContext
          ? "export { getDelegatedTeamContext } from './db.js?delegated-adapter';"
          : `export async function getDelegatedTeamContext() {
              const store = loadStore();
              return window.__GAME_CLASSIC_READ__('delegated', clone(store.delegatedTeam || store.team));
          }`}

        export async function getGame(teamId, gameId, options) {
            await gateDataLoad();
            window.reportIds = [teamId, gameId];
            const store = loadStore();
            if (store.denyReport) throw Object.assign(new Error('restricted'), { code: 'permission-denied' });
            store.getGameCalls = [...(store.getGameCalls || []), {
                actorUid: currentActorUid(),
                failed: store.failNextGameRead === true
            }];
            if (store.failNextGameRead === true) {
                store.failNextGameRead = false;
                saveStore(store);
                if (${analytics}) throw Object.assign(new Error('offline'), { code: 'unavailable' });
                throw new Error('authoritative game read unavailable');
            }
            saveStore(store);
            const game = clone(store.gamesById?.[gameId] ?? store.game);
            if (store.heldGameId === gameId) {
                await new Promise(resolve => { window.__RELEASE_REPORT_GAME__ = resolve; });
            }
            const linkedAt = game?.replayVideo?.linkedAt;
            if (typeof linkedAt === 'string' && !Number.isNaN(Date.parse(linkedAt))) {
                const millis = Date.parse(linkedAt);
                game.replayVideo.linkedAt = {
                    seconds: Math.floor(millis / 1000),
                    nanoseconds: (millis % 1000) * 1000000,
                    toDate() {
                        return new Date(millis);
                    }
                };
            }
            if (game && !game.isPublicProjection) await canonicalRead('game', 'teams/' + teamId + '/games/' + gameId, options);
            options?.onReportEvidence?.('server');
            window.__GAME_LAST_LOADED_GAME__ = game;
            return game;
        }

        export function subscribeGame(_teamId, _gameId, callback, onError, options) {
            window.__CLASSIC_REPORT_OBSERVER__ = { callback, onError, options };
            return () => { window.__CLASSIC_REPORT_OBSERVER__ = null; };
        }

        export async function getPlayers() {
            await gateDataLoad();
            return clone(loadStore().players || []);
        }

        export async function getUnreadChatCounts() {
            return window.__GAME_CLASSIC_READ__('unread', {});
        }

        export async function getUserProfile(uid, options) {
            const profile = clone(loadStore().profiles?.[uid] || { isAdmin: false });
            await canonicalRead('profile', 'users/' + uid, options);
            return profile;
        }

        export async function updateGame(_teamId, _gameId, patch) {
            const store = loadStore();
            store.updateGameCalls = [...(store.updateGameCalls || []), {
                actorUid: currentActorUid(),
                patch: clone(patch)
            }];
            const mode = String(store.nextUpdateGameMode || '');
            delete store.nextUpdateGameMode;
            const commitsBeforeResponse = mode === 'commit-then-reject'
                || mode === 'hold-commit-then-reject';
            if (!mode || commitsBeforeResponse) {
                store.game = { ...(store.game || {}), ...clone(patch) };
            }
            if (mode === 'reject-unknown') {
                store.failNextGameRead = true;
            }
            saveStore(store);
            if (mode === 'hold-commit-then-reject' || mode === 'hold-reject') {
                return new Promise((_resolve, reject) => {
                    window.__GAME_RELEASE_UPDATE_GAME__ = () => reject(new Error('update response unavailable'));
                });
            }
            if (mode === 'commit-then-reject' || mode === 'reject' || mode === 'reject-unknown') {
                throw new Error('update response unavailable');
            }
            if (mode === 'return-false') return false;
        }

        export async function uploadStatSheetPhoto() {
            const store = loadStore();
            const sequence = (store.statSheetUploadCalls || []).length + 1;
            const upload = {
                url: 'https://cdn.example.com/stat-sheet-' + sequence + '.png',
                path: 'teams/team-1/games/game-1/stat-sheet-' + sequence + '.png',
                storage: { name: 'mock-storage' }
            };
            store.statSheetUploadCalls = [...(store.statSheetUploadCalls || []), {
                actorUid: currentActorUid(),
                path: upload.path
            }];
            const shouldHold = store.holdNextStatSheetUpload === true;
            store.holdNextStatSheetUpload = false;
            saveStore(store);
            if (shouldHold) {
                return new Promise((resolve) => {
                    window.__GAME_RELEASE_STAT_SHEET_UPLOAD__ = () => resolve(upload);
                });
            }
            return upload;
        }

        export async function deleteUploadedMediaObjects(targets) {
            const store = loadStore();
            store.deletedUploadCalls = [...(store.deletedUploadCalls || []), {
                actorUid: currentActorUid(),
                paths: (targets || []).map((target) => target?.path || '')
            }];
            saveStore(store);
        }

        export async function getTeamStatsForGameSnapshot() {
            const store = loadStore();
            const control = store.classicReads?.teamStats;
            const exists = !control?.missing && (control?.data !== undefined || Object.hasOwn(store, 'teamStats'));
            const data = exists ? { ...store.classicTeamMeta, stats: control?.data ?? store.teamStats } : undefined;
            return window.__GAME_CLASSIC_READ__('teamStats', { exists: () => exists, data: () => structuredClone(data) });
        }

        async function writeClassic(kind, call, apply) {
            const dispatch = loadStore();
            const calls = dispatch['setCompletedGame' + kind + 'StatsCalls'] ??= [];
            const key = kind + ':' + calls.length;
            const captured = { actorUid: currentActorUid(), ...structuredClone(call) };
            calls.push(captured);
            const mode = dispatch.classicWrites?.[kind]?.shift();
            saveStore(dispatch);
            if (!navigator.onLine) throw Object.assign(new Error('Synthetic offline write unavailable'), { refused: true });
            if (mode === 'hold') {
                await new Promise((resolve, reject) => {
                    const releases = window.__GAME_CLASSIC_WRITE_RELEASE__;
                    releases[key] = (fail = false) => {
                        if (!Object.hasOwn(releases, key)) return;
                        delete releases[key];
                        if (fail) reject(Object.assign(new Error('Synthetic write rejected'), { refused: true }));
                        else resolve();
                    };
                });
            } else if (mode === 'reject') throw Object.assign(new Error('Synthetic write rejected'), { refused: true });

            // Settle against the latest store, not the dispatch copy.
            const latest = loadStore();
            const targetGame = latest.gamesById?.[captured.gameId] ?? latest.game;
            if (latest.team?.id !== captured.teamId || targetGame?.id !== captured.gameId) {
                throw new Error('Synthetic write target changed');
            }
            apply(latest, captured, targetGame);
            saveStore(latest);
        }

        export async function setCompletedGameTeamStats(teamId, gameId, payload = {}) {
            await writeClassic('Team', { teamId, gameId, payload }, (store, { payload }) => {
                const stats = payload.stats || {};
                store.teamStats = Object.keys(stats).length ? { ...store.teamStats, ...stats } : {};
                store.classicTeamMeta ??= {};
                store.classicTeamMeta.updatedAt = (store.classicTeamClock ?? 0) + 1;
                store.classicTeamClock = store.classicTeamMeta.updatedAt;
            });
        }

        export const classicCorrectionVersion = 1;
        export async function setCompletedGamePlayerStats(teamId, gameId, playerId, payload = {}) {
            let expected;
            await writeClassic('Player', { teamId, gameId, playerId, payload }, (store, { playerId, payload }, targetGame) => {
                if (typeof payload.expectedEpoch !== 'string') throw new Error('Missing player totals reset epoch.');
                if (getLiveStatsEpoch(targetGame) !== payload.expectedEpoch) throw new Error('Tracking reset changed; edit was not saved.');
                const { publicStats, privateStats } = splitPlayerStatsByVisibility(payload.statTrackerConfig || {}, payload.stats || {});
                const didNotPlay = payload.didNotPlay === true;
                const row = {
                    playerName: payload.playerName || '',
                    playerNumber: payload.playerNumber || '',
                    timeMs: Number.isFinite(Number(payload.timeMs)) ? Number(payload.timeMs) : 0,
                    didNotPlay,
                    participated: !didNotPlay,
                    participationStatus: didNotPlay ? 'did-not-appear' : (payload.participationStatus || 'appeared'),
                    participationSource: didNotPlay ? '' : (payload.participationSource || 'post-game-stat-editor'),
                    ...liveStatsMetadata(targetGame)
                };
                (store.aggregatedStats ??= {})[playerId] = { ...row, stats: publicStats };
                store.privatePlayerStats ??= {};
                if (Object.keys(privateStats).length) store.privatePlayerStats[playerId] = { ...row, stats: privateStats };
                else delete store.privatePlayerStats[playerId];
                expected = [store.aggregatedStats[playerId], store.privatePlayerStats[playerId] ?? null];
            });
            return expected;
        }
    `;

  await page.route(/\/js\/vendor\/firebase-firestore\.js(?:\?correction)?$/, route => route.fulfill({
    contentType: "application/javascript",
    body: `
        import { doc, collection, query, orderBy, getDocs } from '/${browserSpecifier('js/firebase.js', '')}';
        export { doc, collection, query, orderBy };
        const metadata = { fromCache: false, hasPendingWrites: false };
        const store = () => JSON.parse(localStorage.getItem('${STORE_KEY}'));
        export async function waitForPendingWrites() {
            if (window.holdCorrection) await new Promise(resolve => window.resumeCorrection = resolve);
            if (window.failCorrection) throw Error();
        }
        export async function getDocFromServer(ref) {
            const state = store();
            const id = ref.path.split('/').at(-1);
            const data = ref.path.includes('/statTrackerConfigs/') ?
                (state.configRows ?? [[state.config?.id, state.config]]).find(([key]) => key === id)?.[1]
                : ref.path.includes('/games/') ? state.gamesById?.[id] ?? state.game : state.team;
            return { id, ref, metadata, exists: () => !!data, data: () => structuredClone(data) };
        }
        export async function getDocsFromServer(ref) {
            if (ref.path.endsWith('/statTrackerConfigs')) {
                const state = store();
                const rows = state.configRows ?? (state.config ? [[state.config.id, state.config]] : []);
                const docs = (${catalogEntries.toString()})(rows, ref.constraints).map(([id, data]) => ({
                    id, ref: { path: ref.path + '/' + id }, metadata, exists: () => true, data: () => structuredClone(data)
                }));
                return { docs, metadata, size: docs.length, empty: !docs.length };
            }
            const snap = await getDocs(ref);
            return { ...snap, empty: !snap.size, docs: snap.docs.map(row => ({
                ...row, metadata: snap.metadata, exists: () => true
            })) };
        }
    `,
  }));
  const firebaseModule = `
        export const auth = { get currentUser() { return window.__GAME_LIVE_USER__ ?? null; } };
        export function onAuthStateChanged(_auth, listener) {
            window.__GAME_RAW_AUTH_LISTENERS__.add(listener);
            return () => window.__GAME_RAW_AUTH_LISTENERS__.delete(listener);
        }

        ${callDelegatedContext ? `
        const unused = () => { throw new Error('Unexpected SDK call from delegated adapter'); };
        export const storage = {};
        export const getDoc = unused, addDoc = unused, updateDoc = unused, deleteDoc = unused,
            setDoc = unused, where = unused, Timestamp = unused, increment = unused, arrayUnion = unused,
            arrayRemove = unused, limit = unused, startAfter = unused, getCountFromServer = unused,
            onSnapshot = unused, serverTimestamp = unused, collectionGroup = unused, documentId = unused,
            writeBatch = unused, ref = unused, uploadBytes = unused, getDownloadURL = unused, deleteObject = unused;
        ` : ""}
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};
        const DELETE_FIELD_SENTINEL = { __deleteField: true };

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function clone(value) {
            return JSON.parse(JSON.stringify(value));
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        function createSnapshot(entries, metadata = { fromCache: false, hasPendingWrites: false }) {
            const docs = entries.map(([id, data, path]) => ({
                id,
                ref: { path },
                data() {
                    return clone(data);
                }
            }));
            return {
                docs,
                metadata,
                size: docs.length,
                forEach(callback) {
                    docs.forEach((doc) => callback(doc));
                }
            };
        }

        function collectionPath(teamId, gameId, name, docId = '') {
            return 'teams/' + teamId + '/games/' + gameId + '/' + name + (docId ? '/' + docId : '');
        }

        function buildSnapshot(path, constraints = []) {
            const store = loadStore();

            if (path.endsWith('/aggregatedStats') || path.endsWith('/publicPlayerStats')) {
                store.statReadPaths = [...(store.statReadPaths || []), path];
                saveStore(store);
                return createSnapshot(Object.entries(store.aggregatedStats || {}).map(([id, data]) => [
                    id,
                    data,
                    path + '/' + id
                ]));
            }

            if (path.endsWith('/privatePlayerStats')) {
                return createSnapshot(Object.entries(store.privatePlayerStats || {}).map(([id, data]) => [
                    id,
                    data,
                    path + '/' + id
                ]));
            }

            if (path.endsWith('/teamStats')) {
                return createSnapshot(store.teamStatsDocument ? [[
                    'team',
                    store.teamStatsDocument,
                    collectionPath(store.team.id, store.game.id, 'teamStats', 'team')
                ]] : []);
            }

            if (path.endsWith('/statTrackerConfigs')) {
                store.configReadCount = (store.configReadCount || 0) + 1;
                store.configReadPaths = [...(store.configReadPaths || []), path];
                store.configConstraints = [...(store.configConstraints || []), constraints];
                saveStore(store);
                if (store.rejectCatalog) throw new Error('catalog unavailable');
                const rows = (store.emptyFirstCatalogRead && store.configReadCount === 1)
                    ? [] : store.configRows ?? (store.config ? [[store.config.id, store.config]] : []);
                return createSnapshot((${catalogEntries.toString()})(rows, constraints).map(([id, data]) => [
                    id, data, path + '/' + id
                ]), store.configMetadata);
            }

            if (path.endsWith('/events')) {
                store.eventReadPaths = [...(store.eventReadPaths || []), path];
                saveStore(store);
                if (store.game?.trackingEngine === 'diamond-v2') {
                    throw new Error('Diamond reports must not read the legacy event collection.');
                }
                if (store.denyEvents && !window.__GAME_TEST_AUTH_UID__) throw new Error('permission-denied');
                return createSnapshot((store.periodEvents || []).map((data, id) => [
                    String(id), data, path + '/' + id
                ]), store.eventMetadata);
            }

            return createSnapshot([]);
        }

        export const db = {};
        export const functions = {};

        export function httpsCallable(_functions, name) {
            return async (payload) => {
                if (name === 'beginFinalGameCorrection' && window.watches) {
                    window.calls.push(payload);
                    const data = structuredClone(window.reply);
                    if (window.hold) await new Promise((resolve,reject) => window.release = fail => fail ? reject() : resolve());
                    return {data};
                }
                if (name === 'getDelegatedTeamContext' && window.__CALL_DELEGATED_CONTEXT__) {
                    return { data: JSON.parse(await window.__CALL_DELEGATED_CONTEXT__(payload)) };
                }
                const store = loadStore();
                store.callableCalls = [...(store.callableCalls || []), { name, payload: clone(payload) }];
                saveStore(store);
                if (name === 'getPublicDiamondGame' && store.diamondReplay) {
                    return { data: clone(store.diamondReplay) };
                }
                if (name === 'getDiamondManagerStats' && store.managerStatsResponse) {
                    return { data: clone(store.managerStatsResponse) };
                }
                return { data: { status: 'unavailable' } };
            };
        }

        export function doc(_db, ...segments) {
            return { path: segments.join('/') };
        }

        export function collection(_db, path) {
            return { path };
        }

        export function query(ref, ...constraints) {
            return { ...ref, constraints };
        }

        export function orderBy(field, direction = 'asc') {
            return { field, direction };
        }

        export function deleteField() {
            return DELETE_FIELD_SENTINEL;
        }

        export async function getDocs(ref) {
            const store = loadStore();
            const source = ref.path.split('/').at(-1);
            if (source === 'aggregatedStats' || (source === 'statTrackerConfigs' && !store.holdNextCatalogRead)
                || (['events', 'privatePlayerStats'].includes(source) && store.classicReads?.[source])) {
                const snapshot = buildSnapshot(ref.path, ref.constraints);
                const data = store.classicReads?.[source]?.data;
                return window.__GAME_CLASSIC_READ__(source, data ? createSnapshot(Object.entries(data)) : snapshot);
            }
            if (ref.path.endsWith('/statTrackerConfigs') && store.holdNextCatalogRead) {
                store.holdNextCatalogRead = false;
                saveStore(store);
                const snapshot = buildSnapshot(ref.path, ref.constraints);
                return new Promise(resolve => {
                    window.__RELEASE_STAT_CATALOG__ = () => resolve(snapshot);
                });
            }
            if (ref.path.endsWith('/events') && store.holdNextPeriodEvents) {
                store.holdNextPeriodEvents = false;
                saveStore(store);
                const snapshot = buildSnapshot(ref.path);
                return new Promise(resolve => {
                    window.__RELEASE_PERIOD_EVENTS__ = () => resolve(snapshot);
                });
            }
            if (ref.path.endsWith('/privatePlayerStats')) {
                const snapshot = buildSnapshot(ref.path);
                const shouldHold = store.holdNextPrivatePlayerStatsRead === true;
                store.holdNextPrivatePlayerStatsRead = false;
                store.privatePlayerStatsReadCalls = [...(store.privatePlayerStatsReadCalls || []), {
                    actorUid: String(window.__GAME_TEST_AUTH_UID__ || ''),
                    held: shouldHold
                }];
                saveStore(store);
                if (shouldHold) {
                    return new Promise((resolve) => {
                        window.__GAME_RELEASE_PRIVATE_PLAYER_STATS_READ__ = () => resolve(snapshot);
                    });
                }
                return snapshot;
            }
            return buildSnapshot(ref.path, ref.constraints);
        }

        export async function runTransaction(_db, callback) {
            const startingStore = loadStore();
            startingStore.runTransactionCalls = [...(startingStore.runTransactionCalls || []), {
                actorUid: String(window.__GAME_TEST_AUTH_UID__ || '')
            }];
            saveStore(startingStore);
            const transaction = {
                async get() {
                    const game = clone(loadStore().game);
                    const linkedAt = game?.replayVideo?.linkedAt;
                    if (typeof linkedAt === 'string' && !Number.isNaN(Date.parse(linkedAt))) {
                        const millis = Date.parse(linkedAt);
                        game.replayVideo.linkedAt = {
                            seconds: Math.floor(millis / 1000),
                            nanoseconds: (millis % 1000) * 1000000,
                            toDate() {
                                return new Date(millis);
                            }
                        };
                    }
                    return {
                        exists() {
                            return Boolean(game);
                        },
                        data() {
                            return game;
                        }
                    };
                },
                update(_ref, patch) {
                    const store = loadStore();
                    store.replayTransactionUpdateCalls = [...(store.replayTransactionUpdateCalls || []), {
                        actorUid: String(window.__GAME_TEST_AUTH_UID__ || '')
                    }];
                    store.game = { ...(store.game || {}) };
                    Object.entries(patch).forEach(([key, value]) => {
                        if (value?.__deleteField === true) {
                            delete store.game[key];
                        } else {
                            store.game[key] = clone(value);
                        }
                    });
                    saveStore(store);
                }
            };
            const result = await callback(transaction);
            const committed = loadStore();
            if (committed.rejectAfterReplayCommit === true) {
                committed.rejectAfterReplayCommit = false;
                saveStore(committed);
                throw new Error('Replay committed but its response was lost');
            }
            return result;
        }
    `;

  const utilsModule = `
        export async function resolveZip() { throw new Error('Unexpected zip lookup'); }
        export function renderHeader(container) {
            if (container) container.innerHTML = '<div data-testid="header"></div>';
        }

        export function renderFooter(container) {
            if (container) container.innerHTML = '<div data-testid="footer"></div>';
        }

        ${analytics ? "export { getUrlParams } from '/js/utils.js';" : `export function getUrlParams() {
            const raw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.search.slice(1);
            return Object.fromEntries(new URLSearchParams(raw));
        }`}

        export function formatDate(value) {
            return String(value || '');
        }

        export function formatShortDate(value) {
            return String(value || '');
        }

        export function escapeHtml(value) {
            return String(value || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        }

        export async function shareOrCopy(input) {
            window.__GAME_SHARE_PAYLOADS__ = window.__GAME_SHARE_PAYLOADS__ || [];
            window.__GAME_SHARE_PAYLOADS__.push(input);
            return { status: 'copied' };
        }
    `;

  const authModule = anonymousAuth
    ? `
        export function checkAuth(callback) {
            window.__GAME_TEST_AUTH_UID__ = '';
            callback(null);
        }
    `
    : controllableAuth
    ? `
        export function checkAuth(callback) {
            window.__GAME_AUTH_CALLBACK__ = (user) => {
                window.__GAME_RAW_AUTH__(user);
                callback(user);
            };
            window.__GAME_AUTH_CALLBACK__(${JSON.stringify(initialAuthUser)});
        }
    `
    : delayedAuth
    ? `
        export function checkAuth(callback) {
            window.__GAME_AUTH_EVENTS__ = ['pending'];
            setTimeout(() => {
                window.__GAME_AUTH_EVENTS__.push('authenticated');
                const user = ${JSON.stringify(initialAuthUser)};
                window.__GAME_RAW_AUTH__(user);
                callback(user);
            }, 4000);
        }
    `
    : `
        export function checkAuth(callback) {
            const user = ${JSON.stringify(initialAuthUser)};
            window.__GAME_RAW_AUTH__(user);
            callback(user);
        }
    `;

  const bannerModule = `
        export function renderTeamAdminBanner(container) {
            if (container) container.innerHTML = '<div data-testid="team-banner"></div>';
        }

        export function getTeamAccessInfo(_user, team) {
            if (team?.__denyTestAccess) {
                return { hasAccess: false, accessLevel: null, exitUrl: 'index.html' };
            }
            return { hasAccess: true, accessLevel: ${JSON.stringify(accessLevel)}, exitUrl: 'team.html#teamId=team-1' };
        }
    `;

  const insightsModule = `
        export function generateGameInsights({ players = [], timeMap = {} } = {}) {
            return {
                teamInsights: [{ title: 'Manager insight', body: 'Authorized report insight', tone: 'neutral' }],
                playerInsightsById: Object.fromEntries(players
                    .map((player) => [player.id, [{ title: 'Workload', body: player.name + ' recorded time.', tone: 'neutral' }]])),
                emptyMessage: ''
            };
        }
    `;

  const liveGameVideoModule = `
        export function buildHighlightReelPlaylist(clips = []) {
            return clips.filter((clip) => Number.isFinite(clip?.startMs) && Number.isFinite(clip?.endMs) && clip.endMs > clip.startMs && !clip.mediaUrl);
        }

        export function buildHighlightShareUrl() {
            return '';
        }

        export { normalizeGameRecapHighlightClips } from "./live-game-video.js?real-recap";

        export function resolveReplayVideoOptions({ game } = {}) {
            const replay = game?.replayVideo;
            if (replay?.provider === 'youtube' && replay?.status === 'ready' && replay?.videoId) {
                return {
                    mode: 'embed',
                    isRecordedReplay: true,
                    hasVideo: true,
                    sourceUrl: replay.embedUrl,
                    publicUrl: replay.publicUrl,
                    posterUrl: replay.posterUrl || null,
                    replayState: null
                };
            }
            const attachedClip = Array.isArray(game?.highlightClips)
                ? game.highlightClips.find((clip) => clip?.type === 'score-linked' && clip?.mediaUrl)
                : null;
            if (attachedClip) {
                return {
                    mode: 'recorded',
                    isRecordedReplay: false,
                    isAttachedClip: true,
                    hasVideo: true,
                    sourceUrl: attachedClip.mediaUrl,
                    publicUrl: attachedClip.mediaUrl,
                    replayState: null
                };
            }
            return { mode: 'none', hasVideo: false, replayState: { status: 'unavailable', title: 'Replay unavailable' } };
        }

        export function hasCompletedReplayLifecycle() { return true; }
    `;

  const firebaseAiModule = `
        const STORE_KEY = ${JSON.stringify(STORE_KEY)};

        function loadStore() {
            return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
        }

        function saveStore(store) {
            localStorage.setItem(STORE_KEY, JSON.stringify(store));
        }

        function buildResult() {
            return {
                response: {
                    text() {
                        return String(loadStore().aiSummaryResponse || 'Classic generated summary.');
                    }
                }
            };
        }

        export class GoogleAIBackend {}

        export function getAI() {
            return {};
        }

        export function getGenerativeModel() {
            return {
                async generateContent(prompt) {
                    const store = loadStore();
                    const shouldHold = store.holdAiSummaryModel === true;
                    store.holdAiSummaryModel = false;
                    store.aiSummaryModelCalls = [...(store.aiSummaryModelCalls || []), { prompt: String(prompt) }];
                    saveStore(store);
                    if (shouldHold) {
                        return new Promise((resolve) => {
                            window.__GAME_RELEASE_AI_SUMMARY_MODEL__ = () => resolve(buildResult());
                        });
                    }
                    return buildResult();
                }
            };
        }
    `;

  const firebaseAppModule = `
        export function getApp() {
            return {};
        }
    `;

  await page.route(/\/js\/db\.js\?v=\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: dbModule,
    }),
  );
  await page.route(/\/js\/firebase\.js\?v=\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: firebaseModule,
    }),
  );
  await page.route(/\/js\/utils\.js\?v=\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: utilsModule,
    }),
  );
  await page.route(/\/js\/auth\.js\?v=\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: authModule,
    }),
  );
  if (!realAccess) await page.route(/\/js\/team-admin-banner\.js(?:\?v=\d+)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: bannerModule,
    }),
  );
  await page.route(/\/js\/post-game-insights\.js\?v=\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: insightsModule,
    }),
  );
  await page.route(/\/js\/live-game-video\.js\?v=\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: liveGameVideoModule,
    }),
  );
  await page.route(/\/js\/firebase-ai\.js(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: firebaseAiModule,
    }),
  );
  await page.route(/\/js\/vendor\/firebase-app\.js(?:\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: firebaseAppModule,
    }),
  );
}

async function installLiveGameReplayMocks(page, scenario) {
  await page.addInitScript(() => {
    let currentTime = 0;
    Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
      configurable: true,
      get() {
        return currentTime;
      },
      set(value) {
        currentTime = Number(value);
      },
    });
    HTMLMediaElement.prototype.play = function play() {
      window.__HIGHLIGHT_REEL_PLAY_CALLS__ =
        (window.__HIGHLIGHT_REEL_PLAY_CALLS__ || 0) + 1;
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function pause() {
      window.__HIGHLIGHT_REEL_PAUSE_CALLS__ =
        (window.__HIGHLIGHT_REEL_PAUSE_CALLS__ || 0) + 1;
    };
  });

  const dbModule = `
    const scenario = ${JSON.stringify(scenario)};
    const clone = (value) => JSON.parse(JSON.stringify(value));
    export async function getGameDayTeamContext() { return clone(scenario.team); }
    export async function getGame() { return clone(scenario.game); }
    export async function getPlayers() { return clone(scenario.players || []); }
    export async function getConfigs() { return []; }
    export async function getMyRsvp() { return null; }
    export async function getLiveEvents() { return []; }
    export async function getLiveChatHistory() { return []; }
    export async function getLiveReactions() { return []; }
    export function subscribeLiveEvents() { return () => {}; }
    export function subscribeAggregatedStats() { return () => {}; }
    export function subscribeLiveChat() { return () => {}; }
    export function subscribeReactions() { return () => {}; }
    export function subscribeGame() { return () => {}; }
    export function trackViewerPresence() { return () => {}; }
    export async function postLiveChatMessage() {}
    export async function sendReaction() {}
    export async function updateGame() {}
    export async function uploadGameClip() { return { url: "" }; }
    export async function deleteUploadedMediaObjects() {}
  `;
  const utilsModule = `
    export function getUrlParams() {
      return Object.fromEntries(new URLSearchParams(window.location.search));
    }
    export function escapeHtml(value) {
      return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }
    export function renderHeader() {}
    export function renderFooter() {}
    export function formatShortDate(value) { return String(value || ""); }
    export function formatTime(value) { return String(value || ""); }
    export async function shareOrCopy() { return { status: "copied" }; }
  `;
  const authModule = `
    export function checkAuth(callback) { callback(null); }
  `;
  const firebaseAiModule = `
    export class GoogleAIBackend {}
    export function getAI() { return {}; }
    export function getGenerativeModel() {
      return { generateContent: async () => ({ response: { text: () => "" } }) };
    }
  `;
  const firebaseAppModule = `
    export function getApp() { return {}; }
  `;
  const diamondEngagementModule = `
    export async function getLiveChatHistory() { return []; }
    export async function getLiveReactions() { return []; }
    export async function postDiamondLiveChat() {}
    export async function postDiamondLiveReaction() {}
    export function subscribeLiveChat() { return () => {}; }
    export function subscribeReactions() { return () => {}; }
  `;

  const fulfillModule = (body) => (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body,
    });

  await page.route(/\/js\/db\.js\?v=\d+$/, fulfillModule(dbModule));
  await page.route(/\/js\/utils\.js\?v=\d+$/, fulfillModule(utilsModule));
  await page.route(/\/js\/auth\.js\?v=\d+$/, fulfillModule(authModule));
  await page.route(
    /\/js\/firebase-ai\.js(?:\?.*)?$/,
    fulfillModule(firebaseAiModule),
  );
  await page.route(
    /\/js\/vendor\/firebase-app\.js(?:\?.*)?$/,
    fulfillModule(firebaseAppModule),
  );
  await page.route(
    /\/js\/diamond-live-engagement-subscriptions\.js(?:\?.*)?$/,
    fulfillModule(diamondEngagementModule),
  );
}

async function readStore(page) {
  return page.evaluate(
    (storeKey) => JSON.parse(localStorage.getItem(storeKey) || "{}"),
    STORE_KEY,
  );
}

async function triggerAuthChangeAndCapture(page, { nextUser = null, loadMode }) {
  return page.evaluate(
    ({ storeKey, replacementUser, replacementLoadMode }) => {
      const store = JSON.parse(localStorage.getItem(storeKey) || "{}");
      delete store.holdDataLoads;
      delete store.failDataLoads;
      if (replacementLoadMode === "hold") store.holdDataLoads = true;
      if (replacementLoadMode === "fail") store.failDataLoads = true;
      localStorage.setItem(storeKey, JSON.stringify(store));

      window.__GAME_AUTH_CALLBACK__(replacementUser);

      const text = (id) => document.getElementById(id)?.textContent || "";
      const value = (id) => document.getElementById(id)?.value || "";
      const hidden = (id) => document.getElementById(id)?.classList.contains("hidden") === true;
      const exportButton = document.getElementById("diamond-stats-export-btn");
      const snapshot = {
        exportHidden: hidden("diamond-stats-export-btn"),
        exportHandlerCleared: exportButton?.onclick === null,
        exportText: text("diamond-stats-export-btn").trim(),
        teamNav: text("team-nav-banner"),
        playerHeaders: text("stats-header-row"),
        playerStats: text("stats-body"),
        teamStats: text("team-stats-body"),
        teamInsights: text("team-insights-body"),
        playerInsights: text("player-insights-body"),
        publishedRecap: text("published-diamond-ai-recap"),
        gameLog: text("game-log"),
        playingTimeMeta: text("playing-time-meta"),
        playingTimeBody: text("playing-time-body"),
        insightsHidden: hidden("insights-section"),
        playingTimeHidden: hidden("playing-time-insights"),
        teamStatsHidden: hidden("team-stats-section"),
        diamondNoticePresent: Boolean(document.getElementById("diamond-report-status")),
        summaryAdminHidden: hidden("summary-admin"),
        summaryEditorHidden: hidden("summary-editor"),
        summaryStatus: text("summary-edit-status"),
        summaryDraft: value("summary-textarea"),
        statsEditorStatus: text("stats-editor-status"),
        statsEditorName: text("stats-editor-player-name"),
        statsEditorMeta: text("stats-editor-player-meta"),
        statsEditorFields: text("stats-editor-fields"),
        teamStatsEditorStatus: text("team-stats-editor-status"),
        teamStatsEditorFields: text("team-stats-editor-fields"),
        replayAdminHidden: hidden("replay-video-admin"),
        replayCurrent: text("replay-video-current"),
        replayStatus: text("replay-video-status"),
        replayUrl: value("replay-video-url"),
        replayTitle: value("replay-video-title"),
      };
      exportButton?.click();
      return snapshot;
    },
    {
      storeKey: STORE_KEY,
      replacementUser: nextUser,
      replacementLoadMode: loadMode,
    },
  );
}

function expectAuthorizationDependentReportCleared(snapshot) {
  expect(snapshot).toMatchObject({
    exportHidden: true,
    exportHandlerCleared: true,
    exportText: "Export stats CSV",
    teamNav: "",
    playerHeaders: "",
    playerStats: "",
    teamStats: "",
    teamInsights: "",
    playerInsights: "",
    publishedRecap: "",
    gameLog: "",
    playingTimeMeta: "",
    playingTimeBody: "",
    insightsHidden: true,
    playingTimeHidden: true,
    teamStatsHidden: true,
    diamondNoticePresent: false,
    summaryAdminHidden: true,
    summaryEditorHidden: true,
    summaryStatus: "",
    summaryDraft: "",
    statsEditorStatus: "",
    statsEditorName: "",
    statsEditorMeta: "",
    statsEditorFields: "",
    teamStatsEditorStatus: "",
    teamStatsEditorFields: "",
    replayAdminHidden: true,
    replayCurrent: "",
    replayStatus: "",
    replayUrl: "",
    replayTitle: "",
  });
}

test("Diamond report labels partial observations, leaves uncollected stats unavailable, and disables legacy edits", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.team.sport = "Baseball";
  scenario.config = {
    id: "cfg-1",
    baseType: "Baseball",
    columns: ["H", "SB", "ERA"],
    statDefinitions: [
      { id: "h", label: "H", scope: "player", visibility: "public" },
      { id: "sb", label: "SB", scope: "player", visibility: "public" },
      {
        id: "era",
        label: "ERA",
        scope: "player",
        visibility: "public",
        precision: 2,
      },
      { id: "r", label: "R", scope: "team", visibility: "public" },
      { id: "lob", label: "TEAM H", scope: "team", visibility: "private" },
    ],
  };
  const instanceId = "00000000-0000-4000-8000-000000000001";
  const checkpointHash = `sha256:${"a".repeat(64)}`;
  const configHash = buildDiamondStatConfigSnapshotHash({
    teamId: scenario.team.id,
    configId: scenario.config.id,
    config: scenario.config,
  });
  const projectionHash = `sha256:${"c".repeat(64)}`;
  scenario.game = {
    ...scenario.game,
    teamId: "team-1",
    trackingEngine: "diamond-v2",
    diamondProjectionStatus: "current",
    diamondProjectionRevision: 8,
    diamondProjectionComplete: true,
    diamondScorebookInstanceId: instanceId,
    diamondProjectionCheckpointHash: checkpointHash,
    diamondStatConfigSnapshotHash: configHash,
    diamondProjectionHash: projectionHash,
    diamondPublicTeamStats: {
      trackingEngine: "diamond-v2",
      projectionSchemaVersion: 1,
      sourceRevision: 8,
      checkpointHash,
      coverage: { batting: "complete" },
      publicStatIds: ["r"],
      side: "home",
      complete: true,
      stats: { r: 3 },
      observedStats: {},
      statCoverage: { r: "complete" },
      teamId: "team-1",
      diamondGameId: "game-1",
      instanceId,
      diamondScorebookInstanceId: instanceId,
      projectionGeneration: instanceId,
      statConfigSnapshotHash: configHash,
      projectionHash,
    },
  };
  scenario.aggregatedStats = {
    p1: {
      schemaVersion: 1,
      trackingEngine: "diamond-v2",
      projectionSchemaVersion: 1,
      playerId: "p1",
      sourceRevision: 8,
      checkpointHash,
      complete: true,
      participated: true,
      participationStatus: "appeared",
      participationSource: "diamond-v2",
      playerName: "Ava Game-Time",
      playerNumber: "3",
      publicStatIds: ["era", "h", "sb"],
      stats: { h: 0 },
      observedStats: { sb: 2 },
      derivedStats: {},
      observedDerivedStats: {},
      statCoverage: { h: "complete", sb: "partial", era: "not_collected" },
      statSources: {},
      sourcePlayIds: [],
      unavailableDerivedStats: ["era"],
      missingStatFamilies: [],
      coverage: {
        batting: "complete",
        baserunning: "partial",
        pitching: "not_collected",
      },
      teamId: "team-1",
      diamondGameId: "game-1",
      instanceId,
      diamondScorebookInstanceId: instanceId,
      projectionGeneration: instanceId,
      statConfigSnapshotHash: configHash,
      projectionHash,
    },
    "manual-private-source-id": {
      schemaVersion: 1,
      trackingEngine: "diamond-v2",
      projectionSchemaVersion: 1,
      playerId: "manual-private-source-id",
      sourceRevision: 8,
      checkpointHash,
      complete: true,
      participated: true,
      participationStatus: "appeared",
      participationSource: "diamond-v2",
      playerName: "Guest Slugger",
      playerNumber: "18",
      publicStatIds: ["era", "h", "sb"],
      stats: { h: 1 },
      observedStats: {},
      derivedStats: {},
      observedDerivedStats: {},
      statCoverage: { h: "complete", sb: "not_collected", era: "not_collected" },
      statSources: {},
      sourcePlayIds: [],
      unavailableDerivedStats: ["era"],
      missingStatFamilies: [],
      coverage: {
        batting: "complete",
        baserunning: "not_collected",
        pitching: "not_collected",
      },
      teamId: "team-1",
      diamondGameId: "game-1",
      instanceId,
      diamondScorebookInstanceId: instanceId,
      projectionGeneration: instanceId,
      statConfigSnapshotHash: configHash,
      projectionHash,
    },
  };
  scenario.players[0].photoUrl = "https://cdn.example.com/roster-p1.jpg";
  scenario.teamStatsDocument = {
    trackingEngine: "diamond-v2",
    sourceRevision: 8,
    complete: true,
    stats: { r: 3, h: 99 },
    statCoverage: { r: "complete", h: "complete" },
    coverage: { batting: "complete" },
  };
  scenario.diamondReplay = {
    instanceId,
    game: { trackingEngine: "diamond-v2" },
    events: [{
      id: "event-8",
      revision: 8,
      inning: 6,
      half: "bottom",
      description: "Plate appearance: walk off single",
      createdAt: "2026-04-03T21:08:00.000Z",
      isCorrection: false,
      isScoringPlay: true,
      score: { home: 3, away: 2 },
    }],
    nextCursor: null,
    complete: true,
    truncated: false,
    sourceRevision: 8,
    projectionToken: `current:8:${projectionHash}`,
    diamondStats: { status: "complete" },
  };
  await installMocks(page, scenario, { accessLevel: "member" });

  const board = browserSpecifier("js/stat-leaderboards.js");
  const leaderboard = page.waitForResponse(`${baseURL}/${board}`);
  const database = page.waitForResponse(`${baseURL}/${browserSpecifier("js/db.js")}`);
  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  expect((await leaderboard).ok()).toBe(true);
  expect(await (await database).text()).toContain(`import { splitPlayerStatsByVisibility } from './${board.slice(3)}';`);
  await expect.poll(() => pageErrors).toEqual([]);

  await expect(
    page.getByText("Diamond scorebook · Public stats · Read only"),
  ).toBeVisible();
  const row = page.locator("#stats-body tr").filter({ hasText: "Ava Game-Time" });
  await expect(row).toHaveCount(1);
  await expect(row.locator('img[src="https://cdn.example.com/roster-p1.jpg"]')).toHaveCount(1);
  await expect(row.locator("td").nth(2)).toHaveText("0");
  await expect(row.locator("td").nth(3)).toContainText("Observed");
  await expect(row.locator("td").nth(4)).toHaveText("—");
  const manualRow = page.locator("#stats-body tr").filter({ hasText: "Guest Slugger" });
  await expect(manualRow).toHaveCount(1);
  await expect(manualRow.getByRole("link")).toHaveCount(0);
  await expect(manualRow.locator("img")).toHaveCount(0);
  await expect(page.locator("#player-insights-body")).toContainText("Guest Slugger");
  const manualInsight = page
    .locator("#player-insights-body > div")
    .filter({ hasText: "Guest Slugger" });
  await expect(manualInsight).toHaveCount(1);
  await expect(manualInsight.getByRole("link")).toHaveCount(0);
  await expect(page.locator("#stats-body")).not.toContainText("manual-private-source-id");
  await expect(page.locator("#edit-stats-btn")).toBeHidden();
  await expect(page.locator("#team-stats-body")).toContainText("R");
  await expect(page.locator("#team-stats-body")).toContainText("3");
  await expect(page.locator("#team-stats-body")).not.toContainText("TEAM H");
  await expect(page.locator("#game-log")).toContainText("Plate appearance: walk off single");
  await expect(page.locator("#game-log")).toContainText("Bottom 6");
  const replayStore = await readStore(page);
  expect(replayStore.eventReadPaths || []).toEqual([]);
  expect(replayStore.callableCalls).toContainEqual({
    name: "getPublicDiamondGame",
    payload: { teamId: "team-1", gameId: "game-1", cursor: null, limit: 200 },
  });
  await expect(page.locator("#diamond-stats-export-btn")).toHaveText(
    "Export public CSV",
  );
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#diamond-stats-export-btn").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(
    "Comets-2026-04-03-diamond-stats-public.csv",
  );
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const csv = await readFile(downloadPath, "utf8");
  expect(csv).toContain('"source_revision"');
  expect(csv).toContain('"h","h__coverage"');
  expect(csv).toContain('"0","complete","2","partial","","not_collected"');
  expect(csv).toContain('"team","public"');
  expect(csv).toContain("Guest Slugger");
  expect(csv).not.toContain("manual-private-source-id");
  expect(csv).not.toContain("99");
  expect(pageErrors).toEqual([]);
});

test("anonymous source-owned shared Diamond report reads canonical public evidence while keeping its synthetic share URL", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createManagerDiamondScenario();
  const sourceGameId = scenario.game.id;
  const sharedGamePath = "organizations/org-1/sharedGames/shared-1";
  const syntheticGameId = `shared_${encodeURIComponent(sharedGamePath)}`;
  scenario.game = {
    ...scenario.game,
    id: syntheticGameId,
    isSharedGame: true,
    isPublicProjection: true,
    diamondSourceTeamId: scenario.team.id,
    diamondSourceGameId: sourceGameId,
  };
  await installMocks(page, scenario, { anonymousAuth: true, accessLevel: "member" });

  await page.goto(
    `${baseURL}/game.html#teamId=${scenario.team.id}&gameId=${encodeURIComponent(syntheticGameId)}`,
    { waitUntil: "domcontentloaded" },
  );
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(
    page.getByText("Diamond scorebook · Public stats · Read only"),
  ).toBeVisible();
  await expect(page.locator("#stats-body")).toContainText("Ava At Game Time");
  await expect(page.locator("#team-stats-body")).toContainText("Runs");
  await expect(page.locator("#team-stats-body")).toContainText("4");
  await expect(page.locator("#game-log")).toContainText("Authorized replay event");

  await page.locator("#share-report-btn").click();
  const store = await readStore(page);
  expect(store.statReadPaths).toEqual([
    `teams/${scenario.team.id}/games/${sourceGameId}/diamondStatGenerations/${scenario.game.diamondScorebookInstanceId}/publicPlayerStats`,
  ]);
  expect(store.configReadPaths).toEqual([
    `teams/${scenario.team.id}/statTrackerConfigs`,
  ]);
  expect(store.eventReadPaths || []).toEqual([]);
  expect(store.callableCalls).toContainEqual({
    name: "getPublicDiamondGame",
    payload: { teamId: scenario.team.id, gameId: sourceGameId, cursor: null, limit: 200 },
  });
  expect(store.callableCalls.some(({ name }) => name === "getDiamondManagerStats")).toBe(false);
  const sharePayloads = await page.evaluate(() => window.__GAME_SHARE_PAYLOADS__ || []);
  expect(sharePayloads.at(-1)?.url).toContain(encodeURIComponent(syntheticGameId));
  expect(pageErrors).toEqual([]);
});

test("Diamond manager reports never expose or invoke legacy stat editors across auth reloads", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installMocks(page, createManagerDiamondScenario(), {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("#diamond-report-status")).toContainText(
    "Manager-internal stats",
  );

  const expectLegacyEditorsUnavailable = async () => {
    await expect(page.locator("#edit-stats-btn")).toBeHidden();
    await expect(page.locator("#stats-editor-admin")).toBeHidden();
    await expect(page.locator("#stats-editor-panel")).toBeHidden();
    await expect(page.locator("#edit-team-stats-btn")).toBeHidden();
    await expect(page.locator("#team-stats-editor-admin")).toBeHidden();
    await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
    expect(await readStore(page)).toMatchObject({
      setCompletedGamePlayerStatsCalls: [],
    });
    expect(
      (await readStore(page)).setCompletedGameTeamStatsCalls || [],
    ).toEqual([]);
  };

  const attemptLegacyEditorActions = async () => {
    await page.evaluate(() => {
      for (const id of [
        "edit-stats-btn",
        "stats-save-btn",
        "stats-save-prev-btn",
        "stats-save-next-btn",
        "edit-team-stats-btn",
        "team-stats-save-btn",
      ]) {
        document.getElementById(id)?.click();
      }
    });
    await expectLegacyEditorsUnavailable();
  };

  await attemptLegacyEditorActions();

  await page.evaluate(() => {
    window.__GAME_AUTH_CALLBACK__({
      uid: "coach-2",
      email: "second@example.com",
    });
  });

  await expect
    .poll(async () => (await readStore(page)).getGameCalls?.length || 0)
    .toBe(2);
  await expect(page.locator("#diamond-report-status")).toContainText(
    "Manager-internal stats",
  );
  await attemptLegacyEditorActions();
  expect(pageErrors).toEqual([]);
});

test("Diamond managers cannot force the legacy summary editor across auth reloads", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createManagerDiamondScenario();
  scenario.game.summary = "";
  scenario.game.aiRecap = {
    schemaVersion: 1,
    trackingEngine: "diamond-v2",
    published: true,
    status: "current",
    stale: false,
    sourceRevision: 8,
    recap: {
      text: "The cited Diamond recap remains available.",
      citations: [{ eventId: "event-8", revision: 8 }],
    },
    insights: [],
    coverage: { batting: "complete" },
    dataQualityNotes: [],
  };
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);

  const expectDiamondSummaryBoundary = async () => {
    await expect(page.locator("#summary-admin")).toBeHidden();
    await expect(page.locator("#summary-editor")).toBeHidden();
    await expect(page.locator("#summary-edit-btn")).toBeHidden();
    await expect(page.locator("#summary-generate-btn")).toBeHidden();
    await expect(page.locator("#published-diamond-ai-recap")).toContainText(
      "The cited Diamond recap remains available.",
    );
    await page.evaluate(() => {
      const admin = document.getElementById("summary-admin");
      const editor = document.getElementById("summary-editor");
      const editButton = document.getElementById("summary-edit-btn");
      const saveButton = document.getElementById("summary-save-btn");
      const generateButton = document.getElementById("summary-generate-btn");
      admin?.classList.remove("hidden");
      editor?.classList.remove("hidden");
      editButton?.classList.remove("hidden");
      generateButton?.classList.remove("hidden");
      if (editButton) editButton.disabled = false;
      if (saveButton) saveButton.disabled = false;
      if (generateButton) generateButton.disabled = false;
      const textarea = document.getElementById("summary-textarea");
      if (textarea) textarea.value = "Forced manual Diamond summary";
      editButton?.click();
      saveButton?.click();
      generateButton?.click();
    });
    await page.waitForTimeout(50);
    const store = await readStore(page);
    expect(store.aiSummaryModelCalls || []).toEqual([]);
    expect(store.updateGameCalls || []).toEqual([]);
  };

  await expectDiamondSummaryBoundary();
  await page.evaluate(() => {
    window.__GAME_AUTH_CALLBACK__({
      uid: "coach-2",
      email: "second@example.com",
    });
  });
  await expect
    .poll(async () => (await readStore(page)).getGameCalls?.length || 0)
    .toBe(2);
  await expect(page.locator("#diamond-report-status")).toContainText(
    "Manager-internal stats",
  );
  await expectDiamondSummaryBoundary();
  expect(pageErrors).toEqual([]);
});

test("a stale classic AI summary handler rechecks Diamond before model, draft, and persistence", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.game.summary = "";
  scenario.aiSummaryResponse = "Generated from legacy stats.";
  await installMocks(page, scenario);

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(page.locator("#summary-generate-btn")).toBeVisible();

  await page.evaluate(() => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "diamond-v2";
    const editor = document.getElementById("summary-editor");
    const saveButton = document.getElementById("summary-save-btn");
    editor?.classList.remove("hidden");
    if (saveButton) saveButton.disabled = false;
    const textarea = document.getElementById("summary-textarea");
    if (textarea) textarea.value = "Manual Diamond summary must not persist";
    saveButton?.click();
  });
  await page.waitForTimeout(50);
  expect((await readStore(page)).updateGameCalls || []).toEqual([]);

  await page.evaluate(() => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "classic";
    const generateButton = document.getElementById("summary-generate-btn");
    generateButton?.classList.remove("hidden");
    if (generateButton) generateButton.disabled = false;
  });

  await page.evaluate(() => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "diamond-v2";
    document.getElementById("summary-generate-btn")?.click();
  });
  await page.waitForTimeout(50);
  expect((await readStore(page)).aiSummaryModelCalls || []).toEqual([]);

  await page.evaluate((storeKey) => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "classic";
    const store = JSON.parse(localStorage.getItem(storeKey) || "{}");
    store.holdAiSummaryModel = true;
    localStorage.setItem(storeKey, JSON.stringify(store));
    const generateButton = document.getElementById("summary-generate-btn");
    generateButton?.classList.remove("hidden");
    if (generateButton) generateButton.disabled = false;
    generateButton?.click();
  }, STORE_KEY);
  await expect
    .poll(async () => (await readStore(page)).aiSummaryModelCalls?.length || 0)
    .toBe(1);
  await page.evaluate(() => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "diamond-v2";
    window.__GAME_RELEASE_AI_SUMMARY_MODEL__();
  });
  await page.waitForTimeout(50);
  await expect(page.locator("#summary-textarea")).toHaveValue("");

  await page.evaluate(() => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "classic";
    const generateButton = document.getElementById("summary-generate-btn");
    generateButton?.classList.remove("hidden");
    if (generateButton) generateButton.disabled = false;
    generateButton?.click();
  });
  await expect(page.locator("#summary-textarea")).toHaveValue(
    "Generated from legacy stats.",
  );
  await page.evaluate(() => {
    window.__GAME_LAST_LOADED_GAME__.trackingEngine = "diamond-v2";
    document.getElementById("summary-save-btn")?.click();
  });
  await page.waitForTimeout(50);
  expect((await readStore(page)).updateGameCalls || []).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("classic managers can still generate, review, and save the legacy AI summary", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.game.summary = "";
  scenario.aiSummaryResponse = "Classic AI summary remains available.";
  await installMocks(page, scenario);

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(page.locator("#summary-generate-btn")).toBeVisible();

  await page.locator("#summary-generate-btn").click();
  await expect(page.locator("#summary-textarea")).toHaveValue(
    "Classic AI summary remains available.",
  );
  await page.locator("#summary-save-btn").click();
  await expect(page.locator("#game-summary")).toContainText(
    "Classic AI summary remains available.",
  );

  const store = await readStore(page);
  expect(store.aiSummaryModelCalls).toHaveLength(1);
  expect(store.aiSummaryModelCalls[0].prompt).toContain("PTS:10, FOULS:0");
  expect(store.updateGameCalls).toContainEqual({
    actorUid: "coach-1",
    patch: { summary: "Classic AI summary remains available." },
  });
  expect(pageErrors).toEqual([]);
});

test("Diamond report retries an unresolved config and offers a working accessible retry", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  let pageLoads = 0;
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/game.html")) pageLoads += 1;
  });
  const scenario = createScenario();
  const instanceId = "00000000-0000-4000-8000-000000000001";
  scenario.team.sport = "Baseball";
  scenario.config = null;
  scenario.aggregatedStats = {};
  scenario.game = {
    ...scenario.game,
    teamId: "team-1",
    trackingEngine: "diamond-v2",
    diamondProjectionStatus: "current",
    diamondProjectionRevision: 8,
    diamondProjectionComplete: true,
    diamondScorebookInstanceId: instanceId,
    diamondProjectionCheckpointHash: `sha256:${"a".repeat(64)}`,
    diamondStatConfigSnapshotHash: `sha256:${"b".repeat(64)}`,
    diamondProjectionHash: `sha256:${"c".repeat(64)}`,
  };
  await installMocks(page, scenario, { accessLevel: "member" });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  const retry = page.getByRole("button", {
    name: "Retry loading Diamond statistic definitions",
  });
  await expect(retry).toBeVisible();
  await expect(page.getByText("Diamond statistic definitions could not be verified.")).toBeVisible();
  await expect.poll(async () => (await readStore(page)).configReadCount).toBe(2);
  expect((await readStore(page)).configConstraints).toEqual([[], []]);
  await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/i })).toHaveCount(0);
  const box = await retry.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);

  await retry.click();
  await expect.poll(() => pageLoads).toBeGreaterThanOrEqual(2);
  await expect(retry).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("Diamond retries once on a missing match and renders only activation-pinned public fields", async ({ page }) => {
  const scenario = createManagerDiamondScenario();
  scenario.emptyFirstCatalogRead = true;
  await installMocks(page, scenario, { anonymousAuth: true, accessLevel: "member" });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  await expect(page.getByText("Diamond scorebook · Public stats · Read only")).toBeVisible();
  await expect(page.locator("#stats-header-row")).toContainText("Hits");
  await expect(page.locator("#stats-header-row")).not.toContainText("Pitch count");
  await expect(page.locator("#team-stats-body")).toContainText("Runs");
  await expect(page.locator("#team-stats-body")).not.toContainText("Left on base");
  expect((await readStore(page)).configConstraints).toEqual([[], []]);
});

test("public match report keeps the team banner separate from both score logos", async ({ page, baseURL }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const scenario = createScenario();
  scenario.team.bannerUrl = new URL("/img/ai-soccer.jpg", baseURL).href;
  scenario.team.photoUrl = new URL("/img/logo_small.png", baseURL).href;
  scenario.game.opponentTeamPhoto = new URL("/img/logo_large.png", baseURL).href;
  await installMocks(page, scenario, { anonymousAuth: true });
  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, { waitUntil: "load" });
  expect(errors).toEqual([]);
  const header = page.locator("#game-header");
  await expect(header.getByAltText("Comets team banner")).toHaveAttribute("src", scenario.team.bannerUrl);
  await expect(header.locator("h1 img").first()).toHaveAttribute("src", scenario.team.photoUrl);
  await expect(header.locator("h1 img").first()).toHaveCSS("object-fit", "contain");
  await expect(header.locator("h1 img").last()).toHaveAttribute("src", scenario.game.opponentTeamPhoto);
  await expect(header).toContainText("38");
});

test("a YouTube replay uses a compact preview that clearly marks the video as available", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.game.replayVideo = {
    provider: "youtube",
    status: "ready",
    videoId: "T3f9AjVhn9U",
    embedUrl: "https://www.youtube.com/embed/T3f9AjVhn9U",
    publicUrl: "https://www.youtube.com/watch?v=T3f9AjVhn9U",
  };
  await installMocks(page, scenario);
  await page.route("https://i.ytimg.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="#334155"/></svg>',
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);

  const preview = page.getByRole("link", {
    name: "Video available. Watch the full game replay on YouTube.",
  });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute(
    "href",
    "live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true",
  );
  await expect(preview.locator("img")).toHaveAttribute(
    "src",
    "https://i.ytimg.com/vi/T3f9AjVhn9U/mqdefault.jpg",
  );
  await expect(preview).toContainText("Video available");
  await expect(preview).toContainText("Watch replay");
  const previewBox = await preview.boundingBox();
  expect(previewBox?.height).toBeLessThanOrEqual(56);
  expect(previewBox?.width).toBeLessThanOrEqual(240);
});

test("completed-game stat editor saves corrections and DNP state through real controls", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  await installMocks(page, scenario, { seedOnce: true });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect.poll(async () => (await readStore(page)).eventReadPaths || []).toEqual([
    "teams/team-1/games/game-1/events",
  ]);
  await expect(page.getByRole("link", { name: "View game replay" })).toBeVisible();
  await expect(page.locator("[data-replay-video-preview]")).toHaveCount(0);

  await page.locator("#share-report-btn").click();
  await expect
    .poll(() => page.evaluate(() => window.__GAME_SHARE_PAYLOADS__?.[0]?.url))
    .toBe("https://share.allplays.ai/report?teamId=team-1&gameId=game-1");

  const tableRows = page.locator("#stats-body tr");
  await expect(tableRows).toHaveCount(2);
  await expect(tableRows.first()).toContainText("Ava Cole");
  await expect(tableRows.first()).toContainText("10");
  await expect(tableRows.first()).not.toContainText("EFFORT");

  await page.locator("#edit-stats-btn").click();
  await expect(page.locator("#stats-editor-panel")).toBeVisible();
  await expect(page.locator("#stats-editor-player-name")).toHaveText(
    "Ava Cole",
  );
  await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("10");
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("7");

  await page.locator('[data-stat-field="pts"]').fill("14");
  await page.locator('[data-stat-field="reb"]').fill("6");
  await page.locator('[data-stat-field="effort"]').fill("9");
  await page.locator("#stats-save-next-btn").click();

  await expect(page.locator("#stats-editor-player-name")).toHaveText(
    "Mia Diaz",
  );
  await expect(tableRows.first()).toContainText("14");
  await expect(tableRows.first()).toContainText("6");
  await expect(page.locator("#stats-header-row")).not.toContainText("EFFORT");

  let store = await readStore(page);
  expect(store.setCompletedGamePlayerStatsCalls).toHaveLength(1);
  expect(store.setCompletedGamePlayerStatsCalls[0]).toMatchObject({
    teamId: "team-1",
    gameId: "game-1",
    playerId: "p1",
    payload: {
      playerName: "Ava Cole",
      playerNumber: "3",
      stats: { pts: 14, reb: 6, ast: 2, effort: 9, fouls: 0 },
      didNotPlay: false,
      participated: true,
      participationStatus: "appeared",
      participationSource: "post-game-stat-editor",
      timeMs: 540000,
    },
  });

  await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("6");
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("5");
  await page.locator("#stats-dnp-toggle").check();
  await expect(page.locator('[data-stat-field="pts"]')).toBeDisabled();
  await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("0");
  await expect(page.locator('[data-stat-field="effort"]')).toBeDisabled();
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("0");

  await page.locator("#stats-save-btn").click();

  await expect(tableRows.nth(1)).toContainText("Mia Diaz");
  await expect(tableRows.nth(1)).toContainText("DNP");
  await expect(tableRows.nth(1).locator("td").nth(2)).toHaveText("—");
  await expect(tableRows.nth(1).locator("td").nth(4)).toHaveText("—");
  await expect(tableRows.nth(1).locator("td").nth(5)).toHaveText("—");

  store = await readStore(page);
  expect(store.setCompletedGamePlayerStatsCalls).toHaveLength(2);
  expect(store.setCompletedGamePlayerStatsCalls[1]).toMatchObject({
    teamId: "team-1",
    gameId: "game-1",
    playerId: "p2",
    payload: {
      playerName: "Mia Diaz",
      playerNumber: "5",
      stats: { pts: 0, reb: 0, ast: 0, effort: 0, fouls: 0 },
      didNotPlay: true,
      participated: false,
      participationStatus: "did-not-appear",
      participationSource: "",
      timeMs: 0,
    },
  });
  const direct = storeFixture(scenario.game);
  for (const { playerId, payload } of store.setCompletedGamePlayerStatsCalls) {
    await dbWriter("setCompletedGamePlayerStats", direct)("t", "g", playerId, payload);
    expect(store.aggregatedStats[playerId]).toEqual(direct.rows.get(`${direct.gameRef.path}/aggregatedStats/${playerId}`));
    expect(store.privatePlayerStats[playerId]).toEqual(direct.rows.get(`${direct.gameRef.path}/privatePlayerStats/${playerId}`));
  }
  await page.reload();
  await expect(tableRows.first()).toContainText("14");
  await expect(tableRows.first()).toContainText("6");
  await expect(page.locator("#stats-header-row")).not.toContainText("EFFORT");
  await expect(tableRows.nth(1).locator("td").nth(2)).toHaveText("—");
  await expect(tableRows.nth(1)).toContainText("DNP");
  await page.locator("#edit-stats-btn").click();
  await expect(page.locator('[data-stat-field="reb"]')).toHaveValue("6");
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("9");
  await page.locator("#stats-next-btn").click();
  await expect(page.locator("#stats-dnp-toggle")).toBeChecked();
  expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toHaveLength(2);
  expect(pageErrors).toEqual([]);
});

for (const unassigned of [false, true]) {
  test(`Classic corrections reopen, retry and persist with ${unassigned ? "an empty catalog" : "an exact tracker"}`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicWrites = { Player: ["reject"] };
    if (unassigned) {
      scenario.game.statTrackerConfigId = "";
      scenario.configRows = [];
      scenario.privatePlayerStats = {};
    }
    await installMocks(page, scenario, { seedOnce: true });
    await page.goto("/game.html#teamId=team-1&gameId=game-1");
    const point = page.locator('[data-stat-field="pts"]');
    const turnover = page.locator('[data-team-stat-field="turnovers"]');
    for (const [index, value] of ["24", "25"].entries()) {
      await page.locator("#edit-stats-btn").click();
      await expect(point).toHaveValue(index ? "24" : "10");
      await point.fill(value);
      if (!index) {
        await page.locator("#stats-save-btn").click();
        await expect(page.locator("#stats-editor-status")).toContainText("Synthetic write rejected");
        await expect(point).toHaveValue(value);
        await expect(page.locator("#stats-body tr").first()).toContainText("10");
      }
      await page.locator("#stats-save-btn").click();
      await expect(page.locator("#stats-editor-panel")).toBeHidden();
      await expect(page.locator("#stats-body tr").first()).toContainText(value);
      await page.locator("#edit-team-stats-btn").click();
      await expect(turnover).toHaveValue(String(8 + index));
      await turnover.fill(String(9 + index));
      await page.locator("#team-stats-save-btn").click();
      await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
      await expect(page.locator("#team-stats-body")).toContainText(String(9 + index));
    }
    await page.reload();
    await page.locator("#edit-stats-btn").click();
    await expect(point).toHaveValue("25");
    await page.locator("#stats-next-btn").click();
    await page.locator("#stats-prev-btn").click();
    await expect(point).toHaveValue("25");
    await page.locator("#stats-cancel-btn").click();
    await page.locator("#edit-team-stats-btn").click();
    await expect(turnover).toHaveValue("10");
    await page.locator("#team-stats-cancel-btn").click();

    const persisted = await readStore(page);
    expect(persisted.setCompletedGamePlayerStatsCalls).toHaveLength(3);
    expect(persisted.setCompletedGameTeamStatsCalls).toHaveLength(2);
    const direct = storeFixture(scenario.game);
    const savePlayer = dbWriter("setCompletedGamePlayerStats", direct);
    const saveTeam = dbWriter("setCompletedGameTeamStats", direct);
    for (const { payload } of persisted.setCompletedGamePlayerStatsCalls.slice(1)) {
      await savePlayer("t", "g", "p", payload);
    }
    for (const { payload } of persisted.setCompletedGameTeamStatsCalls) {
      await saveTeam("t", "g", payload);
    }
    expect(persisted.aggregatedStats.p1).toEqual(direct.rows.get(direct.publicRef.path));
    expect(persisted.privatePlayerStats.p1).toEqual(direct.rows.get(direct.privateRef.path));
    expect(persisted.teamStats).toEqual(direct.rows.get(direct.teamRef.path).stats);
  });
}

test("late authentication refreshes manager controls and private edit data without duplicating report rows", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installMocks(page, createScenario(), { delayedAuth: true });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);

  const publicRows = page.locator("#stats-body tr");
  await expect(publicRows).toHaveCount(2, { timeout: 5000 });
  await expect(publicRows.first()).toContainText("Ava Cole");
  await expect(page.locator("#summary-admin")).toBeHidden();
  await expect(page.locator("#stat-sheet-admin")).toBeHidden();
  await expect(page.locator("#edit-stats-btn")).toBeHidden();
  await expect(page.locator("#edit-team-stats-btn")).toBeHidden();
  await expect(page.locator("#stats-header-row")).not.toContainText("EFFORT");

  const publicShape = await page.evaluate(() => ({
    playerHeaders: document.querySelectorAll("#stats-header-row th").length,
    playerRows: document.querySelectorAll("#stats-body tr").length,
    opponentHeaders: document.querySelectorAll("#opponent-stats-header-row th")
      .length,
    opponentRows: document.querySelectorAll("#opponent-stats-body tr").length,
  }));

  await expect(page.locator("#summary-admin")).toBeVisible({ timeout: 6000 });
  await expect(page.locator("#stat-sheet-admin")).toBeVisible();
  await expect(page.locator("#edit-stats-btn")).toBeVisible();
  await expect(page.locator("#edit-team-stats-btn")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__GAME_AUTH_EVENTS__))
    .toEqual(["pending", "authenticated"]);

  await page.locator("#edit-stats-btn").click();
  await expect(page.locator("#stats-editor-panel")).toBeVisible();
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("7");
  await expect(page.locator("#stats-header-row")).not.toContainText("EFFORT");

  await expect
    .poll(() =>
      page.evaluate(() => ({
        playerHeaders: document.querySelectorAll("#stats-header-row th").length,
        playerRows: document.querySelectorAll("#stats-body tr").length,
        opponentHeaders: document.querySelectorAll(
          "#opponent-stats-header-row th",
        ).length,
        opponentRows: document.querySelectorAll("#opponent-stats-body tr")
          .length,
      })),
    )
    .toEqual(publicShape);
  expect(pageErrors).toEqual([]);
});

test("sign-out synchronously removes the complete manager report while its public replacement is held", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  let downloadCount = 0;
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("download", () => {
    downloadCount += 1;
  });
  const scenario = createManagerDiamondScenario();
  scenario.team.bannerUrl = new URL("/img/ai-soccer.jpg", baseURL).href;
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  expect(pageErrors).toEqual([]);
  await expect(page.locator("#game-header .ap-team-banner")).toBeVisible();
  await expect(page.locator("#diamond-report-status")).toContainText(
    "Manager-internal stats",
  );
  await expect(page.locator("#stats-header-row")).toContainText("Pitch count");
  const manualRow = page
    .locator("#stats-body tr")
    .filter({ hasText: "Guest Public Identity" });
  await expect(manualRow).toHaveCount(1);
  await expect(manualRow.getByRole("link")).toHaveCount(0);
  await expect(page.locator("#team-stats-body")).toContainText("Left on base");
  await expect(page.locator("#player-insights-body")).toContainText(
    "Guest Public Identity",
  );
  await expect(page.locator("#playing-time-insights")).toBeVisible();
  await expect(page.locator("#playing-time-body")).toContainText(
    "Guest Public Identity",
  );
  await expect(page.locator("#game-log")).toContainText(
    "Authorized replay event",
  );
  await expect(page.locator("#diamond-stats-export-btn")).toHaveText(
    "Export internal CSV",
  );
  await expect(page.locator("main")).not.toContainText(
    "manual-private-source-id",
  );

  await page.evaluate(() => {
    document.getElementById("summary-editor")?.classList.remove("hidden");
    document.getElementById("stats-editor-panel")?.classList.remove("hidden");
    document.getElementById("team-stats-editor-panel")?.classList.remove("hidden");
    document.getElementById("summary-textarea").value = "Prior manager draft";
    document.getElementById("summary-edit-status").textContent = "Private summary status";
    document.getElementById("published-diamond-ai-recap").textContent = "Private generated recap";
    document.getElementById("stats-editor-status").textContent = "Private player edit status";
    document.getElementById("stats-editor-player-name").textContent = "Private edited player";
    document.getElementById("stats-editor-player-meta").textContent = "Private player meta";
    document.getElementById("stats-editor-fields").textContent = "Private player fields";
    document.getElementById("team-stats-editor-status").textContent = "Private team edit status";
    document.getElementById("team-stats-editor-fields").textContent = "Private team fields";
    document.getElementById("replay-video-status").textContent = "Private replay status";
  });

  const snapshot = await triggerAuthChangeAndCapture(page, {
    nextUser: null,
    loadMode: "hold",
  });
  expectAuthorizationDependentReportCleared(snapshot);
  await expect(page.locator("#game-header .ap-team-banner")).toHaveCount(0);
  await page.waitForTimeout(150);
  expect(downloadCount).toBe(0);
  expect(pageErrors).toEqual([]);
});

test("a failed replacement load cannot restore the previous UID's manager report", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  let downloadCount = 0;
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("download", () => {
    downloadCount += 1;
  });
  await installMocks(page, createManagerDiamondScenario(), {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("#diamond-report-status")).toContainText(
    "Manager-internal stats",
  );
  await expect(page.locator("#stats-body")).toContainText(
    "Guest Public Identity",
  );
  await page.evaluate(() => {
    document.getElementById("summary-editor")?.classList.remove("hidden");
    document.getElementById("summary-textarea").value = "Prior UID draft";
    document.getElementById("summary-edit-status").textContent = "Prior UID status";
  });

  const snapshot = await triggerAuthChangeAndCapture(page, {
    nextUser: { uid: "coach-2", email: "second@example.com" },
    loadMode: "fail",
  });
  expectAuthorizationDependentReportCleared(snapshot);
  await expect(page.getByText("Error loading game.")).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Manager-internal stats");
  await expect(page.locator("main")).not.toContainText("Guest Public Identity");
  await expect(page.locator("main")).not.toContainText("Authorized replay event");
  await page.waitForTimeout(150);
  expect(downloadCount).toBe(0);
  expect(pageErrors).toEqual([]);
});

test("a held legacy private-stat read cannot overwrite the replacement manager report", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.holdNextPrivatePlayerStatsRead = true;
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect
    .poll(
      async () =>
        (await readStore(page)).privatePlayerStatsReadCalls?.length || 0,
    )
    .toBe(1);
  expect((await readStore(page)).privatePlayerStatsReadCalls[0]).toEqual({
    actorUid: "coach-1",
    held: true,
  });

  await page.evaluate((storeKey) => {
    const store = JSON.parse(localStorage.getItem(storeKey) || "{}");
    store.players[0].name = "Ava Replacement";
    store.aggregatedStats.p1.playerName = "Ava Replacement";
    store.aggregatedStats.p1.stats.pts = 21;
    store.privatePlayerStats.p1.stats.effort = 27;
    localStorage.setItem(storeKey, JSON.stringify(store));
    window.__GAME_AUTH_CALLBACK__({
      uid: "coach-2",
      email: "second@example.com",
    });
  }, STORE_KEY);

  await expect
    .poll(
      async () =>
        (await readStore(page)).privatePlayerStatsReadCalls?.length || 0,
    )
    .toBe(2);
  await expect(page.locator("#stats-body")).toContainText("Ava Replacement");
  await expect(page.locator("#stats-body tr").first()).toContainText("21");
  await expect(page.locator("#player-insights-body")).toContainText(
    "Ava Replacement",
  );
  await page.locator("#edit-stats-btn").click();
  await expect(page.locator("#stats-editor-panel")).toBeVisible();
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("27");

  await page.evaluate(() => window.__GAME_RELEASE_PRIVATE_PLAYER_STATS_READ__());
  await page.waitForTimeout(100);

  await expect(page.locator("#stats-body")).toContainText("Ava Replacement");
  await expect(page.locator("#stats-body")).not.toContainText("Ava Cole");
  await expect(page.locator("#stats-body tr").first()).toContainText("21");
  await expect(page.locator("#player-insights-body")).toContainText(
    "Ava Replacement",
  );
  await expect(page.locator("#player-insights-body")).not.toContainText(
    "Ava Cole",
  );
  await expect(page.locator("#stats-editor-panel")).toBeVisible();
  await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("27");
  expect((await readStore(page)).eventReadPaths).toHaveLength(2);
  expect(pageErrors).toEqual([]);
});

test("a held legacy private-stat read cannot repopulate report state after sign-out", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.holdNextPrivatePlayerStatsRead = true;
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect
    .poll(
      async () =>
        (await readStore(page)).privatePlayerStatsReadCalls?.length || 0,
    )
    .toBe(1);

  const snapshot = await triggerAuthChangeAndCapture(page, {
    nextUser: null,
    loadMode: "hold",
  });
  expectAuthorizationDependentReportCleared(snapshot);

  await page.evaluate(() => window.__GAME_RELEASE_PRIVATE_PLAYER_STATS_READ__());
  await page.waitForTimeout(100);

  await expect(page.locator("#stats-body")).toBeEmpty();
  await expect(page.locator("#team-stats-body")).toBeEmpty();
  await expect(page.locator("#player-insights-body")).toBeEmpty();
  await expect(page.locator("#team-insights-body")).toBeEmpty();
  await expect(page.locator("#stats-editor-fields")).toBeEmpty();
  await expect(page.locator("#stats-editor-panel")).toBeHidden();
  expect((await readStore(page)).eventReadPaths).toHaveLength(1);
  expect(pageErrors).toEqual([]);
});

test("a UID swap aborts stale manager listeners and in-flight upload continuation before binding the new manager", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.holdNextStatSheetUpload = true;
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("#stat-sheet-admin")).toBeVisible();
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "manager-a-sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from("manager-a"),
  });
  await expect(page.locator("#stat-sheet-upload-preview")).toBeVisible();
  await page.locator("#stat-sheet-save").click();
  await expect
    .poll(async () => (await readStore(page)).statSheetUploadCalls?.length || 0)
    .toBe(1);
  expect((await readStore(page)).statSheetUploadCalls[0]).toMatchObject({
    actorUid: "coach-1",
  });

  await page.evaluate(() => {
    window.__GAME_AUTH_CALLBACK__({
      uid: "coach-2",
      email: "second@example.com",
    });
  });
  await expect
    .poll(async () => (await readStore(page)).eventReadPaths?.length || 0)
    .toBe(2);
  await expect(page.locator("#stats-body tr")).toHaveCount(2);
  await expect(page.locator("#stat-sheet-admin")).toBeVisible();

  await page.evaluate(() => window.__GAME_RELEASE_STAT_SHEET_UPLOAD__());
  await expect
    .poll(async () => {
      const store = await readStore(page);
      const staleWrites = (store.updateGameCalls || []).filter((call) =>
        Object.hasOwn(call.patch || {}, "statSheetPhotoUrl"),
      ).length;
      return staleWrites + (store.deletedUploadCalls?.length || 0);
    })
    .toBe(1);
  let store = await readStore(page);
  expect(
    (store.updateGameCalls || []).filter((call) =>
      Object.hasOwn(call.patch || {}, "statSheetPhotoUrl"),
    ),
  ).toEqual([]);
  expect(store.deletedUploadCalls).toEqual([
    {
      actorUid: "coach-2",
      paths: ["teams/team-1/games/game-1/stat-sheet-1.png"],
    },
  ]);
  expect(store.game.statSheetPhotoUrl).toBeUndefined();
  await expect(page.locator("#stat-sheet-img")).toBeHidden();
  await expect(page.locator("#stat-sheet-link")).not.toHaveAttribute("href");
  await expect(page.locator("#stat-sheet-status")).not.toHaveText("Saved.");

  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "manager-b-sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from("manager-b"),
  });
  await page.locator("#stat-sheet-save").click();
  await expect
    .poll(async () => (await readStore(page)).statSheetUploadCalls?.length || 0)
    .toBe(2);
  store = await readStore(page);
  expect(store.statSheetUploadCalls.map(({ actorUid }) => actorUid)).toEqual([
    "coach-1",
    "coach-2",
  ]);
  expect(
    store.updateGameCalls.filter((call) =>
      Object.hasOwn(call.patch || {}, "statSheetPhotoUrl"),
    ),
  ).toHaveLength(1);
  expect(store.updateGameCalls.at(-1)).toMatchObject({ actorUid: "coach-2" });

  await page.locator("#edit-stats-btn").click();
  await page.locator('[data-stat-field="pts"]').fill("12");
  await page.locator("#stats-save-btn").click();
  await expect
    .poll(
      async () =>
        (await readStore(page)).setCompletedGamePlayerStatsCalls?.length || 0,
    )
    .toBe(1);

  await page.locator("#edit-team-stats-btn").click();
  await page.locator('[data-team-stat-field="turnovers"]').fill("9");
  await page.locator("#team-stats-save-btn").click();
  await expect
    .poll(
      async () =>
        (await readStore(page)).setCompletedGameTeamStatsCalls?.length || 0,
    )
    .toBe(1);

  await page
    .locator("#replay-video-url")
    .fill("https://www.youtube.com/watch?v=0IuY8Oryi1k");
  await page.locator("#replay-video-title").fill("Manager B replay");
  await page.locator("#replay-video-save").click();
  await expect
    .poll(async () => (await readStore(page)).runTransactionCalls?.length || 0)
    .toBe(1);
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay linked",
  );

  store = await readStore(page);
  expect(store.setCompletedGamePlayerStatsCalls[0].actorUid).toBe("coach-2");
  expect(store.setCompletedGameTeamStatsCalls[0].actorUid).toBe("coach-2");
  expect(store.runTransactionCalls[0].actorUid).toBe("coach-2");
  expect(pageErrors).toEqual([]);
});

test("a committed stat-sheet update survives a lost response without deleting its upload", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.nextUpdateGameMode = "commit-then-reject";
  await installMocks(page, scenario, { controllableAuth: true });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("#stat-sheet-admin")).toBeVisible();
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "committed-sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from("committed"),
  });
  await page.locator("#stat-sheet-save").click();

  await expect(page.locator("#stat-sheet-status")).toHaveText("Saved.");
  await expect(page.locator("#stat-sheet-img")).toHaveAttribute(
    "src",
    "https://cdn.example.com/stat-sheet-1.png",
  );
  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBe(
    "https://cdn.example.com/stat-sheet-1.png",
  );
  expect(store.getGameCalls).toHaveLength(2);
  expect(store.deletedUploadCalls || []).toEqual([]);
});

test("a definitively rejected stat-sheet update deletes only the new upload", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.nextUpdateGameMode = "reject";
  await installMocks(page, scenario, { controllableAuth: true });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "rejected-sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from("rejected"),
  });
  await page.locator("#stat-sheet-save").click();

  await expect
    .poll(async () => (await readStore(page)).deletedUploadCalls?.length || 0)
    .toBe(1);
  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBeUndefined();
  expect(store.getGameCalls).toHaveLength(2);
  expect(store.deletedUploadCalls).toEqual([
    {
      actorUid: "coach-1",
      paths: ["teams/team-1/games/game-1/stat-sheet-1.png"],
    },
  ]);
  await expect(page.locator("#stat-sheet-img")).toBeHidden();
  await expect(page.locator("#stat-sheet-status")).toContainText("Error:");
});

test("a false stat-sheet persistence result is reconciled as a failed write", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.nextUpdateGameMode = "return-false";
  await installMocks(page, scenario, { controllableAuth: true });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "false-result-sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from("false-result"),
  });
  await page.locator("#stat-sheet-save").click();

  await expect
    .poll(async () => (await readStore(page)).deletedUploadCalls?.length || 0)
    .toBe(1);
  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBeUndefined();
  expect(store.getGameCalls).toHaveLength(2);
  expect(store.deletedUploadCalls[0].paths).toEqual([
    "teams/team-1/games/game-1/stat-sheet-1.png",
  ]);
  await expect(page.locator("#stat-sheet-status")).toContainText(
    "could not be saved",
  );
});

test("an unavailable stat-sheet reconciliation retains the upload and reports uncertainty", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.nextUpdateGameMode = "reject-unknown";
  await installMocks(page, scenario, { controllableAuth: true });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "unknown-sheet.png",
    mimeType: "image/png",
    buffer: Buffer.from("unknown"),
  });
  await page.locator("#stat-sheet-save").click();

  await expect(page.locator("#stat-sheet-status")).toContainText(
    "Could not confirm whether the stat sheet was saved",
  );
  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBeUndefined();
  expect(store.getGameCalls).toEqual([
    { actorUid: "coach-1", failed: false },
    { actorUid: "coach-1", failed: true },
  ]);
  expect(store.deletedUploadCalls || []).toEqual([]);
  await expect(page.locator("#stat-sheet-img")).toBeHidden();
});

test("an auth transition preserves a committed stat-sheet upload after its response is lost", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.nextUpdateGameMode = "hold-commit-then-reject";
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "transition-committed.png",
    mimeType: "image/png",
    buffer: Buffer.from("transition-committed"),
  });
  await page.locator("#stat-sheet-save").click();
  await expect
    .poll(async () => (await readStore(page)).updateGameCalls?.length || 0)
    .toBe(1);

  await page.evaluate(() => {
    window.__GAME_AUTH_CALLBACK__({
      uid: "coach-2",
      email: "second@example.com",
    });
  });
  await expect(page.locator("#stat-sheet-img")).toHaveAttribute(
    "src",
    "https://cdn.example.com/stat-sheet-1.png",
  );
  await page.evaluate(() => window.__GAME_RELEASE_UPDATE_GAME__());
  await page.waitForTimeout(100);

  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBe(
    "https://cdn.example.com/stat-sheet-1.png",
  );
  expect(store.getGameCalls).toHaveLength(3);
  expect(store.getGameCalls.at(-1).actorUid).toBe("coach-2");
  expect(store.deletedUploadCalls || []).toEqual([]);
  await expect(page.locator("#stat-sheet-img")).toHaveAttribute(
    "src",
    "https://cdn.example.com/stat-sheet-1.png",
  );
});

test("an auth transition cleans a definitively uncommitted stat-sheet upload without stale UI", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.nextUpdateGameMode = "hold-reject";
  await installMocks(page, scenario, {
    controllableAuth: true,
    accessLevel: "full",
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#stat-sheet-file-input").setInputFiles({
    name: "transition-rejected.png",
    mimeType: "image/png",
    buffer: Buffer.from("transition-rejected"),
  });
  await page.locator("#stat-sheet-save").click();
  await expect
    .poll(async () => (await readStore(page)).updateGameCalls?.length || 0)
    .toBe(1);

  await page.evaluate(() => window.__GAME_AUTH_CALLBACK__(null));
  await expect(page.locator("#stat-sheet-admin")).toBeHidden();
  await expect
    .poll(async () => (await readStore(page)).getGameCalls?.length || 0)
    .toBe(2);
  await page.evaluate(() => window.__GAME_RELEASE_UPDATE_GAME__());
  await expect
    .poll(async () => (await readStore(page)).deletedUploadCalls?.length || 0)
    .toBe(1);

  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBeUndefined();
  expect(store.getGameCalls).toHaveLength(3);
  expect(store.getGameCalls.at(-1).actorUid).toBe("");
  expect(store.deletedUploadCalls).toEqual([
    {
      actorUid: "",
      paths: ["teams/team-1/games/game-1/stat-sheet-1.png"],
    },
  ]);
  await expect(page.locator("#stat-sheet-admin")).toBeHidden();
  await expect(page.locator("#stat-sheet-img")).toBeHidden();
  await expect(page.locator("#stat-sheet-status")).toBeEmpty();
});

test("a committed stat-sheet removal is reflected after its response is lost", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.game.statSheetPhotoUrl = "https://cdn.example.com/original-sheet.png";
  scenario.nextUpdateGameMode = "commit-then-reject";
  await installMocks(page, scenario, { controllableAuth: true });
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("#stat-sheet-img")).toBeVisible();
  await page.locator("#stat-sheet-remove").click();

  await expect(page.locator("#stat-sheet-status")).toHaveText("Removed.");
  await expect(page.locator("#stat-sheet-img")).toBeHidden();
  await expect(page.locator("#stat-sheet-link")).not.toHaveAttribute("href");
  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBeNull();
  expect(store.getGameCalls).toHaveLength(2);
  expect(store.deletedUploadCalls || []).toEqual([]);
});

test("an unknown stat-sheet removal retains the current presentation and reports uncertainty", async ({
  page,
  baseURL,
}) => {
  const scenario = createScenario();
  scenario.game.statSheetPhotoUrl = "https://cdn.example.com/original-sheet.png";
  scenario.nextUpdateGameMode = "reject-unknown";
  await installMocks(page, scenario, { controllableAuth: true });
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await page.locator("#stat-sheet-remove").click();

  await expect(page.locator("#stat-sheet-status")).toContainText(
    "Could not confirm whether the stat sheet was removed",
  );
  await expect(page.locator("#stat-sheet-img")).toHaveAttribute(
    "src",
    "https://cdn.example.com/original-sheet.png",
  );
  const store = await readStore(page);
  expect(store.game.statSheetPhotoUrl).toBe(
    "https://cdn.example.com/original-sheet.png",
  );
  expect(store.getGameCalls.at(-1)).toEqual({
    actorUid: "coach-1",
    failed: true,
  });
  expect(store.deletedUploadCalls || []).toEqual([]);
});

test("completed-game manager links, replaces, and removes a YouTube replay", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", async (dialog) => dialog.accept());
  await page.setViewportSize({ width: 390, height: 844 });
  const scenario = createScenario();
  scenario.game.liveStatus = "scheduled";
  scenario.game.recordedVideo = { url: "https://cdn.example/older-replay.mp4" };
  scenario.game.replayVideoPublicUrl = "https://video.example/older-replay";
  scenario.game.videoUrl = "https://youtu.be/PK1HyC37doc";
  await installMocks(page, scenario);

  await page.goto(`${baseURL}/game.html?editReplay=1#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);

  const replayAdmin = page.locator("#replay-video-admin");
  const replayAction = page.locator("#replay-report-action");
  await expect(replayAdmin).toBeVisible();
  await expect(page.locator("#replay-video-url")).toBeFocused();
  await expect(page.locator("#replay-video-current")).toContainText(
    "A non-YouTube replay is attached",
  );
  await expect(replayAction).toContainText("Replay Unavailable");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await page
    .locator("#replay-video-url")
    .fill(
      "https://www.youtube.com/embed/live_stream?channel=UCa9ghvbup6VQmnDOdqwYpqQ",
    );
  await page.locator("#replay-video-save").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Paste a valid YouTube video link",
  );

  await page
    .locator("#replay-video-url")
    .fill("https://www.youtube.com/watch?v=0IuY8Oryi1k&t=90");
  await page.locator("#replay-video-title").fill("Vipers vs Captains replay");
  await page.locator("#replay-video-save").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay linked",
  );
  await expect(replayAction.locator("[data-replay-video-preview]")).toBeVisible();

  let store = await readStore(page);
  expect(store.game.replayVideo).toMatchObject({
    provider: "youtube",
    videoId: "0IuY8Oryi1k",
    embedUrl: "https://www.youtube.com/embed/0IuY8Oryi1k",
    publicUrl: "https://www.youtube.com/watch?v=0IuY8Oryi1k",
    title: "Vipers vs Captains replay",
    status: "ready",
    linkedBy: "coach-1",
  });
  expect(store.game.recordedVideo).toBeUndefined();
  expect(store.game.replayVideoPublicUrl).toBeUndefined();
  expect(store.game.videoUrl).toBe("https://youtu.be/PK1HyC37doc");

  await page.locator("#replay-video-url").fill("https://youtu.be/PK1HyC37doc");
  await page.locator("#replay-video-title").fill("Unsaved title");
  await page.locator("#replay-video-cancel").click();
  await expect(page.locator("#replay-video-url")).toHaveValue("https://www.youtube.com/watch?v=0IuY8Oryi1k");
  await expect(page.locator("#replay-video-title")).toHaveValue("Vipers vs Captains replay");
  expect((await readStore(page)).game).toEqual(store.game);

  await page
    .locator("#replay-video-url")
    .fill("https://youtu.be/dQw4w9WgXcQ?si=replacement");
  await page.locator("#replay-video-title").fill("Replacement replay");
  await page.locator("#replay-video-save").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay linked",
  );

  store = await readStore(page);
  expect(store.game.replayVideo).toMatchObject({
    provider: "youtube",
    videoId: "dQw4w9WgXcQ",
    publicUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    title: "Replacement replay",
    status: "ready",
  });

  await page.locator("#replay-video-remove").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay removed",
  );
  await expect(replayAction).toContainText("Replay Unavailable");

  store = await readStore(page);
  expect(store.game.replayVideo).toBeNull();
  expect(store.game.recordedVideo).toBeUndefined();
  expect(store.game.replayVideoPublicUrl).toBeUndefined();
  expect(store.game.videoUrl).toBe("https://youtu.be/PK1HyC37doc");
  expect(store.game.replayVideoFallbackDisabled).toBe(true);

  // A second write without refreshing must use the retained videoUrl and
  // tombstone in its CAS state, then clear only the tombstone on relink.
  await page.locator("#replay-video-url").fill("https://youtu.be/PK1HyC37doc");
  await page.locator("#replay-video-title").fill("Relinked replay");
  await page.locator("#replay-video-save").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay linked",
  );
  store = await readStore(page);
  expect(store.game.replayVideo).toMatchObject({
    videoId: "PK1HyC37doc",
    title: "Relinked replay",
    status: "ready",
  });
  expect(store.game.videoUrl).toBe("https://youtu.be/PK1HyC37doc");
  expect(store.game.replayVideoFallbackDisabled).toBeUndefined();
  expect(pageErrors).toEqual([]);
});

for (const action of ["save", "remove"]) {
  test(`replay Cancel preserves uncertainty after a committed ${action} loses its response`, async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("dialog", (dialog) => dialog.accept());
    const scenario = createScenario();
    scenario.game.replayVideo = {
      provider: "youtube", videoId: "PK1HyC37doc", status: "ready",
      publicUrl: "https://www.youtube.com/watch?v=PK1HyC37doc",
      embedUrl: "https://www.youtube.com/embed/PK1HyC37doc"
    };
    scenario.rejectAfterReplayCommit = true;
    await installMocks(page, scenario);
    await page.goto(`${baseURL}/game.html?editReplay=1#teamId=team-1&gameId=game-1`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => pageErrors).toEqual([]);
    await expect(page.locator("#replay-video-admin")).toBeVisible();
    if (action === "save") {
      await page.locator("#replay-video-url").fill("https://youtu.be/dQw4w9WgXcQ");
      await page.locator("#replay-video-save").click();
    } else {
      await page.locator("#replay-video-remove").click();
    }
    const warning = action === "save" ? "Could not confirm whether the replay was saved" : "Could not confirm whether the replay was removed";
    await expect(page.locator("#replay-video-status")).toContainText(warning);
    const committed = (await readStore(page)).game;
    if (action === "save") expect(committed.replayVideo.videoId).toBe("dQw4w9WgXcQ");
    else expect(committed.replayVideo).toBeNull();
    await page.locator("#replay-video-cancel").click();
    await expect(page.locator("#replay-video-status")).toContainText(warning);
    await expect(page.locator("#replay-video-status")).not.toContainText("unchanged");
    await expect(page.locator("#replay-video-save")).toBeDisabled();
    await expect(page.locator("#replay-video-remove")).toBeDisabled();
    expect((await readStore(page)).game).toEqual(committed);
    expect((await readStore(page)).runTransactionCalls).toHaveLength(1);
  });
}

test("mobile viewer watches two stored highlights as one highlight reel", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  const scenario = createScenario();
  scenario.game.replayVideo = {
    url: "https://cdn.example.com/games/game-1.mp4",
    publicUrl: "https://video.example.com/games/game-1",
    durationMs: 120000,
    status: "ready",
  };
  scenario.game.highlightClips = [
    { title: "Opening steal", startMs: 5000, endMs: 15000, order: 1 },
    { title: "Winning shot", startMs: 30000, endMs: 40000, order: 2 },
    {
      type: "score-linked",
      title: "Uploaded interview",
      mediaUrl: "https://cdn.example.com/clips/interview.mp4",
    },
  ];
  await installLiveGameReplayMocks(page, scenario);

  await page.goto(
    `${baseURL}/live-game.html?teamId=team-1&gameId=game-1&replay=true`,
    { waitUntil: "domcontentloaded" },
  );
  const start = page.getByRole("button", { name: "Watch highlight reel" });
  await expect(start).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await start.click();
  await expect(page.locator("#highlight-reel-status")).toContainText(
    "Opening steal · 1 of 2",
  );
  await expect
    .poll(() =>
      page.locator("#recorded-replay-video").evaluate((video) => video.currentTime),
    )
    .toBe(5);

  await page.locator("#recorded-replay-video").evaluate((video) => {
    video.currentTime = 15;
    video.dispatchEvent(new Event("timeupdate"));
  });
  await expect(page.locator("#highlight-reel-status")).toContainText(
    "Winning shot · 2 of 2",
  );
  await expect
    .poll(() =>
      page.locator("#recorded-replay-video").evaluate((video) => video.currentTime),
    )
    .toBe(30);

  await page.locator("#recorded-replay-video").evaluate((video) => {
    video.currentTime = 40;
    video.dispatchEvent(new Event("timeupdate"));
  });
  await expect(start).toBeVisible();
  await expect(page.locator("#highlight-reel-stop")).toBeHidden();
  await expect(page.locator("#highlight-reel-status")).toBeHidden();
  expect(await page.evaluate(() => window.__HIGHLIGHT_REEL_PLAY_CALLS__)).toBe(2);
  expect(pageErrors).toEqual([]);
});

test("completed statsheet game with only an attached clip does not advertise a full replay", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.game.liveStatus = "scheduled";
  scenario.game.highlightClips = [
    {
      type: "score-linked",
      title: "Putback clip",
      mediaUrl: "https://cdn.example.com/putback.mp4",
    },
  ];
  await installMocks(page, scenario);

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);

  const replayAction = page.locator("#replay-report-action");
  await expect(
    replayAction.getByRole("link", { name: "Watch Replay" }),
  ).toHaveCount(0);
  await expect(replayAction).toContainText("Replay Unavailable");
  expect(pageErrors).toEqual([]);
});

test("manager can remove an existing replay after a final game is corrected to non-final", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", async (dialog) => dialog.accept());
  const scenario = createScenario();
  scenario.game.status = "scheduled";
  scenario.game.liveStatus = "scheduled";
  scenario.game.replayVideo = {
    provider: "youtube",
    videoId: "0IuY8Oryi1k",
    embedUrl: "https://www.youtube.com/embed/0IuY8Oryi1k",
    publicUrl: "https://www.youtube.com/watch?v=0IuY8Oryi1k",
    title: "Correction cleanup replay",
    status: "ready",
    linkedBy: "coach-1",
    linkedAt: "2026-09-01T12:00:00.000Z",
  };
  await installMocks(page, scenario);

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);

  await expect(page.locator("#replay-video-admin")).toBeVisible();
  await expect(page.locator("#replay-video-link-fields")).toBeHidden();
  await expect(page.locator("#replay-video-save")).toBeHidden();
  await expect(page.locator("#replay-video-remove")).toBeVisible();
  await expect(page.locator("#replay-video-help")).toContainText(
    "no longer final",
  );

  await page.locator("#replay-video-remove").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay removed",
  );
  await expect(page.locator("#replay-video-admin")).toBeVisible();
  await expect(page.locator("#replay-video-status")).toBeVisible();
  await expect(page.locator("#replay-video-heading")).toBeFocused();

  const store = await readStore(page);
  expect(store.game.replayVideo).toBeNull();
  expect(pageErrors).toEqual([]);
});

test("delegated full manager can remove a stale replay when direct team access is unavailable", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", async (dialog) => dialog.accept());
  const scenario = createScenario();
  scenario.game.status = "scheduled";
  scenario.game.liveStatus = "scheduled";
  scenario.game.replayVideo = {
    provider: "youtube",
    videoId: "0IuY8Oryi1k",
    embedUrl: "https://www.youtube.com/embed/0IuY8Oryi1k",
    publicUrl: "https://www.youtube.com/watch?v=0IuY8Oryi1k",
    status: "ready",
    linkedBy: "coach-1",
    linkedAt: "2026-09-01T12:00:00.000Z",
  };
  scenario.delegatedTeam = {
    id: "team-1",
    name: "Comets",
    isDelegatedTeamContext: true,
    delegatedAccess: { full: true },
    teamPermissions: {
      videography: { mode: "selected", memberIds: ["coach-1"] },
    },
  };
  await installMocks(page, scenario, {
    accessLevel: "videographer",
    directAccess: false,
  });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(page.locator("#replay-video-remove")).toBeVisible();

  await page.locator("#replay-video-remove").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "Replay removed",
  );

  const store = await readStore(page);
  expect(store.game.replayVideo).toBeNull();
  expect(pageErrors).toEqual([]);
});

test("replay transaction rejects a game that became a shared-schedule mirror after load", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installMocks(page, createScenario());

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(page.locator("#replay-video-admin")).toBeVisible();

  await page.evaluate((storeKey) => {
    const store = JSON.parse(localStorage.getItem(storeKey) || "{}");
    store.game.sharedScheduleId = "shared_team-1_game-1";
    store.game.sharedScheduleOpponentTeamId = "team-2";
    store.game.sharedScheduleOpponentGameId = "game-2";
    localStorage.setItem(storeKey, JSON.stringify(store));
  }, STORE_KEY);

  await page.locator("#replay-video-url").fill("https://youtu.be/0IuY8Oryi1k");
  await page.locator("#replay-video-save").click();
  await expect(page.locator("#replay-video-status")).toContainText(
    "now part of a shared schedule",
  );

  const store = await readStore(page);
  expect(store.game.replayVideo).toBeUndefined();
  expect(pageErrors).toEqual([]);
});

test("legacy replay controls fail closed for a retained videographer ID when the mode is disabled", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.team.teamPermissions = {
    videography: { mode: "disabled", memberIds: ["coach-1"] },
  };
  await installMocks(page, scenario, { accessLevel: "videographer" });

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(page.locator("#replay-video-admin")).toBeHidden();
});

test("legacy replay controls do not offer a write for noncanonical uppercase lifecycle values", async ({
  page,
  baseURL,
}) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scenario = createScenario();
  scenario.game.status = "FINAL";
  scenario.game.liveStatus = "FINAL";
  await installMocks(page, scenario);

  await page.goto(`${baseURL}/game.html#teamId=team-1&gameId=game-1`, {
    waitUntil: "domcontentloaded",
  });
  await expect.poll(() => pageErrors).toEqual([]);
  await expect(page.locator("#replay-video-admin")).toBeHidden();
});

function periodScoreScenario() {
  const scenario = createScenario();
  Object.assign(scenario.game, {
    isHome: false, scoreOrientation: "venue", homeScore: 14, awayScore: 18,
    opponent: undefined, opponentTeamName: "Visitors <&>"
  });
  scenario.team.name = "<Tracked> " + "LongLabel".repeat(8);
  delete scenario.game.statTrackerConfigId;
  scenario.periodEvents = [[3, 3, -2, -3, 0], [2, 3, -2, -1], [3, -3], [2, 2, -2, -1]]
    .flatMap((quarter, index) => quarter.map(points => {
      const statKey = points ? "PTS" : "REB";
      const value = Math.abs(points) || 1;
      return {
        period: "Q" + (index + 1), statKey, type: "stat", isOpponent: points < 0,
        value, timestamp: 2000, text: (points < 0 ? "Opp #8" : "#4") + " " + statKey + " +" + value,
      };
    }));
  return scenario;
}

for (const width of [320, 1280]) {
  test(`basketball period scores match the away report and outlast play filters (${width}px)`, async ({ page }) => {
    const scenario = periodScoreScenario();
    if (width === 320) {
      // Use long, wrappable names to isolate report-column overflow from the header.
      scenario.team.name = "<Tracked> Basketball Club";
      scenario.game.opponentTeamName = "Visitors <&> Junior Basketball Association";
    }
    await page.setViewportSize({ width, height: 900 });
    await installMocks(page, scenario, width === 320 ? { anonymousAuth: true } : {});
    await page.goto("/game.html#teamId=team-1&gameId=game-1");
    const table = page.getByRole("table", { name: "Scoring by period" });
    await expect(table.getByRole("columnheader")).toHaveText(["Team", "Q1", "Q2", "Q3", "Q4", "Total"]);
    const cells = table.getByRole("cell");
    const scores = ["6", "5", "3", "4", "18", "5", "3", "3", "3", "14"];
    await expect(cells).toHaveText(scores);
    await expect(table.getByRole("rowheader")).toHaveText([scenario.team.name, scenario.game.opponentTeamName]);
    await expect(page.locator("#game-header h1")).toContainText(scenario.game.opponentTeamName);
    const region = page.getByRole("region", { name: "Scoring by period" });
    await region.focus();
    await expect(region).toBeFocused();
    if (width === 320) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const bounds = await region.boundingBox();
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(await region.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      expect(await region.evaluate(el => el.scrollLeft)).toBe(0);
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => region.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
      for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowRight");
      await expect.poll(() => region.evaluate(el => el.scrollWidth - el.scrollLeft - el.clientWidth)).toBeLessThanOrEqual(1);
      const total = await table.getByRole("columnheader", { name: "Total" }).boundingBox();
      expect(total.x + total.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
    }
    for (const [filter, count] of [["Q1", 5], ["Q2", 4], ["Q3", 2], ["Q4", 4], ["all", 15]]) {
      await page.locator(`[data-pbp-filter="${filter}"]`).click();
      await expect(page.locator("#game-log > div > div")).toHaveCount(count);
      await expect(cells).toHaveText(scores);
    }
  });
}

test("basketball period scores require current, complete and authorized evidence", async ({ page }) => {
  const scenario = periodScoreScenario();
  scenario.denyEvents = true;
  await installMocks(page, scenario, { controllableAuth: true });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  const table = page.getByRole("table", { name: "Scoring by period" });
  const apply = changes => page.evaluate(({ key, changes }) => {
    const store = JSON.parse(localStorage.getItem(key));
    Object.assign(store, changes);
    localStorage.setItem(key, JSON.stringify(store));
    window.__GAME_AUTH_CALLBACK__(null);
    window.__GAME_AUTH_CALLBACK__({ uid: "coach-1" });
  }, { key: STORE_KEY, changes });
  const expectNoTable = async changes => {
    await apply(changes);
    await expect(page.locator("#game-log > div > div")).toHaveCount(15);
    await expect(table).toHaveCount(0);
  };
  await expect(table).toBeVisible();
  await expectNoTable({ eventMetadata: { fromCache: true, hasPendingWrites: false } });
  await expectNoTable({ eventMetadata: { fromCache: false, hasPendingWrites: true } });
  await expectNoTable({ eventMetadata: null });

  const freshEvents = { fromCache: false, hasPendingWrites: false };
  const trackerFinal = { ...scenario.game, scoreOrientation: "team-opponent", homeScore: 18, awayScore: 14 };
  const explicitFinal = { ...trackerFinal, homeScore: 2, awayScore: 1, teamScore: "18", opponentScore: "14" };
  await apply({ eventMetadata: freshEvents, game: trackerFinal });
  await expect(table.getByRole("cell")).toHaveText(["6", "5", "3", "4", "18", "5", "3", "3", "3", "14"]);
  await apply({ game: explicitFinal });
  await expect(table).toBeVisible();
  await expectNoTable({ game: { ...explicitFinal, sport: "Soccer" } });
  await expectNoTable({ game: { ...explicitFinal, status: "cancelled" } });
  await expectNoTable({ game: { ...explicitFinal, status: "scheduled", liveStatus: "scheduled" } });
  await expectNoTable({ game: explicitFinal, team: { ...scenario.team, sport: undefined } });
  await expectNoTable({ game: { ...trackerFinal, awayScore: undefined }, team: { ...scenario.team, sport: "bAsKeTbAlL" } });

  const shutout = scenario.periodEvents.map(event => event.isOpponent ? { ...event, statKey: "REB", text: "Opp #8 REB +1" } : event);
  await apply({ game: { ...trackerFinal, awayScore: 0 }, periodEvents: shutout });
  await expect(table.getByRole("row").last().getByRole("cell")).toHaveText(["0", "0", "0", "0", "0"]);

  await apply({ holdNextPeriodEvents: true });
  await page.waitForFunction(() => typeof window.__RELEASE_PERIOD_EVENTS__ === "function");
  await expect(table).toHaveCount(0);
  await page.evaluate(() => {
    window.__GAME_AUTH_CALLBACK__(null);
    window.__RELEASE_PERIOD_EVENTS__();
  });
  await expect(page.locator("#game-log")).toContainText("Play-by-play unavailable.");
  await expect(page.locator("#game-log > div > div")).toHaveCount(0);
  await expect(page.locator("#game-header")).toContainText("Final");
  await expect(table).toHaveCount(0);
  await page.reload();
  await expect(table).toBeVisible();
});

test("configured basketball period scores use tracker Finish events and reject a later same-ID edit", async ({ page }) => {
  const scenario = createScenario();
  scenario.config = { id: "cfg-1", name: "Period config", columns: ["PTS", "Baskets"], scoringColumn: "Baskets", updatedAt: { seconds: 1 } };
  const earlierConfig = { name: "Earlier config", baseType: "Hockey", columns: ["Goals"] };
  const periodRows = [["cfg-1", scenario.config], ["earlier", earlierConfig]];
  scenario.configRows = periodRows;
  const recorded = { Baskets: [[2, 1], [1, 2], [3, 1], [2, 1]], PTS: [[1, 2], [3, 1], [2, 1], [2, 1]] };
  const gameLog = Object.entries(recorded).flatMap(([statKey, quarters]) => quarters.flatMap((sides, period) =>
    sides.map((value, side) => ({
      text: (side ? "Opp #8" : "#4") + " " + statKey + " +" + value,
      ts: 2000, period: "Q" + (period + 1), clock: "1:00",
      undoData: { statKey, value, type: "stat", isOpponent: Boolean(side) },
    }))
  ));
  scenario.periodEvents = [];
  await commitStandardTrackerFinishData({
    teamId: scenario.team.id, gameId: scenario.game.id, currentUserUid: "coach-1",
    expectedEpoch: getLiveStatsEpoch(scenario.game), gameLog, serverTimestamp: () => 2000,
    finalHome: 8, finalAway: 5, statTrackerConfig: scenario.config,
    doc: (_db, ...segments) => ({ path: segments.join("/") }),
    runTransaction: (_db, run) => run({
      get: async () => ({ data: () => scenario.game }),
      set: (_ref, data) => scenario.periodEvents.push(data),
      update: (_ref, patch) => Object.assign(scenario.game, patch),
    }),
  });
  expect(scenario.periodEvents).toHaveLength(16);
  await installMocks(page, scenario, { controllableAuth: true });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  const table = page.getByRole("table", { name: "Scoring by period" });
  const scores = ["2", "1", "3", "2", "8", "1", "2", "1", "1", "5"];
  const apply = changes => page.evaluate(({ key, changes }) => {
    const store = JSON.parse(localStorage.getItem(key));
    Object.assign(store, changes);
    localStorage.setItem(key, JSON.stringify(store));
    window.__GAME_AUTH_CALLBACK__(null);
    window.__GAME_AUTH_CALLBACK__({ uid: "coach-1" });
  }, { key: STORE_KEY, changes });
  await expect(table.getByRole("cell")).toHaveText(scores);
  expect((await readStore(page)).configReadCount).toBe(1);
  for (const changes of [
    { configMetadata: { fromCache: true, hasPendingWrites: false } },
    { configMetadata: { fromCache: false, hasPendingWrites: true } },
    { configMetadata: {} },
    { configRows: [["different", scenario.config], ["earlier", earlierConfig]] },
    { configRows: [["cfg-1", { ...scenario.config, id: " cfg-1 " }], ["earlier", earlierConfig]] },
    { configRows: [...periodRows, ["impostor", { ...scenario.config, name: "First but not assigned" }]] },
    { configRows: [["cfg-1", { ...scenario.config, id: "different", baseType: "Basketball" }], ["earlier", earlierConfig]] },
    { configRows: [["different", { ...scenario.config, id: "different", baseType: "Basketball" }], ["earlier", earlierConfig]] },
    { configRows: [["cfg-1", { ...scenario.config, scoringColumn: "PTS", updatedAt: { seconds: 3 } }], ["earlier", earlierConfig]] },
  ]) {
    await apply({ configMetadata: { fromCache: false, hasPendingWrites: false }, configRows: periodRows, ...changes });
    await expect(page.locator("#game-log > div > div")).toHaveCount(16);
    await expect(table).toHaveCount(0);
  }
  await apply({ configRows: periodRows, configMetadata: { fromCache: false, hasPendingWrites: false } });
  await expect(table.getByRole("cell")).toHaveText(scores);
  await expect(page.locator("#game-header .font-mono")).toHaveText(["8", "5"]);
});

test.describe("Exact Classic catalog in a second time zone", () => {
  test.use({ timezoneId: "America/Los_Angeles" });
  for (const fixture of exactReportCatalogCases) {
    test("legacy report catalog: " + fixture.name, async ({ page }) => {
      await page.setViewportSize({ width: fixture.name.endsWith("a-peer") ? 390 : 1280, height: 850 });
      const scenario = createScenario();
      scenario.configRows = fixture.rows;
      Object.assign(scenario.game, fixture.game, { opponentStats: { o1: { name: "Opponent #1", points: 17, reb: 6 } } });
      scenario.aggregatedStats = { p1: { stats: { points: 23, reb: 0 } } };
      scenario.teamStats = fixture.teamCells.length > 1
        ? { turnovers: 0, qa__touch: 0, qa_touch: 19, qatouch: 2, absent: null, blank: " " }
        : { turnovers: 0 };
      scenario.privatePlayerStats = {};
      await installMocks(page, scenario, { seedOnce: true });
      await page.goto("/game.html#teamId=team-1&gameId=game-1");
      for (const [prefix, fields, values] of [
        ["stats", fixture.playerFields, { points: "23", reb: "0" }],
        ["opponent-stats", fixture.opponentFields, { points: "17", reb: "6" }],
      ]) {
        const headers = page.locator("#" + prefix + "-header-row th");
        await expect(headers).toHaveCount(2 + fields.length);
        expect(await headers.evaluateAll((cells) => cells.slice(2).map((cell) => cell.title || cell.textContent.trim())))
          .toEqual(fields.map(([, label]) => label));
        await expect(page.locator("#" + prefix + "-body tr").first().locator("td").nth(2)).toHaveText(values[fields[0][0]]);
      }
      await expect(page.locator("#stats-body tr").nth(1).locator("td").nth(2)).toHaveText("—");
      const cards = page.locator("#team-stats-body > div");
      await expect(cards.locator("> :first-child")).toHaveText(fixture.teamCells.map(([label]) => label));
      await expect(cards.locator("> :last-child")).toHaveText(fixture.teamCells.map(([, value]) => value));
      if (fixture.refused && fixture.game.statTrackerConfigId === "missing") {
        // The report still excludes nameless rows. Only the player editor verifies the assigned doc directly.
        await expect(page.locator("#edit-team-stats-btn")).toBeHidden();
        await page.locator("#edit-stats-btn").click();
        await expect(page.locator('[data-stat-field="stl"]')).toBeVisible();
        await page.locator("#stats-cancel-btn").click();
        expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toHaveLength(0);
      } else if (fixture.refused) {
        await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/i })).toHaveCount(0);
        for (const id of ["edit-stats-btn", "edit-team-stats-btn", "stats-save-btn", "team-stats-save-btn"]) {
          await page.locator("#" + id).dispatchEvent("click");
        }
        const store = await readStore(page);
        expect(store.privatePlayerStatsReadCalls ?? []).toHaveLength(0);
        expect(store.setCompletedGamePlayerStatsCalls).toHaveLength(0);
        expect(store.setCompletedGameTeamStatsCalls ?? []).toHaveLength(0);
      }
      if (fixture.teamCells.length > 1) {
        await page.evaluate(key => {
          const store = JSON.parse(localStorage.getItem(key));
          delete store.teamStats.qatouch;
          localStorage.setItem(key, JSON.stringify(store));
        }, STORE_KEY);
        // A same-UID route change uses a new generation without losing the old JS context.
        await page.evaluate(() => { location.hash = "teamId=team-1&gameId=game-2"; });
        await expect(cards.locator("> :first-child")).toHaveText(["TURNOVERS", "QA__TOUCH", "QA_TOUCH"]);
        await expect(cards.locator("> :last-child")).toHaveText(["0", "0", "19"]);
      }
      const store = await readStore(page);
      const readCount = fixture.teamCells.length > 1 ? 2 : 1;
      expect(store.configReadPaths).toEqual(Array(readCount).fill("teams/team-1/statTrackerConfigs"));
      expect(store.configConstraints).toEqual(Array(readCount).fill([{ field: "name", direction: "asc" }]));
      if (!fixture.refused && fixture.game.statTrackerConfigId.trim() === "exact") {
        await page.locator("#edit-stats-btn").click();
        await page.locator('[data-stat-field="points"]').fill("24");
        await page.locator("#stats-save-btn").click();
        await expect(page.locator("#stats-body tr").first()).toContainText("24");
        await page.locator("#edit-team-stats-btn").click();
        await page.locator('[data-team-stat-field="turnovers"]').fill("5");
        await page.locator("#team-stats-save-btn").click();
        await expect(cards.first()).toContainText("5");
        await page.locator("#edit-stats-btn").click();
        await expect(page.locator('[data-stat-field="points"]')).toHaveValue("24");
        await page.reload();
        await expect(page.locator("#stats-body tr").first()).toContainText("24");
        await expect(cards.first()).toContainText("5");
      }
    });
  }
});

test("a full viewer of a Classic public projection sees recorded stats but cannot open corrections", async ({ page }) => {
  const scenario = createScenario();
  scenario.game.isPublicProjection = true;
  await installMocks(page, scenario, { realAccess: true });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  await expect(page.locator("#stats-body tr").first()).toContainText("10");
  await expect(page.locator("#team-stats-body")).toContainText("8");
  await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/i })).toHaveCount(0);
  const store = await readStore(page);
  expect(store.privatePlayerStatsReadCalls).toBeUndefined();
  expect(store.setCompletedGamePlayerStatsCalls).toHaveLength(0);
  expect(store.setCompletedGameTeamStatsCalls).toBeUndefined();
});

for (const width of [390, 1280]) {
  test("catalog failure leaves the Final read-only without hiding results (" + width + "px)", async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const scenario = createScenario();
    scenario.configRows = [];
    scenario.rejectCatalog = true;
    await installMocks(page, scenario, { controllableAuth: true });
    await page.goto("/game.html#teamId=team-1&gameId=game-1");
    await expect(page.locator("#stats-body tr").first()).toContainText("10");
    await expect(page.locator("#team-stats-body")).toContainText("8");
    await expect(page.locator("#summary-edit-btn")).toBeVisible();
    for (const type of ["stats", "team-stats"]) {
      await expect(page.locator("#edit-" + type + "-btn")).toBeHidden();
      await expect(page.locator("#" + type + "-editor-panel")).toBeHidden();
    }
    await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/i })).toHaveCount(0);
    await page.locator("#summary-edit-btn").click();
    await page.locator("#summary-generate-btn").click();
    await expect(page.locator("#summary-textarea")).toHaveValue("Classic generated summary.");
    await page.locator("#summary-cancel-btn").click();
    expect((await readStore(page)).aiSummaryModelCalls).toHaveLength(1);
    const before = await readStore(page);
    expect(before.setCompletedGamePlayerStatsCalls).toEqual([]);
    expect(before.setCompletedGameTeamStatsCalls).toBeUndefined();

    await page.evaluate((key) => {
      const store = JSON.parse(localStorage.getItem(key));
      store.rejectCatalog = false;
      store.configRows = [[store.config.id, store.config]];
      localStorage.setItem(key, JSON.stringify(store));
      window.__GAME_AUTH_CALLBACK__(null);
      window.__GAME_AUTH_CALLBACK__({ uid: "coach-1", email: "coach@example.com", emailVerified: true });
    }, STORE_KEY);
    await expect(page.getByRole("button", { name: "Edit Stats", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit Team Stats", exact: true })).toBeVisible();

    await page.evaluate((key) => {
      const store = JSON.parse(localStorage.getItem(key));
      store.configRows = [["cfg-1", {
        name: "Current catalog",
        columns: [" PTS ", "Recoveries"],
        statDefinitions: [
          { id: "effort", label: " Internal effort ", visibility: " PRIVATE " },
          { id: "turnovers", label: " Team losses ", scope: " TEAM " },
        ],
      }]];
      localStorage.setItem(key, JSON.stringify(store));
      window.__GAME_AUTH_CALLBACK__({ uid: "coach-2" });
    }, STORE_KEY);
    await expect(page.locator("#stats-header-row")).toContainText("Recoveries");
    await expect(page.locator("#team-stats-body")).toContainText("Team losses");
    await page.locator("#edit-stats-btn").click();
    const recovery = page.locator('[data-stat-field="recoveries"]');
    await expect(page.locator('[data-stat-field="reb"]')).toHaveCount(0);
    await recovery.fill("4");
    await page.locator("#stats-cancel-btn").click();
    await page.locator("#edit-stats-btn").click();
    await expect(recovery).toHaveValue("0");
    await recovery.fill("3");
    await page.locator('[data-stat-field="effort"]').fill("11");
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-body tr").first().locator("td").nth(3)).toHaveText("3");
    await expect(page.locator("#stats-header-row")).not.toContainText("Internal effort");
    await expect(page.locator("#diamond-stats-export-btn")).toBeHidden();

    await page.locator("#edit-team-stats-btn").click();
    await page.locator('[data-team-stat-field="turnovers"]').fill("9");
    await page.locator("#team-stats-save-btn").click();
    await expect(page.locator("#team-stats-body")).toContainText("9");
    const after = await readStore(page);
    expect(after.setCompletedGamePlayerStatsCalls).toHaveLength(1);
    const [{ actorUid, payload }] = after.setCompletedGamePlayerStatsCalls;
    expect(actorUid).toBe("coach-2");
    expect(splitPlayerStatsByVisibility(payload.statTrackerConfig, payload.stats)).toEqual({
      publicStats: { pts: 10, reb: 4, ast: 2, recoveries: 3, fouls: 0 }, privateStats: { effort: 11 },
    });
    expect(after.setCompletedGameTeamStatsCalls).toMatchObject([
      { actorUid: "coach-2", payload: { stats: { turnovers: 9 } } },
    ]);
  });
}

test("a held legacy catalog cannot restore editor fields or handlers after an auth replacement", async ({ page }) => {
  const scenario = createScenario();
  scenario.holdNextCatalogRead = true;
  await installMocks(page, scenario, { controllableAuth: true });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  await expect.poll(() => page.evaluate(() => typeof window.__RELEASE_STAT_CATALOG__)).toBe("function");
  await page.evaluate((key) => {
    const store = JSON.parse(localStorage.getItem(key));
    store.rejectCatalog = true;
    store.aggregatedStats = { p1: { stats: { recoveries: 31 } } };
    localStorage.setItem(key, JSON.stringify(store));
    window.__GAME_AUTH_CALLBACK__({ uid: "coach-2" });
  }, STORE_KEY);
  await expect(page.locator("#stats-body")).toContainText("31");
  await page.evaluate(async () => {
    window.__RELEASE_STAT_CATALOG__();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(page.locator("#stats-header-row")).toContainText("RECOVERIES");
  await expect(page.locator("#stats-header-row")).not.toContainText("PTS");
  await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/i })).toHaveCount(0);
  expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toEqual([]);
});

test("a successful classic catalog keeps stats editors behind full report access", async ({ page }) => {
  const scenario = createScenario();
  scenario.team.teamPermissions = {
    scorekeeping: { mode: "selected", memberIds: ["scorekeeper"] },
    videography: { memberIds: ["volunteer"] },
  };
  scenario.privatePlayerStats.p1.stats.effort = 97;
  await installMocks(page, scenario, { controllableAuth: true, realAccess: true });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  await expect(page.locator("#edit-stats-btn")).toBeVisible();
  for (const [user, allowed] of [
    [{ uid: scenario.team.ownerId }, true],
    [{ uid: "verified-assistant", email: scenario.team.adminEmails[0], emailVerified: true }, true],
    [{ uid: "global-admin", isAdmin: true }, true],
    [{ uid: "parent-one", parentOf: [{ teamId: scenario.team.id }] }, false],
    [{ uid: "parent-two", parentPlayerKeys: [scenario.team.id + "::p2"] }, false],
    [{ uid: "player" }, false],
    [{ uid: "scorekeeper" }, false],
    [{ uid: "volunteer" }, false],
    [{ uid: "other-team-coach", coachOf: ["team-2"] }, false],
    [{ uid: "newcomer" }, false],
    [null, false],
  ]) {
    await page.evaluate((nextUser) => window.__GAME_AUTH_CALLBACK__(nextUser), user);
    await expect(page.locator("#stats-body tr").first()).toContainText("10");
    const editors = page.getByRole("button", { name: /^Edit (Team )?Stats$/i });
    await expect(editors).toHaveCount(allowed ? 2 : 0);
    await expect(page.locator("#stats-body")).not.toContainText("97");
    await expect(page.locator("#stats-header-row")).not.toContainText("EFFORT");
  }
  const store = await readStore(page);
  expect(store.privatePlayerStatsReadCalls.map(({ actorUid }) => actorUid))
    .toEqual(["coach-1", scenario.team.ownerId, "verified-assistant", "global-admin"]);
  expect(store.classicReadCalls.filter(call => call.source === "teamStats").map(call => call.uid))
    .toEqual(["coach-1", scenario.team.ownerId, "verified-assistant", "global-admin"]);
});

test("classic stats reads do not hold the rest of the Final", async ({ page }) => {
  const scenario = createScenario();
  scenario.holdNextCatalogRead = true;
  scenario.game.summary = "Saved report summary";
  scenario.game.opponentStats = { o1: { name: "Opponent One", pts: 5 } };
  scenario.periodEvents = [{ text: "Opening basket", period: "Q1" }];
  await installMocks(page, scenario);
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  await expect(page.locator("#game-summary")).toContainText("Saved report summary");
  await expect(page.locator("#opponent-stats-body")).toContainText("Opponent One");
  await expect(page.locator("#game-log")).toContainText("Opening basket");
  await expect(page.locator("#stats-body")).toContainText("10");
  await expect(page.locator("#edit-stats-btn")).toBeHidden();
  await page.evaluate(() => window.__RELEASE_STAT_CATALOG__());
  await expect(page.locator("#edit-stats-btn")).toBeVisible();
});

const classicSources = ["statTrackerConfigs", "aggregatedStats", "privatePlayerStats", "teamStats"];
const classicFinalUrl = "/game.html#teamId=team-1&gameId=game-1";
const readFailureModes = [
  ["rejected", { reject: true }],
  ["cached", { metadata: { fromCache: true, hasPendingWrites: false } }],
  ["pending writes", { metadata: { fromCache: false, hasPendingWrites: true } }],
  ["missing metadata", { metadata: "missing" }],
  ["missing cache flag", { metadata: { hasPendingWrites: false } }],
  ["missing pending flag", { metadata: { fromCache: false } }],
];

for (const [index, source] of classicSources.entries()) {
  for (const [mode, control] of readFailureModes) {
    test(`classic Final isolates ${mode} ${source}`, async ({ page }) => {
      await page.setViewportSize({ width: index % 2 ? 390 : 1280, height: 850 });
      const scenario = createScenario();
      const playerBlocked = source !== "teamStats";
      const teamBlocked = ["teamStats", "statTrackerConfigs"].includes(source);
      scenario.game.opponentStats = { o1: { name: "Opponent #1", pts: 5 } };
      scenario.periodEvents = [{ text: "Opening basket", period: "Q1" }];
      const data = source === "aggregatedStats" ? { p1: { stats: { pts: 10 } } }
        : source === "teamStats" ? { turnovers: 0 } : undefined;
      scenario.classicReads = { [source]: { ...control, data, hold: control.reject } };
      if (control.reject) delete scenario.classicReads[source].reject;
      await installMocks(page, scenario);
      await page.goto(classicFinalUrl);

      const checkIndependentSections = async () => {
        await expect(page.locator("#game-summary")).toContainText("Completed game.");
        await expect(page.locator("#opponent-stats-body")).toContainText("Opponent #1");
        await expect(page.locator("#game-log")).toContainText("Opening basket");
        const editors = page.getByRole("button", { name: /^Edit (Team )?Stats$/i });
        await expect(editors).toHaveCount(Number(!playerBlocked) + Number(!teamBlocked));
      };
      await checkIndependentSections();
      if (control.reject) {
        if (source === "aggregatedStats") {
          await expect(page.getByRole("status").filter({ hasText: "Loading player stats" })).toBeVisible();
        }
        await page.evaluate(source => window.__GAME_CLASSIC_RELEASE__[source](true), source);
        await checkIndependentSections();
      }
      if (source === "aggregatedStats") {
        if (control.reject) {
          await expect(page.locator("#player-stats-status")).toHaveText("Player stats unavailable. Reload to try again.");
          await expect(page.locator("#stats-body")).toBeEmpty();
          await expect(page.locator("#stats-header-row")).toBeEmpty();
        } else {
          await expect(page.locator("#stats-body tr")).toHaveCount(1);
          await expect(page.locator("#stats-body")).toContainText("10");
          await expect(page.locator("#stats-body")).toContainText("—");
          await expect(page.locator("#playing-time-insights")).toBeHidden();
        }
        await page.locator("#summary-generate-btn").dispatchEvent("click");
      } else {
        await expect(page.locator("#stats-body tr")).toHaveCount(2);
      }
      if (source === "teamStats") {
        if (control.reject) await expect(page.locator("#team-stats-section")).toBeHidden();
        else await expect(page.locator("#team-stats-body")).toContainText("0");
      }
      if (playerBlocked) {
        await page.locator("#edit-stats-btn").dispatchEvent("click");
        await page.locator("#stats-save-btn").dispatchEvent("click");
        await expect(page.locator("#stats-editor-panel")).toBeHidden();
      }
      if (teamBlocked) {
        await page.locator("#edit-team-stats-btn").dispatchEvent("click");
        await page.locator("#team-stats-save-btn").dispatchEvent("click");
        await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
      }
      const store = await readStore(page);
      expect(store.setCompletedGamePlayerStatsCalls).toEqual([]);
      expect(store.setCompletedGameTeamStatsCalls).toBeUndefined();
      expect(store.aiSummaryModelCalls).toBeUndefined();
      expect(store.eventReadPaths).toHaveLength(1);
      if (["aggregatedStats", "statTrackerConfigs"].includes(source)) {
        expect(store.privatePlayerStatsReadCalls).toBeUndefined();
      }
    });
  }
}

test("a fresh reload restores authoritative team fields after a partial team snapshot", async ({ page }) => {
  const scenario = createScenario();
  scenario.config.statDefinitions.push({ id: "touches", label: "Touches", scope: "team" });
  scenario.teamStats = { turnovers: 3, touches: 8, team_touch: 8 };
  scenario.classicReads = {
    teamStats: { data: { turnovers: 0, touches: null, other: " " }, metadata: { fromCache: true, hasPendingWrites: false } },
  };
  await installMocks(page, scenario, { seedOnce: true });
  await page.goto(classicFinalUrl);
  await expect(page.locator("#team-stats-body > div")).toHaveCount(1);
  await expect(page.locator("#team-stats-body")).toHaveText(/turnovers\s*0/i);
  await page.locator("#team-stats-save-btn").dispatchEvent("click");
  await page.reload();
  await page.locator("#edit-team-stats-btn").click();
  await expect(page.locator('[data-team-stat-field="touches"]')).toHaveValue("8");
  await expect(page.locator("#edit-stats-btn")).toBeVisible();
  const store = await readStore(page);
  expect(store.teamStats).toEqual(scenario.teamStats);
  expect(store.setCompletedGameTeamStatsCalls).toBeUndefined();
});

for (const data of [{}, { other: { stats: { pts: 9 } } }]) {
  test(`nonfresh public ${Object.keys(data).length ? "unmatched" : "empty"} data is unavailable until a fresh reload`, async ({ page }) => {
    const scenario = createScenario();
    scenario.aggregatedStats = {};
    scenario.privatePlayerStats = {};
    scenario.classicReads = { aggregatedStats: { data, metadata: "missing" } };
    await installMocks(page, scenario, { seedOnce: true });
    await page.goto(classicFinalUrl);
    await expect(page.locator("#player-stats-status")).toBeVisible();
    await expect(page.locator("#stats-body")).toBeEmpty();
    await expect(page.locator("#summary-admin")).toBeHidden();
    await page.reload();
    await expect(page.locator("#edit-stats-btn")).toBeVisible();
    await expect(page.locator("#player-stats-status")).toBeHidden();
    await expect(page.locator("#stats-body tr")).toHaveCount(2);
  });
}

test("classic catalog substitutes keep recorded columns but cannot enable editors", async ({ page }) => {
  const scenario = createScenario();
  scenario.aggregatedStats.p1.stats.qa__touch = 9;
  scenario.configRows = [["substitute", { name: "Substitute", baseType: "Basketball", columns: ["PTS"] }]];
  await installMocks(page, scenario, { seedOnce: true });
  for (const [index, configRows] of [
    scenario.configRows,
    [["substitute", { ...scenario.configRows[0][1], baseType: "Soccer" }]],
    [],
    [[scenario.config.id, scenario.config]],
    [],
  ].entries()) {
    if (!index) await page.goto(classicFinalUrl);
    else {
      await page.evaluate(({ key, configRows, discovery }) => {
        const store = JSON.parse(localStorage.getItem(key));
        store.configRows = configRows;
        if (discovery) {
          store.game.statTrackerConfigId = "  ";
          store.privatePlayerStats = {};
        }
        localStorage.setItem(key, JSON.stringify(store));
      }, { key: STORE_KEY, configRows, discovery: index === 4 });
      await page.reload();
    }
    await expect(page.locator("#stats-body")).toContainText(index === 3 ? "10" : "9");
    const editors = page.getByRole("button", { name: /^Edit (Team )?Stats$/i });
    await expect(editors).toHaveCount(index < 3 ? 0 : 2);
    expect((await readStore(page)).aggregatedStats.p1.stats.qa__touch).toBe(9);
  }
});

for (const source of classicSources) {
  for (const [nextUid, fail, releaseFirst] of [
    ["coach-2", false, false], ["coach-2", true, true], [null, true, false], [null, false, true],
  ]) {
    test(`stale ${source} ${fail ? "failure" : "success"} stays isolated after ${nextUid ? "replacement" : "sign-out"}`, async ({ page }) => {
      const scenario = createScenario();
      scenario.classicReads = { [source]: { hold: true } };
      scenario.periodEvents = [{ text: "Old opening play" }];
      await installMocks(page, scenario, { controllableAuth: true });
      await page.goto(classicFinalUrl);
      await page.waitForFunction(source => !!window.__GAME_CLASSIC_RELEASE__[source], source);
      await expect(page.locator("#game-log")).toContainText("Old opening play");
      const cleared = await page.evaluate(({ key, source, nextUid, fail, releaseFirst }) => {
        const store = JSON.parse(localStorage.getItem(key));
        store.game.summary = "Replacement summary";
        store.periodEvents = [{ text: "Replacement opening play" }];
        store.aggregatedStats = { p1: { stats: { pts: 31 } } };
        store.teamStats = { turnovers: 12 };
        if (releaseFirst) store.holdDataLoads = true;
        localStorage.setItem(key, JSON.stringify(store));
        window.__GAME_AUTH_CALLBACK__(nextUid ? { uid: nextUid } : null);
        if (releaseFirst) window.__GAME_CLASSIC_RELEASE__[source](fail);
        return ["game-summary", "stats-body", "opponent-stats-body", "game-log", "player-stats-status"]
          .map(id => document.getElementById(id).textContent);
      }, { key: STORE_KEY, source, nextUid, fail, releaseFirst });
      expect(cleared).toEqual(["", "", "", "", ""]);
      if (!releaseFirst) {
        await expect(page.locator("#game-log")).toContainText("Replacement opening play");
        await page.evaluate(({ source, fail }) => window.__GAME_CLASSIC_RELEASE__[source](fail), { source, fail });
        await expect(page.locator("#game-summary")).toHaveText("Replacement summary");
        await expect(page.locator("#stats-body")).toContainText("31");
        await expect(page.locator("#stats-body")).not.toContainText("10");
        await expect(page.locator("#team-stats-body")).toHaveText(nextUid ? /turnovers\s*12/i : "");
      } else {
        await page.evaluate(() => new Promise(requestAnimationFrame));
        await expect(page.locator("#stats-body")).toBeEmpty();
        await expect(page.locator("#game-log")).toBeEmpty();
      }
      expect((await readStore(page)).eventReadPaths).toHaveLength(releaseFirst ? 1 : 2);
    });
  }
}

for (const [index, source] of [...classicSources, "events"].entries()) {
  test(`a replaced report ignores the old ${source} at the same UID`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicReads = { [source]: { hold: true } };
    scenario.periodEvents = [{ text: "Old event" }];
    scenario.gamesById = { "game-2": { ...scenario.game, id: "game-2", summary: "New Final" } };
    await installMocks(page, scenario, { controllableAuth: true });
    await page.goto(classicFinalUrl);
    await page.waitForFunction(source => !!window.__GAME_CLASSIC_RELEASE__[source], source);
    await page.evaluate(key => {
      const store = JSON.parse(localStorage.getItem(key));
      store.periodEvents = [{ text: "Current event" }];
      store.game = store.gamesById["game-2"];
      store.aggregatedStats = { p1: { stats: { pts: 31 } } };
      store.teamStats = { turnovers: 12 };
      localStorage.setItem(key, JSON.stringify(store));
      location.hash = "teamId=team-1&gameId=game-2";
    }, STORE_KEY);
    const log = page.locator("#game-log");
    await expect(log).toContainText("Current event");
    await page.locator("#edit-stats-btn").click();
    const field = page.locator('[data-stat-field="pts"]');
    await field.fill("32");
    await page.evaluate(({ source, reject }) => window.__GAME_CLASSIC_RELEASE__[source](reject), {
      source, reject: index % 2 === 0,
    });
    await expect(log).toContainText("Current event");
    await expect(log).not.toContainText(/Old event|Play-by-play unavailable/);
    await expect(page.locator("#stats-body tr").first()).toContainText("31");
    await expect(page.locator("#team-stats-body")).toContainText("12");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("32");
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-body tr").first()).toContainText("32");
    expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toMatchObject([{ actorUid: "coach-1", gameId: "game-2" }]);
  });
}

test("fresh public data drives one summary handler while catalog columns change", async ({ page }) => {
  const scenario = createScenario();
  scenario.holdNextCatalogRead = true;
  scenario.aggregatedStats.p1.stats.points = 13;
  await installMocks(page, scenario, { controllableAuth: true });
  await page.goto(classicFinalUrl);
  await page.locator("#summary-edit-btn").click();
  await page.locator("#summary-generate-btn").click();
  await expect(page.locator("#summary-textarea")).not.toHaveValue(scenario.game.summary);
  await expect.poll(async () => (await readStore(page)).aiSummaryModelCalls?.length).toBe(1);
  await page.locator("#summary-textarea").fill("Retained draft");
  await page.evaluate(() => window.__RELEASE_STAT_CATALOG__());
  await expect(page.locator("#edit-stats-btn")).toBeVisible();
  await expect(page.locator("#summary-textarea")).toHaveValue("Retained draft");
  await page.locator("#summary-generate-btn").click();
  await expect.poll(async () => (await readStore(page)).aiSummaryModelCalls?.length).toBe(2);
  const prompts = (await readStore(page)).aiSummaryModelCalls;
  expect(prompts[0].prompt).toContain("POINTS:13");
  expect(prompts[1].prompt).toContain("PTS:10");
  await page.evaluate(key => {
    const store = JSON.parse(localStorage.getItem(key));
    store.game.summary = "Replacement saved summary";
    store.classicReads = { aggregatedStats: { metadata: "missing" } };
    localStorage.setItem(key, JSON.stringify(store));
    window.__GAME_AUTH_CALLBACK__({ uid: "coach-2" });
  }, STORE_KEY);
  await expect(page.locator("#game-summary")).toBeVisible();
  await expect(page.locator("#game-summary")).toHaveText("Replacement saved summary");
  await expect(page.locator("#summary-editor")).toBeHidden();
  await page.locator("#summary-generate-btn").dispatchEvent("click");
  await page.locator("#summary-save-btn").dispatchEvent("click");
  expect((await readStore(page)).aiSummaryModelCalls).toHaveLength(2);
  expect((await readStore(page)).updateGameCalls || []).toEqual([]);
});

for (const holdTeam of [true, false]) {
  test(`a ${holdTeam ? "player" : "team"} draft survives the other stat read`, async ({ page }) => {
    const scenario = createScenario();
    const source = holdTeam ? "teamStats" : "privatePlayerStats";
    scenario.classicReads = { [source]: { hold: true, missing: holdTeam } };
    await installMocks(page, scenario, { seedOnce: true });
    await page.goto(classicFinalUrl);
    const prefix = holdTeam ? "stats" : "team-stats";
    const field = page.locator(holdTeam ? '[data-stat-field="pts"]' : '[data-team-stat-field="turnovers"]');
    const edit = page.locator("#edit-" + prefix + "-btn");
    const save = page.locator("#" + prefix + "-save-btn");
    await edit.click();
    if (!holdTeam) await expect(field).toHaveValue("8");
    await field.fill("17");
    await page.evaluate(source => window.__GAME_CLASSIC_RELEASE__[source](), source);
    if (holdTeam) await expect(page.locator("#edit-team-stats-btn")).toBeVisible();
    else await expect(page.locator("#edit-stats-btn")).toBeVisible();
    await expect(field).toHaveValue("17");
    await save.click();
    await edit.click();
    await expect(field).toHaveValue("17");
    await field.fill("19");
    await save.click();
    await expect(page.locator("#" + prefix + "-editor-panel")).toBeHidden();
    const store = await readStore(page);
    const calls = holdTeam ? store.setCompletedGamePlayerStatsCalls : store.setCompletedGameTeamStatsCalls;
    expect(calls.map(({ payload }) => payload.stats[holdTeam ? "pts" : "turnovers"])).toEqual([17, 19]);
    if (holdTeam) {
      await page.locator("#edit-team-stats-btn").click();
      await expect(page.locator('[data-team-stat-field="turnovers"]')).toHaveValue("0");
    }
    await page.reload();
    await edit.click();
    await expect(field).toHaveValue("19");
  });
}

test("events render once when the exact basketball period config arrives last", async ({ page }) => {
  const scenario = periodScoreScenario();
  scenario.game.statTrackerConfigId = scenario.config.id;
  scenario.holdNextCatalogRead = true;
  await installMocks(page, scenario);
  await page.goto(classicFinalUrl);
  const log = page.locator("#game-log > div > div");
  const table = page.getByRole("table", { name: "Scoring by period" });
  await expect(log).toHaveCount(15);
  await expect(table).toHaveCount(0);
  await page.locator('[data-pbp-filter="Q1"]').click();
  await page.evaluate(() => window.__RELEASE_STAT_CATALOG__());
  await expect(table).toBeVisible();
  await expect(log).toHaveCount(5);
  expect((await readStore(page)).eventReadPaths).toHaveLength(1);
});

async function openClassicWriterFixture(page, scenario) {
  await installMocks(page, scenario, { seedOnce: true });
  await page.route("**/classic-writer-fixture", route => route.fulfill({ contentType: "text/html", body: "" }));
  await page.goto("/classic-writer-fixture");
  return (op, args) => page.evaluate(async ({ op, args, key }) => {
    // Import the same routed DB double, without mounting a page that consumes read controls.
    const db = await import("/js/db.js?v=0");
    const pending = window.__CLASSIC_TEST_PENDING__ ??= {};
    if (op === "seed") {
      const store = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...store, ...args }));
    } else if (op === "actor") {
      window.__GAME_TEST_AUTH_UID__ = args;
    } else if (op === "read") {
      const read = db.getTeamStatsForGameSnapshot().then(snapshot => ({
        exists: snapshot.exists(), data: snapshot.data(), metadata: snapshot.metadata,
      })).catch(error => error.message);
      if (args) pending.read = read;
      else return read;
    } else if (op === "releaseRead") {
      window.__GAME_CLASSIC_RELEASE__.teamStats(args);
      return pending.read;
    } else if (op === "release") {
      const [id, reject] = args;
      const release = window.__GAME_CLASSIC_WRITE_RELEASE__[id];
      release(reject);
      release(!reject); // A consumed release cannot settle again.
      return pending[id];
    } else {
      const [payload, id] = args;
      const write = (op === "Team"
        ? db.setCompletedGameTeamStats("team-1", "game-1", payload)
        : db.setCompletedGamePlayerStats("team-1", "game-1", "p1", payload))
        .then(() => "committed", error => error.message);
      if (!id) return write;
      pending[id] = write;
      // Mutate the caller's object while the attempt is held.
      payload.stats.turnovers = 999;
      if (payload.statTrackerConfig) payload.statTrackerConfig.statDefinitions.length = 0;
    }
  }, { op, args, key: STORE_KEY });
}

test("classic routed team snapshots and partial writes match the direct writer", async ({ page }) => {
  const scenario = createScenario();
  delete scenario.teamStats;
  scenario.teamStatsDocument = { stats: { runs: 55 } };
  const run = await openClassicWriterFixture(page, scenario);
  const direct = storeFixture(scenario.game);
  const save = dbWriter("setCompletedGameTeamStats", direct);
  const read = () => direct.snapshot(direct.teamRef);
  const fresh = { fromCache: false, hasPendingWrites: false };
  const compare = async () => expect(await run("read")).toEqual({
    exists: read().exists(), data: read().data(), metadata: fresh,
  });
  await compare();
  for (const stats of [{ turnovers: 8, rebounds: 33 }, { turnovers: 0 }, {}]) {
    await save("t", "g", { stats });
    expect(await run("Team", [{ stats }])).toBe("committed");
    await compare();
    if (stats.rebounds) {
      direct.rows.get(direct.teamRef.path).source = "fixture";
      await run("seed", { classicTeamMeta: { source: "fixture", updatedAt: 1 } });
      await run("seed", { classicReads: { teamStats: {
        data: { turnovers: 999 }, hold: true, metadata: { ...fresh, fromCache: true },
      } } });
      await run("read", true);
    }
    if (stats.turnovers === 0) {
      expect(await run("releaseRead")).toMatchObject({ data: { stats: { turnovers: 999 } }, metadata: { fromCache: true } });
      for (const control of [{ missing: true, data: {} }, { data: {} }, { reject: true }]) {
        await run("seed", { classicReads: { teamStats: control } });
        const result = await run("read");
        if (control.reject) expect(result).toBe("Synthetic read unavailable");
        else expect(result).toStrictEqual({ exists: !control.missing,
          data: control.missing ? undefined : { ...read().data(), stats: {} }, metadata: fresh });
        await compare();
      }
    }
  }
  await page.reload();
  await compare();
  const persisted = await readStore(page);
  expect(persisted.teamStatsDocument).toEqual(scenario.teamStatsDocument);
  expect(persisted.aggregatedStats).toEqual(scenario.aggregatedStats);
  expect(persisted.privatePlayerStats).toEqual(scenario.privatePlayerStats);
});

for (const [reverse, teamFails] of [[false, false], [true, false], [false, true], [true, true]]) {
  test(`classic held writes keep independent dispatch and settlement state (reverse=${reverse}, teamFails=${teamFails})`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicWrites = { Team: ["hold", "hold", "hold", "reject"], Player: ["hold", "hold", "reject"] };
    const run = await openClassicWriterFixture(page, scenario);
    const keys = ["Team:0", "Team:1", "Player:0"];
    const player = { expectedEpoch: "", statTrackerConfig: scenario.config, stats: { pts: 14, effort: 0 } };
    const teamPayloads = [{ turnovers: 17 }, { rebounds: 19 }];
    await run("actor", "coach-1");
    for (const [i, stats] of teamPayloads.entries()) await run("Team", [{ stats }, keys[i]]);
    await run("Player", [player, keys[2]]);
    const check = async (stats, publicRow, privateRow, time, actor) => {
      const actual = await readStore(page);
      expect(actual.teamStats).toEqual(stats);
      expect(actual.classicTeamMeta?.updatedAt).toBe(time);
      expect(actual.aggregatedStats).toEqual({ ...scenario.aggregatedStats, p1: publicRow });
      expect(actual.privatePlayerStats).toEqual({ ...scenario.privatePlayerStats, p1: privateRow });
      if (actor !== undefined) expect(await page.evaluate(() => window.__GAME_TEST_AUTH_UID__)).toBe(actor);
    };
    let { p1: publicRow } = scenario.aggregatedStats;
    let { p1: privateRow } = scenario.privatePlayerStats;
    const counts = { ...scenario.teamStats };
    await check(counts, publicRow, privateRow);
    await run("actor", "coach-2");
    counts.assists = 33;
    await run("seed", { teamStats: counts });
    const direct = storeFixture(scenario.game);
    const save = dbWriter("setCompletedGamePlayerStats", direct);
    let clock;
    for (const key of reverse ? [...keys].reverse() : keys) {
      expect(await run("release", [key, false])).toBe("committed");
      if (key.startsWith("Team")) {
        Object.assign(counts, teamPayloads[Number(key.at(-1))]);
        clock = (clock ?? 0) + 1;
      } else {
        await save("t", "g", "p", player);
        [publicRow, privateRow] = [direct.publicRef, direct.privateRef].map(ref => direct.rows.get(ref.path));
      }
      await check(counts, publicRow, privateRow, clock, "coach-2");
    }
    const logs = await readStore(page);
    expect(logs.setCompletedGameTeamStatsCalls).toEqual(teamPayloads.map(stats => ({
      teamId: "team-1", gameId: "game-1", actorUid: "coach-1", payload: { stats },
    })));
    expect(logs.setCompletedGamePlayerStatsCalls[0]).toEqual({
      teamId: "team-1", gameId: "game-1", actorUid: "coach-1", playerId: "p1", payload: player,
    });
    expect(logs.classicWrites).toEqual({ Team: ["hold", "reject"], Player: ["hold", "reject"] });

    const deletion = { ...player, stats: { pts: 22 } };
    await run("Player", [deletion, "Player:1"]);
    await run("Team", [{ stats: { turnovers: 21 } }, "Team:2"]);
    await run("actor", "");
    for (const key of reverse ? ["Player:1", "Team:2"] : ["Team:2", "Player:1"]) {
      const fail = key.startsWith(teamFails ? "Team" : "Player");
      expect(await run("release", [key, fail])).toBe(fail ? "Synthetic write rejected" : "committed");
      if (!fail && key.startsWith("Team")) { counts.turnovers = 21; clock++; }
      else if (!fail) { await save("t", "g", "p", deletion); publicRow = direct.rows.get(direct.publicRef.path); privateRow = undefined; }
      await check(counts, publicRow, privateRow, clock, "");
    }
    for (const [kind, payload] of [["Player", player], ["Team", { stats: { turnovers: 999 } }]]) {
      expect(await run(kind, [payload])).toBe("Synthetic write rejected");
      await check(counts, publicRow, privateRow, clock, "");
    }
    await page.reload();
    await check(counts, publicRow, privateRow, clock);
    await run("actor", "coach-3");
    if (teamFails) {
      expect(await run("Team", [{ stats: { turnovers: 22 } }])).toBe("committed");
      counts.turnovers = 22; clock++;
    } else {
      expect(await run("Player", [deletion])).toBe("committed");
      await save("t", "g", "p", deletion);
      publicRow = direct.rows.get(direct.publicRef.path); privateRow = undefined;
    }
    const callKey = teamFails ? "setCompletedGameTeamStatsCalls" : "setCompletedGamePlayerStatsCalls";
    expect((await readStore(page))[callKey].slice(-3).map(call => call.actorUid)).toEqual(["coach-2", "", "coach-3"]);
    await page.reload();
    await check(counts, publicRow, privateRow, clock);
  });
}

for (const target of ["reset", "game removed", "game replaced", "team replaced"]) {
  test(`classic held writes check the latest target: ${target}`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicWrites = { Team: ["hold"], Player: ["hold"] };
    const run = await openClassicWriterFixture(page, scenario);
    await run("Player", [{ expectedEpoch: "", stats: { pts: 21 } }, "Player:0"]);
    await run("Team", [{ stats: { turnovers: 11 } }, "Team:0"]);
    const game = target === "reset" ? { ...scenario.game, liveResetAt: 2000 }
      : target === "game removed" ? undefined
      : target === "game replaced" ? { id: "replacement" } : scenario.game;
    const team = target === "team replaced" ? { id: "replacement" } : scenario.team;
    await run("seed", { game: game ?? null, team });
    const reset = target === "reset";
    expect(await run("release", ["Player:0"])).toContain(reset ? "reset changed" : "target changed");
    expect(await run("release", ["Team:0"])).toContain(reset ? "committed" : "target changed");
    await page.reload();
    const persisted = await readStore(page);
    expect(persisted.game).toEqual(game ?? null);
    expect(persisted.team).toEqual(team);
    expect(persisted.aggregatedStats).toEqual(scenario.aggregatedStats);
    expect(persisted.privatePlayerStats).toEqual(scenario.privatePlayerStats);
    expect(persisted.teamStats).toEqual({ turnovers: reset ? 11 : 8 });
  });
}

for (const failEvents of [false, true]) {
  test(`Classic finish keeps a focused summary through ${failEvents ? "rejected" : "delayed"} events`, async ({ page }) => {
    const scenario = createScenario();
    Object.assign(scenario.game, { status: "scheduled", liveStatus: "live", homeScore: 11, awayScore: 6 });
    scenario.classicReads = { events: { hold: true } };
    scenario.periodEvents = [{ text: "Recorded play", type: "stat", timestamp: "2026-04-03T12:00:00Z" }];
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await installMocks(page, scenario);
    await page.goto("/game.html#teamId=team-1&gameId=game-1");
    await expect(page.locator("#report-freshness")).toHaveText("Checking game status…");
    await expect(page.getByRole("link", { name: "View Live" })).toHaveCount(0);
    await page.evaluate(game => window.__CLASSIC_REPORT_OBSERVER__.callback(game), { ...scenario.game, type: "game" });
    await expect(page.getByRole("link", { name: "View Live" })).toBeVisible();
    await page.locator("#summary-edit-btn").click();
    const draft = page.locator("#summary-textarea");
    await draft.fill("Draft must stay");
    await page.evaluate(game => {
      window.__STALE_REPORT_OBSERVER__ = window.__CLASSIC_REPORT_OBSERVER__;
      window.__CLASSIC_REPORT_OBSERVER__.callback(game);
    }, { ...scenario.game, status: " completed ", liveStatus: "live", homeScore: 23, awayScore: 17 });
    await expect(page.locator("#report-freshness")).toContainText("Final · Previous score shown");
    await expect.poll(() => page.evaluate(() => Boolean(window.__GAME_CLASSIC_RELEASE__.events))).toBe(true);
    await page.evaluate(({ failEvents, game }) => {
      window.__GAME_CLASSIC_RELEASE__.events(failEvents);
      window.__STALE_REPORT_OBSERVER__.callback(game);
    }, { failEvents, game: scenario.game });
    await expect(page.locator("#game-log")).toContainText(failEvents ? "Play-by-play unavailable." : "Recorded play");
    await expect(page.getByRole("link", { name: "View Live" })).toHaveCount(0);
    await expect(page.locator("#game-header .font-mono")).toHaveText(["11", "6"]);
    await expect(draft).toHaveValue("Draft must stay");
    await expect(draft).toBeFocused();
    const persisted = await readStore(page);
    expect(persisted.game).toEqual(scenario.game);
    expect(persisted.aggregatedStats).toEqual(scenario.aggregatedStats);
    expect(persisted.privatePlayerStats).toEqual(scenario.privatePlayerStats);
    expect(errors).toEqual([]);
  });
}

// Chromium's full headless mode supports the back-forward cache; the headless shell does not.
const historyTest = test.extend({
  channel: ["chromium", { scope: "worker" }],
  launchOptions: [{ ignoreDefaultArgs: ["--disable-back-forward-cache"] }, { scope: "worker" }],
});

historyTest.describe("Classic report history", () => {

  for (const mode of ["Final", "Final with revoked access", "Final after player read failure",
    "Final after team read failure", "Final with late initial reads", "live"]) {
    const live = mode === "live";
    const revoked = mode === "Final with revoked access";
    const late = mode === "Final with late initial reads";
    const failedSource = mode.includes("player read") ? "aggregatedStats"
      : mode.includes("team read") ? "teamStats" : null;
    historyTest(`Classic report restores ${mode} history and clears old highlights during a switch`, async ({ page }) => {
      const scenario = createScenario();
      const clipA = "https://media.example.com/rocket-play.mp4";
      const clipB = "https://media.example.com/tiger-play.mp4";
      scenario.game.highlightClips = [{ title: "Rocket play", videoUrl: clipA }];
      const second = {
        ...scenario.game,
        id: "game-2",
        opponent: "Tigers",
        status: live ? "scheduled" : "completed",
        liveStatus: live ? "live" : "completed",
        highlightClips: [{ title: "Tiger play", videoUrl: clipB }],
      };
      scenario.gamesById = { "game-2": second };
      scenario.heldGameId = second.id;
      await installMocks(page, scenario, { seedOnce: true, realAccess: true });
      await page.addInitScript(() => {
        window.__REPORT_RESTORES__ = 0;
        window.addEventListener("pageshow", event => {
          if (event.persisted) window.__REPORT_RESTORES__++;
        });
      });
      await page.route("**/report-history-away", route =>
        route.fulfill({ contentType: "text/html", body: "<h1>Another page</h1>" })
      );
      await page.goto(classicFinalUrl);
      const header = page.locator("#game-header");
      const highlights = page.locator("#highlights-section");
      const clipLinks = highlights.locator("a");
      await expect(header).toContainText("Rockets");
      await expect(highlights).toBeVisible();
      await expect(clipLinks).toHaveAttribute("href", clipA);
      await page.evaluate(() => { location.hash = "teamId=team-1&gameId=game-2"; });
      await expect.poll(() => page.evaluate(() => Boolean(window.__RELEASE_REPORT_GAME__))).toBe(true);
      await expect(header).toBeEmpty();
      await expect.soft(highlights).toBeHidden({ timeout: 1000 });
      await expect.soft(clipLinks).toHaveCount(0, { timeout: 1000 });
      if (failedSource || late) {
        await page.evaluate(({ storeKey, source, late }) => {
          const store = JSON.parse(localStorage.getItem(storeKey));
          store.classicReads = late
            ? { aggregatedStats: { hold: true }, teamStats: { hold: true } }
            : { [source]: { reject: true } };
          localStorage.setItem(storeKey, JSON.stringify(store));
        }, { storeKey: STORE_KEY, source: failedSource, late });
      }
      await page.evaluate(() => window.__RELEASE_REPORT_GAME__());
      await expect(header).toContainText("Tigers");
      if (live) {
        await page.evaluate(game => {
          window.__OLD_HISTORY_OBSERVER__ = window.__CLASSIC_REPORT_OBSERVER__;
          window.__OLD_HISTORY_OBSERVER__.callback(game);
        }, second);
        await expect(page.locator("#report-live-actions a")).toHaveCount(2);
      } else {
        await expect(highlights).toBeVisible();
        await expect(clipLinks).toHaveAttribute("href", clipB);
      }

      const draft = page.locator("#summary-textarea");
      if (!late && failedSource !== "aggregatedStats") {
        await page.locator("#summary-edit-btn").click();
        await draft.fill("Keep my Tigers draft");
      }
      const playerEditor = page.locator("#edit-stats-btn");
      const teamEditor = page.locator("#edit-team-stats-btn");
      if (!live) {
        if (late) {
          await expect.poll(() => page.evaluate(() => Object.keys(window.__GAME_CLASSIC_RELEASE__).sort()))
            .toEqual(["aggregatedStats", "teamStats"]);
          await expect(playerEditor).toBeHidden();
        } else if (failedSource === "aggregatedStats") {
          await expect(page.locator("#player-stats-status")).toContainText("Player stats unavailable");
          await expect(playerEditor).toBeHidden();
        } else {
          await playerEditor.click();
          await page.locator('[data-stat-field="pts"]').fill("999");
        }
        if (late || failedSource === "teamStats") {
          await expect(page.locator("#team-stats-section")).toBeHidden();
          await expect(teamEditor).toBeHidden();
        } else {
          await teamEditor.click();
          await page.locator('[data-team-stat-field="turnovers"]').fill("999");
        }
        await page.evaluate(storeKey => {
          const store = JSON.parse(localStorage.getItem(storeKey));
          delete store.heldGameId;
          localStorage.setItem(storeKey, JSON.stringify(store));
        }, STORE_KEY);
      }
      const readsBeforeBack = (await readStore(page)).getGameCalls.length;
      await page.evaluate(() => { location.href = "/report-history-away"; });
      await expect(page.getByRole("heading", { name: "Another page" })).toBeVisible();
      if (!live) {
        await page.evaluate(({ storeKey, revoked }) => {
          const store = JSON.parse(localStorage.getItem(storeKey));
          if (revoked) store.team.adminEmails = [];
          store.aggregatedStats.p1.stats.pts = 12;
          store.teamStats.turnovers = 9;
          store.privatePlayerStats.p1.stats.effort = 42;
          localStorage.setItem(storeKey, JSON.stringify(store));
        }, { storeKey: STORE_KEY, revoked });
      }
      await page.evaluate(() => history.back());
      await expect(header).toContainText("Tigers");
      expect(await page.evaluate(() => window.__REPORT_RESTORES__)).toBe(1);
      if (!late && failedSource !== "aggregatedStats") await expect(draft).toHaveValue("Keep my Tigers draft");
      await expect(page.locator("#report-live-actions a")).toHaveCount(0);
      if (revoked) {
        await expect.poll(async () => (await readStore(page)).classicReadCalls.filter(({ source }) => source === "delegated").length).toBe(1);
        await expect(playerEditor).toBeHidden();
        await expect(teamEditor).toBeHidden();
        expect((await readStore(page)).privatePlayerStatsReadCalls).toHaveLength(2);
      } else if (!live) {
        await expect(playerEditor).toBeVisible();
        await expect(teamEditor).toBeVisible();
        const publicPoints = page.locator("#stats-body tr").filter({ hasText: "Ava Cole" }).locator("td").nth(2);
        await expect(publicPoints).toHaveText("12");
        await expect(page.locator("#stats-body")).not.toContainText("42");
        await expect(page.locator("#team-stats-body")).toContainText("9");
        if (late) {
          await page.evaluate(async () => {
            window.__GAME_CLASSIC_RELEASE__.aggregatedStats();
            window.__GAME_CLASSIC_RELEASE__.teamStats();
            await new Promise(resolve => setTimeout(resolve, 0));
          });
          await expect(publicPoints).toHaveText("12");
          await expect(page.locator("#team-stats-body")).toContainText("9");
        }
        if (late || failedSource === "aggregatedStats") {
          const editSummary = page.locator("#summary-edit-btn");
          await expect(editSummary).toBeVisible();
          await editSummary.click();
          await expect(draft).toBeVisible();
          await draft.fill("Edit summary after returning");
          await page.locator("#summary-cancel-btn").click();
          await expect(draft).toBeHidden();
        }
        await expect(page.locator("#stats-editor-panel")).toBeHidden();
        await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
        await playerEditor.click();
        await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("12");
        await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("42");
        await teamEditor.click();
        await expect(page.locator('[data-team-stat-field="turnovers"]')).toHaveValue("9");
        await page.locator('[data-stat-field="pts"]').fill("14");
        await page.locator("#stats-save-btn").click();
        await page.locator('[data-team-stat-field="turnovers"]').fill("11");
        await page.locator("#team-stats-save-btn").click();
        await expect(page.locator("#stats-editor-panel")).toBeHidden();
        await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
        await expect(publicPoints).toHaveText("14");
        await expect(page.locator("#stats-body")).not.toContainText("42");
        await expect(page.locator("#team-stats-body")).toContainText("11");
        const saved = await readStore(page);
        expect(saved.setCompletedGamePlayerStatsCalls.map(({ gameId, payload }) => [gameId, payload.stats.pts])).toEqual([["game-2", 14]]);
        expect(saved.setCompletedGameTeamStatsCalls.map(({ gameId, payload }) => [gameId, payload.stats.turnovers])).toEqual([["game-2", 11]]);
      }
      const readsAfterRestore = readsBeforeBack + (live ? 0 : 1);
      expect((await readStore(page)).getGameCalls).toHaveLength(readsAfterRestore);

      await page.evaluate(() => history.back());
      await expect(header).toContainText("Rockets");
      await expect(clipLinks).toHaveAttribute("href", clipA);
      if (live) {
        await page.evaluate(game => {
          window.__OLD_HISTORY_OBSERVER__.callback(game);
          window.__OLD_HISTORY_OBSERVER__.onError({ code: "permission-denied" });
        }, second);
      }
      await expect(header).toContainText("Rockets");
      await expect(page.locator("#report-live-actions a")).toHaveCount(0);
      expect((await readStore(page)).getGameCalls).toHaveLength(readsAfterRestore + 1);
    });
  }
});

test("Badge Final preserves readable team totals but has no classic editor", async ({ page }) => {
  const scenario = createScenario();
  scenario.game.badgeScoreControl = true;
  await installMocks(page, scenario, { realAccess: true });
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  await expect(page.locator("#team-stats-body")).toContainText("8");
  await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/ })).toHaveCount(0);
  expect((await readStore(page)).privatePlayerStatsReadCalls ?? []).toEqual([]);
});

for (const [name, changes, expected] of [
  ["UID owner without profile", { team: { ownerId: "coach-1" }, profileError: true }, true],
  ["strict admin with a projected team", { profile: { isAdmin: true }, team: { isPublicProjection: true } }, true],
  ["strict admin with cached team evidence", { profile: { isAdmin: true }, receipts: { team: { metadata: { fromCache: true, hasPendingWrites: false } } } }, true],
  ["legacy alias with absent owner ID", { team: { ownerId: undefined, adminEmails: [], ownerEmail: "COACH@example.com" } }, true],
  ["legacy aliases with empty owner ID", { team: { ownerId: "", adminEmails: [], ownerEmail: "coach@example.com", ownerEmailLower: "COACH@example.com" } }, true],
  ["conflicting legacy aliases", { team: { ownerId: "", adminEmails: [], ownerEmail: "coach@example.com", ownerEmailLower: "other@example.com" } }, false],
  ["null canonical owner", { team: { ownerId: null, adminEmails: [], ownerEmail: "coach@example.com" } }, false],
  ["different canonical owner", { team: { ownerId: "another", adminEmails: [], ownerEmail: "coach@example.com" } }, false],
  ["extra whitespace", { team: { adminEmails: ["  coach@example.com "] } }, false],
  ["tab whitespace", { team: { adminEmails: ["\tcoach@example.com"] } }, false],
  ["nonboolean profile privilege", { team: { adminEmails: [] }, profile: { isAdmin: "true" } }, false],
  ["profile-only email", { user: { email: undefined }, profile: { email: "coach@example.com" } }, false],
  ["unverified email", { user: { emailVerified: false } }, false],
  ["stale strict admin", { team: { adminEmails: [] }, profile: { isAdmin: true }, receipts: { profile: { metadata: { fromCache: true, hasPendingWrites: false } } } }, false],
  ["wrong profile path", { team: { adminEmails: [] }, profile: { isAdmin: true }, receipts: { profile: { path: "users/another" } } }, false],
  ["mismatched team", { team: { id: "different-team" } }, false],
  ["mismatched game", { game: { id: "different-game" } }, false],
  ["missing game receipt", { receipts: { game: { omit: true } } }, false],
  ["wrong game receipt", { receipts: { game: { path: "sharedGames/game-1" } } }, false],
  ["pending game receipt", { receipts: { game: { metadata: { fromCache: false, hasPendingWrites: true } } } }, false],
  ["flagless game receipt", { receipts: { game: { metadata: {} } } }, false],
  ["cached game receipt", { receipts: { game: { metadata: { fromCache: true, hasPendingWrites: false } } } }, false],
  ["pending team receipt", { receipts: { team: { metadata: { fromCache: false, hasPendingWrites: true } } } }, false],
  ["non-Final canonical report", { game: { status: "scheduled", liveStatus: "scheduled" } }, false],
  ...["Coach@Example.com", "coach@example.com"].flatMap(email =>
    ["", " "].flatMap(before => ["", " "].map(after =>
      [`verified exact email form [${before}${email}${after}]`, {
        user: { email: "Coach@Example.com" }, team: { adminEmails: [`${before}${email}${after}`] }
      }, true])))
]) {
  test(`classic manager evidence: ${name}`, async ({ page }) => {
    const scenario = createScenario();
    scenario.team = { ...scenario.team, ...changes.team };
    scenario.game = { ...scenario.game, ...changes.game };
    scenario.profiles["coach-1"] = changes.profile;
    scenario.receipts = changes.receipts;
    if (changes.profileError) scenario.classicReads = { profileReceipt: { reject: true } };
    const user = { uid: "coach-1", email: "coach@example.com", emailVerified: true, ...changes.user };
    await installMocks(page, scenario, { realAccess: true, initialAuthUser: user });
    await page.goto(classicFinalUrl);
    await expect(page.locator("#stats-body tr").first()).toContainText("10");
    await expect.poll(async () => (await readStore(page)).classicReadCalls?.some(({ source }) =>
      source === "statTrackerConfigs")).toBe(true);
    const editors = page.getByRole("button", { name: /^Edit (Team )?Stats$/ });
    await expect(editors).toHaveCount(expected ? 2 : 0);
    if (expected) {
      await page.locator("#edit-stats-btn").click();
      await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("7");
    } else {
      expect((await readStore(page)).privatePlayerStatsReadCalls ?? []).toEqual([]);
      expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toEqual([]);
    }
    await expect(page.locator("#stats-header-row")).not.toContainText("EFFORT");
  });
}

for (const change of ["raw sign-out", "live UID before callback", "URL only"]) {
  test(`classic open editors retire before stale dispatch: ${change}`, async ({ page }) => {
    const scenario = createScenario();
    await installMocks(page, scenario, { controllableAuth: true, realAccess: true, seedOnce: true });
    await page.goto(classicFinalUrl);
    await page.locator("#edit-stats-btn").click();
    await page.locator("#edit-team-stats-btn").click();
    await page.locator('[data-stat-field="pts"]').fill("31");
    await page.locator('[data-team-stat-field="turnovers"]').fill("17");
    await page.evaluate((change) => {
      const buttons = ["stats-save-next-btn", "team-stats-save-btn", "stats-save-btn", "stats-save-prev-btn"]
        .map(id => document.getElementById(id));
      if (change === "URL only") history.pushState({}, "", "#teamId=team-1&gameId=game-2");
      if (change === "raw sign-out") window.__GAME_RAW_AUTH__(null);
      if (change === "live UID before callback") window.__GAME_LIVE_USER__ = { uid: "another" };
      for (const button of buttons) button.dispatchEvent(new MouseEvent("click"));
      // Restoring the original URL or raw login without a report load cannot reuse a retired scope.
      if (change === "URL only") history.replaceState({}, "", "#teamId=team-1&gameId=game-1");
      window.__GAME_RAW_AUTH__({ uid: "coach-1", email: "coach@example.com", emailVerified: true });
    }, change);
    await expect(page.locator("#stats-editor-fields")).toBeEmpty();
    await expect(page.locator("#team-stats-editor-fields")).toBeEmpty();
    await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/ })).toHaveCount(0);
    expect(await page.evaluate(() => window.__GAME_RAW_AUTH_LISTENERS__.size)).toBe(0);
    const store = await readStore(page);
    expect(store.setCompletedGamePlayerStatsCalls).toEqual([]);
    expect(store.setCompletedGameTeamStatsCalls ?? []).toEqual([]);
    expect(store.aggregatedStats.p1.stats.pts).toBe(10);
    expect(store.teamStats.turnovers).toBe(8);
    if (change === "raw sign-out") {
      await page.evaluate(() => { window.__GAME_AUTH_CALLBACK__(null); });
      await expect(page.locator("#stats-body tr").first()).toContainText("10");
      await page.evaluate(() => window.__GAME_AUTH_CALLBACK__({ uid: "coach-1", email: "coach@example.com", emailVerified: true }));
    } else {
      await page.reload();
    }
    await page.locator("#edit-stats-btn").click();
    await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("10");
    await page.locator('[data-stat-field="pts"]').fill("13");
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-body tr").first()).toContainText("13");
  });
}

for (const [kind, action, fail] of [
  ["Player", "next", false], ["Player", "previous", false],
  ["Player", "close", false], ["Player", "next", true],
  ["Team", "close", false], ["Team", "close", true],
]) {
  test(`classic ${kind} ${action} ${fail ? "rejection" : "success"} keeps focus in the other editor`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicWrites = { [kind]: ["hold"] };
    await installMocks(page, scenario, { seedOnce: true, realAccess: true });
    await page.goto(classicFinalUrl);
    const player = kind === "Player";
    const prefix = player ? "stats" : "team-stats";
    const otherPrefix = player ? "team-stats" : "stats";
    const suffix = action === "close" ? "" : `-${action === "previous" ? "prev" : "next"}`;
    await page.locator(`#edit-${prefix}-btn`).click();
    if (action === "previous") await page.locator("#stats-next-btn").click();
    await page.locator(`#${prefix}-save${suffix}-btn`).click();
    const status = page.locator(`#${prefix}-editor-status`);
    await expect(status).toContainText("Saving");
    await page.locator(`#edit-${otherPrefix}-btn`).click();
    const field = page.locator(player ? '[data-team-stat-field="turnovers"]' : '[data-stat-field="pts"]');
    await field.fill("");
    await page.keyboard.type("1");
    await expect(field).toHaveValue("1");
    await page.evaluate(({ kind, fail }) => window.__GAME_CLASSIC_WRITE_RELEASE__[kind + ":0"](fail), { kind, fail });
    if (fail) {
      await expect(status).toHaveText("Error: Synthetic write rejected");
      await expect(page.locator(`#${prefix}-save-btn`)).toBeEnabled();
    } else if (suffix) {
      await expect(status).toHaveText("Saved.");
      await expect(page.locator("#stats-editor-player-meta")).toContainText(action === "previous" ? "Player 1 of 2" : "Player 2 of 2");
    } else {
      await expect(page.locator(`#${prefix}-editor-panel`)).toBeHidden();
    }
    await page.keyboard.type("2");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("12");
    await page.locator(`#${otherPrefix}-save-btn`).click();
    await expect(page.locator(`#${otherPrefix}-editor-panel`)).toBeHidden();
    const store = await readStore(page);
    expect(player ? store.teamStats.turnovers : store.aggregatedStats.p1.stats.pts).toBe(12);
  });
}

for (const width of [390, 1280]) {
  test(`classic keyboard, retry and pending panels at ${width}px`, async ({ page }) => {
    const scenario = createScenario();
    scenario.config.statDefinitions[0].label = "Points from all eligible recorded attempts over the entire completed game";
    scenario.classicWrites = { Player: ["hold"], Team: ["hold"] };
    await page.setViewportSize({ width, height: 850 });
    await installMocks(page, scenario, { seedOnce: true, realAccess: true });
    await page.goto(classicFinalUrl);
    const playerTrigger = page.locator("#edit-stats-btn");
    await expect(playerTrigger).toBeVisible();
    await playerTrigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#stats-dnp-toggle")).toBeFocused();
    await expect(page.locator("#stats-save-prev-btn")).toBeDisabled();
    for (const [button, position] of [["next", 2], ["prev", 1]]) {
      const arrow = page.locator(`#stats-${button}-btn`);
      await arrow.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#stats-editor-player-meta")).toContainText(`Player ${position} of 2`);
      await expect(arrow).toBeDisabled();
      await expect(page.locator("#stats-dnp-toggle")).toBeFocused();
    }
    await page.locator('[data-stat-field="pts"]').fill("15");
    await page.locator("#stats-save-next-btn").click();
    await expect(page.locator("#stats-editor-status")).toHaveText("Saving stats…");
    await expect(page.locator('[data-stat-field="pts"]')).toBeDisabled();
    await page.locator("#edit-team-stats-btn").click();
    await expect(page.locator('[data-team-stat-field="turnovers"]')).toBeFocused();
    await page.locator('[data-team-stat-field="turnovers"]').fill("14");
    await page.locator("#team-stats-save-btn").click();
    await expect(page.locator("#team-stats-editor-status")).toHaveText("Saving team stats…");
    expect(await page.evaluate(() => Object.keys(window.__GAME_CLASSIC_WRITE_RELEASE__))).toEqual(["Player:0", "Team:0"]);
    await page.evaluate(width => {
      for (const id of ["stats-save-next-btn", "team-stats-save-btn", "stats-dnp-toggle"]) {
        document.getElementById(id).dispatchEvent(new MouseEvent("click"));
      }
      const releases = window.__GAME_CLASSIC_WRITE_RELEASE__;
      releases[width === 390 ? "Player:0" : "Team:0"](true);
      releases[width === 390 ? "Team:0" : "Player:0"](true);
    }, width);
    await expect(page.locator("#stats-editor-status")).toHaveText("Error: Synthetic write rejected");
    await expect(page.locator("#team-stats-editor-status")).toHaveText("Error: Synthetic write rejected");
    await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("15");
    await expect(page.locator('[data-team-stat-field="turnovers"]')).toHaveValue("14");
    expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toHaveLength(1);
    expect((await readStore(page)).setCompletedGameTeamStatsCalls).toHaveLength(1);
    await page.locator("#team-stats-save-btn").click();
    await expect(page.locator("#edit-team-stats-btn")).toBeFocused();
    await page.locator("#stats-save-next-btn").click();
    await expect(page.locator("#stats-editor-status")).toHaveText("Saved.");
    await expect(page.locator("#stats-dnp-toggle")).toBeFocused();
    await expect(page.locator("#stats-save-next-btn")).toBeDisabled();
    await page.locator('[data-stat-field="pts"]').fill("16");
    await page.locator("#stats-save-prev-btn").click();
    await expect(page.locator("#stats-editor-status")).toHaveText("Saved.");
    await page.locator('[data-stat-field="pts"]').fill("98");
    await page.locator("#stats-cancel-btn").click();
    await expect(playerTrigger).toBeFocused();
    await page.reload();
    await playerTrigger.click();
    await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("15");
    await page.locator("#stats-next-btn").click();
    await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("16");
    await page.locator("#edit-team-stats-btn").click();
    await expect(page.locator('[data-team-stat-field="turnovers"]')).toHaveValue("14");
  });
}

for (const mode of ["strict server admin", "old full", "false", "nonboolean", "wrong team",
  "wrong marker", "not full", "team only", "rejected", "limited direct", "stale game"]) {
  test(`classic delegated adapter: ${mode}`, async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    const scenario = createScenario();
    scenario.classicReads = { profileReceipt: { reject: true } };
    if (mode === "old full") scenario.game.replayVideo = {
      provider: "youtube", videoId: "0IuY8Oryi1k", status: "ready",
      embedUrl: "https://www.youtube.com/embed/0IuY8Oryi1k",
      publicUrl: "https://www.youtube.com/watch?v=0IuY8Oryi1k",
    };
    if (mode === "stale game") scenario.receipts = { game: { metadata: { fromCache: true, hasPendingWrites: false } } };
    // QA can point this at the exact deployed Functions source; normal PR CI
    // exercises the same registered handler factory from its checkout.
    const { createDelegatedTeamContextHandler } = createRequire(import.meta.url)(
      process.env.ALLPLAYS_DEPLOYED_DELEGATED_HANDLER || "../../functions/delegated-team-context-core.cjs"
    );
    const handler = createDelegatedTeamContextHandler({
      loadTeam: async () => scenario.team,
      loadUser: async () => ({ isAdmin: true }),
      loadGame: async () => scenario.game,
      loadRsvp: async () => null,
      makeError: (code, message) => Object.assign(new Error(message), { code }),
    });
    const calls = [];
    await installMocks(page, scenario, {
      directAccess: mode === "limited direct",
      accessLevel: mode === "limited direct" ? "limited" : "full",
      seedOnce: true,
      callDelegatedContext: async (payload) => {
        calls.push(payload);
        if (mode === "rejected") throw new Error("Synthetic delegated read unavailable");
        const result = await handler(mode === "team only" ? { teamId: payload.teamId } : payload, {
          auth: { uid: "coach-1", token: { email_verified: false } }
        });
        const { item } = result;
        if (mode !== "team only") expect(item.delegatedAccess.classicStatsManager).toBe(true);
        if (mode === "old full") delete item.delegatedAccess.classicStatsManager;
        if (mode === "false") item.delegatedAccess.classicStatsManager = false;
        if (mode === "nonboolean") item.delegatedAccess.classicStatsManager = "true";
        if (mode === "wrong team") item.id = "another";
        if (mode === "wrong marker") item.isDelegatedTeamContext = "true";
        if (mode === "not full") item.delegatedAccess.full = false;
        return JSON.stringify(result);
      },
    });
    await page.goto(classicFinalUrl);
    expect(pageErrors).toEqual([]);
    await expect(page.locator("#stats-body tr").first()).toContainText("10");
    expect(calls).toEqual(mode === "limited direct" ? [] : [{ teamId: "team-1", gameId: "game-1" }]);
    const eligible = mode === "strict server admin";
    await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/ })).toHaveCount(eligible ? 2 : 0);
    if (!eligible) {
      await expect(page.locator("#stats-editor-fields")).toBeEmpty();
      expect((await readStore(page)).privatePlayerStatsReadCalls ?? []).toEqual([]);
      if (mode === "old full") {
        await expect(page.locator("#team-stats-body")).toContainText("8");
        await expect(page.locator("#replay-video-admin")).toBeVisible();
        page.on("dialog", dialog => dialog.accept());
        await page.locator("#replay-video-remove").click();
        await expect(page.locator("#replay-video-status")).toContainText("Replay removed");
      }
      return;
    }
    await page.locator("#edit-stats-btn").click();
    await page.locator('[data-stat-field="pts"]').fill("19");
    await page.locator('[data-stat-field="effort"]').fill("22");
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-body tr").first()).toContainText("19");
    await page.locator("#edit-team-stats-btn").click();
    await page.locator('[data-team-stat-field="turnovers"]').fill("6");
    await page.locator("#team-stats-save-btn").click();
    await expect(page.locator("#team-stats-body")).toContainText("6");
    await page.reload();
    await page.locator("#edit-stats-btn").click();
    await expect(page.locator('[data-stat-field="pts"]')).toHaveValue("19");
    await expect(page.locator('[data-stat-field="effort"]')).toHaveValue("22");
    await page.locator("#edit-team-stats-btn").click();
    await expect(page.locator('[data-team-stat-field="turnovers"]')).toHaveValue("6");
  });
}

for (const [source, fail] of ["teamReceipt", "gameReceipt", "profileReceipt", "delegated", "unread"].flatMap(
  source => [false, true].map(fail => [source, fail])
)) {
  test(`classic authority ignores a held ${source} ${fail ? "rejection" : "result"} after replacement`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicReads = { [source]: { hold: true } };
    if (source === "delegated") {
      scenario.team.adminEmails = [];
      scenario.delegatedTeam = {
        id: scenario.team.id, isDelegatedTeamContext: true, delegatedAccess: { full: true, classicStatsManager: true },
      };
    }
    await installMocks(page, scenario, { controllableAuth: true, realAccess: true });
    await page.goto(classicFinalUrl);
    await page.waitForFunction(source => !!window.__GAME_CLASSIC_RELEASE__[source], source);
    expect(await page.evaluate(() => window.__GAME_RAW_AUTH_LISTENERS__.size)).toBe(1);
    await page.evaluate(({ key, source, fail }) => {
      const store = JSON.parse(localStorage.getItem(key));
      if (source === "delegated") store.delegatedTeam = { id: "team-1", isDelegatedTeamContext: true, delegatedAccess: { full: false } };
      localStorage.setItem(key, JSON.stringify(store));
      // Retire before enrichment reports the replacement. In one order the old
      // response settles in that gap; in the other it settles after the new report.
      window.__GAME_RAW_AUTH__({ uid: "new-viewer" });
      if (!fail) window.__GAME_CLASSIC_RELEASE__[source](false);
      window.__GAME_AUTH_CALLBACK__({ uid: "new-viewer" });
    }, { key: STORE_KEY, source, fail });
    await expect(page.locator("#stats-body tr").first()).toContainText("10");
    if (fail) await page.evaluate(source => window.__GAME_CLASSIC_RELEASE__[source](true), source);
    await expect(page.getByRole("button", { name: /^Edit (Team )?Stats$/ })).toHaveCount(0);
    expect((await readStore(page)).privatePlayerStatsReadCalls ?? []).toEqual([]);
    expect(await page.evaluate(() => window.__GAME_RAW_AUTH_LISTENERS__.size)).toBe(1);
  });
}

for (const [kind, fail] of [["Player", false], ["Player", true], ["Team", false], ["Team", true]]) {
  test(`classic stale ${kind} ${fail ? "rejection" : "success"} leaves a busy replacement draft alone`, async ({ page }) => {
    const scenario = createScenario();
    scenario.classicWrites = { [kind]: ["hold", "hold"] };
    await installMocks(page, scenario, { controllableAuth: true, realAccess: true, seedOnce: true });
    await page.goto(classicFinalUrl);
    const prefix = kind === "Player" ? "stats" : "team-stats";
    const edit = page.locator(`#edit-${prefix}-btn`);
    const save = page.locator(`#${prefix}-save-btn`);
    const status = page.locator(`#${prefix}-editor-status`);
    const field = page.locator(kind === "Player" ? '[data-stat-field="pts"]' : '[data-team-stat-field="turnovers"]');
    await edit.click();
    await field.fill("14");
    await (kind === "Player" ? page.locator("#stats-save-next-btn") : save).click();
    await page.waitForFunction(id => !!window.__GAME_CLASSIC_WRITE_RELEASE__[id], kind + ":0");
    await page.evaluate(() => window.__GAME_AUTH_CALLBACK__({ uid: "coach-2" }));
    await edit.click();
    await field.fill("25");
    await save.click();
    await page.waitForFunction(id => !!window.__GAME_CLASSIC_WRITE_RELEASE__[id], kind + ":1");
    await page.evaluate(({ kind, fail }) => window.__GAME_CLASSIC_WRITE_RELEASE__[kind + ":0"](fail), { kind, fail });
    await expect(status).toHaveText(kind === "Player" ? "Saving stats…" : "Saving team stats…");
    await expect(field).toHaveValue("25");
    await expect(save).toBeDisabled();
    await page.evaluate(kind => window.__GAME_CLASSIC_WRITE_RELEASE__[kind + ":1"](), kind);
    await expect(edit).toBeFocused();
    await edit.click();
    await expect(field).toHaveValue("25");
    const store = await readStore(page);
    expect(store[`setCompletedGame${kind}StatsCalls`].map(({ actorUid }) => actorUid)).toEqual(["coach-1", "coach-2"]);
    expect(kind === "Player" ? store.aggregatedStats.p1.stats.pts : store.teamStats.turnovers).toBe(25);
  });
}

test("classic offline corrections keep both drafts and retry after reconnect", async ({ page, context }) => {
  await installMocks(page, createScenario(), { realAccess: true, seedOnce: true });
  await page.goto(classicFinalUrl);
  await page.locator("#edit-stats-btn").click();
  await page.locator("#edit-team-stats-btn").click();
  const player = page.locator('[data-stat-field="pts"]');
  const team = page.locator('[data-team-stat-field="turnovers"]');
  await player.fill("17");
  await team.fill("15");
  await context.setOffline(true);
  await page.locator("#stats-save-btn").click();
  await page.locator("#team-stats-save-btn").click();
  await expect(page.locator("#stats-editor-status")).toHaveText("Error: Synthetic offline write unavailable");
  await expect(page.locator("#team-stats-editor-status")).toHaveText("Error: Synthetic offline write unavailable");
  expect((await readStore(page)).aggregatedStats.p1.stats.pts).toBe(10);
  expect((await readStore(page)).teamStats.turnovers).toBe(8);
  await expect(player).toHaveValue("17");
  await expect(team).toHaveValue("15");
  await context.setOffline(false);
  await page.locator("#stats-save-btn").click();
  await page.locator("#team-stats-save-btn").click();
  await page.reload();
  await page.locator("#edit-stats-btn").click();
  await page.locator("#edit-team-stats-btn").click();
  await expect(player).toHaveValue("17");
  await expect(team).toHaveValue("15");
});

for (const reverse of [false, true]) {
  test(`Classic exact saved counts survive both panels and reload (reverse=${reverse})`, async ({ page }) => {
    await page.setViewportSize({ width: reverse ? 390 : 1280, height: 850 });
    const scenario = createScenario();
    const [visible, hidden] = reverse ? ["qa__touch", "qa_touch"] : ["qa_touch", "qa__touch"];
    scenario.config.columns = ["PTS", visible];
    scenario.config.statDefinitions = [{ id: hidden, visibility: "private", scope: "player" }];
    scenario.privatePlayerStats = { p1: { stats: { [hidden]: 77 } } };
    const stats = { pts: 12, [visible]: 4, retired_count: 17, fouls: 0 };
    scenario.aggregatedStats.p1.stats = { ...stats };
    const team = { turnovers: 3, team_touch: 8, team__touch: 9 };
    scenario.teamStats = { ...team };
    await installMocks(page, scenario, { seedOnce: true });
    await page.goto(classicFinalUrl);
    const cell = page.locator("#stats-body tr").first().locator("td");
    for (const i of reverse ? [1, 0] : [0, 1]) {
      await page.locator("#edit-stats-btn").click();
      await expect(page.locator('[data-stat-field="retired_count"]')).toHaveCount(0);
      await expect(page.locator(`[data-stat-field="${hidden}"]`)).toHaveValue("77");
      const key = i ? visible : "pts";
      stats[key] = i ? 6 : 13;
      await page.locator(`[data-stat-field="${key}"]`).fill(String(stats[key]));
      await page.locator("#stats-save-btn").click();
      await expect(cell.nth(2)).toHaveText(String(stats.pts));
      await expect(cell.nth(3)).toHaveText(String(stats[visible]));
      await expect(page.locator("#stats-body")).not.toContainText("77");
      await page.locator("#edit-team-stats-btn").click();
      const field = i ? "team_touch" : "turnovers";
      team[field] = i ? 10 : 5;
      await page.locator(`[data-team-stat-field="${field}"]`).fill(String(team[field]));
      await page.locator("#team-stats-save-btn").click();
      await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
      const store = await readStore(page);
      expect(store.aggregatedStats.p1.stats).toEqual(stats);
      expect(store.privatePlayerStats.p1.stats).toEqual({ [hidden]: 77 });
      expect(store.teamStats).toEqual(team);
    }
    await page.reload();
    await expect(cell.nth(3)).toHaveText("6");
    await page.locator("#edit-team-stats-btn").click();
    await expect(page.locator('[data-team-stat-field="team_touch"]')).toHaveValue("10");
    await page.locator("#edit-stats-btn").click();
    await page.locator("#stats-dnp-toggle").check();
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-editor-panel")).toBeHidden();
    const store = await readStore(page);
    expect(store.aggregatedStats.p1.stats).toEqual({ pts: 0, [visible]: 0, retired_count: 17, fouls: 0 });
    expect(store.privatePlayerStats.p1.stats).toEqual({ [hidden]: 0 });
  });
}

test("Classic blocked row and empty-key team retain warnings without disabling neighbours", async ({ page }) => {
  const scenario = createScenario();
  scenario.players.push({ id: "p3", name: "Player 3", number: "3" });
  scenario.privatePlayerStats.p2.stats.unknown = 9876;
  scenario.teamStats = { "": 7 };
  scenario.config.statDefinitions = scenario.config.statDefinitions.filter(d => d.scope !== "team");
  await installMocks(page, scenario);
  await page.goto(classicFinalUrl);
  await page.locator("#edit-team-stats-btn").click();
  await expect(page.locator("#team-stats-editor-status")).toContainText("Cannot verify");
  await page.locator("#team-stats-save-btn").dispatchEvent("click");
  await page.locator("#team-stats-cancel-btn").click();
  await page.locator("#edit-stats-btn").click();
  await page.locator("#stats-save-next-btn").click();
  await expect(page.locator("#stats-editor-status")).toContainText("Cannot verify");
  await expect(page.locator("#stats-editor-fields")).toBeEmpty();
  for (const id of ["dnp-toggle", "save-btn", "save-next-btn", "save-prev-btn"]) {
    const control = page.locator("#stats-" + id);
    await expect(control).toBeDisabled();
    await control.dispatchEvent(id === "dnp-toggle" ? "change" : "click");
  }
  await expect(page.locator("#stats-editor-status")).toContainText("Cannot verify");
  await expect(page.locator("body")).not.toContainText("9876");
  await page.locator("#stats-next-btn").click();
  await expect(page.locator("#stats-next-btn")).toBeDisabled();
  await expect(page.locator("#stats-editor-status")).toBeEmpty();
  await page.locator("#stats-save-btn").click();
  await expect(page.locator("#stats-editor-panel")).toBeHidden();
  const store = await readStore(page);
  expect(store.setCompletedGamePlayerStatsCalls).toHaveLength(2);
  expect(store.setCompletedGameTeamStatsCalls ?? []).toHaveLength(0);
});

async function reviewFixture(page, scenario = createScenario(), options = {}) {
  await installMocks(page, scenario, { seedOnce: true, ...options });
  await page.route(/\/js\/launch-features\.js\?v=\d+$/, route => route.fulfill({
    contentType: "application/javascript", body: "export const FINAL_GAME_CORRECTIONS_ENABLED = true",
  }));
  await page.addInitScript(() => {
    window.restores = 0;
    window.addEventListener("pageshow", event => { if (event.persisted) window.restores++; });
    window.calls = [];
    window.watches = new Map();
    window.reply = {
      revision: "opaque", expiresAt: Date.now() + 600000, scoreEditable: true,
      teamScoreField: "awayScore", opponentScoreField: "homeScore", scoreOrientation: null,
      homeScore: 0, awayScore: Number.MAX_SAFE_INTEGER,
      players: ["p1", "p2", "<new>"].map(playerId => ({
        playerId, stats: { team_touch: 0, teamtouch: 1 }, didNotPlay: false, timeMs: 4321,
      })),
      teamStats: { "deflections!": 7 },
    };
  });
  await page.route("**/js/vendor/firebase-auth.js", route => route.fulfill({
    contentType: "application/javascript",
    body: `export function onIdTokenChanged(auth, next) {
      window.changeToken = () => next(auth.currentUser);
      window.changeToken();
      return () => { delete window.changeToken; };
    }`,
  }));
  await page.route("**/js/vendor/firebase-firestore.js", route => route.fulfill({
    contentType: "application/javascript",
    body: `
      export { doc, collection, query, orderBy, waitForPendingWrites, getDocsFromServer } from './firebase-firestore.js?correction';
      import { getDocFromServer as correctionRead } from './firebase-firestore.js?correction';
      function snapshot(ref, metadata = {fromCache:false,hasPendingWrites:false}) {
        const store = JSON.parse(localStorage.getItem('${STORE_KEY}'));
        return { ref, metadata, exists: () => true, data: () => ref.path.includes('/games/') ? store.game : store.team };
      }
      export function onSnapshot(ref, options, next, error) {
        if (!options.includeMetadataChanges) throw Error();
        const emit = metadata => metadata === 'error' ? error() : next(snapshot(ref,metadata));
        window.watches.set(ref.path, emit);
        emit({fromCache:true,hasPendingWrites:false});
        if (!window.stall?.includes(ref.path)) emit();
        return () => window.watches.delete(ref.path);
      }
      export async function getDocFromServer(ref) {
        if (ref.path.includes('/statTrackerConfigs/')) return correctionRead(ref);
        if (window.holdRead === ref.path) await new Promise(resolve => window.resumeRead = resolve);
        return correctionRead(ref);
      }`,
  }));
  await page.goto("/game.html#teamId=team-1&gameId=game-1");
  return {
    trigger: page.getByText("Reopen for correction", { exact: true }),
    dialog: page.locator("dialog[open]"),
    confirm: page.getByRole("button", { name: "Reopen", exact: true }),
  };
}

for (const width of [320, 360, 1280]) {
  test("Private review keyboard, discard, expiry and errors at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    const scenario = createScenario();
    for (const player of scenario.players) player.name = "Label".repeat(32);
    const { trigger, dialog, confirm } = await reviewFixture(page, scenario);
    await trigger.click();
    const cancel = dialog.getByText("Cancel");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => window.calls)).toEqual([]);
    await trigger.click();
    await confirm.evaluate(button => { button.click(); button.click(); });
    await expect(dialog.getByText("Discard")).toBeFocused();
    await expect(dialog).toContainText("Team: 9007199254740991");
    await expect(dialog).toContainText("Opponent: 0");
    await expect(dialog).toContainText("· p1");
    await expect(dialog).toContainText("· p2");
    await expect(dialog).toContainText("<new>");
    await expect(dialog.locator("input,textarea,select,new")).toHaveCount(0);
    await expect(dialog).not.toContainText("4321");
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => window.calls)).toEqual([{teamId:"team-1",gameId:"game-1"}]);
    await dialog.getByText("Discard").click();
    await page.evaluate(() => Object.assign(window.reply, {
      scoreEditable:false, teamScoreField:null, opponentScoreField:null, teamStats:{"count!":19},
    }));
    await trigger.click();
    await confirm.press("Enter");
    await expect(dialog).toContainText("Scores cannot be changed here.");
    await expect(dialog).toContainText("count!: 19");
    await expect(dialog).not.toContainText("9007199254740991");
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => window.reply.expiresAt;
      document.dispatchEvent(new Event("visibilitychange"));
      Date.now = now;
    });
    await expect(dialog).toContainText("Review expired");
    await expect(dialog).not.toContainText("count!: 19");
    await dialog.getByText("Discard").click();
    await page.evaluate(() => { window.reply.players[2].stats = {time:2}; });
    await trigger.click();
    await confirm.click();
    await expect(dialog).toContainText("Could not open");
    await expect(dialog).not.toContainText("count!: 19");
    await trigger.evaluate(node => node.remove());
    await page.keyboard.press("Escape");
    await expect(page.locator("#report-freshness")).toBeFocused();
  });
}

historyTest("Private review retires through Back twice without replacing Classic editors", async ({ page }) => {
  await page.route("**/away", route => route.fulfill({contentType:"text/html",body:"<h1>Schedule</h1>"}));
  const { trigger, dialog, confirm } = await reviewFixture(page);
  for (let i = 1; i <= 2; i++) {
    await trigger.click();
    await confirm.click();
    await expect(dialog).toContainText("team_touch: 0");
    await page.evaluate(() => location.assign("/away"));
    await expect(page.getByText("Schedule")).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(trigger).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#edit-stats-btn")).toBeVisible();
    await expect(page.locator("#edit-team-stats-btn")).toBeVisible();
    expect(await page.evaluate(() => [window.restores, window.watches.size, window.calls.length])).toEqual([i,2,i]);
  }
});

for (const path of ["teams/team-1", "teams/team-1/games/game-1"]) {
  test("Private review waits for fresh " + path + " independently of legacy saves", async ({ page }) => {
    await page.addInitScript(path => { window.stall = [path]; }, path);
    const { trigger, dialog, confirm } = await reviewFixture(page);
    const points = page.locator('[data-stat-field="pts"]');
    const turnovers = page.locator('[data-team-stat-field="turnovers"]');
    await page.locator("#edit-stats-btn").click();
    await points.fill("17");
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-editor-panel")).toBeHidden();
    await page.locator("#edit-team-stats-btn").click();
    await turnovers.fill("9");
    await page.locator("#team-stats-save-btn").click();
    await expect(page.locator("#team-stats-editor-panel")).toBeHidden();
    await expect(trigger).toHaveCount(0);
    await page.reload();
    await page.locator("#edit-stats-btn").click();
    await expect(points).toHaveValue("17");
    await page.locator("#stats-cancel-btn").click();
    await page.locator("#edit-team-stats-btn").click();
    await expect(turnovers).toHaveValue("9");
    await page.locator("#team-stats-cancel-btn").click();
    expect((await readStore(page)).privatePlayerStats.p1.stats.effort).toBe(7);
    for (const loss of ["error", { fromCache:true, hasPendingWrites:false }, { fromCache:false, hasPendingWrites:true }]) {
      await expect.poll(() => page.evaluate(() => window.watches.size)).toBe(2);
      await expect(trigger).toHaveCount(0);
      await page.evaluate(path => window.watches.get(path)(), path);
      await trigger.click();
      await confirm.click();
      await expect(dialog).toContainText("teamtouch: 1");
      await page.evaluate(({path,loss}) => window.watches.get(path)(loss), {path,loss});
      await expect(trigger).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
      await expect(page.locator("#edit-stats-btn")).toBeVisible();
      await expect(page.locator("#edit-team-stats-btn")).toBeVisible();
      expect(await page.evaluate(() => window.watches.size)).toBe(0);
      if (loss.hasPendingWrites !== true) await page.reload();
    }
  });
}

for (const hold of ["begin", "teams/team-1", "teams/team-1/games/game-1"]) {
  test("Private review cancels held " + hold + " and ignores late replies", async ({ page }) => {
    const { trigger, dialog, confirm } = await reviewFixture(page);
    for (const reject of [false,true]) {
      await trigger.click();
      await page.evaluate(hold => {
        window.hold = hold === "begin";
        window.holdRead = hold;
        window.reply.teamStats = { stale: 1 };
      }, hold);
      await confirm.click();
      await expect(dialog).toContainText("Checking result");
      await expect.poll(() => page.evaluate(() => !!(window.release || window.resumeRead))).toBe(true);
      await dialog.getByText("Cancel").click();
      await page.evaluate(() => {
        window.hold = window.holdRead = false;
        window.reply.teamStats = { current: 2 };
      });
      await trigger.click();
      await confirm.click();
      await expect(dialog).toContainText("current: 2");
      await page.evaluate(reject => {
        (window.release || window.resumeRead)(reject);
        delete window.release;
        delete window.resumeRead;
      }, reject);
      await expect(dialog).toContainText("current: 2");
      await expect(dialog).not.toContainText("stale: 1");
      await dialog.getByText("Discard").click();
    }
    expect(await page.evaluate(() => window.calls.length)).toBe(hold === "begin" ? 4 : 2);
    await trigger.click();
    await confirm.click();
    await expect(dialog).toContainText("current: 2");
    await page.evaluate(() => window.changeToken());
    await expect(dialog).toContainText("current: 2");
    await page.evaluate(() => { window.provider = "phone"; window.changeToken(); });
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toHaveCount(0);
  });
}

for (const [label, grant, allowed] of [
  ["owner", {ownerId:"coach-1"}, true],
  ["legacy", {ownerId:"",ownerEmail:"coach@example.com"}, true],
  ["absent", {ownerEmail:"coach@example.com"}, true],
  ["admin", {adminEmails:[" coach@example.com "]}, true],
  ["null", {ownerId:null,ownerEmail:"coach@example.com"}, false],
  ["padded", {ownerEmail:" coach@example.com "}, false],
  ["conflicting", {ownerId:"other",ownerEmail:"coach@example.com"}, false],
  ["title only", {coachId:"coach-1"}, false],
  ["profile only", {}, false],
]) {
  test("Private review requires direct rule and callable grant: " + label, async ({page}) => {
    const scenario = createScenario();
    delete scenario.team.ownerId;
    scenario.team.adminEmails = [];
    Object.assign(scenario.team, grant);
    scenario.profiles["coach-1"] = {isAdmin:true};
    const { trigger } = await reviewFixture(page, scenario);
    await expect(page.locator("#edit-stats-btn")).toBeVisible();
    await expect(trigger).toHaveCount(allowed ? 1 : 0);
    expect(await page.evaluate(() => window.calls)).toEqual([]);
  });
}

for (const loss of ["session", "route", "grant", "timeout"]) {
  test("Private review cannot disclose after " + loss + " during post-begin read", async ({ page }) => {
    if (loss === "timeout") await page.clock.install();
    const { trigger, dialog, confirm } = await reviewFixture(page);
    await trigger.click();
    await page.evaluate(() => { window.hold = true; });
    await confirm.click();
    await expect.poll(() => page.evaluate(() => !!window.release)).toBe(true);
    await page.evaluate(() => {
      window.holdRead = "teams/team-1";
      window.release(false);
    });
    await expect.poll(() => page.evaluate(() => !!window.resumeRead)).toBe(true);
    if (loss === "timeout") {
      await page.clock.fastForward(16000);
      await expect(dialog).toContainText("Could not open");
    } else if (loss === "grant") {
      await page.evaluate(key => {
        const store = JSON.parse(localStorage.getItem(key));
        store.team.adminEmails = [];
        localStorage.setItem(key, JSON.stringify(store));
      }, STORE_KEY);
    } else if (loss === "session") {
      await page.evaluate(() => {
        const user = window.__GAME_LIVE_USER__;
        window.__GAME_RAW_AUTH__(null);
        window.__GAME_RAW_AUTH__({...user});
      });
    } else {
      await page.evaluate(() => { location.hash = "teamId=team-1&gameId=game-2"; });
    }
    await page.evaluate(() => window.resumeRead());
    if (loss !== "timeout") await expect(dialog).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("team_touch: 0");
    expect(await page.evaluate(() => window.calls.length)).toBe(1);
  });
}

test("Private review ignores delayed module for a replaced session", async ({ page }) => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const requested = page.waitForRequest(/final-game-correction\.js/);
  await page.route(/final-game-correction\.js/, async route => {
    await hold;
    await route.continue();
  });
  const { trigger } = await reviewFixture(page);
  await requested;
  await expect(page.locator("#edit-stats-btn")).toBeVisible();
  await page.evaluate(() => {
    const user = window.__GAME_LIVE_USER__;
    window.__GAME_RAW_AUTH__(null);
    window.__GAME_RAW_AUTH__({...user});
  });
  const loaded = page.waitForResponse(/final-game-correction\.js/);
  release();
  await loaded;
  await expect(trigger).toHaveCount(0);
  expect(await page.evaluate(() => [window.watches.size, window.calls.length])).toEqual([0,0]);
});

const reportQuery = "/game.html?teamId=team-1&gameId=game-1&utm_source=email&gclid=markerClick&q=markerSearch";
const reportShare = reportQuery.replace("game-1", "markerQuery") + "#gameId=game-1&extra=markerHash";

async function mockReport(page, scenario) {
  scenario.team.name = "markerTeam".repeat(12);
  await installMocks(page, scenario, { analytics: true, anonymousAuth: true, seedOnce: true });
}

async function checkReport(page) {
  await expect(page.locator("#game-header")).toContainText("38");
  await expect(page.locator("#game-header")).toContainText("32");
  await expect(page.locator("#stats-body tr")).toHaveCount(2);
  await expect(page.locator("table:has(#stats-body) tr")).toHaveCount(3);
  expect(await page.evaluate(() => window.reportIds)).toEqual(["team-1", "game-1"]);
  await expect(page.locator("#back-link")).toHaveAttribute("href", "team.html#teamId=team-1");
  await page.locator("#back-link").focus();
  await expect(page.locator("#back-link")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#game-header a:focus")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(page.locator("#share-report-btn")).toBeFocused();
}

for (const width of [390, 1280]) {
  analyticsTest("Classic analytics report independence " + width, async ({ browser, baseURL }) => {
    analyticsTest.setTimeout(90000);
    for (const mode of ["working", "entry", "controller", "sdk", "offline", "reject", "missing", "rewrite", "restricted"]) {
      const context = await browser.newContext({
        serviceWorkers: "block", viewport: { width, height: 740 }, timezoneId: "America/Chicago",
      });
      let release;
      const held = new Promise(resolve => { release = resolve; });
      let waiting = false;
      try {
        const traffic = await fixture(context, baseURL, {
          product: true,
          frameResponse: () => mode === "missing" ? null : mode === "rewrite" ? "<html>Fallback</html>" : undefined,
          sdkResponse: () => {
            if (mode === "sdk") { waiting = true; return held; }
            return mode === "reject" ? null : tag;
          },
        });
        const page = await context.newPage();
        if (["entry", "controller", "offline"].includes(mode)) {
          await page.route("**/js/analytics" + (mode === "controller" ? "" : "-entry") + ".js?v=1", async route => {
            waiting = true;
            if (mode !== "offline") await held;
            await route.abort().catch(() => {});
          });
        }
        const scenario = createScenario();
        scenario.failNextGameRead = ["entry", "controller", "sdk"].includes(mode);
        scenario.denyReport = mode === "restricted";
        await mockReport(page, scenario);
        await page.goto(primary + (mode === "working" ? reportQuery : reportShare), { waitUntil: "domcontentloaded" });
        if (scenario.denyReport) {
          await expect(page.getByText("Please sign in to view this game.")).toBeVisible();
          await expect(page.locator("body")).not.toContainText("markerTeam");
          await expect(page.locator("#stats-body tr")).toHaveCount(0);
          continue;
        }
        if (scenario.failNextGameRead) {
          await expect(page.getByText("Game status unavailable. Reload report to check again.")).toBeVisible();
          await expect.poll(() => waiting).toBe(true);
          await page.locator("#retry-game-status").press("Enter");
        }
        await checkReport(page);
        if (mode === "working") {
          await expect.poll(() => page.evaluate(() => window.commands.map(row => row[1]).includes("page_view"))).toBe(true);
        }
        if (["missing", "rewrite", "reject"].includes(mode)) {
          await expect.poll(() => page.evaluate(() => typeof window.AllPlaysAnalytics)).toBe("object");
          await expect(page.locator("iframe[src='" + framePath + "']")).toHaveCount(0);
          expect(traffic.vendor).toHaveLength(Number(mode === "reject"));
        }
        await page.locator("#back-link").press("Enter");
        await expect(page).toHaveURL(primary + "/team.html#teamId=team-1");
      } finally {
        release(tag);
        await context.close();
      }
    }
  });
}

function decodedHits(traffic) {
  return traffic.collects.flatMap(({ url, body }) => {
    const shared = new URL(url).searchParams;
    return body.trim().split(/\r?\n/).map(row => {
      const fields = new URLSearchParams(shared);
      for (const [key, value] of new URLSearchParams(row)) fields.append(key, value);
      return fields;
    });
  });
}

analyticsTest("Classic analytics wire and synchronous stop", async ({ browser, baseURL }) => {
  analyticsTest.skip(process.env.ALLPLAYS_REAL_GTAG !== "1", "Public SDK required for candidate gate");
  analyticsTest.setTimeout(90000);
  expect(baseURL).toBe("http://127.0.0.1:4173");
  const response = await fetch(sdkUrl, { redirect: "error", signal: AbortSignal.timeout(15000) });
  expect(response.ok).toBe(true);
  const sdk = await response.text();
  expect(sdk.length).toBeGreaterThan(10000);
  let batchWindow = 2500;
  for (const revoke of [false, true]) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      const traffic = await fixture(context, baseURL, { product: true, sdkResponse: () => sdk });
      const page = await context.newPage();
      await mockReport(page, createScenario());
      await page.addInitScript(() => {
        if (window === top) addEventListener("DOMContentLoaded", () => { document.title = "markerTitle"; });
      });
      await page.goto(primary + reportShare, { referer: primary + "/team.html?teamId=markerPrior" });
      await checkReport(page);
      const events = () => decodedHits(traffic).map(hit => hit.get("en"));
      await expect.poll(events, { timeout: 10000 }).toEqual(["page_view"]);
      const revision = await page.evaluate(() => localStorage.getItem("allplays.analytics.revision"));
      expect(revision).toBeTruthy();
      const config = await page.frame({ url: primary + framePath }).evaluate(() =>
        window.dataLayer.find(row => row[0] === "config")[2]);
      expect(config).toMatchObject({
        send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
      });
      const start = Date.now();
      await page.evaluate(stop => {
        document.title = "markerTitle";
        const probe = document.createElement("div");
        probe.innerHTML = '<form><input name="q" value="markerForm"></form><a href="https://example.test/markerLink">Exit</a>';
        probe.style.height = "4000px";
        document.body.append(probe);
        probe.addEventListener("submit", event => event.preventDefault());
        probe.addEventListener("click", event => event.preventDefault());
        probe.querySelector("form").requestSubmit();
        probe.querySelector("a").click();
        scrollTo(0, document.scrollingElement.scrollHeight);
        dispatchEvent(new Event("scroll"));
        window.AllPlaysAnalytics.track("login", { role: "parent" });
        if (stop) window.AllPlaysTelemetry.optOut();
      }, revoke);
      const expected = revoke ? ["page_view"] : ["page_view", "scroll", "login"];
      if (!revoke) {
        await expect.poll(events, { timeout: 10000 }).toEqual(expected);
        batchWindow = Math.max(batchWindow, Date.now() - start + 500);
      }
      await page.waitForTimeout(batchWindow);
      await page.goto(primary + "/away.html");
      await expect(page.getByRole("heading", { name: "Destination" })).toBeVisible();
      expect(events()).toEqual(expected);
      for (const hit of decodedHits(traffic)) {
        expect(hit.getAll("tid")).toEqual([property]);
        expect(hit.getAll("npa")).toEqual(["1"]);
        expect(hit.getAll("dl")).toEqual([primary + "/game.html?utm_source=email"]);
        expect(hit.getAll("dr")).toEqual([primary + "/team.html"]);
        expect(hit.getAll("dt")).toEqual(["Match Report - ALL PLAYS"]);
        if (hit.get("en") === "scroll") expect(hit.get("epn.percent_scrolled")).toBe("90");
        if (hit.get("en") === "login") expect(hit.get("ep.role")).toBe("parent");
      }
      expect(traffic.vendor).toEqual([sdkUrl]);
      expect(traffic.attempts).toHaveLength(1 + traffic.collects.length);
      for (const attempt of traffic.attempts) {
        expect([sdkUrl, ...traffic.collects.map(hit => hit.url)]).toContain(attempt.url);
        expect(attempt.headers.referer).toBeUndefined();
        const raw = decodeURIComponent(JSON.stringify(attempt));
        expect(raw).not.toMatch(/marker|gclid/i);
        expect(raw).not.toContain(revision);
      }
      console.log("Intercepted Classic events", { revoke, count: events().length });
    } finally {
      await context.close();
    }
  }
});

for (const pending of [false, true]) {
  analyticsTest("Classic analytics restores report twice, pending=" + pending, async ({ context, page, baseURL }) => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let requests = 0;
    const traffic = await fixture(context, baseURL, {
      product: true, sdkResponse: () => ++requests === 1 && pending ? held : tag,
    });
    await mockReport(page, createScenario());
    await page.goto(primary + reportShare, { waitUntil: "domcontentloaded" });
    await checkReport(page);
    const events = () => page.evaluate(() => window.commands.filter(row => row[0] === "event").map(row => row[1]));
    await expect.poll(() => requests).toBe(1);
    await expect.poll(events).toEqual(pending ? [] : ["page_view"]);
    await page.evaluate(async () => {
      (await import("/js/analytics.js?v=1")).initializeAnalytics();
      history.pushState({}, "", location.href);
      history.replaceState({}, "", location.href);
      location.hash += "&test=history";
    });
    await page.goBack({ waitUntil: "commit" });
    for (const count of [1, 2]) {
      await page.goto(primary + "/away.html");
      await expect(page.getByRole("heading", { name: "Destination" })).toBeVisible();
      await page.goBack({ waitUntil: "commit" });
      await expect.poll(() => page.evaluate(() => window.restores)).toBe(count);
      await checkReport(page);
      release(tag);
      await expect.poll(() => requests).toBe(count + 1);
      await expect.poll(events).toEqual(["page_view"]);
    }
    console.log("Classic persisted report restores:", await page.evaluate(() => window.restores));
    await page.setViewportSize({ width: 390, height: 710 });
    await page.evaluate(() => {
      window.AllPlaysAnalytics.track("login", { role: "coach" });
      document.body.style.minHeight = "10000px";
      scrollTo(0, 0);
    });
    await expect.poll(events).toEqual(["page_view", "login"]);
    const cross = offset => page.evaluate(offset => {
      const root = document.scrollingElement;
      scrollTo(0, Math.ceil(root.scrollHeight * 0.9) - root.clientHeight + offset);
      dispatchEvent(new Event("scroll"));
    }, offset);
    await cross(-1);
    expect(await events()).toEqual(["page_view", "login"]);
    await cross(0);
    await cross(-1);
    await cross(0);
    expect(await events()).toEqual(["page_view", "login", "scroll"]);
    expect(await page.evaluate(() => window.commands.at(-1)[2].percent_scrolled)).toBe(90);
    // Reset the artificial long-page fixture before checking a normal reload.
    await page.evaluate(() => {
      scrollTo(0, 0);
      document.body.style.minHeight = "";
    });
    await page.reload();
    await checkReport(page);
    await expect.poll(events).toEqual(["page_view"]);
    expect(traffic.vendor).toHaveLength(4);
  });
}

for (const [action, width, change] of [
  ["save", 390, "private"], ["save-next", 1280, "time"], ["save-prev", 390, "policy"],
]) {
  test(`Classic player review keeps the draft on ${change} change`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await installMocks(page, createScenario(), { seedOnce: true });
    await page.goto(classicFinalUrl);
    await page.locator("#edit-stats-btn").click();
    if (action === "save-prev") await page.locator("#stats-next-btn").click();
    const field = page.locator('[data-stat-field="pts"]');
    await field.fill("33");
    await page.evaluate(({ key, change }) => {
      const state = JSON.parse(localStorage.getItem(key));
      if (change === "policy") state.config.columns.reverse();
      if (change === "private") state.privatePlayerStats.p1.stats.effort++;
      if (change === "time") state.aggregatedStats.p1.timeMs = 1;
      localStorage.setItem(key, JSON.stringify(state));
    }, { key: STORE_KEY, change });
    const submit = page.locator("#stats-" + action + "-btn");
    await submit.click();
    await expect(page.locator("#stats-editor-status")).toHaveText(change === "policy"
      ? "Check the stat configuration before saving." : "Player stats changed. Reload to review.");
    await expect(field).toHaveValue("33");
    await expect(page.locator("#stats-cancel-btn")).toBeFocused();
    await submit.dispatchEvent("click");
    expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toEqual([]);
    await page.reload();
    await page.locator("#edit-stats-btn").click();
    await expect(field).toHaveValue("10");
    await field.fill("34");
    await page.locator("#stats-save-btn").click();
    await expect(page.locator("#stats-editor-panel")).toBeHidden();
    expect((await readStore(page)).aggregatedStats.p1.stats.pts).toBe(34);
  });
}

for (const mode of ["timeout", "readback", "catalog", "metadata"]) {
  test("Classic player review requires fresh confirmation: " + mode, async ({ page }) => {
    const state = createScenario();
    state.classicWrites = { Player: ["hold"] };
    await installMocks(page, state, { seedOnce: true });
    await page.clock.install();
    await page.goto(classicFinalUrl);
    await page.locator("#edit-stats-btn").click();
    const field = page.locator('[data-stat-field="pts"]');
    await field.fill("23");
    const submit = page.locator("#stats-save-next-btn");
    await submit.click();
    await page.waitForFunction(() => !!window.__GAME_CLASSIC_WRITE_RELEASE__["Player:0"]);
    await submit.dispatchEvent("click");
    if (mode === "timeout") await page.clock.fastForward(31000);
    await page.evaluate(async ({ key, mode }) => {
      if (mode === "readback") window.failCorrection = true;
      if (mode === "metadata") window.holdCorrection = true;
      if (mode === "catalog") {
        const state = JSON.parse(localStorage.getItem(key));
        state.config.columns.push("STL");
        localStorage.setItem(key, JSON.stringify(state));
      }
      window.__GAME_CLASSIC_WRITE_RELEASE__["Player:0"]();
    }, { key: STORE_KEY, mode });
    if (mode === "metadata") {
      await page.waitForFunction(() => !!window.resumeCorrection);
      await page.evaluate(key => {
        const state = JSON.parse(localStorage.getItem(key));
        state.aggregatedStats.p1.timeMs = 99;
        localStorage.setItem(key, JSON.stringify(state));
        window.resumeCorrection();
      }, STORE_KEY);
    }
    await expect(page.locator("#stats-editor-status")).toHaveText(mode === "timeout"
      ? "Save not confirmed. Reload to review." : "Saved. Reload to review player stats.");
    await expect(submit).toBeDisabled();
    await expect(field).toHaveValue("23");
    await expect(page.locator("#stats-body tr").first()).toContainText("10");
    await submit.dispatchEvent("click");
    await page.reload();
    await page.locator("#edit-stats-btn").click();
    await expect(field).toHaveValue("23");
    expect((await readStore(page)).setCompletedGamePlayerStatsCalls).toHaveLength(1);
  });
}

test("Classic player review expires a held read without releasing a later save", async ({ page }) => {
  await installMocks(page, createScenario());
  await page.clock.install();
  await page.goto(classicFinalUrl);
  await page.locator("#edit-stats-btn").click();
  const field = page.locator('[data-stat-field="pts"]');
  await field.fill("11");
  await page.evaluate(() => { window.holdCorrection = true; });
  await page.locator("#stats-save-btn").click();
  await page.waitForFunction(() => !!window.resumeCorrection);
  await page.clock.fastForward(31000);
  await expect(page.locator("#stats-editor-status")).toHaveText("Player stats unavailable. Reload to retry.");
  await expect(field).toHaveValue("11");
  await page.evaluate(() => { window.holdCorrection = false; });
  await field.fill("12");
  await page.locator("#stats-save-next-btn").click();
  await expect(page.locator("#stats-editor-status")).toHaveText("Saved.");
  await page.evaluate(() => window.resumeCorrection());
  await expect(page.locator("#stats-editor-player-meta")).toContainText("Player 2");
  expect((await readStore(page)).setCompletedGamePlayerStatsCalls.map(c => c.payload.stats.pts)).toEqual([12]);
});
