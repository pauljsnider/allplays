import { expect, it, vi } from 'vitest';
import { occurrenceMatches } from './checkedPracticeAttendance';
vi.mock('@legacy/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));

it('retains a historical original occurrence and rejects exclusions and invalid local dates', async () => {
  const start = new Date(2024, 1, 29, 18);
  const master = { date: start, recurrence: { freq: 'daily', count: 2 }, exDates: ['2024-02-29'] };
  const check = () => {};
  expect(await occurrenceMatches(master, 'master__segment', '2024-02-29', check)).toBe(false);
  expect(await occurrenceMatches(master, 'master__segment', '2024-03-01', check)).toBe(true);
  expect(await occurrenceMatches(master, 'master__segment', '2024-03-02', check)).toBe(false);
  expect(await occurrenceMatches(master, 'master__segment', '2024-02-30', check)).toBe(false);
});

it('uses the UTC-day buckets of the display reader across the spring clock change', async () => {
  // Use absolute instants and run this spec under Chicago TZ for the evening wall-time boundary.
  const start = new Date('2024-03-08T18:30:00-06:00');
  const master = { date: start, recurrence: { freq: 'daily', interval: 2, until: '2024-03-15' } };
  const dates = ['2024-03-08', '2024-03-09', '2024-03-10', '2024-03-11', '2024-03-12', '2024-03-13', '2024-03-14', '2024-03-15'];
  const { expandSchedulePracticeOccurrences } = await import('./scheduleService');
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2024-03-08T17:00:00Z'));
    const expected = expandSchedulePracticeOccurrences({
      ...master, type: 'practice', id: 'master__segment', isSeriesMaster: true
    } as Parameters<typeof expandSchedulePracticeOccurrences>[0]).map(row => row.instanceDate);
    vi.setSystemTime(new Date('2026-10-01T12:00:00Z'));
    const observed = [];
    for (const key of dates) if (await occurrenceMatches(master, 'master__segment', key, () => {})) observed.push(key);
    expect(observed).toEqual(expected);
  } finally {
    vi.useRealTimers();
  }
});
