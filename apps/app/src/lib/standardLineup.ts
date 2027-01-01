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
  return Number.isFinite(effectiveClockMs) ? { persistedClockMs, effectiveClockMs, running, period, fresh, anchor } : null;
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

type Sample = { id: string; at: bigint; ms: number; on: string[] };
type Observation = {
  ms: number | null;
  on: string[];
  runningFrom?: { ms: number; at: bigint };
  eventFirst?: Sample[];
  refreshTail?: Sample;
  documentFirst?: Sample;
};
type EvidenceScope = { key: string; revision: ConfigRevision; attempt?: string; roster?: string };
type ReplayRow = { at: bigint; ms: number; type: string; on?: string[]; description?: string };
type ReplayEvidence = { agreed?: Sample; witnessedRows?: ReadonlyMap<string, ReplayRow>; observations: Observation[] };

export class LineupEvidence {
  #scope: EvidenceScope;
  #replay: ReplayEvidence;
  constructor(scope: EvidenceScope, replay: ReplayEvidence) {
    this.#scope = scope;
    this.#replay = replay;
  }

  forScope({ key, revision, attempt, roster }: EvidenceScope): ReplayEvidence | undefined {
    if (
      key === this.#scope.key &&
      revision.equals(this.#scope.revision) &&
      (attempt === undefined || attempt === this.#scope.attempt) &&
      (roster === undefined || roster === this.#scope.roster)
    )
      return this.#replay;
  }
}

const rosterKey = (players: { id: string }[]) => JSON.stringify(players.map(({ id }) => id).sort());

// A retry may not know every part of the scope yet. Keep only opaque evidence, never an actionable result.
function retainDuringRefresh(input: StandardLineupInput, scope: EvidenceScope) {
  const { auth, expected, role, team, game, config, roster, detail, previous } = input;
  const { identity, teamId, gameId, configId, revision } = expected;
  const teamPath = 'teams/' + teamId;
  const gamePath = teamPath + '/games/' + gameId;
  const configPath = 'statTrackerConfigs/' + configId;
  const rolePath = 'users/' + identity.uid;
  if (
    !previous ||
    auth.identity?.uid !== identity.uid ||
    auth.identity.email !== identity.email ||
    auth.identity.emailVerified !== identity.emailVerified ||
    role.id !== identity.uid ||
    role.path !== rolePath ||
    team.id !== teamId ||
    team.path !== teamPath ||
    game.id !== gameId ||
    game.path !== gamePath ||
    config.id !== configId ||
    config.path !== configPath ||
    detail.teamId !== teamId ||
    detail.id !== gameId ||
    [role, team, game, config].some((doc) => doc.current && doc.data === null) ||
    (matchingDoc(config, configPath, configId) && !revision.equals(new ConfigRevision(config.data)))
  )
    return;
  if (matchingDoc(game, gamePath, gameId)) {
    if (game.data.statTrackerConfigId !== configId) return;
    scope.attempt = readBoundary(game.data)?.key;
  }
  if (completeCollection(roster, teamPath + '/players')) scope.roster = rosterKey(activePlayers(roster));
  if (previous.forScope(scope)) return previous;
}

const sameSample = (a: Sample, b: Sample) => a.id === b.id && a.at === b.at && a.ms === b.ms && sameSet(a.on, b.on);

const sameOptionalSample = (a: Sample | undefined, b: Sample | undefined) => (a && b ? sameSample(a, b) : a === b);
const sameBatch = (a: Sample[] | undefined, b: Sample[] | undefined) =>
  a && b ? a.length === b.length && a.every((sample, index) => sameSample(sample, b[index])) : a === b;

// Only compare replay inputs. Unrelated event payload changes do not affect stints.
const sameReplayRow = (a: ReplayRow, b: ReplayRow) =>
  a.at === b.at &&
  a.ms === b.ms &&
  a.type === b.type &&
  a.description === b.description &&
  (a.on && b.on ? sameSet(a.on, b.on) : a.on === b.on);

function containsWitnessedRows(previous: ReadonlyMap<string, ReplayRow>, current: ReadonlyMap<string, ReplayRow>) {
  for (const [id, before] of previous) {
    const row = current.get(id);
    if (!row || !sameReplayRow(row, before)) return false;
  }
  return true;
}

function witnessCandidates(rows: ReadonlyMap<string, ReplayRow>, previous: ReadonlyMap<string, ReplayRow> | undefined) {
  const ordered = [
    ...Array.from(rows, ([id, row]) => ({ id, row, witnessed: false })),
    ...Array.from(previous ?? [], ([id, row]) => ({ id, row, witnessed: true }))
  ].sort((a, b) => compare(a.row.at, b.row.at) || compare(a.id, b.id) || Number(b.witnessed) - Number(a.witnessed));

  // Already witnessed rows anchor server order even if absent in this delivery.
  // A new row below that floor must not disqualify an earlier witness.
  const rejected = new Set<string>();
  let floor = 0;
  for (const { id, row, witnessed } of ordered) {
    if (witnessed) floor = Math.max(floor, row.ms);
    else if (row.ms < floor) rejected.add(id);
  }

  // Among new rows, an earlier overshoot cannot erase a later, lower transition.
  // This applies whether the document clock is behind, caught up, or unusable.
  // A monotonic event-first batch may still extend past the document clock.
  let ceiling = Infinity;
  for (const { id, row, witnessed } of ordered.reverse()) {
    if (witnessed) ceiling = Math.min(ceiling, row.ms);
    else if (!rejected.has(id)) {
      if (row.ms > ceiling) rejected.add(id);
      else ceiling = row.ms;
    }
  }
  const candidates = new Map([...rows].filter(([id]) => !rejected.has(id)));
  return { candidates, rejected };
}

function retainWitnessedRows(previous: ReadonlyMap<string, ReplayRow> | undefined, candidates: ReadonlyMap<string, ReplayRow>) {
  const retained = new Map(previous);
  const absent = [...retained].filter(([id]) => !candidates.has(id)).map(([, row]) => row);
  for (const [id, row] of candidates) {
    // An apparent re-key of a missing row is not a second witness. It cannot
    // satisfy the original ID, but it must not prevent recovery of that ID.
    if (!retained.has(id) && !absent.some((before) => sameReplayRow(row, before))) retained.set(id, row);
  }
  return retained;
}

type PauseBoundary = { at: bigint; resumedAt?: bigint };

// A pause can arrive after a read extrapolated past it. Cap only the extrapolated
// portion for replay; keep all observed partitions and never rewrite a stored clock.
function boundExtrapolatedClocks(
  observations: Observation[],
  pauses: Map<number, PauseBoundary>,
  clockEvents: { at: bigint; ms: number; paused: boolean }[]
) {
  let nextRunning: { from: NonNullable<Observation['runningFrom']>; ms: number } | undefined;
  let runningLimit: number | undefined;
  let stoppedAt: number | null = null;
  return observations
    .slice()
    .reverse()
    .map((observation) => {
      const { ms, runningFrom } = observation;
      if (ms === null || !runningFrom) {
        nextRunning = undefined;
        runningLimit = undefined;
        if (ms !== null) stoppedAt = ms;
        return observation;
      }
      const newAnchor = !nextRunning || nextRunning.from.at !== runningFrom.at || nextRunning.from.ms !== runningFrom.ms;
      if (newAnchor) {
        const next = nextRunning;
        // Classic can publish a running anchor before its local timer starts.
        // Trim only extrapolation across a newer running sample in the same run.
        // Pause/restart has its own corroboration rules below.
        runningLimit =
          next &&
          next.from.at > runningFrom.at &&
          next.from.ms >= runningFrom.ms &&
          !clockEvents.some(
            (event) => event.at >= runningFrom.at && event.at <= next.from.at && (event.paused || event.ms > runningFrom.ms)
          )
            ? next.ms
            : undefined;
      }
      const pause = stoppedAt === null ? undefined : pauses.get(stoppedAt);
      const limit = stoppedAt;
      if (newAnchor) {
        // A reconnect can skip the stopped document and the initial resume
        // sample. Find the latest stop before this running anchor; don't leap
        // over an unmatched stop to use an older Pause → Start pair.
        let prior: [number, PauseBoundary] | undefined;
        for (const entry of pauses) {
          if (entry[0] > runningFrom.ms || entry[1].at >= runningFrom.at) break;
          prior = entry;
        }
        // The exact resume sample can be saved before Start is published.
        // A later sample must follow the Start in both game and wall time.
        if (prior && prior[1].resumedAt !== undefined && (prior[0] === runningFrom.ms || prior[1].resumedAt <= runningFrom.at)) {
          // Keep any later bound for other observations of this run. The
          // scan below picks the first completed pause after each anchor.
          stoppedAt = Math.max(stoppedAt ?? prior[0], prior[0]);
        }
      }
      let bounded = runningLimit === undefined ? ms : Math.min(ms, runningLimit);
      if (limit !== null && pause && pause.at >= runningFrom.at && runningFrom.ms <= limit) {
        // The confirmed stop is an upper bound. The first completed pause
        // after this anchor ended its run, even across many missed documents.
        let endOfRun = limit;
        for (const [end, boundary] of pauses) {
          if (end >= limit) break;
          if (boundary.resumedAt !== undefined && boundary.at >= runningFrom.at && end >= runningFrom.ms) {
            endOfRun = end;
            break;
          }
        }
        bounded = Math.min(bounded, endOfRun);
      }
      nextRunning = { from: runningFrom, ms: bounded };
      return bounded < ms ? { ...observation, ms: bounded } : observation;
    })
    .reverse();
}

function replayMatches(observations: Observation[], samples: Sample[]) {
  let index = 0;
  let earliest = 0;
  let latestObserved = 0;
  let latestPersisted = 0;
  const sampleIndices = new Map(samples.map(({ id }, position) => [id, position]));
  let runEnd = 0;
  let runEndMs = 0;
  for (const [position, { ms: observedMs, on, eventFirst, documentFirst, refreshTail, runningFrom }] of observations.entries()) {
    if (position === runEnd) {
      runEndMs = observedMs ?? 0;
      do {
        runEnd++;
        if (!observations[runEnd] || !sameSet(observations[runEnd].on, on)) break;
        runEndMs = observations[runEnd].ms ?? runEndMs;
      } while (runEnd < observations.length);
    }
    if (observedMs !== null) {
      const persisted = runningFrom?.ms ?? observedMs;
      if (observedMs < latestObserved || persisted < latestPersisted || observedMs < persisted) return false;
      latestObserved = observedMs;
      latestPersisted = persisted;
    }
    let ms = observedMs;
    if (eventFirst) {
      // Reconcile the suffix aligned with the lagging document. The separate
      // witness map also covers rows before this alignment point.
      const before = sampleIndices.get(eventFirst[0].id);
      if (
        before === undefined ||
        before < index ||
        !eventFirst.every((sample, offset) => samples[before + offset] && sameSample(samples[before + offset], sample))
      )
        return false;
      index = before;
      ms = eventFirst[1].ms;
    } else if (refreshTail && ms !== null) {
      // A refresh did not certify history through this document clock. An
      // unchanged document can lag the first successor of its confirmed tail.
      const before = sampleIndices.get(refreshTail.id);
      if (before !== undefined && before >= index && sameSample(samples[before], refreshTail)) {
        const next = samples[before + 1];
        if (next && next.ms <= ms && !sameSet(next.on, on)) {
          index = before;
          ms = next.ms;
        }
      }
    } else if (documentFirst && ms !== null) {
      // Classic samples the running clock for the event only after saving the lineup.
      // Allow that later clock only for the next transition after the witnessed tail,
      // and only if the same document partition was still observed at or past it.
      const before = sampleIndices.get(documentFirst.id);
      if (before !== undefined && sameSample(samples[before], documentFirst)) {
        const next = samples[before + 1];
        if (next && before + 1 >= index && next.ms > ms && next.ms <= runEndMs && sameSet(next.on, on)) {
          index = before + 1;
          ms = next.ms;
        }
      }
    }
    if (ms !== null && ms < earliest) return false;
    // A matching document prefix can precede the first available lineup.
    // It constrains the partition but never starts a stint before the sample.
    if (!eventFirst && !documentFirst && index === 0 && ms !== null && samples[0] && ms < samples[0].ms) {
      if (!sameSet(samples[0].on, on)) return false;
      earliest = ms;
      continue;
    }
    for (; index < samples.length; index++) {
      const row = samples[index];
      const end = samples[index + 1]?.ms ?? Infinity;
      if (ms !== null && row.ms > ms) return false;
      // Both sides of a substitution can be read at the same clock (e.g. paused or event-first).
      const at = ms ?? Math.max(earliest, row.ms);
      if (at <= end && sameSet(row.on, on)) {
        earliest = at;
        break;
      }
    }
    if (index === samples.length) return false;
  }
  return true;
}

type PlayerTime = { status: 'unknown' } | { status: 'recorded' | 'partial'; ms: number; text: string };
const pad = (value: number) => String(value).padStart(2, '0');
const format = (ms: number) => pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60);
type Confirmed = {
  status: 'confirmed';
  scope: { uid: string; teamId: string; gameId: string; configId: string; revision: ConfigRevision; attempt: string };
  selection: LineupPartition;
  clock: Omit<NonNullable<ReturnType<typeof readClock>>, 'anchor'>;
} & ({ timeStatus: 'excluded'; time?: never } | { timeStatus: 'included'; time: Record<string, PlayerTime> });

export function readStandardLineup(input: StandardLineupInput): {
  result: Confirmed | typeof unavailable | typeof uncertain;
  evidence?: LineupEvidence;
} {
  const scope = checkStandardLineupScope(input);
  const { identity, revision, teamId, gameId, configId } = input.expected;
  const evidenceScope: EvidenceScope = {
    key: JSON.stringify([identity.uid, identity.email, identity.emailVerified, teamId, gameId, configId]),
    revision
  };
  if (scope.status === 'unavailable') return { result: scope };
  if (scope.status === 'uncertain') return { result: scope, evidence: retainDuringRefresh(input, evidenceScope) };
  const { gamePath, players } = scope;
  const game = input.game.data!;
  const team = input.team.data!;
  const boundary = readBoundary(game);
  if (!boundary) return { result: uncertain, evidence: retainDuringRefresh(input, evidenceScope) };
  const { cutoff, key } = boundary;
  evidenceScope.attempt = key;
  evidenceScope.roster = rosterKey(players);
  const previous = input.previous?.forScope(evidenceScope);
  const retain = previous && input.previous;
  const history = completeCollection(input.history, gamePath + '/liveEvents') ? readRows(game, boundary, input.history.docs) : null;
  const rows = history?.rows;
  const partition = (onCourt: string[]) => restoreLineup({ liveLineup: { onCourt }, roster: players });
  const shapedRows = new Map<string, ReplayRow>();
  const replay = (history?.rows ?? []).flatMap(({ id, at, data }) => {
    const { type, gameClockMs: ms } = data;
    const lineupRow = isLineup(type);
    if (!lineupRow && type !== 'clock_start' && type !== 'clock_pause') return [];
    const on = lineupRow && idList(data.onCourt) ? partition(data.onCourt).onCourt : undefined;
    const description =
      type === 'lineup' &&
      (data.description === 'Lineup set' ||
        data.description === 'Lineup updated' ||
        data.description === 'Lineup auto-filled' ||
        data.description === 'Lineup cleared')
        ? data.description
        : undefined;
    if (finite(ms) && ms >= 0 && (!lineupRow || on)) shapedRows.set(id, { at, ms, type: String(type), on, description });
    return [{ id, at, ms, type: String(type), on, description, lineupRow }];
  });
  const priorRows = previous?.witnessedRows;
  const clock = readClock(
    game,
    input.now,
    cutoff,
    !!previous?.observations.length ||
      !!priorRows?.size ||
      !!rows?.some(
        ({ data }) =>
          isLineup(data.type) ||
          data.type === 'clock_start' ||
          data.type === 'clock_pause' ||
          (finite(data.gameClockMs) && data.gameClockMs > 0)
      )
  );
  const { candidates, rejected } = witnessCandidates(shapedRows, priorRows);
  const retainCandidates = () => retainWitnessedRows(priorRows, candidates);
  const observations = [...(previous?.observations ?? [])];
  const agreed = previous?.agreed;
  const makeEvidence = (nextAgreed = agreed, witnessedRows = priorRows) =>
    new LineupEvidence(evidenceScope, { agreed: nextAgreed, witnessedRows, observations });
  const lineup = game.liveLineup;
  if (
    lineup === undefined
      ? !clock?.fresh
      : !object(lineup) || !idList(lineup.onCourt) || (lineup.bench !== undefined && !idList(lineup.bench))
  )
    return { result: uncertain, evidence: candidates.size ? makeEvidence(agreed, retainCandidates()) : retain };
  const selection = partition(object(lineup) && idList(lineup.onCourt) ? lineup.onCourt : []);
  // Read the validated document even while event history is incomplete, denied or malformed.
  const observe = (split: Pick<Observation, 'eventFirst' | 'documentFirst' | 'refreshTail'> = {}) => {
    if (clock?.fresh) return;
    const ms = clock?.effectiveClockMs ?? null;
    const last = lastOf(observations);
    const runningFrom = clock?.running && clock.anchor !== null ? { ms: clock.persistedClockMs, at: clock.anchor } : undefined;
    if (
      !last ||
      last.ms !== ms ||
      last.runningFrom?.ms !== runningFrom?.ms ||
      last.runningFrom?.at !== runningFrom?.at ||
      !sameSet(last.on, selection.onCourt) ||
      // A frozen clock and unchanged document can still witness new history.
      !sameBatch(last.eventFirst, split.eventFirst) ||
      !sameOptionalSample(last.documentFirst, split.documentFirst) ||
      !sameOptionalSample(last.refreshTail, split.refreshTail)
    )
      observations.push({ ms, on: [...selection.onCourt], runningFrom, ...split });
  };
  const documentFirstAfter = (tail: Sample | undefined) => {
    if (!clock?.running || !tail || sameSet(tail.on, selection.onCourt)) return;
    const last = lastOf(observations);
    // At opening, a valid history tail alone can witness the outgoing lineup.
    // Otherwise require the outgoing lineup or a continuation of this same split.
    if (
      !last ||
      sameSet(last.on, tail.on) ||
      (last.documentFirst && sameSample(last.documentFirst, tail) && sameSet(last.on, selection.onCourt))
    )
      return tail;
  };
  if (!rows) {
    const last = lastOf(observations);
    const refreshing = !input.history.complete || !input.history.current;
    const unchanged = last && sameSet(last.on, selection.onCourt);
    const eventFirst = refreshing && unchanged ? last.eventFirst : undefined;
    observe({
      eventFirst,
      refreshTail: refreshing && unchanged && clock?.running && agreed && sameSet(agreed.on, selection.onCourt) ? agreed : undefined,
      documentFirst: documentFirstAfter(lastOf(last?.eventFirst ?? []) ?? last?.documentFirst ?? agreed)
    });
    return { result: uncertain, evidence: makeEvidence() };
  }
  const state = Object.create(null) as Parameters<typeof setFieldStatus>[0];
  const samples: Sample[] = [];
  const replayRows = new Map<string, ReplayRow>();
  let damaged = history?.damaged ?? false;
  const pauses = new Map<number, PauseBoundary>();
  const clockEvents: { at: bigint; ms: number; paused: boolean }[] = [];
  let trackLiveStartSnapshotPending = false;
  let zeroStart = false;
  let lastMs = 0;
  let latestPartition: string[] | undefined;
  for (const { id, at, ms, type, on, description, lineupRow } of replay) {
    if (on) latestPartition = on;
    if (rejected.has(id) || !finite(ms) || ms < lastMs || (lineupRow && !on) || (clock && ms > clock.effectiveClockMs)) {
      damaged = true;
      continue;
    }
    lastMs = ms;
    if (!lineupRow) {
      replayRows.set(id, { at, ms, type });
      clockEvents.push({ at, ms, paused: type === 'clock_pause' });
    }
    if (type === 'clock_start') {
      const pause = pauses.get(ms);
      if (pause && pause.resumedAt === undefined) pause.resumedAt = at;
      if (ms === 0) zeroStart = true;
      trackLiveStartSnapshotPending = true;
    } else if (type === 'clock_pause') {
      pauses.set(ms, { at });
      trackLiveStartSnapshotPending = false;
    }
    if (!on) continue;
    // Classic republishes on reopen. Track Live republishes after Start, sampling
    // the running clock after saving the lineup; only the first lineup can be that snapshot.
    // Classic's controls also publish when Auto-fill has nobody to add or Clear has nobody to remove.
    const broadcastSnapshot =
      description === 'Lineup set' ||
      (trackLiveStartSnapshotPending && description === 'Lineup updated') ||
      (description === 'Lineup auto-filled' && on.length < 5 && on.length === players.length) ||
      (description === 'Lineup cleared' && on.length === 0);
    trackLiveStartSnapshotPending = false;
    const last = lastOf(samples);
    if (last && last.ms !== ms && sameSet(last.on, on) && !broadcastSnapshot) damaged = true;
    replayRows.set(id, { at, ms, type, on, description });
    samples.push({ id, at, ms, on });
    for (const player of players) setFieldStatus(state, player.id, on.includes(player.id) ? 'onField' : 'bench', ms);
  }
  const tail = lastOf(samples);
  const conflict = !!latestPartition && !sameSet(latestPartition, selection.onCourt);
  const missingPrior = !!priorRows && !containsWitnessedRows(priorRows, replayRows);
  const canWitnessSplit = !damaged && !missingPrior && conflict;
  let eventFirst: Sample[] | undefined;
  if (conflict && tail && !sameSet(tail.on, selection.onCourt)) {
    // Align to the last matching partition, but never before an acknowledged
    // lineup. All valid rows are retained independently of this offset.
    for (let i = samples.length - 2; i >= 0; i--) {
      const sample = samples[i];
      if (agreed && (sample.at < agreed.at || (sample.at === agreed.at && sample.id < agreed.id))) break;
      if (!sameSet(sample.on, selection.onCourt)) continue;
      eventFirst = samples.slice(i);
      break;
    }
  }
  observe({ eventFirst, documentFirst: canWitnessSplit && !eventFirst ? documentFirstAfter(tail) : undefined });
  const matches = replayMatches(boundExtrapolatedClocks(observations, pauses, clockEvents), samples);
  // A complete, same-tail replay that contradicts a timed document observation
  // is not corroboration for new rows. In a split or damaged read we cannot
  // make that comparison yet; retain the valid candidates in case they vanish.
  const witnessedRows = !damaged && !conflict && clock && !matches ? priorRows : retainCandidates();
  const gap = missingPrior || !matches;
  const evidence = makeEvidence(!damaged && !gap && !conflict && clock ? tail : agreed, witnessedRows);
  if (!clock || conflict || history?.damaged) return { result: uncertain, evidence };

  const { anchor: _anchor, ...publicClock } = clock;
  const base = {
    status: 'confirmed' as const,
    scope: { uid: identity.uid, teamId, gameId, configId, revision, attempt: key },
    clock: publicClock,
    selection
  };
  if (isPlayingTimeExcluded({ team, game })) return { result: { ...base, timeStatus: 'excluded' }, evidence };
  const time = Object.fromEntries(
    players.map(({ id }): [string, PlayerTime] => {
      if (damaged || gap || (!tail && !clock.fresh)) return [id, { status: 'unknown' }];
      const ms = fieldElapsed(state, id, clock.effectiveClockMs);
      return [id, { status: clock.fresh || (zeroStart && samples[0]?.ms === 0) ? 'recorded' : 'partial', ms, text: format(ms) }];
    })
  );
  return { result: { ...base, timeStatus: 'included', time }, evidence };
}
