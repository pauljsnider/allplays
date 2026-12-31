const { createHash } = require('node:crypto');
const { Timestamp, GeoPoint, DocumentReference } = require('firebase-admin/firestore');

function normalizeScheduleStatus(value) {
  return String(value || '').trim().toLowerCase();
}

function toNumericScore(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function normalizeComparableValue(value) {
  if (value == null) {
    return null;
  }

  if (typeof value?.toMillis === 'function') {
    const millis = value.toMillis();
    if (Number.isFinite(millis)) {
      return { __type: 'timestamp', value: millis };
    }
  }

  if (value instanceof Date) {
    return { __type: 'date', value: value.getTime() };
  }

  if (Array.isArray(value)) {
    return value.map((entry) => normalizeComparableValue(entry));
  }

  if (typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce((normalized, key) => {
        normalized[key] = normalizeComparableValue(value[key]);
        return normalized;
      }, {});
  }

  return value;
}

function valuesDiffer(beforeValue, afterValue) {
  return JSON.stringify(normalizeComparableValue(beforeValue)) !== JSON.stringify(normalizeComparableValue(afterValue));
}

function getGameNotificationLifecycle(game) {
  const markers = [normalizeScheduleStatus(game?.status), normalizeScheduleStatus(game?.liveStatus)];
  return {
    hasFinalMarker: markers.some((status) => status === 'completed' || status === 'final'),
    canceled: game?.isCancelled === true || markers.some((status) => status === 'canceled' || status === 'cancelled'),
    deleted: game?.deleted === true || game?.isDeleted === true || markers.includes('deleted')
  };
}

function hasDiscardableLifecycle(game) {
  const { hasFinalMarker, canceled, deleted } = getGameNotificationLifecycle(game);
  return !hasFinalMarker && !canceled && !deleted &&
    (!Object.hasOwn(game, 'type') || game.type === 'game') &&
    [game.status, game.liveStatus].every((status) => status == null ||
      (typeof status === 'string' && ['', 'scheduled', 'live'].includes(normalizeScheduleStatus(status)))) &&
    ['completed', 'isFinal', 'isCancelled', 'isCanceled', 'cancelled', 'canceled', 'deleted', 'isDeleted', 'started', 'hasStarted', 'live']
      .every((key) => game[key] == null || game[key] === false);
}

function detectGameNotificationCategory(beforeGame, afterGame) {
  const before = getGameNotificationLifecycle(beforeGame);
  const after = getGameNotificationLifecycle(afterGame);
  // A stale Final marker must not mask cancellation, deletion, or restoration.
  if ((before.hasFinalMarker || after.hasFinalMarker) &&
      (before.canceled !== after.canceled || before.deleted !== after.deleted)) {
    return 'schedule';
  }

  // Use only the event snapshots: a delayed correction is still a correction.
  const staysFinal = before.hasFinalMarker && after.hasFinalMarker &&
    !before.canceled && !before.deleted && !after.canceled && !after.deleted;
  if (!staysFinal && (
    toNumericScore(beforeGame?.homeScore) !== toNumericScore(afterGame?.homeScore) ||
    toNumericScore(beforeGame?.awayScore) !== toNumericScore(afterGame?.awayScore)
  )) {
    return 'liveScore';
  }

  const scheduleFields = ['date', 'location', 'status', 'opponent', 'title'];
  const scheduleChanged = scheduleFields.some((field) => {
    if (staysFinal && field === 'status' && afterGame?.status === 'completed') return false;
    return valuesDiffer(beforeGame?.[field] ?? null, afterGame?.[field] ?? null);
  });

  return scheduleChanged ? 'schedule' : null;
}

function parseDiscardId(id) {
  const parts = typeof id === 'string' && /^discard-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})-([0-9a-f]{64})-([0-9a-f]{16})$/.exec(id);
  return parts && parts[0] === id ? { nonce: parts[1], tupleDigest: parts[2] } : null;
}

function discardIdWithTag(stem, first, serve) {
  const tag = createHash('sha256').update(JSON.stringify([stem, first, serve])).digest('hex').slice(0, 16);
  return stem + '-' + tag;
}

function exactStoredEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Timestamp) return b instanceof Timestamp && a.seconds === b.seconds && a.nanoseconds === b.nanoseconds;
  if (Buffer.isBuffer(a)) return Buffer.isBuffer(b) && a.equals(b);
  if (a instanceof Date) return b instanceof Date && a.getTime() === b.getTime();
  if (a instanceof GeoPoint || a instanceof DocumentReference) return b instanceof a.constructor && a.isEqual(b);
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => exactStoredEqual(v, b[i]));
  if (![Object.prototype, null].includes(Object.getPrototypeOf(a)) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(b))) {
    // Firestore vector values are SDK objects; never flatten unknown types.
    return a.constructor === b.constructor && typeof a.isEqual === 'function' && a.isEqual(b);
  }
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && exactStoredEqual(a[k], b[k]));
}

const resetRemovals = 'liveStartedAt trackingStartedAt clockUpdatedAt scoreStreamSessionId teamScore opponentScore score'.split(' ');
function discardProjection(game, { resetId, uid, first, serve, stamp }) {
  const fields = {
    status: 'scheduled', liveStatus: 'scheduled', scoreOrientation: 'venue',
    homeScore: 0, awayScore: 0, liveClockMs: 0, liveClockRunning: false, liveHasData: false,
    period: first, liveClockPeriod: first, liveResetEventId: resetId, liveClockUpdatedBy: uid,
    scoreUpdatedBy: uid, liveResetAt: stamp, liveClockUpdatedAt: stamp, scoreUpdatedAt: stamp
  };
  if (Object.hasOwn(game, 'gameClockMs')) fields.gameClockMs = 0;
  if (Object.hasOwn(game, 'currentPeriod')) fields.currentPeriod = first;
  if (serve !== null) fields.servingTeam = serve;
  if (game.opponentStats != null) {
    fields.opponentStats = Object.fromEntries(Object.entries(game.opponentStats).map(([id, row]) =>
      [id, Object.fromEntries(['id', 'name', 'number', 'playerId', 'photoUrl']
        .filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]))]));
  }
  const expected = { ...game, ...fields };
  for (const key of resetRemovals) delete expected[key];
  return { fields, expected, remove: resetRemovals };
}

function discardMarker({ resetId, uid, first, stamp }) {
  return { eventId: resetId, type: 'reset', createdBy: uid, homeScore: 0, awayScore: 0,
    gameClockMs: 0, period: first, liveStatsVersion: 1, liveStatsEpoch: 'id:' + resetId, createdAt: stamp };
}

function discardReceipt({ path, uid, stamp, tupleDigest }) {
  return { gamePath: path, actorUid: uid, tupleDigest, createdAt: stamp };
}

function matchesDiscardReceipt(receipt, proof) {
  return receipt?.exists === true && receipt.id === proof.resetId &&
    receipt.ref?.path === 'trackingDiscardReceipts/' + proof.resetId &&
    proof.stamp instanceof Timestamp && proof.version instanceof Timestamp &&
    exactStoredEqual(receipt.createTime, proof.version) && exactStoredEqual(receipt.updateTime, proof.version) &&
    exactStoredEqual(receipt.data(), discardReceipt(proof));
}

function discardNotificationCandidate(change, teamId, gameId, before, after) {
  const path = 'teams/' + teamId + '/games/' + gameId;
  const resetId = after.liveResetEventId;
  const binding = parseDiscardId(resetId);
  if (!binding || before.liveResetEventId === resetId || change.before.ref?.path !== path ||
      change.after.ref?.path !== path || !hasDiscardableLifecycle(before) ||
      ![undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'].includes(before.trackingEngine)) return null;
  const uid = after.scoreUpdatedBy;
  const first = after.liveClockPeriod;
  const stamp = after.liveResetAt;
  const serve = after.servingTeam ?? null;
  if (typeof uid !== 'string' || !uid || typeof first !== 'string' || !first.trim() ||
      !(stamp instanceof Timestamp) || !(change.after.updateTime instanceof Timestamp) ||
      ![undefined, 'home', 'away'].includes(before.servingTeam) ||
      ![undefined, 'home'].includes(after.servingTeam) ||
      (before.servingTeam !== undefined && serve !== 'home') ||
      discardIdWithTag(resetId.slice(0, -17), first, serve) !== resetId) return null;
  if (before.opponentStats != null && (typeof before.opponentStats !== 'object' ||
      Array.isArray(before.opponentStats) || Object.values(before.opponentStats).some((row) =>
        !row || typeof row !== 'object' || Array.isArray(row)))) return null;
  const proof = { ...binding, path, resetId, uid, first, stamp, serve, version: change.after.updateTime };
  return exactStoredEqual(discardProjection(before, proof).expected, after) ? proof : null;
}

module.exports = {
  getGameNotificationLifecycle, detectGameNotificationCategory, normalizeScheduleStatus, toNumericScore, valuesDiffer,
  hasDiscardableLifecycle,
  parseDiscardId, discardIdWithTag, exactStoredEqual, discardProjection, discardMarker,
  discardReceipt, matchesDiscardReceipt, discardNotificationCandidate
};
