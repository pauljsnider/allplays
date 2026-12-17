'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildCalendarFeedRecurringMastersQuery,
  createBoundedTeamCalendarFeedResponder
} = require('../calendar-feed-window-core.cjs');
const { buildTeamCalendarIcs } = require('../team-calendar-feed-core.cjs');

function createMockResponse() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    }
  };
}

function makeRecurringMasterDoc(index) {
  return {
    id: `practice-series-${index}`,
    data: () => ({
      type: 'practice',
      isSeriesMaster: true,
      date: new Date('2025-01-06T18:00:00Z'),
      startTime: '18:00',
      endTime: '19:30',
      title: `Weekly Skills ${index}`,
      location: 'North Field',
      recurrence: {
        freq: 'weekly',
        interval: 1,
        byDays: ['MO']
      }
    })
  };
}

test('serves complete ICS when recurring masters are exactly at the configured budget', async () => {
  const maxRecurringMasters = 3;
  let capturedLimit = null;
  const masterDocs = Array.from({ length: maxRecurringMasters }, (_, i) => makeRecurringMasterDoc(i + 1));
  const errors = [];

  const handler = createBoundedTeamCalendarFeedResponder({
    maxRecurringMasters,
    resolveCredential: async () => ({
      allowed: true,
      request: { teamId: 'team-1' },
      team: { name: 'Sharks', timeZone: 'UTC' }
    }),
    getGamesQuery: () => ({
      get: async () => ({
        docs: [{
          id: 'game-1',
          data: () => ({
            type: 'game',
            date: new Date('2026-07-28T18:00:00Z'),
            opponent: 'Tigers',
            location: 'Field 1',
            status: 'scheduled'
          })
        }]
      })
    }),
    getRecurringMastersQuery: (_teamId, options) => buildCalendarFeedRecurringMastersQuery({
      where() {
        return {
          limit(value) {
            capturedLimit = value;
            return {
              get: async () => ({ docs: masterDocs.slice(0, value) })
            };
          }
        };
      }
    }, options),
    buildCalendarIcs: ({ teamId, team, events }) => buildTeamCalendarIcs({
      teamId,
      team,
      events,
      now: new Date('2026-07-25T12:00:00Z')
    }),
    logger: {
      error: (...args) => errors.push(args)
    }
  });

  const res = createMockResponse();
  await handler({ method: 'GET', query: { teamId: 'team-1', token: 'SUPER_SECRET_TOKEN_VALUE' } }, res);

  assert.equal(capturedLimit, maxRecurringMasters + 1);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'private, max-age=300');
  assert.match(res.body, /BEGIN:VCALENDAR/);
  assert.match(res.body, /SUMMARY:Sharks vs Tigers/);
  assert.match(res.body, /SUMMARY:Weekly Skills 3/);
  assert.equal(errors.length, 0);
});

test('returns 503 with Cache-Control: no-store and logs without token leakage when recurring masters exceed budget', async () => {
  const maxRecurringMasters = 3;
  let icsBuildCalled = false;
  const masterDocs = Array.from({ length: maxRecurringMasters + 1 }, (_, i) => makeRecurringMasterDoc(i + 1));
  const errors = [];

  const handler = createBoundedTeamCalendarFeedResponder({
    maxRecurringMasters,
    resolveCredential: async () => ({
      allowed: true,
      request: { teamId: 'team-overflow' },
      team: { name: 'Sharks', timeZone: 'UTC' }
    }),
    getGamesQuery: () => ({
      get: async () => ({ docs: [] })
    }),
    getRecurringMastersQuery: (_teamId, options) => buildCalendarFeedRecurringMastersQuery({
      where() {
        return {
          limit(value) {
            return {
              get: async () => ({ docs: masterDocs.slice(0, value) })
            };
          }
        };
      }
    }, options),
    buildCalendarIcs: () => {
      icsBuildCalled = true;
      return 'BEGIN:VCALENDAR';
    },
    logger: {
      error: (...args) => errors.push(args)
    }
  });

  const res = createMockResponse();
  await handler({ method: 'GET', query: { teamId: 'team-overflow', token: 'SUPER_SECRET_TOKEN_VALUE' } }, res);

  assert.equal(icsBuildCalled, false);
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body, 'Calendar feed temporarily unavailable');
  assert.doesNotMatch(String(res.body), /BEGIN:VEVENT|BEGIN:VCALENDAR/);
  assert.equal(errors.length, 1);
  assert.deepEqual(errors[0][1], {
    teamId: 'team-overflow',
    maxRecurringMasters: 3,
    returnedCount: 4
  });
  assert.doesNotMatch(JSON.stringify(errors), /SUPER_SECRET_TOKEN_VALUE/);
});
