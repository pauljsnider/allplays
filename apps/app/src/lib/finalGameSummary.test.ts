import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { Timestamp } from 'firebase/firestore';
import { mapFirestoreDocument, mapGameReportGameRecord, mapScheduleEventDocument, mapScheduleEventRecord } from './firestore/mappers';
import { loadGameReportSections } from './gameReportService';
import { capturePacketSession, getNativeAuthIdToken } from './authService';
import { saveFinalGameSummaryForApp as save, type FinalRecapEvidence } from './scheduleService';

const sdk = vi.hoisted(() => {
  const app = { name: '[DEFAULT]', options: { projectId: 'game-flow-c6311', apiKey: 'fake-api-key' } };
  return {
    db: { app }, auth: { app, currentUser: null as unknown }, doc: vi.fn(),
    transport: vi.fn(), update: vi.fn(), foreign: vi.fn(() => { throw Error('Foreign SDK'); }),
    pluginUser: vi.fn(), pluginToken: vi.fn(), pluginListener: vi.fn(), readReportGame: vi.fn(), token: vi.fn(), generic: vi.fn(), native: vi.fn<() => boolean | undefined>(() => false), observe: vi.fn()
  };
});
vi.mock('./nativeRuntime', async load => {
  const actual = await load<typeof import('./nativeRuntime')>();
  return { ...actual, isNativeRuntime: () => sdk.native() ?? actual.isNativeRuntime() };
});
vi.mock('./adapters/legacyGameReport', async load => ({
  ...await load<object>(), getGame: sdk.readReportGame,
  getTeam: async () => ({}), getPlayers: async () => [], getConfigs: async () => [],
  getDocs: async () => [], collection: () => ({}), getGameEvents: async () => [], getTeamStatsForGame: async () => ({})
}));
vi.mock('@capacitor-firebase/authentication', () => ({
  FirebaseAuthentication: { getCurrentUser: sdk.pluginUser, getIdToken: sdk.pluginToken, addListener: sdk.pluginListener }
}));
vi.mock('./firebaseAuthRuntime', () => ({ auth: sdk.auth, onAuthStateChanged: sdk.observe }));
vi.mock('@legacy/firebase.js', async load => ({
  ...await load<object>(), db: sdk.db, doc: sdk.foreign, updateDoc: sdk.foreign,
  getFirebaseWriteTransport: sdk.transport, getDoc: sdk.foreign, getDocs: sdk.foreign
}));
vi.mock('../../../../js/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('@legacy/db.js', async load => ({ ...await load<object>(), updateGame: sdk.generic }));

const uid = 'manager';
const teamId = '球 team%2F';
const gameId = 'final#?';
const start = new Date('2026-02-03T12:13:14.123Z');
const path = 'teams/' + teamId + '/games/' + gameId;
const person = () => ({ uid, email: 'Manager@example.invalid' as string | null, emailVerified: true, getIdToken: sdk.token });
const ownerAuth = { app: sdk.db.app, currentUser: person() as ReturnType<typeof person> | null };
const ref = (path: string) => ({ id: path.slice(path.lastIndexOf('/') + 1), path, firestore: sdk.db, converter: null });
const row = (path: string, data: Record<string, unknown>, pending = false) => ({
  ref: ref(path), id: ref(path).id, exists: () => true, data: vi.fn(() => ({ ...data })),
  metadata: { fromCache: false, hasPendingWrites: pending }
});
const game = { status: ' Live ', liveStatus: ' cOMPLETED ', homeScore: 0, sharedScheduleOpponentTeamId: 'peer' };
const owner = Object.freeze({ db: sdk.db, auth: ownerAuth, Timestamp, doc: sdk.doc, updateDoc: sdk.update });
const patch = { summary: '球\n\tFinal', summaryUpdatedAt: start, summaryUpdatedBy: uid };
const echo = { ...game, ...patch, summaryUpdatedAt: Timestamp.fromDate(start) };
function fixture(data: Record<string, unknown> = game, team: Record<string, unknown> = { ownerId: uid },
  user: Record<string, unknown> = {}, ids = { teamId, gameId }) {
  const session = capturePacketSession(uid);
  const scope = { ...ids, viewerUid: uid, childId: null as string | null, sharedPath: '' as const, session, generation: Symbol() };
  const current = {
    ...scope, complete: true, online: true, wrapup: true, delegated: false, accessTeamId: ids.teamId,
    targets: ['teams/' + ids.teamId + '/games/' + ids.gameId], revision: Symbol(), nonRecapRevision: Symbol(),
    previousRevision: null as symbol | null, pending: null as FinalRecapEvidence['pending'],
    game: row('teams/' + ids.teamId + '/games/' + ids.gameId, data),
    team: row('teams/' + ids.teamId, team), user: row('users/' + uid, user)
  };
  const input = { ...scope, revision: current.revision, summary: '\u00a0球\n\tFinal\u3000', getCurrent: vi.fn(() => current) };
  return { current, input };
}
function deferred() {
  let resolve!: (value?: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
  sdk.update.mockReturnValueOnce(promise);
  return { resolve, reject };
}
const notSent = { code: 'notSent' };
const nativeSessionKey = 'allplays-native-auth-session';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem(nativeSessionKey);
  vi.useFakeTimers();
  vi.setSystemTime(start);
  sdk.native.mockReturnValue(false);
  sdk.auth.currentUser = person();
  ownerAuth.currentUser = person();
  sdk.transport.mockReturnValue(owner);
  sdk.doc.mockImplementation((_, ...parts: string[]) => ref(parts.join('/')));
  sdk.update.mockResolvedValue(undefined);
  vi.stubGlobal('fetch', sdk.foreign);
});
afterEach(() => {
  expect(sdk.generic).not.toHaveBeenCalled();
  expect(sdk.foreign).not.toHaveBeenCalled();
  localStorage.removeItem(nativeSessionKey);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([false, true])('raw evidence and grants (native=%s)', native => {
  let request: ReturnType<typeof nativeRequest> | undefined;
  beforeEach(() => {
    request = native ? nativeRequest(async url => {
      const segments = new URL(url).pathname.slice('/v1/'.length).split('/').map(decodeURIComponent);
      return reply(url, { name: segments.join('/'), fields: values() });
    }) : undefined;
  });
  function assertDispatches(count: number) {
    expect(sdk.update).toHaveBeenCalledTimes(native ? 0 : count);
    expect(sdk.token).toHaveBeenCalledTimes(native ? count : 0);
    if (request) {
      expect(request).toHaveBeenCalledTimes(count);
      expect(Reflect.get(globalThis, '__allplaysPrimaryAppCheckTokenGetter')).toHaveBeenCalledTimes(count);
    }
  }

  it.each([undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'])('writes a legacy Final (%s)', async trackingEngine => {
    const { input } = fixture({ ...game, trackingEngine, status: ' Final ', liveStatus: 'live' });
    await expect(save(input)).resolves.toEqual(patch);
    assertDispatches(1);
    if (!native) {
      expect(sdk.update).toHaveBeenCalledExactlyOnceWith(ref(path), patch);
      expect(sdk.doc).toHaveBeenCalledExactlyOnceWith(sdk.db, 'teams', teamId, 'games', gameId);
    }
  });

  it.each([
    { status: 'scheduled', liveStatus: 'live' }, { status: ['Final'] }, { status: null }, { liveStatus: [] },
    ...['canceled', 'cancelled', 'deleted'].flatMap(status => [{ status: ' ' + status.toUpperCase() }, { status: 'final', liveStatus: status }]),
    ...['isCancelled', 'isCanceled', 'cancelled', 'canceled', 'deleted', 'isDeleted', 'badgeScoreControl', 'isSharedGame', 'isImported'].map(key => ({ [key]: true })),
    { type: 'practice' }, { trackingEngine: 'diamond-v2' }, { trackingEngine: 'future' },
    { isOccurrenceFallback: true },
    { sharedGamePath: 'shared/x' }, { _sharedGamePath: 'shared/x' }, { sharedGameId: 'peer' },
    { sourceType: 'calendar' }, { id: 'other' }, { gameId: 'other' }, { teamId: 'other' }
  ])('refuses ineligible raw game %j', async change => {
    await expect(save(fixture({ ...game, ...change }).input)).rejects.toMatchObject(notSent);
    assertDispatches(0);
  });

  it.each(['game', 'team', 'user'] as const)('refuses invalid %s evidence before using a converter', async key => {
    const variants = [
      { ref: { converter: undefined } }, { ref: { converter: {} } }, { ref: { path: 'organizations/org/games/' + gameId } },
      { ref: { firestore: {} } }, { ref: { id: 'decoy' } }, { id: 'decoy' },
      { metadata: { fromCache: true, hasPendingWrites: false } }, { metadata: { fromCache: false, hasPendingWrites: true } },
      { metadata: {} }, { exists: () => false }
    ];
    for (const change of variants) {
      const { input, current } = fixture();
      const snap = current[key];
      Object.assign(snap, { ...change, ref: { ...snap.ref, ...change.ref } });
      await expect(save(input)).rejects.toMatchObject(notSent);
      expect(snap.data).not.toHaveBeenCalled();
    }
    assertDispatches(0);
  });

  it.each(['', '..', '.', ' path', 'path ', 'a/b', '__reserved__', 'shared_a', 'sharedh_a', 'shared::a', 'a__2026-02-03',
    '\ud800', '球'.repeat(500) + 'a'])('rejects nonphysical game ID %s', async bad => {
    await expect(save(fixture(game, undefined, undefined, { teamId, gameId: bad }).input)).rejects.toMatchObject(notSent);
    expect(sdk.doc).not.toHaveBeenCalled();
    assertDispatches(0);
  });

  it('accepts the exact UTF-8 limit, matching raw identities and persisted tournament/link metadata', async () => {
    const id = '球'.repeat(500);
    await expect(save(fixture({ ...game, gameId: id, id, teamId, tournamentId: 'cup', sharedScheduleId: 'pair' },
      { id: teamId, teamId, ownerId: uid }, { id: uid, uid }, { teamId, gameId: id }).input)).resolves.toEqual(patch);
    assertDispatches(1);
    if (!native) expect(sdk.doc).toHaveBeenCalledExactlyOnceWith(sdk.db, 'teams', teamId, 'games', id);
  });

  it('refuses incomplete scope, inexact stored identities and inactive teams', async () => {
    for (const change of [
      { complete: false }, { online: false }, { wrapup: false }, { delegated: true }, { accessTeamId: 'peer' },
      { targets: [] }, { targets: [path, path] }, { targets: ['teams/decoy/games/' + gameId] },
      { sharedPath: 'organizations/org/sharedGames/m' }, { childId: 'other' }, { generation: Symbol() },
      { nonRecapRevision: undefined }, { session: capturePacketSession(uid) }
    ]) {
      const { input, current } = fixture();
      Object.assign(current, change);
      await expect(save(input)).rejects.toMatchObject(notSent);
    }
    for (const team of [{ teamId: 'peer' }, { id: 'peer' }, { active: false }, { status: 'inactive' }, { archived: true }]) {
      await expect(save(fixture(game, { ...team, ownerId: uid }).input)).rejects.toMatchObject(notSent);
    }
    for (const user of [{ id: 'another' }, { uid: 'another' }]) {
      await expect(save(fixture(game, undefined, user).input)).rejects.toMatchObject(notSent);
    }
    assertDispatches(0);
  });

  it('matches exact verified manager grants, including no-email UID and global grants', async () => {
    const email = person().email!;
    const adminTeams = [email, email.toLowerCase()].flatMap(e =>
      ['', ' '].flatMap(l => ['', ' '].map(r => ({ adminEmails: [l + e + r] }))));
    for (const team of [...adminTeams, { ownerEmail: email }, { ownerEmailLower: email.toLowerCase() },
      { ownerId: '', ownerEmail: email, ownerEmailLower: email.toLowerCase() }]) {
      await expect(save(fixture(game, team).input)).resolves.toEqual(patch);
    }
    sdk.auth.currentUser = ownerAuth.currentUser = { ...person(), email: null, emailVerified: false };
    await expect(save(fixture().input)).resolves.toEqual(patch);
    await expect(save(fixture(game, { ownerId: 'another' }, { isAdmin: true }).input)).resolves.toEqual(patch);
    assertDispatches(adminTeams.length + 5);
  });

  it('does not promote projected, delegated or over-normalized grants', async () => {
    const email = person().email!;
    const teamPermissions = { scorekeeping: { mode: 'selected', memberIds: [uid] } };
    for (const team of [{}, { ownerId: 'another' }, { ownerId: null, ownerEmail: email },
      { ownerEmail: false, ownerEmailLower: email }, { ownerEmail: email, ownerEmailLower: 'other' },
      { ownerEmail: ' ' + email }, { adminEmails: email }, { adminEmails: ['  ' + email] },
      { adminEmails: ['\t' + email] }, { adminEmails: [email.toUpperCase()] }, { teamPermissions },
      { teamPermissions: { videography: { memberIds: [uid] }, streaming: { mode: 'selected', memberIds: [uid] } } }]) {
      await expect(save(fixture(game, team, { email, coachOf: [teamId], isStaff: true, isAssistantCoach: true }).input))
        .rejects.toMatchObject(notSent);
    }
    sdk.auth.currentUser = ownerAuth.currentUser = { ...person(), emailVerified: false };
    await expect(save(fixture(game, { adminEmails: [email] }).input)).rejects.toMatchObject(notSent);
    assertDispatches(0);
  });

  it.each([
    ['other-team manager', { coachOf: ['peer'], ownedTeams: ['peer'] }], ['title-only coach', { role: 'coach' }],
    ['assistant', { role: 'assistant', isAssistantCoach: true }],
    ['one-team parent', { parentOf: [{ teamId, playerId: 'child' }] }],
    ['both-team parent', { parentOf: [{ teamId, playerId: 'child' }, { teamId: 'peer', playerId: 'child-b' }] }],
    ['player', { playerOn: [teamId] }], ['official', { isOfficial: true }],
    ['volunteer', { isVolunteer: true }], ['video helper', { canStream: true }],
    ['newcomer', {}], ['visitor', { isVisitor: true }]
  ] as const)('never infers a manager grant from %s', async (_, user) => {
    await expect(save(fixture(game, { ownerId: 'another' }, user).input)).rejects.toMatchObject(notSent);
    assertDispatches(0);
  });

  it('refuses missing or mismatched capabilities and changed principals', async () => {
    for (const capability of [undefined, {}, { ...owner, db: {} }, { ...owner, Timestamp: undefined },
      { ...owner, updateDoc: null }, { ...owner, auth: { ...ownerAuth, app: {} } }]) {
      sdk.transport.mockReturnValueOnce(capability);
      await expect(save(fixture().input)).rejects.toMatchObject(notSent);
    }
    const project = sdk.db.app.options.projectId;
    sdk.db.app.options.projectId = 'other';
    await expect(save(fixture().input)).rejects.toMatchObject(notSent);
    sdk.db.app.options.projectId = project;
    for (const user of [null, { ...person(), uid: 'other' }, { ...person(), email: null },
      { ...person(), emailVerified: false }]) {
      ownerAuth.currentUser = user;
      await expect(save(fixture().input)).rejects.toMatchObject(notSent);
    }
    const { input } = fixture();
    sdk.auth.currentUser = null;
    await expect(save(input)).rejects.toMatchObject(notSent);
    expect(sdk.doc).not.toHaveBeenCalled();
    assertDispatches(0);
  });

  it.each([undefined, null, 1, true, [], {}, new String('x')])('does not coerce invalid recap %j', async summary => {
    const { input } = fixture();
    Object.assign(input, { summary });
    await expect(save(input)).rejects.toMatchObject(notSent);
    expect(sdk.doc).not.toHaveBeenCalled();
    assertDispatches(0);
  });

  it.each([
    { status: 'Final', liveStatus: undefined }, { status: undefined, liveStatus: 'Final' },
    { status: 'live', liveStatus: 'final' }, { status: 'completed', liveStatus: 'live', homeScore: undefined }
  ])('accepts each Final marker independently of scores: %j', async markers => {
    await expect(save(fixture({ ...game, ...markers }).input)).resolves.toEqual(patch);
    assertDispatches(1);
  });
});

it('uses only the owner SDK with shared and distinct matching Auth objects', async () => {
  await expect(save(fixture().input)).resolves.toEqual(patch);
  sdk.transport.mockReturnValue(Object.freeze({ ...owner, auth: sdk.auth }));
  await expect(save(fixture().input)).resolves.toEqual(patch);
  expect(sdk.doc).toHaveBeenCalledTimes(2);
  expect(sdk.update).toHaveBeenCalledTimes(2);
});

function storedRestDocument(record: Record<string, unknown>, resource: string) {
  return { name: resource, fields: Object.fromEntries(Object.entries(record).map(([key, value]) => {
    if (value instanceof Timestamp) return [key, { timestampValue: value.toDate().toISOString() }];
    if (value === null) return [key, { nullValue: null }];
    if (typeof value === 'number') return [key, { integerValue: String(value) }];
    if (typeof value === 'boolean') return [key, { booleanValue: value }];
    if (typeof value === 'string') return [key, { stringValue: value }];
    throw Error('Incomplete fixture encoding: ' + key);
  })) };
}

it.each([[false, false], [false, true], [true, false], [true, true]])(
  'edits, clears and reopens only the selected linked record (native=%s mirror=%s)', async (native, mirror) => {
    for (const peerRecap of [{}, { summary: null }, { summary: 'Keep this' }]) {
      const source = { ...game, date: Timestamp.fromDate(start), sharedScheduleId: 'pair', publicSummary: 'Old public recap' };
      const originalPath = path, mirrorPath = 'teams/peer/games/opponent';
      const targetPath = mirror ? mirrorPath : originalPath;
      const ids = mirror ? { teamId: 'peer', gameId: 'opponent' } : { teamId, gameId };
      const resource = name.slice(0, -path.length) + targetPath;
      const peerData = { status: 'completed', awayScore: 25, homeScore: 26, ...peerRecap };
      const entries: Record<string, Record<string, unknown>> = {
        [originalPath]: {
          ...(mirror ? peerData : source), sharedScheduleId: 'pair',
          sharedScheduleOpponentTeamId: 'peer', sharedScheduleOpponentGameId: 'opponent'
        },
        [mirrorPath]: {
          ...(mirror ? source : peerData), sharedScheduleId: 'pair', isHome: false,
          sharedScheduleSourceTeamId: teamId, sharedScheduleOpponentTeamId: teamId, sharedScheduleOpponentGameId: gameId
        },
        ['teams/decoy/games/' + ids.gameId]: { ...game },
        'organizations/a/sharedGames/pair': { ...peerData },
        'tournaments/a/sharedGames/pair': { ...peerData },
        [originalPath + '/gameNotes/coach']: { notes: 'Keep this note' },
        [mirrorPath + '/gameNotes/coach']: { notes: 'Keep this note too' }
      };
      const expected = new Map(Object.entries(entries));
      const store = new Map(expected);
      sdk.update.mockImplementation(async (document, fields) => {
        store.set(document.path, { ...store.get(document.path), ...fields, summaryUpdatedAt: Timestamp.fromDate(fields.summaryUpdatedAt) });
      });
      const request = native ? nativeRequest(async (url, options) => {
        const parsed = new URL(url);
        const requestedResource = parsed.pathname.slice('/v1/'.length).split('/').map(decodeURIComponent).join('/');
        const requestedPath = requestedResource.split('/documents/')[1];
        const { fields } = JSON.parse(options.body as string);
        const old = store.get(requestedPath);
        if (!old) return reply(url, {}, 404);
        const next = { ...old };
        for (const field of parsed.searchParams.getAll('updateMask.fieldPaths')) {
          const value = fields[field];
          next[field] = 'timestampValue' in value ? Timestamp.fromDate(new Date(value.timestampValue)) : value.stringValue;
        }
        store.set(requestedPath, next);
        return reply(url, storedRestDocument(next, requestedResource));
      }) : undefined;
      const { input, current } = fixture(store.get(targetPath), undefined, undefined, ids);
      for (const [value, written] of [[' 球\n\tFinal　', patch.summary], ['', ''], ['　	', ''], [' Reopened ', 'Reopened']]) {
        const expectedPatch = { ...patch, summary: written };
        current.revision = input.revision = Symbol();
        current.game = row(targetPath, store.get(targetPath)!);
        input.summary = value;
        sdk.update.mockClear();
        request?.mockClear();
        await expect(save(input)).resolves.toStrictEqual(expectedPatch);
        if (request) {
          expect(request).toHaveBeenCalledTimes(1);
          expect(sdk.update).not.toHaveBeenCalled();
        } else expect(sdk.update).toHaveBeenCalledExactlyOnceWith(ref(targetPath), expectedPatch);
        expected.set(targetPath, { ...expected.get(targetPath), ...expectedPatch, summaryUpdatedAt: Timestamp.fromDate(start) });
        expect(store).toStrictEqual(expected);

        const sdkRow = { ...store.get(targetPath), id: ids.gameId };
        const restDocument = storedRestDocument(store.get(targetPath)!, resource);
        for (const mapped of [mapScheduleEventRecord(sdkRow), mapScheduleEventDocument(restDocument)]) {
          expect(mapped).toMatchObject({ summary: written || null, homeScore: 0, awayScore: null });
        }
        for (const raw of [sdkRow, mapFirestoreDocument(restDocument)]) {
          const report = mapGameReportGameRecord(raw);
          expect(report.summary).toBe(written || null);
          expect(report.teamScore).toBe(0);
          expect(report.opponentScore).toBeUndefined();
          expect(report).not.toHaveProperty('awayScore');
        }
        sdk.readReportGame.mockImplementation(async () => ({ ...store.get(targetPath), id: ids.gameId }));
        const report = await loadGameReportSections(ids.teamId, ids.gameId);
        expect(report.summary).toBe(written);
        expect(sdk.readReportGame).toHaveBeenLastCalledWith(ids.teamId, ids.gameId);
      }
    }
  }
);

it('distinguishes preparation and synchronous throws from returned SDK outcomes', async () => {
  sdk.doc.mockImplementationOnce(() => { throw Error('not invoked'); })
    .mockReturnValueOnce({ ...ref(path), converter: {} });
  sdk.update.mockImplementationOnce(() => { throw Error('synchronous'); });
  for (let i = 0; i < 3; ++i) await expect(save(fixture().input)).rejects.toMatchObject(notSent);
  expect(sdk.update).toHaveBeenCalledTimes(1);
  for (const code of ['permission-denied', 'not-found', 'unavailable', 'cancelled']) {
    sdk.update.mockRejectedValueOnce({ code });
    await expect(save(fixture().input)).rejects.toMatchObject({
      code: ['permission-denied', 'not-found'].includes(code) ? 'refused' : 'commitStateUnknown'
    });
  }
  for (const value of [undefined, true, { then: vi.fn() }, Promise.resolve(null)]) {
    sdk.update.mockReturnValueOnce(value);
    await expect(save(fixture().input)).rejects.toMatchObject({ code: 'commitStateUnknown' });
  }
  expect(sdk.update).toHaveBeenCalledTimes(9);
  expect(vi.getTimerCount()).toBe(0);
});

it('pins scope, text and instant before callbacks and never returns the SDK Date object', async () => {
  const { input, current } = fixture();
  input.getCurrent.mockImplementation(() => {
    input.summary = 'mutated';
    input.gameId = 'other';
    vi.setSystemTime(start.getTime() + 3);
    return current;
  });
  sdk.update.mockImplementationOnce(async (_, sent) => { sent.summaryUpdatedAt.setTime(0); });
  await expect(save(input)).resolves.toStrictEqual(patch);
  expect(sdk.doc).toHaveBeenCalledExactlyOnceWith(sdk.db, 'teams', teamId, 'games', gameId);
});

it.each(['clock', 'offline', 'game', 'team', 'grant', 'owner binding', 'owner claim', 'app claim'])(
  'samples %s after the last caller callback before dispatch', async reason => {
    const { input, current } = fixture();
    input.getCurrent.mockReturnValueOnce(current).mockImplementationOnce(() => {
      if (reason === 'clock') vi.setSystemTime(start.getTime() + 12_000);
      if (reason === 'offline') current.online = false;
      if (reason === 'game') current.game.metadata.fromCache = true;
      if (reason === 'team') current.team.metadata.fromCache = true;
      if (reason === 'grant') current.user.metadata.fromCache = true;
      if (reason === 'owner binding') sdk.transport.mockReturnValue({ ...owner });
      if (reason === 'owner claim') ownerAuth.currentUser!.emailVerified = false;
      if (reason === 'app claim') (sdk.auth.currentUser as ReturnType<typeof person>).emailVerified = false;
      return current;
    });
    await expect(save(input)).rejects.toMatchObject(notSent);
    expect(sdk.update).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  }
);

it.each([false, true])('consumes late SDK settlement and never treats expiry as refusal (error=%s)', async fail => {
  for (const timerRunsFirst of [false, true]) {
    const gate = deferred();
    const pending = save(fixture().input);
    const settled = expect(pending).rejects.toMatchObject({ code: 'commitStateUnknown' });
    const finish = () => fail ? gate.reject({ code: 'permission-denied' }) : gate.resolve();
    if (timerRunsFirst) {
      await vi.advanceTimersByTimeAsync(12_000);
      await settled;
      finish();
    } else {
      vi.setSystemTime(start.getTime() + 12_000);
      finish();
      await settled;
    }
    expect(vi.getTimerCount()).toBe(0);
  }
  expect(sdk.update).toHaveBeenCalledTimes(2);
});

it.each(['viewerUid', 'teamId', 'gameId', 'childId', 'sharedPath', 'app Auth', 'owner Auth', 'reentry'] as const)(
  'retires %s independently of a fresh attempt', async change => {
    for (const fail of [true, false]) for (const oldFirst of [true, false]) {
      sdk.auth.currentUser = person();
      ownerAuth.currentUser = person();
      const { input, current } = fixture();
      const gate = deferred(), a = expect(save(input)).rejects.toMatchObject({ code: 'stale' });
      if (change === 'app Auth') {
        sdk.auth.currentUser = null;
        sdk.observe.mock.calls[0]?.[1]?.(null);
        sdk.auth.currentUser = person();
      } else if (change === 'owner Auth') {
        ownerAuth.currentUser = null;
        ownerAuth.currentUser = person();
      } else if (change !== 'reentry') Object.assign(current, { [change]: 'different' });
      else current.generation = Symbol();
      const next = deferred();
      const b = expect(save(fixture(game, undefined, undefined, { teamId, gameId: 'b' }).input))
        .resolves.toEqual(patch);
      const finish = () => fail ? gate.reject({ code: 'permission-denied' }) : gate.resolve();
      if (oldFirst) { finish(); await a; }
      next.resolve(); await b;
      if (!oldFirst) { finish(); await a; }
    }
    expect(sdk.update).toHaveBeenCalledTimes(8);
  }
);

it.each(['pending', 'confirmed', 'late confirmed', 'different timestamp', 'other field', 'other pending'] as const)(
  'settles against %s evidence, not an echo used as an ACK', async scenario => {
    const { input, current } = fixture();
    const gate = deferred(), attempt = save(input);
    const exact = scenario === 'pending' || scenario === 'confirmed';
    const asserted = exact ? expect(attempt).resolves.toEqual(patch) :
      expect(attempt).rejects.toMatchObject({ code: scenario === 'late confirmed' ? 'commitStateUnknown' : 'stale' });
    if (scenario === 'pending' || scenario === 'other pending') {
      current.pending = { snapshot: row(path, echo, true),
        nonRecapRevision: scenario === 'pending' ? current.nonRecapRevision : Symbol() };
      await expect(save(input)).rejects.toMatchObject(notSent);
    } else {
      current.previousRevision = current.revision;
      current.revision = Symbol();
      const stamp = echo.summaryUpdatedAt;
      current.game = row(path, scenario === 'different timestamp' ? {
        ...echo, summaryUpdatedAt: new Timestamp(stamp.seconds, stamp.nanoseconds + 1_000)
      } : echo);
      if (scenario === 'other field') current.nonRecapRevision = Symbol();
    }
    if (scenario === 'late confirmed') await vi.advanceTimersByTimeAsync(12_000);
    gate.resolve();
    await asserted;
    expect(sdk.update).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  }
);

const endpoint = 'https://firestore.googleapis.com/v1/projects/game-flow-c6311/databases/(default)/documents';
const name = 'projects/game-flow-c6311/databases/(default)/documents/' + path;
const values = () => ({
  summary: { stringValue: patch.summary },
  summaryUpdatedAt: { timestampValue: start.toISOString() },
  summaryUpdatedBy: { stringValue: uid }
});
function reply(url: string, data: unknown = { name, fields: values() }, status = 200) {
  const response = new Response(JSON.stringify(data), { status });
  Object.defineProperty(response, 'url', { value: new URL(url).href });
  return response;
}
function nativeRequest(handler: (url: string, options: RequestInit) => Promise<Response> =
  async url => reply(url)) {
  sdk.native.mockReturnValue(true);
  sdk.token.mockResolvedValue('fake-id-token');
  vi.stubGlobal('__allplaysPrimaryFirebaseOptions', sdk.db.app.options);
  vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', vi.fn(async () => ({ token: 'fake-attestation' })));
  const request = vi.fn(handler);
  vi.stubGlobal('fetch', request);
  return request;
}

it('writes exactly one native PATCH with typed ACK, pinned project and exact mask', async () => {
  const request = nativeRequest();
  await expect(save(fixture().input)).resolves.toEqual(patch);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0];
  expect(url.split('?')[0]).toBe(endpoint + '/teams/%E7%90%83%20team%252F/games/final%23%3F');
  expect([...new URL(url).searchParams]).toEqual([
    ['updateMask.fieldPaths', 'summary'], ['updateMask.fieldPaths', 'summaryUpdatedAt'],
    ['updateMask.fieldPaths', 'summaryUpdatedBy'], ['currentDocument.exists', 'true']
  ]);
  expect(options).toMatchObject({
    method: 'PATCH', redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal),
    headers: { Authorization: 'Bearer fake-id-token', 'Content-Type': 'application/json', 'X-Firebase-AppCheck': 'fake-attestation' }
  });
  expect(JSON.parse(options.body as string)).toEqual({ fields: values() });
  expect(sdk.token).toHaveBeenCalledExactlyOnceWith(true);
  expect(sdk.update).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('requires current raw SDK evidence before native preparation', async () => {
  const request = nativeRequest();
  const { input, current } = fixture();
  current.game.metadata.fromCache = true;
  await expect(save(input)).rejects.toMatchObject(notSent);
  expect(request).not.toHaveBeenCalled();
  expect(sdk.token).not.toHaveBeenCalled();
  expect(sdk.update).not.toHaveBeenCalled();
});

it.each(['permission-denied', 'not-found', 'unavailable'])('distinguishes server state after %s and does not retry on reconnect', async code => {
  const active = fixture();
  const settled = deferred();
  const store = new Map([[path, { ...game }]]);
  const attempt = expect(save(active.input)).rejects.toMatchObject({
    code: code === 'unavailable' ? 'commitStateUnknown' : 'refused'
  });
  if (code === 'not-found') store.delete(path);
  if (code === 'unavailable') store.set(path, { ...game, ...sdk.update.mock.calls[0][1] });
  active.current.online = false;
  settled.reject({ code });
  await attempt;
  active.current.online = true;
  await vi.advanceTimersByTimeAsync(12_000);
  expect(store.get(path)).toStrictEqual(
    code === 'not-found' ? undefined : code === 'permission-denied' ? game : { ...game, ...patch }
  );
  expect(sdk.update).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not let an exact echo acknowledge a write or a competing revision restore a retired generation', async () => {
  const { input, current } = fixture();
  const pending = deferred();
  const result = expect(save(input)).rejects.toMatchObject({ code: 'stale' });
  const before = { ...current };
  current.game = row(path, { ...echo, homeScore: 5 });
  current.revision = current.nonRecapRevision = Symbol();
  current.generation = Symbol();
  const generation = current.generation;
  Object.assign(current, before, { generation });
  pending.resolve();
  await result;
  await expect(save({ ...input, generation })).resolves.toEqual(patch);
  expect(sdk.update).toHaveBeenCalledTimes(2);
});

it('allows the SDK to acknowledge before either echo without observing them again', async () => {
  const { input, current } = fixture();
  const gate = deferred();
  const result = save(input);
  gate.resolve();
  await expect(result).resolves.toStrictEqual(patch);
  const observed = input.getCurrent.mock.calls.length;
  current.pending = { snapshot: row(path, echo, true), nonRecapRevision: current.nonRecapRevision };
  current.game = row(path, echo);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(input.getCurrent).toHaveBeenCalledTimes(observed);
  expect(sdk.update).toHaveBeenCalledTimes(1);
});

it.each([
  ['bridge', 'https:', 'app.invalid', true, true],
  ['iOS', 'capacitor:', 'localhost', false, true],
  ['ionic', 'ionic:', 'localhost', false, true],
  ['Android before bridge', 'https:', 'localhost', false, true],
  ['web', 'https:', 'app.invalid', false, false]
] as const)('uses actual runtime detection for %s', async (_, protocol, hostname, bridge, native) => {
  const request = nativeRequest();
  sdk.native.mockReturnValue(undefined);
  const originalLocation = window.location;
  const platform = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(bridge);
  Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, protocol, hostname } });
  try {
    await expect(save(fixture().input)).resolves.toEqual(patch);
    expect(request).toHaveBeenCalledTimes(native ? 1 : 0);
    expect(sdk.update).toHaveBeenCalledTimes(native ? 0 : 1);
  } finally {
    platform.mockRestore();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  }
});

it.each(['2026-02-03T12:13:14.123Z', '2026-02-02T23:43:14.123000000-12:30', '2026-02-04T00:43:14.123000+12:30'])(
  'accepts matching typed native ACK time %s with unrelated stored fields', async timestampValue => {
    const request = nativeRequest(async url => reply(new Request(url).url, {
      name, createTime: 'not part of the patch',
      fields: { ...values(), summaryUpdatedAt: { timestampValue }, homeScore: { integerValue: '0' } }
    }));
    const result = await save(fixture().input);
    expect(result).toStrictEqual(patch);
    expect(result.summaryUpdatedAt).not.toBe(start);
    expect(request).toHaveBeenCalledTimes(1);
  }
);

const malformedAcks: [string, unknown][] = [
  ['wrong raw name', { name: name.replace('%2F', '/'), fields: values() }],
  ['error member', { name, fields: values(), error: null }],
  ['non-object root', []], ['null root', null], ['absent fields', { name }], ['array fields', { name, fields: [] }],
  ...([
    ['missing summary', { summary: undefined }],
    ['different text', { summary: { stringValue: patch.summary + ' ' } }],
    ['coerced type', { summary: { integerValue: 0 } }],
    ['wrong UID', { summaryUpdatedBy: { stringValue: 'peer' } }],
    ['mixed tags', { summary: { ...values().summary, nullValue: null } }],
    ...['2026-02-03T12:13:14.123001Z', '2026-02-03T12:13:14.1230000000Z',
      '2026-02-03T12:13:14.123Z\n', '2026-02-03T12:13:14.123+24:00', '2026-02-03T12:13:14.123+00:60',
      '2026-02-31T12:13:14.123Z', '2026-02-03T24:00:00.123Z', '2026-02-03T12:13:60.123Z']
      .map(timestampValue => [timestampValue, { summaryUpdatedAt: { timestampValue } }])
  ] as [string, object][]).map(([label, change]): [string, unknown] => [label, { name, fields: { ...values(), ...change } }])
];

it.each(malformedAcks)('does not certify a committed update with %s', async (_, ack) => {
  const store = new Map([[path, { ...game }], ['peer', { summary: 'Do not touch' }]]);
  const request = nativeRequest(async (url, options) => {
    const { fields } = JSON.parse(options.body as string);
    store.set(path, { ...game, summary: fields.summary.stringValue } as typeof game);
    return reply(url, ack);
  });
  await expect(save(fixture().input)).rejects.toMatchObject({ code: 'commitStateUnknown' });
  expect(store.get(path)).toEqual({ ...game, summary: patch.summary });
  expect(store.get('peer')).toEqual({ summary: 'Do not touch' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(sdk.update).not.toHaveBeenCalled();
});

it.each([
  [401, 'exact', 'refused'], [403, 'exact', 'refused'], [404, 'exact', 'refused'],
  [302, 'exact', 'commitStateUnknown'], [500, 'exact', 'commitStateUnknown'],
  [403, 'redirected', 'commitStateUnknown'], [403, 'different', 'commitStateUnknown'],
  [404, 'empty', 'commitStateUnknown'], [200, 'empty', 'commitStateUnknown'],
  [200, 'lost', 'commitStateUnknown'], [200, 'invalid JSON', 'commitStateUnknown']
] as const)('classifies native HTTP %s with %s URL/body as %s, once', async (status, mode, code) => {
  const store = new Map([[path, game], ['peer', game], ['decoy', game]]);
  const request = nativeRequest(async url => {
    if (status === 404) store.delete(path);
    if (mode === 'lost') throw Object.assign(Error('not for callers'), { code: 'permission-denied' });
    if (mode === 'empty') return new Response(null, { status });
    const response = reply(mode === 'different' ? url.replace('final', 'decoy') : url, undefined, status);
    if (mode === 'redirected') Object.defineProperty(response, 'redirected', { value: true });
    if (mode === 'invalid JSON') vi.spyOn(response, 'json').mockRejectedValue(new SyntaxError('invalid'));
    return response;
  });
  await expect(save(fixture().input)).rejects.toMatchObject({ code });
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(12_000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(sdk.update).not.toHaveBeenCalled();
  expect(store.get(path)).toEqual(status === 404 ? undefined : game);
  expect(store.get('peer')).toEqual(game);
  expect(store.get('decoy')).toEqual(game);
});

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const handoffs = ['token', 'initialization', 'attestation', 'response', 'body'] as const;
type Handoff = typeof handoffs[number];
function holdNative(handoff: Handoff) {
  const gate = held<void>(), reached = held<void>();
  const pause = async () => { reached.resolve(); await gate.promise; };
  const request = nativeRequest(async url => {
    if (handoff === 'response') await pause();
    const response = reply(url);
    if (handoff === 'body') {
      const json = response.json.bind(response);
      vi.spyOn(response, 'json').mockImplementation(async () => { await pause(); return json(); });
    }
    return response;
  });
  if (handoff === 'token') sdk.token.mockImplementationOnce(async () => { await pause(); return 'late-token'; });
  if (handoff === 'attestation') vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', vi.fn(async () => {
    await pause(); return { token: 'late-attestation' };
  }));
  if (handoff === 'initialization') {
    // Observe when the real adapter starts awaiting initialization.
    vi.stubGlobal('__allplaysPrimaryAppCheckInitialization', { then: (done: () => void, fail: () => void) => {
      void pause().then(done, fail);
    } });
  }
  return { gate, reached, request };
}

it.each(handoffs.flatMap(stage => [false, true].map(reject => [stage, reject] as const)))(
  'fences a held native %s at expiry (reject=%s)', async (stage, reject) => {
    const { gate, reached, request } = holdNative(stage);
    const { input } = fixture();
    const sent = stage === 'response' || stage === 'body';
    const completion = expect(save(input)).rejects.toMatchObject({ code: sent ? 'commitStateUnknown' : 'notSent' });
    await reached.promise;
    const status = Reflect.get(globalThis, '__ALLPLAYS_APP_CHECK_STATUS__');
    await vi.advanceTimersByTimeAsync(12_000);
    await completion;
    const observations = input.getCurrent.mock.calls.length;
    if (reject) gate.reject(Error('late error'));
    else gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(input.getCurrent).toHaveBeenCalledTimes(observations);
    expect(Reflect.get(globalThis, '__ALLPLAYS_APP_CHECK_STATUS__')).toBe(status);
    expect(request).toHaveBeenCalledTimes(sent ? 1 : 0);
    if (sent) expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  }
);

it.each(['token', 'response', 'body'] as const)(
  'uses the exact wall cutoff even while the timer has not fired (%s)', async stage => {
    const { gate, reached, request } = holdNative(stage);
    const sent = stage !== 'token';
    const completion = expect(save(fixture().input)).rejects.toMatchObject({ code: sent ? 'commitStateUnknown' : 'notSent' });
    await reached.promise;
    vi.setSystemTime(start.getTime() + 12_000);
    gate.resolve();
    await completion;
    expect(request).toHaveBeenCalledTimes(sent ? 1 : 0);
    expect(vi.getTimerCount()).toBe(0);
  }
);

it.each([undefined, '', '  '])('does not send with missing or blank attestation (%s)', async token => {
  const request = nativeRequest();
  vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', async () => ({ token }));
  await expect(save(fixture().input)).rejects.toMatchObject(notSent);
  expect(request).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  'runtime', 'route', 'child', 'team', 'viewer', 'retired generation', 'owner reauth', 'app reauth',
  'revoked grant', 'non-recap revision', 'competing recap', 'offline'
] as const)('rechecks %s before the native send', async changed => {
  const { gate, reached, request } = holdNative('attestation');
  const { input, current } = fixture();
  const completion = expect(save(input)).rejects.toMatchObject(changed === 'offline' ? notSent : { code: 'stale' });
  await reached.promise;
  switch (changed) {
    case 'runtime': sdk.native.mockReturnValue(false); break;
    case 'route': current.gameId = 'other'; break;
    case 'child': current.childId = 'other'; break;
    case 'team': current.teamId = 'other'; break;
    case 'viewer': current.viewerUid = 'other'; break;
    case 'retired generation': {
      current.childId = 'other';
      current.generation = Symbol();
      current.childId = input.childId;
      break;
    }
    case 'owner reauth': ownerAuth.currentUser = person(); break;
    case 'app reauth': sdk.auth.currentUser = person(); break;
    case 'revoked grant': current.team = row('teams/' + teamId, { ownerId: 'another' }); break;
    case 'non-recap revision': current.nonRecapRevision = Symbol(); break;
    case 'competing recap': current.revision = Symbol(); break;
    case 'offline': current.online = false; break;
  }
  gate.resolve();
  await completion;
  expect(request).not.toHaveBeenCalled();
  expect(sdk.update).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['clock', 'runtime', 'offline', 'auth'] as const)('checks %s again after the final pre-send evidence callback', async change => {
  const request = nativeRequest();
  let ready = false;
  const { input, current } = fixture();
  // App Check reports readiness only in the very last preparation stage.
  // The final pre-send callback is identified by counting the three checks
  // after the getter: adapter result, adapter exit, and op.step finally.
  let checks = 0;
  vi.stubGlobal('__allplaysPrimaryAppCheckTokenGetter', async () => { ready = true; return { token: 'attestation' }; });
  input.getCurrent.mockImplementation(() => {
    if (ready && ++checks === 4) {
      if (change === 'clock') vi.setSystemTime(start.getTime() + 12_000);
      if (change === 'runtime') sdk.native.mockReturnValue(false);
      if (change === 'offline') current.online = false;
      if (change === 'auth') ownerAuth.currentUser = person();
    }
    return current;
  });
  await expect(save(input)).rejects.toMatchObject({ code: ['clock', 'offline'].includes(change) ? 'notSent' : 'stale' });
  expect(request).not.toHaveBeenCalled();
});

const afterSendModes = ['baseline', 'pending', 'confirmed', 'offline', 'conflicting pending', 'fractional echo',
  'non-recap revision', 'no ACK', 'retired scope', 'runtime flip'] as const;
it.each(afterSendModes)('requires native ACK independently of %s after dispatch', async mode => {
  const { gate, reached, request } = holdNative('body');
  const { input, current } = fixture();
  const result = save(input);
  const good = ['baseline', 'pending', 'confirmed', 'offline'].includes(mode);
  const outcome = good ? expect(result).resolves.toEqual(patch) :
    expect(result).rejects.toMatchObject({ code: mode === 'no ACK' ? 'commitStateUnknown' : 'stale' });
  await reached.promise;
  if (mode === 'offline') current.online = false;
  if (mode === 'runtime flip') sdk.native.mockReturnValue(false);
  if (mode === 'retired scope') current.generation = Symbol();
  if (mode === 'non-recap revision') current.nonRecapRevision = Symbol();
  if (mode === 'confirmed' || mode === 'fractional echo') {
    current.previousRevision = current.revision;
    current.revision = Symbol();
    current.game = row(path, mode === 'confirmed' ? echo : {
      ...echo, summaryUpdatedAt: new Timestamp(echo.summaryUpdatedAt.seconds, echo.summaryUpdatedAt.nanoseconds + 1000)
    });
  }
  if (mode === 'pending' || mode === 'conflicting pending' || mode === 'no ACK') current.pending = {
    snapshot: row(path, { ...echo, summary: mode === 'conflicting pending' ? 'Another recap' : patch.summary }, true),
    nonRecapRevision: current.nonRecapRevision
  };
  if (mode === 'pending') {
    await expect(save(input)).rejects.toMatchObject(notSent);
    expect(request).toHaveBeenCalledTimes(1);
  }
  if (mode === 'no ACK') await vi.advanceTimersByTimeAsync(12_000);
  gate.resolve();
  await outcome;
  if (mode === 'baseline') {
    const initialCalls = input.getCurrent.mock.calls.length;
    current.pending = { snapshot: row(path, echo, true), nonRecapRevision: current.nonRecapRevision };
    current.pending = null;
    current.previousRevision = current.revision;
    current.revision = Symbol();
    current.game = row(path, echo);
    await vi.advanceTimersByTimeAsync(0);
    expect(input.getCurrent).toHaveBeenCalledTimes(initialCalls);
  }
  expect(request).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([[false, false], [false, true], [true, false], [true, true]])(
  'keeps same-principal plugin verification private to each attempt (reject A=%s, finish A first=%s)', async (reject, oldFirst) => {
    const pluginAvailable = vi.spyOn(Capacitor, 'isPluginAvailable').mockReturnValue(true);
    try {
      const gate = held<void>(), reached = held<void>();
      sdk.pluginUser.mockResolvedValue({ user: { uid } }).mockImplementationOnce(async () => {
        reached.resolve(); await gate.promise; return { user: { uid } };
      });
      sdk.pluginToken.mockResolvedValue({ token: 'plugin-test-token' });
      sdk.pluginListener.mockResolvedValue({ remove: async () => {} });
      const request = nativeRequest();
      localStorage.setItem(nativeSessionKey, JSON.stringify({ uid, provider: 'native-plugin' }));
      const old = fixture();
      const retired = expect(save(old.input)).rejects.toMatchObject({ code: 'stale' });
      await reached.promise;
      old.current.generation = Symbol();
      const release = () => { if (reject) gate.reject(Error('discarded')); else gate.resolve(); };
      const fresh = fixture();
      const completed = expect(save(fresh.input)).resolves.toEqual(patch);
      if (oldFirst) { release(); await retired; await completed; }
      else { await completed; release(); await retired; }
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer plugin-test-token' });
      expect(sdk.pluginToken).toHaveBeenCalledExactlyOnceWith({ forceRefresh: true });
      expect(sdk.token).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { pluginAvailable.mockRestore(); }
  }
);

const restSession = () => ({
  uid, provider: 'rest', idToken: 'initial-test-token', refreshToken: 'test-refresh', expirationTime: start.getTime() + 300_000
});
const restoreSyntheticRestSession = () => localStorage.setItem(nativeSessionKey, JSON.stringify(restSession()));
const refreshReply = () => new Response(JSON.stringify({ user_id: uid, id_token: 'replaced-test-token', expires_in: 3600 }));

it.each([false, true])('uses the replacement REST credential until it is retired (retire=%s)', async retire => {
  const gate = held<void>(), reached = held<void>();
  const request = nativeRequest(async (url, options) => {
    if (new URL(url).hostname === 'securetoken.googleapis.com') return refreshReply();
    expect(options.headers).toMatchObject({ Authorization: 'Bearer replaced-test-token' });
    reached.resolve();
    await gate.promise;
    return reply(url);
  });
  restoreSyntheticRestSession();
  const attempt = save(fixture().input);
  const completion = retire ? expect(attempt).rejects.toMatchObject({ code: 'stale' }) : expect(attempt).resolves.toEqual(patch);
  await reached.promise;
  if (retire) { restoreSyntheticRestSession(); capturePacketSession(uid); }
  gate.resolve();
  await completion;
  expect(request.mock.calls.map(([, opts]) => opts.method)).toEqual(['POST', 'PATCH']);
  expect(JSON.parse(localStorage.getItem(nativeSessionKey)!)).not.toHaveProperty('idToken');
});

it.each([false, true])('late REST refresh cannot publish credentials or send (reject=%s)', async reject => {
  const gate = held<void>(), reached = held<void>();
  const request = nativeRequest(async (url, options) => {
    expect(new URL(url).hostname).toBe('securetoken.googleapis.com');
    expect(options.method).toBe('POST');
    reached.resolve();
    await gate.promise;
    return refreshReply();
  });
  restoreSyntheticRestSession();
  const { input } = fixture();
  const completion = expect(save(input)).rejects.toMatchObject(notSent);
  await reached.promise;
  await vi.advanceTimersByTimeAsync(12_000);
  await completion;
  const stored = localStorage.getItem(nativeSessionKey);
  if (reject) gate.reject(Error('discarded')); else gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(localStorage.getItem(nativeSessionKey)).toBe(stored);
  await expect(getNativeAuthIdToken()).resolves.toBe('initial-test-token');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
});

it.each([false, true])('does not send on SDK token failure or blank token (reject=%s)', async reject => {
  const request = nativeRequest();
  if (reject) sdk.token.mockRejectedValueOnce(Object.assign(Error('not for callers'), { code: 'permission-denied' }));
  else sdk.token.mockResolvedValueOnce(' ');
  await expect(save(fixture().input)).rejects.toMatchObject(notSent);
  expect(Reflect.get(globalThis, '__allplaysPrimaryAppCheckTokenGetter')).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each([[false, false], [false, true], [true, false], [true, true]])(
  'does not mix an expired old response with a fresh intent (B refused=%s, A arrives first=%s)', async (refused, oldFirst) => {
    const old = holdNative('response');
    const a = fixture();
    const older = expect(save(a.input)).rejects.toMatchObject({ code: 'stale' });
    await old.reached.promise;
    a.current.generation = Symbol();
    await vi.advanceTimersByTimeAsync(12_000);
    await older;
    const reads = a.input.getCurrent.mock.calls.length;
    const fresh = nativeRequest(async url => reply(url, {
      name, fields: { ...values(), summaryUpdatedAt: { timestampValue: new Date(start.getTime() + 12_000).toISOString() } }
    }, refused ? 403 : 200));
    if (oldFirst) old.gate.reject(Error('old exchange'));
    const result = save(fixture().input);
    if (refused) await expect(result).rejects.toMatchObject({ code: 'refused' });
    else await expect(result).resolves.toEqual({ ...patch, summaryUpdatedAt: new Date(start.getTime() + 12_000) });
    if (!oldFirst) old.gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(old.request).toHaveBeenCalledTimes(1);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(a.input.getCurrent).toHaveBeenCalledTimes(reads);
    expect(vi.getTimerCount()).toBe(0);
  }
);
