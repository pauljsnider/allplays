import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase/firestore';
import { capturePacketSession } from './authService';
import { saveFinalGameSummaryForApp as save, type FinalRecapEvidence } from './scheduleService';

const sdk = vi.hoisted(() => {
  const app = { name: '[DEFAULT]', options: { projectId: 'game-flow-c6311' } };
  return {
    db: { app }, auth: { app, currentUser: null as unknown }, doc: vi.fn(),
    transport: vi.fn(), update: vi.fn(), foreign: vi.fn(() => { throw Error('Foreign SDK'); }),
    generic: vi.fn(), native: vi.fn(() => false), observe: vi.fn()
  };
});
vi.mock('./nativeRuntime', async load => ({ ...await load<object>(), isNativeRuntime: sdk.native }));
vi.mock('./firebaseAuthRuntime', () => ({ auth: sdk.auth, onAuthStateChanged: sdk.observe }));
vi.mock('@legacy/firebase.js', async load => ({
  ...await load<object>(), db: sdk.db, doc: sdk.foreign, updateDoc: sdk.foreign,
  getFirebaseWriteTransport: sdk.transport, getDoc: sdk.foreign, getDocs: sdk.foreign
}));
vi.mock('../../../../js/firebase-images.js?v=18', () => ({ imageStorage: {}, ensureImageAuth: vi.fn(), requireImageAuth: vi.fn() }));
vi.mock('@legacy/db.js', async load => ({ ...await load<object>(), updateGame: sdk.generic }));

const uid = 'manager';
const teamId = '球 team%';
const gameId = 'final#?';
const start = new Date('2026-02-03T12:13:14.123Z');
const path = 'teams/' + teamId + '/games/' + gameId;
const person = () => ({ uid, email: 'Manager@example.invalid' as string | null, emailVerified: true });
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

beforeEach(() => {
  vi.clearAllMocks();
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'])('writes a legacy Final (%s)', async trackingEngine => {
  const { input } = fixture({ ...game, trackingEngine, status: ' Final ', liveStatus: 'live' });
  await expect(save(input)).resolves.toEqual(patch);
  expect(sdk.update).toHaveBeenCalledExactlyOnceWith(ref(path), patch);
  expect(sdk.doc).toHaveBeenCalledExactlyOnceWith(sdk.db, 'teams', teamId, 'games', gameId);
});

it.each([
  { status: 'scheduled', liveStatus: 'live' }, { status: ['Final'] }, { status: null }, { liveStatus: [] },
  ...['canceled', 'cancelled', 'deleted'].flatMap(status => [{ status: ' ' + status.toUpperCase() }, { status: 'final', liveStatus: status }]),
  ...['isCancelled', 'isCanceled', 'cancelled', 'canceled', 'deleted', 'isDeleted', 'badgeScoreControl', 'isSharedGame', 'isImported'].map(key => ({ [key]: true })),
  { type: 'practice' }, { trackingEngine: 'diamond-v2' }, { trackingEngine: 'future' },
  { sharedGamePath: 'shared/x' }, { _sharedGamePath: 'shared/x' }, { sharedGameId: 'peer' },
  { sourceType: 'calendar' }, { id: 'other' }, { gameId: 'other' }, { teamId: 'other' }
])('refuses ineligible raw game %j', async change => {
  await expect(save(fixture({ ...game, ...change }).input)).rejects.toMatchObject(notSent);
  expect(sdk.update).not.toHaveBeenCalled();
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
  expect(sdk.update).not.toHaveBeenCalled();
});

it.each(['', '..', '.', ' path', 'path ', 'a/b', '__reserved__', 'shared_a', 'sharedh_a', 'shared::a', 'a__2026-02-03',
  '\ud800', '球'.repeat(500) + 'a'])('rejects nonphysical game ID %s', async bad => {
  await expect(save(fixture(game, undefined, undefined, { teamId, gameId: bad }).input)).rejects.toMatchObject(notSent);
  expect(sdk.doc).not.toHaveBeenCalled();
});

it('accepts the exact UTF-8 limit, matching raw identities and persisted tournament/link metadata', async () => {
  const id = '球'.repeat(500);
  await expect(save(fixture({ ...game, gameId: id, id, teamId, tournamentId: 'cup', sharedScheduleId: 'pair' },
    { id: teamId, teamId, ownerId: uid }, { id: uid, uid }, { teamId, gameId: id }).input)).resolves.toEqual(patch);
  expect(sdk.doc).toHaveBeenCalledExactlyOnceWith(sdk.db, 'teams', teamId, 'games', id);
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
  expect(sdk.update).not.toHaveBeenCalled();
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
  expect(sdk.update).toHaveBeenCalledTimes(adminTeams.length + 5);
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
  expect(sdk.update).not.toHaveBeenCalled();
});

it('uses only the owner SDK with shared and distinct matching Auth objects', async () => {
  await expect(save(fixture().input)).resolves.toEqual(patch);
  sdk.transport.mockReturnValue(Object.freeze({ ...owner, auth: sdk.auth }));
  await expect(save(fixture().input)).resolves.toEqual(patch);
  expect(sdk.doc).toHaveBeenCalledTimes(2);
  expect(sdk.update).toHaveBeenCalledTimes(2);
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
});

it.each([false, true])('edits, clears and reopens only the selected linked record (mirror=%s)', async mirror => {
  for (const peerRecap of [{}, { summary: null }, { summary: 'Keep this' }]) {
    const source = { ...game, sharedScheduleId: 'pair', sharedScheduleOpponentGameId: 'opponent' };
    const other = { status: 'completed', awayScore: 25, homeScore: 26, sharedScheduleId: 'pair', ...peerRecap };
    const entries = {
      [path]: mirror ? { ...source, sharedScheduleMirror: true } : source,
      'teams/peer/games/opponent': other,
      ['teams/decoy/games/' + gameId]: { ...game },
      'organizations/a/sharedGames/pair': { ...other },
      'tournaments/a/sharedGames/pair': { ...other },
      [path + '/gameNotes/coach']: { notes: 'Keep this note' },
      'teams/peer/games/opponent/gameNotes/coach': { notes: 'Keep this note too' }
    };
    const expected = new Map(Object.entries(entries));
    const store = new Map(expected);
    sdk.update.mockImplementation(async (document, fields) => {
      store.set(document.path, { ...store.get(document.path), ...fields });
    });
    for (const [value, written] of [['\u00a0球\n\tFinal\u3000', patch.summary], ['', ''], ['\u3000\t', ''], [' Reopened ', 'Reopened']]) {
      const { input } = fixture(store.get(path));
      const expectedPatch = { ...patch, summary: written };
      input.summary = value;
      sdk.update.mockClear();
      await expect(save(input)).resolves.toStrictEqual(expectedPatch);
      expect(sdk.update).toHaveBeenCalledExactlyOnceWith(ref(path), expectedPatch);
      expected.set(path, { ...expected.get(path), ...expectedPatch } as typeof source);
      expect(store).toStrictEqual(expected);
    }
  }
});

it.each([undefined, null, 1, true, [], {}, new String('x')])('does not coerce invalid recap %j', async summary => {
  const { input } = fixture();
  Object.assign(input, { summary });
  await expect(save(input)).rejects.toMatchObject(notSent);
  expect(sdk.doc).not.toHaveBeenCalled();
});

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

it('refuses native before callbacks or SDK selection', async () => {
  const { input } = fixture();
  sdk.native.mockReturnValue(true);
  await expect(save(input)).rejects.toMatchObject({ code: 'unsupported' });
  for (const call of [input.getCurrent, sdk.transport, sdk.doc, sdk.update]) expect(call).not.toHaveBeenCalled();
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
