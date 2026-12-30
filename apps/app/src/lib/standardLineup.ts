import {
  fieldElapsed,
  getLiveStatsEpoch,
  getPeriodsForFormation,
  hasScorekeepingTeamAccess,
  isPlayingTimeExcluded,
  isTeamActive,
  restoreLineup,
  setFieldStatus,
  type LineupPartition
} from './adapters/legacyStandardLineup';
import { getLiveScoreBlockReason } from './liveScoreEligibility';
import { isScheduleDocumentId, isTeamScheduleGameId, normalizeScheduleDate } from './scheduleLogic';
import { isLegacyTrackingEngine } from './trackingEngine';

type Raw = Record<string, unknown>;
type Identity = { uid: string; email: string | null; emailVerified: boolean };
// The source must attest server-current, nonpending reads. This is not a rules check.
export type LineupDocument = { path: string; id: string; current: boolean; data: Raw | null };
type Collection = { complete: boolean; current: boolean; docs: LineupDocument[] };
type Detail = {
  teamId: string;
  id: string;
  complete: boolean;
  type: string;
  isDbGame: boolean;
  canUpdateScore: boolean;
  isCancelled?: boolean;
  isImported?: boolean;
  sourceType?: string;
  displayedPlayerIds: string[];
};
type ScopeInput = {
  now: number;
  auth: { current: boolean; identity: Identity | null };
  expected: { identity: Identity; teamId: string; gameId: string; configId: string; revision: ConfigRevision };
  role: LineupDocument;
  team: LineupDocument;
  game: LineupDocument;
  config: LineupDocument;
  roster: Collection;
  detail: Detail;
};
export type StandardLineupInput = ScopeInput & { history: Collection; previous?: LineupEvidence };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const object = (value: unknown): value is Raw => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const lower = (value: unknown) => text(value).toLowerCase();
const compare = <T extends bigint | string>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);
const lastOf = <T>(items: T[]): T | undefined => items[items.length - 1];
const msInNs = BigInt(1000000);
function instant(value: unknown): bigint | null {
  if (value instanceof Date) value = value.getTime();
  if (object(value)) {
    const { seconds, nanoseconds } = value;
    if (
      finite(seconds) &&
      Number.isSafeInteger(seconds) &&
      finite(nanoseconds) &&
      Number.isInteger(nanoseconds) &&
      nanoseconds >= 0 &&
      nanoseconds < 1e9
    ) {
      return BigInt(seconds) * BigInt(1e9) + BigInt(nanoseconds);
    }
  }
  return finite(value) && Number.isSafeInteger(Math.trunc(value))
    ? BigInt(Math.trunc(value)) * msInNs + BigInt(Math.round((value % 1) * 1e6))
    : null;
}

// Stable across independent snapshots; private so config contents cannot leak via the result or logs.
function revisionParts(value: unknown): unknown {
  if (value instanceof Date || (object(value) && typeof value.toMillis === 'function')) return ['instant', instant(value)?.toString()];
  if (Array.isArray(value)) return ['array', value.map(revisionParts)];
  if (object(value))
    return [
      'map',
      Object.keys(value)
        .sort()
        .map((key) => [key, revisionParts(value[key])])
    ];
  return [typeof value, typeof value === 'number' ? String(value) : value];
}
export class ConfigRevision {
  #value: string;
  constructor(data: Raw) {
    this.#value = JSON.stringify(revisionParts(data));
  }
  equals(other: ConfigRevision) {
    return this.#value === other.#value;
  }
}

const unavailable = { status: 'unavailable' } as const;
const uncertain = { status: 'uncertain' } as const;
const matchingDoc = (doc: LineupDocument, path: string, id: string): doc is LineupDocument & { data: Raw } =>
  doc?.current === true && doc.path === path && doc.id === id && object(doc.data);
function completeCollection(collection: Collection, parent: string) {
  return (
    collection.complete === true &&
    collection.current === true &&
    new Set(collection.docs.map(({ id }) => id)).size === collection.docs.length &&
    collection.docs.every((doc) => isScheduleDocumentId(doc.id) && matchingDoc(doc, parent + '/' + doc.id, doc.id))
  );
}
function fullManager(auth: Identity, role: Raw, team: Raw) {
  if (team.ownerId === auth.uid || role.isAdmin === true) return true;
  if (!auth.emailVerified || !auth.email) return false;
  const { ownerEmail = '', ownerEmailLower = '', ownerId = '', adminEmails } = team;
  const emailLower = auth.email.toLowerCase();
  const legacyOwner =
    ownerId === '' &&
    typeof ownerEmail === 'string' &&
    typeof ownerEmailLower === 'string' &&
    (!ownerEmail || !ownerEmailLower || ownerEmail.toLowerCase() === ownerEmailLower.toLowerCase()) &&
    [ownerEmail.toLowerCase(), ownerEmailLower.toLowerCase()].includes(emailLower);
  return (
    legacyOwner ||
    (Array.isArray(adminEmails) &&
      [auth.email, emailLower].some((email) =>
        ['', ' '].some((left) => ['', ' '].some((right) => adminEmails.includes(left + email + right)))
      ))
  );
}

export function checkStandardLineupScope(input: ScopeInput) {
  const { auth, expected, role, team, game, config, roster, detail, now } = input;
  const { teamId, gameId, configId, identity } = expected;
  if (!auth.identity) return unavailable;
  if (
    auth.current !== true ||
    auth.identity.uid !== identity.uid ||
    auth.identity.email !== identity.email ||
    auth.identity.emailVerified !== identity.emailVerified ||
    !finite(now)
  )
    return uncertain;
  if (
    !isScheduleDocumentId(identity.uid) ||
    !isScheduleDocumentId(teamId) ||
    !isTeamScheduleGameId(gameId) ||
    !isScheduleDocumentId(configId)
  )
    return unavailable;
  const teamPath = 'teams/' + teamId;
  const gamePath = teamPath + '/games/' + gameId;
  if (
    detail.teamId !== teamId ||
    detail.id !== gameId ||
    detail.complete !== true ||
    !matchingDoc(role, 'users/' + identity.uid, identity.uid) ||
    !matchingDoc(team, teamPath, teamId) ||
    !matchingDoc(game, gamePath, gameId)
  )
    return uncertain;
  const g = game.data;
  const date = typeof g.date === 'string' || finite(g.date) || object(g.date) ? normalizeScheduleDate(g.date) : null;
  if (
    detail.type !== 'game' ||
    detail.isDbGame !== true ||
    detail.canUpdateScore !== true ||
    detail.isCancelled ||
    detail.isImported ||
    (detail.sourceType && detail.sourceType !== 'db') ||
    !isTeamActive(team.data) ||
    (g.type != null && g.type !== 'game') ||
    !isLegacyTrackingEngine(g.trackingEngine) ||
    g.sourceMetadata ||
    g.registrationSource ||
    ['calendar', 'registration'].includes(lower(g.source)) ||
    g.badgeScoreControl ||
    ['cancelled', 'isCancelled', 'deleted', 'isDeleted'].some((key) => g[key] === true) ||
    [g.status, g.liveStatus].some((status) => ['cancelled', 'canceled', 'deleted'].includes(lower(status))) ||
    !date ||
    getLiveScoreBlockReason({ ...g, date }, now) ||
    !fullManager(auth.identity, role.data, team.data) ||
    !hasScorekeepingTeamAccess({ ...auth.identity, isAdmin: role.data.isAdmin === true }, team.data, g)
  )
    return unavailable;
  if (
    g.statTrackerConfigId !== configId ||
    !matchingDoc(config, 'statTrackerConfigs/' + configId, configId) ||
    (config.data.columns !== undefined && !Array.isArray(config.data.columns)) ||
    !expected.revision.equals(new ConfigRevision(config.data)) ||
    !completeCollection(roster, teamPath + '/players')
  )
    return uncertain;
  const players = roster.docs
    .filter(({ data }) => data?.active !== false && data?.archived !== true && (!data?.status || data.status === 'active'))
    .map(({ id }) => ({ id }));
  const displayed = new Set(detail.displayedPlayerIds);
  if (displayed.size !== players.length || players.some(({ id }) => !displayed.has(id))) return uncertain;
  return { status: 'eligible' as const, gamePath, players };
}

function readClock(game: Raw, now: number, cutoff: bigint | null, hasPlay: boolean) {
  const duration = game.liveClockMs ?? game.gameClockMs;
  const persistedClockMs = duration === undefined ? 0 : duration;
  const running = game.liveClockRunning === true;
  const primaryPeriod = game.liveClockPeriod;
  const periodValue = primaryPeriod == null || (typeof primaryPeriod === 'string' && !primaryPeriod.trim()) ? game.period : primaryPeriod;
  const rawAnchor = game.liveClockUpdatedAt ?? game.clockUpdatedAt;
  const anchor = instant(rawAnchor);
  const nowNs = instant(now);
  if (
    nowNs === null ||
    !finite(persistedClockMs) ||
    persistedClockMs < 0 ||
    (game.liveClockRunning !== undefined && typeof game.liveClockRunning !== 'boolean') ||
    (periodValue != null && typeof periodValue !== 'string') ||
    (rawAnchor != null && anchor === null) ||
    (running && (duration == null || anchor === null || anchor <= BigInt(0) || anchor > nowNs)) ||
    (cutoff !== null && (running || persistedClockMs > 0) && (anchor === null || anchor < cutoff))
  )
    return null;
  const period = text(periodValue) || getPeriodsForFormation(game.gamePlan || game.rotationPlan || game)[0] || 'H1';
  const fresh =
    !running &&
    persistedClockMs === 0 &&
    !hasPlay &&
    game.liveHasData !== true &&
    [game.status, game.liveStatus].every((status) => ['', 'scheduled'].includes(lower(status)));
  const effectiveClockMs = persistedClockMs + (running && anchor !== null ? Number(nowNs - anchor) / 1e6 : 0);
  return Number.isFinite(effectiveClockMs) ? { persistedClockMs, effectiveClockMs, running, period, fresh } : null;
}

const isLineup = (type: unknown) => type === 'lineup' || type === 'substitution' || type === 'sub';
const idList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isScheduleDocumentId);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

function readBoundary(game: Raw) {
  const cutoff = instant(game.liveResetAt);
  const resetId = game.liveResetEventId ?? '';
  if (
    (game.liveResetAt != null && (cutoff === null || cutoff <= BigInt(0))) ||
    (resetId !== '' && (!isScheduleDocumentId(resetId) || cutoff === null))
  )
    return null;
  return { cutoff, resetId, key: JSON.stringify([cutoff?.toString(), resetId]) };
}

function readRows(game: Raw, { cutoff, resetId }: NonNullable<ReturnType<typeof readBoundary>>, docs: LineupDocument[]) {
  const epoch = getLiveStatsEpoch(
    cutoff === null ? game : { ...game, liveResetAt: { toMillis: () => Number(cutoff / msInNs) + Number(cutoff % msInNs) / 1e6 } }
  );
  const rows = [];
  for (const doc of docs) {
    const data = doc.data!;
    const at = instant(data.createdAt);
    if (at === null || at <= BigInt(0)) return null;
    if (cutoff !== null && at < cutoff) continue;
    if (data.liveStatsEpoch !== undefined && data.liveStatsEpoch !== epoch) return null;
    // The document establishes the cutoff; a late marker is only an acknowledgment.
    if (data.type === 'reset' && doc.id === resetId) continue;
    if (at === cutoff || data.type === 'reset' || doc.id === resetId) return null;
    rows.push({ id: doc.id, at, data });
  }
  rows.sort((a, b) => compare(a.at, b.at) || compare(a.id, b.id));
  return rows;
}

type Sample = { id: string; at: bigint; ms: number; on: string[] };
type Observation = { min: number; max: number | null; on: string[] };
type Gap = { agreed?: Sample; lastOn?: string[]; missing: Observation[]; lostAnchor?: boolean };
export class LineupEvidence {
  #key: string;
  #revision: ConfigRevision;
  #gap: Gap;
  constructor(key: string, revision: ConfigRevision, gap: Gap) {
    this.#key = key;
    this.#revision = revision;
    this.#gap = gap;
  }
  forScope(key: string, revision: ConfigRevision): Gap | undefined {
    if (key === this.#key && revision.equals(this.#revision)) return this.#gap;
  }
}

function reconcileGap(previous: Gap | undefined, samples: Sample[], on: string[], ms: number | null, conflict: boolean): Gap {
  const tail = lastOf(samples);
  const missing = [...(previous?.missing ?? [])];
  const agreed =
    previous?.agreed ??
    (conflict
      ? samples
          .slice()
          .reverse()
          .find((sample) => sameSet(sample.on, on))
      : undefined);
  // In event-first delivery the document can still be the last agreed partition.
  const observed = lastOf(missing)?.on ?? agreed?.on ?? previous?.lastOn;
  const lastOn = [...on];
  if (
    (conflict && (!observed || !sameSet(on, observed))) ||
    (observed && !sameSet(on, observed) && (missing.length || (!tail && previous?.lastOn)))
  ) {
    // A subsequent return to the original partition does not undo a known missing change.
    missing.push({ min: agreed?.ms ?? 0, max: ms, on: [...on] });
  }
  let index = agreed
    ? samples.findIndex((row) => row.id === agreed.id && row.at === agreed.at && row.ms === agreed.ms && sameSet(row.on, agreed.on))
    : -1;
  if (!agreed || index >= 0) {
    for (const observation of missing) {
      index = samples.findIndex(
        (row, i) =>
          i > index &&
          row.ms >= observation.min &&
          (observation.max === null || row.ms <= observation.max) &&
          sameSet(row.on, observation.on)
      );
      if (index < 0) return { agreed, missing, lastOn };
    }
    if (!conflict) return { agreed: tail ?? agreed, missing: [], lastOn };
  }
  return { agreed, missing, lastOn, lostAnchor: !!agreed && index < 0 };
}

type PlayerTime = { status: 'unknown' } | { status: 'recorded' | 'partial'; ms: number; text: string };
const pad = (value: number) => String(value).padStart(2, '0');
const format = (ms: number) => pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60);
type Confirmed = {
  status: 'confirmed';
  scope: { uid: string; teamId: string; gameId: string; configId: string; revision: ConfigRevision; attempt: string };
  selection: LineupPartition;
  clock: NonNullable<ReturnType<typeof readClock>>;
} & ({ timeStatus: 'excluded'; time?: never } | { timeStatus: 'included'; time: Record<string, PlayerTime> });

export function readStandardLineup(input: StandardLineupInput): {
  result: Confirmed | typeof unavailable | typeof uncertain;
  evidence?: LineupEvidence;
} {
  const scope = checkStandardLineupScope(input);
  if (scope.status !== 'eligible') return { result: scope };
  const { gamePath, players } = scope;
  const game = input.game.data!;
  const team = input.team.data!;
  const boundary = readBoundary(game);
  if (!boundary) return { result: uncertain };
  const { cutoff, key } = boundary;
  const { identity, revision, teamId, gameId, configId } = input.expected;
  const scopeKey = JSON.stringify([
    identity.uid,
    identity.email,
    identity.emailVerified,
    gamePath,
    configId,
    players.map(({ id }) => id).sort(),
    key
  ]);
  const previous = input.previous?.forScope(scopeKey, revision);
  const retain = previous && input.previous;
  const rows = completeCollection(input.history, gamePath + '/liveEvents') ? readRows(game, boundary, input.history.docs) : null;
  if (!rows) return { result: uncertain, evidence: retain };
  const clock = readClock(
    game,
    input.now,
    cutoff,
    !!previous?.lastOn ||
      !!previous?.missing.length ||
      rows.some(
        ({ data }) =>
          isLineup(data.type) ||
          data.type === 'clock_start' ||
          data.type === 'clock_pause' ||
          (finite(data.gameClockMs) && data.gameClockMs > 0)
      )
  );
  const lineup = game.liveLineup;
  if (
    lineup === undefined
      ? !clock?.fresh
      : !object(lineup) || !idList(lineup.onCourt) || (lineup.bench !== undefined && !idList(lineup.bench))
  )
    return { result: uncertain, evidence: retain };
  const partition = (onCourt: string[]) => restoreLineup({ liveLineup: { onCourt }, roster: players });
  const selection = partition(object(lineup) && idList(lineup.onCourt) ? lineup.onCourt : []);
  const state = Object.create(null) as Parameters<typeof setFieldStatus>[0];
  const samples: Sample[] = [];
  let damaged = false;
  let zeroStart = false;
  let lastMs = 0;
  let latestPartition: string[] | undefined;
  for (const { id, at, data } of rows) {
    const lineupRow = isLineup(data.type);
    if (!lineupRow && data.type !== 'clock_start' && data.type !== 'clock_pause') continue;
    const on = lineupRow && idList(data.onCourt) ? partition(data.onCourt).onCourt : undefined;
    if (on) latestPartition = on;
    const ms = data.gameClockMs;
    if (!finite(ms) || ms < lastMs || (clock && ms > clock.effectiveClockMs)) {
      damaged = true;
      continue;
    }
    lastMs = ms;
    if (data.type === 'clock_start' && ms === 0) zeroStart = true;
    if (!lineupRow) continue;
    if (!on) {
      damaged = true;
      continue;
    }
    const last = lastOf(samples);
    // Classic startLiveBroadcast republishes this snapshot on reopen, even without a lineup change.
    const broadcastSnapshot = data.type === 'lineup' && data.description === 'Lineup set';
    if (last && last.ms !== ms && sameSet(last.on, on) && !broadcastSnapshot) damaged = true;
    samples.push({ id, at, ms, on });
    for (const player of players) setFieldStatus(state, player.id, on.includes(player.id) ? 'onField' : 'bench', ms);
  }
  const tail = lastOf(samples);
  const conflict = !!latestPartition && !sameSet(latestPartition, selection.onCourt);
  // A readable partition can establish a gap even without a usable clock bound.
  const gap = clock?.fresh ? { missing: [] } : reconcileGap(previous, samples, selection.onCourt, clock?.effectiveClockMs ?? null, conflict);
  const evidence = new LineupEvidence(scopeKey, revision, gap);
  if (!clock || conflict) return { result: uncertain, evidence };

  const base = {
    status: 'confirmed' as const,
    scope: { uid: identity.uid, teamId, gameId, configId, revision, attempt: key },
    clock,
    selection
  };
  if (isPlayingTimeExcluded({ team, game })) return { result: { ...base, timeStatus: 'excluded' }, evidence };
  const time = Object.fromEntries(
    players.map(({ id }): [string, PlayerTime] => {
      if (damaged || gap.lostAnchor || gap.missing.length || (!tail && !clock.fresh)) return [id, { status: 'unknown' }];
      const ms = fieldElapsed(state, id, clock.effectiveClockMs);
      return [id, { status: clock.fresh || (zeroStart && samples[0]?.ms === 0) ? 'recorded' : 'partial', ms, text: format(ms) }];
    })
  );
  return { result: { ...base, timeStatus: 'included', time }, evidence };
}
