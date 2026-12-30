import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { ParentScheduleEvent } from '../../lib/scheduleLogic';
import type { AuthState } from '../../lib/types';
import { ScheduleGameHubSection } from './ScheduleGameHubSection';

const bridge = vi.hoisted(() => ({ native: vi.fn(() => false), share: vi.fn() }));
vi.mock('@capacitor/core', async (original) => {
  const actual = await original<typeof import('@capacitor/core')>();
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: bridge.native, isPluginAvailable: () => true } };
});
vi.mock('@capacitor/share', () => ({ Share: { share: bridge.share } }));
vi.mock('../../../../../js/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));

const event: ParentScheduleEvent = {
  eventKey: 'game-a:child-a', id: 'game-a', teamId: 'team-a', childId: 'child-a', childName: 'Player A',
  teamName: 'North', opponent: 'South', type: 'game', date: new Date(2026, 5, 4, 18),
  location: 'Court', isDbGame: true, isCancelled: false, assignments: [], openAssignmentCount: 0
};
const live = { ...event, status: 'scheduled', liveStatus: 'live', rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' } };
const replay = { ...event, status: 'completed', liveStatus: 'completed', rawReplayLifecycle: { type: 'game', status: 'completed', liveStatus: 'completed' } };
const practice = { ...event, type: 'practice' as const, title: 'Footwork', notes: 'Élan 🥎'.repeat(30) };
const report = 'Share match report';
const props = {
  requestedPanel: null, onPanelChange: vi.fn(), onScoreUpdated: vi.fn(), onLiveClockUpdated: vi.fn(),
  onWrapupCompleted: vi.fn(), onStatsheetImported: vi.fn(), onGameCancelled: vi.fn(),
  onPracticeOccurrenceCancelled: vi.fn(), onGamePlanPublished: vi.fn(), onReplayVideoUpdated: vi.fn(), onEventRefresh: vi.fn()
};
function tree(row: ParentScheduleEvent = event, uid: string | null = 'user-a', extra: Partial<ComponentProps<typeof ScheduleGameHubSection>> = {}) {
  const auth = { user: uid ? { uid } : null, roles: [] } as unknown as AuthState;
  return <MemoryRouter><ScheduleGameHubSection {...props} event={row} auth={auth} childEvents={[row]} shareRowsCurrent={Boolean(uid)} {...extra} /></MemoryRouter>;
}
const tap = (name = report) => fireEvent.click(screen.getByRole('button', { name }));
const status = () => document.querySelector('[aria-live="polite"]');
const endpoints = (share?: ReturnType<typeof vi.fn>, writeText?: ReturnType<typeof vi.fn>) => {
  vi.spyOn(globalThis, 'navigator', 'get').mockReturnValue({ share, clipboard: writeText ? { writeText } : undefined } as unknown as Navigator);
};
function hold() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(event.date);
  bridge.native.mockReturnValue(false);
  bridge.share.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'execCommand');
});

it('does not copy or replace a newer result when an older live share rejects', async () => {
  const old = hold();
  const write = vi.fn();
  const share = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(undefined);
  endpoints(share, write);
  render(tree(live));
  tap('Share live game');
  await act(async () => { tap(); });
  expect(screen.getByText('Match report share sheet opened.')).toBeVisible();
  await act(async () => old.reject(new Error('offline')));
  expect(write).not.toHaveBeenCalled();
  expect(status()).toHaveTextContent('Match report share sheet opened.');
});

it.each(['before', 'after'])('never starts fallback after an old write rejects %s the new result', async (order) => {
  const old = hold();
  const current = hold();
  const write = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const inserted = vi.spyOn(document.body, 'appendChild');
  const copy = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: copy });
  endpoints(undefined, write);
  render(tree(replay));
  tap();
  tap('Share replay');
  expect(write).toHaveBeenCalledTimes(2);
  if (order === 'after') await act(async () => current.resolve());
  await act(async () => old.reject(new Error('denied')));
  expect(inserted.mock.calls.some(([node]) => (node as Element).tagName === 'TEXTAREA')).toBe(false);
  expect(copy).not.toHaveBeenCalled();
  if (order === 'before') {
    expect(status()).toBeEmptyDOMElement();
    await act(async () => current.resolve());
  }
  expect(status()).toHaveTextContent('Replay link copied.');
});

it.each(['uid', 'team', 'event', 'child', 'destinations', 'sign-out', 'unmount'] as const)(
  'permanently retires an old share across %s and back',
  async (scope) => {
    const old = hold();
    const share = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(undefined);
    const write = vi.fn();
    endpoints(share, write);
    let view = render(tree(live));
    tap();
    if (scope === 'unmount') {
      view.unmount();
      await act(async () => old.reject(new Error('offline')));
      view = render(tree(live));
    } else {
      const changes = { team: { teamId: 'team-b' }, event: { id: 'game-b' }, child: { childId: 'child-b' } };
      const row = scope === 'destinations' ? replay : { ...live, ...(scope in changes ? changes[scope as keyof typeof changes] : {}) };
      view.rerender(tree(row, scope === 'uid' ? 'user-b' : scope === 'sign-out' ? null : 'user-a'));
      view.rerender(tree(live));
      await act(async () => old.reject(new Error('offline')));
    }
    expect(write).not.toHaveBeenCalled();
    expect(status()).toBeEmptyDOMElement();
    await act(async () => { tap(); });
    expect(status()).toHaveTextContent('Match report share sheet opened.');
  }
);

const practiceWithPacket = { ...practice, practiceHomePacketSummary: '2 drills', arrivalTime: new Date(2026, 5, 4, 17, 30) };
const payloadCases: [ParentScheduleEvent, string, string, string, string?][] = [
  [event, report, 'North vs. South match report', 'North vs. South match report · Thu, Jun 4 6:00 PM · Court',
    'https://share.allplays.ai/report?teamId=team-a&gameId=game-a'],
  [live, 'Share live game', 'North vs. South live', 'North vs. South live · Thu, Jun 4 6:00 PM · Court',
    'https://share.allplays.ai/watch?teamId=team-a&gameId=game-a&overlay=true'],
  [replay, 'Share replay', 'North vs. South replay', 'North vs. South replay · Thu, Jun 4 6:00 PM · Court',
    'https://share.allplays.ai/watch?teamId=team-a&gameId=game-a&replay=true&overlay=true'],
  [practiceWithPacket, 'Share practice', 'North Footwork', `North Footwork · Thu, Jun 4 6:00 PM · Court · Arrive 5:30 PM · Packet: 2 drills · ${'Élan 🥎'.repeat(30)}`],
  [{ ...practice, location: '', notes: '' }, 'Share practice', 'North Footwork', 'North Footwork · Thu, Jun 4 6:00 PM · Location TBD']
];

it.each(payloadCases)('preserves the exact payload for %s / %s', async (row, button, title, details, url) => {
  const text = url ? `${details}\n${url}` : details;
  const payload = { title, text, ...(url ? { url } : {}) };
  const share = vi.fn();
  const write = vi.fn();
  endpoints(share, write);
  render(tree(row));
  await act(async () => { tap(button); });
  expect(share.mock.calls).toEqual([[payload]]);
  bridge.native.mockReturnValue(true);
  await act(async () => { tap(button); });
  expect(bridge.share.mock.calls).toEqual([[{ ...payload, dialogTitle: title }]]);
  bridge.native.mockReturnValue(false);
  endpoints(undefined, write);
  await act(async () => { tap(button); });
  expect(write.mock.calls).toEqual([[text]]);
  expect(status()).toHaveTextContent(url ? 'link copied.' : 'Practice details copied.');
});

it.each([
  [live, report, 'Share live game', 'Live game'],
  [replay, 'Share replay', report, 'Match report'],
  [practice, 'Share practice', 'Share practice', 'Practice']
] as const)('keeps same- or cross-button retry current (%s)', async (row, first, second, label) => {
  const old = hold();
  const newer = hold();
  const web = vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise)
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  endpoints(web, vi.fn().mockRejectedValue(new Error('denied')));
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
  render(tree(row));
  const region = status();
  await act(async () => { tap(first); });
  expect(region).toHaveTextContent('share sheet opened.');
  tap(first);
  expect(region).toBeEmptyDOMElement();
  tap(second);
  await act(async () => old.resolve());
  expect(region).toBeEmptyDOMElement();
  await act(async () => newer.reject(new DOMException('', 'AbortError')));
  expect(region).toBeEmptyDOMElement();
  await act(async () => { tap(second); });
  expect(region).toHaveTextContent(`Unable to share ${label.toLowerCase()} from this device.`);
  await act(async () => { tap(second); });
  expect(status()).toBe(region);
  expect(region).toHaveTextContent(`${label} share sheet opened.`);
});

it.each(['location', 'notes', 'packet', 'cancel'] as const)('clears feedback and retires a pending copy when %s changes', async (change) => {
  const row = change === 'location' || change === 'cancel' ? live : practice;
  const button = change === 'location' || change === 'cancel' ? 'Share live game' : 'Share practice';
  const patched = { ...row, ...(change === 'location' ? { location: 'New court' }
    : change === 'notes' ? { notes: 'New notes' } : change === 'packet' ? { practiceHomePacketSummary: 'New packet' }
      : { isCancelled: true, status: 'cancelled', rawReplayLifecycle: { type: 'game', status: 'cancelled', liveStatus: 'live' } }) };
  const old = hold();
  const write = vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(old.promise).mockResolvedValue(undefined);
  endpoints(undefined, write);
  const view = render(tree(row));
  await act(async () => { tap(button); });
  expect(status()).toHaveTextContent('copied.');
  view.rerender(tree(patched));
  expect(status()).toBeEmptyDOMElement();
  view.rerender(tree(row));
  tap(button);
  view.rerender(tree(patched));
  await act(async () => old.resolve());
  expect(status()).toBeEmptyDOMElement();
  await act(async () => { tap(change === 'cancel' ? report : button); });
  expect(write.mock.lastCall?.[0]).toContain(
    { location: 'New court', notes: 'New notes', packet: 'Packet: New packet', cancel: '/report?' }[change]
  );
});

it('keeps pending and completed feedback across equivalent payloads and unrelated score, RSVP or panel renders', async () => {
  const old = hold();
  endpoints(vi.fn().mockReturnValueOnce(old.promise));
  const view = render(tree(event));
  tap();
  const updated: ParentScheduleEvent = { ...event, homeScore: 3, myRsvp: 'going' };
  view.rerender(tree(updated));
  await act(async () => old.resolve());
  expect(status()).toHaveTextContent('Match report share sheet opened.');
  view.rerender(tree({ ...updated }, 'user-a', { requestedPanel: 'report' }));
  expect(status()).toHaveTextContent('Match report share sheet opened.');
});

it('ignores a late native rejection after newer success', async () => {
  const old = hold();
  bridge.native.mockReturnValue(true);
  bridge.share.mockReturnValueOnce(old.promise);
  const share = vi.fn();
  const write = vi.fn();
  endpoints(share, write);
  render(tree(replay));
  tap('Share replay');
  await act(async () => { tap(); });
  await act(async () => old.reject(new Error('Share canceled')));
  expect(status()).toHaveTextContent('Match report share sheet opened.');
  expect(share).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});
