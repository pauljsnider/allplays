import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyVolleyballServeOutcome } from '@legacy/live-scorekeeping-volleyball.js';
import { Timestamp } from '@legacy/vendor/firebase-firestore.js';
import { admitLegacyLivePlays, finishLegacyLivePlays, preflightLegacyLivePlays } from '../../apps/app/src/lib/adapters/legacyLivePlaysEvidence';
import { projectVolleyballView } from '../../apps/app/src/lib/adapters/liveVolleyballView';
import { fixture } from './livePlaysFixture';

describe('confirmed Classic volleyball view', () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(() => f.dispose());
  const view = (...rows: ReturnType<typeof f.row>[]) => {
    const authority = f.authorities();
    const admission = admitLegacyLivePlays(preflightLegacyLivePlays(f.context), f.context, authority, authority);
    const delivery = { ...authority, ...f.feed(rows) };
    const evidence = finishLegacyLivePlays(admission?.handle, f.context, delivery, delivery);
    expect(evidence).not.toBeNull();
    return projectVolleyballView(evidence!, () => ({ effectiveClockMs: 0 }));
  };
  it('shows visiting managed scores and serve in venue order, including a later set-only change', () => {
    Object.assign(f.data.config, { periods: ['First', { label: 'Second' }] });
    Object.assign(f.data.game, { isHome: false, homeScore: 2, awayScore: 1, opponentStats: null, liveClockPeriod: 'Second', period: 'First', servingTeam: 'home' });
    expect(view(
      f.row('advance', { type: 'period_change', period: 'Second', createdAt: new Timestamp(8, 0) }),
      f.row('rally', { homeScore: 2, awayScore: 1, outcome: 'ace', pointWinner: 'home', servingTeam: 'home', period: 'First' })
    )).toMatchObject({ home: 1, away: 2, yourTeam: 'Away', set: 'Second', serve: 'Away' });
  });
  it('seeds only absent-both or confirmed zero untouched totals', () => {
    expect(view()).toMatchObject({ home: 0, away: 0, plays: [] });
    f.data.game.homeScore = 0;
    expect(view()).toBeNull();
    f.data.game.awayScore = 0;
    expect(view()).toMatchObject({ home: 0, away: 0, plays: [] });
    Object.assign(f.data.game, { homeScore: 3, awayScore: 1 });
    expect(view()).toBeNull();
    Object.assign(f.data.game, { homeScore: null, awayScore: null });
    expect(view()).toBeNull();
  });
  it.each([
    ['volleyball', { homeScore: 1, awayScore: 1, pointWinner: 'away', servingTeam: 'away', outcome: 'ace', sideOut: false }],
    ['volleyball', { homeScore: 2, awayScore: 0, pointWinner: 'home', servingTeam: 'home', outcome: 'service_error', sideOut: true }],
    ['volleyball', { homeScore: 1, awayScore: 1, pointWinner: 'away', servingTeam: 'away', outcome: 'away_point', sideOut: false }],
    ['volleyball', { homeScore: 1, awayScore: 1, pointWinner: 'home', servingTeam: 'home', outcome: 'ace', period: 'Set 2' }],
    ['undo', { sport: 'volleyball', homeScore: 2, awayScore: 0, servingTeam: 'home' }],
    ['undo', { sport: 'volleyball', homeScore: 0, awayScore: 0, servingTeam: 'away' }],
    ['undo', { sport: 'volleyball', homeScore: 0, awayScore: 0 }],
    ['period_change', {}],
    ['score_update', {}]
  ] as const)('refuses unsupported %s evidence (%j)', (type, change) => {
    Object.assign(f.data.game, { homeScore: 1, awayScore: 0, ...('homeScore' in change
      ? { homeScore: change.homeScore, awayScore: change.awayScore } : {}) });
    expect(view(
      f.row('next', { type, ...(type === 'period_change' ? {} : { period: 'Set 1' }), ...change, createdAt: new Timestamp(8, 0) }),
      f.row('first', { homeScore: 1, awayScore: 0, pointWinner: 'home', servingTeam: 'home', outcome: 'ace', sideOut: false, period: 'Set 1' })
    )).toBeNull();
  });
  it('refuses a first visible rally with zero points for its winner', () => {
    Object.assign(f.data.game, { homeScore: 0, awayScore: 1 });
    expect(view(f.row('rally', {
      homeScore: 0, awayScore: 1, pointWinner: 'home', servingTeam: 'home', outcome: 'ace', period: 'Set 1'
    }))).toBeNull();
  });
  it.each([
    [undefined, null, undefined, [2, 1]],
    ['different-event', null, undefined, [1, 2]],
    [undefined, undefined, undefined, [1, 2]],
    [undefined, null, 0, [1, 2]],
    ['different-event', null, 0, [2, 1]]
  ])('matches the actual ID, stored event ID and tagged legacy score presence (%j, %j, %j)', (eventId, opponentStats, liveStartedAt, expected) => {
    Object.assign(f.data.game, { isHome: false, homeScore: 1, awayScore: 2, period: 'Set 1', servingTeam: 'home' },
      opponentStats !== undefined ? { opponentStats } : {},
      liveStartedAt !== undefined ? { liveStartedAt } : {});
    const [home, away] = expected;
    expect(view(f.row('app-live-rally', {
      ...(eventId ? { eventId } : {}), homeScore: home, awayScore: away,
      ...(eventId && liveStartedAt === 0 ? { scoreOrientation: 'team-opponent' } : {}),
      outcome: 'ace', pointWinner: 'home', servingTeam: 'home', period: 'Set 1'
    }))).toMatchObject({ yourTeam: 'Away' });
  });
  it('uses a matching Classic clock start but not a lone period switch as the source of zero defaults', () => {
    Object.assign(f.data.game, { homeScore: 0, awayScore: 0, liveStatus: 'live', liveClockMs: 0, liveClockRunning: false });
    expect(view(f.row('start', { type: 'clock_start', homeScore: 0, awayScore: 0, period: 'Set 2', gameClockMs: 0 })))
      .toMatchObject({ set: 'Set 2', serve: 'Home', elapsed: 0 });
    expect(view(f.row('set', { type: 'period_change', period: 'Set 2' }))).toBeNull();
  });
  it.each(['period_change', 'clock_sync', 'clock_start', 'clock_pause', 'lineup', 'note', 'stat', 'score_update', 'undo'])(
    'does not let %s rebase cumulative scores between rallies', (type) => {
      Object.assign(f.data.game, { homeScore: 1, awayScore: 1, period: 'Set 2', servingTeam: 'away' });
      const before = f.row('before', { homeScore: 1, awayScore: 0, pointWinner: 'home', servingTeam: 'home',
        outcome: 'ace', sideOut: false, period: 'Set 1' });
      const middle = (homeScore: number, awayScore: number) => f.row('middle', {
        type, homeScore, awayScore, period: 'Set 2', createdAt: new Timestamp(8, 0)
      });
      const after = (homeScore: number, awayScore: number) => f.row('after', {
        homeScore, awayScore, pointWinner: 'away', servingTeam: 'away', outcome: 'away_point',
        sideOut: true, period: 'Set 2', createdAt: new Timestamp(9, 0)
      });
      expect(view(after(1, 1), middle(1, 0), before)).toMatchObject({ home: 1, away: 1, set: 'Set 2' });
      Object.assign(f.data.game, { homeScore: 0, awayScore: 2 });
      expect(view(after(0, 2), middle(0, 1), before)).toBeNull();
    }
  );

  it('does not seed an untouched game from an empty feed with contrary activity', () => {
    for (const opponentStats of [null, {}]) {
      f.data.game.opponentStats = opponentStats;
      expect(view()).toMatchObject({ home: 0, away: 0, plays: [] });
    }
    f.data.game.opponentStats = { p1: { ace: 3 } };
    expect(view()).toBeNull();
    delete f.data.game.opponentStats;
    f.data.game.liveClockPeriod = 'Set 2';
    expect(view()).toBeNull();
  });

  it.each([
    { opponentStats: { p1: { ace: 3 } } }, { scoreUpdatedAt: 5000 },
    { liveClockMs: 1234, liveClockRunning: false }
  ])('does not infer start-only defaults with contrary activity (%j)', (activity) => {
    Object.assign(f.data.game, { homeScore: 0, awayScore: 0, liveStatus: 'live', liveStartedAt: 1000, liveHasData: true,
      liveClockPeriod: 'Set 2' });
    expect(view()).toMatchObject({ home: 0, away: 0, set: 'Set 2', serve: 'Home' });
    Object.assign(f.data.game, activity);
    expect(view()).toBeNull();
  });

  it('refuses malformed or duplicate labels rather than coercing the raw config', () => {
    f.data.config.periods = ['First', { label: ' First ' }];
    expect(view()).toBeNull();
    f.data.config.periods = ['First', { label: 2 }];
    expect(view()).toBeNull();
  });
  it('never uses a score-update row to bypass a contradictory rally', () => {
    Object.assign(f.data.game, { homeScore: 2, awayScore: 0, period: 'Set 1', servingTeam: 'home' });
    expect(view(
      f.row('later', { type: 'score_update', createdAt: new Timestamp(8, 0), homeScore: 2, awayScore: 0 }),
      f.row('rally', { homeScore: 1, awayScore: 0, outcome: 'ace', pointWinner: 'home', servingTeam: 'home' })
    )).toBeNull();
  });
  it('matches 512 Classic three-rally sequences across venue sides, orders and starting servers', () => {
    const outcomes = ['ace', 'service_error', 'home_point', 'away_point'];
    for (const isHome of [true, false]) {
      for (const scoreOrientation of ['team-opponent', 'venue']) {
        for (const servingTeam of ['home', 'away']) {
          const stored = ({ homeScore, awayScore }: { homeScore: number; awayScore: number }) =>
            !isHome && scoreOrientation === 'venue'
              ? { homeScore: awayScore, awayScore: homeScore }
              : { homeScore, awayScore };
          for (const first of outcomes) for (const second of outcomes) for (const third of outcomes) {
            let state = { homeScore: 0, awayScore: 0, servingTeam, period: 'Set 1' };
            const rows = [f.row('start', { type: 'clock_start', ...stored(state), servingTeam, gameClockMs: 0 })];
            for (const [i, outcome] of [first, second, third].entries()) {
              const result = applyVolleyballServeOutcome({ ...state, period: i ? 'Set 2' : 'Set 1' }, outcome);
              const { pointWinner, sideOut, period } = result;
              rows.unshift(f.row('rally-' + i, {
                createdAt: new Timestamp(8 + i, 0), ...stored(result), servingTeam: result.servingTeam,
                ...(scoreOrientation === 'venue' ? { scoreOrientation } : {}),
                outcome, pointWinner, sideOut, period
              }));
              state = result;
            }
            Object.assign(f.data.game, { ...stored(state), isHome, scoreOrientation, period: state.period, servingTeam: state.servingTeam });
            expect(view(...rows), JSON.stringify({ isHome, scoreOrientation, servingTeam, first, second, third })).toMatchObject({
              home: isHome ? state.homeScore : state.awayScore, away: isHome ? state.awayScore : state.homeScore,
              set: 'Set 2', serve: (state.servingTeam === 'home') === isHome ? 'Home' : 'Away'
            });
          }
        }
      }
    }
  });
  it('uses the explicitly restored server after consecutive real Classic corrections', () => {
    Object.assign(f.data.game, { homeScore: 0, awayScore: 0, liveStatus: 'live' });
    const row = (id: string, second: number, fields: Record<string, unknown>) =>
      f.row(id, { createdAt: new Timestamp(second, 0), period: 'Set 1', ...fields });
    const start = row('start', 1, { type: 'clock_start', homeScore: 0, awayScore: 0, servingTeam: 'home', gameClockMs: 0 });
    const sideOut = row('side-out', 2, { homeScore: 0, awayScore: 1, servingTeam: 'away', pointWinner: 'away', sideOut: true, outcome: 'away_point' });
    const ace = row('ace', 3, { homeScore: 0, awayScore: 2, servingTeam: 'away', pointWinner: 'away', sideOut: false, outcome: 'ace' });
    const undo = { type: 'undo', sport: 'volleyball', homeScore: 0 };
    const firstUndo = row('undo-ace', 4, { ...undo, awayScore: 1, servingTeam: 'away' });
    const secondUndo = row('undo-side-out', 5, { ...undo, awayScore: 0, servingTeam: 'home' });
    expect(view(secondUndo, firstUndo, ace, sideOut, start)).toMatchObject({
      home: 0, away: 0, serve: 'Home', plays: [{ id: 'start' }, { id: 'side-out' }, { id: 'ace' }, { id: 'undo-ace' }, { id: 'undo-side-out' }]
    });
  });
  it.each([
    { homeScore: 2 }, { homeScore: 0 }, { homeScore: 3, awayScore: 1 },
    { gameClockMs: 1234 }, { period: 'Set 3' }, { servingTeam: 'away' },
    { liveResetEventId: 'other' }, { liveResetAt: new Timestamp(8, 1) },
    { liveStatsEpoch: 'id:other' }, { liveStatsVersion: 2 }, { period: null }
  ])('does not discard contradictory state on a matched reset marker (%j)', (fields) => {
    Object.assign(f.data.game, {
      homeScore: 0, awayScore: 0, liveResetEventId: 'reset', liveResetAt: new Timestamp(8, 0),
      liveStatus: 'scheduled', liveHasData: false, liveClockRunning: false, liveClockMs: 0, liveClockPeriod: 'Set 1'
    });
    const reset = (state: Record<string, unknown>) =>
      f.row('reset', { eventId: 'reset', type: 'reset', createdAt: new Timestamp(7, 0), ...state });
    const older = f.row('older', { createdAt: new Timestamp(6, 0), homeScore: 2, awayScore: 1 });
    expect(view(reset({}), older)).toMatchObject({ plays: [] });
    expect(view(reset({ homeScore: 0, awayScore: 0, gameClockMs: 0, period: 'Set 1' }), older))
      .toMatchObject({ plays: [] });
    expect(view(reset(fields), older)).toBeNull();
  });

  it('withdraws a confirmed reset when an unproved matching rally arrives', () => {
    Object.assign(f.data.game, {
      homeScore: 0, awayScore: 0, liveResetEventId: 'reset', liveResetAt: new Timestamp(8, 0),
      liveStatus: 'scheduled', liveHasData: false, liveClockRunning: false, liveClockMs: 0
    });
    const reset = f.row('reset', { type: 'reset', createdAt: new Timestamp(7, 0) });
    expect(view(reset)).toMatchObject({ plays: [] });
    expect(view(f.row('late', { homeScore: 0, awayScore: 0, createdAt: new Timestamp(7, 1), liveStatsEpoch: 'id:reset' }), reset)).toBeNull();
  });
});
