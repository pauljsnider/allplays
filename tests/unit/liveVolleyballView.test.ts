import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  it('distinguishes untouched empty from a one-sided score', () => {
    expect(view()).toMatchObject({ home: 0, away: 0, plays: [] });
    f.data.game.homeScore = 0;
    expect(view()).toBeNull();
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
