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
