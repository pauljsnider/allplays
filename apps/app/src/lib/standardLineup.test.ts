import { persistThenPublishLiveLineup } from '@legacy/live-tracker-lineup-publish.js';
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
    ['Lineup updated', ['p', 'q']]
  ] as const)('does not excuse unexplained repeated snapshots labeled %s', (description, on) => {
    const rows = [start[0], event('2', 'lineup', 0, on), event('4', 'lineup', 5000, on)];
    const selection = [...on];
    rows[2].data = { ...rows[2].data, description, bench: ['p', 'q'].filter((id) => !selection.some((active) => active === id)) };
    // A pause cancels the pending Track Live Start broadcast exception.
    rows.splice(2, 0, event('3', 'clock_pause', 4000));
    expect(confirmed(fixture(live(7000, [...on]), rows)).time).toEqual({ p: { status: 'unknown' }, q: { status: 'unknown' } });
  });

  it.each([5000, 5400])('accepts the unchanged Track Live timer-start snapshot at %s ms', (snapshotMs) => {
    const snapshot = event('5', 'lineup', snapshotMs, ['p', 'q']);
    snapshot.data = { ...snapshot.data, description: 'Lineup updated', bench: [] };
    const rows = [...start, event('3', 'clock_pause', 5000), event('4', 'clock_start', 5000), snapshot];
    expect(confirmed(fixture(live(7000, ['p', 'q']), rows)).time?.p).toEqual(value(7000, '00:07'));
    expect(
      confirmed(
        fixture(
          live(7000, ['p', 'q']),
          rows.filter((row) => row.id !== '4')
        )
      ).time?.p
    ).toEqual({ status: 'unknown' });
  });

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

  it.each([
    ['valid clock', {}],
    ['malformed duration', { liveClockMs: 'malformed' }],
    ['missing running anchor', { liveClockRunning: true }]
  ])('retains a document-first missing change after the partitions agree again (%s)', (_case, clockPatch) => {
    const first = readStandardLineup(fixture(live(3000, ['p', 'q']), start));
    const pending = readStandardLineup({ ...fixture({ ...live(5000, ['q']), ...clockPatch }, start), previous: first.evidence });
    expect(pending.result).toEqual({ status: 'uncertain' });
    const returned = { ...fixture(live(10000, ['p', 'q']), start), previous: pending.evidence };
    const stillMissing = readStandardLineup(returned);
    expect(stillMissing.result).toMatchObject({
      status: 'confirmed',
      selection: { onCourt: ['q', 'p'], bench: [] },
      time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
    });
    returned.previous = stillMissing.evidence;
    const reopened = event('5', 'lineup', 9000, ['p', 'q']);
    reopened.data = { ...reopened.data, description: 'Lineup set', bench: [] };
    returned.history.docs.push(reopened);
    expect(confirmed(returned).time).toEqual({ p: { status: 'unknown' }, q: { status: 'unknown' } });
    returned.history.docs.push(event('3', 'lineup', 5000, ['q']), event('4', 'lineup', 8000, ['p', 'q']));
    expect(confirmed(returned).time).toEqual({ p: value(7000, '00:07'), q: value(10000, '00:10') });
  });

  it.each([
    ['valid clock', {}],
    ['malformed duration', { liveClockMs: 'malformed' }]
  ])('does not turn a reconciled event-first split into a permanent gap (%s)', (_case, clockPatch) => {
    const first = readStandardLineup(fixture(live(3000, ['p', 'q']), start));
    const rows = [...start, event('3', 'lineup', 5000, ['q'])];
    const pending = readStandardLineup({ ...fixture({ ...live(5000, ['p', 'q']), ...clockPatch }, rows), previous: first.evidence });
    expect(pending.result).toEqual({ status: 'uncertain' });
    expect(confirmed({ ...fixture(live(7000, ['q']), rows), previous: pending.evidence }).time).toEqual({
      p: value(5000, '00:05'),
      q: value(7000, '00:07')
    });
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
    expect(readStandardLineup(fixture(game, [{ ...lineup, data: { ...lineup.data, liveStatsEpoch: 'id:old' } }])).result).toEqual({
      status: 'uncertain'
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

  it('does not replay a delayed reset over a newer Start, or carry evidence past access loss', () => {
    const cutoff = now - 9000;
    const rows = [
      ...start,
      event('r', 'reset', 0, ['p'], now - 2000),
      event('3', 'lineup', 0, ['q'], cutoff + 1),
      event('4', 'clock_start', 0, undefined, cutoff + 2)
    ];
    const input = fixture({ ...live(7000, ['q']), liveResetAt: cutoff, liveResetEventId: 'r', liveClockUpdatedAt: now }, rows);
    expect(confirmed(input).time?.q).toEqual(value(7000, '00:07'));
    const first = readStandardLineup(input);
    input.previous = first.evidence;
    input.team.data = { ownerId: 'other' };
    expect(readStandardLineup(input)).toEqual({ result: { status: 'unavailable' } });
  });
});

it('does not lose document-only transitions while the lineup stream is empty', () => {
  const first = readStandardLineup(fixture(live(1000, ['p', 'q'])));
  const bench = readStandardLineup({ ...fixture(live(5000, ['q'])), previous: first.evidence });
  expect(bench.result.status).toBe('confirmed');
  const returned = { ...fixture(live(10000, ['p', 'q']), [...start, event('4', 'lineup', 8000, ['p', 'q'])]), previous: bench.evidence };
  expect(confirmed(returned).time?.p).toEqual({ status: 'unknown' });
  returned.history.docs.push(event('3', 'lineup', 5000, ['q']));
  expect(confirmed(returned).time?.p).toEqual(value(7000, '00:07'));
});

it('does not let a bad clock mask a contrary current partition', () => {
  const badTail = event('3', 'lineup', -1, ['q']);
  expect(readStandardLineup(fixture(live(10000, ['p', 'q']), [...start, badTail])).result).toEqual({ status: 'uncertain' });
  expect(confirmed(fixture(live(10000, ['q']), [...start, badTail])).time?.p).toEqual({ status: 'unknown' });
});

it('allows successive pregame choices without creating gap evidence', () => {
  const first = readStandardLineup(fixture({ liveLineup: { onCourt: ['p'] } }));
  const next = { ...fixture({ liveLineup: { onCourt: ['q'] } }), previous: first.evidence };
  expect(confirmed(next)).toMatchObject({ selection: { onCourt: ['q'], bench: ['p'] }, clock: { fresh: true } });
});

describe('Classic playing-time evidence across reads', () => {
  function sequence() {
    let previous: StandardLineupInput['previous'];
    return (ms: number, on: string[], rows = start, patch?: (input: StandardLineupInput) => void) => {
      const input = { ...fixture(live(ms, on), rows), previous };
      patch?.(input);
      const read = readStandardLineup(input);
      previous = read.evidence;
      return read;
    };
  }

  const runningAt = (ms: number) => (input: StandardLineupInput) => {
    Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: now - 10000 });
    input.now = now - 10000 + ms;
  };

  const noOpSchedules = ['Lineup auto-filled', 'Lineup cleared'].flatMap((description) =>
    [1000, 2000, 3000].flatMap((changeAt) =>
      [1, 2, 3].flatMap((repeats) =>
        ['together', 'event first', 'document first', 'refresh'].flatMap((delivery) =>
          ['intact', 'missing change', 'missing return', 'missing witness'].map((history) => ({
            description,
            changeAt,
            repeats,
            delivery,
            history
          }))
        )
      )
    )
  );

  it.each(noOpSchedules)('replays $description ($changeAt, $repeats, $delivery, $history)', (schedule) => {
    const { description, changeAt, repeats, delivery, history } = schedule;
    const autoFill = description === 'Lineup auto-filled';
    const on = autoFill ? ['p', 'q'] : [];
    const changed = ['q'];
    const baseline = [start[0], event('2', 'lineup', 0, on)];
    const change = event('3', 'lineup', changeAt, changed);
    const returned = event('4', 'lineup', changeAt + 1000, on);
    const snapshots = Array.from({ length: repeats }, (_, i) => {
      const row = event(String(5 + i), 'lineup', 5000 + i * 300, on);
      row.data = { ...row.data, description, bench: autoFill ? [] : ['p', 'q'] };
      return row;
    });
    const complete = [...baseline, change, returned, ...snapshots];
    const read = sequence();
    read(500, on, baseline);
    if (delivery === 'event first') read(changeAt, on, [...baseline, change]);
    if (delivery === 'document first') read(changeAt, changed, baseline);
    if (delivery === 'refresh') {
      read(changeAt, changed, baseline, (input) => {
        input.history.complete = false;
      });
    }
    read(changeAt, changed, history === 'missing change' ? baseline : [...baseline, change]);
    if (history === 'missing return') read(changeAt + 1000, on, [...baseline, change, returned]);
    const witness = snapshots[0];
    if (history === 'missing witness') {
      read(5500, on, [...baseline, change, returned, witness]);
    }
    const rows = complete.filter(
      (row) =>
        !(history === 'missing change' && row === change) &&
        !(history === 'missing return' && row === returned) &&
        !(history === 'missing witness' && row === witness)
    );
    const ordered = sequence()(7000, on, complete).result;
    expect(ordered).toMatchObject({
      time: autoFill ? { p: value(6000, '00:06'), q: value(7000, '00:07') } : { p: value(0, '00:00'), q: value(1000, '00:01') }
    });
    const replayed = read(7000, on, [...rows].reverse()).result;
    if (history === 'intact') expect(replayed).toEqual(ordered);
    else expect(replayed).toMatchObject({ time: { p: { status: 'unknown' }, q: { status: 'unknown' } } });
  });

  it.each(['opening', 'repeated opening', 'history refresh'])('reconciles a delayed lineup after %s', (scenario) => {
    const read = sequence();
    if (scenario === 'history refresh') read(0, ['p', 'q'], start, runningAt(3000));
    const at = runningAt(5000);
    expect(
      read(0, ['q'], start, (input) => {
        at(input);
        if (scenario === 'history refresh') input.history.complete = false;
      }).result
    ).toEqual({ status: 'uncertain' });
    if (scenario === 'repeated opening') read(0, ['q'], start, runningAt(5050));

    const rows = [...start, event('3', 'lineup', 5150, ['q'])];
    for (const ms of [7000, 10000]) {
      const ordered = sequence()(0, ['q'], rows, runningAt(ms)).result;
      expect(ordered).toMatchObject({ time: { p: value(5150, '00:05'), q: { status: 'recorded', ms } } });
      expect(read(0, ['q'], rows, runningAt(ms)).result).toEqual(ordered);
    }
  });

  it('counts only the recorded suffix when the first lineup sample matches the observed prefix', () => {
    const read = sequence();
    const before = start.slice(0, 1);
    for (const ms of [5000, 5050]) {
      expect(read(0, ['q'], before, runningAt(ms)).result).toMatchObject({
        time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
      });
    }
    const rows = [...before, event('3', 'lineup', 5150, ['q'])];
    for (const ms of [7000, 10000]) {
      const ordered = sequence()(0, ['q'], rows, runningAt(ms)).result;
      expect(ordered).toMatchObject({
        time: { p: value(0, '00:00', 'partial'), q: { status: 'partial', ms: ms - 5150 } }
      });
      expect(read(0, ['q'], rows, runningAt(ms)).result).toEqual(ordered);
    }
  });

  const orders = ['together', 'event first', 'document first', 'history refresh'] as const;
  const cases = orders.flatMap((first) => orders.flatMap((second) => orders.map((third) => [first, second, third] as const)));
  it.each(cases)('matches ordered replay through three transitions (%s, %s, %s)', (...deliveries) => {
    const partitions = [['p', 'q'], ['q'], ['p'], ['p', 'q']];
    for (const scenario of ['same tick', 'delayed', 'missing first', 'missing middle', 'missing last']) {
      const read = sequence();
      const rows = [...start];
      let anchor = now - 10000;
      let baseline = 0;
      const at = (clockMs: number) => (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockMs: baseline, liveClockRunning: true, liveClockUpdatedAt: anchor });
        input.now = anchor + clockMs - baseline;
      };
      const omitted = ['missing first', 'missing middle', 'missing last'].indexOf(scenario);
      read(0, partitions[0], rows, at(500));
      for (const [i, delivery] of deliveries.entries()) {
        const ms = 2000 + 2000 * i;
        const incoming = partitions[i + 1];
        const delay = scenario === 'same tick' ? 0 : 150;
        const row = event(String(i + 3), 'lineup', ms + delay, incoming);
        if (delivery === 'document first' || delivery === 'history refresh') {
          read(0, incoming, rows, (input) => {
            at(ms)(input);
            input.history.complete = delivery !== 'history refresh';
          });
          if (delivery === 'document first') read(0, incoming, rows, at(ms + 50));
        }
        if (i !== omitted) {
          rows.push(row);
          if (delivery === 'event first') read(0, partitions[i], rows, at(ms + 175));
        }
        for (const clockMs of [ms + 250, ms + 200]) {
          if (clockMs === ms + 200) {
            // Same wall time, newer authoritative sample, 50 ms less than predicted.
            anchor += ms + 250 - baseline;
            baseline = clockMs;
          }
          const result = read(0, incoming, rows, at(clockMs)).result;
          if (omitted >= 0 && omitted <= i) {
            if (omitted < i) expect(result).toMatchObject({ time: { p: { status: 'unknown' }, q: { status: 'unknown' } } });
            else expect(result).toEqual({ status: 'uncertain' });
          } else {
            const ordered = sequence()(0, incoming, [...rows].reverse(), at(clockMs)).result;
            expect(ordered).toMatchObject({ time: { p: { status: 'recorded' }, q: { status: 'recorded' } } });
            expect(result).toEqual(ordered);
          }
        }
      }
    }
  });

  const batchChoices = [['q'], ['p'], [], ['p', 'q']];
  const batchModes = [
    'together',
    'document first',
    'history first',
    'refresh before history',
    'refresh after history',
    'opening history first',
    'missing during refresh',
    'missing in complete history'
  ] as const;

  it.each(batchModes)('matches ordered replay for batched substitutions (%s)', (mode) => {
    const initial = ['p', 'q'];
    const unknown = { p: { status: 'unknown' }, q: { status: 'unknown' } };
    for (let count = 1; count <= batchChoices.length; count++) {
      const choices = batchChoices.slice(0, count);
      const end = 1000 * (count + 1);
      const final = choices[count - 1];
      const rows = [...start, ...choices.map((on, i) => event(String(i + 3), 'sub', 2000 + 1000 * i, on))];
      for (const lag of [25, 100, 250, 500]) {
        for (const repeats of [1, 2, 4, 8]) {
          const read = sequence();
          const refreshAt = (ms: number) => (input: StandardLineupInput) => {
            runningAt(ms)(input);
            input.history.complete = false;
          };
          if (mode !== 'opening history first') read(0, initial, start, runningAt(1000));
          if (mode === 'missing during refresh') {
            expect(read(0, [], rows, refreshAt(1500)).result).toEqual({ status: 'uncertain' });
          }
          if (mode === 'missing in complete history') read(0, [], start, runningAt(1500));
          for (let i = 0; i < repeats; i++) {
            const ms = end + lag + 10 * i;
            if (mode === 'document first') read(0, final, start, runningAt(ms));
            if (mode === 'refresh before history' || mode === 'missing during refresh') {
              expect(read(0, initial, rows, refreshAt(ms)).result).toEqual({ status: 'uncertain' });
            }
            if (mode === 'history first' || mode === 'refresh after history' || mode === 'opening history first') {
              const split = read(0, initial, rows, runningAt(ms)).result;
              if (count < 4) expect(split).toEqual({ status: 'uncertain' });
              if (mode === 'refresh after history') {
                expect(read(0, initial, rows, refreshAt(ms + 5)).result).toEqual({ status: 'uncertain' });
              }
            }
          }
          for (const extra of [1100, 1200]) {
            const at = runningAt(end + extra);
            const ordered = sequence()(0, final, rows, at).result;
            const total = (id: string) =>
              2000 + choices.reduce((ms, on, i) => ms + (on.includes(id) ? (i === count - 1 ? extra : 1000) : 0), 0);
            expect(ordered).toMatchObject({
              time: { p: { status: 'recorded', ms: total('p') }, q: { status: 'recorded', ms: total('q') } }
            });
            const recovered = read(0, final, rows, at).result;
            if (mode.startsWith('missing')) {
              expect(recovered).toMatchObject({ status: 'confirmed', time: unknown });
            } else {
              expect(recovered, JSON.stringify({ mode, count, lag, repeats, extra })).toEqual(ordered);
            }
          }
        }
      }
    }
  });

  it.each(['removed', 'moved', 'replaced'] as const)('does not forget a witnessed sample inside a batch that is %s', (change) => {
    const read = sequence();
    const initial = ['p', 'q'];
    const middle = event('3', 'sub', 2000, ['q']);
    const tail = event('4', 'sub', 3000, ['p']);
    read(0, initial, start, runningAt(1000));
    expect(read(0, initial, [...start, middle, tail], runningAt(3100)).result).toEqual({ status: 'uncertain' });
    const changed = {
      removed: [],
      moved: [event('3', 'sub', 2100, ['q'])],
      replaced: [event('30', 'sub', 2000, ['q'], now - 9997)]
    }[change];
    expect(read(0, ['p'], [...start, ...changed, tail], runningAt(4100)).result).toMatchObject({
      time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
    });
    expect(read(0, ['p'], [...start, middle, tail], runningAt(4200)).result).toMatchObject({
      time: { p: value(3200, '00:03'), q: value(3000, '00:03') }
    });
  });

  it.each(['lineup', 'substitution', 'sub'])('retains changing %s batches at the same paused clock', (type) => {
    const initial = ['p', 'q'];
    const paused = [...start, event('3', 'clock_pause', 5000)];
    const anchor = now - 5000;
    const resume = event('90', 'clock_start', 5000, undefined, anchor);
    const running = (input: StandardLineupInput) => {
      Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: anchor });
    };
    const refresh = (input: StandardLineupInput) => {
      input.history.complete = false;
    };
    const partitions = [['q'], ['p'], [], ['q']];
    for (let count = 1; count <= partitions.length; count++) {
      const final = partitions[count - 1];
      const batch = partitions.slice(0, count).map((on, i) => event(String(4 + i), type, 5000, on));
      const ordered = sequence()(5000, final, [...paused, ...batch, resume].reverse(), running).result;
      const total = (id: string) => (final.includes(id) ? value(10000, '00:10') : value(5000, '00:05'));
      expect(ordered).toMatchObject({ time: { p: total('p'), q: total('q') } });
      for (const delivery of ['batch', 'growing', 'repeated', 'refreshed']) {
        for (const change of ['intact', 'missing', 'moved', 'replaced', 'retimestamped'] as const) {
          const scenario = JSON.stringify({ type, count, delivery, change });
          const read = sequence();
          expect(read(5000, initial, paused).result).toMatchObject({ time: { p: value(5000, '00:05') } });
          for (let end = delivery === 'growing' ? 1 : count; end <= count; end++) {
            const rows = [...paused, ...batch.slice(0, end)];
            expect(read(5000, initial, rows).result, scenario).toEqual({ status: 'uncertain' });
            if (delivery === 'repeated') expect(read(5000, initial, rows).result).toEqual({ status: 'uncertain' });
            if (delivery === 'refreshed') expect(read(5000, initial, rows, refresh).result).toEqual({ status: 'uncertain' });
          }
          const prefix = batch.slice(0, -1);
          const changedId = batch[count - 1].id;
          const rows = {
            intact: batch,
            missing: prefix,
            moved: [...prefix, event(changedId, type, 8000, final, anchor + 3000)],
            replaced: [...prefix, event('40', type, 5000, final)],
            retimestamped: [...prefix, event(changedId, type, 5000, final, anchor - 1)]
          }[change];
          const on = change === 'missing' ? (partitions[count - 2] ?? initial) : final;
          const result = read(5000, on, [...paused, ...rows, resume], running).result;
          if (change === 'intact') {
            expect(result, scenario).toEqual(ordered);
          } else {
            expect(result, scenario).toMatchObject({
              status: 'confirmed',
              time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
            });
          }
        }
      }
    }
  });

  it('reconciles a newer running baseline after Classic publishes its startup anchor early', () => {
    const read = sequence();
    const running = (anchor: number) => (input: StandardLineupInput) => {
      Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: anchor });
    };
    expect(read(0, ['p', 'q'], start, running(now - 5100)).result).toMatchObject({
      time: { p: value(5100, '00:05') }
    });
    expect(read(5000, ['p', 'q'], start, running(now - 50)).result).toMatchObject({
      time: { p: value(5050, '00:05'), q: value(5050, '00:05') }
    });
  });

  it.each(['regressing stored clock', 'unchanged anchor', 'older anchor'])(
    'does not treat a %s as a newer running correction',
    (scenario) => {
      const read = sequence();
      const running = (anchor: number, elapsed: number) => (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: anchor });
        input.now = anchor + elapsed;
      };
      const anchor = now - 5100;
      const storedRegression = scenario === 'regressing stored clock';
      read(storedRegression ? 5000 : 0, ['p', 'q'], start, running(anchor, storedRegression ? 100 : 5100));
      const nextAnchor = storedRegression ? anchor + 100 : scenario === 'older anchor' ? anchor - 50 : anchor;
      const result = read(storedRegression ? 4950 : 0, ['p', 'q'], start, running(nextAnchor, storedRegression ? 250 : 5050)).result;
      expect(result).toMatchObject({ time: { p: { status: 'unknown' }, q: { status: 'unknown' } } });
    }
  );

  it.each(['together', 'history first', 'document first', 'missing sub'])(
    'bounds each running anchor at its own pause across repeated reconnects (%s)',
    (order) => {
      const running = (anchor: number, elapsed: number) => (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: anchor });
        input.now = anchor + elapsed;
      };
      const both = ['p', 'q'];
      const before = [...start, event('3', 'sub', 5000, ['q'], now - 4500)];
      const rows = [...before];
      for (let i = 0; i < 4; i++) {
        const ms = 8000 + 2000 * i;
        const at = now + 4000 * i;
        rows.push(event(String(rows.length + 1), 'clock_pause', ms, undefined, at - 1500));
        if (!i) rows.push(event('return', 'sub', ms, both, at - 500));
        rows.push(event(String(rows.length + 1), 'clock_start', ms, undefined, at));
        const snapshot = event(String(rows.length + 1), 'lineup', ms + 100, both, at + 100);
        snapshot.data = { ...snapshot.data, description: 'Lineup updated' };
        rows.push(snapshot);
        const read = sequence();
        const stale = running(now - 9500, 9600 + i * 4000);
        read(0, order === 'missing sub' ? [] : ['q'], before, stale);
        if (order === 'history first') read(0, ['q'], rows, stale);
        if (order === 'document first') read(ms, both, before, running(at, 150));
        for (const elapsed of [200, 500]) {
          const result = read(ms, both, rows, running(at, elapsed)).result;
          const fresh = sequence()(ms, both, rows, running(at, elapsed)).result;
          expect(fresh).toMatchObject({ time: { p: { ms: ms + elapsed - 3000 }, q: { ms: ms + elapsed } } });
          if (order === 'missing sub') {
            expect(result).toMatchObject({ time: { p: { status: 'unknown' }, q: { status: 'unknown' } } });
          } else expect(result).toEqual(fresh);
        }
      }
    }
  );

  it.each(['together', 'history first', 'document first', 'missing pause', 'missing resume', 'missing sub'])(
    'reconciles skipped stopped documents without losing Bench evidence (%s)',
    (order) => {
      const read = sequence();
      const running = (anchor: number, elapsed: number) => (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: anchor });
        input.now = anchor + elapsed;
      };
      const before = [...start, event('3', 'sub', 5000, ['q'], now - 4500)];
      const rows = [...before];
      if (order !== 'missing pause') rows.push(event('4', 'clock_pause', 8000, undefined, now - 1500));
      if (order !== 'missing resume') rows.push(event('5', 'clock_start', 8000, undefined, now));
      const snapshot = event('6', 'lineup', 8100, ['q'], now + 100);
      snapshot.data = { ...snapshot.data, description: 'Lineup updated' };
      if (order !== 'missing resume') rows.push(snapshot);
      read(0, order === 'missing sub' ? [] : ['q'], before, running(now - 9500, 9300));
      if (order === 'history first') read(0, ['q'], rows, running(now - 9500, 9650));
      if (order === 'document first') read(8000, ['q'], before, running(now, 150));
      for (const elapsed of [200, 500, 2500]) {
        const result = read(8000, ['q'], rows, running(now, elapsed)).result;
        const time = order.startsWith('missing')
          ? { p: { status: 'unknown' }, q: { status: 'unknown' } }
          : { p: value(5000, '00:05'), q: value(8000 + elapsed, elapsed === 2500 ? '00:10' : '00:08') };
        expect(result).toMatchObject({ time });
      }
    }
  );

  it('bounds repeated stale reads from an intermediate periodic anchor across two pauses', () => {
    const read = sequence();
    const t = now - 20000;
    const both = ['p', 'q'];
    const before = [event('1', 'lineup', 0, both, t), event('2', 'clock_start', 0, undefined, t + 30)];
    const firstRun = [
      ...before,
      event('3', 'clock_pause', 5000, undefined, t + 5000),
      event('4', 'sub', 5000, ['q'], t + 5050),
      event('5', 'clock_start', 5000, undefined, t + 6000)
    ];
    const secondRun = [
      ...firstRun,
      event('6', 'clock_pause', 8000, undefined, t + 9000),
      event('7', 'sub', 8000, both, t + 9050),
      event('8', 'clock_start', 8000, undefined, t + 10000)
    ];
    const running = (at: number, wall: number) => (input: StandardLineupInput) => {
      Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: t + at });
      input.now = t + wall;
    };
    read(0, both, before, running(0, 6400));
    read(5500, ['q'], firstRun, running(6500, 6500));
    read(5500, ['q'], firstRun, running(6500, 9800));
    read(5500, ['q'], firstRun, running(6500, 10400));

    const current = running(10500, 10600);
    const fresh = sequence()(8500, both, secondRun, current).result;
    expect(fresh).toMatchObject({ time: { p: value(5600, '00:05'), q: value(8600, '00:08') } });
    expect(read(8500, both, secondRun, current).result).toEqual(fresh);
  });

  const resumeSchedules = [1000, 3000, 10000].flatMap((pauseLength) =>
    [0, 500, 1000, 5000].flatMap((advance) =>
      [1, 2, 4, 8].flatMap((reads) =>
        ['together', 'history first', 'document first', 'refresh', 'missing sub', 'missing pause', 'missing resume'].map((order) => ({
          pauseLength,
          advance,
          reads,
          order
        }))
      )
    )
  );

  it.each(resumeSchedules)(
    'replays a missed pause after a running sample ($order, pause=$pauseLength, advance=$advance, reads=$reads)',
    ({ pauseLength, advance, reads, order }) => {
      const read = sequence();
      const t = now - 20000;
      const both = ['p', 'q'];
      const before = [event('1', 'lineup', 0, both, t), event('2', 'clock_start', 0, undefined, t + 30)];
      const resume = 5000 + pauseLength;
      const sample = 5000 + advance;
      const anchor = resume + advance;
      const rows = [
        ...before,
        ...(order === 'missing pause' ? [] : [event('3', 'clock_pause', 5000, undefined, t + 5000)]),
        event('4', 'sub', 5000, ['q'], t + 5050),
        ...(order === 'missing resume' ? [] : [event('5', 'clock_start', 5000, undefined, t + resume)]),
        ...(advance === 0 ? [] : [event('6', 'clock_sync', sample, undefined, t + anchor)])
      ];
      const running =
        (at: number, wall: number, complete = true) =>
        (input: StandardLineupInput) => {
          Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: t + at });
          input.now = t + wall;
          input.history.complete = complete;
        };

      expect(read(0, both, before, running(0, 100)).result).toMatchObject({ time: { p: value(100, '00:00') } });
      // Observe an additional partition with no matching event in the supplied history.
      if (order === 'missing sub') read(0, ['p'], before, running(0, 300));
      for (let i = reads; i > 0; i--) {
        expect(read(0, both, before, running(0, anchor - i)).result.status).toBe('confirmed');
      }
      if (order === 'history first') expect(read(0, both, rows, running(0, anchor)).result.status).toBe('uncertain');
      if (order === 'document first') expect(read(sample, ['q'], before, running(anchor, anchor)).result.status).toBe('uncertain');
      if (order === 'refresh') expect(read(sample, ['q'], rows, running(anchor, anchor, false)).result.status).toBe('uncertain');

      for (const elapsed of [15, 400]) {
        const current = running(anchor, anchor + elapsed);
        const result = read(sample, ['q'], rows, current).result;
        if (order.startsWith('missing')) {
          expect(result).toMatchObject({ status: 'confirmed', time: { p: { status: 'unknown' }, q: { status: 'unknown' } } });
        } else {
          const fresh = sequence()(sample, ['q'], rows, current).result;
          expect(fresh).toMatchObject({
            status: 'confirmed',
            time: { p: { status: 'recorded', ms: 5000 }, q: { status: 'recorded', ms: sample + elapsed } }
          });
          expect(result).toEqual(fresh);
        }
      }
    }
  );

  it.each(['document first', 'event first', 'together', 'unexplained regression', 'regressing stored clock'] as const)(
    'handles a delayed pause without treating extrapolated time as persisted (%s)',
    (order) => {
      const read = sequence();
      const rows = [...start, event('3', 'clock_pause', 5000, undefined, now - 100)];
      const running = (input: StandardLineupInput) => {
        Object.assign(input.game.data!, {
          liveClockRunning: true,
          liveClockUpdatedAt: now - (order === 'regressing stored clock' ? 50 : 5100)
        });
      };
      const paused = (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockRunning: false, liveClockUpdatedAt: now - 100 });
      };
      read(order === 'regressing stored clock' ? 5050 : 0, ['p', 'q'], start, running);
      if (order === 'event first') read(0, ['p', 'q'], rows, running);
      if (order === 'document first') read(5000, ['p', 'q'], start, paused);
      const history = order === 'unexplained regression' ? start : rows;
      const expected =
        order === 'unexplained regression' || order === 'regressing stored clock' ? { status: 'unknown' } : value(5000, '00:05');
      expect(read(5000, ['p', 'q'], history, paused).result).toMatchObject({ time: { p: expected, q: expected } });
      if (expected.status === 'recorded') {
        expect(read(7000, ['p', 'q'], [...rows, event('4', 'clock_start', 5000, undefined, now)]).result).toMatchObject({
          time: { p: value(7000, '00:07'), q: value(7000, '00:07') }
        });
      }
    }
  );

  it('does not erase a missing Bench transition when a resume snapshot follows a corrected clock', () => {
    const read = sequence();
    read(3000, ['p', 'q']);
    read(0, ['q'], start, (input) => {
      Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: now - 5100 });
    });
    const pause = [...start, event('3', 'clock_pause', 5000, undefined, now - 100)];
    read(5000, ['p', 'q'], pause);
    const snapshot = event('5', 'lineup', 5600, ['p', 'q'], now + 600);
    snapshot.data = { ...snapshot.data, description: 'Lineup updated' };
    expect(read(7000, ['p', 'q'], [...pause, event('4', 'clock_start', 5000, undefined, now), snapshot]).result).toMatchObject({
      time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
    });
  });

  it.each(['lineup', 'substitution', 'sub'])('reconciles a delayed document acknowledgment of a running %s', (type) => {
    const read = sequence();
    const at = (ms: number) => (input: StandardLineupInput) => {
      Object.assign(input.game.data!, { liveClockMs: 0, liveClockRunning: true, liveClockUpdatedAt: now - 3000 });
      input.roster.docs.push(doc('teams/t/players/r', {}));
      input.detail.displayedPlayerIds.push('r');
      input.now = now - 3000 + ms;
    };
    read(0, ['p', 'q'], start, at(3000));
    const rows = [...start, event('3', type, 5000, ['q', 'r'])];
    expect(read(0, ['p', 'q'], rows, at(5100)).result).toEqual({ status: 'uncertain' });
    expect(read(0, ['p', 'q'], rows, at(5800)).result).toEqual({ status: 'uncertain' });
    expect(read(0, ['q', 'r'], rows, at(7000)).result).toMatchObject({
      time: { p: value(5000, '00:05'), q: value(7000, '00:07'), r: value(2000, '00:02') }
    });
    expect(read(0, ['q', 'r'], rows, at(10000)).result).toMatchObject({
      time: { p: value(5000, '00:05'), q: value(10000, '00:10'), r: value(5000, '00:05') }
    });
  });

  it.each([150, 600, null])('reconciles a running document-first write only after its event arrives (delay %s)', async (delay) => {
    const read = sequence();
    const at = (ms: number) => (input: StandardLineupInput) => {
      Object.assign(input.game.data!, { liveClockMs: 0, liveClockRunning: true, liveClockUpdatedAt: now - 3000 });
      input.now = now - 3000 + ms;
    };
    const rows = [...start];
    let on = ['p', 'q'];
    let sampledMs = 5000;
    let finishSave!: () => void;
    const save = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    read(0, on, rows, at(3000));
    const publish = persistThenPublishLiveLineup({
      persistLineup: () => {
        on = ['q'];
        return save;
      },
      shouldPublish: true,
      publishLineup: () => {
        if (delay === null) throw new Error('Event publish failed');
        rows.push(event('3', 'lineup', sampledMs, on, now - 3000 + sampledMs));
      }
    });
    expect(read(0, on, rows, at(5000)).result).toEqual({ status: 'uncertain' });
    expect(read(0, on, rows, at(5075)).result).toEqual({ status: 'uncertain' });
    sampledMs += delay ?? 0;
    finishSave();
    if (delay === null) {
      await expect(publish).rejects.toThrow('Event publish failed');
      on = ['p', 'q'];
      expect(read(0, on, rows, at(10000)).result).toMatchObject({
        time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
      });
      return;
    }
    await publish;
    for (const ms of [7000, 10000]) {
      expect(read(0, on, rows, at(ms)).result).toMatchObject({
        time: { p: value(sampledMs, '00:05'), q: value(ms, ms === 7000 ? '00:07' : '00:10') }
      });
    }
  });

  it.each(['after the document changed again', 'after an intervening event'])(
    'does not excuse a missing running lineup when the matching event comes %s',
    (scenario) => {
      const read = sequence();
      const at = (ms: number) => (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockMs: 0, liveClockRunning: true, liveClockUpdatedAt: now - 3000 });
        input.now = now - 3000 + ms;
      };
      read(0, ['p', 'q'], start, at(3000));
      expect(read(0, ['q'], start, at(5000)).result).toEqual({ status: 'uncertain' });
      const matched = event('4', 'lineup', 5600, ['q']);
      if (scenario === 'after the document changed again') {
        read(0, ['p', 'q'], start, at(5300));
        expect(read(0, ['p', 'q'], [...start, matched, event('5', 'lineup', 6000, ['p', 'q'])], at(7000)).result).toMatchObject({
          time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
        });
      } else {
        expect(read(0, ['q'], [...start, event('3', 'lineup', 5200, ['p']), matched], at(7000)).result).toMatchObject({
          time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
        });
      }
    }
  );

  it.each(['moved', 'replaced', 'missing', 'interleaved'])('withholds time when a witnessed transition is %s', (change) => {
    const read = sequence();
    read(3000, ['p', 'q']);
    const sub = event('4', 'substitution', 5000, ['q']);
    expect(read(5100, ['p', 'q'], [...start, sub]).result).toEqual({ status: 'uncertain' });
    const rows = {
      moved: [event('4', 'substitution', 5500, ['q'])],
      replaced: [event('5', 'substitution', 5000, ['q'])],
      missing: [],
      interleaved: [event('3', 'substitution', 4500, ['p']), sub]
    }[change]!;
    expect(read(7000, rows.length ? ['q'] : ['p', 'q'], [...start, ...rows]).result).toMatchObject({
      time: { p: { status: 'unknown' } }
    });
  });

  const witnessedBatchCases = ['lineup', 'substitution', 'sub'].flatMap((type) =>
    [2000, 3500, 5000].flatMap((benchAt) =>
      [25, 100, 250].flatMap((lag) =>
        [
          'ahead of document',
          'malformed clock',
          'malformed lineup',
          'ahead pause',
          'missing Start',
          'negative row',
          'undated row',
          'returned partition'
        ].flatMap((delivery) => [false, true].map((reverse) => ({ type, benchAt, lag, delivery, reverse })))
      )
    )
  );

  it.each(witnessedBatchCases)(
    'remembers $type at $benchAt ($delivery, lag=$lag, reverse=$reverse)',
    ({ type, benchAt, lag, delivery, reverse }) => {
      const read = sequence();
      const initial = ['p', 'q'];
      const bench = event('3', type, benchAt, ['q']);
      const returned = event('4', 'lineup', 6000, initial);
      returned.data = { ...returned.data, description: 'Lineup set' };
      const final = event('5', 'sub', 8000, ['p']);
      const pause = event('6', 'clock_pause', benchAt + 2 * lag, undefined, now - 9996.5);
      let batch = [...start, bench];
      let readAt = benchAt + lag;
      const patch = (input: StandardLineupInput) => {
        if (delivery === 'malformed clock') input.game.data!.liveClockMs = 'malformed';
        if (delivery === 'malformed lineup') input.game.data!.liveLineup = 'malformed';
      };
      if (delivery === 'ahead of document') readAt = benchAt - lag;
      if (delivery === 'ahead pause') batch.push(pause);
      if (delivery === 'missing Start') batch = batch.slice(1);
      if (delivery === 'negative row') batch.push(event('6', 'sub', -1, ['q']));
      if (delivery === 'undated row') batch.push(event('6', 'sub', benchAt + 2 * lag, ['p'], null));
      if (delivery === 'returned partition') {
        batch.push(returned, final);
        readAt = 8000 + lag;
      }
      if (reverse) batch.reverse();

      read(1000, initial);
      for (let repeat = 0; repeat < 2; repeat++) {
        expect(read(readAt + repeat, initial, batch, patch).result).toEqual({ status: 'uncertain' });
      }
      const selection = delivery === 'returned partition' ? ['p'] : initial;
      const intact =
        delivery === 'returned partition'
          ? [...start, bench, returned, final]
          : [...start, bench, ...(delivery === 'ahead pause' ? [pause] : []), returned];
      for (const ms of [9500, 10000]) {
        expect(
          read(
            ms,
            selection,
            intact.filter((row) => row !== bench)
          ).result
        ).toMatchObject({
          status: 'confirmed',
          time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
        });
      }
      const ordered = sequence()(10500, selection, intact).result;
      expect(ordered).toMatchObject({
        time: { p: { status: 'recorded', ms: benchAt + 4500 } }
      });
      expect(read(10500, selection, intact).result).toEqual(ordered);
    }
  );

  const regressingWitnessCases = ['clock_pause', 'clock_start', 'lineup', 'invalid lineup'].flatMap((suspectType) =>
    ['sub', 'substitution', 'lineup'].flatMap((benchType) =>
      [2000, 3500, 5000].flatMap((benchAt) =>
        [25, 100, 250].flatMap((lag) =>
          [false, true].flatMap((malformed) =>
            [false, true].flatMap((reverse) =>
              ['behind', 'caught-up', 'malformed'].map((clockMode) => ({
                suspectType,
                benchType,
                benchAt,
                lag,
                malformed,
                reverse,
                clockMode
              }))
            )
          )
        )
      )
    )
  );

  it.each(regressingWitnessCases)(
    'retains $benchType at $benchAt despite an oversized $suspectType (lag=$lag, malformed lineup=$malformed, reverse=$reverse, clock=$clockMode)',
    ({ suspectType, benchType, benchAt, lag, malformed, reverse, clockMode }) => {
      const read = sequence();
      const initial = ['p', 'q'];
      const suspect = event(
        '3',
        suspectType === 'invalid lineup' ? 'lineup' : suspectType,
        benchAt + lag + 2000,
        suspectType === 'lineup' ? initial : undefined
      );
      suspect.data!.description = 'Lineup set';
      const bench = event('4', benchType, benchAt, ['q']);
      const back = event('5', 'lineup', 8000, initial);
      back.data!.description = 'Lineup set';
      const ordered = [...start, bench, back];
      const inDeliveryOrder = (rows: LineupDocument[]) => (reverse ? rows.slice().reverse() : rows);
      const running = (input: StandardLineupInput) => {
        Object.assign(input.game.data!, { liveClockRunning: true, liveClockUpdatedAt: now });
      };
      const observeBatch = (read: ReturnType<typeof sequence>) => {
        expect(read(1000, initial, start, running).result).toMatchObject({ time: { p: value(1000, '00:01') } });
        for (let repeat = 0; repeat < (reverse ? 3 : 1); repeat++) {
          expect(
            read(benchAt + lag + (clockMode === 'caught-up' ? 2100 : 0), initial, inDeliveryOrder([...start, suspect, bench]), (input) => {
              running(input);
              if (clockMode === 'malformed') input.game.data!.liveClockMs = 'malformed';
              if (malformed) input.game.data!.liveLineup = 'malformed';
            }).result
          ).toEqual({ status: 'uncertain' });
        }
      };
      observeBatch(read);
      expect(read(10000, initial, inDeliveryOrder([...start, suspect, back]), running).result).toMatchObject({
        status: 'confirmed',
        time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
      });
      expect(read(10000, initial, inDeliveryOrder([...start, back]), running).result).toMatchObject({
        status: 'confirmed',
        time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
      });
      const fresh = sequence()(10000, initial, ordered, running).result;
      expect(fresh).toMatchObject({
        time: { p: value(benchAt + 2000, '00:0' + Math.floor((benchAt + 2000) / 1000)), q: value(10000, '00:10') }
      });
      expect(read(10000, initial, inDeliveryOrder(ordered), running).result).toEqual(fresh);
      const direct = sequence();
      observeBatch(direct);
      expect(direct(10000, initial, inDeliveryOrder(ordered), running).result).toEqual(fresh);
    }
  );

  it('keeps new witnesses while older witnesses are missing, but drops them on reset', () => {
    const read = sequence();
    const initial = ['p', 'q'];
    const bench = event('3', 'sub', 2000, ['q']);
    const back = event('4', 'sub', 4000, initial);
    const final = event('5', 'sub', 6000, ['p']);
    read(1000, initial);
    expect(read(1900, initial, [...start, bench]).result).toEqual({ status: 'uncertain' });
    expect(read(5900, initial, [...start, back, final]).result).toEqual({ status: 'uncertain' });
    for (const rows of [
      [...start, back, final],
      [...start, bench, final]
    ]) {
      expect(read(7000, ['p'], rows).result).toMatchObject({
        time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
      });
    }
    expect(read(8000, ['p'], [...start, bench, back, final]).result).toMatchObject({
      time: { p: value(6000, '00:06'), q: value(6000, '00:06') }
    });
    const cutoff = now - 1000;
    const restarted = [event('1', 'clock_start', 0, undefined, cutoff + 1), event('2', 'lineup', 0, ['q'], cutoff + 2)];
    expect(
      read(1000, ['q'], restarted, (input) => {
        input.game.data!.liveResetAt = cutoff;
        input.game.data!.liveClockUpdatedAt = cutoff + 1;
      }).result
    ).toMatchObject({ time: { p: value(0, '00:00'), q: value(1000, '00:01') } });
  });

  const confirmedBatchCases = ['lineup', 'substitution', 'sub'].flatMap((type) =>
    [2000, 3500, 5000].flatMap((benchAt) =>
      [1, 2, 5].flatMap((repeats) =>
        [false, true].flatMap((refresh) =>
          ['intact', 'removed', 'moved', 'replaced', 'retimestamped'].map((change) => ({ type, benchAt, repeats, refresh, change }))
        )
      )
    )
  );

  it.each(confirmedBatchCases)(
    'replays confirmed $type at $benchAt ($change, $repeats repeats, refresh=$refresh)',
    ({ type, benchAt, repeats, refresh, change }) => {
      const read = sequence();
      const bench = event('3', type, benchAt, ['q']);
      const back = event('4', type, 8000, ['p']);
      const ordered = [...start, bench, back];
      const fresh = (ms: number) => sequence()(0, ['p'], ordered, runningAt(ms)).result;
      expect(read(0, ['p', 'q'], start, runningAt(100)).result).toMatchObject({
        time: { p: value(100, '00:00'), q: value(100, '00:00') }
      });
      for (let n = 0; n < repeats; n++) {
        expect(read(0, ['p'], ordered, runningAt(9000 + n)).result).toEqual(fresh(9000 + n));
      }
      if (refresh) {
        expect(
          read(0, ['p'], ordered, (input) => {
            runningAt(9500)(input);
            input.history.current = false;
          }).result
        ).toEqual({ status: 'uncertain' });
      }

      const changed = {
        intact: [bench],
        removed: [],
        moved: [event('3', type, benchAt + 1000, ['q'])],
        replaced: [event('5', type, benchAt, ['q'], now - 9997)],
        retimestamped: [event('3', type, benchAt, ['q'], now - 9996.5)]
      }[change]!;
      const later = [...start, ...changed, back].reverse();
      for (const ms of [10000, 10200]) {
        const result = read(0, ['p'], later, runningAt(ms)).result;
        if (change === 'intact') expect(result).toEqual(fresh(ms));
        else {
          expect(result).toMatchObject({
            status: 'confirmed',
            selection: { onCourt: ['p'], bench: ['q'] },
            time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
          });
        }
      }
      expect(read(0, ['p'], ordered, runningAt(10300)).result).toEqual(fresh(10300));
      expect(fresh(10300)).toMatchObject({ time: { p: { status: 'recorded', ms: benchAt + 2300 }, q: value(8000, '00:08') } });
    }
  );

  it.each(['clock_start', 'clock_pause'] as const)('withholds time when a confirmed %s disappears', (type) => {
    const read = sequence();
    const rows = [...start, event('3', 'clock_pause', 2000), event('4', 'sub', 2000, ['q'])];
    const inspect = (events: LineupDocument[]) => read(4000, ['q'], events).result;
    const expected = { time: { p: value(2000, '00:02'), q: value(4000, '00:04') } };
    expect(inspect(rows)).toMatchObject(expected);
    expect(inspect(rows.filter(({ data }) => data!.type !== type))).toMatchObject({
      status: 'confirmed',
      time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
    });
    expect(inspect(rows)).toMatchObject(expected);
  });

  it('accepts late additions and retains them across successive changed batches', () => {
    const read = sequence();
    const back = event('5', 'sub', 8000, ['p']);
    const bench = event('3', 'sub', 2000, ['q']);
    const reentry = event('4', 'sub', 4000, ['p', 'q']);
    const ordered = [...start, bench, reentry, back];
    expect(read(9000, ['p'], [...start, back]).result).toMatchObject({ time: { p: value(9000, '00:09') } });
    expect(read(9500, ['p'], ordered).result).toEqual(sequence()(9500, ['p'], ordered).result);
    for (const rows of [
      [...start, reentry, back],
      [...start, bench, back],
      [...start, event('3', 'sub', 2000, []), reentry, back]
    ]) {
      expect(read(10000, ['p'], rows).result).toMatchObject({
        status: 'confirmed',
        time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
      });
    }
    expect(read(10300, ['p'], ordered).result).toMatchObject({
      time: { p: value(8300, '00:08'), q: value(8000, '00:08') }
    });
  });

  it('does not require confirmed rows from a previous reset attempt', () => {
    const read = sequence();
    const rows = [...start, event('3', 'sub', 2000, ['q'])];
    expect(read(4000, ['q'], rows).result).toMatchObject({ time: { p: value(2000, '00:02') } });
    const resetAt = now - 5000;
    const restarted = [event('1', 'clock_start', 0, undefined, resetAt + 1), event('2', 'lineup', 0, ['q'], resetAt + 2)];
    expect(
      read(1000, ['q'], restarted, (input) => {
        Object.assign(input.game.data!, { liveResetAt: resetAt, liveClockUpdatedAt: resetAt + 1 });
      }).result
    ).toMatchObject({ time: { p: value(0, '00:00'), q: value(1000, '00:01') } });
  });

  it('does not excuse a document-only Bench observation as a delayed acknowledgment', () => {
    const read = sequence();
    read(3000, ['p', 'q']);
    expect(read(5100, ['p'], [...start, event('3', 'substitution', 5000, ['q'])]).result).toEqual({ status: 'uncertain' });
    expect(read(7000, ['q'], [...start, event('3', 'substitution', 5000, ['q'])]).result).toMatchObject({
      time: { p: { status: 'unknown' }, q: { status: 'unknown' } }
    });
  });

  it('keeps a timed observation made before the contradictory event arrived', () => {
    const read = sequence();
    read(3000, ['p', 'q']);
    read(5100, ['p', 'q']);
    const rows = [...start, event('3', 'substitution', 5000, ['q'])];
    expect(read(5200, ['p', 'q'], rows).result).toEqual({ status: 'uncertain' });
    expect(read(7000, ['q'], rows).result).toMatchObject({ time: { p: { status: 'unknown' } } });
  });

  it('does not let the first late baseline erase a timed Bench observation', () => {
    const read = sequence();
    read(5000, ['q'], start.slice(0, 1));
    expect(read(10000, ['p', 'q']).result).toMatchObject({ time: { p: { status: 'unknown' } } });
    expect(
      read(10000, ['p', 'q'], [...start, event('3', 'lineup', 5000, ['q']), event('4', 'lineup', 8000, ['p', 'q'])]).result
    ).toMatchObject({ time: { p: value(7000, '00:07'), q: value(10000, '00:10') } });
  });

  it('requires the replay to match each observed partition at its clock, not merely in order', () => {
    const read = sequence();
    read(3000, ['p', 'q']);
    read(5000, ['q']);
    read(8000, ['p', 'q']);
    const history = (bench: number, back: number) => [...start, event('3', 'lineup', bench, ['q']), event('4', 'lineup', back, ['p', 'q'])];
    for (const [bench, back] of [
      [1000, 2000],
      [1000, 6000],
      [5000, 9000]
    ]) {
      expect(read(10000, ['p', 'q'], history(bench, back)).result).toMatchObject({ time: { p: { status: 'unknown' } } });
    }
    expect(read(10000, ['p', 'q'], history(5000, 8000)).result).toMatchObject({ time: { p: value(7000, '00:07') } });
    expect(read(10000, ['p', 'q'], history(1000, 2000)).result).toMatchObject({ time: { p: { status: 'unknown' } } });
  });

  it.each(['roster', 'config', 'role', 'team', 'game', 'auth'] as const)(
    'retains same-scope evidence during a noncurrent %s read',
    (source) => {
      const read = sequence();
      read(3000, ['p', 'q']);
      read(5000, ['q']);
      expect(
        read(6000, ['q'], start, (input) => {
          input[source].current = false;
        }).result
      ).toEqual({ status: 'uncertain' });
      expect(read(10000, ['p', 'q']).result).toMatchObject({ time: { p: { status: 'unknown' } } });
      expect(
        read(10000, ['p', 'q'], [...start, event('3', 'lineup', 5000, ['q']), event('4', 'lineup', 8000, ['p', 'q'])]).result
      ).toMatchObject({ time: { p: value(7000, '00:07') } });
    }
  );

  it('does not carry observations across known access loss during refresh', () => {
    const read = sequence();
    read(3000, ['p', 'q']);
    read(5000, ['q']);
    expect(
      read(6000, ['q'], start, (input) => {
        input.roster.current = false;
        input.team.data = { ownerId: 'other' };
      })
    ).toEqual({ result: { status: 'unavailable' } });
    expect(read(10000, ['p', 'q']).result).toMatchObject({ time: { p: value(10000, '00:10') } });
  });

  it.each(['attempt', 'config revision', 'active roster', 'Auth identity'] as const)(
    'discards prior evidence when a refresh reveals a changed %s',
    (change) => {
      const read = sequence();
      read(3000, ['p', 'q']);
      read(5000, ['q']);
      const refresh = read(6000, ['q'], start, (input) => {
        input.history.complete = false;
        if (change === 'attempt') {
          input.roster.current = false;
          input.game.data = { ...input.game.data, liveResetAt: now - 1000 };
        } else if (change === 'config revision') {
          input.config.data = { ...config, revisionMarker: 2 };
        } else if (change === 'active roster') {
          input.config.current = false;
          input.roster.docs = input.roster.docs.filter(({ id }) => id !== 'p');
        } else {
          input.auth.identity = { uid: 'other', email: null, emailVerified: false };
        }
      });
      expect(refresh.result).toEqual({ status: 'uncertain' });
      expect(refresh.evidence).toBeUndefined();
    }
  );

  it.each(['incomplete', 'malformed', 'noncurrent'] as const)('observes the validated game independently of %s history', (failure) => {
    const read = sequence();
    read(3000, ['p', 'q']);
    const rows = failure === 'malformed' ? [...start, event('3', 'lineup', 5000, ['q'], 'invalid')] : start;
    expect(
      read(5000, ['q'], rows, (input) => {
        if (failure === 'incomplete') input.history.complete = false;
        if (failure === 'noncurrent') input.history.current = false;
      }).result
    ).toEqual({ status: 'uncertain' });
    expect(read(10000, ['p', 'q']).result).toMatchObject({ time: { p: { status: 'unknown' } } });
    expect(
      read(10000, ['p', 'q'], [...start, event('3', 'lineup', 5000, ['q']), event('4', 'lineup', 8000, ['p', 'q'])]).result
    ).toMatchObject({ time: { p: value(7000, '00:07') } });
  });
});
