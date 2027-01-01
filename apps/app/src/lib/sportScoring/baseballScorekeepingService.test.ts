import { describe, expect, it } from 'vitest';
import { evaluateBaseballSituation } from "./baseballScorekeepingService";

describe('confirmed Standard situation', () => {
  const state = { inning: 8, half: 'top', balls: 2, strikes: 1, outs: 2,
    bases: { first: true, second: false, third: true } };
  const row = (id: string, nanoseconds: number, data: Record<string, unknown>) =>
    ({ id, time: { seconds: 10, nanoseconds }, data });
  const play = row('a', 1000, { type: 'baseball', period: 'T8', baseballState: state });
  it('shows only complete matching evidence, never a default or an older play behind a half change', () => {
    expect(evaluateBaseballSituation({ period: 'T1' }, [], []).kind).toBe('unavailable');
    expect(evaluateBaseballSituation({ period: 'T8' }, [play], [])).toMatchObject({ kind: 'confirmed', state });
    expect(evaluateBaseballSituation({ period: 'B9' }, [play], []).kind).toBe('unavailable');
    const shift = row('b', 2000, { type: 'period_change', period: 'B9' });
    expect(evaluateBaseballSituation({ period: 'T8' }, [shift, play], []).kind).toBe('unavailable');
    const score = row('c', 3000, { type: 'score_update', period: 'H1' });
    expect(evaluateBaseballSituation({ period: 'T8' }, [score, play], []).kind).toBe('confirmed');
  });
  it('converges on the first play across neutral feed gaps, repeats and delivery orders', () => {
    const game = { period: 'T8' };
    const expected = evaluateBaseballSituation(game, [play], []);
    for (let size = 0; size <= 37; size++) {
      for (const types of [['clock_sync'], ['score_update'], ['clock_pause', 'score_update']]) {
        const neutral = Array.from({ length: size }, (_, i) =>
          row(String(i), i, { type: types[i % types.length], period: 'H1' }));
        for (const position of [0, Math.floor(size / 2), size]) {
          const deliveries = [...neutral];
          deliveries.splice(position, 0, play, play);
          const seen = new Map<string, typeof play>();
          for (const event of deliveries) {
            seen.set(event.id, event);
            const head = [...seen.values()].sort((a, b) => b.time.nanoseconds - a.time.nanoseconds).slice(0, 20);
            const result = evaluateBaseballSituation(game, head, []);
            if (seen.has(play.id)) expect(result).toEqual(expected);
            else expect(result.kind).toBe('unavailable');
          }
        }
      }
    }
  });
  it('keeps intervening play across matching ack, but not an unknown boundary or conflicting half', () => {
    const marker = row('reset', 500, { type: 'reset', eventId: 'reset' });
    expect(evaluateBaseballSituation({ period: 'T8' }, [play, marker], [marker]).kind).toBe('unknown-epoch');
    const ack = { period: 'T8', liveResetEventId: 'reset', liveResetAt: { seconds: 10, nanoseconds: 3000 } };
    expect(evaluateBaseballSituation(ack, [play, marker], [marker])).toMatchObject({ kind: 'confirmed', epoch: 'id:reset' });
    expect(evaluateBaseballSituation({ ...ack, period: 'T1' }, [play, marker], [marker]).kind).toBe('unavailable');
  });
  it.each([{ inning: '8' }, { outs: 3 }, { bases: { first: true, third: true } },
    { bases: { first: true, second: 'false', third: true } }, { half: 'Top' }])('rejects malformed newest state %j', patch => {
    const undo = row('b', 1000, { type: 'undo', baseballState: { ...state, ...patch } });
    expect(evaluateBaseballSituation({ period: 'T8' }, [undo, play], []).kind).toBe('unavailable');
  });
});

it('uses exact sub-millisecond reset time rather than a rounded millisecond', () => {
  const game = { period: 'B9', liveResetAt: { seconds: 50, nanoseconds: 5000 } };
  const timestamp = (nanoseconds: number) => ({ seconds: 50, nanoseconds });
  const row = {
    id: 'later',
    time: timestamp(6000),
    data: { type: 'baseball', period: 'B9', baseballState: {
      inning: 9, half: 'bottom', balls: 0, strikes: 0, outs: 0,
      bases: { first: false, second: false, third: false }
    } }
  };
  expect(evaluateBaseballSituation(game, [{ ...row, time: timestamp(5000) }], []).kind).toBe('unavailable');
  expect(evaluateBaseballSituation(game, [row], []).kind).toBe('confirmed');
  expect(evaluateBaseballSituation({ ...game, period: 'H1' }, [row], []).kind).toBe('unavailable');
  expect(evaluateBaseballSituation({ ...game, liveResetEventId: 'missing' }, [row], []).kind).toBe('unknown-epoch');
});
