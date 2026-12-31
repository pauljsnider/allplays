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

  it('keeps the 50+50 lower limit, sheds a queued attempt and preserves FIFO and modes', async () => {
    const active = Array.from({ length: 50 }, () => deferred<Response>());
    const calls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(request => {
      const parsed = new URL(String(request));
      const target = parsed.searchParams.get('url')!;
      const id = new URL(target).pathname;
      calls.push(id + (parsed.searchParams.has('forceRefresh') ? ':force' : ''));
      const match = /^\/active-(\d+)/.exec(id);
      return match ? active[Number(match[1])].promise : Promise.resolve(calendar(id));
    });
    vi.stubGlobal('fetch', fetchMock);
    const occupying = active.map((_, index) => classicImport(`https://calendar.example.test/active-${index}`));
    const retired = createScheduleReadLifetime();
    const current = createScheduleReadLifetime();
    const old = fetchAndParseCalendar(url, { guard: retired.guard });
    const waiting = Array.from({ length: 49 }, (_, index) =>
      classicImport(`https://calendar.example.test/pending-${index}`));
    expect(classicImport('webcal://calendar.example.test/pending-0')).toBe(waiting[0]);
    await expect(fetchAndParseCalendar(url, { guard: current.guard })).rejects.toMatchObject({ code: 'CALENDAR_IMPORT_QUEUE_FULL' });
    retired.retire();
    await expect(old).rejects.toBe(retired.guard.signal.reason);
    const retry = fetchAndParseCalendar(url, { guard: current.guard, forceRefresh: true });
    await expect(fetchAndParseCalendar(url, { guard: current.guard })).rejects.toMatchObject({ code: 'CALENDAR_IMPORT_QUEUE_FULL' });
    await vi.waitFor(() => expect(calls).toHaveLength(50));
    active.forEach(hold => hold.resolve(calendar('active')));
    await Promise.all([...occupying, ...waiting]);
    await expect(retry).resolves.toMatchObject([{ uid: '/schedule.ics' }]);
    expect(calls.slice(50)).toEqual([
      ...Array.from({ length: 49 }, (_, index) => `/pending-${index}`),
      '/schedule.ics:force'
    ]);
  });

  it.each(['initialization', 'token'] as const)('suppresses late App Check %s failure without function or proxy dispatch', async phase => {
    const { guard, retire } = createScheduleReadLifetime();
    const held = deferred<void>();
    const getter = vi.fn(() => phase === 'token' ? held.promise : Promise.resolve());
    vi.stubGlobal('__allplaysPrimaryFirebaseOptions', { projectId: 'synthetic-project' });
    const initialize = vi.fn(held.promise.then.bind(held.promise));
    vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', phase === 'initialization' ? { then: initialize } : undefined);
    vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', getter);
    vi.stubGlobal('__ALLPLAYS_CONFIG__', {
      calendarFetchFunctionUrl: 'https://us-central1-synthetic-project.cloudfunctions.net/fetchCalendarIcs',
      calendarProxyUrlTemplates: ['https://proxy.example.test/?url={url}']
    });
    const fetchMock = vi.fn(async () => calendar('new'));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const status = vi.fn();
    globalThis.addEventListener('allplays:app-check-status', status);
    try {
      const old = withCalendarImportSlot(() => fetchAndParseCalendar(url, { guard }), guard);
      if (phase === 'token') await vi.waitFor(() => expect(getter).toHaveBeenCalledOnce());
      else await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce());
      retire();
      await expect(old).rejects.toBe(guard.signal.reason);
      held.reject(new Error('late provider failure'));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(warn).not.toHaveBeenCalled();
      expect(status).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(getter).toHaveBeenCalledTimes(phase === 'token' ? 1 : 0);
    } finally {
      globalThis.removeEventListener('allplays:app-check-status', status);
    }
  });

  it('retains proxy recovery and policy errors without starting a proxy for retired text', async () => {
    const { guard, retire } = createScheduleReadLifetime();
    const held = deferred<string>();
    const text = vi.fn(() => held.promise);
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce({ ok: true, headers: new Headers({ 'content-type': 'application/json' }), text } as unknown as Response)
      .mockRejectedValueOnce(new Error('current function transport failure'))
      .mockResolvedValueOnce(new Response('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:proxy\nDTSTART:20270101T000000Z\nSUMMARY:Proxy fixture\nEND:VEVENT\nEND:VCALENDAR', {
        headers: { 'content-type': 'text/calendar' }
      }))
      .mockResolvedValueOnce(Response.json({}, { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const old = fetchAndParseCalendar(url, { guard });
    await vi.waitFor(() => expect(text).toHaveBeenCalledOnce());
    retire();
    await expect(old).rejects.toBe(guard.signal.reason);
    held.resolve('unparseable stale data');
    const current = createScheduleReadLifetime().guard;
    await expect(fetchAndParseCalendar(url, { guard: current })).resolves.toMatchObject([{ uid: 'proxy' }]);
    await expect(fetchAndParseCalendar(url, { guard: current })).rejects.toMatchObject({ code: 'CALENDAR_FUNCTION_REJECTED' });
    expect(warn).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[2][0]).toBe(`https://proxy.example.test/?url=${encodeURIComponent(url)}`);
  });

  it.each([
    { source: 'function', case: 'status', status: 403, headers: {}, code: 'CALENDAR_FUNCTION_REJECTED' },
    { source: 'function', case: 'type', status: 502, headers: { 'content-type': 'text/html' }, code: 'CALENDAR_CONTENT_TYPE' },
    { source: 'function', case: 'size', status: 200, headers: { 'content-length': '99999999' }, code: 'CALENDAR_RESPONSE_LIMIT' },
    { source: 'proxy', case: 'status', status: 502, headers: {}, code: undefined },
    { source: 'proxy', case: 'type', status: 200, headers: { 'content-type': 'text/html' }, code: 'CALENDAR_CONTENT_TYPE' },
    { source: 'proxy', case: 'size', status: 200, headers: { 'content-length': '99999999' }, code: 'CALENDAR_RESPONSE_LIMIT' }
  ])('cancels unread $source bodies on $case rejection without blocking a retry', async ({ source, case: validation, status, headers, code }) => {
    const cleanup = deferred<void>();
    const cancel = vi.fn(() => cleanup.promise);
    const pull = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel, pull }, { highWaterMark: 0 });
    const response = new Response(body, { status, statusText: 'Fixture', headers: new Headers(headers as Record<string, string>) });
    const firstFailure = new Error('Function unavailable');
    const proxyUrl = `https://proxy.example.test/?url=${encodeURIComponent(url)}`;
    const proxySuccess = new Response('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:proxy\nDTSTART:20270101T000000Z\nSUMMARY:Fixture\nEND:VEVENT\nEND:VCALENDAR');
    const fetchMock = vi.fn<typeof fetch>();
    if (source === 'proxy') fetchMock.mockRejectedValueOnce(firstFailure);
    fetchMock.mockResolvedValueOnce(response);
    const usesFallback = source === 'function' && validation !== 'status';
    if (usesFallback) {
      fetchMock.mockImplementationOnce(async () => {
        expect(cancel).toHaveBeenCalledOnce();
        return proxySuccess;
      });
    }
    fetchMock.mockImplementationOnce(async () => calendar('retry'));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const request = (guard: ReturnType<typeof createScheduleReadLifetime>['guard']) =>
      withCalendarImportSlot(() => fetchAndParseCalendar(url, { guard }), guard);
    const old = createScheduleReadLifetime();

    try {
      const result = request(old.guard);
      if (usesFallback) {
        await expect(result).resolves.toMatchObject([{ uid: 'proxy' }]);
        expect(warn).toHaveBeenCalledWith('Function calendar fetch failed:', expect.objectContaining({ code }));
      } else if (code) {
        await expect(result).rejects.toMatchObject({ code });
      } else {
        await expect(result).rejects.toThrow('All configured proxy attempts failed.');
        expect(warn).toHaveBeenCalledWith('Configured calendar proxy attempt failed:', expect.objectContaining({
          message: 'Proxy fetch failed: 502 Fixture'
        }));
      }
      if (usesFallback || source === 'proxy') expect(fetchMock.mock.calls[1][0]).toBe(proxyUrl);
      if (source === 'function' && validation === 'status') expect(warn).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledOnce();
      expect(pull).not.toHaveBeenCalled();
      expect(body.locked).toBe(false);

      old.retire();
      await expect(request(createScheduleReadLifetime().guard)).resolves.toMatchObject([{ uid: 'retry' }]);
      expect(fetchMock).toHaveBeenCalledTimes(usesFallback || source === 'proxy' ? 3 : 2);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      // Cleanup may itself reject; it must not replace the validation error.
      if (cancel.mock.calls.length) cleanup.reject(new Error('cleanup rejected'));
    }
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
