// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AuthState } from '../lib/types';
import { getStandardTrackerSessionKey } from '../lib/standardTrackerSession';
import { StandardTracker } from './StandardTracker';

type Row = Record<string, unknown>;
const fixture = vi.hoisted(() => {
  const gamePath = 'teams/team/games/game';
  const docs = new Map<string, Row>();
  const doc = (_db: unknown, ...parts: string[]) => parts.join('/');
  function descendants(path: string) {
    const prefix = path + '/';
    return [...docs.keys()].filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'));
  }
  function merge(before: Row, patch: Row): Row {
    return Object.fromEntries([...Object.entries(before), ...Object.entries(patch).map(([key, value]) => {
      if (value && typeof value === 'object') {
        if ('increment' in value) return [key, Number(before[key] ?? 0) + Number(value.increment)];
        return [key, merge((before[key] ?? {}) as Row, value as Row)];
      }
      return [key, value];
    })]);
  }
  async function setDoc(path: string, patch: Row, options?: { merge?: boolean }) {
    docs.set(path, options?.merge ? merge(docs.get(path) ?? {}, patch) : structuredClone(patch));
  }
  const get = (path: string) => ({
    id: path.slice(path.lastIndexOf('/') + 1), data: () => structuredClone(docs.get(path)), exists: () => docs.has(path)
  });
  return { gamePath, docs, descendants, doc, setDoc, get, rejectOpponentRead: false };
});

vi.mock('../lib/authService', () => ({ capturePacketSession: vi.fn(), assertPacketSession: vi.fn() }));
vi.mock('../lib/gameWrapupService', () => ({}));
vi.mock('../components/AvatarImage', () => ({ AvatarImage: () => null }));
vi.mock('../lib/adapters/legacyScheduleDb', () => ({
  db: {}, collection: fixture.doc, getDocs: async (path: string) => ({ docs: fixture.descendants(path).map(fixture.get) }),
  getGame: async () => {
    if (fixture.rejectOpponentRead) throw new Error('Opponent read failed');
    return fixture.get(fixture.gamePath).data();
  },
  getPlayers: async (id: string) => id === 'team'
    ? [{ id: 'home', name: 'Home fixture' }, { id: 'second', name: 'Second fixture' }]
    : [{ id: 'rival', name: 'Rival fixture' }]
}));
vi.mock('../lib/adapters/legacyStatTrackingDb', () => ({
  db: {}, doc: fixture.doc, setDoc: fixture.setDoc, deleteDoc: async (path: string) => fixture.docs.delete(path),
  increment: (increment: number) => ({ increment }),
  countStatEvents: async () => fixture.descendants(fixture.gamePath + '/events').length,
  splitPlayerStatsByVisibility: (_: unknown, stats: Row) => ({ publicStats: stats, privateStats: {} }),
  runTransaction: async (_: unknown, callback: (transaction: unknown) => Promise<unknown>) => callback({
    get: async (path: string) => fixture.get(path), set: fixture.setDoc
  })
}));
vi.mock('../lib/scheduleService', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/scheduleService')>(),
  loadParentScheduleEventDetail: async () => ({ events: [{
    id: 'game', teamId: 'team', teamName: 'Home', opponent: 'Rival', opponentTeamId: 'rivals',
    sport: 'basketball', type: 'game', isDbGame: true, canUpdateScore: true, statTrackerConfigId: 'cfg',
    homeScore: 7, awayScore: 4, date: new Date()
  }] }),
  loadScorekeeperStatTrackerConfigsForApp: async () => [{ id: 'cfg', columns: ['PTS', 'DIFF', 'REB', 'FOULS'] }]
}));

const auth = {
  user: { uid: 'owner' }, profile: null, loading: false, error: null, roles: ['coach'],
  isParent: false, isCoach: true, isAdmin: false, isPlatformAdmin: false, refresh: vi.fn(), signOut: vi.fn()
} as unknown as AuthState;

function mount() {
  return render(<MemoryRouter initialEntries={['/schedule/team/game/track']}><Routes>
    <Route path="/schedule/:teamId/:eventId/track" element={<StandardTracker auth={auth} />} />
  </Routes></MemoryRouter>);
}

const cell = async (label: string, key: string) =>
  screen.findByRole('button', { name: new RegExp(`${label} ${key} add one$`, 'i') });
const value = async (label: string, key: string, count: number) =>
  expect(within(await cell(label, key)).getByText(`+1 / ${count}`)).toBeVisible();

afterEach(() => {
  cleanup();
  localStorage.clear();
  fixture.docs.clear();
  fixture.rejectOpponentRead = false;
});

it.each<[number, number, string, Record<string, Row>]>([
  [-1.25, -0.5, ' old-row-id ', {}],
  [-1.25, -0.5, ' saved-rival ', { 'saved-rival': { playerId: 'rival', reb: 87 } }],
  [1.25, 0.5, 'saved-rival', { ' saved-rival ': { playerId: 'rival', reb: 87 } }],
  [3, 2, 'rival', {}],
  [0, -2.75, 'saved-rival', {}]
])(
  'records and reopens a real tracker session for signed values %s / %s at key %j',
  async (homeDiff, opponentDiff, savedKey, shadowRows) => {
    const path = fixture.gamePath;
    const homePath = path + '/aggregatedStats/home';
    const rival = { playerId: 'rival', name: 'Rival fixture', number: '', photoUrl: '', pts: 4, fouls: 2, reb: 1, diff: opponentDiff, extra: -8 };
    const sibling = { name: 'Sibling fixture', reb: 7 };
    fixture.docs.set(path, { homeScore: 7, awayScore: 4, opponentStats: { ...shadowRows, [savedKey]: rival, sibling } });
    fixture.docs.set(homePath, { stats: { pts: 7, diff: homeDiff, reb: 2 } });
    fixture.docs.set(path + '/aggregatedStats/second', { stats: { diff: -0.25 } });
    const storageKey = getStandardTrackerSessionKey('team', 'game');
    localStorage.setItem(storageKey, JSON.stringify({
      version: 1, teamId: 'team', gameId: 'game', statTrackerConfigId: 'cfg', score: { homeScore: 7, awayScore: 4 },
      tallies: { home: { diff: 99, reb: 99, fouls: -3 } }, opponentTallies: { rival: { diff: 99, pts: 0 } }, eventLog: []
    }));

    let view = mount();
    await value('Home fixture', 'DIFF', homeDiff);
    await value('Home fixture', 'FOULS', -3); // missing aggregate key can use the cache
    await value('Rival fixture', 'DIFF', opponentDiff);
    await value('Rival fixture', 'PTS', 4);
    await value('Rival fixture', 'FOULS', 2);
    fireEvent.click(await cell('Rival fixture', 'REB'));
    await screen.findByText(/REB \+1 recorded/);

    expect(fixture.docs.get(path)).toEqual({
      homeScore: 7, awayScore: 4, opponentStats: { ...shadowRows, [savedKey]: { ...rival, reb: 2 }, sibling }
    });
    const events = () => fixture.descendants(path + '/events').map(key => fixture.docs.get(key));
    expect(events()).toEqual([expect.objectContaining({ statKey: 'reb', playerId: 'rival', isOpponent: true, value: 1 })]);

    view.unmount();
    const savedSession = localStorage.getItem(storageKey)!;
    localStorage.removeItem(storageKey);
    view = mount();
    await value('Rival fixture', 'PTS', 4);
    await value('Rival fixture', 'DIFF', opponentDiff);
    await value('Rival fixture', 'REB', 2);
    view.unmount();

    localStorage.setItem(storageKey, savedSession);
    view = mount();
    await value('Home fixture', 'DIFF', homeDiff);
    await value('Rival fixture', 'DIFF', opponentDiff);
    await value('Rival fixture', 'REB', 2);
    fireEvent.click(screen.getByRole('button', { name: 'Undo last' }));
    await screen.findByText(/^Undid /);
    expect(events()).toEqual([]);
    expect(fixture.docs.get(path)).toEqual({ homeScore: 7, awayScore: 4, opponentStats: { ...shadowRows, [savedKey]: rival, sibling } });

    fireEvent.click(await cell('Home fixture', 'REB'));
    await screen.findByText(/REB \+1 recorded/);
    expect(events()).toEqual([expect.objectContaining({ statKey: 'reb', playerId: 'home', isOpponent: false, value: 1 })]);
    expect(fixture.docs.get(homePath)?.stats).toEqual({ pts: 7, diff: homeDiff, reb: 3 });

    view.unmount();
    localStorage.removeItem(storageKey);
    mount();
    await value('Home fixture', 'DIFF', homeDiff);
    await value('Home fixture', 'REB', 3);
    await value('Rival fixture', 'DIFF', opponentDiff);
    await value('Rival fixture', 'REB', 1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo last' })).toBeDisabled());
    expect(screen.getByText('7-4')).toBeVisible();
  }
);

it.each(['rival', 'saved-rival', ' saved-rival '].flatMap(key =>
  [false, true].map(withIdentity => [key, withIdentity] as const)
))('pauses opponent changes at %j until recovery (v1 identity: %s)', async (savedKey, withIdentity) => {
  const path = fixture.gamePath;
  const rival = { playerId: 'rival', name: 'Rival fixture', pts: 4, diff: -0.5, reb: 1 };
  const game = (reb: number) => ({ homeScore: 7, awayScore: 4, opponentStats: { [savedKey]: { ...rival, reb } } });
  fixture.docs.set(path, game(1));
  let view = mount();
  fireEvent.click(await cell('Rival fixture', 'REB'));
  await screen.findByText(/REB \+1 recorded/);
  expect(fixture.docs.get(path)).toMatchObject(game(2));
  const events = () => fixture.descendants(path + '/events');
  const originalEvents = events();
  expect(originalEvents).toHaveLength(1);
  view.unmount();

  const storageKey = getStandardTrackerSessionKey('team', 'game');
  if (!withIdentity) {
    const session = JSON.parse(localStorage.getItem(storageKey)!);
    delete session.opponentRowIdentities;
    localStorage.setItem(storageKey, JSON.stringify(session));
  }
  fixture.rejectOpponentRead = true;
  view = mount();
  const reb = await cell('Rival fixture', 'REB');
  expect(reb).toBeDisabled();
  fireEvent.click(reb);
  const undo = screen.getByRole('button', { name: 'Undo last' });
  expect(undo).toBeDisabled();
  fireEvent.click(undo);
  expect(events()).toEqual(originalEvents);
  expect(fixture.docs.get(path)).toMatchObject(game(2));

  fireEvent.click(await screen.findByRole('button', { name: 'Retry opponent stats' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Retry opponent stats' })).toBeEnabled());
  expect(reb).toBeDisabled();
  fireEvent.click(await cell('Home fixture', 'REB'));
  await screen.findByText(/Home fixture REB \+1 recorded/);
  expect(undo).toBeEnabled();

  fixture.rejectOpponentRead = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry opponent stats' }));
  await value('Rival fixture', 'REB', 2);
  await value('Rival fixture', 'DIFF', -0.5);
  fireEvent.click(await cell('Rival fixture', 'REB'));
  await screen.findByText(/Opponent Rival fixture REB \+1 recorded/);
  expect(events()).toHaveLength(3);
  const saved = fixture.docs.get(path)!;
  expect(Object.keys(saved.opponentStats as Row)).toEqual([savedKey]);
  expect(saved).toMatchObject(game(3));

  view.unmount();
  localStorage.clear();
  mount();
  await value('Rival fixture', 'REB', 3);
  await value('Rival fixture', 'DIFF', -0.5);
  await value('Home fixture', 'REB', 1);
  expect(screen.getByText('7-4')).toBeVisible();
});
