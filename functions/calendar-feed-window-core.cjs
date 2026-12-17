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
  if (!Number.isInteger(maxRecurringMasters) || maxRecurringMasters < 1) {
    throw new RangeError('Calendar feed recurring-master limit must be a positive integer');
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

function createBoundedTeamCalendarFeedResponder({
  resolveCredential,
  getGamesQuery,
  getRecurringMastersQuery,
  buildCalendarIcs,
  maxRecurringMasters = CALENDAR_FEED_MAX_RECURRING_MASTERS,
  logger = console
}) {
  const normalizedLimit = normalizeCalendarFeedRecurringMastersLimit(maxRecurringMasters);
  return async function handleTeamCalendarFeedRequest(req, res) {
    if (req.method !== 'GET') {
      res.status(405).send('Method not allowed');
      return;
    }

    try {
      const authorization = await resolveCredential(req.query || {});
      if (!authorization.allowed) {
        res.status(authorization.status).send(authorization.message);
        return;
      }
      const { teamId } = authorization.request;
      const { team } = authorization;

      const [eventsSnap, recurringMastersSnap] = await Promise.all([
        getGamesQuery(teamId).get(),
        getRecurringMastersQuery(teamId, { maxRecurringMasters: normalizedLimit }).get()
      ]);
      if (isCalendarFeedRecurringMastersOverflow(recurringMastersSnap, { maxRecurringMasters: normalizedLimit })) {
        logger.error(
          'Team calendar feed recurring-master scan budget exceeded',
          buildRecurringMastersOverflowLogContext(teamId, {
            maxRecurringMasters: normalizedLimit,
            returnedCount: recurringMastersSnap?.docs?.length ?? recurringMastersSnap?.size ?? 0
          })
        );
        res.set('Cache-Control', 'no-store');
        res.status(503).send('Calendar feed temporarily unavailable');
        return;
      }
      const recurringPracticeDocs = (recurringMastersSnap.docs || []).filter((docSnap) => {
        const event = docSnap.data() || {};
        return event.type === 'practice' && event.isSeriesMaster === true && Boolean(event.recurrence);
      });
      const eventDocs = new Map(
        [...(eventsSnap.docs || []), ...recurringPracticeDocs].map((docSnap) => [docSnap.id, docSnap])
      );
      const events = [...eventDocs.values()].map((docSnap) => {
        const game = { id: docSnap.id, ...(docSnap.data() || {}) };
        game.officiating = Array.isArray(game.officiating) ? game.officiating : (Array.isArray(game.officials) ? game.officials : []);
        return game;
      });
      const icsText = buildCalendarIcs({ teamId, team, events });

      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Content-Disposition', 'inline; filename="allplays-team-schedule.ics"');
      res.set('Cache-Control', 'private, max-age=300');
      res.status(200).send(icsText);
    } catch (error) {
      logger.error('Failed to build team calendar feed:', error);
      res.status(500).send('Calendar feed failed');
    }
  };
}

module.exports = {
  CALENDAR_FEED_LOOKAHEAD_DAYS,
  CALENDAR_FEED_LOOKBACK_DAYS,
  CALENDAR_FEED_MAX_RECURRING_MASTERS,
  buildCalendarFeedGamesQuery,
  buildCalendarFeedRecurringMastersQuery,
  buildRecurringMastersOverflowLogContext,
  createBoundedTeamCalendarFeedResponder,
  getCalendarFeedDateWindow,
  isCalendarFeedRecurringMastersOverflow,
  normalizeCalendarFeedRecurringMastersLimit
};
