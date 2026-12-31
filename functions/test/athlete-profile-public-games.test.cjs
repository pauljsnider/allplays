'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { readPublicSeasonGames } = require('../athlete-profile-public-games.cjs');

const source = readFileSync(require.resolve('../index.js'), 'utf8');
const region = source.slice(source.indexOf('function decodePublicSharedGamePath('),
  source.indexOf('async function getPublicGameProjection('));
const decodePublicSharedGamePath = new Function(region + '\nreturn decodePublicSharedGamePath;')();

const teamId = 'team', team = { isPublic: true };
const game = { date: '2020-01-01T00:00:00.000Z', status: 'final' };
const teamPath = 'teams/team/games';
const doc = (path, data) => ({ ref: { path }, id: path.split('/').at(-1), data: () => data });
const ordinary = (id, patch = {}) => doc(teamPath + '/' + id, { ...game, ...patch });
const shared = (path, side, patch = {}) => doc(path, { ...game, [side + 'TeamId']: teamId, ...patch });
const snapshot = docs => ({ size: docs.length, docs });

function reads({ own = [], home = [], away = [], fail, loadReplay, incomplete } = {}) {
  const queries = [];
  const query = key => ({ limit: limit => ({ key, limit }) });
  const out = { [teamPath]: own, homeTeamId: home, awayTeamId: away };
  const read = () => readPublicSeasonGames({
    firestore: {
      doc: path => ({ path }),
      collection: query,
      collectionGroup(group) {
        assert.equal(group, 'sharedGames');
        return { where(key, op, id) {
          assert.equal(op, '==');
          assert.equal(id, teamId);
          return query(key);
        } };
      }
    },
    transaction: { async get(ref) {
      if (ref.path) return { path: ref.path };
      queries.push(ref);
      if (fail === ref.key) throw new Error('Query failed');
      return { ...snapshot(out[ref.key]), ...(ref.key === incomplete && { size: 10 }) };
    } },
    teamId, team, maxDocuments: 5000, decodePublicSharedGamePath,
    loadServerReplayProjection: loadReplay ?? (async value => value)
  });
  return { read, queries };
}

test('all three bounded, undated queries honor zero, 501 and 5000; never accept 5001', async () => {
  const keys = [teamPath, 'homeTeamId', 'awayTeamId'];
  for (const kind of ['own', 'home', 'away']) for (const count of [0, 501, 5000, 5001]) {
    const docs = Array.from({ length: count }, (_, i) => kind === 'own' ? ordinary('g' + i) :
      shared('org/test/sharedGames/g' + i, kind));
    const { read, queries } = reads({ [kind]: docs });
    if (count > 5000) await assert.rejects(read(), /Incomplete public season inventory/);
    else assert.equal((await read()).length, count);
    assert.deepEqual(queries, keys.map(key => ({ key, limit: 5001 })));
  }
});

test('any failed or incomplete query and any Replay dependency refuse the entire inventory', async () => {
  for (const key of [teamPath, 'homeTeamId', 'awayTeamId']) {
    for (const condition of [{ fail: key }, { incomplete: key }]) {
      await assert.rejects(reads({ ...condition, own: [ordinary('g')] }).read());
    }
  }
  const replay = async (value, path, { readDocument }) => {
    assert.deepEqual(await readDocument(path + '/privateReplay/archive'), { path: path + '/privateReplay/archive' });
    if (value.id === 'blocked') throw new Error('Replay failed');
    return value;
  };
  await assert.rejects(reads({ own: [ordinary('g'), ordinary('blocked')], loadReplay: replay }).read(), /Replay failed/);
  assert.deepEqual((await reads({ own: [ordinary('g')], loadReplay: replay }).read()).map(row => row.id), ['g']);
});

test('projectable shared paths are unique, not leaves, and only a qualifying exact counterpart suppresses a mirror', async () => {
  const { buildSharedGameSyntheticId, decodeSharedGameSyntheticId } = await import('../../js/shared-games.js');
  const first = 'org/one/sharedGames/leaf', second = 'org/two/sharedGames/leaf';
  const privateGame = 'org/one/sharedGames/hidden';
  const both = shared(first, 'home', { awayTeamId: teamId });
  const inputs = {
    own: [ordinary('visible-mirror', { sharedGameId: 'hidden' }), ordinary('deleted', { deleted: true })],
    home: [both, shared(privateGame, 'home', { visibility: 'private' })],
    away: [both, shared(second, 'away')]
  };
  const games = await reads(inputs).read();
  assert.deepEqual(games.map(game => game.id), [...[first, second].map(buildSharedGameSyntheticId), 'visible-mirror']);
  for (const game of games.filter(row => row.isSharedGame)) {
    assert.equal(decodeSharedGameSyntheticId(game.id), decodePublicSharedGamePath(game.id));
  }
  await assert.rejects(reads({ ...inputs, own: [ordinary('collision', { sharedGameId: 'leaf' })] }).read());
});

test('ordinary IDs must round-trip and shared IDs must be canonical, short, and agree with both decoders', async () => {
  for (const id of [
    'shared_sharedGames%2Fother', 'shared::sharedGames%2Fother',
    'shared_sharedGames%2F%2Fother', 'a'.repeat(129), ' canonical '
  ]) {
    await assert.rejects(reads({ own: [ordinary(id)] }).read());
  }
  await assert.rejects(reads({ own: [ordinary('one', { id: 'different' })] }).read());
  await assert.rejects(reads({ own: [ordinary('a', { isSharedGame: true })] }).read());
  const accepted = 'org/' + 'a'.repeat(97) + '/sharedGames/g';
  const long = 'org/' + 'a'.repeat(98) + '/sharedGames/g';
  assert.equal((await reads({ home: [shared(accepted, 'home')] }).read()).length, 1);
  await assert.rejects(reads({ home: [shared(long, 'home')] }).read());
  await assert.rejects(reads({ home: [shared('org/β/sharedGames/g', 'home')] }).read());
});

test('preserve only projected date precedence and lifecycle; never turn incomplete Diamond into Classic', async () => {
  const rows = [
    ordinary('alias', { date: null, startDate: '2022-09-01T23:30:00-06:00', startsAt: null }),
    ordinary('no-date', { date: null }),
    ordinary('bad-priority', { date: 'not-a-date', startsAt: game.date }),
    ordinary('live', { trackingEngine: 'diamond-v2', status: 'in_progress', title: 'Not in manifest' }),
    ordinary('final', { trackingEngine: 'diamond-v2', status: 'finished', privateVersion: 2 })
  ];
  assert.deepEqual(await reads({ own: rows }).read(), [
    { id: 'final', startsAt: game.date, sourceStatus: 'completed', liveStatus: null, isSharedGame: false, trackingEngine: 'diamond-v2' },
    { id: 'live', startsAt: game.date, sourceStatus: 'in_progress', liveStatus: null, isSharedGame: false, trackingEngine: 'diamond-v2' },
    { id: 'alias', startsAt: '2022-09-02T05:30:00.000Z', sourceStatus: 'final', liveStatus: null, isSharedGame: false, trackingEngine: null }
  ]);
  await assert.rejects(reads({ own: [ordinary('invalid', { trackingEngine: 'diamond-v2', status: 'unknown' })] }).read());
});
