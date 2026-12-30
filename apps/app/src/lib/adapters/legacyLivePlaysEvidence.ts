import { hasScorekeepingTeamAccess } from '@legacy/team-access.js';
import { isLegacyTrackingEngine } from '@legacy/tracking-engine.js';
import type { AuthUser } from '../types';
import { _getProvider, getApps } from '@legacy/vendor/firebase-app.js';
import { onAuthStateChanged } from '@legacy/vendor/firebase-auth.js';
import * as sdk from '@legacy/vendor/firebase-firestore.js';
import { getSportPeriodLabels, resolveLiveSport } from '@legacy/live-sport-config.js';
import { isVolleyballSport } from '@legacy/live-scorekeeping-volleyball.js';
import { getLiveStatsEpoch } from '@legacy/live-aggregate-stats.js';
import { getLiveScoreBlockReason } from '../liveScoreEligibility';

type Scope = Readonly<{ uid: string; teamId: string; gameId: string; configId: string }>;
type Session = Readonly<{ uid: string; emailVerified: boolean; email: string | null }>;
export type LegacyLivePlaysContext = Readonly<{
  scope: Scope;
  session: Session;
  now: number;
  getBindings: () => unknown;
}>;
type Authority = Readonly<Record<'user' | 'team' | 'game' | 'config', unknown>>;
type Delivery = Authority & Readonly<{ page: unknown; membership?: unknown }>;
type Data = Record<string, unknown>;
type Snapshot = { ref: unknown; id: string; exists(): boolean; data(): unknown; metadata: unknown };
type Timestamp = { seconds: number; nanoseconds: number };
type ExactTime = { seconds: number; nanoseconds: number } | { epochMs: number };
type Tagged<T> = { kind: 'value'; value: T } | { kind: 'missing' | 'null' | 'invalid' | 'unknown' };

declare const brand: unique symbol;
type Handle<T extends string> = { readonly [brand]: T };
type Binding = { owner: object; db: unknown; auth: unknown; app: object };
type Attempt = Binding & { scope: Scope; session: Session };
type Admitted = Attempt & { originals: Authority };
function handles<Tag extends string, Payload>() {
  const store = new WeakMap<object, Payload>();
  return {
    get: (handle: object | null | undefined) => (handle ? store.get(handle) : undefined),
    create(value: Payload) {
      const handle = Object.freeze(Object.create(null)) as Handle<Tag>;
      store.set(handle, value);
      return handle;
    }
  };
}
const owners = handles<'owner', Attempt>();
const admissions = handles<'admission', Admitted>();
const baselines = handles<'baseline', Admitted>();
const ownerKey = Symbol.for('allplays.firebaseReadTransport.v1');
const fields = ['user', 'team', 'game', 'config'] as const;
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function requireEvidence(test: unknown): asserts test {
  if (!test) throw new Error('Unconfirmed live plays evidence');
}

function map(value: unknown): value is Data {
  return !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function segment(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 1500 &&
    id === id.trim() &&
    id !== '.' &&
    id !== '..' &&
    !id.includes('/') &&
    new TextEncoder().encode(id).length <= 1500
  );
}

function sample({ getBindings, scope, session }: LegacyLivePlaysContext): Attempt {
  const bound = getBindings();
  const globals = globalThis as typeof globalThis & { [ownerKey]?: unknown; __allplaysFirebaseDb?: unknown };
  const owner = globals[ownerKey];
  requireEvidence(map(bound) && map(owner) && owner === bound.firebaseReadTransport);
  const { db, auth, doc, onSnapshot, onAuthStateChanged: authListener } = owner;
  const app = (getApps() as { name: string }[]).find((candidate) => candidate.name === '[DEFAULT]');
  // Reading this provider is local; getImmediate is guarded so it cannot initialize Auth.
  const authProvider = app && _getProvider(app, 'auth');
  requireEvidence(
    app &&
      db instanceof sdk.Firestore &&
      (db as { app: unknown }).app === app &&
      db === globals.__allplaysFirebaseDb &&
      db === bound.db &&
      typeof auth === 'object' &&
      auth !== null &&
      (auth as { app: unknown }).app === app &&
      auth === bound.auth &&
      auth === bound.firebaseAuth &&
      authProvider?.isInitialized() &&
      authProvider.getImmediate() === auth &&
      doc === sdk.doc &&
      doc === bound.doc &&
      onSnapshot === sdk.onSnapshot &&
      onSnapshot === bound.onSnapshot &&
      authListener === onAuthStateChanged &&
      authListener === bound.onAuthStateChanged
  );
  const { uid, teamId, gameId, configId } = scope;
  const { uid: sessionUid, emailVerified, email } = session;
  requireEvidence(
    segment(uid) &&
      segment(teamId) &&
      segment(gameId) &&
      segment(configId) &&
      sessionUid === uid &&
      typeof emailVerified === 'boolean' &&
      (email === null || typeof email === 'string')
  );
  return { owner, db, auth, app, scope: { uid, teamId, gameId, configId }, session: { uid, emailVerified, email } };
}

function sameAttempt(a: Attempt, b: Attempt) {
  return (
    a.owner === b.owner &&
    a.db === b.db &&
    a.auth === b.auth &&
    a.app === b.app &&
    a.scope.uid === b.scope.uid &&
    a.scope.teamId === b.scope.teamId &&
    a.scope.gameId === b.scope.gameId &&
    a.scope.configId === b.scope.configId &&
    a.session.emailVerified === b.session.emailVerified &&
    a.session.email === b.session.email
  );
}

export function preflightLegacyLivePlays(context: LegacyLivePlaysContext) {
  try {
    return owners.create(sample(context));
  } catch {
    return null;
  }
}

function confirmed(metadata: unknown) {
  if (!map(metadata) && !(metadata instanceof sdk.SnapshotMetadata)) return false;
  const { fromCache, hasPendingWrites } = metadata as Data;
  return fromCache === false && hasPendingWrites === false;
}

function assertDoc(snapshot: unknown, ref: { id: string }): asserts snapshot is Snapshot {
  requireEvidence(snapshot instanceof sdk.DocumentSnapshot);
  const doc = snapshot as Snapshot;
  const actual = doc.ref;
  requireEvidence(confirmed(doc.metadata) && actual instanceof sdk.DocumentReference && sdk.refEqual(actual, ref) && doc.id === ref.id);
}

function readDoc(snapshot: unknown, ref: { id: string }, optional: boolean, identities: Data): Data {
  assertDoc(snapshot, ref);
  const exists = snapshot.exists();
  if (optional && exists === false) return {};
  requireEvidence(exists === true);
  const data = snapshot.data();
  requireEvidence(map(data) && Object.entries(identities).every(([key, expected]) => !own(data, key) || data[key] === expected));
  return data;
}

function equalAuthority(a: Authority, b: Authority) {
  return fields.every((key) => sdk.snapshotEqual(a[key], b[key]));
}

// The scoring helper also permits delegated roles and normalizes more whitespace
// than the rules. Both checks are required; only token facts may grant email access.
export function canManageLegacyLivePlays({ uid, email, emailVerified }: Session, user: Data, team: Data, game: Data) {
  const tokenEmail = emailVerified && email ? email : '';
  const isAdmin = user.isAdmin === true;
  if (!hasScorekeepingTeamAccess({ uid, email: tokenEmail, isAdmin }, team, game, null)) return false;
  if (team.ownerId === uid || isAdmin) return true;
  if (!tokenEmail) return false;
  const lower = tokenEmail.toLowerCase();
  const aliases = ['ownerEmail', 'ownerEmailLower'].map((key) => (own(team, key) ? team[key] : ''));
  return (
    ((!own(team, 'ownerId') || team.ownerId === '') &&
      aliases.some((alias) => alias !== '') &&
      aliases.every((alias) => typeof alias === 'string' && (!alias || alias.toLowerCase() === lower))) ||
    (Array.isArray(team.adminEmails) &&
      [tokenEmail, lower].some((e) =>
        ['', ' '].some((left) => ['', ' '].some((right) => (team.adminEmails as unknown[]).includes(left + e + right)))
      ))
  );
}

function timestamp(value: unknown): Timestamp | undefined {
  if (!(value instanceof sdk.Timestamp)) return;
  const t = value as Timestamp;
  if (
    Number.isInteger(t.seconds) &&
    t.seconds >= -62135596800 &&
    t.seconds < 253402300800 &&
    Number.isInteger(t.nanoseconds) &&
    t.nanoseconds >= 0 &&
    t.nanoseconds < 1e9
  )
    return t;
}

function zonedTime(value: string) {
  const m = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!m || m[0] !== value) return;
  const [, day, hm, second = '00', fraction = '', zone] = m;
  const calendar = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(calendar.getTime()) || !calendar.toISOString().startsWith(day + 'T')) return;
  return { seconds: Date.parse(`${day}T${hm}:${second}${zone}`) / 1000, nanoseconds: Number(fraction.padEnd(9, '0')) };
}

function epochMs(value: unknown): number | undefined {
  if (value instanceof sdk.Timestamp) {
    const t = timestamp(value);
    return t ? t.seconds * 1000 + t.nanoseconds / 1e6 : undefined;
  }
  if (typeof value === 'string') return zonedTime(value) ? Date.parse(value) : undefined;
  const ms = value instanceof Date ? value.getTime() : value;
  if (typeof ms === 'number' && Number.isFinite(new Date(ms).getTime())) return ms;
}

const shares = [
  'sharedGameId',
  'sharedGamePath',
  '_sharedGamePath',
  'sharedScheduleId',
  'sharedScheduleSourceTeamId',
  'sharedScheduleOpponentTeamId',
  'sharedScheduleOpponentGameId'
];
const closed = ['cancelled', 'canceled', 'deleted', 'final', 'completed'];

function authorityPaths({ uid, teamId, gameId, configId }: Scope) {
  const team = `teams/${teamId}`;
  return { user: `users/${uid}`, team, game: `${team}/games/${gameId}`, config: `${team}/statTrackerConfigs/${configId}` };
}

export function isLegacyLivePlaysGame(game: Data, gameId: string) {
  return (
    (!own(game, 'type') || game.type === 'game') &&
      !/^(ics-|shared_|sharedh_|shared::)|__\d{4}-\d\d-\d\d$/.test(gameId) &&
      game.isDbGame !== false &&
      game.sourceType !== 'calendar' &&
      game.sourceType !== 'practice-session' &&
      !['isPublicProjection', 'isSharedGame', 'hasReplayShareMarker', 'badgeScoreControl', 'isCancelled', 'deleted', 'isDeleted'].some(
        (flag) => game[flag] === true
      ) &&
      shares.every((key) => game[key] == null || game[key] === '') &&
      isLegacyTrackingEngine(game.trackingEngine) &&
      ![game.status, game.liveStatus].some((s) => typeof s === 'string' && closed.includes(s.trim().toLowerCase()))
  );
}

function validateAuthority(attempt: Attempt, original: Authority, now: number) {
  const { db, scope, session } = attempt;
  const { uid, teamId, gameId, configId } = scope;
  const paths = authorityPaths(scope);
  const user = readDoc(original.user, sdk.doc(db, paths.user), true, { id: uid, uid });
  const team = readDoc(original.team, sdk.doc(db, paths.team), false, { id: teamId, teamId });
  const game = readDoc(original.game, sdk.doc(db, paths.game), false, { id: gameId, gameId, teamId });
  const config = readDoc(original.config, sdk.doc(db, paths.config), false, { id: configId, configId, teamId });
  requireEvidence(game.statTrackerConfigId === configId && canManageLegacyLivePlays(session, user, team, game));
  requireEvidence(isLegacyLivePlaysGame(game, gameId));
  const start = epochMs(game.date);
  requireEvidence(
    start !== undefined &&
      Number.isFinite(now) &&
      now - start <= 259_200_000 &&
      !getLiveScoreBlockReason({ ...game, date: new Date(start) }, now)
  );
  const sport = { game, team, config };
  requireEvidence(isVolleyballSport(resolveLiveSport(sport)));
  return { game, labels: (getSportPeriodLabels(sport) as string[]).slice(0, 5), expiresAt: start + 259_200_001 };
}

function pin({ user, team, game, config }: Authority): Authority {
  return { user, team, game, config };
}

export function admitLegacyLivePlays(
  handle: object | undefined | null,
  context: LegacyLivePlaysContext,
  serverBefore: Authority,
  watch: Authority
) {
  try {
    const attempt = owners.get(handle);
    requireEvidence(attempt && sameAttempt(attempt, sample(context)));
    const originals = pin(serverBefore);
    const { expiresAt } = validateAuthority(attempt, originals, context.now);
    validateAuthority(attempt, watch, context.now);
    requireEvidence(equalAuthority(originals, watch) && sameAttempt(attempt, sample(context)) && context.now <= expiresAt - 1);
    return { handle: admissions.create({ ...attempt, originals }), expiresAt };
  } catch {
    return null;
  }
}

const asciiId = (id: unknown, max: number): id is string => segment(id) && id.length <= max && !/[^A-Za-z0-9_.:-]/.test(id);
const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const identifier = (v: unknown) => (asciiId(v, 128) ? v : undefined);
const epoch = (v: unknown) =>
  typeof v === 'string' &&
  v.length <= 133 &&
  (v === '' ||
    (v.startsWith('id:') && identifier(v.slice(3))) ||
    (/^time:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v) && v === v.trim() && Number.isFinite(Number(v.slice(5)))))
    ? v
    : undefined;
const exact = ({ seconds, nanoseconds }: Timestamp) => ({ seconds, nanoseconds });
const time = (v: unknown): ExactTime | undefined => {
  const t = timestamp(v);
  if (t) return exact(t);
  if (typeof v === 'string') return zonedTime(v);
  const ms = epochMs(v);
  return ms === undefined ? undefined : { epochMs: ms };
};

function tag<T>(data: Data, key: string, parse: (v: unknown) => T | undefined, enumValue = false): Tagged<T> {
  if (!own(data, key)) return { kind: 'missing' };
  const raw = data[key];
  if (raw === null) return { kind: 'null' };
  const value = parse(raw);
  if (value !== undefined) return { kind: 'value', value };
  return { kind: enumValue && typeof raw === 'string' ? 'unknown' : 'invalid' };
}

function enumeration<const T extends string>(data: Data, key: string, ...values: T[]) {
  return tag(data, key, (v) => values.find((value) => value === v), true);
}

function setIndex(data: Data, key: string, labels: string[]) {
  return tag(data, key, (v) => {
    const i = labels.findIndex((label) => label === v);
    return i >= 0 && labels.lastIndexOf(labels[i]) === i ? i : undefined;
  });
}

function common(data: Data, labels: string[]) {
  return {
    homeScore: tag(data, 'homeScore', count),
    awayScore: tag(data, 'awayScore', count),
    scoreOrientation: enumeration(data, 'scoreOrientation', 'venue', 'team-opponent'),
    period: setIndex(data, 'period', labels),
    gameClockMs: tag(data, 'gameClockMs', count),
    servingTeam: enumeration(data, 'servingTeam', 'home', 'away'),
    liveResetAt: tag(data, 'liveResetAt', time),
    liveResetEventId: tag(data, 'liveResetEventId', identifier),
    liveStatsVersion: tag(data, 'liveStatsVersion', count),
    liveStatsEpoch: tag(data, 'liveStatsEpoch', epoch)
  };
}

function projectGame(data: Data, labels: string[]) {
  const base = common(data, labels);
  const marker = base.liveResetEventId,
    reset = base.liveResetAt;
  const computed =
    marker.kind === 'invalid' || (marker.kind !== 'value' && reset.kind === 'invalid')
      ? ({ kind: 'invalid' } as const)
      : ({
          kind: 'value',
          value: getLiveStatsEpoch({
            liveResetEventId: marker.kind === 'value' ? marker.value : undefined,
            liveResetAt: epochMs(data.liveResetAt)
          }) as string
        } as const);
  return {
    ...base,
    computedEpoch: computed,
    sport: 'volleyball' as const,
    setIndices: labels.map((_, i) => i),
    opponentStatsPresent: own(data, 'opponentStats'),
    isHome: tag(data, 'isHome', bool),
    liveHasData: tag(data, 'liveHasData', bool),
    liveStartedAt: tag(data, 'liveStartedAt', time),
    scoreUpdatedAt: tag(data, 'scoreUpdatedAt', time),
    liveClockMs: tag(data, 'liveClockMs', count),
    liveClockRunning: tag(data, 'liveClockRunning', bool),
    liveClockUpdatedAt: tag(data, 'liveClockUpdatedAt', time),
    clockUpdatedAt: tag(data, 'clockUpdatedAt', time),
    liveClockPeriod: setIndex(data, 'liveClockPeriod', labels)
  };
}

function projectRow({ id, createdAt, data }: Row, labels: string[]) {
  return {
    ...common(data, labels),
    id,
    createdAt: exact(createdAt),
    eventId: tag(data, 'eventId', identifier),
    type: enumeration(
      data,
      'type',
      'volleyball',
      'undo',
      'reset',
      'period_change',
      'clock_start',
      'clock_pause',
      'clock_sync',
      'score_update',
      'stat',
      'note',
      'lineup'
    ),
    sport: enumeration(data, 'sport', 'volleyball'),
    source: enumeration(data, 'source', 'badge-score-controller'),
    outcome: enumeration(data, 'outcome', 'ace', 'service_error', 'home_point', 'away_point'),
    pointWinner: enumeration(data, 'pointWinner', 'home', 'away'),
    sideOut: tag(data, 'sideOut', bool),
    origin: 'unproven' as const
  };
}

type Row = { id: string; data: Data; createdAt: Timestamp; doc: Snapshot };
function feedDocs(snapshot: unknown, expected: unknown, db: unknown, path: string) {
  requireEvidence(snapshot instanceof sdk.QuerySnapshot);
  const page = snapshot as { query: unknown; metadata: unknown; docs: unknown[]; size: number };
  requireEvidence(confirmed(page.metadata) && page.query instanceof sdk.Query && sdk.queryEqual(page.query, expected));
  const { docs } = page;
  requireEvidence(Array.isArray(docs) && docs.length === page.size && docs.length <= 20);
  const seen = new Set<string>();
  return Array.from(docs, (doc) => {
    requireEvidence(doc instanceof sdk.DocumentSnapshot);
    const { id } = doc as Snapshot;
    requireEvidence(asciiId(id, 1500) && !seen.has(id));
    assertDoc(doc, sdk.doc(db, path, id));
    requireEvidence(doc.exists() === true);
    seen.add(id);
    return doc;
  });
}

function orderedRows(docs: Snapshot[]): Row[] {
  let previous: Row | undefined;
  return docs.map((doc) => {
    const data = doc.data();
    requireEvidence(map(data));
    const createdAt = timestamp(data.createdAt);
    requireEvidence(createdAt);
    const row = { id: doc.id, data, createdAt, doc };
    if (previous) {
      const order =
        previous.createdAt.seconds - createdAt.seconds ||
        previous.createdAt.nanoseconds - createdAt.nanoseconds ||
        (previous.id > row.id ? 1 : -1);
      requireEvidence(order > 0);
    }
    previous = row;
    return row;
  });
}

function validateFeed(attempt: Attempt, server: Delivery, watch: Delivery) {
  const { db, scope } = attempt;
  const path = `${authorityPaths(scope).game}/liveEvents`;
  const collection = sdk.collection(db, path);
  const target = sdk.query(collection, sdk.orderBy('createdAt', 'desc'), sdk.orderBy(sdk.documentId(), 'desc'), sdk.limit(20));
  const rows = orderedRows(feedDocs(server.page, target, db, path));
  const watched = orderedRows(feedDocs(watch.page, target, db, path));
  requireEvidence(rows.length === watched.length && rows.every((row, i) => sdk.snapshotEqual(row.doc, watched[i].doc)));
  const complete = rows.length < 20;
  if (complete) {
    const membership = sdk.query(collection, sdk.orderBy(sdk.documentId()), sdk.limit(20));
    const ids = new Set(rows.map((row) => row.id));
    for (const batch of [server, watch]) {
      const docs = feedDocs(batch.membership, membership, db, path);
      requireEvidence(docs.length === ids.size && docs.every((doc) => ids.has(doc.id)));
    }
  }
  return { rows: rows.reverse(), complete };
}

export function finishLegacyLivePlays(
  handle: object | undefined | null,
  context: LegacyLivePlaysContext,
  serverAfter: Delivery,
  watch: Delivery
) {
  try {
    const attempt = admissions.get(handle);
    requireEvidence(attempt && sameAttempt(attempt, sample(context)));
    const { game, labels, expiresAt } = validateAuthority(attempt, attempt.originals, context.now);
    validateAuthority(attempt, serverAfter, context.now);
    validateAuthority(attempt, watch, context.now);
    requireEvidence(equalAuthority(attempt.originals, serverAfter) && equalAuthority(attempt.originals, watch));
    const { rows, complete } = validateFeed(attempt, serverAfter, watch);
    const evidence = { game: projectGame(game, labels), rows: rows.map((row) => projectRow(row, labels)), complete, expiresAt };
    requireEvidence(sameAttempt(attempt, sample(context)) && context.now <= expiresAt - 1);
    return { ...evidence, baseline: baselines.create(attempt) };
  } catch {
    return null;
  }
}

export function sameLegacyLivePlaysBaseline(first: object | null | undefined, second: object | null | undefined): boolean {
  try {
    const a = baselines.get(first),
      b = baselines.get(second);
    return !!(a && b && sameAttempt(a, b) && equalAuthority(a.originals, b.originals));
  } catch {
    return false;
  }
}

export function getLivePlaysDisplayContext(baseline: object) {
  const attempt = baselines.get(baseline);
  if (!attempt) return null;
  const { game, team, config } = Object.fromEntries(
    ['game', 'team', 'config'].map((key) => [key, (attempt.originals[key as keyof Authority] as Snapshot).data() as Data])
  );
  const periods = config.periods || game.periods;
  if (periods != null && (!Array.isArray(periods) || periods.some((row) => {
    const label = map(row) ? row.label : row;
    return typeof label !== 'string' || !label.trim();
  }))) return null;
  const labels = (getSportPeriodLabels({ game, team, config }) as string[]).slice(0, 5);
  if (!labels.length || new Set(labels).size !== labels.length) return null;
  return { labels, live: game.liveStatus === 'live', scheduled: game.liveStatus === 'scheduled',
    untouched: [game.status, game.liveStatus].every((status) => status == null || status === 'scheduled') };
}

export function livePlaysCandidateHints(
  user: AuthUser | null, team: Record<string, unknown>,
  game: { id: string; livePlaysSportHint?: string; livePlaysBlocked?: boolean; status?: string | null; liveStatus?: string | null }, date: Date
) {
  return {
    livePlaysSportHint: game.livePlaysSportHint || (team.sport ? String(team.sport) : undefined),
    livePlaysManagerHint: !!user && Number.isFinite(date.getTime()) &&
      !game.livePlaysBlocked && isLegacyLivePlaysGame(game, game.id) && !getLiveScoreBlockReason({ ...game, date }, Date.now()) &&
      canManageLegacyLivePlays({ uid: user.uid, email: user.email, emailVerified: user.emailVerified === true },
        { isAdmin: user.isAdmin }, team, game)
  };
}

export function isLivePlaysCandidate(sportHint: string | undefined, config: { baseType?: string | null }) {
  return isVolleyballSport(resolveLiveSport({ game: { sport: sportHint }, config }));
}
