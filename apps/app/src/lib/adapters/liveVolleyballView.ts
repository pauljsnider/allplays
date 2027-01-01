import { applyVolleyballServeOutcome } from '@legacy/live-scorekeeping-volleyball.js';
import { getTeamScorePair } from '@legacy/season-record.js';
import { normalizeLiveEventScores } from '@legacy/live-event-score-orientation.js';
import { getLivePlaysDisplayContext, type finishLegacyLivePlays } from './legacyLivePlaysEvidence';

type Evidence = NonNullable<ReturnType<typeof finishLegacyLivePlays>>;
type Game = Evidence['game'];
type Time = Extract<Game['liveResetAt'], { kind: 'value' }>['value'];
const value = <T>(tag: { kind: string; value?: T }) => tag.kind === 'value' ? tag.value : undefined;
// An older marker may omit fields, but any supplied value must agree.
const matches = <T>(tag: { kind: string; value?: T }, expected: T | undefined) =>
  tag.kind === 'missing' || (tag.kind === 'value' && tag.value === expected);
const bad = (tag: { kind: string }) => ['invalid', 'unknown'].includes(tag.kind);
const ms = (time: Time) => 'epochMs' in time ? time.epochMs : time.seconds * 1000 + time.nanoseconds / 1e6;
const precise = (time: Time): bigint => 'epochMs' in time
  ? BigInt(Math.trunc(time.epochMs)) * 1_000_000n + BigInt(Math.round((time.epochMs % 1) * 1e6))
  : BigInt(time.seconds) * 1_000_000_000n + BigInt(time.nanoseconds);
const pairEqual = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1];

export function projectVolleyballView(
  { baseline, game, rows, complete }: Evidence,
  clock: (game: Record<string, unknown>) => { effectiveClockMs: number }
) {
  const context = getLivePlaysDisplayContext(baseline);
  if (!context || Object.entries(game).some(([key, field]) =>
    !(key === 'period' && value(game.liveClockPeriod) !== undefined) &&
    typeof field === 'object' && 'kind' in field && bad(field))) return null;
  const { labels, live, scheduled, hasOpponentActivity, untouched: pending } = context;
  const gameSet = value(game.liveClockPeriod) ?? value(game.period);
  const gameServe = value(game.servingTeam);
  const resetId = value(game.liveResetEventId), resetAt = value(game.liveResetAt);
  const epoch = value(game.computedEpoch);
  const reset = resetId !== undefined || resetAt !== undefined;
  const ownEpoch = value(game.liveStatsEpoch);
  if (ownEpoch !== undefined && ownEpoch !== epoch) return null;
  if (reset) {
    const markers = rows.filter((row) => value(row.type) === 'reset');
    const marker = resetId
      ? markers.find((row) => row.id === resetId)
      : markers.find((row) => resetAt && precise(row.createdAt) === precise(resetAt));
    if (!complete || !marker ||
      !matches(marker.eventId, marker.id) ||
      !matches(marker.liveResetEventId, resetId) ||
      !matches(marker.liveStatsEpoch, epoch) ||
      !matches(marker.liveStatsVersion, value(game.liveStatsVersion)) ||
      (marker.liveResetAt.kind !== 'missing' &&
        (marker.liveResetAt.kind !== 'value' || !resetAt || precise(marker.liveResetAt.value) !== precise(resetAt))) ||
      (resetAt && precise(marker.createdAt) > precise(resetAt)) ||
      ((marker.homeScore.kind !== 'missing' || marker.awayScore.kind !== 'missing') &&
        (value(marker.homeScore) !== 0 || value(marker.awayScore) !== 0)) ||
      !matches(marker.gameClockMs, 0) ||
      !matches(marker.period, gameSet ?? 0) ||
      !matches(marker.servingTeam, gameServe ?? 'home') ||
      bad(marker.scoreOrientation) ||
      rows.some((row) => row !== marker && precise(row.createdAt) >= precise(marker.createdAt))) return null;
    rows = [];
  }
  const home = value(game.homeScore), away = value(game.awayScore);
  const savedClock = value(game.liveClockMs) ?? value(game.gameClockMs);
  const running = value(game.liveClockRunning);
  const updated = value(game.liveClockUpdatedAt) ?? value(game.clockUpdatedAt);
  const start = value(game.liveStartedAt);
  const zero = home === 0 && away === 0;
  const absentTotals = game.homeScore.kind === 'missing' && game.awayScore.kind === 'missing';
  const noScoringActivity = !hasOpponentActivity && game.scoreUpdatedAt.kind !== 'value';
  const untouched = noScoringActivity && (zero || absentTotals) && complete && pending && !reset && !rows.length && !start && !updated && !value(game.liveHasData)
    && !running && savedClock === undefined && gameSet === undefined;
  const cleanReset = reset && scheduled && zero && value(game.liveHasData) === false && running === false && savedClock === 0;
  if ((reset && !cleanReset) || (!reset && (!complete && !rows.length)) ||
    ((home === undefined || away === undefined) &&
      !(untouched && absentTotals))) return null;

  const isHome = value(game.isHome) !== false;
  const orientation = {
    isHome, scoreOrientation: value(game.scoreOrientation), liveHasData: value(game.liveHasData),
    ...(game.opponentStatsPresent ? { opponentStats: null } : {}),
    ...(start ? { liveStartedAt: ms(start) } : {})
  };
  // The event normalizer returns scores in the game’s stored order.
  const score = ({ homeScore, awayScore }: { homeScore: number; awayScore: number }) => {
    const { teamScore, opponentScore } = getTeamScorePair({ ...orientation, homeScore, awayScore });
    return isHome ? [teamScore, opponentScore] : [opponentScore, teamScore];
  };
  const scores = score({ homeScore: home ?? 0, awayScore: away ?? 0 });
  const side = (name: 'home' | 'away') => (name === 'home') === isHome ? 'Home' : 'Away';
  let latest: number[] | undefined;
  let lastSet: number | undefined;
  let lastServe: 'home' | 'away' | undefined;
  type Team = 'home' | 'away';
  const other = (team: Team): Team => team === 'home' ? 'away' : 'home';
  const venueIndex = (team: Team) => side(team) === 'Home' ? 0 : 1;
  const rallyHistory: { winner: Team; beforeServe?: Team }[] = [];
  let previous: Evidence['rows'][number] | undefined;
  let startOnly = complete && live && zero && noScoringActivity &&
    (savedClock === undefined || savedClock === 0 || (running === true && updated !== undefined));
  let hasStart = !!start;
  const plays: { id: string; label: string }[] = [];
  for (const row of rows) {
    if (Object.values(row).some((field) => typeof field === 'object' && 'kind' in field && bad(field))) return null;
    const type = value(row.type);
    if (!type || type === 'reset' || value(row.liveResetAt) || value(row.liveResetEventId) ||
      (value(row.liveStatsEpoch) !== undefined && value(row.liveStatsEpoch) !== epoch)) return null;
    const set = value(row.period), serve = value(row.servingTeam), winner = value(row.pointWinner), outcome = value(row.outcome);
    const h = value(row.homeScore), a = value(row.awayScore);
    const volleyballUndo = type === 'undo' && value(row.sport) === 'volleyball';
    if ((type === 'period_change' && set === undefined) || (volleyballUndo && !serve)) return null;
    if ((h === undefined || a === undefined) &&
      (type === 'volleyball' || type === 'undo' || type === 'score_update' || row.homeScore.kind !== 'missing' || row.awayScore.kind !== 'missing')) return null;
    const pair = h === undefined || a === undefined ? undefined : score(normalizeLiveEventScores(orientation, {
      id: row.id, eventId: value(row.eventId), source: value(row.source), scoreOrientation: value(row.scoreOrientation),
      homeScore: h, awayScore: a
    }));
    if (previous && precise(previous.createdAt) === precise(row.createdAt) &&
      ([type, value(previous.type)].some((kind) => kind === 'volleyball' || kind === 'undo') ||
      (pair && latest && !pairEqual(pair, latest)) ||
      (['type', 'period', 'servingTeam', 'homeScore', 'awayScore', 'scoreOrientation', 'pointWinner', 'outcome', 'sport', 'sideOut'] as const)
        .some((key) => JSON.stringify(row[key]) !== JSON.stringify(previous![key])))) return null;
    if (type === 'volleyball') {
      const sideOut = value(row.sideOut);
      if (!winner || !outcome || serve !== winner || !pair) return null;
      const win = venueIndex(winner);
      if (pair[win] === 0) return null;
      // Recover only what the outcome/side-out actually proves about the
      // first visible rally. In-play points alone do not identify its server.
      const beforeServe = lastServe ?? (sideOut !== undefined ? (sideOut ? other(winner) : winner)
        : outcome === 'ace' ? winner : outcome === 'service_error' ? other(winner) : undefined);
      const prior = latest ?? pair.map((n, i) => n - Number(i === win));
      const result = applyVolleyballServeOutcome({
        homeScore: prior[venueIndex('home')], awayScore: prior[venueIndex('away')],
        servingTeam: beforeServe ?? winner
      }, outcome);
      const expected = isHome ? [result.homeScore, result.awayScore] : [result.awayScore, result.homeScore];
      // Classic changes the label between sets, not the cumulative scores.
      if (!pairEqual(pair, expected) || result.pointWinner !== winner ||
        (sideOut !== undefined && result.sideOut !== sideOut)) return null;
      rallyHistory.push({ winner, beforeServe });
    } else if (volleyballUndo && pair) {
      const undone = rallyHistory.pop();
      if (latest) {
        const decremented = [latest[0] - pair[0], latest[1] - pair[1]];
        if (!(pairEqual(decremented, [1, 0]) || pairEqual(decremented, [0, 1])) ||
          (undone && decremented[venueIndex(undone.winner)] !== 1)) return null;
      }
      if (undone?.beforeServe && serve !== undone.beforeServe) return null;
    } else if ((pair && latest && !pairEqual(pair, latest)) || (serve && lastServe && serve !== lastServe)) {
      // These rows can corroborate the current score/serve, not change them.
      return null;
    }
    if (!previous && type === 'clock_start' && pair && pairEqual(pair, [0, 0]) && value(row.gameClockMs) === 0) hasStart = true;
    else startOnly = false;
    if (pair) latest = pair;
    lastSet = set ?? lastSet;
    lastServe = serve ?? lastServe;
    previous = row;
    const label = type === 'volleyball' && winner
      ? outcome === 'service_error' ? `${side(winner === 'home' ? 'away' : 'home')} service error · point to ${side(winner)}`
        : `${side(winner)} ${outcome === 'ace' ? 'ace' : 'point'}`
      : type === 'period_change' ? 'Set changed' : type === 'undo' ? 'Correction' : 'Game activity';
    plays.push({ id: row.id, label });
  }
  if (latest && !pairEqual(latest, scores)) return null;
  if (!rows.length && !untouched && !cleanReset && !(startOnly && hasStart)) return null;
  const seed = untouched || cleanReset || (startOnly && hasStart);
  if ((gameSet !== undefined && lastSet !== undefined && gameSet !== lastSet) ||
    (gameServe !== undefined && lastServe !== undefined && gameServe !== lastServe)) return null;
  const set = gameSet ?? lastSet ?? (seed ? 0 : undefined);
  const serve = gameServe ?? lastServe ?? (seed ? 'home' : undefined);
  if (set === undefined || !labels[set] || !serve || (running && (!updated || savedClock === undefined))) return null;
  const elapsed = savedClock === undefined ? undefined : clock({
    liveClockMs: savedClock, liveClockRunning: running,
    liveClockUpdatedAt: updated ? new Date(ms(updated)) : undefined
  }).effectiveClockMs;
  return { home: scores[0], away: scores[1], yourTeam: side('home'), set: labels[set], serve: side(serve), elapsed, plays };
}
