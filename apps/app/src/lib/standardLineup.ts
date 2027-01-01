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
export type StandardLineupInput = ScopeInput & { history: Collection };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const object = (value: unknown): value is Raw => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const lower = (value: unknown) => text(value).toLowerCase();
const compare = <T extends bigint | string>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);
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

const activePlayers = (roster: Collection) =>
  roster.docs
    .filter(({ data }) => data?.active !== false && data?.archived !== true && (!data?.status || data.status === 'active'))
    .map(({ id }) => ({ id }));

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
    !matchingDoc(role, 'users/' + identity.uid, identity.uid) ||
    !matchingDoc(team, teamPath, teamId) ||
    !matchingDoc(game, gamePath, gameId)
  )
    return uncertain;
  const g = game.data;
  const date = typeof g.date === 'string' || finite(g.date) || object(g.date) ? normalizeScheduleDate(g.date) : null;
  if (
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
  if (detail.teamId !== teamId || detail.id !== gameId || detail.complete !== true) return uncertain;
  if (
    detail.type !== 'game' ||
    detail.isDbGame !== true ||
    detail.canUpdateScore !== true ||
    detail.isCancelled ||
    detail.isImported ||
    (detail.sourceType && detail.sourceType !== 'db')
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
  const players = activePlayers(roster);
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
  let damaged = false;
  for (const doc of docs) {
    const data = doc.data!;
    const at = instant(data.createdAt);
    if (at === null || at <= BigInt(0)) {
      if (data.type === 'reset' || doc.id === resetId) return null;
      damaged = true;
      continue;
    }
    if (cutoff !== null && at < cutoff) continue;
    const wrongEpoch = data.liveStatsEpoch !== undefined && data.liveStatsEpoch !== epoch;
    const isReset = data.type === 'reset' || doc.id === resetId;
    // The document establishes the cutoff; a late marker is only an acknowledgment.
    if (data.type === 'reset' && doc.id === resetId && !wrongEpoch) continue;
    if (at === cutoff || isReset) return null;
    if (wrongEpoch) {
      damaged = true;
      continue;
    }
    rows.push({ id: doc.id, at, data });
  }
  rows.sort((a, b) => compare(a.at, b.at) || compare(a.id, b.id));
  return { rows, damaged };
}

// Replay only this attempt, in server order. Reject the entire timeline on
// the first contradiction rather than guessing which event to discard.
function replayHistory(
  rows: NonNullable<ReturnType<typeof readRows>>['rows'],
  players: { id: string }[],
  selection: LineupPartition,
  clockMs: number
) {
  const state = Object.create(null) as Parameters<typeof setFieldStatus>[0];
  let firstMs: number | undefined;
  let lastOn: string[] | undefined;
  let lastLineupMs = 0;
  let lastMs = 0;
  let zeroStart = false;
  for (const { data } of rows) {
    const { type, gameClockMs: ms, description } = data;
    if (!finite(ms) || ms < lastMs || ms > clockMs) return null;
    lastMs = ms;

    if (type === 'clock_start' && ms === 0) zeroStart = true;
    if (!isLineup(type)) continue;

    const { onCourt, bench: reportedBench } = data;
    if (!idList(onCourt)) return null;
    if (reportedBench !== undefined) {
      if (!idList(reportedBench)) return null;
      // Full snapshots must agree before normalization can hide contradictions.
      // Historical players may no longer be active, but every active player
      // must be represented exactly once.
      const listed = new Set([...onCourt, ...reportedBench]);
      if (listed.size !== onCourt.length + reportedBench.length || players.some(({ id }) => !listed.has(id))) return null;
    }
    const { onCourt: on } = restoreLineup({ liveLineup: { onCourt }, roster: players });

    // Only known producer broadcasts explain an unchanged set at a later clock.
    const broadcast =
      type === 'lineup' &&
      (description === 'Lineup set' ||
        (description === 'Lineup updated' && reportedBench !== undefined) ||
        (description === 'Lineup auto-filled' && on.length < 5 && on.length === players.length) ||
        (description === 'Lineup cleared' && on.length === 0));
    if (lastOn && lastLineupMs !== ms && sameSet(lastOn, on) && !broadcast) return null;
    firstMs ??= ms;
    lastOn = on;
    lastLineupMs = ms;
    for (const { id } of players) setFieldStatus(state, id, on.includes(id) ? 'onField' : 'bench', ms);
  }
  if (!lastOn || !sameSet(lastOn, selection.onCourt)) return null;
  return { state, hasRecordedStart: zeroStart && firstMs === 0 };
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

export function readStandardLineup(input: StandardLineupInput): { result: Confirmed | typeof unavailable | typeof uncertain } {
  const scope = checkStandardLineupScope(input);
  if (scope.status !== 'eligible') return { result: scope };

  const { identity, revision, teamId, gameId, configId } = input.expected;
  const { gamePath, players } = scope;
  const game = input.game.data!;
  const team = input.team.data!;
  const boundary = readBoundary(game);
  if (!boundary) return { result: uncertain };

  const historyComplete = completeCollection(input.history, gamePath + '/liveEvents');
  const history = historyComplete ? readRows(game, boundary, input.history.docs) : null;
  // A conflicting reset cannot establish which attempt the document describes.
  if (historyComplete && !history) return { result: uncertain };
  const hasPlay =
    !!history?.damaged ||
    !!history?.rows.some(
      ({ data }) =>
        isLineup(data.type) ||
        data.type === 'clock_start' ||
        data.type === 'clock_pause' ||
        (finite(data.gameClockMs) && data.gameClockMs > 0)
    );
  const clock = readClock(game, input.now, boundary.cutoff, hasPlay);
  if (!clock) return { result: uncertain };
  const lineup = game.liveLineup;
  if (
    lineup === undefined
      ? !clock.fresh || !history
      : !object(lineup) || !idList(lineup.onCourt) || (lineup.bench !== undefined && !idList(lineup.bench))
  )
    return { result: uncertain };

  const selection = restoreLineup({
    liveLineup: { onCourt: object(lineup) && idList(lineup.onCourt) ? lineup.onCourt : [] },
    roster: players
  });
  const base = {
    status: 'confirmed' as const,
    scope: { uid: identity.uid, teamId, gameId, configId, revision, attempt: boundary.key },
    clock,
    selection
  };
  if (isPlayingTimeExcluded({ team, game })) return { result: { ...base, timeStatus: 'excluded' } };

  const replay = history && !history.damaged && replayHistory(history.rows, players, selection, clock.effectiveClockMs);
  const freshZero = clock.fresh && history && !history.damaged && history.rows.length === 0;
  const time = Object.fromEntries(
    players.map(({ id }): [string, PlayerTime] => {
      if (freshZero) return [id, { status: 'recorded', ms: 0, text: '00:00' }];
      if (!replay) return [id, { status: 'unknown' }];
      const ms = fieldElapsed(replay.state, id, clock.effectiveClockMs);
      return [id, { status: replay.hasRecordedStart ? 'recorded' : 'partial', ms, text: format(ms) }];
    })
  );
  return { result: { ...base, timeStatus: 'included', time } };
}
