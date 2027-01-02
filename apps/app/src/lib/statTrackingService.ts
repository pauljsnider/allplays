import { statValue } from './standardTrackerViewModel';
import { assertPacketSession, capturePacketSession } from './authService';
import { liveStatsMetadata, readLiveStats, liveStatsMatchEpoch } from './adapters/legacyLiveAggregateStats';
import { buildTrackerEventDocument, type TrackerEventDocument, type TrackerEventInput, type TrackerOpponentStatsEntry, type TrackerUndoData, type TrackerUser } from './statTrackingEvent';
import { db, deleteDoc, doc, increment, setDoc, runTransaction, splitPlayerStatsByVisibility } from './adapters/legacyStatTrackingDb';

export type TrackerScoreState = {
  homeScore: number;
  awayScore: number;
};

export type TrackerStatConfig = {
  columns?: string[];
  statDefinitions?: Array<{ id?: string; scope?: string; visibility?: string }>;
  scoringColumn?: string;
};

export type TrackerLogEntry = {
  eventId: string;
  event: TrackerEventDocument;
  scoreBefore: TrackerScoreState;
  scoreAfter: TrackerScoreState;
  aggregateStatKey: string | null;
  aggregateDelta: number;
  aggregatePlayerId: string | null;
  isOpponent: boolean;
  opponentStatsEntryId: string | null;
  opponentStatsEntryBefore: TrackerOpponentStatsEntry | null;
  opponentStatsEntryAfter: TrackerOpponentStatsEntry | null;
  playerName: string;
  playerNumber: string;
};

type StatTrackingDependencies = {
  runTransaction: typeof runTransaction;
  doc: typeof doc;
  setDoc: typeof setDoc;
  deleteDoc: typeof deleteDoc;
  increment: typeof increment;
  db: typeof db;
  // Applies a score *delta* (can be negative) atomically. Delta-based so that two
  // devices tracking the same game each add to the authoritative server score
  // instead of clobbering it with a client-local absolute value (#3419).
  adjustGameScore: (teamId: string, gameId: string, scoreDelta: TrackerScoreState, user: TrackerUser, assertCurrent?: () => void) => Promise<unknown>;
};

type OpponentStatsEntryFallback = {
  name?: unknown;
  number?: unknown;
  playerId?: unknown;
  photoUrl?: unknown;
  statKeys: string[];
};

const DEFAULT_SCORE: TrackerScoreState = { homeScore: 0, awayScore: 0 };
const BASE_PARTICIPATION_SOURCE = 'app-stat-tracker';

function normalizeScoreValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function normalizeScoreState(score: Partial<TrackerScoreState> | null | undefined): TrackerScoreState {
  return {
    homeScore: normalizeScoreValue(score?.homeScore),
    awayScore: normalizeScoreValue(score?.awayScore)
  };
}

/** Difference between two score states, per side (can be negative). */
function scoreStateDelta(before: TrackerScoreState, after: TrackerScoreState): TrackerScoreState {
  return {
    homeScore: after.homeScore - before.homeScore,
    awayScore: after.awayScore - before.awayScore
  };
}

function isNonZeroScoreDelta(delta: TrackerScoreState) {
  return delta.homeScore !== 0 || delta.awayScore !== 0;
}

function negateScoreDelta(delta: TrackerScoreState): TrackerScoreState {
  return { homeScore: -delta.homeScore, awayScore: -delta.awayScore };
}

function normalizeText(value: unknown) {
  return String(value || '').trim();
}

// Firestore map keys are literal, including leading or trailing spaces.
function literalOpponentEntryId(value: unknown) {
  return typeof value === 'string' ? value : '';
}

function normalizeStatKey(value: unknown) {
  return normalizeText(value).toLowerCase();
}

// Mirrors js/track-basketball.js and js/live-tracker.js's getConfiguredPointsColumn():
// a team's statTrackerConfig.scoringColumn (when it names an actual column) always
// wins, so a custom scoring column name is honored consistently across all three
// trackers instead of only the two legacy ones.
function getConfiguredScoringStatKey(config: TrackerStatConfig = {}) {
  const configured = normalizeStatKey(config.scoringColumn);
  if (!configured) return '';
  const columns = Array.isArray(config.columns) ? config.columns : [];
  return columns.some((column) => normalizeStatKey(column) === configured) ? configured : '';
}

function isScoringStatKey(statKey: string, config: TrackerStatConfig = {}) {
  const configuredScoringStatKey = getConfiguredScoringStatKey(config);
  if (configuredScoringStatKey) return statKey === configuredScoringStatKey;
  return statKey === 'pts' || statKey === 'points' || statKey === 'goals' || statKey === 'goal';
}

function collectAllowedStatKeys(config: TrackerStatConfig = {}) {
  const keys = new Set<string>(['fouls', 'time']);

  (Array.isArray(config.columns) ? config.columns : []).forEach((column) => {
    const normalized = normalizeStatKey(column);
    if (!normalized) return;
    keys.add(normalized);
    if (normalized.endsWith('s')) {
      keys.add(normalized.slice(0, -1));
    } else {
      keys.add(`${normalized}s`);
    }
  });

  (Array.isArray(config.statDefinitions) ? config.statDefinitions : []).forEach((definition) => {
    const normalized = normalizeStatKey(definition?.id);
    if (normalized) keys.add(normalized);
  });

  return keys;
}

function getConfiguredOpponentStatKeys(config: TrackerStatConfig = {}) {
  const keys = new Set<string>();
  (Array.isArray(config.columns) ? config.columns : []).forEach((column) => {
    const normalized = normalizeStatKey(column);
    if (normalized) keys.add(normalized);
  });
  keys.add('fouls');
  return Array.from(keys);
}

function normalizeOpponentStatsEntry(
  input: Partial<TrackerOpponentStatsEntry> | null | undefined,
  fallback: OpponentStatsEntryFallback
): TrackerOpponentStatsEntry {
  const source = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const entry: TrackerOpponentStatsEntry = {
    name: normalizeText(source.name) || normalizeText(fallback.name),
    number: normalizeText(source.number) || normalizeText(fallback.number),
    playerId: normalizeText(source.playerId) || normalizeText(fallback.playerId) || null,
    photoUrl: normalizeText(source.photoUrl) || normalizeText(fallback.photoUrl)
  };
  const statKeys = new Set(fallback.statKeys.map(normalizeStatKey).filter(Boolean));

  Object.entries(source).forEach(([key, value]) => {
    const normalizedKey = normalizeStatKey(key);
    if (!normalizedKey || ['name', 'number', 'playerid', 'photourl'].includes(normalizedKey)) return;
    statKeys.add(normalizedKey);
    entry[normalizedKey] = statValue(value);
  });

  statKeys.forEach((statKey) => {
    if (entry[statKey] === undefined) entry[statKey] = 0;
  });

  return entry;
}

function buildFallbackOpponentStatsEntry({
  input,
  event,
  statConfig,
  statKey,
  delta,
  mode
}: {
  input: TrackerEventInput;
  event: TrackerEventDocument;
  statConfig: TrackerStatConfig;
  statKey: string | null;
  delta: number;
  mode: 'before' | 'after';
}) {
  const statKeys = getConfiguredOpponentStatKeys(statConfig);
  const seed: Partial<TrackerOpponentStatsEntry> = {
    name: normalizeText(input.opponentPlayerName || input.playerName) || 'Opponent',
    number: normalizeText(input.opponentPlayerNumber ?? input.playerNumber),
    playerId: null,
    photoUrl: normalizeText(input.opponentPlayerPhoto)
  };
  const entry = normalizeOpponentStatsEntry(null, { ...seed, statKeys });
  if (statKey) {
    entry[statKey] = mode === 'after' ? statValue(delta) : 0;
  }
  return entry;
}

function buildParticipationPayload(playerName: string, playerNumber: string) {
  return {
    playerName,
    playerNumber,
    participated: true,
    participationStatus: 'appeared',
    participationSource: BASE_PARTICIPATION_SOURCE,
    didNotPlay: false
  };
}

function createEventIdFactory() {
  const sessionPrefix = `app-track-${Date.now().toString(36)}`;
  let index = 0;

  return () => {
    index += 1;
    return `${sessionPrefix}-${String(index).padStart(6, '0')}`;
  };
}

function normalizeLogEntry(input: unknown): TrackerLogEntry | null {
  const entry = input as Partial<TrackerLogEntry> | null | undefined;
  if (!entry || !entry.eventId || !entry.event) return null;
  const event = entry.event as TrackerEventDocument;
  return {
    eventId: normalizeText(entry.eventId),
    event: { ...event },
    scoreBefore: normalizeScoreState(entry.scoreBefore),
    scoreAfter: normalizeScoreState(entry.scoreAfter),
    aggregateStatKey: entry.aggregateStatKey ? normalizeStatKey(entry.aggregateStatKey) : null,
    aggregateDelta: Number.isFinite(Number(entry.aggregateDelta)) ? Number(entry.aggregateDelta) : 0,
    aggregatePlayerId: entry.aggregatePlayerId ? normalizeText(entry.aggregatePlayerId) : null,
    isOpponent: entry.isOpponent === true,
    opponentStatsEntryId: literalOpponentEntryId(entry.opponentStatsEntryId) || null,
    opponentStatsEntryBefore: entry.opponentStatsEntryBefore ? { ...entry.opponentStatsEntryBefore } : null,
    opponentStatsEntryAfter: entry.opponentStatsEntryAfter ? { ...entry.opponentStatsEntryAfter } : null,
    playerName: normalizeText(entry.playerName) || 'Player',
    playerNumber: normalizeText(entry.playerNumber)
  };
}

async function applyAggregateWrite({
  dependencies,
  teamId,
  gameId,
  playerId,
  playerName,
  playerNumber,
  statKey,
  delta,
  statConfig,
  assertCurrent
}: {
  dependencies: StatTrackingDependencies;
  teamId: string;
  gameId: string;
  playerId: string;
  playerName: string;
  playerNumber: string;
  statKey: string;
  delta: number;
  statConfig: TrackerStatConfig;
  assertCurrent: () => void;
}) {
  const { publicStats, privateStats } = splitPlayerStatsByVisibility(statConfig || {}, {
    [statKey]: dependencies.increment(delta)
  });
  const basePayload = buildParticipationPayload(playerName, playerNumber);
  const publicRef = dependencies.doc(dependencies.db, `teams/${teamId}/games/${gameId}/aggregatedStats`, playerId);

  const gameRef = dependencies.doc(dependencies.db, `teams/${teamId}/games/${gameId}`);
  const privateRef = dependencies.doc(dependencies.db, `teams/${teamId}/games/${gameId}/privatePlayerStats`, playerId);
  assertCurrent();
  await dependencies.runTransaction(dependencies.db, async transaction => {
    assertCurrent();
    const [gameSnapshot, publicSnapshot, privateSnapshot] = await Promise.all([
      transaction.get(gameRef), transaction.get(publicRef),
      Object.keys(privateStats).length ? transaction.get(privateRef) : Promise.resolve(null)
    ]);
    const game = gameSnapshot.data() || {};
    const currentPublic = readLiveStats(publicSnapshot.data() || {}, game);
    const metadata = liveStatsMetadata(game);
    const publicKey = Object.keys(publicStats)[0];
    assertCurrent();
    if (publicKey && liveStatsMatchEpoch(publicSnapshot.data() || {}, game)) {
      transaction.set(publicRef, { ...basePayload, stats: publicStats, ...metadata }, { merge: true });
    } else {
      if (publicKey) currentPublic[publicKey] = (currentPublic[publicKey] || 0) + delta;
      const payload = { ...basePayload, stats: currentPublic, ...metadata };
      transaction.set(publicRef, payload, { mergeFields: Object.keys(payload) });
    }
    if (privateSnapshot) {
      const currentPrivate = readLiveStats(privateSnapshot.data() || {}, game);
      if (liveStatsMatchEpoch(privateSnapshot.data() || {}, game)) {
        transaction.set(privateRef, { ...basePayload, stats: privateStats, ...metadata }, { merge: true });
      } else {
        const key = Object.keys(privateStats)[0];
        currentPrivate[key] = (currentPrivate[key] || 0) + delta;
        const payload = { ...basePayload, stats: currentPrivate, ...metadata };
        transaction.set(privateRef, payload, { mergeFields: Object.keys(payload) });
      }
    }
  });
}

async function applyOpponentStatsWrite({
  dependencies,
  teamId,
  gameId,
  entryId,
  entry,
  statKey,
  assertCurrent,
  includeIdentity = false
}: {
  dependencies: StatTrackingDependencies;
  teamId: string;
  gameId: string;
  entryId: string;
  entry: TrackerOpponentStatsEntry;
  statKey: string;
  assertCurrent: () => void;
  includeIdentity?: boolean;
}) {
  const { name, number, playerId, photoUrl } = entry;
  const gameRef = dependencies.doc(dependencies.db, `teams/${teamId}/games`, gameId);
  assertCurrent();
  await dependencies.setDoc(gameRef, {
    opponentStats: {
      [entryId]: { ...(includeIdentity && { name, number, playerId, photoUrl }), [statKey]: statValue(entry[statKey]) }
    }
  }, { merge: true });
}

export function createStatTrackingService({
  statConfig = {},
  initialScore,
  initialEventLog = [],
  dependencies,
  beginOperation
}: {
  statConfig?: TrackerStatConfig;
  initialScore?: Partial<TrackerScoreState>;
  initialEventLog?: TrackerLogEntry[];
  dependencies: StatTrackingDependencies;
  beginOperation?: (user: TrackerUser) => () => void;
}) {
  const eventLog: TrackerLogEntry[] = (Array.isArray(initialEventLog) ? initialEventLog : [])
    .map(normalizeLogEntry)
    .filter(Boolean) as TrackerLogEntry[];
  const allowedStatKeys = collectAllowedStatKeys(statConfig);
  const nextEventId = createEventIdFactory();
  let currentScore = normalizeScoreState(initialScore || eventLog[eventLog.length - 1]?.scoreAfter || DEFAULT_SCORE);

  function operation(user: TrackerUser) {
    const guard = beginOperation?.(user);
    const assertCurrent = guard ?? (() => {});
    return {
      assertCurrent,
      async adjustScore(teamId: string, gameId: string, delta: TrackerScoreState) {
        assertCurrent();
        await dependencies.adjustGameScore(teamId, gameId, delta, user, ...(guard ? [guard] as const : []));
      }
    };
  }

  async function recordEvent(teamId: string, gameId: string, input: TrackerEventInput & { opponentStatsEntryExists?: boolean }, user: TrackerUser) {
    if (!teamId || !gameId) {
      throw new Error('A scheduled game is required before recording a stat event.');
    }
    if (!user?.uid) {
      throw new Error('Sign in before recording a stat event.');
    }

    const { assertCurrent, adjustScore } = operation(user);
    const event = buildTrackerEventDocument(input, user);
    const statKey = event.statKey;
    const delta = Number(event.value || 0);

    if (event.type === 'stat' && statKey && !allowedStatKeys.has(statKey)) {
      throw new Error(`Unknown stat column key: ${statKey}`);
    }

    const scoreBefore = { ...currentScore };
    const scoreAfter = { ...scoreBefore };
    if (event.type === 'stat' && statKey && isScoringStatKey(statKey, statConfig) && delta !== 0) {
      const scoreSide = input.teamSide === 'away' ? 'away' : 'home';
      if (scoreSide === 'away') {
        scoreAfter.awayScore = normalizeScoreValue(scoreAfter.awayScore + delta);
      } else {
        scoreAfter.homeScore = normalizeScoreValue(scoreAfter.homeScore + delta);
      }
    }

    const eventId = nextEventId();
    const eventRef = dependencies.doc(dependencies.db, `teams/${teamId}/games/${gameId}/events`, eventId);
    const opponentStatsEntryId = event.type === 'stat' && event.isOpponent
      ? (literalOpponentEntryId(input.opponentStatsEntryId) || event.playerId || '')
      : '';
    const opponentStatsEntryBefore = opponentStatsEntryId
      ? normalizeOpponentStatsEntry(input.opponentStatsEntryBefore || buildFallbackOpponentStatsEntry({
        input,
        event,
        statConfig,
        statKey,
        delta,
        mode: 'before'
      }), {
        ...buildFallbackOpponentStatsEntry({ input, event, statConfig, statKey, delta, mode: 'before' }),
        statKeys: getConfiguredOpponentStatKeys(statConfig)
      })
      : null;
    const opponentStatsEntryAfter = opponentStatsEntryId
      ? normalizeOpponentStatsEntry(input.opponentStatsEntryAfter || buildFallbackOpponentStatsEntry({
        input,
        event,
        statConfig,
        statKey,
        delta,
        mode: 'after'
      }), {
        ...buildFallbackOpponentStatsEntry({ input, event, statConfig, statKey, delta, mode: 'after' }),
        statKeys: getConfiguredOpponentStatKeys(statConfig)
      })
      : null;
    let aggregateApplied = false;
    let opponentStatsApplied = false;
    let scoreApplied = false;

    assertCurrent();
    await dependencies.setDoc(eventRef, event);

    try {
      if (event.type === 'stat' && !event.isOpponent && event.playerId && statKey && delta !== 0) {
        await applyAggregateWrite({
          dependencies,
          teamId,
          gameId,
          playerId: event.playerId,
          playerName: normalizeText(input.playerName) || 'Player',
          playerNumber: normalizeText(input.playerNumber),
          statKey,
          delta,
          statConfig,
          assertCurrent
        });
        aggregateApplied = true;
      }

      if (statKey && opponentStatsEntryId && opponentStatsEntryAfter) {
        await applyOpponentStatsWrite({
          dependencies,
          teamId,
          gameId,
          entryId: opponentStatsEntryId,
          statKey,
          assertCurrent,
          includeIdentity: !input.opponentStatsEntryExists,
          entry: opponentStatsEntryAfter
        });
        opponentStatsApplied = true;
      }

      const scoreDelta = scoreStateDelta(scoreBefore, scoreAfter);
      if (isNonZeroScoreDelta(scoreDelta)) {
        await adjustScore(teamId, gameId, scoreDelta);
        scoreApplied = true;
      }
    } catch (error) {
      if (scoreApplied) {
        await adjustScore(teamId, gameId, negateScoreDelta(scoreStateDelta(scoreBefore, scoreAfter)));
      }
      if (aggregateApplied && event.playerId && statKey && delta !== 0 && event.type === 'stat' && !event.isOpponent) {
        await applyAggregateWrite({
          dependencies,
          teamId,
          gameId,
          playerId: event.playerId,
          playerName: normalizeText(input.playerName) || 'Player',
          playerNumber: normalizeText(input.playerNumber),
          statKey,
          delta: -delta,
          statConfig,
          assertCurrent
        });
      }
      if (statKey && opponentStatsApplied && opponentStatsEntryId && opponentStatsEntryBefore) {
        await applyOpponentStatsWrite({
          dependencies,
          teamId,
          gameId,
          entryId: opponentStatsEntryId,
          statKey,
          assertCurrent,
          entry: opponentStatsEntryBefore
        });
      }
      assertCurrent();
      await dependencies.deleteDoc(eventRef);
      throw error;
    }

    assertCurrent();
    currentScore = scoreAfter;
    const entry: TrackerLogEntry = {
      eventId,
      event,
      scoreBefore,
      scoreAfter,
      aggregateStatKey: event.type === 'stat' ? statKey : null,
      aggregateDelta: event.type === 'stat' ? delta : 0,
      aggregatePlayerId: event.type === 'stat' ? event.playerId : null,
      isOpponent: event.isOpponent,
      opponentStatsEntryId: opponentStatsEntryId || null,
      opponentStatsEntryBefore,
      opponentStatsEntryAfter,
      playerName: normalizeText(input.playerName) || 'Player',
      playerNumber: normalizeText(input.playerNumber)
    };
    eventLog.push(entry);
    return entry;
  }

  async function undoLastEvent(teamId: string, gameId: string, user: TrackerUser) {
    const entry = eventLog[eventLog.length - 1];
    if (!entry) {
      return null;
    }

    const { assertCurrent, adjustScore } = operation(user);
    const statKey = entry.aggregateStatKey || normalizeStatKey(entry.event.statKey);
    const eventRef = dependencies.doc(dependencies.db, `teams/${teamId}/games/${gameId}/events`, entry.eventId);
    let aggregateReverted = false;
    let opponentStatsReverted = false;
    let scoreReverted = false;

    try {
      if (
        entry.event.type === 'stat'
        && !entry.isOpponent
        && entry.aggregatePlayerId
        && entry.aggregateStatKey
        && entry.aggregateDelta !== 0
      ) {
        await applyAggregateWrite({
          dependencies,
          teamId,
          gameId,
          playerId: entry.aggregatePlayerId,
          playerName: entry.playerName,
          playerNumber: entry.playerNumber,
          statKey: entry.aggregateStatKey,
          delta: -entry.aggregateDelta,
          statConfig,
          assertCurrent
        });
        aggregateReverted = true;
      }

      if (
        entry.event.type === 'stat'
        && entry.isOpponent
        && statKey
        && entry.opponentStatsEntryId
        && entry.opponentStatsEntryBefore
      ) {
        await applyOpponentStatsWrite({
          dependencies,
          teamId,
          gameId,
          entryId: entry.opponentStatsEntryId,
          statKey,
          assertCurrent,
          entry: entry.opponentStatsEntryBefore
        });
        opponentStatsReverted = true;
      }

      const undoScoreDelta = scoreStateDelta(entry.scoreAfter, entry.scoreBefore);
      if (isNonZeroScoreDelta(undoScoreDelta)) {
        await adjustScore(teamId, gameId, undoScoreDelta);
        scoreReverted = true;
      }

      assertCurrent();
      await dependencies.deleteDoc(eventRef);
    } catch (error) {
      if (aggregateReverted && entry.aggregatePlayerId && entry.aggregateStatKey && entry.aggregateDelta !== 0) {
        await applyAggregateWrite({
          dependencies,
          teamId,
          gameId,
          playerId: entry.aggregatePlayerId,
          playerName: entry.playerName,
          playerNumber: entry.playerNumber,
          statKey: entry.aggregateStatKey,
          delta: entry.aggregateDelta,
          statConfig,
          assertCurrent
        });
      }
      if (statKey && opponentStatsReverted && entry.opponentStatsEntryId && entry.opponentStatsEntryAfter) {
        await applyOpponentStatsWrite({
          dependencies,
          teamId,
          gameId,
          entryId: entry.opponentStatsEntryId,
          statKey,
          assertCurrent,
          entry: entry.opponentStatsEntryAfter
        });
      }
      if (scoreReverted) {
        await adjustScore(teamId, gameId, scoreStateDelta(entry.scoreBefore, entry.scoreAfter));
      }
      throw error;
    }

    assertCurrent();
    currentScore = entry.scoreBefore;
    eventLog.pop();
    return entry;
  }

  function getEventLog() {
    return eventLog.map((entry) => ({
      ...entry,
      scoreBefore: { ...entry.scoreBefore },
      scoreAfter: { ...entry.scoreAfter },
      event: { ...entry.event }
    }));
  }

  function getCurrentScore() {
    return { ...currentScore };
  }

  return {
    recordEvent,
    undoLastEvent,
    getEventLog,
    getCurrentScore
  };
}

export function createDefaultStatTrackingService(options: {
  statConfig?: TrackerStatConfig;
  initialScore?: Partial<TrackerScoreState>;
  initialEventLog?: TrackerLogEntry[];
  adjustGameScore: StatTrackingDependencies['adjustGameScore'];
  isCurrent?: () => boolean;
}) {
  return createStatTrackingService({
    ...options,
    beginOperation: options.isCurrent ? (user) => {
      if (!options.isCurrent?.()) throw new Error('The tracker has changed.');
      const session = capturePacketSession(user.uid);
      return () => {
        if (!options.isCurrent?.()) throw new Error('The tracker has changed.');
        try {
          assertPacketSession(session, true);
        } catch {
          throw new Error('The signed-in account has changed.');
        }
      };
    } : undefined,
    dependencies: {
      db,
      runTransaction,
      doc,
      setDoc,
      deleteDoc,
      increment,
      adjustGameScore: options.adjustGameScore
    }
  });
}

export { buildTrackerEventDocument };
export type { TrackerEventDocument, TrackerEventInput, TrackerUndoData, TrackerUser };
