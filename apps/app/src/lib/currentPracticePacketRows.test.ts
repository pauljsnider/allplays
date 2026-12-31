import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, it, describe, expect, vi } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import * as runtime from './nativeRuntime';
import { capturePacketSession } from './authService';
import { sdkPackets, nativePackets, readPacketFeed } from './parentPacketTransport';
import {
  saveStaffPracticePacket,
  loadStaffPracticePacket,
  loadCurrentPracticePacketRows as current,
  loadScopedParentPracticePacket as scoped,
  markScopedParentPracticePacketComplete as mark
} from './scheduleService';
import { calendar, single, series, override, first } from '../../../../tests/fixtures/packet-calendar.js';
import type { AuthUser } from './types';

const { auth, sdk, headers, plugin, projection, staff } = vi.hoisted(() => ({
  auth: { currentUser: null as null | { uid: string }, app: { options: { projectId: 'demo-allplays' } } },
  sdk: vi.fn(),
  headers: vi.fn(),
  projection: vi.fn(),
  staff: { getPracticeSession: vi.fn(), updatePracticeSession: vi.fn(), getPracticePacketCompletions: vi.fn() },
  plugin: { addListener: vi.fn(), getCurrentUser: vi.fn(), getIdToken: vi.fn() }
}));
vi.mock('./firebaseAuthRuntime', () => ({ auth, onAuthStateChanged: vi.fn() }));
vi.mock('@capacitor-firebase/authentication', () => ({ FirebaseAuthentication: plugin }));
vi.mock('./adapters/legacyFirebaseAppCheck', () => ({ getGuardedPrimaryAppCheckHeaders: headers }));
vi.mock('./adapters/legacyScheduleDb', async () => {
  const ref = (_: unknown, path: string) => path;
  return {
    db: {},
    Timestamp: (await import('firebase/firestore')).Timestamp,
    doc: ref,
    collection: ref,
    collectionGroup: ref,
    where: (field: string, op: string, team: string) => [field, op, team],
    query: (_: unknown, [field, op, team]: string[]) => {
      expect([op, team]).toEqual(['==', 't']);
      return field;
    },
    ...staff,
    getDoc: sdk,
    getDocs: sdk,
    getPublicTeamCalendarEvents: projection,
    ...(await import('@legacy/parent-packet-completion.js'))
  };
});
vi.mock('@legacy/firebase.js?v=4433200', () => ({ auth, db: {} }));
vi.mock('@legacy/vendor/firebase-firestore.js', () => ({ getDocFromServer: vi.fn() }));
vi.mock('./profileService', () => ({}));
vi.mock('./adapters/parentAccessDb', () => ({}));
vi.mock('./adapters/legacyLiveAggregateStats', () => ({}));

type Data = Record<string, unknown>;
type Doc = { path: string; data: Data };
const fields = (d: Data): Data => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, encode(v)]));
function encode(v: unknown): Data {
  if (v === null) return { nullValue: null };
  if (v instanceof Timestamp)
    return { timestampValue: new Date(v.seconds * 1000).toISOString().slice(0, 19) + '.' + String(v.nanoseconds).padStart(9, '0') + 'Z' };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  if (typeof v === 'object') return { mapValue: { fields: fields(v as Data) } };
  return { [typeof v === 'number' ? 'doubleValue' : typeof v + 'Value']: v };
}
const profile = 'users/u',
  root = 'teams/t',
  games = root + '/games',
  sessions = root + '/practiceSessions';
const date = Timestamp.fromMillis(Date.parse('2026-03-01T01:30:00Z'));
const grant = (...ids: string[]) => ({
  parentOf: ids.map((playerId) => ({ teamId: 't', playerId })),
  parentTeamIds: ['t'],
  parentPlayerKeys: ids.map((id) => 't::' + id)
});
const account = { email: '', displayName: '', uid: 'u', roles: ['coach', 'parent'], ...grant('stale') } as AuthUser;
const selection = { mode: 'lookup', kind: 'stored', teamId: 't', eventId: 'e', startMs: date.toMillis() } as const;
const content = {
  blocks: [{ title: 'Skill', duration: '7', notes: 'private' }],
  totalMinutes: 0,
  updatedAt: new Timestamp(100, 1000),
  updatedBy: 'private'
};
const game = { date, type: 'practice' };
const published = { date, eventId: 'e', homePacketContent: content, status: 'draft', attendance: { notes: 'private' } };
const row = (id = 's', data: Data = published) => ({ path: sessions + '/' + id, data });
const source = 'https://calendar.test/source';
const upstream = vi.fn();
const handler = createRequire(import.meta.url)('../../../../functions/test/support/packet-calendar-handler.cjs') as (
  get: typeof upstream
) => (origin: string, url: string, init: RequestInit) => Promise<{ body: unknown; code: number; headers: HeadersInit }>;
const response = (url: string, body: unknown, status = 200, headers?: HeadersInit) =>
  Object.defineProperty(new Response(JSON.stringify(body), { status, headers }), 'url', { value: url });
const wire = ({ path, data }: Doc) => ({ name: 'projects/demo-allplays/databases/(default)/documents/' + path, fields: fields(data) });
const metadata = { fromCache: false, hasPendingWrites: false };
const snap = ({ path, data }: Doc) => ({ id: path.split('/').pop(), ref: { path }, metadata, exists: () => true, data: () => data });
let docs: Record<string, Doc[]>, starts: string[];
const hook = vi.fn(),
  request = vi.fn();
async function read(path: string) {
  starts.push(path);
  await hook(path);
  if (!docs[path]) throw Error('unexpected path');
  return docs[path];
}
const set = (path: string, data: Data) => (docs[path] = [{ path, data }]);
const caller = () => ({ signal: new AbortController().signal, deadline: Date.now() + 10000, check: vi.fn() });
const load = (extra: Data = {}, c = caller(), user = account) =>
  current(capturePacketSession(user.uid), user, c, { ...selection, ...extra });
const refused = async (p: Promise<unknown>) => {
  await expect(p).rejects.toEqual(Error('Practice packet unavailable.'));
};
const storage = 'allplays-native-auth-session';
describe.each(['sdk', 'rest'])('current practice %s', (route) => {
  beforeEach(() => {
    vi.clearAllMocks();
    hook.mockReset();
    auth.currentUser = route === 'sdk' ? { uid: 'u' } : null;
    vi.spyOn(runtime, 'isNativeRuntime').mockReturnValue(route === 'rest');
    vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
    plugin.addListener.mockResolvedValue({});
    plugin.getCurrentUser.mockResolvedValue({ user: { uid: 'u' } });
    plugin.getIdToken.mockResolvedValue({ token: 'test' });
    localStorage.setItem(storage, JSON.stringify({ uid: 'u', provider: 'native-plugin' }));
    headers.mockImplementation(async (h) => h);
    starts = [];
    docs = { [games]: [{ path: games + '/e', data: game }], [sessions]: [row()], homeTeamId: [], awayTeamId: [] };
    set(profile, grant('a', 'b', 'a'));
    set(root, { name: 'Team' });
    for (const id of ['a', 'b']) set(root + '/players/' + id, { name: id, notes: 'private' });
    sdk.mockImplementation(async (path) => {
      const rows = await read(path);
      if (![games, sessions, 'homeTeamId', 'awayTeamId'].includes(path)) return snap(rows[0]);
      return { metadata, docs: rows.map(snap), size: rows.length, empty: !rows.length };
    });
    const handle = handler(upstream.mockResolvedValue(calendar(single('e'))));
    request.mockImplementation(async (url: string, init: RequestInit) => {
      if (!url.startsWith('https://firestore.googleapis.com/')) {
        await hook('feed');
        const result = await handle('https://localhost', url, init);
        return response(url, result.body, result.code, result.headers);
      }
      const dest = new URL(url);
      if (dest.pathname.endsWith(':runQuery')) {
        const field = JSON.parse(String(init.body)).structuredQuery.where.fieldFilter;
        expect(field.value.stringValue).toBe('t');
        const rows = await read(field.field.fieldPath);
        return response(url, [...rows.map((d) => ({ document: wire(d) })), { readTime: date.toDate().toISOString(), done: true }]);
      }
      expect(init.method).toBe('GET');
      const path = dest.pathname.split('/documents/')[1];
      const rows = await read(path);
      if (path !== games && path !== sessions) return response(url, wire(rows[0]));
      const page = dest.searchParams.get('pageToken');
      return response(
        url,
        page
          ? { documents: rows.slice(1).map(wire) }
          : { documents: rows.slice(0, 1).map(wire), ...(rows.length > 1 ? { nextPageToken: 'next' } : {}) }
      );
    });
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem(storage);
    expect(projection).not.toHaveBeenCalled();
    expect(starts.some((path) => path.includes('packetCompletions'))).toBe(false);
    if (route === 'rest') expect(sdk).not.toHaveBeenCalled();
  });
  it('C1-1 limits current sources and output to eligible children', async () => {
    const result = await load({ childId: 'b' });
    expect(result?.event).toBe(result?.childEvents[1]);
    expect(result?.childEvents.map((e) => e.childId)).toEqual(['a', 'b']);
    expect(result?.event).toMatchObject({
      id: 'e',
      practiceSessionId: 's',
      practiceHomePacket: { blocks: [{ title: 'Skill', duration: '7' }], totalMinutes: 0 },
      practiceHomePacketSummary: '1 drill · 7 min'
    });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(starts).toEqual([profile, root, root + '/players/a', root + '/players/b', games, sessions, 'homeTeamId', 'awayTeamId', profile]);
  });
  it('C1-1/2 uses every current link, not roles, labels or stale profile state', async () => {
    const links = grant('a');
    for (const role of [
      'coach',
      'assistant',
      'owner',
      'player',
      'helper',
      'other-coach',
      'admin',
      'platform-admin',
      'scorekeeper',
      'visitor',
      'new'
    ]) {
      set(profile, { roles: [role], ...grant() });
      await refused(load({}, caller(), { ...account, roles: [role] } as AuthUser));
    }
    for (const key of Object.keys(links))
      for (const bad of [null, [], {}, 'a', ['x']]) {
        set(profile, { ...links, [key]: bad });
        await refused(load());
      }
    set(profile, { ...links, parentOf: [...links.parentOf, { teamId: 'other', playerId: 'b' }], parentPlayerKeys: ['t::a', 't::b'] });
    for (const childId of ['b', 'stale', 'staff-team-t', '', 3, ' a']) await refused(load({ childId }));
    expect(new Set(starts)).toEqual(new Set([profile]));
    expect((await load())?.event.childId).toBe('a');
    if (route === 'sdk') auth.currentUser = { uid: 'second' };
    else {
      localStorage.setItem(storage, JSON.stringify({ uid: 'second', provider: 'native-plugin' }));
      plugin.getCurrentUser.mockResolvedValue({ user: { uid: 'second' } });
    }
    set('users/second', grant('b'));
    expect((await load({}, caller(), { ...account, uid: 'second', emailVerified: false } as AuthUser))?.event.childId).toBe('b');
    set(root + '/players/b', { archived: true });
    await refused(load({}, caller(), { ...account, uid: 'second' }));
  });
  it('C1-2a requires an exact profile and authenticated original identity', async () => {
    const original = capturePacketSession('u');
    await refused(current(original, { ...account, uid: 'other' }, caller(), selection));
    expect(starts).toEqual([]);
    for (const malformed of [{}, { parentOf: 'x' }, { parentOf: [{ playerId: 'a' }] }, grant('staff-team-t')]) {
      set(profile, malformed);
      await refused(load());
    }
    docs[profile] = [];
    if (route === 'sdk') sdk.mockResolvedValueOnce({ ...snap({ path: profile, data: {} }), exists: () => false });
    else request.mockImplementationOnce(async (url) => response(url, {}, 404));
    await refused(load());
    expect(new Set(starts)).toEqual(new Set([profile]));
    auth.currentUser = null;
    localStorage.removeItem(storage);
    await refused(current(original, account, caller(), selection));
  });
  it('C1-2a rechecks the target set for empty and published results', async () => {
    for (const present of [true, false])
      for (const same of [true, false]) {
        set(profile, grant('a', 'b'));
        docs[sessions] = present ? [row()] : [];
        hook.mockImplementation((path) => {
          if (path === 'awayTeamId') set(profile, same ? grant('b', 'a') : grant('a'));
        });
        if (!same) await refused(load());
        else expect((await load())?.event.childId).toBe(present ? 'a' : undefined);
      }
  });
  it('C1-3a proves expanded identity before accepting either writer date or a legacy local midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 25));
    const instanceDate = '2026-12-31',
      eventId = 'm__' + instanceDate;
    const start = new Date(2026, 11, 31, 23, 30);
    const code = readFileSync('../../edit-schedule.html', 'utf8');
    const link = new Function(
      'currentTeamId',
      code.slice(code.indexOf('function buildPracticePlanHref('), code.indexOf('function renderPracticePlanSummary(')) +
        ';return buildPracticePlanHref;'
    )('t');
    const params = new URLSearchParams(link({ eventId, date: start }).split('#')[1]);
    expect(params.get('eventId')).toBe(eventId);
    const classic = new Date(params.get('eventDate')!);
    expect(classic.toISOString().slice(0, 10)).toBe(start.toISOString().slice(0, 10));
    const master = {
      ...game,
      date: Timestamp.fromDate(new Date(2026, 11, 24, 12)),
      isSeriesMaster: true,
      recurrence: { freq: 'weekly' },
      startTime: '12:00',
      overrides: { [instanceDate]: { startTime: '23:30' } }
    };
    set(games, master);
    docs[games][0].path += '/m';
    const target = { eventId, kind: 'recurring', masterId: 'm', instanceDate, startMs: start.getTime() };
    const sibling = row('x', { ...published, eventId: 'm__2026-12-24', date: master.date });
    docs[sessions] = [sibling];
    expect(await load(target)).toBeNull();
    for (const when of [start, classic, new Date(instanceDate)]) {
      docs[sessions] = [sibling, row('s', { ...published, eventId, date: Timestamp.fromDate(when) })];
      expect((await load(target))?.event.practiceSessionId).toBe('s');
    }
    for (const change of [
      { date },
      { date: Timestamp.fromMillis(+start + 1000) },
      { eventId: 'm' },
      { eventType: 'game' },
      { type: 'game' }
    ]) {
      docs[sessions] = [row('s', { ...published, date: Timestamp.fromDate(start), eventId, ...change })];
      await refused(load(target));
    }
    docs[sessions] = [sibling];
    for (const change of [
      { isCancelled: true },
      { exDates: [instanceDate] },
      { recurrence: { freq: 'bad' } },
      { overrides: { [instanceDate]: { startTime: '25:00' } } }
    ]) {
      docs[games][0].data = { ...master, ...change };
      await refused(load(target));
      await refused(load({ ...target, kind: 'standalone' }));
    }
  });
  it('C1-3/4 keeps physical keys and requires one exact, visible session before expanding children', async () => {
    for (const ids of [['a'], ['b', 'a']]) {
      set(profile, grant(...ids));
      const draft = row('d', { eventId: 'e', date });
      for (const pair of [
        [draft, row()],
        [row(), draft],
        [row(), row('d')]
      ]) {
        docs[sessions] = pair;
        await refused(load());
      }
    }
    for (const id of [null, '', ' s', 'x', 1, false]) {
      docs[sessions] = [row('s', { ...published, id })];
      await refused(load());
    }
    for (const change of [
      { eventId: '' },
      { eventId: ' e' },
      { eventId: 1 },
      { teamId: 'z' },
      { eventId: 'x' },
      { date: null },
      { deleted: true },
      { liveStatus: 'cancelled' }
    ]) {
      docs[sessions] = [row('e', { ...published, ...change })];
      await refused(load());
    }
    for (const eventId of [null, 'e']) {
      docs[sessions] = [row('e', { ...published, eventId, id: 'e' })];
      expect((await load())?.event.practiceSessionId).toBe('e');
    }
    docs[games] = [];
    docs[sessions] = [row('e', { ...published, eventId: null, eventType: null })];
    await refused(load());
    expect((await load({ kind: 'standalone' }))?.event.id).toBe('e');
    docs[sessions][0].data.type = 'game';
    await refused(load({ kind: 'standalone' }));
    docs[sessions] = [row()];
    expect((await load({ kind: 'standalone' }))?.event.practiceSessionId).toBe('s');
    for (const extra of [{ status: 'cancelled' }, { type: 'game' }, { isDeleted: 'false' }, { gameId: 'z' }, { date: Timestamp.now() }]) {
      docs[games] = [{ path: games + '/e', data: { ...game, ...extra } }];
      await refused(load());
      await refused(load({ kind: 'standalone' }));
    }
  });
  it('C1-4 preserves a proven shared mirror and rejects competing aliases and inconsistent group evidence', async () => {
    const path = 'leagues/l/sharedGames/g';
    const shared = { ...game, homeTeamId: 't', awayTeamId: 't' };
    const { projectSharedGameForTeam } = await import('./adapters/legacySharedGames');
    const eventId = projectSharedGameForTeam({ ...shared, id: 'g', _sharedGamePath: path }, 't')!.id;
    docs.homeTeamId = [{ path, data: shared }];
    docs.awayTeamId = [{ path, data: { ...shared } }];
    const mirror = { ...game, sharedGameId: 'g', sharedGamePath: path };
    docs[games][0].data = mirror;
    expect((await load({ eventId }))?.event.practiceSessionId).toBe('s');
    for (const change of [{ sharedGamePath: 'wrong' }, { date: new Timestamp(date.seconds, 1000) }, { deleted: true }, { type: 'game' }]) {
      docs[games][0].data = { ...mirror, ...change };
      await refused(load({ eventId }));
    }
    docs[games][0].data = mirror;
    docs.awayTeamId[0].data = { ...shared, eventId: 'else' };
    await refused(load({ eventId }));
    docs.awayTeamId[0].data = shared;
    docs.homeTeamId.push({ path: 'leagues/q/sharedGames/g', data: { ...shared, awayTeamId: 'other' } });
    await refused(load({ eventId }));
    docs.homeTeamId = [];
    docs.awayTeamId = [];
    docs[games] = [{ path: games + '/e', data: { ...game, sourceType: 'calendar', calendarEventUid: 'alias' } }];
    docs[sessions] = [row('s', { ...published, eventId: 'alias' })];
    expect((await load())?.event.id).toBe('e');
    docs[games].push({ path: games + '/other', data: { ...game, uid: 'alias' } });
    await refused(load());
  });
  it('C1-5 checks every direct source and never substitutes projection or tracked/suppressed rows', async () => {
    const target = { kind: 'calendar', trackingId: 'e' };
    docs[games] = [];
    set(root, { calendarUrls: [source] });
    expect((await load(target))?.event.id).toBe('e');
    for (const change of [{}, { date: Timestamp.fromMillis(0), calendarEventUid: 'e' }]) {
      docs[games] = [{ path: games + '/x', data: { ...game, ...change } }];
      await refused(load(target));
      await refused(load({ kind: 'standalone' }));
    }
    docs[games] = [];
    set(root, { calendarUrls: [source, source + '2'] });
    upstream.mockImplementation(async (url) => (url.endsWith('2') ? calendar(single('b'), 'BEGIN:VEVENT') : calendar(single('e'))));
    await refused(load(target));
    set(root, { hasCalendarSources: true });
    docs[games] = [{ path: games + '/e', data: game }];
    for (const result of [[], [game], { warnings: ['partial'] }, null]) {
      projection.mockResolvedValue(result);
      await refused(load());
      await refused(load(target));
    }
  });
  it('C1-3 keeps the original tracking key for a moved import', async () => {
    const eventId = 'a__' + date.toDate().toISOString(),
      startMs = Date.parse('2026-03-04T01:30:00Z');
    const target = { kind: 'calendar', eventId, trackingId: eventId, startMs };
    docs[games] = [];
    set(root, { calendarUrls: [source] });
    upstream.mockResolvedValue(calendar(series(2), override(first, 'SUMMARY:Practice', 'DTSTART:20260304T013000Z')));
    docs[sessions] = [row('s', { ...published, eventId, date: Timestamp.fromMillis(startMs) })];
    expect((await load(target))?.event.date.getTime()).toBe(startMs);
    await refused(load({ ...target, eventId: 'a', trackingId: 'a' }));
    docs[sessions][0].data.eventId = 'a';
    await refused(load(target));
  });
  it('C1-6 fails closed on incomplete evidence, then retries from scratch', async () => {
    for (const path of [profile, root, root + '/players/a', games, sessions, 'homeTeamId', 'awayTeamId']) {
      hook.mockImplementation((p) => {
        if (p === path) throw Error('private');
      });
      await refused(load());
      hook.mockReset();
      expect((await load())?.event.id).toBe('e');
    }
    for (const data of [{ active: false }, { archived: true }, { status: 'disabled' }]) {
      set(root, data);
      await refused(load());
    }
    set(root, {});
    set(root + '/players/a', { active: false });
    await refused(load({ childId: 'a' }));
    expect((await load())?.event.childId).toBe('b');
    docs[profile][0].path = 'users/other';
    await refused(load());
    if (route === 'sdk') {
      for (const flag of ['fromCache', 'hasPendingWrites']) {
        sdk.mockResolvedValueOnce({ ...snap({ path: profile, data: grant('a') }), metadata: { ...metadata, [flag]: true } });
        await refused(load());
      }
    } else {
      request.mockImplementationOnce(async (url) => response(url, { documents: [] }));
      await refused(load());
    }
  });
  it('C1-7 checks identity and fresh publication at native precision without reselecting', async () => {
    const prior = (await load({ childId: 'a' }))!.event;
    const intent = { mode: 'intent', childId: 'a', sessionId: 's', prior };
    const fresh = (await load(intent))!.event;
    expect(fresh).not.toBe(prior);
    for (const change of [
      { prior: { ...prior } },
      { childId: null },
      { childId: 'b' },
      { sessionId: null },
      { sessionId: 'x' },
      { prior: null }
    ])
      await refused(load({ ...intent, ...change }));
    docs[sessions] = [row('new')];
    await refused(load(intent));
    await refused(load({ sessionId: 's' }));
    docs[sessions] = [row('s', { ...published, homePacketContent: { ...content, updatedAt: new Timestamp(100, 2000) } })];
    await refused(load(intent));
    for (const data of [
      { date, eventId: 'e', attendance: {} },
      { ...published, homePacketContent: null },
      { ...published, homePacketContent: { blocks: [] } }
    ]) {
      docs[sessions] = [row('s', data)];
      expect(await load()).toBeNull();
      await refused(load(intent));
    }
    for (const block of [null, {}, 1, { type: ' ' }, { title: 1 }, { description: 'ok', duration: -1 }, { duration: 'x' }]) {
      docs[sessions] = [row('s', { ...published, homePacketContent: { blocks: [block] } })];
      await refused(load());
    }
    const publish = (title: string) => (docs[sessions] = [row('s', { ...published, homePacketContent: { blocks: [{ title }] } })]);
    publish('first');
    intent.prior = (await load())!.childEvents[0];
    publish('second');
    await refused(load(intent));
    intent.prior = (await load())!.childEvents[0];
    expect((await load(intent))?.event.practiceHomePacket?.blocks).toEqual([{ title: 'second' }]);
    set(profile, grant('b'));
    await refused(load(intent));
  });
  it('C1-8 snapshots before callbacks and rejects invalid selectors before reads', async () => {
    for (const change of [
      { startMs: NaN },
      { teamId: ' t' },
      { kind: 'unknown' },
      { eventId: 5 },
      { sessionId: ' ' },
      { mode: 'other' },
      { trackingId: ' ' }
    ])
      await refused(load(change));
    expect(starts).toEqual([]);
    const input = { ...selection, childId: 'a' },
      c = caller();
    c.check.mockImplementation(() => {
      input.childId = 'b';
    });
    expect((await current(capturePacketSession('u'), account, c, input))?.event.childId).toBe('a');
  });
  it('C1-4 rejects inconsistent aliases, partial membership, time and discriminator evidence', async () => {
    docs[games][0].data = { ...game, uid: 'alias' };
    docs[sessions] = [row('alias', { ...published, eventId: null })];
    await refused(load());
    for (const change of [{ date: new Timestamp(date.seconds, 1000) }, { gameId: 'other' }, { eventType: ' game' }]) {
      docs[sessions] = [row('s', { ...published, ...change })];
      await refused(load());
    }
    docs[sessions] = [row()];
    docs.homeTeamId = [{ path: 'leagues/l/sharedGames/g', data: { ...game, homeTeamId: 't', awayTeamId: 't' } }];
    await refused(load());
  });

  it('C1-5 rejects terminal or duplicate direct imports and can retry a failed source', async () => {
    docs[games] = [];
    const target = { kind: 'calendar', trackingId: 'e' };
    for (const urls of [[source, source + '2'], [source]]) {
      set(root, { calendarUrls: urls });
      if (urls.length === 1) upstream.mockResolvedValue(calendar(single('e', 'STATUS:CANCELLED')));
      await refused(load(target));
    }
    upstream.mockRejectedValueOnce(Error('offline'));
    await refused(load(target));
    upstream.mockResolvedValue(calendar(single('e')));
    expect((await load(target))?.event.id).toBe('e');
  });

  it('C1-9 reopens the app writer publication without surfacing staff fields or accepting an older selection', async () => {
    const prior = (await load())!.event;
    const editor = { ...prior, isTeamAdmin: true };
    staff.getPracticePacketCompletions.mockResolvedValue([]);
    staff.updatePracticeSession.mockImplementation(async (team, id, data) => {
      expect([team, id]).toEqual(['t', 's']);
      const packet = data.homePacketContent;
      docs[sessions] = [
        row(id, {
          ...data,
          date: Timestamp.fromDate(data.date),
          homePacketReminderDueAt: Timestamp.fromDate(data.homePacketReminderDueAt),
          homePacketContent: { ...packet, updatedAt: Timestamp.fromDate(packet.updatedAt) }
        })
      ];
    });
    staff.getPracticeSession.mockImplementation(async () => ({ id: 's', ...docs[sessions][0].data }));
    const input = { blocks: [{ drillTitle: 'New', duration: 4, notes: 'private' }] };
    await expect(saveStaffPracticePacket(prior, account, input)).rejects.toThrow();
    await saveStaffPracticePacket(editor, account, input);
    expect((await loadStaffPracticePacket(editor, [], account)).homePacket.blocks?.[0].notes).toBe('private');
    const next = (await load())!.event;
    expect(next.practiceHomePacket?.blocks?.[0].drillTitle).toBe('New');
    expect(JSON.stringify(next)).not.toContain('private');
    await refused(load({ mode: 'intent', prior, sessionId: 's', childId: 'a' }));
    expect(staff.getPracticePacketCompletions).toHaveBeenCalledTimes(2);
    expect(staff.updatePracticeSession).toHaveBeenCalledTimes(1);
  });

  it('C1-8a keeps scoped status and save independent during profile approval and refusal', async () => {
    const api = route === 'sdk' ? sdkPackets : nativePackets;
    vi.spyOn(api, 'profile').mockResolvedValue(grant('a'));
    const status = vi.spyOn(api, 'read').mockResolvedValue(null);
    const write = vi.spyOn(api, 'write').mockResolvedValue();
    const result = (await load())!;
    for (const accept of [true, false]) {
      for (const stage of ['read', 'mark']) {
        const packet = (await scoped(result.event, result.childEvents, 'u'))!;
        let resume!: () => void, started!: () => void;
        const held = new Promise<void>((resolve) => {
          resume = resolve;
        });
        const ready = new Promise<void>((resolve) => {
          started = resolve;
        });
        if (stage === 'read')
          status.mockImplementationOnce(async () => {
            started();
            await held;
            return null;
          });
        else
          write.mockImplementationOnce(async () => {
            started();
            await held;
          });
        const pending = stage === 'read' ? scoped(result.event, result.childEvents, 'u') : mark(packet, account, packet.children[0]);
        await ready;
        const counts = [status.mock.calls.length, write.mock.calls.length];
        set(profile, accept ? grant('a') : grant());
        if (accept) expect((await load())?.event.id).toBe('e');
        else await refused(load());
        expect([status.mock.calls.length, write.mock.calls.length]).toEqual(counts);
        resume();
        expect(await pending).toMatchObject(
          stage === 'read' ? { unavailableChildIds: [], children: [{ id: 'a' }] } : { childId: 'a', status: 'completed' }
        );
      }
    }
  });

  it('C1-8 retires a final profile check on expiry or account change, even on same UID return', async () => {
    vi.useFakeTimers();
    for (const reason of ['expiry', 'same', 'other', 'logout'])
      for (const fail of [true, false]) {
        let release!: () => void;
        const gate = new Promise<void>((resolve, reject) => {
          release = () => (fail ? reject(Error('private')) : resolve());
        });
        let reads = 0;
        hook.mockImplementation((path) => (path === profile && ++reads === 2 ? gate : undefined));
        const old = refused(load());
        await vi.advanceTimersByTimeAsync(800);
        expect(reads).toBe(2);
        if (reason === 'same') {
          auth.currentUser = route === 'sdk' ? null : { uid: 'u' };
          if (route === 'sdk') expect(() => capturePacketSession('u')).toThrow();
          else capturePacketSession('u');
          auth.currentUser = route === 'sdk' ? { uid: 'u' } : null;
        }
        if (reason === 'other') auth.currentUser = { uid: 'v' };
        if (reason === 'logout') {
          auth.currentUser = null;
          localStorage.removeItem(storage);
        }
        await vi.advanceTimersByTimeAsync(reason === 'expiry' ? 9200 : 100);
        await old;
        auth.currentUser = route === 'sdk' ? { uid: 'u' } : null;
        localStorage.setItem(storage, JSON.stringify({ uid: 'u', provider: 'native-plugin' }));
        hook.mockReset();
        const fresh = await load();
        const count = starts.length;
        release();
        await vi.advanceTimersByTimeAsync(1);
        expect(starts).toHaveLength(count);
        expect(fresh?.event.practiceSessionId).toBe('s');
      }
  });

  it('C1-8 retires a queued direct feed before its outbound start', async () => {
    vi.useFakeTimers();
    set(root, { calendarUrls: [source] });
    const ctl = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ordinary = request.getMockImplementation()!;
    request.mockImplementation(async (url, init) => {
      if (url.startsWith('https://firestore.googleapis.com/')) return ordinary(url, init);
      await hook('feed');
      await gate;
      return response(url, { ok: true, source: 'live', fetchedAt: new Date().toISOString(), icsText: calendar(single()) }, 200, {
        'Content-Type': 'application/json'
      });
    });
    const active = Array.from({ length: 50 }, () =>
      readPacketFeed(capturePacketSession('u'), caller(), { id: 't', path: root, data: { calendarUrls: [source] } }, 0)
    );
    const waiting = refused(load({}, { ...caller(), signal: ctl.signal }));
    await vi.advanceTimersByTimeAsync(800);
    expect(hook.mock.calls.filter(([p]) => p === 'feed')).toHaveLength(50);
    expect(starts[starts.length - 1]).toBe('awayTeamId');
    ctl.abort();
    await waiting;
    release();
    await Promise.all(active);
    expect(hook.mock.calls.filter(([p]) => p === 'feed')).toHaveLength(50);
  });

  if (route === 'sdk')
    it('C1-6 restarts only an eligible native SDK failure with REST', async () => {
      vi.mocked(runtime.isNativeRuntime).mockReturnValue(true);
      for (const error of [Object.assign(Error('offline'), { code: 'permission-denied' }), Error('bad')]) {
        sdk.mockRejectedValueOnce(error);
        await refused(load());
      }
      sdk.mockResolvedValueOnce(snap({ path: 'users/v', data: grant('a') }));
      await refused(load());
      expect(request).not.toHaveBeenCalled();
      sdk.mockClear().mockRejectedValueOnce(Error('offline'));
      expect((await load())?.event.id).toBe('e');
      expect(sdk).toHaveBeenCalledTimes(1);
      expect(starts[0]).toBe(profile);
    });
  if (route === 'rest')
    it.each(['token', 'headers', '401', 'page'])('C1-8 aborts a held REST %s boundary', async (stage) => {
      vi.useFakeTimers();
      const ctl = new AbortController();
      let release!: () => void,
        held = false;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const wait = () => {
        held = true;
        return gate;
      };
      if (stage === 'token')
        plugin.getIdToken.mockImplementationOnce(async () => {
          await wait();
          return { token: 'test' };
        });
      if (stage === 'headers')
        headers.mockImplementationOnce(async (h) => {
          await wait();
          return h;
        });
      if (stage === '401')
        request.mockImplementationOnce(async (url) => {
          await wait();
          return response(url, {}, 401);
        });
      if (stage === 'page') {
        docs[sessions].push(row('x', { ...published, eventId: 'x' }));
        hook.mockImplementation((path) => (path === sessions ? wait() : undefined));
      }
      const retired = refused(load({}, { ...caller(), signal: ctl.signal }));
      await vi.advanceTimersByTimeAsync(800);
      expect(held).toBe(true);
      ctl.abort();
      await retired;
      const counts = () => [plugin.getIdToken, headers, request].map((m) => m.mock.calls.length);
      const before = counts();
      release();
      await vi.advanceTimersByTimeAsync(1);
      expect(counts()).toEqual(before);
      expect((await load())?.event.id).toBe('e');
    });
  it.each([profile, root, root + '/players/b', games, sessions, 'homeTeamId', 'awayTeamId', 'feed'])(
    'C1-8 retires held %s without a hedge or cross-delivery',
    async (stage) => {
      vi.useFakeTimers();
      if (stage === 'feed') {
        set(root, { calendarUrls: [source] });
        upstream.mockResolvedValue(calendar(single('unrelated')));
      }
      for (const lateFailure of [true, false]) {
        const ctl = new AbortController(),
          c = { ...caller(), signal: ctl.signal };
        let release!: () => void;
        const gate = new Promise<void>((resolve, reject) => {
          release = () => (lateFailure ? reject(Error('private')) : resolve());
        });
        hook.mockImplementation((path) => (path === stage ? gate : undefined));
        const failure = refused(load({}, c));
        await vi.advanceTimersByTimeAsync(800);
        expect(hook.mock.calls.filter(([p]) => p === stage)).toHaveLength(1);
        ctl.abort();
        await failure;
        hook.mockReset();
        const before = starts.length;
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(starts).toHaveLength(before);
        expect((await load())?.event.practiceSessionId).toBe('s');
        hook.mockClear();
      }
    }
  );
});
