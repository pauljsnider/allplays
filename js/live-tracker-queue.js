import { isSharedGameSyntheticId } from './shared-games.js?v=2';

export function buildLiveTrackerQueueStorageKey(teamId, gameId) {
  if (!teamId || !gameId) return '';
  return `liveTrackerPendingQueue:${teamId}:${gameId}`;
}

export function buildLiveTrackerPendingFinishStorageKey(teamId, gameId) {
  if (!teamId || !gameId) return '';
  return `liveTrackerPendingFinish:${teamId}:${gameId}`;
}

export function buildLiveTrackerStateStorageKey(teamId, gameId) {
  if (!teamId || !gameId) return '';
  return `liveTrackerState:${teamId}:${gameId}`;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeNumber(value, fallback = 0) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : fallback;
}

function normalizeNonNegativeNumber(value, fallback = 0) {
  return Math.max(0, normalizeNumber(value, fallback));
}

function normalizeArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeObject(value) {
  return isPlainObject(value) ? value : {};
}

function normalizeTrackerStatePayload(payload) {
  if (!isPlainObject(payload)) return null;

  const rawState = isPlainObject(payload.state) ? payload.state : payload;
  const period = typeof rawState.period === 'string' && rawState.period.trim()
    ? rawState.period
    : 'Q1';

  return {
    version: 1,
    savedAt: normalizeNumber(payload.savedAt, Date.now()),
    state: {
      period,
      clock: normalizeNonNegativeNumber(rawState.clock),
      running: Boolean(rawState.running),
      home: normalizeNonNegativeNumber(rawState.home),
      away: normalizeNonNegativeNumber(rawState.away),
      starters: normalizeArray(rawState.starters),
      bench: normalizeArray(rawState.bench),
      onCourt: normalizeArray(rawState.onCourt),
      stats: normalizeObject(rawState.stats),
      log: normalizeArray(rawState.log),
      subs: normalizeArray(rawState.subs),
      opp: normalizeArray(rawState.opp),
      pendingOut: rawState.pendingOut ?? null,
      pendingIn: rawState.pendingIn ?? null,
      subQueue: normalizeArray(rawState.subQueue),
      queueMode: Boolean(rawState.queueMode),
      history: normalizeArray(rawState.history),
      scoreLogIsComplete: rawState.scoreLogIsComplete !== false
    }
  };
}

export function readPersistedLiveTrackerQueue(storage, teamId, gameId) {
  const key = buildLiveTrackerQueueStorageKey(teamId, gameId);
  if (!key || !storage || typeof storage.getItem !== 'function') return [];

  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry) => entry && typeof entry === 'object')
      : [];
  } catch (error) {
    console.warn('Failed to restore live tracker queue:', error);
    return [];
  }
}

export function writePersistedLiveTrackerQueue(storage, teamId, gameId, queue) {
  const key = buildLiveTrackerQueueStorageKey(teamId, gameId);
  if (!key || !storage) return;

  try {
    if (Array.isArray(queue) && queue.length > 0 && typeof storage.setItem === 'function') {
      storage.setItem(key, JSON.stringify(queue));
      return;
    }
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(key);
    }
  } catch (error) {
    console.warn('Failed to persist live tracker queue:', error);
  }
}

// Older queued attempts recorded recap text, not consent to publish it.
export function normalizeLiveTrackerFinishPlan(plan) {
  const gameUpdate = { ...plan.gameUpdate };
  const updateReportSummary = plan.updateReportSummary === true && typeof gameUpdate.summary === 'string';
  if (!updateReportSummary) delete gameUpdate.summary;
  return { ...plan, updateReportSummary, gameUpdate };
}

export function readPersistedLiveTrackerPendingFinish(storage, teamId, gameId) {
  const key = buildLiveTrackerPendingFinishStorageKey(teamId, gameId);
  if (!key || !storage || typeof storage.getItem !== 'function') return null;

  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.finishPlan || typeof parsed.finishPlan !== 'object') return null;
    return { ...parsed, finishPlan: normalizeLiveTrackerFinishPlan(parsed.finishPlan) };
  } catch (error) {
    console.warn('Failed to restore pending live tracker finalization:', error);
    return null;
  }
}

export function writePersistedLiveTrackerPendingFinish(storage, teamId, gameId, pendingFinish) {
  const key = buildLiveTrackerPendingFinishStorageKey(teamId, gameId);
  if (!key || !storage) return;

  try {
    if (pendingFinish && typeof pendingFinish === 'object' && typeof storage.setItem === 'function') {
      storage.setItem(key, JSON.stringify(pendingFinish));
      return;
    }
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(key);
    }
  } catch (error) {
    console.warn('Failed to persist pending live tracker finalization:', error);
  }
}

export function readPersistedLiveTrackerState(storage, teamId, gameId) {
  const key = buildLiveTrackerStateStorageKey(teamId, gameId);
  if (!key || !storage || typeof storage.getItem !== 'function') return null;

  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    return normalizeTrackerStatePayload(JSON.parse(raw));
  } catch (error) {
    console.warn('Failed to restore live tracker state:', error);
    return null;
  }
}

export function writePersistedLiveTrackerState(storage, teamId, gameId, trackerState) {
  const key = buildLiveTrackerStateStorageKey(teamId, gameId);
  if (!key || !storage) return;

  try {
    const normalized = normalizeTrackerStatePayload(trackerState);
    if (normalized && typeof storage.setItem === 'function') {
      storage.setItem(key, JSON.stringify(normalized));
      return;
    }
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(key);
    }
  } catch (error) {
    console.warn('Failed to persist live tracker state:', error);
  }
}

// Bound Finish is opt-in. The caller supplies authenticated producer receipts
// and holds the path lock; this store cannot fence a legacy tab or grant a write.
const boundMap = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const boundId = value => typeof value === 'string' && value && value === value.trim() &&
  !/[\/\u0000-\u001f]/.test(value) && value !== '.' && value !== '..' && !/^__.*__$/.test(value);
const attemptUuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const boundField = (object, key) => Object.getOwnPropertyDescriptor(object, key);
const boundScore = value => Number.isSafeInteger(value) && value >= 0;
const encodeBound = JSON.stringify;
class BoundFinishError extends Error {}

function requireBound(ok, reason = 'invalid') {
  if (!ok) throw new BoundFinishError(reason);
}

// Descriptor traversal avoids executing accessors or toJSON. The depth cap
// also rejects cycles; arrays directly inside arrays are not Firestore values.
function checkBoundValue(value, depth = 0, inArray = false) {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return;
  if (typeof value === 'number') {
    requireBound(Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER && !Object.is(value, -0));
    return;
  }
  const array = Array.isArray(value);
  requireBound(depth <= 20 && (array ? !inArray && Object.getPrototypeOf(value) === Array.prototype : boundMap(value)));
  const keys = Reflect.ownKeys(value);
  if (array) requireBound(keys.length === value.length + 1);
  for (const key of keys) {
    if (array && key === 'length') continue;
    requireBound(typeof key === 'string' && key && !/^__.*__$/.test(key) &&
      (!array || (String(Number(key)) === key && Number.isInteger(+key) && +key >= 0 && +key < value.length)));
    const field = boundField(value, key);
    requireBound(field.enumerable && Object.hasOwn(field, 'value'));
    checkBoundValue(field.value, depth + 1, array);
  }
}

function projectBound(object, keys) {
  requireBound(boundMap(object));
  return Object.fromEntries(keys.flatMap(key => {
    const field = boundField(object, key);
    if (!field) return [];
    requireBound(field.enumerable && Object.hasOwn(field, 'value'));
    return [[key, field.value]];
  }));
}

function exactBoundKeys(object, keys) {
  return boundMap(object) && Object.keys(object).every(key => keys.includes(key));
}

function validateBoundPlan(plan, { uid, epoch, isHome, isSharedMirror, ...work }) {
  const { finalHome, finalAway, gameUpdate: game, updateReportSummary, eventWrites, aggregatedStatsWrites } = plan;
  const reversed = !isHome && !isSharedMirror;
  requireBound(typeof isHome === 'boolean' && typeof isSharedMirror === 'boolean' && plan.statsEpoch === epoch &&
    boundScore(finalHome) && boundScore(finalAway) && typeof updateReportSummary === 'boolean' &&
    exactBoundKeys(game, ['homeScore', 'awayScore', 'scoreOrientation', 'status', 'liveStatus', 'opponentStats', 'summary']) &&
    game.homeScore === (reversed ? finalAway : finalHome) && game.awayScore === (reversed ? finalHome : finalAway) &&
    game.status === 'completed' && game.liveStatus === 'completed' &&
    game.scoreOrientation === (isSharedMirror ? 'team-opponent' : 'venue') && boundMap(game.opponentStats) &&
    Object.values(game.opponentStats).every(row => boundMap(row) && typeof row.name === 'string' &&
      ['number', 'string'].includes(typeof row.number) && (row.playerId === null || boundId(row.playerId)) &&
      typeof row.photoUrl === 'string') &&
    Object.hasOwn(game, 'summary') === updateReportSummary &&
    (!Object.hasOwn(work, 'effectiveSummary') || typeof work.effectiveSummary === 'string') &&
    (!updateReportSummary || (typeof game.summary === 'string' && game.summary === work.effectiveSummary &&
      (game.summary === '' || game.summary.trim()))) &&
    Array.isArray(eventWrites) && Array.isArray(aggregatedStatsWrites));
  for (const row of eventWrites) {
    requireBound(exactBoundKeys(row, ['data']) && exactBoundKeys(row.data, ['text', 'gameTime', 'period', 'timestamp',
      'type', 'playerId', 'statKey', 'value', 'isOpponent', 'createdBy', 'videoTimestampCaptureActive',
      'streamRelativeTimestampMs', 'videoTimestampUnavailableReason']));
    const { data } = row;
    requireBound(data.createdBy === uid && [data.text, data.gameTime, data.period, data.type].every(v => typeof v === 'string') &&
      boundScore(data.timestamp) && typeof data.isOpponent === 'boolean' &&
      (data.playerId === null || boundId(data.playerId)) && (data.statKey === null || typeof data.statKey === 'string') &&
      Object.hasOwn(data, 'value'));
    const videoKeys = ['videoTimestampCaptureActive', 'streamRelativeTimestampMs', 'videoTimestampUnavailableReason'];
    if (videoKeys.some(key => Object.hasOwn(data, key))) {
      requireBound(typeof data.videoTimestampCaptureActive === 'boolean' &&
        (data.streamRelativeTimestampMs === null || boundScore(data.streamRelativeTimestampMs)) &&
        (data.videoTimestampUnavailableReason === null || typeof data.videoTimestampUnavailableReason === 'string'));
    }
  }
  const seen = new Set();
  for (const row of aggregatedStatsWrites) {
    requireBound(exactBoundKeys(row, ['playerId', 'data', 'privateData']) && boundId(row.playerId) && !seen.has(row.playerId));
    seen.add(row.playerId);
    const privateKeys = ['liveStatsVersion', 'liveStatsEpoch', 'participated', 'participationSource', 'stats'];
    requireBound(exactBoundKeys(row.data, [...privateKeys, 'playerName', 'playerNumber', 'timeMs', 'participationStatus', 'didNotPlay']) &&
      typeof row.data.playerName === 'string' && ['string', 'number'].includes(typeof row.data.playerNumber) &&
      typeof row.data.timeMs === 'number' && row.data.timeMs >= 0 &&
      row.data.participationStatus === (row.data.participated ? 'appeared' : 'did-not-appear') &&
      (row.data.participated ? !Object.hasOwn(row.data, 'didNotPlay') : row.data.didNotPlay === true));
    if (Object.hasOwn(row, 'privateData')) requireBound(exactBoundKeys(row.privateData, privateKeys));
    for (const data of Object.hasOwn(row, 'privateData') ? [row.data, row.privateData] : [row.data]) {
      requireBound(data.liveStatsVersion === 1 && data.liveStatsEpoch === epoch && boundMap(data.stats) &&
        typeof data.participated === 'boolean' && data.participated === row.data.participated &&
        data.participationSource === 'live-tracker-finish');
    }
  }
}

function boundEvents({ queued, uncertain, uid, epoch }) {
  requireBound(Array.isArray(queued) && Array.isArray(uncertain));
  const rows = new Map();
  for (const row of [...queued, ...uncertain]) {
    requireBound(boundMap(row) && boundId(row.eventId) && row.createdBy === uid &&
      (!Object.hasOwn(row, 'actorUid') || row.actorUid === uid) &&
      Object.hasOwn(row, 'liveStatsEpoch') && row.liveStatsEpoch === epoch && !Object.hasOwn(row, 'createdAt') &&
      (!Object.hasOwn(row, 'liveStatsVersion') || row.liveStatsVersion === 1));
    const time = typeof row.clientCreatedAt === 'string' ? Date.parse(row.clientCreatedAt) : NaN;
    requireBound(Number.isFinite(time) && new Date(time).toISOString() === row.clientCreatedAt);
    const { liveStatsVersion, ...fields } = row;
    const event = { ...fields, liveStatsVersion: 1 };
    const previous = rows.get(row.eventId);
    requireBound(!previous || encodeBound(previous) === encodeBound(event));
    if (!previous) rows.set(row.eventId, event);
  }
  return [...rows.values()];
}

function readBoundManifest(raw) {
  const record = JSON.parse(raw);
  checkBoundValue(record);
  const { uid, path, attemptId, phase, version, work, reason } = record;
  requireBound(encodeBound(record) === raw && version === 2 && boundId(uid) && attemptUuid(attemptId));
  const keys = ['uid', 'path', 'attemptId', 'phase', 'version'];
  if (phase === 'conflict') {
    requireBound(exactBoundKeys(record, keys));
    return { record };
  }
  requireBound(exactBoundKeys(record, [...keys, 'work', ...(phase === 'cleanup-only' ? ['reason'] : [])]) &&
    (phase === 'cleanup-only' ? ['terminal', 'discard'].includes(reason) : ['transfer-incomplete', 'manual-only'].includes(phase)) &&
    exactBoundKeys(work, ['finishPlan', 'producer', 'isHome', 'isSharedMirror', 'effectiveSummary']) &&
    exactBoundKeys(work.finishPlan, ['finalHome', 'finalAway', 'statsEpoch', 'gameUpdate',
      'updateReportSummary', 'eventWrites', 'aggregatedStatsWrites']));
  const { producer } = work;
  requireBound(exactBoundKeys(producer, ['uid', 'path', 'epoch', 'queued', 'uncertain', 'queueReceipt', 'snapshotReceipt']) &&
    producer.uid === uid && producer.path === path && typeof producer.epoch === 'string');
  const events = boundEvents(producer);
  // These are producer attestations, not bytes adopted from current storage.
  // Validate the queued sequence before dedup, and keep the original receipt.
  requireBound(producer.queueReceipt === null || (producer.queued.length > 0 && producer.queueReceipt === encodeBound(producer.queued)));
  if (producer.snapshotReceipt !== null) {
    requireBound(typeof producer.snapshotReceipt === 'string');
    const snapshot = JSON.parse(producer.snapshotReceipt);
    checkBoundValue(snapshot);
    requireBound(boundScore(snapshot?.savedAt) && producer.snapshotReceipt === encodeBound(normalizeTrackerStatePayload(snapshot)));
  }
  validateBoundPlan(work.finishPlan, { uid, epoch: producer.epoch, ...work });
  return { record, events };
}

/**
 * Each instance belongs to one live generation. Inspect issues an opaque
 * compare token for that generation and exact bytes, including verified absence.
 * The caller retains capture's frozen bytes until publication is confirmed. On
 * reload, inspect again and transfer the new token without a captured argument.
 * Only transfer returns detached work; even then it needs authoritative checks.
 */
export function createBoundFinishStore({ storage, context, isCurrent, newAttemptId }) {
  const { uid, path, epoch, generation } = context;
  const session = Object.freeze({ uid, path, epoch, generation });
  const [, team, game] = typeof path === 'string' ? (/^teams\/([^/]+)\/games\/([^/]+)$/.exec(path) || []) : [];
  const tokens = new WeakMap();
  let revision = 0;
  let key;
  try { key = 'liveTrackerBoundFinish:v2:' + encodeURIComponent(path); } catch { /* Invalid coordinates. */ }
  const check = () => requireBound(boundId(uid) && boundId(team) && boundId(game) &&
    !team.includes(':') && !game.includes(':') && !isSharedGameSyntheticId(game) &&
    key && typeof epoch === 'string' && generation != null && isCurrent(session) === true, 'context');
  const legacy = [buildLiveTrackerQueueStorageKey, buildLiveTrackerStateStorageKey,
    buildLiveTrackerPendingFinishStorageKey].map(build => build(team, game));
  const get = name => {
    const raw = storage.getItem(name);
    requireBound(raw === null || typeof raw === 'string', 'storage');
    return raw;
  };
  const readOwned = raw => {
    const parsed = readBoundManifest(raw);
    requireBound(parsed.record.uid === uid && parsed.record.path === path, 'owner');
    return parsed;
  };
  const guard = raw => {
    requireBound(get(key) === raw, 'changed');
    check();
  };
  const change = (name, before, after, raw, verify = () => {}) => {
    verify();
    requireBound(get(name) === before, 'changed');
    guard(raw);
    if (name === key) revision++;
    if (after === null) storage.removeItem(name);
    else storage.setItem(name, after);
    requireBound(get(name) === after, 'storage');
    guard(name === key ? after : raw);
  };
  const companions = ({ attemptId, work }, events = boundEvents(work.producer)) => [
    [key + ':' + attemptId + ':events', encodeBound({ attemptId, events })],
    [key + ':' + attemptId + ':state', encodeBound({ attemptId, ...work, producer: {
      uid, path, epoch: work.producer.epoch, queueReceipt: work.producer.queueReceipt, snapshotReceipt: work.producer.snapshotReceipt
    } })]
  ];
  const verifyCompanions = record => companions(record).forEach(([name, expected]) => requireBound(get(name) === expected, 'companion'));
  const noLegacy = () => legacy.map(get).every(raw => raw === null);
  const phased = (raw, phase) => {
    guard(raw);
    const token = {};
    tokens.set(token, { raw, revision });
    return { phase, token };
  };
  const attempt = (fn, token) => {
    try {
      check();
      const expected = tokens.get(token);
      requireBound(expected?.revision === revision, 'context');
      guard(expected.raw);
      return fn(expected.raw);
    } catch (error) {
      return { phase: 'blocked', reason: error instanceof BoundFinishError ? error.message : 'storage-or-invalid' };
    }
  };

  return {
    capture(input) {
      try {
        check();
        const work = projectBound(input, ['finishPlan', 'producer', 'isHome', 'isSharedMirror', 'savedSummary']);
        work.finishPlan = projectBound(work.finishPlan, ['finalHome', 'finalAway', 'statsEpoch',
          'gameUpdate', 'updateReportSummary', 'eventWrites', 'aggregatedStatsWrites']);
        checkBoundValue(work);
        const { savedSummary, ...frozen } = work;
        if (Object.hasOwn(work, 'savedSummary')) requireBound(typeof savedSummary === 'string');
        if (Object.hasOwn(frozen.finishPlan.gameUpdate, 'summary')) frozen.effectiveSummary = frozen.finishPlan.gameUpdate.summary;
        else if (Object.hasOwn(work, 'savedSummary')) frozen.effectiveSummary = savedSummary;
        const raw = encodeBound({ uid, path, attemptId: newAttemptId(), phase: 'transfer-incomplete', version: 2, work: frozen });
        requireBound(readOwned(raw).record.work.producer.epoch === epoch);
        check();
        return raw;
      } catch {
        return null;
      }
    },
    inspect() {
      try {
        check();
        const raw = get(key);
        if (raw === null) return phased(raw, 'absent');
        const { record } = readOwned(raw);
        return phased(raw, record.phase);
      } catch {
        return { phase: 'blocked' };
      }
    },
    transfer(token, captured) {
      return attempt(raw => {
        requireBound(raw === null ? typeof captured === 'string' : captured === undefined);
        const { record, events } = readOwned(raw ?? captured);
        requireBound(['transfer-incomplete', 'manual-only'].includes(record.phase) && record.work.producer.epoch === epoch);
        const parts = companions(record, events);
        const excludePending = () => requireBound(get(legacy[2]) === null, 'legacy-conflict');
        if (raw === null) {
          requireBound(record.phase === 'transfer-incomplete');
          change(key, null, captured, null, () => {
            excludePending();
            requireBound(parts.map(([name]) => get(name)).every(value => value === null), 'companion');
          });
          raw = captured;
        }
        if (record.phase === 'transfer-incomplete') {
          const expectedLegacy = [record.work.producer.queueReceipt, record.work.producer.snapshotReceipt, null];
          const compareSources = () => legacy.map(get).every((value, i) => value === null || value === expectedLegacy[i]);
          if (!compareSources()) return { ...phased(raw, record.phase), reason: 'legacy-conflict' };
          for (const [name, bytes] of parts) {
            const before = get(name);
            if (before === null) change(name, null, bytes, raw, excludePending);
            else requireBound(before === bytes, 'companion');
          }
          for (const [i, source] of legacy.slice(0, 2).entries()) {
            verifyCompanions(record);
            if (!compareSources()) return { ...phased(raw, record.phase), reason: 'legacy-conflict' };
            const expected = expectedLegacy[i];
            if (expected !== null && get(source) !== null) {
              change(source, expected, null, raw, () => requireBound(compareSources(), 'legacy-conflict'));
            }
          }
          const manual = encodeBound({ ...record, phase: 'manual-only' });
          change(key, raw, manual, raw, () => {
            verifyCompanions(record);
            requireBound(noLegacy(), 'legacy-conflict');
          });
          raw = manual;
        }
        verifyCompanions(record);
        requireBound(noLegacy(), 'legacy-conflict');
        const { producer, ...intent } = record.work;
        return { ...phased(raw, 'manual-only'), work: { ...intent, uid, path, attemptId: record.attemptId, events } };
      }, token);
    },
    beginCleanup(token, reason) {
      return attempt(raw => {
        const { record } = readOwned(raw);
        requireBound((reason === 'terminal' && record.phase === 'manual-only' && record.work.producer.epoch === epoch) ||
          (reason === 'discard' && ['transfer-incomplete', 'manual-only'].includes(record.phase)));
        if (reason === 'terminal') verifyCompanions(record);
        const cleanup = encodeBound({ ...record, phase: 'cleanup-only', reason });
        change(key, raw, cleanup, raw);
        return phased(cleanup, 'cleanup-only');
      }, token);
    },
    resumeCleanup(token) {
      return attempt(raw => {
        const { record } = readOwned(raw);
        const parts = record.phase === 'cleanup-only' ? companions(record) : [];
        const verifyRemoved = () => requireBound(parts.map(([name]) => get(name)).every(value => value === null), 'companion');
        if (record.phase === 'cleanup-only') {
          for (const [name, bytes] of parts) {
            if (get(name) !== null) change(name, bytes, null, raw);
          }
          verifyRemoved();
        } else requireBound(record.phase === 'conflict');
        let clear = false;
        try { clear = noLegacy(); } catch { /* Unknown overlap remains blocked. */ }
        if (!clear) {
          if (record.phase === 'conflict') return phased(raw, 'conflict');
          const { uid, path, attemptId, version } = record;
          const marker = encodeBound({ uid, path, attemptId, version, phase: 'conflict' });
          change(key, raw, marker, raw, verifyRemoved);
          return phased(marker, 'conflict');
        }
        change(key, raw, null, raw, () => {
          verifyRemoved();
          requireBound(noLegacy(), 'legacy-conflict');
        });
        return phased(null, 'absent');
      }, token);
    }
  };
}
