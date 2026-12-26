const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;
const CALENDAR_FEED_LOOKBACK_DAYS = 90;
const CALENDAR_FEED_LOOKAHEAD_DAYS = 365;
const CALENDAR_FEED_MAX_RECURRING_MASTERS = 200;

function getCalendarFeedDateWindow(now = new Date()) {
  const anchor = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(anchor.getTime())) {
    throw new TypeError('Calendar feed window requires a valid date');
  }

  return {
    start: new Date(anchor.getTime() - CALENDAR_FEED_LOOKBACK_DAYS * MILLIS_PER_DAY),
    end: new Date(anchor.getTime() + CALENDAR_FEED_LOOKAHEAD_DAYS * MILLIS_PER_DAY)
  };
}

function normalizeCalendarFeedRecurringMastersLimit(
  maxRecurringMasters = CALENDAR_FEED_MAX_RECURRING_MASTERS
) {
  // Firestore encodes limit as int32. Reserve one slot for the overflow probe.
  if (!Number.isInteger(maxRecurringMasters) || maxRecurringMasters < 1 || maxRecurringMasters >= 2_147_483_647) {
    throw new RangeError('Calendar feed recurring-master limit must be a positive integer below 2147483647');
  }
  return maxRecurringMasters;
}

function buildCalendarFeedGamesQuery(gamesCollection, { now = new Date() } = {}) {
  if (!gamesCollection || typeof gamesCollection.where !== 'function') {
    throw new TypeError('Calendar feed games collection must support bounded queries');
  }

  const { start, end } = getCalendarFeedDateWindow(now);
  return gamesCollection
    .where('date', '>=', start)
    .where('date', '<=', end)
    .orderBy('date');
}

function buildCalendarFeedRecurringMastersQuery(
  gamesCollection,
  { maxRecurringMasters = CALENDAR_FEED_MAX_RECURRING_MASTERS } = {}
) {
  if (!gamesCollection || typeof gamesCollection.where !== 'function') {
    throw new TypeError('Calendar feed games collection must support recurring-master queries');
  }
  const normalizedLimit = normalizeCalendarFeedRecurringMastersLimit(maxRecurringMasters);
  const filteredQuery = gamesCollection.where('isSeriesMaster', '==', true);
  if (!filteredQuery || typeof filteredQuery.limit !== 'function') {
    throw new TypeError('Calendar feed recurring-master query must support limit()');
  }
  return filteredQuery.limit(normalizedLimit + 1);
}

function isCalendarFeedRecurringMastersOverflow(
  recurringMastersSnap,
  { maxRecurringMasters = CALENDAR_FEED_MAX_RECURRING_MASTERS } = {}
) {
  const normalizedLimit = normalizeCalendarFeedRecurringMastersLimit(maxRecurringMasters);
  const count = Array.isArray(recurringMastersSnap)
    ? recurringMastersSnap.length
    : (Array.isArray(recurringMastersSnap?.docs)
      ? recurringMastersSnap.docs.length
      : Number(recurringMastersSnap?.size || 0));
  return count > normalizedLimit;
}

function buildRecurringMastersOverflowLogContext(
  teamId,
  {
    maxRecurringMasters = CALENDAR_FEED_MAX_RECURRING_MASTERS,
    returnedCount = maxRecurringMasters + 1
  } = {}
) {
  const normalizedLimit = normalizeCalendarFeedRecurringMastersLimit(maxRecurringMasters);
  return {
    teamId: String(teamId || ''),
    maxRecurringMasters: normalizedLimit,
    returnedCount: Number(returnedCount || 0)
  };
}

module.exports = {
  CALENDAR_FEED_LOOKAHEAD_DAYS,
  CALENDAR_FEED_LOOKBACK_DAYS,
  CALENDAR_FEED_MAX_RECURRING_MASTERS,
  buildCalendarFeedGamesQuery,
  buildCalendarFeedRecurringMastersQuery,
  buildRecurringMastersOverflowLogContext,
  getCalendarFeedDateWindow,
  isCalendarFeedRecurringMastersOverflow,
  normalizeCalendarFeedRecurringMastersLimit
};
