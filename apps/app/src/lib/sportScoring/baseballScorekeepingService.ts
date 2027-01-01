export type BaseballHalfInning = 'top' | 'bottom';

export interface BaseballBases {
  first: boolean;
  second: boolean;
  third: boolean;
}

export interface BaseballLiveState {
  inning: number;
  half: BaseballHalfInning;
  balls: number;
  strikes: number;
  outs: number;
  bases: BaseballBases;
  homeScore: number;
  awayScore: number;
}

export interface BaseballScoringResult {
  state: BaseballLiveState;
  description: string;
}

function normalizePositiveInteger(value: unknown, fallback: number, max?: number) {
  const parsed = Number.parseInt(String(value), 10);
  const normalized = Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  return typeof max === 'number' ? Math.min(normalized, max) : normalized;
}

function normalizeInning(value: unknown) {
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function normalizeHalf(value: unknown): BaseballHalfInning {
  return String(value || '').trim().toLowerCase() === 'bottom' ? 'bottom' : 'top';
}

function normalizeBases(bases: Partial<BaseballBases> = {}): BaseballBases {
  return {
    first: bases.first === true,
    second: bases.second === true,
    third: bases.third === true
  };
}

export function createBaseballLiveState(state: Partial<BaseballLiveState> = {}): BaseballLiveState {
  return {
    inning: normalizeInning(state.inning),
    half: normalizeHalf(state.half),
    balls: normalizePositiveInteger(state.balls, 0, 3),
    strikes: normalizePositiveInteger(state.strikes, 0, 2),
    outs: normalizePositiveInteger(state.outs, 0, 2),
    bases: normalizeBases(state.bases),
    homeScore: normalizePositiveInteger(state.homeScore, 0),
    awayScore: normalizePositiveInteger(state.awayScore, 0)
  };
}

function resetCount(state: BaseballLiveState): BaseballLiveState {
  return { ...state, balls: 0, strikes: 0 };
}

function addRuns(state: BaseballLiveState, runs: number): BaseballLiveState {
  if (runs <= 0) return state;
  if (state.half === 'top') {
    return { ...state, awayScore: state.awayScore + runs };
  }
  return { ...state, homeScore: state.homeScore + runs };
}

function describeScoreChange(previous: BaseballLiveState, next: BaseballLiveState) {
  const runs = (next.homeScore - previous.homeScore) + (next.awayScore - previous.awayScore);
  if (runs <= 0) return '';
  return `, ${runs} run${runs === 1 ? '' : 's'} scored`;
}

export function applyWalk(state: Partial<BaseballLiveState>): BaseballScoringResult {
  const normalized = createBaseballLiveState(state);
  const { bases } = normalized;
  const runs = bases.first && bases.second && bases.third ? 1 : 0;
  const nextBases: BaseballBases = {
    first: true,
    second: bases.first || bases.second,
    third: bases.third || (bases.first && bases.second)
  };
  const scoredState = addRuns(resetCount({ ...normalized, bases: nextBases }), runs);

  return {
    state: scoredState,
    description: `Walk${describeScoreChange(normalized, scoredState)}`
  };
}

type Fields = Record<string, unknown>;
type Situation = Omit<BaseballLiveState, 'homeScore' | 'awayScore'>;
export type BaseballEvidenceTime = { seconds: number; nanoseconds: number };
export type BaseballEvidenceRow = { id: string; time: BaseballEvidenceTime; data: Fields };
export type BaseballSituationEvidence =
  | { kind: 'unknown-epoch' }
  | { kind: 'unavailable'; epoch: string }
  | { kind: 'confirmed'; epoch: string; row: BaseballEvidenceRow; state: Situation };

function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}
const compareTime = (a: BaseballEvidenceTime, b: BaseballEvidenceTime) =>
  a.seconds - b.seconds || a.nanoseconds - b.nanoseconds;
// The binding admits ASCII IDs, for which code unit and Firestore byte order agree.
export const compareBaseballEvidence = (a: BaseballEvidenceRow, b: BaseballEvidenceRow) =>
  compareTime(a.time, b.time) || (a.id === b.id ? 0 : a.id > b.id ? 1 : -1);

function baseballHalfLabel(value: unknown) {
  const { inning, half } = fields(value);
  return typeof inning === 'number' && Number.isSafeInteger(inning) && inning > 0 &&
    (half === 'top' || half === 'bottom') ? (half === 'top' ? 'T' : 'B') + inning : null;
}

function readSituation(value: unknown): Situation | null {
  const { inning, half, balls, strikes, outs, bases } = fields(value);
  const bounded = (n: unknown, max: number): n is number =>
    typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max;
  const { first, second, third } = fields(bases);
  if (!baseballHalfLabel(value) || !bounded(balls, 3) || !bounded(strikes, 2) || !bounded(outs, 2) ||
    typeof first !== 'boolean' || typeof second !== 'boolean' || typeof third !== 'boolean') return null;
  return { inning: inning as number, half: half as BaseballHalfInning, balls, strikes, outs, bases: { first, second, third } };
}

function resetTime(value: unknown): BaseballEvidenceTime | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return { seconds: Math.floor(value / 1000), nanoseconds: (value % 1000) * 1e6 };
  }
  const { seconds, nanoseconds } = fields(value);
  return typeof seconds === 'number' && Number.isSafeInteger(seconds) && typeof nanoseconds === 'number' &&
    Number.isInteger(nanoseconds) && nanoseconds >= 0 && nanoseconds < 1e9 ? { seconds, nanoseconds } : null;
}

export function findBaseballEvidenceCandidate(rows: BaseballEvidenceRow[]) {
  return rows.find(({ data }) =>
    data.type === 'baseball' || data.type === 'undo' || data.type === 'period_change' || data.type === 'reset' ||
    data.type === 'play' || data.type === 'stat' ||
    (data.type !== 'score_update' && (data.baseballAction != null ||
      (data.baseballState != null && !['clock_start', 'clock_sync', 'clock_pause'].includes(String(data.type))))));
}

// The adapter proves the ordered prefix and reset membership separately. Neither is a commit guard.
export function evaluateBaseballSituation(game: Fields, rows: BaseballEvidenceRow[], resets: BaseballEvidenceRow[]): BaseballSituationEvidence {
  const unknown = { kind: 'unknown-epoch' } as const;
  const validId = (row: BaseballEvidenceRow) => !Object.prototype.hasOwnProperty.call(row.data, 'eventId') || row.data.eventId === row.id;
  if (resets.some(row => !validId(row) || row.data.type !== 'reset')) return unknown;
  const { liveResetEventId: id, liveResetAt: rawTime } = game;
  const time = resetTime(rawTime);
  if (rawTime != null && !time) return unknown;
  const newestReset = resets.reduce<BaseballEvidenceRow | undefined>((latest, row) =>
    !latest || compareBaseballEvidence(row, latest) > 0 ? row : latest, undefined);
  if (id != null && id !== '' && (typeof id !== 'string' || newestReset?.id !== id ||
      (time && compareTime(time, newestReset.time) < 0))) return unknown;
  if (!id && newestReset && (!time || compareTime(newestReset.time, time) >= 0)) return unknown;
  const epoch = id ? 'id:' + id : time ? `time:${time.seconds}:${time.nanoseconds}` : '';
  const unavailable = { kind: 'unavailable', epoch } as const;
  const candidate = findBaseballEvidenceCandidate(rows);
  if (!candidate || !validId(candidate) ||
      (id && newestReset && compareBaseballEvidence(candidate, newestReset) < 0) ||
      (!id && time && compareTime(candidate.time, time) <= 0)) return unavailable;
  const state = readSituation(candidate.data.baseballState);
  const label = baseballHalfLabel(state);
  if (!state || game.period !== label ||
      (game.liveBaseballState != null && baseballHalfLabel(game.liveBaseballState) !== label) ||
      (candidate.data.period != null && candidate.data.period !== label)) return unavailable;
  const conflicts = rows.slice(0, rows.indexOf(candidate)).some(({ data }) => {
    if (!['clock_start', 'clock_sync', 'clock_pause'].includes(String(data.type))) return false;
    const clock = readSituation(data.baseballState);
    return (typeof data.period === 'string' && /^[TB]/.test(data.period) && data.period !== label) ||
      (data.baseballState != null && (!clock || JSON.stringify(clock) !== JSON.stringify(state)));
  });
  return conflicts ? unavailable : { kind: 'confirmed', epoch, row: candidate, state };
}
