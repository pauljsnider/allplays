'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Timestamp } = require('firebase-admin/firestore');
const { makePracticeData, makePracticeSnapshot } = require('./parent-practice-fixtures.cjs');
const {
  decodePracticeDate,
  projectParentPracticeSession
} = require('../parent-practice-session-projection-core.cjs');

// Match the Functions runtime for Classic-compatible zone-less strings.
process.env.TZ = 'Etc/UTC';

const project = (data) => projectParentPracticeSession(makePracticeSnapshot(data));

test('T3a: exact fresh projection with path identity and no private data', () => {
  const data = makePracticeData();
  const snapshot = makePracticeSnapshot(data);
  let reads = 0;
  snapshot.data = () => { reads++; return data; };
  const expected = {
    id: 'session-a', teamId: 'team-a', eventId: 'series__2024-02-29',
    title: 'Passing practice', date: '2024-02-29T23:30:00.000Z', endDate: '2024-03-01T00:30:00.000Z',
    location: 'Gym', status: 'draft', homePacketGenerated: true,
    homePacketContent: {
      blocks: [{
        type: 'drill', drillTitle: 'Passing', title: 'Pairs',
        description: '  Pass and move  ', duration: 6
      }],
      totalMinutes: 8
    },
    attendance: {
      hasRecordedAttendance: true, legacyVisible: true, recordedCount: 4, rosterSize: 7,
      presentCount: 2, lateCount: 1, absentCount: 1
    }
  };
  const first = projectParentPracticeSession(snapshot);
  const second = projectParentPracticeSession(snapshot);
  assert.equal(reads, 2);
  assert.deepEqual(first, expected);
  assert.deepEqual(second, expected);
  first.homePacketContent.blocks[0].duration = 90;
  first.homePacketContent.blocks.push({ title: 'Extra' });
  first.attendance.rosterSize = 98;
  assert.deepEqual(second, expected);
  assert.deepEqual(data, makePracticeData());
  const serialized = JSON.stringify(second);
  assert.doesNotMatch(serialized, /private-/);
  assert.deepEqual(JSON.parse(serialized), expected);
  data.homePacketContent.blocks[0].duration = 10;
  assert.equal(projectParentPracticeSession(snapshot).homePacketContent.blocks[0].duration, 10);
  assert.deepEqual(second, expected);
});

test('T3a: label defaults and exact string event linkage', () => {
  assert.deepEqual(project({ eventId: 4, title: '  ', location: 2, status: [] }), {
    id: 'session-a', teamId: 'team-a', eventId: null, title: 'Practice',
    date: null, endDate: null, location: '', status: 'draft',
    homePacketGenerated: false, homePacketContent: null, attendance: null
  });
  for (const eventId of ['', ' one-off ']) assert.equal(project({ eventId }).eventId, eventId);
  assert.equal(project({}).eventId, null);
});

test('T3b: both date fields use the UTC decoder; only nullish endDate falls back', () => {
  const iso = '2024-02-29T23:30:00.000Z';
  for (const value of ['2024-02-29T17:30:00-06:00', '2024-02-29T23:30:00', 'Feb 29, 2024 23:30:00', new Date(iso), 1709249400000]) {
    assert.equal(decodePracticeDate(value), iso);
    const item = project({ date: value, endDate: value, end: 1 });
    assert.equal(item.date, iso);
    assert.equal(item.endDate, iso);
  }
  for (const value of [undefined, null, '', 'invalid', new Date(NaN), 0, NaN, Infinity, -Infinity, 9e15, true,
    ['2024-02-29'], { seconds: 0, nanoseconds: 0 }, { toDate: () => new Date(0) }]) {
    assert.equal(decodePracticeDate(value), null);
    const item = project({ date: value, endDate: value, end: -1 });
    assert.equal(item.date, null);
    assert.equal(item.endDate, value == null ? '1969-12-31T23:59:59.999Z' : null);
  }
  for (const [value, expected] of [
    [new Date(0), '1970-01-01T00:00:00.000Z'],
    [-1, '1969-12-31T23:59:59.999Z'],
    [new Timestamp(-1, 999999999), '1969-12-31T23:59:59.999Z'],
    [new Timestamp(0, 750000), '1970-01-01T00:00:00.000Z'],
    [new Timestamp(-62135596800, 0), '0001-01-01T00:00:00.000Z'],
    [new Timestamp(253402300799, 999999999), '9999-12-31T23:59:59.999Z'],
    ['0001-01-01T00:00:00+01:00', null],
    ['9999-12-31T23:59:59-01:00', null]
  ]) {
    assert.equal(decodePracticeDate(value), expected);
  }
});

test('T4a: publication is recomputed for the same draft and requires usable blocks', () => {
  const data = makePracticeData();
  const published = project(data);
  assert.equal(published.status, 'draft');
  assert.equal(published.homePacketGenerated, true);
  for (const flag of [false, 'true', undefined]) {
    if (flag === undefined) delete data.homePacketGenerated;
    else data.homePacketGenerated = flag;
    const item = project(data);
    assert.equal(item.id, published.id);
    assert.equal(item.homePacketGenerated, false);
    assert.equal(item.homePacketContent, null);
  }
  assert.equal(published.homePacketContent.blocks.length, 1);
  data.homePacketGenerated = true;
  for (const content of [undefined, { blocks: {} }, { blocks: [] }, { blocks: [{ title: ' ', duration: '2x' }] }]) {
    const item = project({ ...data, homePacketContent: content });
    assert.equal(item.homePacketGenerated, false);
    assert.equal(item.homePacketContent, null);
  }
});

test('T4b: retain only allowlisted block fields and safe durations, in order', () => {
  class NonMap { title = 'Ignored'; }
  const invalid = [-1, 0.5, true, ['1'], {}, '+2', '-0', '1.0', '2e1', '12x', ' 1', '1 ', '1\n',
    '١', '', Number.MAX_SAFE_INTEGER + 1, '9007199254740992', Infinity];
  const blocks = [
    null, [], new Date(0), new Timestamp(0, 0), new NonMap(), { title: { text: 'nested' } },
    { type: '\t', description: false, duration: 0 },
    Object.assign(Object.create(null), { drillTitle: ' Pairs ', duration: '007', note: 'private-null-map' }),
    ...invalid.map((duration) => ({ duration })),
    { description: 'Keep text', duration: 'no' }
  ];
  const packet = (items, totalMinutes) =>
    project({ homePacketGenerated: true, homePacketContent: { blocks: items, totalMinutes } }).homePacketContent;
  const expectedBlocks = [{ duration: 0 }, { drillTitle: ' Pairs ', duration: 7 }, { description: 'Keep text' }];
  assert.deepEqual(packet(blocks, '009'), { blocks: expectedBlocks, totalMinutes: 9 });
  for (const total of [0, '00', undefined, ...invalid]) {
    assert.deepEqual(packet(blocks, total), { blocks: expectedBlocks, totalMinutes: 7 });
  }
  assert.deepEqual(packet([{ title: 'Untimed' }]), { blocks: [{ title: 'Untimed' }], totalMinutes: 0 });
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(packet([{ duration: max }, { title: 'Drop even the title', duration: 1 }, { duration: '0' }]),
    { blocks: [{ duration: max }, { duration: 0 }], totalMinutes: max });
});

test('T4c: preserve cancellations and IDs for the real Classic event filter', async () => {
  const { filterVisiblePracticeSessions } = await import('../../js/parent-dashboard-practice-sessions.js');
  const links = [
    ['single', 'one-off', 'cancelled'],
    ['excluded', 'series__2024-02-29', 'draft'],
    ['sibling', 'series__2024-03-07', 'draft'],
    ['standalone', null, 'draft'],
    ['session-only', 'no-match', 'cancelled']
  ];
  const items = links.map(([id, eventId, status]) =>
    projectParentPracticeSession(makePracticeSnapshot({ eventId, status }, { id })));
  assert.deepEqual(items.map(({ id, eventId, status }) => [id, eventId, status]), links);
  const events = [
    { id: 'one-off', type: 'practice', status: 'cancelled' },
    { id: 'series', type: 'practice', status: 'scheduled', exDates: ['2024-02-29'] }
  ];
  assert.deepEqual(filterVisiblePracticeSessions(items, events).map(({ id }) => id), ['sibling', 'standalone', 'session-only']);
  events[1].status = 'cancelled';
  assert.deepEqual(filterVisiblePracticeSessions(items, events).map(({ id }) => id), ['standalone', 'session-only']);
});

const summary = (attendance) => project({ attendance }).attendance;
const onePresent = {
  hasRecordedAttendance: true, legacyVisible: false, recordedCount: 1, rosterSize: 1,
  presentCount: 1, lateCount: 0, absentCount: 0
};

test('T5a: count only plain attendance rows, never stored summary counts', () => {
  const malformed = [null, [], new Date(0), new Timestamp(0, 0), Object.create({ status: 'late' })];
  for (const attendance of [undefined, [], {}, { players: [] }, { checkedInCount: 7 }, { players: malformed }]) {
    assert.equal(summary(attendance), null);
  }
  for (const row of [{ status: 'present' }, Object.assign(Object.create(null), { status: 'present' })]) {
    assert.deepEqual(summary({
      players: [...malformed, row], checkedInCount: 1, recordedCount: 20, presentCount: 60, absentCount: 90
    }), onePresent);
  }
});

test('T5b: Classic visibility and recorded denominator stay separate from React roster', () => {
  const players = [{ status: 'present' }];
  for (const [count, legacyVisible] of [[1, false], [null, false], [undefined, false], ['1', true], [0, true]]) {
    assert.deepEqual(summary({ players, rosterSize: '07 seats', checkedInCount: count }),
      { ...onePresent, rosterSize: 7, legacyVisible });
  }
  assert.deepEqual(summary({ players, editedAt: true }), { ...onePresent, legacyVisible: true });
  for (const [note, legacyVisible] of [[' ', false], [3, false], [' note ', true]]) {
    assert.deepEqual(summary({ players: [{ status: 'present', note }] }), { ...onePresent, legacyVisible });
  }
  for (const [rosterSize, expected] of [
    ['  +004 seats', 4], [3, 3], [0, 1], ['-8', 1], ['bad', 1],
    ['9007199254740992', 1], [{ toString: () => '8' }, 1]
  ]) {
    assert.deepEqual(summary({ players, rosterSize }), { ...onePresent, rosterSize: expected });
  }
  assert.deepEqual(summary({
    players: [{ status: 'present' }, { status: 'late' }, { status: 'absent' }],
    checkedInCount: 2, rosterSize: 4
  }), { ...onePresent, legacyVisible: true, recordedCount: 3, rosterSize: 4, presentCount: 2, lateCount: 1, absentCount: 1 });
  for (const [row, legacyVisible] of [[{}, false], [{ status: '' }, false], [{ status: 'unknown' }, true]]) {
    assert.deepEqual(summary({ players: [row] }), { ...onePresent, legacyVisible, presentCount: 0 });
  }
});

const { projectClassicPracticeSession } = require('../parent-practice-session-projection-core.cjs');
const projectClassic = data => projectClassicPracticeSession(makePracticeSnapshot(data));
test('Classic date codec keeps validated spellings, numeric values and precise timestamps distinct', () => {
  for (const value of ['2026-11-15T18:30', '11/15/2026 6:30 PM', '3/8/2026 1:55 AM',
    '2026-11-15', 'Sun, 15 Nov 2026 18:30:00 GMT', 'Nov 15, 2026 6:30 PM',
    '2026-11-15T18:30:00.012-06:00', '2026-11-15 18:30:00']) {
    assert.deepEqual(projectClassic({ date: value }).date, { kind: 'text', value });
  }
  for (const value of [null, undefined, 'oops', 'meeting 2026', 'hello Jan 1, 2026', {}, 0, NaN, Infinity, 9e15]) {
    assert.equal(projectClassic({ date: value }).date, null);
  }
  assert.deepEqual(projectClassic({ date: new Timestamp(-1, 123456000) }).date,
    { kind: 'timestamp', seconds: -1, nanoseconds: 123456000 });
  for (const value of [1, -1.75, 0.75]) assert.deepEqual(projectClassic({ date: value }).date, { kind: 'millis', value });
  assert.equal(projectClassic({ endDate: 'bad', end: 1 }).endDate, null);
  assert.deepEqual(projectClassic({ endDate: null, end: 1 }).endDate, { kind: 'millis', value: 1 });
});

test('Classic projection exact allowlist, packet positions, minute display and attendance', () => {
  const data = {
    id: 'ignored', teamId: 'ignored', eventId: ' opaque ', title: ' X ', location: ' ', status: ' cancelled ',
    note: 'invisible', homePacketGenerated: true,
    homePacketContent: { totalMinutes: '00', note: 'invisible', blocks: [
      { notes: 'invisible' }, { title: '', description: ' padded ', duration: '+7 min' }, { duration: 4 }
    ] },
    attendance: { rosterSize: 3, players: [{ status: 'late', id: 'ignored' }, { status: 'absent', note: 'invisible' }] }
  };
  assert.deepEqual(JSON.parse(JSON.stringify(projectClassic(data))), {
    id: 'session-a', teamId: 'team-a', eventId: ' opaque ', title: ' X ', location: ' ', status: 'draft',
    date: null, endDate: null, homePacketGenerated: true,
    homePacketContent: { blocks: [{}, { title: '', description: ' padded ', duration: 7 }, { duration: 4 }], totalMinutes: '00' },
    attendance: { hasRecordedAttendance: true, legacyVisible: true, recordedCount: 2, rosterSize: 3,
      presentCount: 1, lateCount: 1, absentCount: 1 }
  });
  for (const [totalMinutes, expected] of [[undefined, 11], [0, 11], ['0', '0'], ['007', '007'], [5, 5], ['private', 11]]) {
    const packet = projectClassic({ ...data, homePacketContent: { ...data.homePacketContent, totalMinutes } });
    assert.equal(packet.homePacketContent.totalMinutes, expected);
  }
  for (const homePacketGenerated of [false, 'true', 1]) {
    assert.equal(projectClassic({ ...data, homePacketGenerated }).homePacketContent, null);
  }
  const blocks = [{ duration: Number.MAX_SAFE_INTEGER }, { duration: 1 }];
  assert.equal(projectClassic({ ...data, homePacketContent: { blocks } }).homePacketContent, null);
  assert.equal(projectClassic({ eventId: '', status: 'cancelled' }).eventId, '');
  assert.equal(projectClassic({ status: 'cancelled' }).status, 'cancelled');
  assert.equal(projectClassic({}).title, 'Practice');
  for (const [note, legacyVisible] of [[undefined, false], ['note only', true]]) {
    const { attendance } = projectClassic({ attendance: { players: [{ status: 'present', note }] } });
    assert.equal(attendance.legacyVisible, legacyVisible);
  }
});
