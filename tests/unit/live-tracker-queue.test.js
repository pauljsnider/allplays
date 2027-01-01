import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { prepareFinishPlanForSave } from '../../js/live-tracker-finish.js';
import { persistLiveEpochWrites } from '../../js/live-aggregate-persistence.js';
import { addEventWritesToBatch, addAggregatedStatsWritesToBatch } from '../../js/live-tracker-save-complete.js';
import {
  buildLiveTrackerPendingFinishStorageKey,
  buildLiveTrackerQueueStorageKey,
  buildLiveTrackerStateStorageKey,
  createBoundFinishStore,
  readPersistedLiveTrackerPendingFinish,
  readPersistedLiveTrackerQueue,
  readPersistedLiveTrackerState,
  writePersistedLiveTrackerPendingFinish,
  writePersistedLiveTrackerQueue,
  writePersistedLiveTrackerState
} from '../../js/live-tracker-queue.js';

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

describe('live tracker queue persistence', () => {
  it('builds a stable storage key per team and game', () => {
    expect(buildLiveTrackerQueueStorageKey('team-1', 'game-9')).toBe('liveTrackerPendingQueue:team-1:game-9');
    expect(buildLiveTrackerPendingFinishStorageKey('team-1', 'game-9')).toBe('liveTrackerPendingFinish:team-1:game-9');
    expect(buildLiveTrackerStateStorageKey('team-1', 'game-9')).toBe('liveTrackerState:team-1:game-9');
    expect(buildLiveTrackerQueueStorageKey('', 'game-9')).toBe('');
    expect(buildLiveTrackerPendingFinishStorageKey('', 'game-9')).toBe('');
    expect(buildLiveTrackerStateStorageKey('', 'game-9')).toBe('');
  });

  it('round-trips persisted pending events and clears storage when empty', () => {
    const storage = createStorage();
    const queue = [
      { type: 'stat', statKey: 'pts', value: 2 },
      { type: 'lineup', onCourt: ['p1', 'p2', 'p3', 'p4', 'p5'] }
    ];

    writePersistedLiveTrackerQueue(storage, 'team-1', 'game-9', queue);
    expect(readPersistedLiveTrackerQueue(storage, 'team-1', 'game-9')).toEqual(queue);

    writePersistedLiveTrackerQueue(storage, 'team-1', 'game-9', []);
    expect(storage.removeItem).toHaveBeenCalledWith('liveTrackerPendingQueue:team-1:game-9');
    expect(readPersistedLiveTrackerQueue(storage, 'team-1', 'game-9')).toEqual([]);
  });

  it('ignores malformed persisted queue payloads', () => {
    const storage = createStorage();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    storage.state['liveTrackerPendingQueue:team-1:game-9'] = '{bad json';

    expect(readPersistedLiveTrackerQueue(storage, 'team-1', 'game-9')).toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('round-trips and clears a pending finalization intent', () => {
    const storage = createStorage();
    const pendingFinish = {
      version: 1,
      queuedAt: 123,
      finishPlan: {
        updateReportSummary: true,
        finalHome: 10,
        finalAway: 8,
        eventWrites: [{ data: { text: 'Bucket' } }],
        aggregatedStatsWrites: [],
        gameUpdate: { homeScore: 10, awayScore: 8, status: 'completed', summary: '' }
      }
    };

    writePersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9', pendingFinish);
    expect(readPersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9')).toEqual(pendingFinish);

    writePersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9', null);
    expect(storage.removeItem).toHaveBeenCalledWith('liveTrackerPendingFinish:team-1:game-9');
    expect(readPersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9')).toBeNull();
  });

  it.each([
    [undefined, ''], [undefined, 'Old report'], [false, 'Old report'],
    [1, 'Old report'], ['true', 'Old report'], [true, undefined], [true, 9],
    [true, ''], [true, '  First\nSecond  ']
  ])('replays only explicit string summaries (marker %j, value %j)', (marker, summary) => {
    const storage = createStorage();
    const otherWrites = {
      homeScore: 10, awayScore: 8, status: 'completed', liveStatus: 'completed'
    };
    const envelope = { version: 1, queuedAt: 123, finishPlan: {
      updateReportSummary: marker,
      statsEpoch: 'epoch',
      eventWrites: [{ data: { eventId: 'finish-log-000001' } }],
      aggregatedStatsWrites: [{ playerId: 'p1', data: { pts: 2 }, privateData: { effort: 1 } }],
      gameUpdate: { ...otherWrites, summary }
    } };
    const allowed = marker === true && typeof summary === 'string';
    const expected = {
      ...envelope, finishPlan: {
        ...envelope.finishPlan, updateReportSummary: allowed,
        gameUpdate: allowed ? { ...otherWrites, summary } : otherWrites
      }
    };
    const save = value => writePersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9', value);
    const load = () => readPersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9');
    save(envelope);
    expect(load()).toEqual(expected);
    expect(envelope.finishPlan.gameUpdate).toHaveProperty('summary', summary);
    save(load());
    expect(load()).toEqual(expected);
  });

  it('ignores malformed pending finalization payloads', () => {
    const storage = createStorage();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    storage.state['liveTrackerPendingFinish:team-1:game-9'] = '{bad json';

    expect(readPersistedLiveTrackerPendingFinish(storage, 'team-1', 'game-9')).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('round-trips local tracker UI state needed to resume after refresh', () => {
    const storage = createStorage();
    const trackerState = {
      version: 1,
      savedAt: 456,
      state: {
        period: 'Q3',
        clock: 185000,
        running: true,
        home: 21,
        away: 19,
        starters: ['p1'],
        bench: ['p2'],
        onCourt: ['p1'],
        stats: { p1: { pts: 8, fouls: 1, time: 120000 } },
        log: [{ text: '#1 PTS +2', period: 'Q3', clock: '03:05' }],
        subs: [],
        opp: [{ id: 'opp1', name: 'Opponent', stats: { pts: 19 } }],
        pendingOut: null,
        pendingIn: null,
        subQueue: [],
        queueMode: false,
        history: [{ action: '#1 PTS +2', home: 19, away: 19 }],
        scoreLogIsComplete: true
      }
    };

    writePersistedLiveTrackerState(storage, 'team-1', 'game-9', trackerState);

    expect(readPersistedLiveTrackerState(storage, 'team-1', 'game-9')).toEqual(trackerState);

    writePersistedLiveTrackerState(storage, 'team-1', 'game-9', null);
    expect(storage.removeItem).toHaveBeenCalledWith('liveTrackerState:team-1:game-9');
    expect(readPersistedLiveTrackerState(storage, 'team-1', 'game-9')).toBeNull();
  });

  it('ignores malformed persisted tracker state payloads', () => {
    const storage = createStorage();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    storage.state['liveTrackerState:team-1:game-9'] = '{bad json';

    expect(readPersistedLiveTrackerState(storage, 'team-1', 'game-9')).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

const owner = { uid: 'scorer', path: 'teams/team/games/game', epoch: '', generation: 1 };
const attemptId = '10000000-0000-4000-8000-000000000001';
const manifestKey = 'liveTrackerBoundFinish:v2:teams%2Fteam%2Fgames%2Fgame';
const companionKeys = ['events', 'state'].map(part => manifestKey + ':' + attemptId + ':' + part);
const legacyKeys = [buildLiveTrackerQueueStorageKey, buildLiveTrackerStateStorageKey,
  buildLiveTrackerPendingFinishStorageKey].map(key => key('team', 'game'));

function boundFixture({ storage = createStorage(), isHome = false, isSharedMirror = false,
  reportSummary, savedSummary, logCount = 501, roster = true, privateStats = false } = {}) {
  const { finishPlan } = prepareFinishPlanForSave({
    finishPlanArgs: {
      teamId: 'team', gameId: 'game', currentUserUid: owner.uid, statsEpoch: owner.epoch,
      requestedHome: 0, requestedAway: 7, isHome, isSharedMirror, reportSummary,
      sendEmail: true, recipientEmail: 'not-persisted',
      roster: roster ? [{ id: 'p1', name: 'Player '.repeat(20), num: '' }] : [],
      columns: privateStats ? ['pts', 'effort'] : ['pts'],
      statTrackerConfig: { statDefinitions: [{ label: 'Effort', id: 'effort', visibility: 'private', scope: 'player' }] },
      statsByPlayerId: privateStats ? { p1: { effort: 3 } } : {},
      opponentEntries: [{ id: 'o1', name: 'Opponent', stats: { pts: 7 } }],
      log: Array.from({ length: logCount }, (_, i) => ({
        text: 'Play ' + i, clock: '1:00', period: 'Q1', ts: i + 1,
        undoData: { streamRelativeTimestampMs: 0, videoTimestampCaptureActive: true, videoTimestampUnavailableReason: null }
      }))
    }
  });
  const first = { eventId: 'live-one', createdBy: owner.uid, liveStatsEpoch: '',
    clientCreatedAt: new Date('2026-12-31T18:30:00-06:00').toISOString(), metadata: { offsets: [0, { v: 'x' }] } };
  const queued = [first, { ...first, liveStatsVersion: 1 }];
  const uncertain = [{ ...first, eventId: 'live-two', actorUid: owner.uid }];
  writePersistedLiveTrackerQueue(storage, 'team', 'game', queued);
  writePersistedLiveTrackerState(storage, 'team', 'game', { savedAt: 123, state: { home: 0, away: 7 } });
  const input = { finishPlan, isHome, isSharedMirror,
    ...(savedSummary === undefined ? {} : { savedSummary }),
    producer: { uid: owner.uid, path: owner.path, epoch: owner.epoch, queued, uncertain,
      queueReceipt: storage.getItem(legacyKeys[0]), snapshotReceipt: storage.getItem(legacyKeys[1]) } };
  let live = owner;
  const store = (ctx = live) => createBoundFinishStore({
    storage, context: ctx, newAttemptId: () => attemptId,
    isCurrent: context => ['uid', 'path', 'epoch', 'generation'].every(k => context[k] === live[k])
  });
  return { storage, input, store, setLive: next => { live = next; } };
}

describe('inactive scorer-bound Finish store', () => {
  it.each([
    { isHome: true, privateStats: true }, { savedSummary: 'Saved' }, { isSharedMirror: true, reportSummary: '  ' },
    { logCount: 0 }, { roster: false }
  ])('returns the same frozen prepared inputs after reload: %j', options => {
    const { store, storage, input } = boundFixture(options);
    const current = store();
    const captured = current.capture(input);
    const expected = structuredClone(input.finishPlan);
    const eventIds = ['live-one', 'live-two'];
    input.finishPlan.gameUpdate.opponentStats.o1.pts = 99;
    input.producer.queued[0].metadata.offsets[0] = 42;
    const first = current.transfer(current.inspect().token, captured);
    expect(first.phase).toBe('manual-only');
    expect(first.work.events.map(row => row.eventId)).toEqual(eventIds);
    expect(first.work.events[0].metadata.offsets[0]).toBe(0);
    first.work.events.pop(); // Lost acknowledgement must not checkpoint this mutation.
    first.work.finishPlan.gameUpdate.homeScore = 99;
    const reloaded = store();
    const seen = reloaded.inspect();
    expect(seen).not.toHaveProperty('work');
    const next = reloaded.transfer(seen.token);
    expect(next.phase).toBe('manual-only');
    expect(next.work.events.map(row => row.eventId)).toEqual(eventIds);
    expect(next.work.events.every(row => row.liveStatsVersion === 1 && !Object.hasOwn(row, 'createdAt'))).toBe(true);
    expect(next.work.finishPlan).toMatchObject({
      finalHome: expected.finalHome, finalAway: expected.finalAway, statsEpoch: '',
      gameUpdate: expected.gameUpdate, updateReportSummary: expected.updateReportSummary,
      eventWrites: expected.eventWrites, aggregatedStatsWrites: expected.aggregatedStatsWrites
    });
    expect(next.work.effectiveSummary).toBe(expected.gameUpdate.summary ?? options.savedSummary);
    expect(Object.hasOwn(next.work, 'effectiveSummary')).toBe(expected.updateReportSummary || options.savedSummary !== undefined);
    expect(storage.state[manifestKey]).not.toMatch(/navigation|not-persisted/);
    const calls = [];
    const batch = { set: (ref, data) => calls.push(['set', ref, data]), delete: ref => calls.push(['delete', ref]) };
    const args = { batch, currentGameId: 'game', currentTeamId: 'team', createDocRef: (_, ...path) => path.join('/') };
    addEventWritesToBatch({ ...args, eventWrites: next.work.finishPlan.eventWrites.slice(0, 500) });
    addEventWritesToBatch({ ...args, eventWrites: next.work.finishPlan.eventWrites.slice(500), startIndex: 500 });
    addAggregatedStatsWritesToBatch({ ...args, aggregatedStatsWrites: next.work.finishPlan.aggregatedStatsWrites });
    expect(calls.slice(0, expected.eventWrites.length)).toEqual(expected.eventWrites.map(({ data }, i) =>
      ['set', 'teams/team/games/game/events/finish-log-' + String(i + 1).padStart(6, '0'), data]));
    expect(calls.slice(expected.eventWrites.length)).toEqual(options.roster === false ? [] : [
      ['set', 'teams/team/games/game/aggregatedStats/p1', expected.aggregatedStatsWrites[0].data],
      options.privateStats ? ['set', 'teams/team/games/game/privatePlayerStats/p1', expected.aggregatedStatsWrites[0].privateData]
        : ['delete', 'teams/team/games/game/privatePlayerStats/p1']
    ]);
  });

  it('keeps both legacy sources on conflict and retains a reason-only marker after discard', () => {
    const { store, storage, input } = boundFixture({ logCount: 1 });
    const current = store();
    const captured = current.capture(input);
    storage.state[legacyKeys[1]] += ' ';
    expect(current.transfer(current.inspect().token, captured).phase).toBe('transfer-incomplete');
    expect(storage.state[legacyKeys[0]]).toBe(input.producer.queueReceipt);
    expect(current.beginCleanup(current.inspect().token, 'discard').phase).toBe('cleanup-only');
    expect(current.resumeCleanup(current.inspect().token).phase).toBe('conflict');
    expect(Object.keys(JSON.parse(storage.state[manifestKey])).sort()).toEqual(['attemptId', 'path', 'phase', 'uid', 'version']);
    const restored = store();
    expect(restored.resumeCleanup(restored.inspect().token).phase).toBe('conflict');
    expect(companionKeys.every(key => !Object.hasOwn(storage.state, key))).toBe(true);
    delete storage.state[legacyKeys[0]];
    delete storage.state[legacyKeys[1]];
    expect(restored.resumeCleanup(restored.inspect().token).phase).toBe('absent');
  });
});

const invalidBoundData = [
  ['missing epoch', w => { delete w.producer.epoch; }],
  ['missing event epoch', w => { delete w.producer.uncertain[0].liveStatsEpoch; }],
  ['wrong event epoch', w => { w.producer.uncertain[0].liveStatsEpoch = 'changed'; }],
  ['wrong provenance UID', w => { w.producer.uid = 'other'; }],
  ['wrong provenance path', w => { w.producer.path = 'teams/team/games/other'; }],
  ['wrong actor', w => { w.producer.uncertain[0].actorUid = 'other'; }],
  ['wrong creator', w => { w.producer.uncertain[0].createdBy = 'other'; }],
  ['malformed version', w => { w.producer.uncertain[0].liveStatsVersion = '1'; }],
  ['conflicting version', w => { w.producer.uncertain[0].liveStatsVersion = 2; }],
  ['pre-dispatch timestamp', w => { w.producer.uncertain[0].createdAt = null; }],
  ['noncanonical client time', w => { w.producer.uncertain[0].clientCreatedAt = '2026-12-31'; }],
  ['missing event ID', w => { delete w.producer.uncertain[0].eventId; }],
  ['blank event ID', w => { w.producer.uncertain[0].eventId = ''; }],
  ['padded event ID', w => { w.producer.uncertain[0].eventId += ' '; }],
  ['slash event ID', w => { w.producer.uncertain[0].eventId += '/extra'; }],
  ['conflicting ID', w => { w.producer.uncertain[0].eventId = 'live-one'; }],
  ['direct nested array', w => { w.producer.uncertain[0].metadata = [[0]]; }],
  ['unknown receipt', w => { delete w.producer.queueReceipt; }],
  ['receipt from a subset', w => { w.producer.queueReceipt = JSON.stringify(w.producer.queued.slice(0, 1)); }],
  ['snapshot missing original time', w => { w.producer.snapshotReceipt = '{"state":{}}'; }],
  ['wrong log actor', w => { w.finishPlan.eventWrites[0].data.createdBy = 'other'; }],
  ['duplicate player', w => { w.finishPlan.aggregatedStatsWrites.push(w.finishPlan.aggregatedStatsWrites[0]); }],
  ['slash player ID', w => { w.finishPlan.aggregatedStatsWrites[0].playerId = 'p/1'; }],
  ['wrong private epoch', w => { w.finishPlan.aggregatedStatsWrites[0].privateData.liveStatsEpoch = 'changed'; }],
  ['contradictory score/orientation', w => { w.isHome = !w.isHome; }],
  ['not fully completed', w => { w.finishPlan.gameUpdate.liveStatus = 'live'; }],
  ['summary without consent', w => { w.finishPlan.gameUpdate.summary = ''; }]
];

describe('bound Finish validation', () => {
  it.each(invalidBoundData)('rejects %s on capture and restore', (_, mutate) => {
    const { store, input, storage } = boundFixture({ logCount: 1, privateStats: true });
    const current = store();
    const captured = current.capture(input);
    expect(captured).not.toBeNull();
    mutate(input);
    expect(current.capture(input)).toBeNull();
    expect(storage.setItem).toHaveBeenCalledTimes(2);
    const changed = JSON.parse(captured);
    mutate(changed.work);
    storage.state[manifestKey] = JSON.stringify(changed);
    expect(current.inspect()).toEqual({ phase: 'blocked' });
  });

  it.each([
    ['cycle', () => { const cycle = {}; cycle.self = cycle; return cycle; }],
    ['NaN', () => NaN], ['infinity', () => Infinity], ['unsafe number', () => 2 ** 53], ['negative zero', () => -0],
    ['undefined', () => undefined], ['sparse array', () => Array(2)], ['undefined entry', () => [undefined]],
    ['date', () => new Date()], ['SDK object', () => new class Timestamp {}()],
    ['symbol field', () => ({ [Symbol()]: 'hidden' })],
    ['hidden field', () => Object.defineProperty({}, 'hidden', { value: 1 })],
    ['accessor field', getter => Object.defineProperty({}, 'getter', { get: getter, enumerable: true })],
    ['accessor index', getter => Object.defineProperty([0], 0, { get: getter, enumerable: true })]
  ])('rejects lossy %s without running accessors', (_, make) => {
    const { store, input } = boundFixture({ logCount: 0, roster: false });
    const getter = vi.fn(() => 'not data');
    input.producer.uncertain[0].metadata = make(getter);
    expect(store().capture(input)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });

  it.each(['teams/team/games/shared_game', 'teams/team/games/shared::game', 'teams/team:game/games/x',
    'teams/team/games/game:extra', 'teams/team/games/.', 'teams/team/games/g/extra', 'teams//games/game',
    'teams/team/games/\ud800'])('refuses invalid physical coordinates %s before using storage', path => {
    const { store, input, storage, setLive } = boundFixture({ logCount: 0 });
    setLive({ ...owner, path });
    input.producer.path = path;
    storage.getItem.mockClear();
    const current = store();
    expect(current.capture(input)).toBeNull();
    expect(current.inspect()).toEqual({ phase: 'blocked' });
    expect(storage.getItem).not.toHaveBeenCalled();
  });

  it('allows known absence without translating absent epoch or rebuilding intent', () => {
    const { store, input, storage } = boundFixture({ logCount: 0, roster: false });
    const current = store();
    for (const key of legacyKeys) delete storage.state[key];
    Object.assign(input.producer, { queueReceipt: null, snapshotReceipt: null, queued: [], uncertain: [] });
    const result = current.transfer(current.inspect().token, current.capture(input));
    expect(result.work).toMatchObject({ events: [], finishPlan: { statsEpoch: '', eventWrites: [], aggregatedStatsWrites: [] } });
  });

  it('never exposes or mutates another owner’s attempt, and refreshes generation after A → B → A', () => {
    const { store, input, storage, setLive } = boundFixture({ logCount: 0 });
    const a = store();
    const { token } = a.transfer(a.inspect().token, a.capture(input));
    const bytes = { ...storage.state };
    for (const role of ['coach', 'assistant', 'parent', 'second-parent', 'player', 'helper',
      'other-coach', 'newcomer', 'admin', '']) {
      setLive({ ...owner, uid: role, generation: 2 });
      const other = store();
      expect(other.inspect()).toEqual({ phase: 'blocked' });
      expect(other.beginCleanup(token, 'discard').phase).toBe('blocked');
      expect(a.transfer(token).phase).toBe('blocked');
    }
    setLive({ ...owner, generation: 3 });
    const again = store();
    expect(a.transfer(token).phase).toBe('blocked');
    expect(again.transfer(token).phase).toBe('blocked');
    expect(again.transfer(again.inspect().token).phase).toBe('manual-only');
    expect(storage.state).toEqual(bytes);
    setLive({ ...owner, generation: 4, epoch: 'reset' });
    const reset = store();
    expect(reset.transfer(reset.inspect().token).phase).toBe('blocked');
    expect(reset.beginCleanup(reset.inspect().token, 'discard').phase).toBe('cleanup-only');
  });
});

const legacyView = storage => [
  readPersistedLiveTrackerQueue(storage, 'team', 'game'),
  readPersistedLiveTrackerState(storage, 'team', 'game'),
  readPersistedLiveTrackerPendingFinish(storage, 'team', 'game')
];

// Discover every synchronous boundary, then replay the exact prefix for each
// cut. A write can fail before committing, be committed with a lost receipt,
// or silently do nothing. Reads can throw even after the raw value was read.
function cutStorage(storage, step, mode, run) {
  const trace = [];
  const names = ['getItem', 'setItem', 'removeItem'];
  const originals = names.map(name => storage[name].getMockImplementation());
  names.forEach((name, i) => storage[name].mockImplementation((key, value) => {
    trace.push([name, key]);
    const cut = trace.length === step;
    if (cut && mode === 'before') throw new Error('interrupted');
    if (cut && mode === 'silent') return;
    const result = originals[i](key, value);
    if (cut && mode === 'after') throw new Error('lost acknowledgement');
    return result;
  }));
  try {
    return { trace, result: run() };
  } finally {
    names.forEach((name, i) => storage[name].mockImplementation(originals[i]));
  }
}

const modesFor = operation => operation === 'getItem' ? ['before', 'after'] : ['before', 'after', 'silent'];

describe('bound Finish storage checkpoints', () => {
  it('recovers every transfer cut using the real three legacy readers', () => {
    const exercise = (step, mode) => {
      const { store, storage, input } = boundFixture({ logCount: 1 });
      const current = store();
      const original = legacyView(storage);
      const captured = current.capture(input);
      const unrelated = buildLiveTrackerQueueStorageKey('team', 'elsewhere');
      writePersistedLiveTrackerQueue(storage, 'team', 'elsewhere', [{ eventId: 'standalone' }]);
      const check = cutStorage(storage, step, mode, () => current.transfer(current.inspect().token, captured));
      const phase = storage.state[manifestKey] && JSON.parse(storage.state[manifestKey]).phase;
      const [queue, snapshot, pending] = legacyView(storage);
      expect(pending).toBeNull();
      expect(queue).toEqual(Object.hasOwn(storage.state, legacyKeys[0]) ? original[0] : []);
      expect(snapshot).toEqual(Object.hasOwn(storage.state, legacyKeys[1]) ? original[1] : null);
      for (const [i, key] of legacyKeys.slice(0, 2).entries()) {
        const expected = [input.producer.queueReceipt, input.producer.snapshotReceipt][i];
        if (Object.hasOwn(storage.state, key)) expect(storage.state[key]).toBe(expected);
        else {
          expect(phase).toMatch(/transfer-incomplete|manual-only/);
          expect(companionKeys.every(key => Object.hasOwn(storage.state, key))).toBe(true);
        }
      }
      if (step !== undefined) expect(check.result).not.toHaveProperty('work');
      expect(storage.state[unrelated]).toBe('[{"eventId":"standalone"}]');
      const reloaded = store();
      const { token } = reloaded.inspect();
      const recovered = reloaded.transfer(token, phase ? undefined : captured);
      expect(recovered.phase).toBe('manual-only');
      expect(recovered.work.events.map(e => e.eventId)).toEqual(['live-one', 'live-two']);
      expect(legacyView(storage)).toEqual([[], null, null]);
      expect(storage.state[unrelated]).toBe('[{"eventId":"standalone"}]');
      return check.trace;
    };
    exercise().forEach(([operation], i) => {
      for (const mode of modesFor(operation)) exercise(i + 1, mode);
    });
  });

  it.each(['terminal', 'discard'])('recovers every %s checkpoint and cleanup cut without handing off again', reason => {
    const exercise = (step, mode) => {
      const { store, storage, input } = boundFixture({ logCount: 1 });
      const current = store();
      const captured = current.capture(input);
      expect(current.transfer(current.inspect().token, captured).phase).toBe('manual-only');
      // New legacy work appears before discard, exercising conflict publication.
      if (reason === 'discard') storage.state[legacyKeys[1]] = input.producer.snapshotReceipt;
      const original = legacyView(storage);
      const legacyRaw = legacyKeys.map(key => storage.getItem(key));
      const initial = current.inspect();
      const check = cutStorage(storage, step, mode, () => {
        const marked = current.beginCleanup(initial.token, reason);
        if (marked.phase !== 'cleanup-only') return marked;
        return current.resumeCleanup(marked.token);
      });
      expect(check.result).not.toHaveProperty('work');
      expect(legacyView(storage)).toEqual(original);
      expect(legacyKeys.map(key => storage.getItem(key))).toEqual(legacyRaw);
      const reloaded = store();
      let status = reloaded.inspect();
      if (status.phase === initial.phase) {
        // The caller did not get a cleanup receipt and must not use effects.
        expect(companionKeys.some(key => Object.hasOwn(storage.state, key))).toBe(true);
        status = reloaded.beginCleanup(status.token, reason);
      }
      if (status.phase !== 'absent') {
        expect(reloaded.transfer(status.token).phase).toBe('blocked');
        status = reloaded.resumeCleanup(status.token);
      }
      const finalPhase = reason === 'terminal' ? 'absent' : 'conflict';
      expect(status.phase).toBe(finalPhase);
      expect(store().inspect().phase).toBe(finalPhase);
      expect(companionKeys.every(key => !Object.hasOwn(storage.state, key))).toBe(true);
      expect(legacyView(storage)).toEqual(original);
      return check.trace;
    };
    exercise().forEach(([operation], i) => {
      for (const mode of modesFor(operation)) exercise(i + 1, mode);
    });
  });

  it.each(['', '{bad', '{"finishPlan":{}}'])('excludes every pending Finish value: %j', pending => {
    const { store, storage, input } = boundFixture({ logCount: 0 });
    const current = store();
    storage.state[legacyKeys[2]] = pending;
    const before = { ...storage.state };
    expect(current.transfer(current.inspect().token, current.capture(input)).phase).toBe('blocked');
    expect(storage.state).toEqual(before);
  });

  it('does not overwrite a colliding companion or remove replacement bytes', () => {
    const { store, storage, input } = boundFixture({ logCount: 0 });
    const current = store();
    const captured = current.capture(input);
    const absent = current.inspect().token;
    storage.state[companionKeys[1]] = 'replacement';
    expect(current.transfer(absent, captured).phase).toBe('blocked');
    expect(storage.state[manifestKey]).toBeUndefined();
    expect(storage.state[companionKeys[1]]).toBe('replacement');
    delete storage.state[companionKeys[1]];
    const first = current.transfer(current.inspect().token, captured);
    expect(first.phase).toBe('manual-only');
    storage.state[companionKeys[0]] = 'replacement';
    expect(current.transfer(first.token).phase).toBe('blocked');
    expect(current.beginCleanup(first.token, 'discard').phase).toBe('cleanup-only');
    expect(current.resumeCleanup(current.inspect().token).phase).toBe('blocked');
    expect(storage.state[companionKeys[0]]).toBe('replacement');
    expect(store().inspect().phase).toBe('cleanup-only');
  });

  it('blocks manual handoff on reappearing sources, marking even unreadable overlap during cleanup', () => {
    const { store, storage, input } = boundFixture({ logCount: 0 });
    const current = store();
    const first = current.transfer(current.inspect().token, current.capture(input));
    storage.state[legacyKeys[2]] = 'new pending bytes';
    expect(current.transfer(first.token).phase).toBe('blocked');
    const cleanup = current.beginCleanup(first.token, 'terminal');
    const get = storage.getItem.getMockImplementation();
    storage.getItem.mockImplementation(key => {
      if (key === legacyKeys[2]) throw new Error('unavailable');
      return get(key);
    });
    expect(current.resumeCleanup(cleanup.token).phase).toBe('conflict');
    const restored = store();
    expect(restored.resumeCleanup(restored.inspect().token).phase).toBe('conflict');
    expect(storage.state[legacyKeys[2]]).toBe('new pending bytes');
  });
});

it('accepts the actual failed broadcast shape, not the versioned dispatch or timestamp sentinel', async () => {
  const source = readFileSync(new URL('../../js/live-tracker.js', import.meta.url), 'utf8');
  const stable = source.slice(source.indexOf('function withStableLiveEventId('), source.indexOf('let liveSync ='));
  const broadcast = source.slice(source.indexOf('async function persistBroadcastEvent('), source.indexOf('async function broadcastResetEvent('));
  const { store, storage, input } = boundFixture({ logCount: 1 });
  const liveState = { eventQueue: [] };
  const error = vi.fn();
  const sentinel = new class ServerTimestamp {}();
  const persistLiveEpochWrites = vi.fn(async () => { throw new Error('fixture offline'); });
  const persistPendingEventQueue = () => writePersistedLiveTrackerQueue(storage, 'team', 'game', liveState.eventQueue);
  const run = new Function('liveState', 'persistPendingEventQueue', 'persistLiveEpochWrites', 'console', 'serverTimestamp',
    `const currentTeamId = 'team', currentGameId = 'game', currentGame = {}, db = {};
     const markedPlayable = () => true, doc = () => ({}), getLiveStatsEpoch = () => '';
     const createLiveEventId = () => 'live-from-broadcast', runTrackerTransaction = () => {};
     const renderLiveSyncStatus = () => {}, scheduleRetry = () => {};
     ${stable}\n${broadcast}\nreturn broadcastEvent;`
  )(liveState, persistPendingEventQueue, persistLiveEpochWrites, { error }, () => sentinel);
  await run({ createdBy: owner.uid, clientCreatedAt: '2027-01-01T00:00:00.000Z', metadata: { offset: 0 } });
  expect(error).toHaveBeenCalledOnce();
  const queued = liveState.eventQueue[0];
  const staged = persistLiveEpochWrites.mock.calls[0][0].writes[0].data;
  expect(staged).toEqual({ ...queued, liveStatsVersion: 1, createdAt: sentinel });
  expect(queued).not.toHaveProperty('liveStatsVersion');
  Object.assign(input.producer, { queued: [queued], uncertain: [], queueReceipt: storage.getItem(legacyKeys[0]) });
  const current = store();
  const capture = current.capture(input);
  input.producer.uncertain.push(staged);
  expect(current.capture(input)).toBeNull();
  const verified = current.transfer(current.inspect().token, capture);
  expect(verified.work.events).toEqual([{ ...queued, liveStatsVersion: 1 }]);
});

it('matches the immutable event adapter over generated dispatch inputs', async () => {
  const { store, input } = boundFixture({ logCount: 0, roster: false });
  const current = store();
  const base = input.producer.uncertain[0];
  const proposedIds = [base.eventId, undefined, null, '', ' padded '];
  const actors = [owner.uid, undefined, null, '', 'other'];
  const values = [null, false, { nested: [{ n: 0 }] }, { nested: [[1]] }, { '__reserved__': 0 }];
  const stoppedAtTransaction = new Error('intent validated; no transaction run');
  for (const id of proposedIds) for (const actor of actors) for (const metadata of values) {
    for (const version of [undefined, 1, 2]) {
      const row = { ...base, eventId: id, createdBy: actor, metadata };
      if (id === undefined) delete row.eventId;
      if (actor === undefined) delete row.createdBy;
      if (version !== undefined) row.liveStatsVersion = version;
      const candidate = { ...input, producer: { ...input.producer, uncertain: [row] } };
      const db = {}, gameRef = { path: owner.path, firestore: db };
      const data = { ...row, liveStatsVersion: version ?? 1 };
      let accepted = false;
      try {
        await persistLiveEpochWrites({
          db, gameRef, expectedEpoch: '',
          writes: [{ kind: 'set', ref: { path: owner.path + '/liveEvents/' + id, firestore: db }, data }],
          liveEventContext: { mode: 'standalone', gamePath: owner.path, uid: owner.uid,
            getCurrentUid: () => owner.uid, getActiveGamePath: () => owner.path,
            Timestamp: class {}, serverTimestamp: () => {} },
          runTransaction: () => { throw stoppedAtTransaction; }
        });
      } catch (error) {
        accepted = error === stoppedAtTransaction;
      }
      expect(current.capture(candidate) !== null, JSON.stringify(row)).toBe(accepted);
    }
  }
});
