import { expect, it, vi } from 'vitest';
import { instant } from './adapters/checkedPracticeWire';
import { decision, type Attempt, type Observation } from './checkedPracticeSave';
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

const tick = (fraction: string) => instant('2024-01-01T00:00:00' + fraction + 'Z');
const v = tick(''), a = tick('.000000001'), after = tick('.000000002');
const attempt: Attempt = { target: { project: 'demo', teamId: 't', eventId: 'e', sessionId: 's' },
  keys: ['e', 's'], baseline: 'baseline', intent: 'intent', membership: 'members', link: 'link', version: v,
  settlement: { kind: 'unknown' } };
const found: Observation = { time: after, version: v, raw: 'baseline', link: 'link', membership: 'members' };

it('normalizes bare seconds but distinguishes nanosecond-separated preconditions', () => {
  expect(v).toBe(tick('.000'));
  expect(v < a && a < after).toBe(true);
  expect(() => tick('.0000000001')).toThrow();
});

it.each([
  ['still executable with selection drift', { link: 'different' }, 'unresolved'],
  ['still executable with membership drift', { membership: 'different' }, 'unresolved'],
  ['contradictory at the dispatch version', { raw: 'intent' }, 'unresolved'],
  ['packet-only update', { version: after }, 'unresolved'],
  ['matching advanced version', { version: after, raw: 'intent' }, 'saved'],
  ['newer independent edit', { version: after, raw: 'other' }, 'conflict'],
  ['matching advanced version with link drift', { version: a, raw: 'intent', link: 'different' }, 'conflict'],
  ['missing at the dispatch time', { version: undefined, time: v }, 'unresolved'],
  ['timed exact missing after dispatch', { version: undefined }, 'conflict']
] satisfies [string, Partial<Observation>, string][])('reconciles %s', (_label, changes, status) => {
  const observation = { ...found, ...changes };
  expect(decision(attempt, observation, observation)).toBe(status);
});

it('requires both read times and never attributes a matching edit to a rejected write', () => {
  const ack: Attempt = { ...attempt, settlement: { kind: 'acknowledged', version: a } };
  const rejected: Attempt = { ...attempt, settlement: { kind: 'rejected' } };
  const matching = { ...found, version: a, raw: 'intent' };
  expect(decision(ack, { ...matching, time: v }, matching)).toBe('unresolved');
  expect(decision(ack, found, found)).toBe('unresolved');
  expect(decision(ack, { ...found, version: a }, { ...found, version: a })).toBe('unresolved');
  expect(decision(ack, { ...found, version: after }, { ...found, version: after })).toBe('conflict');
  expect(decision(ack, matching, matching)).toBe('saved');
  expect(decision(rejected, matching, matching)).toBe('conflict');
  expect(decision(rejected, found, found)).toBe('retryable');
});
