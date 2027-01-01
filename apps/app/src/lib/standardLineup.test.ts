import { describe, expect, it } from 'vitest';
import { ConfigRevision, readStandardLineup, type StandardLineupInput, type LineupDocument } from './standardLineup';

const now = Date.parse('2026-04-02T10:00:00Z');
const gamePath = 'teams/t/games/g';
const doc = (path: string, data: LineupDocument['data']): LineupDocument => ({
  path,
  id: path.slice(path.lastIndexOf('/') + 1),
  data,
  current: true
});
const event = (id: string, type: string, gameClockMs: number, onCourt?: unknown, createdAt: unknown = now - 10000 + Number(id)) =>
  doc(gamePath + '/liveEvents/' + id, { type, gameClockMs, onCourt, createdAt });
const config = { columns: [] };
function fixture(game: Record<string, unknown> = {}, rows: LineupDocument[] = []): StandardLineupInput {
  const identity = { uid: 'manager', email: null, emailVerified: false };
  return {
    now,
    auth: { current: true, identity },
    expected: { identity, teamId: 't', gameId: 'g', configId: 'c', revision: new ConfigRevision(config) },
    role: doc('users/manager', {}),
    team: doc('teams/t', { ownerId: 'manager' }),
    game: doc(gamePath, { date: now, statTrackerConfigId: 'c', ...game }),
    config: doc('statTrackerConfigs/c', config),
    roster: {
      complete: true,
      current: true,
      docs: [
        doc('teams/t/players/q', { id: 'not-q' }),
        doc('teams/t/players/p', {}),
        doc('teams/t/players/inactive', { active: false }),
        doc('teams/t/players/archived', { archived: true })
      ]
    },
    detail: { teamId: 't', id: 'g', type: 'game', complete: true, isDbGame: true, canUpdateScore: true, displayedPlayerIds: ['p', 'q'] },
    history: { complete: true, current: true, docs: [...rows] }
  };
}

function confirmed(input: StandardLineupInput) {
  const result = readStandardLineup(input).result;
  expect(result.status).toBe('confirmed');
  if (result.status !== 'confirmed') throw new Error('Expected confirmation');
  return result;
}

const live = (ms: number, onCourt: string[]) => ({ liveStatus: 'live', liveClockMs: ms, liveLineup: { onCourt } });
const start = [event('1', 'clock_start', 0), event('2', 'lineup', 0, ['p', 'q'])];
function* permutations<T>(items: T[]): Generator<T[]> {
  if (!items.length) yield [];
  for (const [index, item] of items.entries()) {
    for (const rest of permutations(items.filter((_, i) => i !== index))) yield [item, ...rest];
  }
}
const value = (ms: number, text: string, status = 'recorded') => ({ status, ms, text });

describe('complete Classic lineup snapshots', () => {
  it('keeps only eligible managed document IDs, including linked away games', () => {
    const input = fixture({
      isHome: false,
      sharedScheduleId: 'linked',
      liveLineup: {
        onCourt: ['p', 'q', 'p', 'inactive', 'archived', 'other'],
        bench: ['p', 'q']
      }
    });
    expect(confirmed(input).selection).toEqual({ onCourt: ['q', 'p'], bench: [] });
    expect(confirmed(fixture()).selection).toEqual({ onCourt: [], bench: ['q', 'p'] });
    input.roster.docs = [];
    input.detail.displayedPlayerIds = [];
    expect(confirmed(input).selection).toEqual({ onCourt: [], bench: [] });
  });

  it.each(['cancelled', 'canceled', 'deleted', 'Final', 'completed'])('rejects %s in either status', (status) => {
    for (const key of ['status', 'liveStatus']) {
      expect(readStandardLineup(fixture({ status: 'scheduled', liveStatus: 'scheduled', [key]: status })).result).toEqual({
        status: 'unavailable'
      });
    }
  });

  it('rechecks the inclusive cutoff without a document change', () => {
    const input = fixture({ date: '2026-03-30T05:00:00-05:00' });
    confirmed(input);
    input.now++;
    expect(readStandardLineup(input).result).toEqual({ status: 'unavailable' });
  });

  it('denies delegated access, stale identity, wrong paths and same-ID config edits', () => {
    const input = fixture();
    input.team.data = { ownerId: 'other', teamPermissions: { scorekeeping: { mode: 'selected', memberIds: ['manager'] } } };
    expect(readStandardLineup(input).result).toEqual({ status: 'unavailable' });
    input.role.data = { isAdmin: true };
    confirmed(input);
    for (const changed of [
      { auth: { current: true, identity: { ...input.expected.identity, emailVerified: true } } },
      { roster: { ...input.roster, complete: false } },
      { config: { ...input.config, data: { columns: [], inlineEdit: true } } },
      { game: { ...input.game, path: 'teams/other/games/g' } },
      { detail: { ...input.detail, displayedPlayerIds: ['p', 'inactive'] } }
    ])
      expect(readStandardLineup({ ...input, ...changed }).result).toEqual({ status: 'uncertain' });
  });

  it('keeps clock aliases, explicit zero and fractional anchors without double ticking', () => {
    const input = fixture({
      ...live(0, ['p']),
      gameClockMs: 7000,
      liveClockRunning: true,
      period: 'OT2',
      clockUpdatedAt: { seconds: now / 1000 - 6, nanoseconds: 400250000 }
    });
    expect(confirmed(input).clock).toMatchObject({ effectiveClockMs: 5599.75, persistedClockMs: 0, period: 'OT2' });
    expect(confirmed(input).clock.effectiveClockMs).toBe(5599.75);
    for (const liveClockUpdatedAt of [0, 'bad', now + 1]) {
      expect(readStandardLineup(fixture({ ...input.game.data, liveClockUpdatedAt })).result).toEqual({ status: 'uncertain' });
    }
  });

  it('replays Start, substitution, pause, paused re-entry and resume in game time', () => {
    const rows = [
      ...start,
      event('3', 'substitution', 5000, ['q']),
      event('4', 'clock_pause', 8000),
      event('5', 'lineup', 8000, ['p', 'q']),
      event('6', 'clock_start', 8000)
    ];
    expect(confirmed(fixture(live(8000, ['p', 'q']), rows.slice(0, 5))).time).toEqual({ p: value(5000, '00:05'), q: value(8000, '00:08') });
    expect(
      confirmed(fixture({ ...live(8000, ['p', 'q']), liveClockRunning: true, liveClockUpdatedAt: now - 2000 }, rows.reverse())).time
    ).toEqual({ p: value(7000, '00:07'), q: value(10000, '00:10') });
    rows.push(event('7', 'sub', 10000, []), event('8', 'period', 14000));
    expect(confirmed(fixture({ ...live(14000, []), period: 'OT2' }, rows)).time).toEqual({
      p: value(7000, '00:07'),
      q: value(10000, '00:10')
    });
  });

  it('preserves recorded time when reopening Classic republishes the unchanged lineup', () => {
    const reopened = event('3', 'lineup', 5000, ['p']);
    reopened.data = { ...reopened.data, description: 'Lineup set', bench: ['q'] };
    const rows = [event('1', 'lineup', 0, ['p']), event('2', 'clock_start', 0), reopened];
    expect(confirmed(fixture(live(7000, ['p']), rows)).time).toEqual({ p: value(7000, '00:07'), q: value(0, '00:00') });
  });

  it.each([
    ['Lineup auto-filled', ['p', 'q'], 7000],
    ['Lineup cleared', [], 0]
  ] as const)('accepts an unchanged %s snapshot', (description, on, expectedMs) => {
    const rows = [start[0], event('2', 'lineup', 0, on), event('3', 'lineup', 5000, on)];
    rows[2].data = { ...rows[2].data, description, bench: on.length ? [] : ['p', 'q'] };
    expect(confirmed(fixture(live(7000, [...on]), rows)).time).toEqual({
      p: value(expectedMs, on.length ? '00:07' : '00:00'),
      q: value(expectedMs, on.length ? '00:07' : '00:00')
    });
  });

  it.each([
    ['Lineup auto-filled', ['p']],
    ['Lineup cleared', ['p']],
    ['Other lineup note', ['p', 'q']]
  ] as const)('does not excuse unexplained repeated snapshots labeled %s', (description, on) => {
    const rows = [start[0], event('2', 'lineup', 0, on), event('4', 'lineup', 5000, on)];
    const selection = [...on];
    rows[2].data = { ...rows[2].data, description, bench: ['p', 'q'].filter((id) => !selection.some((active) => active === id)) };
    rows.splice(2, 0, event('3', 'clock_pause', 4000));
    expect(confirmed(fixture(live(7000, [...on]), rows)).time).toEqual({ p: { status: 'unknown' }, q: { status: 'unknown' } });
  });

  it.each(['On', 'Bench'])('accepts Track Live no-op %s snapshots after the Start broadcast', (button) => {
    const on = button === 'On' ? ['p'] : ['q'];
    const bench = button === 'On' ? ['q'] : ['p'];
    const snapshot = (id: string, ms: number) => {
      const row = event(id, 'lineup', ms, on);
      row.data = { ...row.data, description: 'Lineup updated', bench };
      return row;
    };
    const rows = [start[0], snapshot('2', 0), snapshot('3', 5000), snapshot('4', 6000), event('5', 'clock_pause', 7000)];
    const game = live(7000, on);
    const expected = { [on[0]]: value(7000, '00:07'), [bench[0]]: value(0, '00:00') };
    expect(confirmed(fixture(game, rows)).time).toEqual(expected);
    for (const ordered of permutations(rows)) {
      const input = fixture(game, ordered);
      input.history.complete = false;
      expect(confirmed(input).time).toEqual({ p: { status: 'unknown' }, q: { status: 'unknown' } });
      expect(confirmed(fixture(game, ordered)).time).toEqual(expected);
    }
  });

  it.each([5000, 5400])('accepts a full Track Live snapshot at %s ms with or without a preceding resume', (snapshotMs) => {
    const snapshot = event('5', 'lineup', snapshotMs, ['p', 'q']);
    snapshot.data = { ...snapshot.data, description: 'Lineup updated', bench: [] };
    const paused = [...start, event('3', 'clock_pause', 5000)];
    for (const rows of [
      [...paused, event('4', 'clock_start', 5000), snapshot],
      [...paused, snapshot]
    ]) {
      expect(confirmed(fixture(live(7000, ['p', 'q']), rows)).time?.p).toEqual(value(7000, '00:07'));
    }
    expect(confirmed(fixture(live(7000, ['p', 'q']), [start[1], snapshot])).time?.p).toEqual(value(7000, '00:07', 'partial'));
  });

  it.each([undefined, [], ['p', 'q'], ['q', 'q'], [null]].map((bench) => ({ bench })))(
    'rejects a repeated update with invalid Bench list $bench',
    ({ bench }) => {
      const snapshot = event('3', 'lineup', 5000, ['p']);
      snapshot.data = { ...snapshot.data, description: 'Lineup updated', bench };
      const rows = [start[0], event('2', 'lineup', 0, ['p']), snapshot];
      expect(confirmed(fixture(live(7000, ['p']), rows)).time).toEqual({ p: { status: 'unknown' }, q: { status: 'unknown' } });
    }
  );

  it('does not infer an unrecorded prefix, and withholds across broken history', () => {
    const observed = event('3', 'lineup', 5000, ['q']);
    expect(confirmed(fixture(live(7000, ['q']), [observed])).time).toEqual({
      p: value(0, '00:00', 'partial'),
      q: value(2000, '00:02', 'partial')
    });
    for (const bad of [
      event('3', 'lineup', 1000),
      event('3', 'lineup', 1000, [9]),
      event('3', 'lineup', 2000, ['p', 'q']),
      event('3', 'lineup', -1, ['q']),
      event('3', 'lineup', 9000, ['q'])
    ]) {
      expect(confirmed(fixture(live(8000, ['q']), [...start, bad, event('4', 'lineup', 5000, ['q'])])).time).toEqual({
        p: { status: 'unknown' },
        q: { status: 'unknown' }
      });
    }
  });

  it('uses the document reset boundary and treats its delayed marker only as an acknowledgment', () => {
    const cutoff = now - 3000;
    const reset = event('r', 'reset', 0, [], now - 1000);
    const game = { liveResetAt: cutoff, liveResetEventId: 'r', liveLineup: { onCourt: ['q'] } };
    expect(readStandardLineup(fixture(live(10000, ['p', 'q']), [...start, reset])).result).toEqual({ status: 'uncertain' });
    expect(confirmed(fixture(game, start)).clock.fresh).toBe(true);
    expect(confirmed(fixture(game, [...start, reset])).selection.onCourt).toEqual(['q']);
    expect(
      readStandardLineup(fixture({ ...game, liveClockMs: 100, liveClockRunning: true, liveClockUpdatedAt: cutoff - 1 }, [...start, reset]))
        .result
    ).toEqual({ status: 'uncertain' });
    expect(confirmed(fixture({ ...game, liveClockUpdatedAt: cutoff - 1 }, [reset])).clock.fresh).toBe(true);
    expect(confirmed(fixture(game, [reset])).scope.attempt).not.toEqual(
      confirmed(fixture({ ...game, liveResetAt: cutoff + 1 }, [reset])).scope.attempt
    );
  });

  it('orders by full server precision, and refuses ties or wrong epochs at a reset', () => {
    const stamp = (nanoseconds: number) => ({ seconds: now / 1000 - 1, nanoseconds });
    const game = { ...live(1000, ['q']), liveResetAt: stamp(2), liveResetEventId: 'r', liveClockUpdatedAt: now };
    const older = event('1', 'lineup', 9000, ['p'], stamp(1));
    const lineup = event('3', 'lineup', 0, ['q'], stamp(3));
    const zero = event('2', 'clock_start', 0, undefined, stamp(3));
    expect(confirmed(fixture(game, [lineup, older, zero])).time?.q).toEqual(value(1000, '00:01'));
    expect(readStandardLineup(fixture(game, [{ ...lineup, data: { ...lineup.data, createdAt: stamp(2) } }])).result).toEqual({
      status: 'uncertain'
    });
    expect(confirmed(fixture(game, [{ ...lineup, data: { ...lineup.data, liveStatsEpoch: 'id:old' } }])).time?.q).toEqual({
      status: 'unknown'
    });
  });
});

describe('guard and clock edge cases', () => {
  it('mirrors the verified Auth roles without trusting profile or delegated access', () => {
    // Synthetic address built in memory; no contact data is supplied or returned.
    const mailbox = ['Manager', 'invalid.test'].join('@');
    const lower = mailbox.toLowerCase();
    function evaluate(team: Record<string, unknown>, emailVerified = true, role: Record<string, unknown> = {}) {
      const input = fixture();
      const identity = { uid: 'manager', email: mailbox, emailVerified };
      input.auth.identity = input.expected.identity = identity;
      input.role.data = { email: mailbox, ...role };
      input.team.data = team;
      return readStandardLineup(input);
    }
    for (const team of [
      { ownerId: 'manager' },
      { adminEmails: [' ' + mailbox] },
      { adminEmails: [lower + ' '] },
      { ownerEmail: mailbox },
      { ownerEmailLower: lower },
      { ownerEmail: mailbox, ownerEmailLower: lower }
    ]) {
      const read = evaluate(team);
      expect(read.result.status).toBe('confirmed');
      expect(JSON.stringify(read)).not.toContain(lower);
    }
    for (const team of [
      {},
      { ownerEmail: mailbox, ownerId: 'other' },
      { ownerEmail: mailbox, ownerEmailLower: 'conflict' },
      { adminEmails: ['  ' + mailbox] },
      { adminEmails: [mailbox.toUpperCase()] },
      { teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } }
    ])
      expect(evaluate(team, true, { coachOf: ['t'] })).toEqual({ result: { status: 'unavailable' } });
    expect(evaluate({ adminEmails: [mailbox] }, false).result.status).toBe('unavailable');
    expect(evaluate({}, false, { isAdmin: true }).result.status).toBe('confirmed');
    const visitor = fixture();
    visitor.auth.identity = null;
    expect(readStandardLineup(visitor)).toEqual({ result: { status: 'unavailable' } });
  });

  it.each([
    { type: 'practice' },
    { trackingEngine: 'diamond-v2' },
    { trackingEngine: 'future' },
    { badgeScoreControl: true },
    { sourceMetadata: {} },
    { source: 'calendar' },
    { registrationSource: {} },
    { cancelled: true },
    { isCancelled: true },
    { deleted: true },
    { isDeleted: true },
    { date: 'invalid' }
  ])('rejects a closed or unsupported game (%o)', (game) => {
    expect(readStandardLineup(fixture(game))).toEqual({ result: { status: 'unavailable' } });
  });

  it('rejects synthetic IDs and incomplete inputs without using payload IDs or partial data', () => {
    for (const id of ['shared_g', 'sharedh_g', 'shared::g']) {
      const input = fixture();
      input.expected.gameId = input.detail.id = id;
      expect(readStandardLineup(input)).toEqual({ result: { status: 'unavailable' } });
    }
    const input = fixture({ trackingEngine: 'legacy-v1' });
    input.config.data = { revisionMarker: 2, id: 'not-c' };
    input.expected.revision = new ConfigRevision({ id: 'not-c', revisionMarker: 2 });
    confirmed(input);
    for (const changed of [
      { config: { ...input.config, data: { columns: 'invalid' } } },
      { role: { ...input.role, current: false } },
      { roster: { ...input.roster, docs: [...input.roster.docs, input.roster.docs[0]] } },
      { history: { ...input.history, current: false } },
      { game: { ...input.game, current: false } },
      { detail: { ...input.detail, complete: false } }
    ])
      expect(readStandardLineup({ ...input, ...changed }).result).toEqual({ status: 'uncertain' });
    input.team.data = { ownerId: 'manager', archived: true };
    expect(readStandardLineup(input).result).toEqual({ status: 'unavailable' });
  });

  it('does not turn bad or absent live inputs into a fresh zero', () => {
    expect(confirmed(fixture(live(0, []))).clock.fresh).toBe(false);
    expect(confirmed(fixture({ liveLineup: { onCourt: ['q'] } }, start.slice(0, 1))).clock.fresh).toBe(false);
    for (const game of [
      { liveStatus: 'live' },
      { liveHasData: true },
      { liveLineup: { onCourt: null } },
      { liveClockMs: -1 },
      { liveClockMs: NaN, gameClockMs: 1000 },
      { liveClockMs: Infinity },
      { liveClockRunning: 'true' },
      { liveClockRunning: true, liveClockMs: 0 },
      { liveClockRunning: true, liveClockUpdatedAt: now - 1 },
      { liveResetEventId: 'r' }
    ])
      expect(readStandardLineup(fixture(game)).result).toEqual({ status: 'uncertain' });
  });

  it('sums fractional stints before formatting, and exclusions hide only time', () => {
    const rows = [
      ...start,
      event('3', 'lineup', 500.25, ['q']),
      event('4', 'lineup', 600.5, ['q', 'p']),
      event('5', 'score', 800, []),
      event('6', 'period', 1000, [])
    ];
    const input = fixture(live(1100.25, ['p', 'q']), rows);
    expect(confirmed(input).time?.p).toEqual(value(1000, '00:01'));
    input.team.data = { ...input.team.data, excludePlayingTime: true };
    expect(confirmed(input)).toMatchObject({ timeStatus: 'excluded', selection: { onCourt: ['q', 'p'] } });
    expect(confirmed(input)).not.toHaveProperty('time');
    input.team.data.excludePlayingTime = false;
    input.game.data = { ...input.game.data, excludePlayingTime: true };
    expect(confirmed(input).timeStatus).toBe('excluded');
    input.game.data.liveLineup = { onCourt: false };
    expect(readStandardLineup(input).result).toEqual({ status: 'uncertain' });
  });

  it('does not replay a delayed reset over a newer Start, and rechecks access', () => {
    const cutoff = now - 9000;
    const rows = [
      ...start,
      event('r', 'reset', 0, ['p'], now - 2000),
      event('3', 'lineup', 0, ['q'], cutoff + 1),
      event('4', 'clock_start', 0, undefined, cutoff + 2)
    ];
    const input = fixture({ ...live(7000, ['q']), liveResetAt: cutoff, liveResetEventId: 'r', liveClockUpdatedAt: now }, rows);
    expect(confirmed(input).time?.q).toEqual(value(7000, '00:07'));
    input.team.data = { ownerId: 'other' };
    expect(readStandardLineup(input)).toEqual({ result: { status: 'unavailable' } });
  });
});

it('checks all event clocks and confirms the saved selection independently of history', () => {
  const input = fixture(live(10000, ['p', 'q']), [...start, event('3', 'stat', -1)]);
  expect(confirmed(input).time?.p).toEqual({ status: 'unknown' });
  input.history.docs[2] = event('3', 'sub', 2000, ['q']);
  const mismatched = readStandardLineup(input);
  expect(mismatched).toMatchObject({
    result: { status: 'confirmed', selection: { onCourt: ['q', 'p'] }, time: { p: { status: 'unknown' } } }
  });
  expect(mismatched).not.toHaveProperty('evidence');
});

describe('independent Classic replay', () => {
  const unknown = { p: { status: 'unknown' }, q: { status: 'unknown' } };
  const faults = ['regression-before', 'regression-after', 'negative-clock', 'nonnumeric-clock', 'missing-timestamp', 'bad-partition'];
  const cases = ['lineup', 'sub', 'substitution'].flatMap((type) =>
    faults.flatMap((fault) =>
      [1000, 2000, 4000].flatMap((benchMs) =>
        [false, true].flatMap((running) => [false, true].map((reverse) => ({ type, fault, benchMs, running, reverse })))
      )
    )
  );

  it.each(cases)(
    'rejects $fault on $type at $benchMs (running=$running, reversed=$reverse)',
    ({ type, fault, benchMs, running, reverse }) => {
      const bench = event('4', type, benchMs, ['q']);
      const returned = event('6', 'lineup', 8000, ['p', 'q']);
      returned.data = { ...returned.data, description: 'Lineup set' };
      const game = running ? { ...live(0, ['p', 'q']), liveClockRunning: true, liveClockUpdatedAt: now - 10000 } : live(10000, ['p', 'q']);
      const snapshot = (rows: LineupDocument[]) => fixture(game, reverse ? rows.slice().reverse() : rows);
      const coherent = snapshot([...start, bench, returned]);
      const clean = confirmed(coherent).time;
      expect(clean).toEqual({ p: value(benchMs + 2000, '00:0' + (benchMs / 1000 + 2)), q: value(10000, '00:10') });

      const bad = { ...bench, data: { ...bench.data! } };
      let middle: LineupDocument[] = [bad];
      switch (fault) {
        case 'regression-before':
          middle = [event('3', 'clock_pause', benchMs + 500), bench];
          break;
        case 'regression-after':
          middle = [bench, event('5', 'clock_pause', benchMs - 500)];
          break;
        case 'negative-clock':
          bad.data.gameClockMs = -1;
          break;
        case 'nonnumeric-clock':
          bad.data.gameClockMs = 'bad';
          break;
        case 'missing-timestamp':
          bad.data.createdAt = null;
          break;
        case 'bad-partition':
          bad.data.onCourt = [null];
          break;
      }
      // Repeat either delivery order, with and without the suspect rows. An
      // absent row does not become a permanent gap or invalidate corrected data.
      const damaged = snapshot([...start, ...middle, returned]);
      const undone = snapshot([...start, returned]);
      for (let round = 0; round < 2; round++) {
        expect(confirmed(damaged).time).toEqual(unknown);
        expect(confirmed(undone).time).toEqual({ p: value(10000, '00:10'), q: value(10000, '00:10') });
        expect(confirmed(coherent).time).toEqual(clean);
      }
    }
  );

  it('withholds time for contradictory full partitions, then recovers from corrected or older On-only rows (288 combinations)', () => {
    const shapes = [
      ['lineup', 'Lineup updated'],
      ['substitution', 'Full line swap'],
      ['lineup', 'Lineup set']
    ];
    const faults = [
      (first: string, second: string) => [first, second],
      () => [],
      (first: string) => [first, first],
      (_first: string, second: string) => [second]
    ];
    const cases = shapes.flatMap(([type, description]) =>
      faults.flatMap((badBench) =>
        ['p', 'q'].flatMap((first) =>
          [2000, 3000, 4000].flatMap((ms) =>
            [false, true].flatMap((running) =>
              [false, true].map((reverse) => ({ type, description, badBench, first, ms, running, reverse }))
            )
          )
        )
      )
    );
    expect(cases).toHaveLength(288);
    for (const { type, description, badBench, first, ms, running, reverse } of cases) {
      const second = first === 'p' ? 'q' : 'p';
      const changed = event('3', type, ms, [second]);
      const rows = [start[0], event('2', 'lineup', 0, [first]), changed, event('4', 'clock_pause', 10000)];
      const game = {
        ...live(running ? 0 : 10000, [second]),
        liveClockRunning: running,
        liveClockUpdatedAt: now - 10000,
        liveLineup: { onCourt: [second], bench: [first] }
      };
      const read = (bench?: string[]) => {
        changed.data = { ...changed.data, description, bench };
        return confirmed(fixture(game, reverse ? rows.slice().reverse() : rows));
      };
      const expected = {
        [first]: value(ms, '00:0' + ms / 1000),
        [second]: value(10000 - ms, '00:0' + (10000 - ms) / 1000)
      };

      expect(read(badBench(first, second))).toMatchObject({ selection: game.liveLineup, time: unknown });
      expect(read([first]).time).toEqual(expected);
      expect(read().time).toEqual(expected);
    }
  });

  it('validates full partitions even on the first and same-clock rows, without treating former players as active', () => {
    const baseline = event('2', 'lineup', 0, ['p', 'archived']);
    baseline.data = { ...baseline.data, bench: ['q', 'inactive'] };
    const update = event('3', 'lineup', 0, ['p', 'archived']);
    update.data = { ...update.data, bench: ['q', 'inactive'] };
    const game = live(4000, ['p']);
    const rows = [start[0], baseline, update];
    expect(confirmed(fixture(game, rows)).time).toEqual({ p: value(4000, '00:04'), q: value(0, '00:00') });
    for (const row of [baseline, update]) {
      const original = row.data;
      for (const data of [
        { ...original, onCourt: ['p', 'p'] },
        { ...original, bench: ['q', 'archived'] },
        { ...original, bench: ['inactive'] },
        { ...original, bench: null }
      ]) {
        row.data = data;
        expect(confirmed(fixture(game, rows)).time).toEqual(unknown);
      }
      row.data = original;
    }
  });

  it.each(['document-first', 'event-first'])('withholds time on a %s split, then replays the complete read', (order) => {
    const bench = event('3', 'sub', 4000, ['q']);
    const rows = [...start, bench];
    const split = order === 'document-first' ? fixture(live(5000, ['q']), start) : fixture(live(5000, ['p', 'q']), rows);
    expect(confirmed(split)).toMatchObject({
      selection: { onCourt: order === 'document-first' ? ['q'] : ['q', 'p'] },
      time: unknown
    });
    expect(confirmed(fixture(live(5000, ['q']), rows)).time).toEqual({ p: value(4000, '00:04'), q: value(5000, '00:05') });
  });

  it('withholds all time when history is incomplete, even for a pregame selection', () => {
    const input = fixture({ liveLineup: { onCourt: ['q'] } });
    expect(confirmed(input).time?.q).toEqual(value(0, '00:00'));
    input.history.complete = false;
    expect(confirmed(input)).toMatchObject({ selection: { onCourt: ['q'] }, time: unknown });
  });
});
