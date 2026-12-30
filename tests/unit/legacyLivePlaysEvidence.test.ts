import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { admitLegacyLivePlays, finishLegacyLivePlays, preflightLegacyLivePlays, sameLegacyLivePlaysBaseline }
  from '../../apps/app/src/lib/adapters/legacyLivePlaysEvidence';
import { bindOwner, confirmed, document, fixture, readKey, testEmail } from './livePlaysFixture';

import * as apps from '@legacy/vendor/firebase-app.js';
import * as sdk from '@legacy/vendor/firebase-firestore.js';
import * as authSdk from '@legacy/vendor/firebase-auth.js';
import { Timestamp as ForeignTimestamp } from 'firebase/firestore';
// Fail import immediately if the dormant boundary ever depends on a boot module.
vi.mock('@legacy/firebase.js', () => { throw new Error('legacy Firebase boot imported'); });
vi.mock('../../apps/app/src/lib/adapters/legacyScheduleDb', () => { throw new Error('legacy schedule boot imported'); });
vi.mock('../../apps/app/src/lib/scheduleService', () => { throw new Error('schedule service imported'); });
vi.mock('../../apps/app/src/lib/authService', () => { throw new Error('auth service imported'); });
vi.mock('../../apps/app/src/lib/firebaseAuthRuntime', () => { throw new Error('auth runtime imported'); });

describe('dormant Classic live evidence', () => {
  let fx: ReturnType<typeof fixture>;
  beforeEach(() => { fx = fixture(); });
  afterEach(async () => fx.dispose());

  it('admits a canonical old game for its UID owner with a confirmed absent profile', () => {
    const { context, authorities, feed } = fx;
    const owner = preflightLegacyLivePlays(context);
    const admitted = admitLegacyLivePlays(owner, context, authorities(), authorities());
    expect(admitted?.expiresAt).toBe(context.now + 259_200_001);
    const evaluate = () => finishLegacyLivePlays(admitted?.handle, context, { ...authorities(), ...feed() }, { ...authorities(), ...feed() });
    const first = evaluate();
    expect(first).toMatchObject({ rows: [], complete: true, expiresAt: admitted?.expiresAt });
    expect(Reflect.ownKeys(first!.baseline)).toEqual([]);
    expect(sameLegacyLivePlaysBaseline(first?.baseline, evaluate()?.baseline)).toBe(true);
    expect(sameLegacyLivePlaysBaseline({}, {})).toBe(false);
  });

  const start = () => preflightLegacyLivePlays(fx.context);
  const admit = (owner = start(), before = fx.authorities(), watched = fx.authorities()) =>
    admitLegacyLivePlays(owner, fx.context, before, watched);
  const delivery = (rows: any[] = [], members?: any[]) => ({ ...fx.authorities(), ...fx.feed(rows, members) });
  const finish = (opened = admit(), after = delivery(), watched = delivery()) =>
    finishLegacyLivePlays(opened?.handle, fx.context, after, watched);

  it('does not initialize, read, subscribe, sign in, schedule or remove an unrelated auth observer', async () => {
    const spy = vi.fn();
    const stop = authSdk.onAuthStateChanged(fx.auth, spy);
    await fx.auth.authStateReady();
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(1);
    const effects = [
      vi.spyOn(apps, 'initializeApp'), vi.spyOn(sdk, 'initializeFirestore'), vi.spyOn(authSdk, 'initializeAuth'),
      vi.spyOn(sdk, 'getDocFromServer'), vi.spyOn(sdk, 'getDocsFromServer'),
      vi.spyOn(sdk, 'onSnapshot'), vi.spyOn(fx.auth, 'onAuthStateChanged'), vi.spyOn(authSdk, 'signInAnonymously'),
      vi.spyOn(globalThis, 'fetch'), vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'log')
    ];
    const binding = bindOwner(fx.db, fx.auth);
    try {
      // Install the captured onSnapshot identity again after the spy so success
      // and failure paths are both covered by the side-effect counters.
      const context = { ...fx.context, getBindings: () => binding.bindings };
      expect(finish()).toBeNull();
      const owner = preflightLegacyLivePlays(context);
      const opened = admitLegacyLivePlays(owner, context, fx.authorities(), fx.authorities());
      expect(finishLegacyLivePlays(opened?.handle, context, delivery(), delivery())).not.toBeNull();
      expect(effects.map(effect => effect.mock.calls.length)).toEqual(effects.map(() => 0));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      binding.restore();
      stop();
      effects.forEach(effect => effect.mockRestore());
    }
  });

  it('rechecks every owner binding at preflight, admission and evaluation', () => {
    const { context, owner } = fx;
    const handle = start(), opened = admit();
    expect(Reflect.ownKeys(handle!)).toEqual([]);
    expect(Reflect.ownKeys(opened!.handle)).toEqual([]);
    for (const key of Object.keys(owner.bindings)) {
      const missing: Record<string, unknown> = { ...owner.bindings };
      delete missing[key];
      for (const bindings of [missing, { ...owner.bindings, [key]: {} }, { ...owner.bindings, [key]: Promise.resolve(null) }]) {
        const bad = { ...context, getBindings: () => bindings };
        expect(preflightLegacyLivePlays(bad), key).toBeNull();
        expect(admitLegacyLivePlays(handle, bad, fx.authorities(), fx.authorities()), key).toBeNull();
        expect(finishLegacyLivePlays(opened?.handle, bad, delivery(), delivery()), key).toBeNull();
      }
    }
    for (const getBindings of [() => null, () => Promise.resolve(owner.bindings), () => { throw new Error('unavailable'); }]) {
      const bad = { ...context, getBindings };
      expect(preflightLegacyLivePlays(bad)).toBeNull();
      expect(admitLegacyLivePlays(handle, bad, fx.authorities(), fx.authorities())).toBeNull();
      expect(finishLegacyLivePlays(opened?.handle, bad, delivery(), delivery())).toBeNull();
    }
    for (const key of [readKey, '__allplaysFirebaseDb']) {
      Reflect.deleteProperty(globalThis, key);
      expect(start()).toBeNull();
      expect(admit(handle)).toBeNull();
      expect(finish(opened)).toBeNull();
      owner.install();
    }
    const restored = bindOwner(fx.db, fx.auth);
    try {
      const reloaded = { ...context, getBindings: () => restored.bindings };
      expect(admitLegacyLivePlays(handle, reloaded, fx.authorities(), fx.authorities())).toBeNull();
      expect(finishLegacyLivePlays(opened?.handle, reloaded, delivery(), delivery())).toBeNull();
      expect(preflightLegacyLivePlays(reloaded)).not.toBeNull();
    } finally { restored.restore(); }

    const reentrant = (current: ReturnType<typeof start>) => {
      let samples = 0;
      return { ...context, getBindings: () => ++samples === 1 && current ? owner.bindings : null };
    };
    expect(admitLegacyLivePlays(handle, reentrant(handle), fx.authorities(), fx.authorities())).toBeNull();
    expect(finishLegacyLivePlays(opened?.handle, reentrant(handle), delivery(), delivery())).toBeNull();
    expect(finishLegacyLivePlays(handle, context, delivery(), delivery())).toBeNull();
  });

  it('demands the real initialized default-app auth, not a shape with the same app', () => {
    const fake = bindOwner(fx.db, { app: fx.app });
    try {
      expect(preflightLegacyLivePlays({ ...fx.context, getBindings: () => fake.bindings })).toBeNull();
    } finally { fake.restore(); }
  });

  it('admits strictly authorized managers, not titles or delegated roles', () => {
    const { context, data } = fx;
    const email = testEmail();
    const lower = email.toLowerCase();
    context.session.email = email;
    context.session.emailVerified = true;
    const check = (team: Record<string, unknown>, allowed: boolean, user?: Record<string, unknown>) => {
      data.team = team; data.user = user;
      expect(!!admit(), JSON.stringify(Object.keys(team))).toBe(allowed);
    };
    check({ ownerEmail: lower }, true);
    check({ ownerId: '', ownerEmailLower: email }, true);
    check({ ownerEmail: lower, ownerEmailLower: email }, true);
    for (const ownerId of ['replacement', null]) check({ ownerId, ownerEmail: lower }, false);
    for (const ownerEmailLower of [testEmail('other'), null, ' ' + lower]) check({ ownerEmail: lower, ownerEmailLower }, false);
    for (const candidate of [email, lower]) {
      for (const left of ['', ' ']) for (const right of ['', ' ']) check({ adminEmails: [left + candidate + right] }, true);
    }
    for (const candidate of [email.toUpperCase(), '  ' + email, email + '  ', '\t' + email]) check({ adminEmails: [candidate] }, false);
    check({ ownerId: 'other-owner' }, true, { isAdmin: true });
    for (const isAdmin of ['true', 1, false, null]) check({ ownerId: 'other-owner' }, false, { isAdmin });
    for (const role of ['coach', 'assistant', 'parent', 'second-parent', 'player', 'newcomer', 'spectator', 'visitor']) {
      check({ staff: [{ uid: context.scope.uid, role }] }, false, { role });
    }
    check({ teamPermissions: { scorekeeping: { mode: 'selected', memberIds: [context.scope.uid] } } }, false);
    check({ teamPermissions: { scorekeeping: { mode: 'all_confirmed' } } }, false);
    check({ teamPermissions: { videography: { mode: 'selected', memberIds: [context.scope.uid] } } }, false);
    check({ adminEmails: [testEmail('another-team')] }, false);
    context.session.emailVerified = false;
    check({ adminEmails: [email] }, false, { email, emailVerified: true });
    check({ ownerEmail: email }, false);
    check({ ownerId: context.scope.uid }, true);
    context.session.uid = '';
    expect(start()).toBeNull();
  });

  it('confirms every exact authority reference, stored identity and metadata including an absent profile', () => {
    const { data, context, db } = fx;
    const identities = {
      user: { id: context.scope.uid, uid: context.scope.uid },
      team: { id: context.scope.teamId, teamId: context.scope.teamId },
      game: { id: context.scope.gameId, gameId: context.scope.gameId, teamId: context.scope.teamId },
      config: { id: context.scope.configId, configId: context.scope.configId, teamId: context.scope.teamId }
    };
    const handle = start();
    const opened = admit(handle);
    for (const key of ['user', 'team', 'game', 'config'] as const) {
      const original = data[key];
      for (const identity of Object.keys(identities[key])) {
        data[key] = { ...original, ...identities[key], [identity]: null };
        expect(admit(), identity).toBeNull();
      }
      data[key] = original!;
      const valid = fx.authorities();
      const converter = { toFirestore: vi.fn(), fromFirestore: vi.fn() };
      const wrong = { ...valid, [key]: document(sdk.doc(db, 'unrelated/path'), {}) };
      expect(admit(handle, wrong, wrong), key).toBeNull();
      const converted = { ...valid, [key]: document(valid[key].ref.withConverter(converter), original) };
      expect(admit(handle, converted, converted), key).toBeNull();
      expect(converter.fromFirestore).not.toHaveBeenCalled();
      const noData = { ...valid, [key]: undefined };
      expect(admit(handle, noData, noData), key).toBeNull();
      for (const metadata of [undefined, {}, { fromCache: false }, { hasPendingWrites: false },
        new sdk.SnapshotMetadata(false, true), new sdk.SnapshotMetadata(true, false)]) {
        const before = fx.authorities();
        before[key].metadata = metadata;
        expect(admit(handle, before, before), key).toBeNull();
        expect(finish(opened, { ...before, ...fx.feed() }, delivery()), key).toBeNull();
        expect(finish(opened, delivery(), { ...before, ...fx.feed() }), key).toBeNull();
      }
      const lyingId = fx.authorities();
      Object.defineProperty(lyingId[key], 'id', { value: 'wrong-id' });
      expect(admit(handle, lyingId, lyingId)).toBeNull();
      const malformed = fx.authorities();
      malformed[key].exists = () => true;
      malformed[key].data = () => [];
      expect(admit(handle, malformed, malformed)).toBeNull();
    }
    expect(admit(handle)).not.toBeNull();
    expect(finish(opened)).not.toBeNull();
    data.game.statTrackerConfigId = 'unassigned';
    expect(admit()).toBeNull();
    for (const id of ['', '.', '..', ' prefix', 'internal/slash', 'ø'.repeat(751)]) {
      expect(preflightLegacyLivePlays({ ...context, scope: { ...context.scope, teamId: id } })).toBeNull();
    }
    for (const key of ['uid', 'teamId', 'gameId', 'configId'] as const) {
      const changed = { ...context, scope: { ...context.scope, [key]: 'another-scope' } };
      expect(admitLegacyLivePlays(handle, changed, fx.authorities(), fx.authorities()), key).toBeNull();
      expect(finishLegacyLivePlays(opened?.handle, changed, delivery(), delivery()), key).toBeNull();
    }
  });

  it('invalidates both boundaries on exact claim changes even for the same UID owner', () => {
    for (const change of [{ email: testEmail() }, { emailVerified: true }, { uid: 'other-uid' }]) {
      const owner = start(), opened = admit(owner);
      const changed = { ...fx.context, session: { ...fx.context.session, ...change } };
      expect(admitLegacyLivePlays(owner, changed, fx.authorities(), fx.authorities())).toBeNull();
      expect(finishLegacyLivePlays(opened?.handle, changed, delivery(), delivery())).toBeNull();
    }
  });

  it('rejects each noncanonical game kind, lifecycle, source and share field', () => {
    const { data, context } = fx;
    const game: Record<string, unknown> = { ...data.game, opponentTeamId: 'opponent-1', source: 'calendar', sourceMetadata: {} };
    const cases = [
      { type: 'practice' }, { type: null }, { type: 'Game' }, { isDbGame: false },
      { sourceType: 'calendar' }, { sourceType: 'practice-session' },
      ...['isPublicProjection', 'isSharedGame', 'hasReplayShareMarker', 'badgeScoreControl', 'isCancelled', 'deleted',
        'isDeleted'].map(key => ({ [key]: true })),
      ...['sharedGameId', 'sharedGamePath', '_sharedGamePath', 'sharedScheduleId', 'sharedScheduleSourceTeamId',
        'sharedScheduleOpponentTeamId', 'sharedScheduleOpponentGameId'].map(key => ({ [key]: 'set' })),
      ...[' CANCELLED ', 'canceled', 'Deleted', ' Final', 'completed '].flatMap(status => [{ status }, { liveStatus: status }]),
      ...['diamond', 'unknown', ' Classic '].map(trackingEngine => ({ trackingEngine }))
    ];
    for (const blocked of cases) {
      data.game = { ...game, ...blocked };
      expect(admit(), JSON.stringify(blocked)).toBeNull();
    }
    data.game = game;
    for (const engine of [undefined, 'classic', 'standard', 'legacy-v1', 'legacy']) {
      game.trackingEngine = engine;
      expect(admit()).not.toBeNull();
    }
    for (const id of ['ics-1', 'shared_1', 'sharedh_1', 'shared::1', 'game__2026-01-01']) {
      context.scope.gameId = id;
      expect(admit(), id).toBeNull();
    }
  });

  it('takes sport in Classic priority and uses an absolute zoned start through the expiry boundary', () => {
    const { data, context } = fx;
    data.team.sport = 'soccer'; data.config.baseType = 'volleyball';
    expect(admit()).not.toBeNull();
    delete data.game.sport;
    expect(admit()).toBeNull();
    delete data.team.sport;
    expect(admit()).not.toBeNull();
    for (const date of [undefined, null, '', '2026-01-01', '2026-01-01T00:00:00', '2026-02-29T00:00:00Z',
      '2026-01-01T24:00:00Z', '2026-01-01T00:00:00+25:00', '2026-01-01T00:00:00Z\n', new Date(NaN), Infinity, 9e15]) {
      data.game.date = date;
      expect(admit(), String(date)).toBeNull();
    }
    const priorTz = process.env.TZ;
    try {
      for (const tz of ['UTC', 'America/Chicago']) {
        process.env.TZ = tz;
        const ms = Date.parse('2026-01-01T00:00:00Z');
        for (const date of ['2025-12-31T18:00:00-06:00', '2026-01-01T00:00Z', new Date(ms), ms, sdk.Timestamp.fromMillis(ms)]) {
          data.game.date = date;
          context.now = ms + 259_200_000;
          const opened = admit();
          expect(opened?.expiresAt).toBe(context.now + 1);
          expect(finish(opened)).not.toBeNull();
          context.now++;
          expect(admit()).toBeNull();
          expect(finish(opened)).toBeNull();
        }
      }
    } finally {
      if (priorTz === undefined) delete process.env.TZ;
      else process.env.TZ = priorTz;
    }
  });

  it.each(['foreign first', 'local first'])('fails closed in the %s vendor load order without removing observers', async order => {
    // Load a separate browser SDK graph, including its own app container.
    const encode = (code: string) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
    const vendor = (file: string) => readFileSync(new URL(`../../js/vendor/firebase-${file}.js`, import.meta.url), 'utf8');
    const altAppUrl = encode(vendor('app'));
    const foreignApp = await import(/* @vite-ignore */ altAppUrl);
    const altSdk = async (file: string) => import(/* @vite-ignore */ encode(vendor(file).replace('./firebase-app.js', altAppUrl)));
    const foreignAuth = await altSdk('auth'), foreignStore = await altSdk('firestore');
    await fx.dispose();
    const initForeign = () => {
      const app = foreignApp.initializeApp({ projectId: 'demo-live-plays-evaluator', apiKey: 'synthetic' });
      const auth = foreignAuth.initializeAuth(app, { persistence: foreignAuth.inMemoryPersistence });
      const db = foreignStore.initializeFirestore(app, {});
      return { app, auth, db };
    };
    let other: ReturnType<typeof initForeign>;
    if (order === 'foreign first') { other = initForeign(); fx = fixture(); }
    else { fx = fixture(); other = initForeign(); }
    const observer = vi.fn();
    const stop = foreignAuth.onIdTokenChanged(other.auth, observer);
    await other.auth.authStateReady();
    await Promise.resolve();
    const handle = start(), opened = admit();
    const bindings = bindOwner(other.db, other.auth);
    Object.assign(bindings.owner, { doc: foreignStore.doc, onSnapshot: foreignStore.onSnapshot,
      onAuthStateChanged: foreignAuth.onAuthStateChanged });
    Object.assign(bindings.bindings, bindings.owner);
    try {
      const context = { ...fx.context, getBindings: () => bindings.bindings };
      expect(preflightLegacyLivePlays(context)).toBeNull();
      expect(admitLegacyLivePlays(handle, context, fx.authorities(), fx.authorities())).toBeNull();
      expect(finishLegacyLivePlays(opened?.handle, context, delivery(), delivery())).toBeNull();
      // Drive the independent observer after refusal without signing in.
      await other.auth.updateCurrentUser(null);
      expect(observer).toHaveBeenCalledTimes(2);
      expect(foreignApp.getApps()).toEqual([other.app]);
    } finally {
      bindings.restore();
      stop();
      await foreignStore.terminate(other.db);
      await foreignApp.deleteApp(other.app);
    }
    expect(finish()).not.toBeNull();
  });

  it('checks both exact queries even when empty and never interprets missing membership as empty', () => {
    const opened = admit();
    const good = delivery();
    const events = sdk.collection(fx.db, fx.paths.game, 'liveEvents');
    const otherEvents = sdk.collection(fx.db, 'teams/t/games/g/liveEvents');
    const order = sdk.orderBy('createdAt', 'desc');
    const converter = { fromFirestore: vi.fn(), toFirestore: vi.fn() };
    const alternate = apps.initializeApp({ projectId: 'demo-live-plays-other' }, 'other-db');
    const db = sdk.initializeFirestore(alternate, {});
    const foreignEvents = sdk.collection(db, fx.paths.game, 'liveEvents');
    try {
      const badTargets = [good.membership.query, sdk.query(events, order), sdk.query(events, order, sdk.limit(21)),
        sdk.query(otherEvents, order, sdk.limit(20)), good.page.query.withConverter(converter),
        sdk.query(foreignEvents, order, sdk.limit(20))];
      for (const target of badTargets) {
        const bad = { ...good, page: fx.snapshot(target, []) };
        expect(finish(opened, bad, good)).toBeNull();
        expect(finish(opened, good, bad)).toBeNull();
      }
      for (const membership of [undefined, good.page, fx.snapshot(good.membership.query, [fx.row('hidden')])]) {
        expect(finish(opened, { ...good, membership }, good)).toBeNull();
        expect(finish(opened, good, { ...good, membership })).toBeNull();
      }
      expect(finish(opened, good, good)?.complete).toBe(true);
    } finally {
      return sdk.terminate(db).then(() => apps.deleteApp(alternate));
    }
  });

  it('checks order, actual path and ID, uniqueness, timestamps and wire metadata but never reads membership bodies', () => {
    const opened = admit();
    const rows = [fx.row('c'), fx.row('b'), fx.row('a', { createdAt: new sdk.Timestamp(7, 0) })];
    const members = ['a', 'b', 'c'].map(id => fx.row(id, { private: 'different-from-order' }));
    for (const doc of members) doc.data.mockImplementation(() => { throw new Error('unexpected body access'); });
    const watchMembers = members.map(doc => fx.row(doc.id, { private: 'different-from-server' }));
    const good = delivery(rows, members);
    expect(finish(opened, good, delivery(rows, watchMembers))?.rows.map(row => row.id)).toEqual(['a', 'b', 'c']);
    for (const doc of [...members, ...watchMembers]) expect(doc.data).not.toHaveBeenCalled();
    function refuse(bad: ReturnType<typeof delivery>) {
      expect(finish(opened, bad, bad)).toBeNull();
      expect(finish(opened, bad, good)).toBeNull();
      expect(finish(opened, good, bad)).toBeNull();
    }
    for (const badRows of [
      [rows[1], rows[0], rows[2]], [rows[2], rows[0], rows[1]], [rows[0], rows[0], rows[2]],
      [fx.row('ø')], [fx.row('x'.repeat(1501))], [fx.row('bad timestamp')],
      [fx.row('a', { createdAt: undefined })], [fx.row('a', { createdAt: null })],
      [fx.row('a', { createdAt: new ForeignTimestamp(7, 1) })],
      [document(sdk.doc(fx.db, 'teams/t/games/g/liveEvents/a'), { createdAt: new sdk.Timestamp(7, 1) })],
      [document(rows[0].ref.withConverter({ fromFirestore: vi.fn(), toFirestore: vi.fn() }), rows[0].data())]
    ]) refuse(delivery(badRows));
    refuse(delivery(rows, [members[0], members[0], members[2]]));
    refuse(delivery(rows, [members[0], members[1], fx.row('not-present')]));
    for (const size of [0, NaN, 21]) {
      const bad = delivery(rows);
      bad.page.size = size;
      refuse(bad);
    }
    for (const meta of [undefined, {}, { fromCache: false }, { hasPendingWrites: false },
      new sdk.SnapshotMetadata(true, false), new sdk.SnapshotMetadata(false, true)]) {
      for (const key of ['page', 'membership'] as const) {
        for (const child of [false, true]) {
          const bad = delivery(rows, members);
          const target = child ? bad[key].docs[0] : bad[key];
          target.metadata = meta;
          refuse(bad);
          target.metadata = confirmed();
        }
      }
    }
    const edited = [fx.row('c', { description: 'private-edit' }), ...rows.slice(1)];
    expect(finish(opened, delivery(edited), good)).toBeNull();
    expect(finish(opened, good, delivery(edited))).toBeNull();
    const fullRows = Array.from({ length: 20 }, (_, i) => fx.row(`r${String(20 - i).padStart(2, '0')}`));
    for (const n of [19, 20, 19, 0]) {
      const page = delivery(fullRows.slice(0, n));
      if (n === 20) page.membership = undefined;
      const result = finish(opened, page, page);
      expect(result?.rows).toHaveLength(n);
      expect(result?.complete).toBe(n < 20);
    }
    refuse(delivery([fx.row('r21'), ...fullRows]));
  });

  it('compares original private authority through changes in either delivery order, not two later reads', () => {
    for (const [key, firstPatch, laterPatch] of [
      ['config', { hidden: 'one' }, { hidden: 'two' }],
      ['team', { hidden: 'one' }, { hidden: 'two' }],
      ['team', {}, { ownerId: 'replacement' }],
      ['user', {}, { isAdmin: true }],
      ['game', { liveResetAt: new sdk.Timestamp(7, 1000) }, { liveResetAt: new sdk.Timestamp(7, 1001) }],
      ['game', { liveResetAt: new sdk.Timestamp(7, 1000) }, { liveResetAt: new sdk.Timestamp(8, 1000) }],
      ['game', { liveResetEventId: 'first' }, { liveResetEventId: 'second' }],
      ['game', { liveStatsEpoch: 'id:first' }, { liveStatsEpoch: 'id:second' }]
    ] as const) {
      const saved = fx.data[key];
      fx.data[key] = { ...saved, ...firstPatch };
      const opened = admit();
      const before = delivery();
      const original = finish(opened, before, before);
      expect(original, key).not.toBeNull();
      fx.data[key] = { ...saved, ...laterPatch };
      const after = delivery();
      expect(finish(opened, before, after), key).toBeNull();
      expect(finish(opened, after, before), key).toBeNull();
      expect(finish(opened, after, after), key).toBeNull();
      expect(sameLegacyLivePlaysBaseline(original?.baseline, finish()?.baseline), key).toBe(false);
      fx.data[key] = saved!;
    }
  });

  it('projects only allowlisted exact fields; matching or contradictory reset, rally and Undo remain unproven', () => {
    fx.data.config.periods = ['A', 'A', 'B', 'C', 'D', 'E'];
    Object.assign(fx.data.game, {
      homeScore: 0, awayScore: 4, scoreOrientation: 'team-opponent', isHome: false, liveHasData: null,
      opponentStats: { child: 'private-sentinel' }, scoreUpdatedAt: '2026-01-01T01:00:00.000000001+01:00',
      gameClockMs: -1, liveClockMs: 0, liveClockRunning: false, clockUpdatedAt: null, liveClockPeriod: 'E',
      period: 'A', servingTeam: 'away', liveResetAt: new sdk.Timestamp(7, 1001), liveResetEventId: 'current-id',
      liveStatsVersion: 0, liveStatsEpoch: 'time:5000', notes: 'private-sentinel'
    });
    const rally = { id: 'not-real-id', eventId: 'event:1', homeScore: 0, awayScore: 4, scoreOrientation: 'venue',
      liveResetEventId: 'current-id', liveResetAt: new sdk.Timestamp(7, 1000), liveStatsEpoch: 'id:current-id',
      period: 'B', sport: 'volleyball', servingTeam: 'away', sideOut: false, outcome: 'ace', pointWinner: 'away',
      description: 'private-sentinel', createdBy: 'private-sentinel' };
    const rows = [
      fx.row('d', { type: 'private-unknown', sport: 'private-unknown', source: 'private-unknown', period: 'E', eventId: '..' }),
      fx.row('c', { ...rally, type: 'undo', period: 'A', eventId: 'x'.repeat(129) }),
      fx.row('b', rally), fx.row('a', { type: 'reset', liveResetAt: null, sideOut: 'false', eventId: 'mark' })
    ];
    const result = finish(admit(), delivery(rows), delivery(rows));
    expect(result).not.toBeNull();
    const { game, rows: [reset, play, undo, unknown] } = result!;
    const value = (value: unknown) => ({ kind: 'value', value });
    const tags = { missing: { kind: 'missing' }, invalid: { kind: 'invalid' }, unknown: { kind: 'unknown' }, null: { kind: 'null' } };
    expect(game).toEqual({
      homeScore: value(0), awayScore: value(4), scoreOrientation: value('team-opponent'), isHome: value(false),
      liveHasData: tags.null, opponentStatsPresent: true, scoreUpdatedAt: value({ seconds: 1767225600, nanoseconds: 1 }),
      gameClockMs: tags.invalid, liveClockMs: value(0), liveClockRunning: value(false), clockUpdatedAt: tags.null,
      liveClockUpdatedAt: tags.missing, liveStartedAt: tags.missing, liveClockPeriod: tags.invalid, period: tags.invalid,
      servingTeam: value('away'), liveResetAt: value({ seconds: 7, nanoseconds: 1001 }),
      liveResetEventId: value('current-id'), liveStatsVersion: value(0), liveStatsEpoch: value('time:5000'),
      computedEpoch: value('id:current-id'), sport: 'volleyball', setIndices: [0, 1, 2, 3, 4]
    });
    expect(play).toEqual({
      id: 'b', createdAt: { seconds: 7, nanoseconds: 1 }, type: value('volleyball'), eventId: value('event:1'),
      sport: value('volleyball'), source: tags.missing, homeScore: value(0), awayScore: value(4),
      scoreOrientation: value('venue'), period: value(2), gameClockMs: tags.missing, servingTeam: value('away'),
      outcome: value('ace'), pointWinner: value('away'), sideOut: value(false),
      liveResetAt: value({ seconds: 7, nanoseconds: 1000 }), liveResetEventId: value('current-id'),
      liveStatsVersion: tags.missing, liveStatsEpoch: value('id:current-id'), origin: 'unproven'
    });
    expect(undo).toMatchObject({ id: 'c', type: value('undo'), period: tags.invalid, eventId: tags.invalid, origin: 'unproven' });
    expect(reset).toMatchObject({ id: 'a', type: value('reset'), liveResetAt: tags.null, sideOut: tags.invalid, origin: 'unproven' });
    expect(unknown).toMatchObject({ id: 'd', type: tags.unknown, sport: tags.unknown, source: tags.unknown, period: tags.invalid,
      eventId: tags.invalid, origin: 'unproven' });
    expect(Reflect.ownKeys(result!).sort()).toEqual(['baseline', 'complete', 'expiresAt', 'game', 'rows']);
    expect(Reflect.ownKeys(result!.baseline)).toEqual([]);
    expect(result!.rows.map(row => Reflect.ownKeys(row))).toEqual(Array(4).fill(Reflect.ownKeys(play)));
    expect(JSON.stringify(result)).not.toContain('private-sentinel');
    expect(JSON.stringify(result)).not.toContain('private-unknown');
  });

  it('validates the selected reset input without hiding the other raw reset field', () => {
    const read = (liveResetEventId: unknown, liveResetAt: unknown) => {
      Object.assign(fx.data.game, { liveResetEventId, liveResetAt });
      return finish()?.game;
    };
    expect(read(' padded ', new sdk.Timestamp(7, 1))?.computedEpoch).toEqual({ kind: 'invalid' });
    expect(read(null, '2026-02-31T00:00:00Z')).toMatchObject({ liveResetAt: { kind: 'invalid' }, computedEpoch: { kind: 'invalid' } });
    expect(read('reset-1', '2026-02-31T00:00:00Z')).toMatchObject({
      liveResetAt: { kind: 'invalid' }, computedEpoch: { kind: 'value', value: 'id:reset-1' }
    });
    expect(read(null, new sdk.Timestamp(7, 1))?.computedEpoch).toEqual({ kind: 'value', value: 'time:7000.000001' });
    expect(read(null, '2026-01-01T00:00:00Z')?.computedEpoch).toEqual({ kind: 'value', value: 'time:1767225600000' });
    expect(read(null, null)?.computedEpoch).toEqual({ kind: 'value', value: '' });
    delete fx.data.game.liveResetAt;
    delete fx.data.game.liveResetEventId;
    expect(finish()?.game).toMatchObject({ liveResetEventId: { kind: 'missing' }, liveResetAt: { kind: 'missing' },
      computedEpoch: { kind: 'value', value: '' } });
  });
});
