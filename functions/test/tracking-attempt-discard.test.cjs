'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDiscardTrackingAttempt } = require('../tracking-attempt-discard.cjs');

class HttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const forbidden = () => assert.fail('Disabled mode touched a dependency');
const input = { mode: 'preview', teamId: 'team', gameId: 'game' };

test('T1: production and malformed enabled modes never touch dependencies', async () => {
  const firestore = new Proxy({}, { get: forbidden });
  for (const enabled of [true, false]) {
    const handler = createDiscardTrackingAttempt({
      enabled, firestore, getAuth: forbidden, HttpsError, assertSensitiveEmailVerified: forbidden
    });
    for (const mode of enabled ? ['commit', 'verify'] : ['preview', 'commit', 'verify', 'x']) {
      for (const request of [{ mode }, { ...input, mode }]) {
        await assert.rejects(handler(request, {}), { code: enabled ? 'invalid-argument' : 'unavailable' });
      }
    }
    if (!enabled) await assert.rejects(handler(null, {}), { code: 'unavailable' });
  }
});

const { bindConfirmation } = require('../tracking-attempt-discard.cjs');
const { resolveGame, resolveHistory, resolvePeriods } = require('../tracking-attempt-classic.cjs');

const ids = { id: 'game', gameId: 'game', teamId: 'team' };
const fixture = { date: 1000 };
const resolve = (game, team, catalog) => resolveGame({ ...fixture, ...game }, team || {}, ids, catalog || [], [11, 0]);
const doc = (id, data) => ({ id, data });

test('T5: Classic labels and ordered config resolution match the live tracker, with sportless Hub fallback', async () => {
  const { getSportPeriodLabels } = await import('../../js/live-sport-config.js');
  const { getPeriodsForFormation } = await import('../../js/game-day-periods.js');
  for (const sport of [undefined, null, '', 'Soccer', 'ice hockey', 'field-hockey', 'waterpolo', 'lacrosse', 'basketball', 'volleyball', 'custom']) {
    for (const periods of [undefined, null, [], [' A ', { label: 'B' }], ['One', 'Two', 'Three', 'Four', 'Five', 'Six']]) {
      for (const lineup of [undefined, { numPeriods: 2, periodPrefix: 'h' }]) {
        for (const teamSport of [undefined, sport]) {
          const game = { sport, periods, gamePlan: lineup };
          const team = { sport: teamSport };
          const choices = resolvePeriods(game, team, []).choices;
          const expected = !sport && !periods?.length && lineup
            ? getPeriodsForFormation(lineup)
            : getSportPeriodLabels({ game, team });
          assert.deepEqual(choices, expected);
        }
      }
    }
  }
  assert.deepEqual(resolve({ period: 'OT', gamePlan: { numPeriods: '3', periodPrefix: ' z ' } }).choices, ['Z1', 'Z2', 'Z3']);
  assert.deepEqual(resolve({ numPeriods: 7 }).choices, ['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7']);
  assert.equal(resolve({ sport: '', gamePlan: { numPeriods: 2 } }, { sport: 'ice hockey' }).choices[0], 'P1');
  const a = doc('a', { name: 'A', columns: [''], baseType: 'soccer', periods: ['A', 'B'] });
  const b = doc('b', { name: 'B', columns: ['GOALS'], baseType: 'soccer', periods: ['C', 'D'] });
  assert.deepEqual(resolve({ sport: 'soccer' }, {}, [a, b]).choices, ['A', 'B']);
  assert.deepEqual(resolve({ statTrackerConfigId: 'b' }, {}, [a, b]).choices, ['C', 'D']);
  const volleyball = doc('v', { name: 'Volley', columns: [''], baseType: 'volleyball' });
  assert.deepEqual(resolve({ period: 'Set 2', servingTeam: 'away' }, {}, [volleyball]), {
    activity: true, choices: ['Set 1', 'Set 2', 'Set 3', 'Set 4', 'Set 5'], volleyball: true, serve: 'home',
    homeScore: 0, awayScore: 0
  });
  assert.equal(resolve({ servingTeam: 'home' }, {}, [volleyball]).activity, false);
  const inherited = { ...a.data, periods: null };
  assert.deepEqual(resolve({ periods: ['One', 'Two'] }, {}, [doc('a', inherited)]).choices, ['One', 'Two']);
  for (const [game, team, catalog] of [
    [{ sport: 'generic' }, {}, [volleyball]], [{ sport: 'hockey' }, { sport: 'soccer' }],
    [{ sport: 123 }], [{ sport: 'volleyball', servingTeam: 'HOME' }], [{ servingTeam: 'away' }],
    [{ numPeriods: '07' }], [{ numPeriods: 0 }], [{ numPeriods: 21 }], [{ periodPrefix: ' ' }],
    [{ numPeriods: 3, gamePlan: { numPeriods: 2 } }], [{ statTrackerConfigId: 'missing' }, {}, [a]],
    [{ periods: ['One'] }, {}, [doc('a', { ...a.data, periods: [] })]],
    [{ periods: ['One', ' One '] }], [{ period: {} }]
  ]) assert.throws(() => resolve(game, team, catalog), { code: 'failed-precondition' });
});

test('T3a: a saved pre-clock lineup is activity, but a default bench is not', () => {
  assert.equal(resolve({ liveLineup: { onCourt: ['starter'], bench: ['reserve'] } }).activity, true);
  assert.equal(resolve({ liveLineup: { onCourt: [], bench: ['reserve'] } }).activity, false);
  for (const liveLineup of [[], {}, { onCourt: 'starter', bench: [] },
    { onCourt: ['starter'], bench: [42] }, { onCourt: [''], bench: [] }]) {
    assert.throws(() => resolve({ liveLineup, liveHasData: true }), { code: 'failed-precondition' });
  }
});

test('T3b: retired history requires independent time and generation evidence', () => {
  const readTime = [11, 0];
  const raw = (id, time, extra, created = [1, 0]) => ({
    id, created, data: { type: 'stat', period: 'Q1', playerId: 'a', stat: 'F', value: 1, createdAt: time, ...extra }
  });
  const marker = (id, time) => raw(id, time, { type: 'reset', eventId: id, homeScore: 0, awayScore: 0, gameClockMs: 0 });
  const history = (game, rows) => resolveHistory(game, resolve(game), rows, [], readTime);
  const empty = (game, rows, priorEpoch) => assert.deepEqual(history(game, rows), { activity: false, priorEpoch });
  const tagged = (epoch) => ({ liveStatsVersion: 1, liveStatsEpoch: epoch });
  const m = marker('reset-a', 4000);
  empty({}, [m, raw('retired', 3000)], '');
  empty({ liveResetEventId: 'reset-a' }, [m], 'id:reset-a');
  empty({ liveResetAt: 5000, liveResetEventId: 'reset-a' }, [m, raw('old', 3000)], 'id:reset-a');
  const liveReset = { liveResetAt: 5000, liveResetEventId: 'reset-a' };
  const lateMarker = marker('reset-a', 6000);
  lateMarker.created = [6, 0];
  empty(liveReset, [lateMarker, raw('old', 3000)], 'id:reset-a');
  assert.equal(history(liveReset, [lateMarker, raw('current', 5500, tagged('id:reset-a'), [5, 500000000])]).activity, true);
  assert.equal(history(liveReset, [lateMarker, raw('after', 6500, {}, [6, 500000000])]).activity, true);
  empty({ liveResetAt: 5000 }, [raw('old', 3000)], 'time:5000');
  empty({ liveResetAt: 6000 }, [m, raw('old', 5000, tagged('id:reset-a'))], 'time:6000');
  empty({ liveResetAt: 6000, liveResetEventId: 'r2' }, [raw('old', 3000, tagged('time:2000'))], 'id:r2');
  assert.equal(history({ liveResetAt: 5000 }, [raw('x', 6000), raw('y', 6000)]).activity, true);
  for (const [game, rows] of [
    [{ liveResetAt: 5000 }, [raw('x', 4999, {}, [5, 0])]],
    [{ liveResetAt: 5000.1 }, [raw('x', 5000.2)]],
    [{ liveResetAt: 5000, liveResetEventId: 'reset-a' }, [m, raw('x', 4500)]],
    [{ liveResetAt: 5000, liveResetEventId: 'reset-a' }, [marker('reset-b', 5000)]],
    [{ liveResetEventId: 'reset-a' }, [marker('reset-b', 5000)]],
    [{ liveResetAt: 5000 }, [marker('reset-b', 6000)]],
    [liveReset, [lateMarker, marker('reset-b', 5500)]],
    [liveReset, [lateMarker, marker('reset-b', 6500)]],
    [liveReset, [lateMarker, raw('x', 5000)]],
    [liveReset, [lateMarker, raw('x', 6000)]],
    [liveReset, [lateMarker, raw('x', 4999, {}, [5, 500000000])]],
    [{ liveResetAt: 5000 }, [raw('x', 6000, tagged('id:retired'))]],
    [{ liveResetAt: 6000 }, [m, raw('x', 5000, tagged(''))]],
    [{ liveResetAt: '2026-01-01' }, []], [{ liveResetEventId: 'reset-a' }, []],
    [{}, [raw('x', 11000)]], [{}, [raw('x', null, { clientCreatedAt: 1000 })]],
    [{}, [raw('x', 1000, { liveStatsVersion: 1 })]]
  ]) assert.throws(() => history(game, rows), { code: 'failed-precondition' });
});

test('T3c: a fixed nonce binds actor, exact versions, all ordered choices, and the result serve', () => {
  const nonce = '00000000-0000-4000-8000-000000000000';
  const evidence = {
    uid: 'owner', grant: ['owner', '', [1, 0], null], path: 'teams/team/games/game', gameVersion: [2, 0],
    rowVersions: [['teams/team/games/game/liveEvents/retired', [1, 1000]]],
    catalog: [['teams/team/statTrackerConfigs/a', [2, 0]], ['teams/team/statTrackerConfigs/b', [2, 0]]],
    priorEpoch: '', state: { homeScore: 0, awayScore: 1, choices: ['1', '2', '3', '4', '5', '6'], volleyball: false, serve: null }
  };
  const bind = (patch) => bindConfirmation({ ...evidence, ...patch }, nonce);
  const base = bind();
  assert.deepEqual(bind(), base);
  for (const patch of [
    { uid: 'other' }, { path: 'teams/other/games/game' }, { gameVersion: [2, 1] },
    { grant: ['email', '', [1, 0], null] }, { grant: ['owner', '', [1, 0], [1, 0]] },
    { grant: ['owner', '', [1, 1], null] }, { priorEpoch: 'time:5000.001' },
    { rowVersions: [[evidence.rowVersions[0][0], [1, 1001]]] },
    { rowVersions: [['teams/team/games/game/liveEvents/other', [1, 1000]]] },
    { rowVersions: [['teams/team/games/game/events/retired', [1, 1000]]] },
    { catalog: [...evidence.catalog].reverse() },
    { catalog: [[evidence.catalog[0][0], [2, 1]], evidence.catalog[1]] },
    { state: { ...evidence.state, awayScore: 2 } },
    { state: { ...evidence.state, choices: ['1', 'second', '3', '4', '5', '6'] } },
    { state: { ...evidence.state, choices: ['1', '2', '3', '4', '5', 'sixth'] } },
    { state: { ...evidence.state, volleyball: true, serve: 'home' } }
  ]) {
    const changed = bind(patch);
    assert.notEqual(changed.revision, base.revision);
    assert.notEqual(changed.resetId, base.resetId);
  }
  assert.notEqual(bind({ state: { ...evidence.state, serve: 'home' } }).resetId, base.resetId);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

function readerHarness() {
  const path = 'teams/team/games/game';
  let identity = { uid: 'uid', disabled: false, emailVerified: false };
  let owner = 'uid';
  let profile;
  let version = 10;
  let attempts = 1;
  let nextFresh;
  let nextScan;
  let config;
  let afterAttempt;
  let seen = [];
  const versionAt = (seconds, nanoseconds = 0) => ({ seconds, nanoseconds });
  const readTime = versionAt(60);
  const snap = (path, data, version = 10) => ({
    ref: { path }, id: path.split('/').at(-1), exists: !!data, data: () => data,
    readTime, createTime: data && versionAt(1), updateTime: data && versionAt(version)
  });
  const grants = () => [snap('teams/team', { ownerId: owner }, version), snap('users/uid', profile, version)];
  const firestore = {
    doc: (path) => ({ path }),
    collection(path) {
      return { path, orderBy() { return this; }, limit() { return this; }, isEqual(q) { return q === this; } };
    },
    async getAll() {
      seen.push('fresh');
      const hook = nextFresh;
      nextFresh = null;
      await hook?.();
      return grants();
    },
    async runTransaction(cb) {
      let result;
      for (let i = 0; i < attempts; i++) {
        result = await cb({
          async getAll() { seen.push('grants'); return grants(); },
          async get(ref) {
            seen.push(ref.path);
            if (ref.path === path) return snap(path, { ...fixture, homeScore: 1, awayScore: 0 });
            if (ref.path.endsWith('/privatePlayerStats') && nextScan) {
              const hook = nextScan;
              nextScan = null;
              await hook();
            }
            const docs = config && ref.path.endsWith('/statTrackerConfigs')
              ? [snap(ref.path + '/config', config)] : [];
            return { query: ref, readTime, size: docs.length, empty: docs.length === 0, docs };
          }
        });
        if (i + 1 < attempts) afterAttempt?.();
      }
      return result;
    }
  };
  const handler = createDiscardTrackingAttempt({
    enabled: true, HttpsError, firestore, documentId: () => '__name__',
    getAuth: () => ({ async getUser() { seen.push('auth'); return identity; } }),
    assertSensitiveEmailVerified: async () => { seen.push('policy'); return { allowed: true, verified: true }; },
    nonce: () => '00000000-0000-4000-8000-000000000001'
  });
  const context = { auth: { uid: 'uid', token: { firebase: { sign_in_provider: 'custom' },
    auth_time: Math.floor(Date.now() / 1000) - 2 } } };
  return {
    call: (data = input) => handler(data, context),
    context, get identity() { return identity; }, set identity(v) { identity = v; },
    set nextScan(hook) { nextScan = hook; }, set nextFresh(hook) { nextFresh = hook; },
    changeGrant(value) { owner = value; version++; },
    addProfile() { profile = { isAdmin: false }; },
    set attempts(v) { attempts = v; },
    get config() { return config; }, set config(v) { config = v; },
    set afterAttempt(hook) { afterAttempt = hook; },
    get seen() { return seen; }, resetSeen() { seen = []; }
  };
}

test('T2a: current UID owner needs neither email nor profile; authorization gates every target read', async () => {
  const h = readerHarness();
  assert.equal((await h.call()).result, 'ready');
  assert.deepEqual(h.seen.slice(0, 4), ['auth', 'policy', 'grants', 'teams/team/games/game']);
  assert.deepEqual(h.seen.slice(-3), ['fresh', 'auth', 'policy']);
  for (const data of [{ ...input, teamId: '../team' }, { ...input, role: 'owner' }, { ...input, gameId: 'shared::game' }]) {
    h.resetSeen();
    await assert.rejects(h.call(data), { code: 'invalid-argument' });
    assert.deepEqual(h.seen, []);
  }
  h.changeGrant('other');
  h.resetSeen();
  await assert.rejects(h.call(), { code: 'permission-denied' });
  assert.deepEqual(h.seen, ['auth', 'policy', 'grants']);
  h.resetSeen();
  h.identity = { ...h.identity, email: 'test@preview.invalid', emailVerified: false };
  Object.assign(h.context.auth.token, { email: h.identity.email, email_verification_exempt: true });
  await assert.rejects(h.call(), { code: 'permission-denied' });
  assert.deepEqual(h.seen, ['auth']);
});

test('T2b: a held scan cannot borrow independent success or carry invalid identity to handoff', async () => {
  for (const rejectRead of [false, true]) {
    const h = readerHarness();
    const entered = deferred();
    const unblock = deferred();
    h.nextScan = () => { entered.resolve(); return unblock.promise; };
    const first = h.call();
    await entered.promise;
    assert.equal((await h.call()).result, 'ready');
    h.identity = { ...h.identity, disabled: true };
    if (rejectRead) unblock.reject(new Error('private path'));
    else unblock.resolve();
    await assert.rejects(first, { code: 'unauthenticated', message: 'Sign in again to continue.' });
  }
  const h = readerHarness();
  const entered = deferred();
  const unblock = deferred();
  h.nextFresh = () => { entered.resolve(); return unblock.promise; };
  const first = h.call();
  await entered.promise;
  const second = h.call();
  h.addProfile(); // Missing versus existing profile is itself bound at handoff.
  unblock.resolve();
  await assert.rejects(first, { code: 'aborted' });
  const later = await second.catch((error) => error);
  assert.ok(later.code === 'aborted' || later.result === 'ready');
  assert.equal((await h.call()).result, 'ready');
});

test('T2b: retry re-reads authority and failures do not look empty', async () => {
  const h = readerHarness();
  h.attempts = 2;
  const baseline = await h.call();
  assert.equal(h.seen.filter((key) => key === 'grants').length, 2);
  assert.equal(h.seen.filter((key) => key === 'auth').length, 5);
  assert.equal(baseline.result, 'ready');
  h.nextScan = () => { h.changeGrant('other'); };
  await assert.rejects(h.call(), { code: 'permission-denied' });
  h.changeGrant('uid');
  h.attempts = 1;
  for (const boundary of ['nextScan', 'nextFresh']) {
    h[boundary] = () => { throw new Error('private document'); };
    await assert.rejects(h.call(), { code: 'internal', message: 'Tracking attempt preview could not be completed.' });
  }
  h.nextFresh = () => { h.identity = { ...h.identity, tokensValidAfterTime: 'not-a-date' }; };
  await assert.rejects(h.call(), { code: 'internal' });
});

test('Classic config lookup matches the normalized document spread for accepted catalog selections', async () => {
  const { normalizeStatTrackerConfig } = await import('../../js/stat-leaderboards.js');
  const { resolveLiveStatConfig } = await import('../../js/live-game-state.js');
  const { getSportPeriodLabels } = await import('../../js/live-sport-config.js');
  for (const sport of ['Soccer', 'basketball', 'volleyball', 'ice hockey', 'custom']) {
    for (const assignment of [undefined, null, '', 'a', 'b']) {
      for (const columns of [[], [''], ['GOALS']]) {
        for (const configPeriods of [undefined, null, [], ['First', { label: ' Next ' }]]) {
          for (const storedId of [{}, { id: 'b' }, { id: null }, { id: 'a' }]) {
            const game = { sport, statTrackerConfigId: assignment };
            const team = { sport };
            const catalog = [
              doc('a', { name: 'A', baseType: sport, columns: ['A'] }),
              doc('b', { name: 'B', baseType: sport, columns, periods: configPeriods, ...storedId })
            ];
            const configs = catalog.map(({ id, data }) => normalizeStatTrackerConfig({ id, ...data }));
            const config = resolveLiveStatConfig({ configs, game, team });
            const expected = getSportPeriodLabels({ game, team, config });
            if (Object.hasOwn(storedId, 'id') && storedId.id !== 'b') {
              assert.throws(() => resolve(game, team, catalog), { code: 'failed-precondition' });
            } else {
              assert.deepEqual(resolvePeriods(game, team, catalog).choices, expected);
              assert.equal(resolve({ ...game, period: expected[0] }, team, catalog).activity, false);
            }
          }
        }
      }
    }
  }
});

test('transaction retry uses the changed second label even if the fixture and first label stay the same', async () => {
  const h = readerHarness();
  h.config = { name: 'Custom', columns: ['PTS'], periods: ['Q1', 'Half 2'] };
  const first = await h.call();
  h.attempts = 2;
  h.afterAttempt = () => { h.config = { ...h.config, periods: ['Q1', 'Next'] }; };
  const retried = await h.call();
  assert.equal(retried.result, 'ready');
  assert.notEqual(retried.revision, first.revision);
  assert.notEqual(retried.resetId, first.resetId);
  h.attempts = 1;
  assert.deepEqual(await h.call(), retried);
});

test('a late Classic reset marker still identifies its retired plays after a Standard reset', async () => {
  const { resetStandardTrackerData } = await import('../../js/track-finish.js');
  let game = { ...fixture, liveResetAt: 5000, liveResetEventId: 'a' };
  const marker = (id, timestamp) => ({
    id, created: [timestamp / 1000, 0],
    data: { type: 'reset', createdAt: timestamp, period: 'Q1', homeScore: 0, awayScore: 0, gameClockMs: 0 }
  });
  const play = (id, epoch, timestamp, created) => ({
    id, created, data: { type: 'stat', createdAt: timestamp, playerId: 'p', statKey: 'foul', value: 1,
      liveStatsVersion: 1, liveStatsEpoch: 'id:' + epoch }
  });
  const late = marker('a', 6000);
  const retired = play('old', 'a', 5500, [5, 500000000]);
  const check = (rows) => resolveHistory(game, resolve(game), rows, [], [11, 0]);
  assert.equal(check([late, retired]).activity, true);
  await resetStandardTrackerData({
    teamId: 'team', gameId: 'game', expectedEpoch: 'id:a', resetEventId: 'b', resetAt: 9000,
    doc: () => 'game', collection: () => 'book', getDocs: async () => ({ docs: [] }),
    runTransaction: (_db, cb) => cb({
      get: async () => ({ data: () => game }),
      update: (_ref, patch) => { game = { ...game, ...patch }; }
    })
  });
  for (const a of [late, marker('a', 4900)]) {
    assert.deepEqual(check([a, retired]), { activity: false, priorEpoch: 'id:b' });
    assert.deepEqual(check([a, retired, play('new', 'b', 9500, [9, 500000000])]),
      { activity: true, priorEpoch: 'id:b' });
  }
  assert.equal(check([marker('older', 3000), late, retired]).activity, false);
  for (const rows of [
    [late, retired, marker('intervening', 5750)],
    [late, retired, marker('tied', 5500)],
    [late, retired, marker('tied', 6000)],
    [late, { ...retired, created: [9, 0] }],
    [late, play('wrong', 'b', 5500, [5, 0])],
    [late, marker('older', 3000), retired, play('backwards', 'older', 5700, [5, 800000000])],
    [late, marker('older', 3000), retired, play('same-millisecond', 'older', 5500, [5, 500000000])]
  ]) assert.throws(() => check(rows), { code: 'failed-precondition' });
});

test('mutable logs require a Classic type, compatible sport and timestamp before the read', async () => {
  const { buildTrackerEventDocument } = await import('../../apps/app/src/lib/statTrackingEvent.ts');
  const check = (sport, data) => resolveHistory({}, resolve({ sport }), [], [{ book: 'events', id: 'finish-log-000001', data }], [11, 0]);
  const event = { timestamp: 1000, text: 'Log', gameTime: '0:00', period: 'Set 1', playerId: null,
    statKey: null, value: null, isOpponent: false, createdBy: 'uid' };
  assert.equal(check('basketball', event).activity, true); // Legacy untyped event.
  assert.equal(check('basketball', { ...event, type: 'game_log' }).activity, true);
  assert.equal(check('volleyball', { ...event, type: 'volleyball' }).activity, true);
  for (const type of ['baseball', 'football_play', 'football_score', 'unrecognized', 'volleyball']) {
    assert.throws(() => check('basketball', { ...event, type }), { code: 'failed-precondition' });
  }
  for (const timestamp of [1000, 10999, 11000, 12000]) {
    const foul = buildTrackerEventDocument({ text: 'Foul', timestamp, undoData: { type: 'foul' } }, { uid: 'uid' });
    if (timestamp < 11000) assert.equal(check('basketball', foul).activity, true);
    else assert.throws(() => check('basketball', foul), { code: 'failed-precondition' });
  }
});

test('volleyball broadcasts match the producer for both servers, current and retired', async () => {
  const { applyVolleyballServeOutcome } = await import('../../js/live-scorekeeping-volleyball.js');
  const game = { sport: 'volleyball' };
  const reset = { ...game, liveResetAt: 5000 };
  const check = (game, data) => resolveHistory(game, resolve(game),
    [{ id: 'play', created: [1, 0], data: { ...data, type: 'volleyball', createdAt: 1000, gameClockMs: 0 } }], [], [11, 0]);
  for (const servingTeam of ['home', 'away']) {
    for (const outcome of ['ace', ...['_', '-', ' '].flatMap(s => ['service'+s+'error', 'home'+s+'point', 'away'+s+'point'])]) {
      for (const homeScore of [0, 1, 9, 15]) {
        for (const awayScore of [0, 1, 8, 20]) {
          const play = applyVolleyballServeOutcome({ servingTeam, homeScore, awayScore }, outcome);
          assert.equal(check(game, play).activity, true);
          assert.equal(check(reset, play).activity, false);
        }
      }
    }
  }
  assert.throws(() => applyVolleyballServeOutcome({}, 'unknown'), /Unknown volleyball outcome/);
  const ace = applyVolleyballServeOutcome({}, 'ace');
  const error = applyVolleyballServeOutcome({ servingTeam: 'away' }, 'service error');
  const away = applyVolleyballServeOutcome({ awayScore: 1 }, 'away-point');
  for (const bad of [
    { ...ace, outcome: 'unknown' }, { ...ace, pointWinner: 'away' }, { ...ace, sideOut: true },
    { ...ace, homeScore: 0 }, { ...error, sideOut: false }, { ...away, outcome: 'home_point' }
  ]) {
    for (const fixture of [game, reset]) assert.throws(() => check(fixture, bad), { code: 'failed-precondition' });
  }
  assert.throws(() => check({ sport: 'basketball' }, ace), { code: 'failed-precondition' });
  for (const type of ['baseball', 'football_play', 'football_score']) {
    assert.throws(() => resolveHistory(reset, resolve(reset),
      [{ id: 'unsupported', created: [1, 0], data: { ...ace, type, createdAt: 1000, gameClockMs: 0 } }], [], [11, 0]),
    { code: 'failed-precondition' });
  }
});

const refusal = { code: 'failed-precondition' };
const evidenceTime = [11, 0];
const liveRow = (data, id = 'play', created = [3, 0]) => ({
  id, created, data: { createdAt: 3000, ...data }
});
const inspectClassic = (game, rows, mutable = []) =>
  resolveHistory(game, resolve(game), rows, mutable, evidenceTime);

test('T3: lineup identity is unique across saved and broadcast lists', () => {
  const clock = { period: 'Q1', gameClockMs: 0, homeScore: 0, awayScore: 0 };
  const valid = { onCourt: ['a'], bench: [{ playerId: 'b' }] };
  for (const type of ['lineup', 'reset', 'substitution']) {
    const play = { ...clock, type, ...valid };
    assert.equal(inspectClassic({}, [liveRow(play)]).activity, type !== 'reset');
    for (const lists of [
      { onCourt: ['a', { id: 'a' }] }, { bench: ['b', { playerId: 'b' }] },
      { bench: [{ id: 'a', playerId: 'a' }] }, { bench: [{ id: 'b', playerId: 'a' }] },
      { bench: ['bad/id'] }
    ]) assert.throws(() => inspectClassic({}, [liveRow({ ...play, ...lists })]), refusal);
  }
  for (const liveLineup of [
    { onCourt: ['a', 'a'], bench: [] }, { onCourt: [], bench: ['b', 'b'] },
    { onCourt: ['a'], bench: ['a'] }
  ]) assert.throws(() => resolve({ liveLineup }), refusal);
});

test('T3: producer goals, sparse and broadcast stats, Hub previous scores and shared sport fields', async () => {
  const { applyGoalSportScore, buildGoalSportEvent } = await import('../../js/live-scorekeeping-goal-sports.js');
  const { createBaseballLiveState } = await import('../../js/live-scorekeeping-baseball.js');
  for (const liveResetAt of [undefined, 5000]) {
    const game = { sport: 'soccer', liveResetAt };
    const check = (play) => inspectClassic(game, [liveRow(play)]).activity;
    const valid = (play) => assert.equal(check(play), liveResetAt === undefined);
    const invalid = (play) => assert.throws(() => check(play), refusal);
    for (const teamSide of ['home', 'away']) for (const n of [0, 1, 7, 12]) {
      for (const player of [null, { id: 'scorer', name: 'Player' }]) {
        const goal = buildGoalSportEvent({ ...applyGoalSportScore({ homeScore: n, awayScore: n }, teamSide), teamSide, player });
        valid(goal);
        for (const change of [{ value: 'bad' }, { value: -1 }, { teamSide: 'bad' },
          { isOpponent: !goal.isOpponent }, { [teamSide + 'Score']: 0 }, { statKey: {} }, { playerId: [] }]) {
          invalid({ ...goal, ...change });
        }
      }
    }
    const sparse = { type: 'stat', stat: 'Foul', value: -1, period: 'H1', playerId: 'p' };
    valid(sparse);
    for (const playerId of [undefined, [], {}, 'bad/id']) invalid({ ...sparse, isOpponent: true, playerId });
    valid({ type: 'stat', statKey: 'foul', value: -1, isOpponent: true });
    invalid({ type: 'stat', statKey: 'foul', value: 1, isOpponent: true, playerId: {} });
    const hub = { type: 'score_update', homeScore: 1, awayScore: 0 };
    valid(hub);
    valid({ ...hub, previousHomeScore: null, previousAwayScore: 0 });
    for (const previous of ['bad', -1, 1.5, {}, []]) {
      for (const field of ['previousHomeScore', 'previousAwayScore']) invalid({ ...hub, [field]: previous });
    }
    const clock = { homeScore: 0, awayScore: 0, period: 'H1', gameClockMs: 0 };
    for (const type of ['clock_start', 'clock_pause', 'clock_sync', 'period_change', 'reset', 'undo']) {
      const play = { ...clock, type, description: type };
      assert.equal(check({ ...play, baseballState: null }), type !== 'reset' && !liveResetAt);
      invalid({ ...play, baseballState: createBaseballLiveState() });
      invalid({ ...play, sport: 'football' });
      invalid({ ...play, footballState: {} });
    }
    const vUndo = { ...clock, type: 'undo', sport: 'volleyball', servingTeam: 'away', description: 'Undo' };
    assert.equal(inspectClassic({ ...game, sport: 'volleyball' }, [liveRow(vUndo)]).activity, !liveResetAt);
    if (!liveResetAt) invalid(vUndo);
    else valid(vUndo);
    invalid({ ...vUndo, servingTeam: {} });
  }
  const projected = { type: 'goal', text: 'Goal', timestamp: 3000, playerId: null, statKey: 'goals', value: 1 };
  const check = (data) => inspectClassic({}, [], [{ book: 'events', id: 'finish-log-000001', data }]).activity;
  assert.equal(check(projected), true);
  for (const patch of [{ statKey: null }, { value: null }, { value: -1 }]) {
    assert.throws(() => check({ ...projected, ...patch }), refusal);
  }
});

test('T3: participation evidence agrees in both stat books', () => {
  for (const book of ['aggregatedStats', 'privatePlayerStats']) {
    const check = (data) => inspectClassic({}, [], [{ book, id: 'p', data }]).activity;
    for (const data of [{ participated: true, participationStatus: 'appeared' },
      { participated: false, didNotPlay: true, participationStatus: 'did-not-appear' },
      { participationStatus: 'appeared' }, { stats: {} }]) assert.equal(check(data), true);
    for (const data of [{ participated: true, didNotPlay: true },
      { participated: true, participationStatus: 'did-not-appear' }, { participationStatus: 'invalid' },
      { participated: false, participationStatus: 'appeared' }, { didNotPlay: true, participationStatus: 'appeared', stats: {} }]) {
      assert.throws(() => check(data), refusal);
    }
  }
});

test('T3: both tracker start stamps are bounded by the game snapshot read time', () => {
  const at = (ms) => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms });
  for (const field of ['liveStartedAt', 'trackingStartedAt']) {
    const check = (value) => resolveGame({ ...fixture, [field]: value }, {}, ids, [], evidenceTime).activity;
    for (const v of [undefined, null]) assert.equal(check(v), false);
    for (const v of [3000, at(3000), at(11000)]) assert.equal(check(v), true);
    for (const v of [12000, at(12000), at(11001)]) assert.throws(() => check(v), refusal);
  }
});

test('T3b: generated timelines distinguish markerless epochs, ties, gaps and overlaps', async () => {
  const { liveStatsMetadata } = await import('../../js/live-aggregate-stats.js');
  const { buildLiveResetEvent } = await import('../../js/live-tracker-reset.js');
  const play = (id, time, created, epoch) => liveRow({
    type: 'stat', stat: 'Foul', value: 1, playerId: 'p', period: 'Q1', createdAt: time,
    ...(epoch === undefined ? {} : liveStatsMetadata(epoch ? { liveResetAt: epoch } : {}))
  }, id, [created / 1000 | 0, (created % 1000) * 1e6]);
  const game = { liveResetAt: 9000, liveResetEventId: 'b' };
  // Ordered baseline and all delivery permutations of the same evidence with
  // optional untagged rows. Missing tags do not resolve a known contradiction.
  for (const a of [0, 1000, 2000, 2500]) for (const b of [0, 1000, 2000, 2500]) {
    for (const firstTime of [1800, 2200, 3000]) for (const t of [3000, 3500, 4000]) for (const created of [900, 1500, 2300, 2800]) {
      for (const gap of [[], [play('legacy', 2800, 2800)]]) {
        const first = play('x', firstTime, created, a);
        const second = play('y', t, t, b);
        const ordered = [first, ...gap, second].sort((x, y) => x.data.createdAt - y.data.createdAt);
        const prove = (rows) => {
          if (a >= firstTime || b < a || (b > a && Math.max(firstTime, created) >= b)) {
            assert.throws(() => inspectClassic(game, rows), refusal);
          } else {
            assert.deepEqual(inspectClassic(game, rows), { activity: false, priorEpoch: 'id:b' });
          }
        };
        prove(ordered);
        prove([...ordered].reverse());
        prove([second, first, ...gap]);
      }
    }
  }
  const a = { liveResetAt: 5000, liveResetEventId: 'a' };
  const early = liveRow({ ...buildLiveResetEvent({}), createdAt: 4000 }, 'a', [4, 0]);
  const claimsA = play('x', 3000, 3000);
  Object.assign(claimsA.data, liveStatsMetadata(a));
  assert.throws(() => inspectClassic(a, [claimsA, early]), refusal);
  for (const time of [3000, 6000]) assert.throws(() => inspectClassic(a, [play('a', time, time)]), refusal);
});

test('T3b: delayed broadcasts need both timestamps before a matching early reset marker', () => {
  const stamp = (ms) => [Math.floor(ms / 1000), (ms % 1000) * 1e6];
  const marker = (id, time) => liveRow({
    type: 'reset', eventId: id, period: 'Q1', gameClockMs: 0,
    homeScore: 0, awayScore: 0, createdAt: time
  }, id, stamp(time));
  const game = { liveResetAt: 5000, liveResetEventId: 'a' };
  const times = [3999, 4000, 4001, 4999, 5000, 5001, 5999, 6000, 6001];
  for (const matchingTime of [undefined, 4000, 5000, 6000]) {
    for (const withOlder of [false, true]) {
      const markers = [
        ...(withOlder ? [marker('older', 3500)] : []),
        ...(matchingTime === undefined ? [] : [marker('a', matchingTime)])
      ];
      for (const requested of times) for (const committed of times.filter((ms) => ms >= requested)) {
        const score = liveRow({ type: 'score_update', homeScore: 1, awayScore: 0, createdAt: requested },
          'hub-score', stamp(committed));
        const cutoff = matchingTime === 4000 ? 4000 : 5000;
        for (const rows of [[...markers, score], [score, ...markers.slice().reverse()]]) {
          const check = () => inspectClassic(game, rows);
          const context = JSON.stringify({ matchingTime, withOlder, requested, committed });
          if (requested === 5000 || requested === matchingTime ||
              (requested < 5000 && committed >= cutoff)) {
            assert.throws(check, refusal, context);
          } else {
            assert.deepEqual(check(), { activity: requested > 5000, priorEpoch: 'id:a' }, context);
          }
        }
      }
    }
  }
});

test('Classic preview counts a legacy fallback clock only when both modern aliases are nullish', async () => {
  const { buildPersistedResumeClockState, deriveResumeClockState } = await import('../../js/live-tracker-resume.js');
  const assign = (field, value) => value === undefined ? {} : { [field]: value };
  for (const liveClockMs of [undefined, null, 0, 1350]) {
    for (const gameClockMs of [undefined, null, 0, 2500]) {
      for (const clock of [undefined, null, 0, ...Array.from({ length: 40 }, (_, i) => (i + 1) * 930)]) {
        const game = { period: 'Q1', ...assign('liveClockMs', liveClockMs),
          ...assign('gameClockMs', gameClockMs), ...assign('clock', clock) };
        const resumed = deriveResumeClockState([], undefined, buildPersistedResumeClockState(game));
        // Keep counting independent positive modern evidence, even if the other
        // modern alias masks it on resume. The legacy fallback is not independent.
        const otherModernEvidence = liveClockMs === 0 && gameClockMs > 0;
        assert.equal(resolve(game).activity, resumed.clock > 0 || otherModernEvidence, JSON.stringify(game));
      }
    }
  }
  for (const clock of ['', '9300', false, -1, Infinity, {}]) {
    assert.throws(() => resolve({ period: 'Q1', clock, liveClockMs: null }), refusal);
    assert.equal(resolve({ period: 'Q1', clock, gameClockMs: 0 }).activity, false);
  }
});

test('a Hub foul survives either Classic resume and an interrupted Finish before the first period', async () => {
  const { readFileSync } = require('node:fs');
  const { runInNewContext } = require('node:vm');
  const { buildResumeLogFromLiveEvents } = await import('../../js/live-tracker-resume.js');
  const { buildFinishCompletionPlan } = await import('../../js/live-tracker-finish.js');
  const { buildTrackLiveResumeState } = await import('../../js/track-live-state.js');
  const source = readFileSync(require('node:path').join(__dirname, '../../track-live.html'), 'utf8');
  const projection = source.match(/epochWrites\.push\(\{ kind: 'set', ref: eventRef, data: (\{[\s\S]*?\}) \}\);/);
  assert.ok(projection, 'Track Live finish-log write projection');
  const id = 'finish-log-000001';
  for (const period of [null, 'Q1', 'OT']) {
    const hubEvent = { type: 'stat', period, gameClockMs: 0, homeScore: 0, awayScore: 0,
      playerId: 'p', playerName: 'Player', statKey: 'fouls', value: 1, isOpponent: false,
      description: 'Player +1 Foul', createdAt: 3000 };
    const game = { sport: 'basketball' };
    const history = [liveRow(hubEvent)];
    const log = buildResumeLogFromLiveEvents([hubEvent]);
    const [standard] = buildFinishCompletionPlan({ log, currentUserUid: 'manager' }).eventWrites;
    const [entry] = buildTrackLiveResumeState({ liveEvents: [hubEvent] }).gameLog;
    // JSON round-trip converts the VM object to the same realm as the Firestore reader.
    const trackLive = JSON.parse(JSON.stringify(runInNewContext('(' + projection[1] + ')', {
      entry, currentUser: { uid: 'manager' }
    })));
    assert.equal(inspectClassic(game, history).activity, true);
    for (const data of [standard.data, trackLive]) {
      assert.equal(data.period, period ?? '');
      const row = { book: 'events', id, data };
      assert.equal(inspectClassic(game, history, [row]).activity, true);
      assert.equal(inspectClassic(game, [], [row]).activity, true);
      for (const bad of [' ', 0, {}]) {
        assert.throws(() => inspectClassic(game, history, [{ ...row, data: { ...data, period: bad } }]), refusal);
      }
      assert.throws(() => inspectClassic(game, [liveRow({ ...hubEvent, period: '' })], [row]), refusal);
      assert.throws(() => resolve({ ...game, period: '' }), refusal);
      assert.throws(() => inspectClassic(game, [], [{ ...row, id: 'not-finish-log', data: { ...data, period: '' } }]), refusal);
    }
  }
});

test('T4/T8: proven reset history orders exact SDK timestamps and independent write versions', () => {
  const { Timestamp } = require('firebase-admin/firestore');
  const { strictlyBeforeReset } = require('../tracking-attempt-classic.cjs');
  const stamp = new Timestamp(100, 100000);
  const marker = { id: 'proof-boundary', created: [100, 101000], version: [100, 101000], data: { createdAt: stamp } };
  const game = { liveResetEventId: marker.id, liveResetAt: stamp };
  const read = (rows, nanos = 200000) => resolveHistory(game, { activity: false }, rows, [], [100, nanos], marker);
  const old = { id: 'markerless', created: [100, 99000], version: [100, 100000], data: {
    createdAt: new Timestamp(100, 99000), type: 'score_update', homeScore: 1, awayScore: 0,
    liveStatsVersion: 1, liveStatsEpoch: 'id:retired-older-attempt'
  } };
  assert.equal(strictlyBeforeReset(old, marker), true);
  assert.deepEqual(read([old, marker]), { activity: false, priorEpoch: 'id:proof-boundary' });
  assert.throws(() => read([old, marker], 101000), { code: 'internal' });
  for (const row of [
    { ...old, version: [100, 101001] },
    { ...old, created: [100, 102000], version: [100, 103000] },
    { ...old, data: { ...old.data, createdAt: stamp } },
    { ...old, data: { ...old.data, createdAt: 100000 } }
  ]) {
    assert.equal(strictlyBeforeReset(row, marker), false);
    assert.throws(() => read([row, marker]), { code: 'failed-precondition' });
  }
  const current = { ...old, id: 'new', created: [100, 130000], version: [100, 130000], data: {
    ...old.data, createdAt: new Timestamp(100, 120000), liveStatsEpoch: 'id:proof-boundary'
  } };
  assert.ok(read([old, marker, current]).activity);
});
