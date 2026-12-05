const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MAX_DATE_RANGE_DAYS,
  MAX_LIMIT,
  projectAggregateAttendance,
  projectParentPracticeSession,
  createListParentPracticeSessionsHandler
} = require('../parent-practice-session-projection-core.cjs');

class FakeHttpsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function createFakeFirestore({ users = {}, sessionsByTeam = {} } = {}) {
  const queryLog = [];

  function makeQuery(teamId, filters = [], ordering = null, limitVal = null) {
    return {
      where(field, op, value) {
        return makeQuery(teamId, [...filters, { field, op, value }], ordering, limitVal);
      },
      orderBy(field, dir) {
        return makeQuery(teamId, filters, { field, dir }, limitVal);
      },
      limit(count) {
        return makeQuery(teamId, filters, ordering, count);
      },
      async get() {
        queryLog.push({ teamId, filters, ordering, limit: limitVal });
        let docs = (sessionsByTeam[teamId] || []).map((entry) => ({
          id: entry.id,
          data: () => entry.data
        }));
        for (const filter of filters) {
          docs = docs.filter((docSnap) => {
            const val = docSnap.data()?.[filter.field];
            if (filter.op === '==') return val === filter.value;
            const docMs = val instanceof Date ? val.getTime() : new Date(val).getTime();
            const targetMs = filter.value instanceof Date ? filter.value.getTime() : new Date(filter.value).getTime();
            if (filter.op === '>=') return docMs >= targetMs;
            if (filter.op === '<=') return docMs <= targetMs;
            return true;
          });
        }
        if (ordering && ordering.field === 'date') {
          docs.sort((a, b) => {
            const aMs = new Date(a.data().date).getTime();
            const bMs = new Date(b.data().date).getTime();
            return ordering.dir === 'desc' ? bMs - aMs : aMs - bMs;
          });
        }
        if (typeof limitVal === 'number') {
          docs = docs.slice(0, limitVal);
        }
        return { docs };
      }
    };
  }

  return {
    queryLog,
    doc(path) {
      return {
        async get() {
          const match = /^users\/([^/]+)$/.exec(path);
          if (match) {
            const userData = users[match[1]];
            return {
              exists: Boolean(userData),
              data: () => userData
            };
          }
          return { exists: false, data: () => undefined };
        }
      };
    },
    collection(path) {
      const match = /^teams\/([^/]+)\/practiceSessions$/.exec(path);
      assert.ok(match, `Unexpected collection path: ${path}`);
      return makeQuery(match[1]);
    }
  };
}

test('projectParentPracticeSession strips per-player attendance, coach notes, and AI context while preserving aggregates and home packet', () => {
  const raw = {
    eventId: 'practice-evt-1',
    title: 'Tuesday Turf Practice',
    date: new Date('2026-06-15T18:00:00.000Z'),
    location: 'North Field',
    status: 'published',
    createdBy: 'coach-uid',
    aiChatHistory: [{ role: 'user', content: 'Maya looked tired' }],
    aiContext: {
      presentPlayerIds: ['player-a', 'player-b'],
      coachPrivatePrompt: 'Focus on Maya ankle recovery'
    },
    homePacketGenerated: true,
    homePacketContent: {
      title: 'Ball Mastery Week 4',
      totalMinutes: 20,
      dueDate: new Date('2026-06-18T00:00:00.000Z'),
      internalCoachNotes: 'Do not send to parents',
      blocks: [
        {
          type: 'Drill',
          drillTitle: 'Toe Taps',
          duration: 10,
          instructions: '2 sets of 60 seconds',
          coachPrivateFlag: 'secret'
        },
        {
          type: 'Drill',
          drillTitle: 'Passing Wall',
          duration: 10
        }
      ]
    },
    attendance: {
      rosterSize: 12,
      checkedInCount: 2,
      editedAt: '2026-06-15T18:10:00.000Z',
      players: [
        {
          playerId: 'player-a',
          displayName: 'Avery Smith',
          status: 'present',
          checkedInAt: '2026-06-15T17:58:00.000Z',
          note: 'Parent arrived early'
        },
        {
          playerId: 'player-b',
          displayName: 'Maya Jones',
          status: 'late',
          checkedInAt: '2026-06-15T18:12:00.000Z',
          note: 'Traffic from piano lesson'
        },
        {
          playerId: 'player-c',
          displayName: 'Noah Lee',
          status: 'absent',
          note: 'Fever / doctor visit'
        },
        {
          playerId: 'player-d',
          displayName: 'Liam Chen',
          status: 'excused',
          note: 'Family trip'
        }
      ]
    }
  };

  const projected = projectParentPracticeSession('session-1', raw, 'team-1');
  const serialized = JSON.stringify(projected);

  assert.equal(projected.id, 'session-1');
  assert.equal(projected.teamId, 'team-1');
  assert.equal(projected.eventId, 'practice-evt-1');
  assert.equal(projected.title, 'Tuesday Turf Practice');
  assert.equal(projected.location, 'North Field');
  assert.equal(projected.homePacketGenerated, true);
  assert.equal(projected.homePacketContent.totalMinutes, 20);
  assert.equal(projected.homePacketContent.blocks.length, 2);
  assert.equal(projected.homePacketContent.internalCoachNotes, undefined);
  assert.equal(projected.homePacketContent.blocks[0].coachPrivateFlag, undefined);

  assert.deepEqual(projected.attendance, {
    hasRecordedAttendance: true,
    rosterSize: 12,
    checkedInCount: 2,
    presentCount: 2,
    onTimeCount: 1,
    lateCount: 1,
    absentCount: 1,
    excusedCount: 1,
    unrecordedCount: 8,
    recordedCount: 4
  });

  // Strict privacy checks: no per-player records, names, notes, check-in timestamps, or AI context
  assert.equal(projected.attendance.players, undefined);
  assert.equal(projected.aiContext, undefined);
  assert.equal(projected.aiChatHistory, undefined);
  assert.equal(projected.createdBy, undefined);
  assert.ok(!serialized.includes('player-a'));
  assert.ok(!serialized.includes('Avery Smith'));
  assert.ok(!serialized.includes('Maya Jones'));
  assert.ok(!serialized.includes('Fever / doctor visit'));
  assert.ok(!serialized.includes('17:58:00'));
  assert.ok(!serialized.includes('presentPlayerIds'));
  assert.ok(!serialized.includes('coachPrivatePrompt'));
});

test('projectAggregateAttendance returns null for empty unrecorded attendance', () => {
  assert.equal(projectAggregateAttendance(null), null);
  assert.equal(projectAggregateAttendance({ players: [] }), null);
});

test('listParentPracticeSessions authorizes two same-team parents with aggregates only, denies cross-team and revoked parents', async () => {
  const users = {
    'parent-a': {
      parentTeamIds: ['team-1'],
      parentOf: [{ teamId: 'team-1', playerId: 'player-a' }]
    },
    'parent-b': {
      parentTeamIds: ['team-1'],
      parentOf: [{ teamId: 'team-1', playerId: 'player-b' }]
    },
    'parent-other-team': {
      parentTeamIds: ['team-2'],
      parentOf: [{ teamId: 'team-2', playerId: 'player-z' }]
    }
  };
  const sessionsByTeam = {
    'team-1': [
      {
        id: 'session-1',
        data: {
          eventId: 'practice-1',
          title: 'Evening Practice',
          date: new Date('2026-06-15T18:00:00.000Z'),
          location: 'Field A',
          status: 'published',
          homePacketGenerated: true,
          homePacketContent: {
            totalMinutes: 15,
            blocks: [{ drillTitle: 'Dribbling', duration: 15 }]
          },
          aiContext: { presentPlayerIds: ['player-a', 'player-b'] },
          attendance: {
            rosterSize: 10,
            players: [
              { playerId: 'player-a', displayName: 'Child A', status: 'present', note: 'Private A note' },
              { playerId: 'player-b', displayName: 'Child B', status: 'absent', note: 'Private B note' }
            ]
          }
        }
      }
    ]
  };

  const firestore = createFakeFirestore({ users, sessionsByTeam });
  const handler = createListParentPracticeSessionsHandler({
    firestore,
    HttpsError: FakeHttpsError,
    nowProvider: () => new Date('2026-06-15T12:00:00.000Z')
  });

  // Parent A & Parent B both succeed with identical aggregate-only projections
  const resA = await handler(
    { teamId: 'team-1', startDate: '2026-06-01T00:00:00.000Z', endDate: '2026-06-30T23:59:59.000Z' },
    { auth: { uid: 'parent-a' } }
  );
  const resB = await handler(
    { teamId: 'team-1', startDate: '2026-06-01T00:00:00.000Z', endDate: '2026-06-30T23:59:59.000Z' },
    { auth: { uid: 'parent-b' } }
  );

  assert.equal(resA.items.length, 1);
  assert.deepEqual(resA.items, resB.items);
  assert.equal(resA.items[0].attendance.presentCount, 1);
  assert.equal(resA.items[0].attendance.absentCount, 1);
  assert.equal(resA.items[0].attendance.rosterSize, 10);
  assert.ok(!JSON.stringify(resA).includes('Private A note'));
  assert.ok(!JSON.stringify(resA).includes('Private B note'));
  assert.ok(!JSON.stringify(resA).includes('Child A'));
  assert.ok(!JSON.stringify(resA).includes('Child B'));

  // Cross-team parent is rejected
  await assert.rejects(
    () => handler({ teamId: 'team-1' }, { auth: { uid: 'parent-other-team' } }),
    (err) => err.code === 'permission-denied'
  );

  // Unauthenticated caller is rejected
  await assert.rejects(
    () => handler({ teamId: 'team-1' }, {}),
    (err) => err.code === 'unauthenticated'
  );

  // Removing parent-a's team membership immediately revokes access
  users['parent-a'].parentTeamIds = [];
  users['parent-a'].parentOf = [];
  await assert.rejects(
    () => handler({ teamId: 'team-1' }, { auth: { uid: 'parent-a' } }),
    (err) => err.code === 'permission-denied'
  );
});

test('listParentPracticeSessions enforces bounded date range, limit, and targeted eventId lookup', async () => {
  const firestore = createFakeFirestore({
    users: {
      'parent-a': {
        parentTeamIds: ['team-1'],
        parentOf: [{ teamId: 'team-1', playerId: 'player-a' }]
      }
    },
    sessionsByTeam: {
      'team-1': [
        {
          id: 'session-1',
          data: {
            eventId: 'practice-1',
            title: 'Practice 1',
            date: new Date('2026-06-15T18:00:00.000Z'),
            attendance: { players: [{ playerId: 'player-a', status: 'present' }] }
          }
        }
      ]
    }
  });
  const handler = createListParentPracticeSessionsHandler({
    firestore,
    HttpsError: FakeHttpsError,
    nowProvider: () => new Date('2026-06-15T12:00:00.000Z')
  });

  // Oversized date range rejected
  await assert.rejects(
    () => handler(
      {
        teamId: 'team-1',
        startDate: '2025-01-01T00:00:00.000Z',
        endDate: '2026-06-01T00:00:00.000Z'
      },
      { auth: { uid: 'parent-a' } }
    ),
    (err) => err.code === 'invalid-argument' && err.message.includes(String(MAX_DATE_RANGE_DAYS))
  );

  // Inverted range rejected
  await assert.rejects(
    () => handler(
      {
        teamId: 'team-1',
        startDate: '2026-07-01T00:00:00.000Z',
        endDate: '2026-06-01T00:00:00.000Z'
      },
      { auth: { uid: 'parent-a' } }
    ),
    (err) => err.code === 'invalid-argument'
  );

  // Excessive limit rejected
  await assert.rejects(
    () => handler({ teamId: 'team-1', limit: MAX_LIMIT + 1 }, { auth: { uid: 'parent-a' } }),
    (err) => err.code === 'invalid-argument'
  );

  // Targeted eventId lookup enforces limit 1
  const single = await handler(
    { teamId: 'team-1', eventId: 'practice-1' },
    { auth: { uid: 'parent-a' } }
  );
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].eventId, 'practice-1');
  assert.equal(single.limit, 1);
  assert.equal(firestore.queryLog.at(-1).limit, 1);
});
