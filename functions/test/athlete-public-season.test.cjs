'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createAthleteSeasonOptionsHandler, verifySeasons } = require('../athlete-profile-seasons.cjs');

class HttpsError extends Error {
  constructor(code, message, details) {
    super(message);
    Object.assign(this, { code, details });
  }
}

const identity = { teamId: 'team', playerId: 'player' };
const manifest = { ...identity, readComplete: true, games: [] };
const limited = {
  ...identity, gameClips: [], totalTimeMs: 0, gamesPlayed: 0, statTotals: {},
  statEvidence: { scope: 'public-games', visibility: 'public', complete: false, readComplete: true }
};
function fixture(loadPublicManifest = async () => []) {
  const rows = new Map([
    ['users/parent', { parentOf: [identity] }],
    ['teams/team', { isPublic: true, name: 'Synthetic' }],
    ['teams/team/players/player', { name: 'Synthetic' }]
  ]);
  const transaction = { async get(path) {
    return { exists: rows.has(path), data: () => rows.get(path) };
  } };
  const deps = {
    firestore: { doc: path => path, runTransaction: callback => callback(transaction) },
    auth: { getUser: async uid => ({ uid }) },
    HttpsError,
    loadPublicManifest
  };
  const options = data => createAthleteSeasonOptionsHandler(deps)(data, { auth: { uid: 'parent', token: {} } });
  const validate = (row, existing = null) => verifySeasons({
    ...deps, transaction, uid: 'parent', token: {}, existing, selection: [identity],
    profile: { seasons: [row], careerSummary: { statEvidence: { complete: false } } }
  });
  return { rows, options, validate };
}

test('target exact linked player without broadening the old season listing', async () => {
  const { options } = fixture();
  assert.deepEqual(await options({}), {
    baseline: null, options: [{ ...identity, linked: true, retained: false, status: 'unavailable' }]
  });
  assert.deepEqual(await options({ editor: true, manifestFor: identity }), {
    baseline: null,
    options: [{ ...identity, linked: true, retained: false, status: 'available', scope: 'public-games' }],
    manifest
  });
});

test('check isolated public evidence, without storing it or replacing an unclassified row', async () => {
  const { validate } = fixture();
  const requested = { ...limited, statEvidence: { ...limited.statEvidence, publicManifest: manifest } };
  assert.deepEqual(await validate(requested), [limited]);
  assert.equal(requested.statEvidence.publicManifest, manifest);
  await assert.rejects(validate(requested, { seasons: [{ ...limited, statEvidence: undefined }] }),
    { code: 'failed-precondition', details: { reason: 'season-unavailable' } });
  await assert.rejects(validate({ ...requested, statEvidence: { ...requested.statEvidence, publicManifest: null } }),
    { code: 'failed-precondition', details: { reason: 'season-unavailable' } });
});

test('a malformed grant, missing player, wrong link, or unreadable restricted player cannot request a manifest', async () => {
  for (const [path, patch] of [
    ['users/parent', { parentTeamIds: 'team' }], ['users/parent', { parentOf: [] }],
    ['users/parent', { parentOf: [{ ...identity, playerId: 'other' }], parentPlayerKeys: ['team::player'] }],
    ['teams/team', { active: false }], ['teams/team', { archived: true }], ['teams/team', { isPublic: false }],
    ['teams/team/players/player', { profile: { customFields: { birthDate: '2012-02-05' } } }],
    ['teams/team/players/player', null]
  ]) {
    const { rows, options } = fixture();
    if (patch === null) rows.delete(path);
    else Object.assign(rows.get(path), patch);
    await assert.rejects(options({ editor: true, manifestFor: identity }),
      { code: 'failed-precondition', details: { reason: 'season-unavailable' } });
  }
});

test('an explicit restricted-player index permits only the linked player; canonical team index always wins', async () => {
  const { rows, options } = fixture();
  Object.assign(rows.get('teams/team/players/player'), { profile: { customFields: { birthDate: '2012-02-05' } } });
  Object.assign(rows.get('users/parent'), { parentPlayerKeys: { 'team::player': false } });
  assert.deepEqual((await options({ editor: true, manifestFor: identity })).manifest, manifest);
  Object.assign(rows.get('users/parent'), { parentTeamIds: { team: false } });
  assert.deepEqual((await options({ editor: true })).options, [{ ...identity, linked: true, retained: false, status: 'available' }]);
  await assert.rejects(options({ editor: true, manifestFor: identity }), { code: 'failed-precondition' });
});

test('a retained limited row can refresh when Off; removal does not carry that permission to a new addition', async () => {
  const { rows, validate } = fixture();
  rows.get('teams/team').athleteProfilesEnabled = false;
  const request = { ...limited, statEvidence: { ...limited.statEvidence, publicManifest: manifest } };
  assert.deepEqual(await validate(request, { seasons: [limited] }), [limited]);
  await assert.rejects(validate(request, { seasons: [] }), { code: 'failed-precondition' });
  await assert.rejects(validate(request, { seasons: [limited, limited] }), { code: 'failed-precondition' });
  rows.get('teams/team').athleteProfilesEnabled = true;
  assert.deepEqual(await validate(request, { seasons: [] }), [limited]);
});

test('ambiguous legacy keys block changed additions without removing already-saved opaque rows', async () => {
  const { rows } = fixture();
  const identity = { teamId: 'team', playerId: 'year::player' };
  rows.get('users/parent').parentOf = [identity];
  rows.set('teams/team/players/year::player', {});
  const actor = { uid: 'parent', token: {} }, version = { seconds: 1, nanoseconds: 0 };
  rows.set('athleteProfiles/profile', { parentUserId: 'parent', seasons: [{ seasonKey: 'team::year::player' }] });
  const read = path => ({ id: path.split('/').at(-1), exists: rows.has(path), data: () => rows.get(path),
    createTime: version, updateTime: version });
  const handler = createAthleteSeasonOptionsHandler({
    HttpsError, auth: { getUser: async uid => ({ uid }) }, loadPublicManifest: async () => [],
    firestore: { doc: path => path, runTransaction: fn => fn({ get: async path => read(path) }) }
  });
  const request = { editor: true, manifestFor: identity };
  assert.deepEqual((await handler(request, { auth: actor })).manifest.games, []);
  await assert.rejects(handler({ ...request, profileId: 'profile' }, { auth: actor }), { code: 'failed-precondition' });
  const opened = await handler({ editor: true, profileId: 'profile' }, { auth: actor });
  assert.deepEqual(opened.baseline.selection, [{ savedIndex: 0 }]);
});

test('incomplete or malformed summary is refused without consuming inventory proof', async () => {
  const { validate } = fixture();
  const request = { ...limited, statEvidence: { ...limited.statEvidence, publicManifest: manifest } };
  for (const patch of [
    { gamesPlayed: -1 }, { gamesPlayed: undefined }, { gamesPlayed: 0.5 }, { totalTimeMs: null },
    { totalTimeMs: 3 }, { gamesPlayed: 1 }, { statTotals: { PTS: 0 } }, { gameClips: [{}] },
    { statEvidence: { ...request.statEvidence, complete: true } }
  ]) await assert.rejects(validate({ ...request, ...patch }), { code: 'invalid-argument' });
  for (const other of [{ ...manifest, extra: true }, { ...manifest, games: [{}] }, { ...manifest, readComplete: false }]) {
    await assert.rejects(validate({ ...request, statEvidence: { ...request.statEvidence, publicManifest: other } }),
      { code: 'failed-precondition' });
  }
});


test('manifest serialization is measured in UTF-8 bytes and refuses oversized snapshots', async () => {
  const boundary = 4 * 1024 * 1024;
  const empty = { ...manifest, games: [''] };
  const overhead = Buffer.byteLength(JSON.stringify(empty));
  const games = ['é'.repeat(Math.floor((boundary - overhead) / 2)) + 'a'.repeat((boundary - overhead) % 2)];
  assert.equal(Buffer.byteLength(JSON.stringify({ ...manifest, games })), boundary);
  const { options } = fixture(async () => games);
  const data = { editor: true, manifestFor: identity };
  assert.equal((await options(data)).manifest.games[0].length, games[0].length);
  games[0] += 'é';
  await assert.rejects(options(data), { code: 'unavailable' });
});
