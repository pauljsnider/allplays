import { describe, expect, it } from 'vitest';
import { countPlayerEventsSinceJoined, countTrackedStatRows, formatPlayerEventsDetail, formatPlayerReportsDetail, toJoinDate } from './playerOverviewCounts';

const event = (iso: string) => ({ date: new Date(iso) });

describe('player overview counts', () => {
  it('does not credit a brand-new player with the team event history (#5421)', () => {
    const events = [event('2026-11-01T18:00:00'), event('2026-11-20T18:00:00'), event('2026-11-28T18:00:00'), event('2026-12-05T18:00:00')];
    expect(countPlayerEventsSinceJoined(events, new Date('2026-11-28T09:00:00'))).toEqual({ count: 2, sinceJoined: true });
    expect(formatPlayerEventsDetail(events, new Date('2026-11-28T09:00:00'))).toBe('2 since joining');
  });

  it('keeps counting every event when the join date is unknown', () => {
    const events = [event('2026-11-01T18:00:00'), event('2026-11-20T18:00:00')];
    expect(formatPlayerEventsDetail(events, undefined)).toBe('2 total');
  });

  it('reads Firestore timestamp shapes as the join date', () => {
    const date = new Date('2026-11-28T09:00:00Z');
    expect(toJoinDate({ toDate: () => date })?.getTime()).toBe(date.getTime());
    expect(toJoinDate({ seconds: date.getTime() / 1000 })?.getTime()).toBe(date.getTime());
    expect(toJoinDate('not a date')).toBeNull();
  });

  it('counts only games with tracked stats or playing time (#5387)', () => {
    const untracked = [{ stats: { pts: 0, shots: 0 } }, { stats: {} }];
    expect(countTrackedStatRows(untracked)).toBe(0);
    expect(formatPlayerReportsDetail(untracked)).toBe('No tracked games yet');
    expect(formatPlayerReportsDetail([...untracked, { stats: { pts: 4 } }, { stats: {}, timeMs: 60000 }, { stats: {}, participated: true }])).toBe('3 recent games');
    expect(formatPlayerReportsDetail([{ stats: { pts: 2 } }])).toBe('1 recent game');
  });
});
