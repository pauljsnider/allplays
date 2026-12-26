'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const admin = require('firebase-admin');
const feed = require('../team-calendar-feed-core.cjs');

const maxRecurringMasters = 200;
const render = feed.buildTeamCalendarIcs;
const buildIcs = test.mock.fn((args) => render({ ...args, now: new Date('2026-07-25T12:00:00Z') }));
let teamCalendarFeed;

test.before(() => {
  // Load the deployed handler with a fixture credential and a deterministic ICS clock.
  test.mock.method(feed, 'createTeamCalendarFeedCredentialResolver', () => async ({ teamId }) => ({
    allowed: true,
    request: { teamId },
    team: { name: 'Sharks', timeZone: 'UTC' }
  }));
  test.mock.method(feed, 'buildTeamCalendarIcs', buildIcs);
  ({ teamCalendarFeed } = require('../index.js'));
});
test.after(() => test.mock.restoreAll());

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
        byDays: ['MO'],
        until: '2026-05-04'
      }
    })
  };
}

async function requestFeed(t, count) {
  const masterDocs = Array.from({ length: count }, (_, i) => makeRecurringMasterDoc(i + 1));
  const game = {
    id: 'game-1',
    data: () => ({
      type: 'game',
      date: new Date('2026-07-28T18:00:00Z'),
      opponent: 'Tigers',
      location: 'Field 1',
      status: 'scheduled'
    })
  };
  const errors = [];
  t.mock.method(console, 'error', (...args) => errors.push(args));
  let capturedLimit;
  t.mock.method(admin.firestore(), 'collection', (path) => {
    assert.equal(path, 'teams/team-1/games');
    let recurring = false;
    return {
      where(field, op, value) {
        if (field === 'isSeriesMaster') {
          assert.deepEqual([op, value], ['==', true]);
          recurring = true;
        }
        return this;
      },
      orderBy() { return this; },
      limit(value) {
        assert.ok(recurring);
        capturedLimit = value;
        return this;
      },
      async get() {
        const docs = recurring ? masterDocs.slice(0, capturedLimit) : [game];
        return { docs, size: docs.length };
      }
    };
  });

  buildIcs.mock.resetCalls();
  const res = createMockResponse();
  await teamCalendarFeed({ method: 'GET', query: { teamId: 'team-1', token: 'fixture-only' } }, res);
  return { res, capturedLimit, errors };
}

for (const count of [1, maxRecurringMasters]) {
  test(`serves complete ICS for recurring master count ${count}`, async (t) => {
    const { res, capturedLimit, errors } = await requestFeed(t, count);
    assert.equal(capturedLimit, maxRecurringMasters + 1);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Cache-Control'], 'private, max-age=300');
    assert.match(res.body, /BEGIN:VCALENDAR/);
    assert.match(res.body, /SUMMARY:Sharks vs Tigers/);
    const series = new Set(res.body.match(/SUMMARY:Weekly Skills \d+/g));
    assert.equal(series.size, count);
    assert.ok(series.has(`SUMMARY:Weekly Skills ${count}`));
    assert.equal(buildIcs.mock.callCount(), 1);
    assert.equal(errors.length, 0);
  });
}

test('returns 503 with Cache-Control: no-store and logs without token leakage when recurring masters exceed budget', async (t) => {
  const { res, capturedLimit, errors } = await requestFeed(t, maxRecurringMasters + 1);
  assert.equal(buildIcs.mock.callCount(), 0);
  assert.equal(capturedLimit, maxRecurringMasters + 1);
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body, 'Calendar feed temporarily unavailable');
  assert.doesNotMatch(String(res.body), /BEGIN:VEVENT|BEGIN:VCALENDAR/);
  assert.equal(errors.length, 1);
  assert.deepEqual(errors[0][1], {
    teamId: 'team-1',
    maxRecurringMasters,
    returnedCount: maxRecurringMasters + 1
  });
  assert.doesNotMatch(JSON.stringify(errors), /fixture-only/);
});
