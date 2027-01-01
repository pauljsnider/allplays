'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');

process.env.GCLOUD_PROJECT = 'demo-schedules'; // node --test gives each file its own process
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-schedules' });
const functions = require('firebase-functions/v1');
const { onSchedule } = require('firebase-functions/v2/scheduler');

// A release updates every scheduled job, and "every 24 hours" then starts to wait again.
// With several releases a day the wait never ends: six jobs stopped on December 24, 2026 (#6068).
// This asks the loaded functions, as a deploy does, so it doesn't matter how a schedule is written.
// It uses the deploy's own list, which also finds jobs in groups: exports.group = { job } is deployed as group-job.
// A schedule that is only known at deploy time is refused in tests/unit/functions-schedule-literals.test.js.
const { extractStack } = require(path.resolve(require.resolve('firebase-functions/v1'), '../../runtime/loader.js'));
const schedulesOf = (exported) => {
  const endpoints = {};
  extractStack(exported, endpoints, [], {});
  return Object.entries(endpoints).filter(([, { scheduleTrigger }]) => scheduleTrigger).map(([name, { scheduleTrigger }]) => {
    const { schedule, timeZone } = scheduleTrigger;
    return { name, schedule, timeZone: typeof timeZone === 'string' ? timeZone : null };
  });
};
const waitsForHours = ({ schedule }) => /^\s*every\s+(?:\d+\s+)?(?:hour|day)s?\b/i.test(schedule);
const names = (jobs) => jobs.map(({ name }) => name).sort();

const jobs = schedulesOf(require('../index.js'));

test('the three clean-up jobs run at a fixed time at night, in different minutes', () => {
  const at = (name) => jobs.find((job) => job.name === name);
  const timeZone = 'America/Chicago';
  assert.deepEqual(at('sweepStaleNotificationDeviceTokens'), { name: 'sweepStaleNotificationDeviceTokens', schedule: '7 3 * * *', timeZone });
  assert.deepEqual(at('sweepIneligiblePublicUserProfiles'), { name: 'sweepIneligiblePublicUserProfiles', schedule: '27 3 * * *', timeZone });
  assert.deepEqual(at('reconcileLegacyTeamOwnership'), { name: 'reconcileLegacyTeamOwnership', schedule: '47 3 * * *', timeZone });
});

test('no other job waits for hours or days, because each release restarts that wait', () => {
  // Only these three are left. They write to families, and #6592 moves them once nobody can get an old or a second reminder.
  assert.deepEqual(names(jobs.filter(waitsForHours)), [
    'queueDueRegistrationFailedPaymentReminders',
    'sendFeeUnpaidDueReminders',
    'sendPracticePacketDueTomorrowReminders'
  ]);
});

test('a new job that waits for hours is found however it is written, and nothing else is', () => {
  const run = async () => {};
  const added = {
    plain: functions.pubsub.schedule('every 24 hours').onRun(run),
    spaced: functions.pubsub.schedule ('every 2 hours').onRun(run),
    options: functions.runWith({ memory: '1GB' }).pubsub.schedule(`every  1  hour`).timeZone('America/Chicago').onRun(run),
    days: functions.pubsub.schedule('every 2 days').onRun(run),
    newer: onSchedule ('every 2 hours', run),
    newerOptions: onSchedule({ schedule: 'every 24 hours', timeZone: 'America/Chicago' }, run),
    // commentedOut: functions.pubsub.schedule('every 24 hours').onRun(run),
    minutes: functions.pubsub.schedule('every 15 minutes').onRun(run),
    newerMinutes: onSchedule('every 5 minutes', run),
    fixed: functions.pubsub.schedule('7 3 * * *').timeZone('America/Chicago').onRun(run),
    noSchedule: functions.https.onCall(run)
  };
  assert.equal(schedulesOf(added).length, 9);
  assert.deepEqual(names(schedulesOf(added).filter(waitsForHours)), ['days', 'newer', 'newerOptions', 'options', 'plain', 'spaced']);
});

test('a job in a group is found as well, one or two levels deep', () => {
  const run = async () => {};
  const ways = (schedule) => ({
    older: functions.pubsub.schedule(schedule).onRun(run),
    newer: onSchedule(schedule, run),
    options: onSchedule({ schedule }, run)
  });
  const grouped = (schedule) => ({ jobs: { ...ways(schedule), nightly: ways(schedule) } });
  const found = ['jobs-newer', 'jobs-nightly-newer', 'jobs-nightly-older', 'jobs-nightly-options', 'jobs-older', 'jobs-options'];
  for (const schedule of ['every 24 hours', 'every 2 hours', 'every 1 day']) {
    assert.deepEqual(names(schedulesOf(grouped(schedule)).filter(waitsForHours)), found);
  }
  for (const schedule of ['every 15 minutes', '7 3 * * *']) {
    assert.deepEqual(names(schedulesOf(grouped(schedule))), found);
    assert.deepEqual(schedulesOf(grouped(schedule)).filter(waitsForHours), []);
  }
});
