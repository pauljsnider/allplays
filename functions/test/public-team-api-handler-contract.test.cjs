const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { join } = require('node:path');
const {
  getPublicOpponentStatKeys,
  normalizeTeamId,
  isPublicProjectionItemAfterCursor,
  serializePublicGame
} = require('../public-team-api-core.cjs');
const { createBatchedDocumentReader } = require('../public-read-efficiency-core.cjs');

const source = readFileSync(join(__dirname, '..', 'index.js'), 'utf8');
const firestoreIndexes = JSON.parse(readFileSync(join(__dirname, '..', '..', 'firestore.indexes.json'), 'utf8'));

function loadPublicTeamDataAccess(firestore, bindings = {}, extra = []) {
  const constantsStart = source.indexOf('const PUBLIC_TEAM_API_MAX_ROSTER_SCAN_DOCUMENTS');
  const constantsEnd = source.indexOf('function setPublicTeamApiCorsHeaders', constantsStart);
  const playersStart = source.indexOf('async function getPublicTeamPlayers');
  const functionsEnd = source.indexOf('function sendPublicTeamApiSuccess', playersStart);
  const dependencies = {
    firestore,
    getPublicOpponentStatKeys,
    normalizeTeamId,
    isPublicProjectionItemAfterCursor,
    serializePublicGame,
    loadServerReplayProjection: async (game) => game,
    createBatchedDocumentReader,
    exports: {},
    ...bindings
  };
  const implementation = [
    source.slice(constantsStart, constantsEnd),
    source.slice(playersStart, functionsEnd),
    ...extra,
    'return { getPublicTeamPlayers, getPublicTeamGames, getPublicOpponentStatKeysByGameId, ...exports };'
  ].join('\n');
  return new Function(...Object.keys(dependencies), implementation)(...Object.values(dependencies));
}

function loadPublicTeamCalendarTrackingEvents(firestore, admin) {
  const start = source.indexOf('async function getPublicTeamCalendarTrackingEvents');
  const end = source.indexOf('exports.getPublicTeamCalendarProjection', start);
  assert.notEqual(start, -1, 'calendar tracking data access helper must exist');
  const implementation = [
    source.slice(start, end),
    'return getPublicTeamCalendarTrackingEvents;'
  ].join('\n');

  return new Function(
    'firestore',
    'admin',
    'scanBoundedPublicCalendarTrackingEvents',
    'normalizeFamilyShareText',
    'canTrackedCalendarEventSuppressPublicProjection',
    'PUBLIC_TEAM_API_MAX_GAME_SCAN_DOCUMENTS',
    implementation
  )(
    firestore,
    admin,
    require('../public-team-api-core.cjs').scanBoundedPublicCalendarTrackingEvents,
    (value) => String(value || '').trim(),
    require('../public-team-api-core.cjs').canTrackedCalendarEventSuppressPublicProjection,
    5000
  );
}

function makeQuerySnapshot(docs) {
  return {
    docs,
    size: docs.length,
    empty: docs.length === 0,
    forEach(callback) {
      docs.forEach(callback);
    }
  };
}

function makeDoc(id, data) {
  return {
    id,
    ref: { path: `teams/team-1/games/${id}` },
    data: () => data
  };
}

function makeFirestore({ players = [], games = [], configs = {}, metrics = {}, shared = [] } = {}) {
  metrics.gameLimits = [];
  metrics.gameStartAfterIds = [];
  metrics.gameDocumentsRead = 0;

  function makeGamesQuery(lastDoc = null, limitCount = games.length) {
    return {
      where() {
        return this;
      },
      orderBy() {
        return this;
      },
      startAfter(doc) {
        metrics.gameStartAfterIds.push(doc.id);
        return makeGamesQuery(doc, limitCount);
      },
      limit(count) {
        metrics.gameLimits.push(count);
        return makeGamesQuery(lastDoc, count);
      },
      async get() {
        const start = lastDoc ? games.indexOf(lastDoc) + 1 : 0;
        const docs = games.slice(start, start + limitCount);
        metrics.gameDocumentsRead += docs.length;
        return makeQuerySnapshot(docs);
      }
    };
  }

  return {
    doc(path) {
      const configId = path.split('/').at(-1);
      const config = configs[configId];
      return {
        async get() {
          return {
            exists: Boolean(config),
            data: () => config
          };
        }
      };
    },
    collectionGroup(path) {
      if (path !== 'sharedGames') {
        throw new Error(`Unexpected collection group: ${path}`);
      }
      const query = {
        where(field, operator, value) {
          if (operator !== '==') return this;
          return { ...this, async get() {
            return makeQuerySnapshot(shared.filter((doc) => doc.data()[field] === value));
          } };
        },
        orderBy() {
          return this;
        },
        limit() {
          return this;
        },
        async get() {
          return makeQuerySnapshot([]);
        }
      };
      return query;
    },
    collection(path) {
      if (path.endsWith('/players')) {
        return {
          limit(count) {
            return {
              async get() {
                return makeQuerySnapshot(players.slice(0, count));
              }
            };
          }
        };
      }
      if (path.endsWith('/games')) return makeGamesQuery();
      throw new Error(`Unexpected collection path: ${path}`);
    }
  };
}

test('exports versioned public roster and games HTTPS handlers', () => {
  assert.match(source, /exports\.publicTeamRosterV1 = functions/);
  assert.match(source, /exports\.publicTeamGamesV1 = functions/);
  assert.match(source, /getStrictPublicTeam\(request\.teamId\)/);
  assert.match(source, /isStrictPublicTeam\(team\)/);
});

test('public team handlers use bounded games reads and field-whitelisting serializers', () => {
  const start = source.indexOf('async function getPublicTeamGames');
  const end = source.indexOf('exports.publicTeamGamesIcs = functions', start);
  const apiSource = source.slice(start, end);

  assert.match(apiSource, /buildPublicRosterResponse/);
  assert.match(apiSource, /buildPublicGamesResponse/);
  assert.match(apiSource, /\.where\('date', '>=', queryFromDate\)/);
  assert.match(apiSource, /\.where\('date', '<=', range\.toDate\)/);
  assert.match(apiSource, /PUBLIC_TEAM_API_MAX_GAME_SCAN_DOCUMENTS/);
  assert.match(apiSource, /\.limit\(currentBatchSize\)/);
  assert.match(apiSource, /\.startAfter\(lastDoc\)/);
  assert.match(apiSource, /isPublicProjectionItemAfterCursor\(projection, cursor\)/);
  assert.match(apiSource, /where\('date', '>=', queryFromDate\)/);
  assert.doesNotMatch(apiSource, /collection\(`teams\/\$\{request\.teamId\}\/games`\)\.get\(\)/);
});

test('public calendar tracking query filters non-empty UIDs and paginates by document cursor', async () => {
  const untrackedGames = Array.from({ length: 5000 }, (_, index) => (
    makeDoc(`untracked-${index}`, { date: `untracked-${index}` })
  ));
  const trackedGames = Array.from({ length: 501 }, (_, index) => (
    makeDoc(`tracked-${index}`, {
      calendarEventUid: `uid-${String(index).padStart(3, '0')}`,
      date: `tracked-date-${index}`
    })
  ));
  const metrics = { whereCalls: [], orderByCalls: [], startAfterIds: [], getCalls: 0, reads: 0 };
  const allGames = [...untrackedGames, ...trackedGames];

  function makeTrackingQuery({ filtered = allGames, after = null, limit = allGames.length } = {}) {
    return {
      where(field, operator, value) {
        metrics.whereCalls.push([field, operator, value]);
        assert.deepEqual([field, operator, value], ['calendarEventUid', '!=', '']);
        return makeTrackingQuery({
          filtered: filtered.filter((doc) => doc.data().calendarEventUid),
          after,
          limit
        });
      },
      orderBy(field) {
        metrics.orderByCalls.push(field);
        return this;
      },
      select() {
        return this;
      },
      startAfter(doc) {
        metrics.startAfterIds.push(doc.id);
        return makeTrackingQuery({ filtered, after: doc, limit });
      },
      limit(count) {
        return makeTrackingQuery({ filtered, after, limit: count });
      },
      async get() {
        metrics.getCalls += 1;
        const start = after ? filtered.indexOf(after) + 1 : 0;
        const docs = filtered.slice(start, start + limit);
        metrics.reads += docs.length;
        return makeQuerySnapshot(docs);
      }
    };
  }

  const firestore = {
    collection(path) {
      assert.equal(path, 'teams/team-1/games');
      return makeTrackingQuery();
    }
  };
  const documentId = Symbol('document-id');
  const loadTrackingEvents = loadPublicTeamCalendarTrackingEvents(firestore, {
    firestore: { FieldPath: { documentId: () => documentId } }
  });

  const events = await loadTrackingEvents('team-1');
  assert.equal(events.length, 501);
  assert.deepEqual(metrics.whereCalls, [
    ['calendarEventUid', '!=', ''],
    ['calendarEventUid', '!=', '']
  ]);
  assert.deepEqual(metrics.orderByCalls, [
    'calendarEventUid', documentId,
    'calendarEventUid', documentId
  ]);
  assert.deepEqual(metrics.startAfterIds, ['tracked-499']);
  assert.equal(metrics.getCalls, 2);
  assert.equal(metrics.reads, 501);
});

test('public calendar tracking query returns one empty page for 5,000 untracked games', async () => {
  const metrics = { getCalls: 0 };
  const query = {
    where(field, operator, value) {
      assert.deepEqual([field, operator, value], ['calendarEventUid', '!=', '']);
      return this;
    },
    orderBy() {
      return this;
    },
    select() {
      return this;
    },
    limit() {
      return this;
    },
    async get() {
      metrics.getCalls += 1;
      return makeQuerySnapshot([]);
    }
  };
  const loadTrackingEvents = loadPublicTeamCalendarTrackingEvents({
    collection() {
      return query;
    }
  }, {
    firestore: { FieldPath: { documentId: () => '__name__' } }
  });

  assert.deepEqual(await loadTrackingEvents('team-1'), []);
  assert.equal(metrics.getCalls, 1);
});

test('public roster handler bounds its player scan before filtering sensitive documents', () => {
  const start = source.indexOf('async function getPublicTeamPlayers');
  const end = source.indexOf('async function getPublicTeamGames', start);
  const rosterSource = source.slice(start, end);

  assert.match(source, /const PUBLIC_TEAM_API_MAX_ROSTER_SCAN_DOCUMENTS = 1000/);
  assert.match(rosterSource, /\.limit\(PUBLIC_TEAM_API_MAX_ROSTER_SCAN_DOCUMENTS \+ 1\)/);
  assert.match(rosterSource, /playersSnap\.size > PUBLIC_TEAM_API_MAX_ROSTER_SCAN_DOCUMENTS/);
  assert.doesNotMatch(rosterSource, /collection\(`teams\/\$\{teamId\}\/players`\)\.get\(\)/);
  assert.match(source, /const players = await getPublicTeamPlayers\(request\.teamId\)/);
});

test('public team handlers define public cache, CORS, method, and rate-limit behavior', () => {
  assert.match(source, /public, max-age=60, s-maxage=300'/);
  assert.doesNotMatch(source, /stale-while-revalidate/);
  assert.match(source, /Access-Control-Allow-Origin', '\*'/);
  assert.match(source, /Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS'/);
  assert.match(source, /req\.method !== 'GET' && req\.method !== 'HEAD'/);
  assert.match(source, /maxRequests: 120/);
  assert.match(source, /sendPublicTeamApiError\(res, 429, 'rate_limited'/);
});

test('listPublicTeams uses limited indexed ranges for search and preserves bounded browse', () => {
  assert.match(source, /exports\.listPublicTeams = functions\.https\.onCall\(listPublicTeams\)/);
  const discovery = readFileSync(join(__dirname, '..', 'team-discovery-core.cjs'), 'utf8');
  const handlerSource = discovery.slice(
    discovery.indexOf('async function listPublicTeamsHandler('),
    discovery.indexOf('return listPublicTeamsHandler;')
  );

  assert.match(handlerSource, /searchDatastorePublicTeamPage\(loadSearchPage/);
  assert.match(handlerSource, /query = query\.where\(strategy\.stateField, '==', strategy\.state\)/);
  assert.match(handlerSource, /\.where\(strategy\.field, '>=', strategy\.start\)/);
  assert.match(handlerSource, /\.where\(strategy\.field, '<=', strategy\.end\)/);
  assert.match(handlerSource, /\.orderBy\(strategy\.field\)/);
  assert.match(handlerSource, /\.limit\(queryLimit\)\.get\(\)/);
  assert.match(handlerSource, /startAfter\(cursor\.value, cursor\.id\)/);
  assert.match(handlerSource, /scanDatastorePublicTeamPage\(loadBrowsePage/);
  assert.match(handlerSource, /searchText\s*\? searchDatastorePublicTeamPage[\s\S]*:\s*scanDatastorePublicTeamPage/);

  const indexedFields = firestoreIndexes.indexes
    .filter((index) => index.collectionGroup === 'teams' &&
      index.fields?.[0]?.fieldPath === 'isPublic')
    .map((index) => index.fields.slice(1).map((field) => field.fieldPath).join(','));
  assert.deepEqual(new Set(indexedFields), new Set([
    'publicSearchName', 'name',
    'publicSearchCity', 'city',
    'publicSearchState,publicSearchCity', 'state,city',
    'publicSearchState', 'state',
    'publicSearchZip', 'zip'
  ]));
});

test('public roster scan accepts 1,000 documents and safely rejects 1,001', async () => {
  const players = Array.from({ length: 1001 }, (_, index) => (
    makeDoc(`player-${index}`, { name: `Player ${index}` })
  ));
  const atLimit = loadPublicTeamDataAccess(makeFirestore({ players: players.slice(0, 1000) }));
  const overLimit = loadPublicTeamDataAccess(makeFirestore({ players }));

  const result = await atLimit.getPublicTeamPlayers('team-1');
  assert.equal(result.length, 1000);
  assert.equal(result[999].id, 'player-999');
  await assert.rejects(
    overLimit.getPublicTeamPlayers('team-1'),
    /Public roster scan limit exceeded/
  );
});

test('public games scan paginates past filtered documents', async () => {
  const games = [
    ...Array.from({ length: 3 }, (_, index) => (
      makeDoc(`private-${index}`, { date: new Date(`2026-07-0${index + 1}T00:00:00Z`), private: true })
    )),
    ...Array.from({ length: 3 }, (_, index) => (
      makeDoc(`public-${index}`, { date: new Date(`2026-07-1${index + 1}T00:00:00Z`), opponent: `Team ${index}` })
    ))
  ];
  const metrics = {};
  const dataAccess = loadPublicTeamDataAccess(makeFirestore({ games, metrics }));

  const result = await dataAccess.getPublicTeamGames('team-1', {
    fromDate: new Date('2026-07-01T00:00:00Z'),
    toDate: new Date('2026-07-31T23:59:59Z'),
    limit: 2
  });

  assert.deepEqual(result.map((game) => game.id), ['public-0', 'public-1', 'public-2']);
  assert.deepEqual(metrics.gameLimits, [3, 3]);
  assert.deepEqual(metrics.gameStartAfterIds, ['private-2']);
  assert.equal(metrics.gameDocumentsRead, 6);
});

test('public games scan returns below 5,000 documents and fails safely at the cap', async () => {
  const privateGames = Array.from({ length: 5000 }, (_, index) => (
    makeDoc(`private-${index}`, {
      date: new Date(Date.UTC(2026, 0, 1, 0, index)),
      private: true
    })
  ));
  const range = {
    fromDate: new Date('2026-01-01T00:00:00Z'),
    toDate: new Date('2026-12-31T23:59:59Z'),
    limit: 499
  };
  const belowMetrics = {};
  const belowCap = loadPublicTeamDataAccess(makeFirestore({
    games: privateGames.slice(0, 4999),
    metrics: belowMetrics
  }));
  const capMetrics = {};
  const atCap = loadPublicTeamDataAccess(makeFirestore({ games: privateGames, metrics: capMetrics }));

  assert.deepEqual(await belowCap.getPublicTeamGames('team-1', range), []);
  assert.equal(belowMetrics.gameDocumentsRead, 4999);
  await assert.rejects(
    atCap.getPublicTeamGames('team-1', range),
    /Public games scan limit exceeded/
  );
  assert.equal(capMetrics.gameDocumentsRead, 5000);
  assert.deepEqual(capMetrics.gameLimits, Array(10).fill(500));
});

test('public game projections load opponent stat keys from authoritative tracker configs', async () => {
  const dataAccess = loadPublicTeamDataAccess(makeFirestore({
    configs: {
      'config-1': {
        columns: ['PTS', 'CUSTOM_WINS', 'PRIVATE_RATING'],
        statDefinitions: [
          { id: 'custom_wins', scope: 'player', visibility: 'public' },
          { id: 'private_rating', scope: 'player', visibility: 'private' }
        ]
      }
    }
  }));

  const keysByGame = await dataAccess.getPublicOpponentStatKeysByGameId('team-1', [
    { id: 'game-1', statTrackerConfigId: 'config-1' },
    { id: 'game-without-config' }
  ]);

  assert.deepEqual(new Set(keysByGame.get('game-1')), new Set(['pts', 'custom_wins']));
  assert.equal(keysByGame.has('game-without-config'), false);
});

test('checks that the team is still public before using cached games', () => {
  const handler = source.slice(source.indexOf('exports.getPublicTeamGamesProjection'));
  const check = handler.indexOf('await getStrictPublicTeam(teamId)');
  assert.ok(check > 0 && check < handler.indexOf('loadCachedPublicTeamGames('));
});

function between(code, start, end) {
  const first = code.indexOf(start);
  const last = code.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, start);
  return code.slice(first, last);
}

function loadGameEndpoints(firestore, now) {
  const { createExpiringLoader } = require('../public-read-efficiency-core.cjs');
  const https = { onCall: (fn) => fn, onRequest: (fn) => fn };
  return loadPublicTeamDataAccess(firestore, {
    ...require('../public-team-api-core.cjs'),
    ...require('../replay-private-archive-core.cjs'),
    ...require('../public-homepage-games-core.cjs'),
    AUTOMATED_GAME_COPY_MARKER_FIELDS: require('../replay-structured-media-core.cjs').AUTOMATED_GAME_COPY_MARKER_FIELDS,
    loadServerReplayProjection: undefined,
    createExpiringLoader(options) {
      const load = createExpiringLoader(options);
      return (key, loader) => load(key, loader, now());
    },
    functions: { runWith: () => ({ https }) },
    fetchCalendarRuntime: {},
    publicReadCallableRuntime: {},
    assertOpportunityRateLimit() {},
    checkPublicOpportunityBrowseRateLimit() {},
    checkPublicTeamApiRateLimit: () => ({ allowed: true, remaining: 1 }),
    throwOpportunityError(code, message) {
      throw Object.assign(new Error(message), { code });
    }
  }, [
    between(source, 'const PUBLIC_TEAM_API_CACHE_CONTROL', 'const PUBLIC_TEAM_API_MAX_ROSTER_SCAN_DOCUMENTS'),
    between(source, 'function setPublicTeamApiCorsHeaders(', 'function getReplayCompatibilityProjectionBinding('),
    between(source, 'async function loadServerReplayProjection(', 'async function getPublicTeamPlayers('),
    between(source, 'function decodePublicSharedGamePath(', 'function publicDiamondProjectionUnavailable('),
    between(source, 'async function getPublicGameProjection(', 'function beginPublicHomepageGamesRequest('),
    between(source, 'exports.publicTeamGamesV1 =', 'exports.publicTeamGamesIcs ='),
    between(source, 'const loadCachedPublicTeamGames =', 'async function getPublicTeamCalendarTrackingEvents('),
    between(source, 'exports.getPublicGameProjection =', 'const PUBLIC_SHARE_PREVIEW_ORIGIN')
  ]);
}

async function loadScoreClients(httpsCallable) {
  const read = (path) => readFileSync(join(__dirname, '../..', path), 'utf8');
  const db = read('js/db.js');
  const { buildSharedGameSyntheticId, decodeSharedGameSyntheticId } = await import('../../js/shared-games.js');
  const { publicReportTerminalStatus } = await import('../../js/final-game-lock.js');
  const legacy = new Function('httpsCallable', 'functions', 'decodeSharedGameSyntheticId', 'buildSharedGameSyntheticId', 'publicReportTerminalStatus', [
    between(db, 'function mapExactPublicDiamondEnvelope(', 'async function getPublicGamesProjection('),
    between(db, 'async function getPublicGamesProjection(', 'export async function getPublicTeamCalendarEvents('),
    between(db, 'async function getAllPublicProjectionPages(', 'async function getRecurringPracticeMastersForDateRange('),
    between(db, 'function toPublicProjectionDate(', 'const PUBLIC_DIAMOND_UUID_V4_PATTERN'),
    'return { getPublicGamesProjection, getPublicGameProjection };'
  ].join('\n'))(httpsCallable, {}, decodeSharedGameSyntheticId, buildSharedGameSyntheticId, publicReportTerminalStatus);

  const { stripTypeScriptTypes } = require('node:module');
  const adapter = read('apps/app/src/lib/adapters/legacyPublicTeamsDb.ts');
  const service = read('apps/app/src/lib/publicTeamsService.ts');
  const app = new Function('legacyHttpsCallable', 'legacyFunctions', stripTypeScriptTypes([
    adapter.slice(adapter.indexOf('export async function getPublicTeamGamesProjection(')).replace('export async', 'async'),
    between(service, 'function finiteNumber(', 'function publicStringList('),
    between(service, 'function publicTournamentText(', 'type PublicTeamSearchResult'),
  ].join('\n')) + '\nreturn { getPublicTeamGamesProjection, normalizePublicCompletedGame };')(httpsCallable, {});
  return { ...legacy, ...app };
}

test('public score transport stays compatible across real callable, HTTP, and installed readers', async () => {
  const date = new Date('2026-07-28T18:00:00Z');
  const game = { date, status: 'completed', isHome: false, scoreOrientation: 'venue',
    homeScore: 2, awayScore: 8, opponent: 'Home Club', notes: 'fixture-private-sentinel' };
  const away = { isPublic: true, name: 'Away Club' };
  const home = { isPublic: true, name: 'Home Club' };
  const sharedPath = 'sharedGames/match';
  const sharedId = 'shared_' + encodeURIComponent(sharedPath);
  const sharedFields = {
    ...game, homeTeamId: 'home', awayTeamId: 'team-1', homeTeamName: home.name, awayTeamName: away.name
  };
  const shared = { ...makeDoc('match', sharedFields), ref: { path: sharedPath }, exists: true };
  const fixtures = Object.entries({ final: game, explicit: { ...game, visibility: 'public' },
    private: { ...game, private: true }, deleted: { ...game, deleted: true },
    practice: { ...game, type: 'practice' }, incomplete: { ...game, teamScore: false },
    'team-first': { ...game, scoreOrientation: 'team-opponent', teamScore: 0 },
    mirror: { ...game, sharedScheduleSourceTeamId: 'mirror-source', teamScore: 0 },
    home: { ...game, isHome: true, opponent: 'Away Club', teamScore: 0 } })
    .map(([id, fields]) => ({ ...makeDoc(id, fields), exists: true }));
  const docs = new Map(fixtures.map((doc) => [doc.ref.path, doc]));
  docs.set(sharedPath, shared);
  for (const [id, team] of [['team-1', away], ['home', home]]) {
    docs.set('teams/' + id, { exists: true, data: () => team });
  }
  let readError;
  const firestore = {
    ...makeFirestore({ games: fixtures, shared: [shared] }),
    collection(path) {
      return makeFirestore({ games: path === 'teams/team-1/games' ? fixtures : [] }).collection(path);
    },
    doc(path) {
      return { async get() {
        if (readError && path === 'teams/team-1/games/final') throw readError;
        return docs.get(path) || { exists: false };
      } };
    }
  };
  let now = date.getTime();
  const api = loadGameEndpoints(firestore, () => now);
  const list = { teamId: 'team-1', from: '2026-07-28', to: '2026-07-28', limit: 500 };
  const detail = (gameId = 'final', teamId = list.teamId) => ({ teamId, gameId });
  const requests = [];
  const clients = await loadScoreClients((_, name) => async (request) => {
    requests.push({ name, request });
    return { data: JSON.parse(JSON.stringify(await api[name](name === 'getPublicTeamGamesProjection'
      ? { ...list, ...request, from: list.from, to: list.to } : request))) };
  });
  const pair = ({ teamScore, opponentScore, result }) => [teamScore, opponentScore, result];
  const mapped = ({ homeScore, awayScore, scoreOrientation }) => [homeScore, awayScore, scoreOrientation];

  // Old wire values through the current app adapter before the stored correction.
  const old = await api.getPublicTeamGamesProjection(list);
  assert.deepEqual(Object.keys(old).sort(), ['games', 'generatedAt', 'nextCursor', 'range', 'team', 'version']);
  assert.deepEqual(old.games.map((row) => row.id).sort(), ['explicit', 'final', 'home', 'incomplete', 'mirror', sharedId, 'team-first']);
  const oldApp = await clients.getPublicTeamGamesProjection(list.teamId);
  assert.deepEqual(pair(clients.normalizePublicCompletedGame(oldApp.games.find((row) => row.id === 'final'),
    list.teamId, away.name).recentResult), [8, 2, 'win']);
  assert.deepEqual(mapped(await clients.getPublicGameProjection(list.teamId, 'final')), [2, 8, 'venue']);

  game.teamScore = 0;
  now += 30_000;
  assert.deepEqual(pair((await api.getPublicTeamGamesProjection(list)).games.find((row) => row.id === 'final')), [8, 2, 'win']);
  assert.deepEqual(mapped(await clients.getPublicGameProjection(list.teamId, 'final')), [2, 0, 'venue']);
  now += 30_001;
  const corrected = await api.getPublicTeamGamesProjection(list);
  const response = await api.getPublicGameProjection(detail());
  assert.deepEqual(Object.keys(response), ['item']);
  assert.deepEqual(corrected.games.find((row) => row.id === 'final'), response.item);
  assert.deepEqual(Object.keys(response.item), Object.keys(old.games.find((row) => row.id === 'final')));
  assert.deepEqual(pair(response.item), [0, 2, 'loss']);
  const { getTeamScorePair } = await import('../../js/season-record.js');
  const mappedList = await clients.getPublicGamesProjection(list.teamId, { startDate: date, endDate: date });
  for (const [id, totals, slots, opponent] of [
    ['final', [0, 2], [2, 0], 'Home Club'],
    ['team-first', [0, 8], [8, 0], 'Home Club'],
    ['mirror', [0, 8], [8, 0], 'Home Club'],
    ['home', [0, 8], [0, 8], 'Away Club'],
    ['incomplete', [null, 2], [2, null], 'Home Club']
  ]) {
    const row = corrected.games.find((item) => item.id === id);
    const item = (await api.getPublicGameProjection(detail(id))).item;
    assert.deepEqual(row, item);
    assert.deepEqual(pair(item), [...totals, id === 'incomplete' ? null : 'loss']);
    for (const view of [mappedList.find((entry) => entry.id === id), await clients.getPublicGameProjection(list.teamId, id)]) {
      assert.deepEqual(mapped(view), [...slots, 'venue']);
      assert.deepEqual(Object.values(getTeamScorePair(view)), totals);
      assert.equal(view.opponent, opponent);
    }
  }
  assert.ok(!JSON.stringify({ corrected, response }).includes(game.notes));
  assert.deepEqual(corrected.range, old.range);
  assert.equal(corrected.nextCursor, old.nextCursor);

  const app = await clients.getPublicTeamGamesProjection(list.teamId);
  const normalize = (id) => clients.normalizePublicCompletedGame(app.games.find((row) => row.id === id), list.teamId, away.name);
  assert.deepEqual(pair(normalize('final').recentResult), [0, 2, 'loss']);
  assert.equal(normalize('incomplete'), null);

  let httpBody;
  await api.publicTeamGamesV1({ method: 'GET', query: list }, {
    set() {},
    status(code) { assert.equal(code, 200); return this; },
    json(body) { httpBody = body; }
  });
  assert.deepEqual(httpBody.games, corrected.games);
  for (const [teamId, expected] of [['home', [2, 8, 'loss']], ['team-1', [8, 2, 'win']]]) {
    const item = (await api.getPublicGameProjection(detail(sharedId, teamId))).item;
    assert.equal(item.id, sharedId);
    assert.deepEqual(pair(item), expected);
    assert.deepEqual((await api.getPublicTeamGamesProjection({ ...list, teamId })).games
      .find((row) => row.id === sharedId), item);
    assert.deepEqual(mapped(await clients.getPublicGameProjection(teamId, sharedId)), [2, 8, 'venue']);
  }

  Object.assign(sharedFields, { homeScore: 0, awayScore: 8, teamScore: 13, opponentScore: 6 });
  for (const [teamId, expected] of [['home', [0, 8, 'loss']], ['team-1', [8, 0, 'win']]]) {
    const request = detail(sharedId, teamId);
    const previous = await api.getPublicGameProjection(request);
    assert.deepEqual(pair(previous.item), [13, 6, 'win']);
    for (const exactReportScores of [false, 'true']) {
      assert.deepEqual(await api.getPublicGameProjection({ ...request, exactReportScores }), previous);
    }
    const { item } = await api.getPublicGameProjection({ ...request, exactReportScores: true });
    assert.deepEqual(pair(item), expected);
    assert.deepEqual({ ...item, teamScore: 13, opponentScore: 6, result: 'win' }, previous.item);
    const legacyId = 'shared::' + encodeURIComponent(sharedPath);
    const report = await clients.getPublicGameProjection(teamId, legacyId, { exactReportScores: true });
    assert.deepEqual(requests.at(-1), { name: 'getPublicGameProjection', request: { ...request, exactReportScores: true } });
    assert.deepEqual(mapped(report), [0, 8, 'venue']);
  }
  Object.assign(sharedFields, { homeScore: null, status: ' delayed ', liveStatus: ' Final ' });
  const postponed = await clients.getPublicGameProjection('team-1', sharedId, { exactReportScores: true });
  const { getReportTerminalStatus } = await import('../../js/final-game-lock.js');
  assert.deepEqual(mapped(postponed), [null, 8, 'venue']);
  assert.equal(getReportTerminalStatus(postponed), 'Final');

  away.isPublic = false;
  const notFound = { code: 'not-found' };
  for (const context of [{}, { auth: { uid: 'fixture-member' } }]) {
    await assert.rejects(api.getPublicTeamGamesProjection(list, context), notFound);
    for (const id of ['final', 'private', 'practice', 'deleted', 'missing']) {
      await assert.rejects(api.getPublicGameProjection(detail(id), context), notFound);
    }
    assert.deepEqual(pair((await api.getPublicGameProjection(detail('explicit'), context)).item), [8, 2, 'win']);
  }
  assert.equal(await clients.getPublicGameProjection(list.teamId, 'final'), null);
  away.isPublic = true;
  readError = new Error('fixture storage failure');
  await assert.rejects(clients.getPublicGameProjection(list.teamId, 'final'), (error) => error === readError);
});
