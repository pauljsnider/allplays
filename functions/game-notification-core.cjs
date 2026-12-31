// Keep shared lifecycle and routing independent of the server-only Admin SDK.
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

module.exports = {
  getGameNotificationLifecycle,
  detectGameNotificationCategory,
  normalizeScheduleStatus,
  toNumericScore,
  valuesDiffer
};
