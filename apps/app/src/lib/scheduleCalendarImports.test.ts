import { deferred } from '../test/deferred';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAndParseCalendar as classicImport } from '@legacy/utils.js';
import { fetchAndParseCalendar } from './adapters/legacyScheduleHelpers';
import { createScheduleReadLifetime } from './scheduleReadGuard';
import { withCalendarImportSlot } from './scheduleService';

function calendar(uid: string) {
  return Response.json({ ok: true, icsText: [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20270101T000000Z',
    'SUMMARY:Fixture', 'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n') });
}

vi.mock('@legacy/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));

const url = 'https://calendar.example.test/schedule.ics';

describe('Schedule import ownership', () => {
  beforeEach(() => {
    vi.stubGlobal('__ALLPLAYS_CONFIG__', {
      calendarFetchFunctionUrl: 'https://app.example.test/fetchCalendarIcs',
      calendarProxyUrlTemplates: ['https://proxy.example.test/?url={url}']
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['headers', 'body'] as const)('retries the same feed while the old %s is held', async hold => {
    const a = createScheduleReadLifetime();
    const b = createScheduleReadLifetime();
    const held = deferred<Response>();
    const cancel = vi.fn(() => Promise.reject(new Error('synthetic cleanup failure')));
    const pull = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel, pull }, { highWaterMark: 0 });
    const response = new Response(body, { headers: { 'content-type': 'application/json' } });
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => hold === 'headers' ? held.promise : Promise.resolve(response))
      .mockImplementationOnce(async () => calendar('retry'))
      .mockImplementationOnce(async () => calendar('classic'));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const request = (guard: typeof a.guard) =>
      withCalendarImportSlot(() => fetchAndParseCalendar(url, { guard }), guard);

    const old = request(a.guard);
    const joined = request(a.guard);
    const stopped = Promise.allSettled([old, joined]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    if (hold === 'body') await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce());
    a.retire();
    expect(await stopped).toEqual(Array.from({ length: 2 }, () => ({
      status: 'rejected', reason: a.guard.signal.reason
    })));
    const retry = request(b.guard);
    await expect(retry).resolves.toMatchObject([{ uid: 'retry' }]);
    const classic = classicImport(url);
    expect(classicImport(url.replace('https:', 'webcal:'))).toBe(classic);
    await expect(classic).resolves.toMatchObject([{ uid: 'classic' }]);
    if (hold === 'headers') held.resolve(response);
    await vi.waitFor(() => {
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
    });
    expect(pull).toHaveBeenCalledTimes(hold === 'headers' ? 0 : 1);
    expect(warn).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [requestUrl, init] = fetchMock.mock.calls[1];
    expect(String(requestUrl)).toBe(`https://app.example.test/fetchCalendarIcs?url=${encodeURIComponent(url)}`);
    expect(init).toEqual({
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: {}, signal: expect.any(AbortSignal)
    });
  });

  it('releases waiting and just-granted Schedule slots without dispatching retired jobs', async () => {
    const holds = Array.from({ length: 50 }, () => deferred<void>());
    const active = holds.map(hold => withCalendarImportSlot(() => hold.promise));
    const waiting = createScheduleReadLifetime();
    const granted = createScheduleReadLifetime();
    const stale = vi.fn();
    const waitingResult = withCalendarImportSlot(stale, waiting.guard);
    const grantedResult = withCalendarImportSlot(stale, granted.guard);
    const retry = vi.fn(async () => 'retry');
    const next = withCalendarImportSlot(retry);
    expect(retry).not.toHaveBeenCalled();
    waiting.retire();
    await expect(waitingResult).rejects.toBe(waiting.guard.signal.reason);
    holds[0].resolve();
    queueMicrotask(granted.retire);
    await Promise.resolve();
    await expect(grantedResult).rejects.toBe(granted.guard.signal.reason);
    await expect(next).resolves.toBe('retry');
    expect(stale).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledOnce();
    holds.forEach(hold => hold.resolve());
    await Promise.all(active);
  });
});
