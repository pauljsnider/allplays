'use strict';

const { getGameNotificationLifecycle } = require('./game-notification-core.cjs');
const { getTeamScorePair } = require('./score-orientation-core.cjs');

const plain = (v) => v != null && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const optional = (v, check) => v == null || check(v);
const str = (v) => typeof v === 'string';
const label = (v) => str(v) && !!v.trim();
const lower = (v) => v == null ? '' : v.trim().toLowerCase();
const score = (v) => Number.isSafeInteger(v) && v >= 0;
const clock = (v) => Number.isFinite(v) && v >= 0;
const bool = (v) => typeof v === 'boolean';
const side = (v) => v === 'home' || v === 'away';
const keys = (s) => s.split(' ');
const any = (obj, fields, test) => keys(fields).some((k) => test(obj[k]));
const present = (v) => v != null && v !== '';
const nonemptyBook = (v) => present(v) && (!(plain(v) || Array.isArray(v)) || Object.keys(v).length > 0);
const aliases = new Map(Object.entries({
  'ice hockey': 'hockey', fieldhockey: 'field hockey', 'field-hockey': 'field hockey',
  waterpolo: 'water polo', 'water-polo': 'water polo'
}));
const classic = ['Q1', 'Q2', 'Q3', 'Q4', 'OT'];
const sportPeriods = new Map(Object.entries({
  basketball: classic, 'field hockey': classic, lacrosse: classic, 'water polo': classic,
  soccer: ['H1', 'H2', 'ET1', 'ET2', 'PK'], hockey: ['P1', 'P2', 'P3', 'OT', 'SO'],
  volleyball: ['Set 1', 'Set 2', 'Set 3', 'Set 4', 'Set 5']
}));

class PreviewError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireEvidence(condition, code = 'failed-precondition') {
  if (!condition) throw new PreviewError(code);
}

function validId(id) {
  return label(id) && id.trim() === id && !id.includes('/') && id !== '.' &&
    id !== '..' && !/^__.*__$/s.test(id) && Buffer.byteLength(id, 'utf8') <= 1500;
}

function exactVersion(t) {
  return Number.isSafeInteger(t?.seconds) && Number.isInteger(t?.nanoseconds) &&
    t.nanoseconds >= 0 && t.nanoseconds < 1e9 ? [t.seconds, t.nanoseconds] : null;
}

const versionMs = ([seconds, nanos]) => seconds * 1000 + nanos / 1e6;
function millis(raw) {
  const t = typeof raw?.toMillis === 'function' && exactVersion(raw);
  return Number.isFinite(raw) ? raw : t ? versionMs(t) : NaN;
}
const positiveTime = (value) => millis(value) > 0;

function periodList(value) {
  requireEvidence(value == null || Array.isArray(value));
  const list = (value || []).map((p) => {
    const text = plain(p) ? p.label : p;
    requireEvidence(label(text));
    return text.trim();
  });
  requireEvidence(new Set(list).size === list.length);
  return list;
}

// Match raw tracker selection, not the mapped schedule row.
function resolvePeriods(game, team, configs) {
  const gameLabels = periodList(game.periods);
  requireEvidence(configs.every(({ id, data: c }) => label(c.name) && (!Object.hasOwn(c, 'id') || c.id === id) &&
    optional(c.baseType, str) && optional(c.columns, (v) => Array.isArray(v) && v.every(str))));
  requireEvidence(optional(game.sport, str) && optional(team.sport, str));
  const desired = lower(game.sport || team.sport);
  const assigned = game.statTrackerConfigId;
  const config = present(assigned)
    ? configs.find((c) => validId(assigned) && c.id === assigned)?.data
    : configs.find((c) => desired && lower(c.data.baseType) === desired && c.data.columns?.length)?.data ||
      (configs.length === 1 && configs[0].data.columns?.length ? configs[0].data : null);
  requireEvidence(!present(assigned) || config);
  // Blank columns normalize to Stat, so length alone implements the selection test.
  for (const { data: c } of configs) periodList(c.periods);
  const explicit = config?.periods == null ? gameLabels : periodList(config.periods);
  requireEvidence(config?.periods == null || explicit.length || !gameLabels.length);
  const sports = [game.sport, team.sport, config?.baseType].map(lower);
  requireEvidence(![...sports, lower(config?.name)].some((s) => s.includes('football')) &&
    !sports.some((s) => s === 'baseball' || s === 'softball'));
  const recognized = [...new Set(sports.map((s) => aliases.get(s) || s).filter((s) => sportPeriods.has(s)))];
  const resolved = lower(game.sport || team.sport || config?.baseType);
  const volleyball = resolved === 'volleyball';
  requireEvidence(recognized.length < 2 && (!recognized.includes('volleyball') || volleyball));
  const serve = game.servingTeam;
  requireEvidence(serve === undefined || serve === 'home' || (volleyball && serve === 'away'));
  let choices = explicit.length ? explicit : sportPeriods.get(recognized[0]) || classic;
  if (!sports.some(Boolean) && !explicit.length) {
    const formation = game.gamePlan || game.rotationPlan || game;
    requireEvidence(plain(formation));
    const { periodPrefix, numPeriods } = formation;
    for (const other of [game.gamePlan, game.rotationPlan, game]) {
      if (!other || other === formation) continue;
      requireEvidence(!any(other, 'periodPrefix numPeriods', (v) => v !== undefined) ||
        (other.periodPrefix === periodPrefix && other.numPeriods === numPeriods));
    }
    if (periodPrefix !== undefined || numPeriods !== undefined) {
      const count = numPeriods === undefined ? 2 : /^(?:[1-9]|1[0-9]|20)$/.test(numPeriods) &&
        (typeof numPeriods === 'number' || str(numPeriods)) ? Number(numPeriods) : NaN;
      requireEvidence(Number.isInteger(count) && (periodPrefix === undefined ||
        (label(periodPrefix) && /^[a-z]+$/i.test(periodPrefix.trim()))));
      const prefix = periodPrefix?.trim().toUpperCase() || ({ 4: 'Q', 7: 'I' })[count] || 'H';
      choices = Array.from({ length: count }, (_, i) => prefix + (i + 1));
    }
  }
  return { choices, volleyball, serve: volleyball ? 'home' : serve ?? null };
}

function opponentActivity(book) {
  requireEvidence(optional(book, plain));
  let activity = false;
  for (const row of Object.values(book || {})) {
    requireEvidence(plain(row) && !Object.hasOwn(row, 'playerNumber') && !Object.hasOwn(row, 'jerseyNumber'));
    for (const [key, v] of Object.entries(row)) {
      if (key === 'number') requireEvidence(optional(v, (n) => str(n) || score(n)));
      else if (['id', 'name', 'playerId', 'photoUrl'].includes(key)) requireEvidence(optional(v, str));
      else {
        requireEvidence(Number.isFinite(v));
        activity ||= v !== 0;
      }
    }
  }
  return activity;
}

function lineupActivity(lineup) {
  if (lineup == null) return false;
  const playerIds = (v) => Array.isArray(v) && v.every(validId);
  requireEvidence(plain(lineup) && playerIds(lineup.onCourt) && playerIds(lineup.bench));
  return lineup.onCourt.length > 0;
}

function resolveGame(game, team, ids, configs) {
  const { hasFinalMarker, canceled, deleted } = getGameNotificationLifecycle(game);
  requireEvidence(!hasFinalMarker && !canceled && !deleted &&
    (!Object.hasOwn(game, 'type') || game.type === 'game') &&
    Object.entries(ids).every(([k, id]) => optional(game[k], (v) => v === id)) &&
    (positiveTime(game.date) || (str(game.date) && Number.isFinite(Date.parse(game.date)))));
  requireEvidence(!any(game, 'status liveStatus', (v) => !optional(v, (s) => ['', 'scheduled', 'live'].includes(lowerIfString(s)))) &&
    !any(game, 'completed isFinal isCancelled isCanceled cancelled canceled deleted isDeleted started hasStarted live isSharedGame isPublicProjection isSynthetic badgeScoreControl', (v) => !optional(v, (b) => b === false)) &&
    !any(game, 'completedAt completedBy completedByName cancelledAt cancelledBy cancelledByName canceledAt canceledBy canceledByName deletedAt deletedBy deletedByName startedAt opponentTeamId sharedGameId sharedGamePath _sharedGamePath sharedScheduleId sharedScheduleSourceTeamId sharedScheduleOpponentTeamId sharedScheduleOpponentGameId statSheetPhotoUrl', present) &&
    !any(game, 'activationId liveBaseballState liveFootballState inning currentInning halfInning balls strikes outs', (v) => v != null) &&
    !Object.keys(game).some((k) => /^(diamond|trackingEngineActivat|trackingEngineRevision)/.test(k) && game[k] != null) &&
    [undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'].includes(game.trackingEngine) &&
    [undefined, null, '', 'venue'].includes(game.scoreOrientation) && optional(game.isHome, bool) &&
    !any(game, 'events liveEvents plays playByPlay gameLog scoringPlays pitches aggregatedStats playerStats teamStats boxScore statTotals stats liveStats privatePlayerStats', nonemptyBook));
  const noScores = !Object.hasOwn(game, 'homeScore') && !Object.hasOwn(game, 'awayScore');
  const { homeScore, awayScore } = noScores ? { homeScore: 0, awayScore: 0 } : game;
  const pair = getTeamScorePair({ ...game, homeScore, awayScore });
  requireEvidence(score(homeScore) && score(awayScore) &&
    Object.keys(pair).every((key) => optional(game[key], (v) => v === pair[key])) &&
    optional(game.score, (s) => plain(s) && Object.keys(s).length === 2 && s.home === homeScore && s.away === awayScore) &&
    !any(game, 'liveClockMs gameClockMs', (v) => !optional(v, clock)) &&
    !any(game, 'liveHasData liveClockRunning', (v) => !optional(v, bool)) &&
    !any(game, 'period currentPeriod liveClockPeriod', (v) => !optional(v, label)) &&
    !any(game, 'liveStartedAt trackingStartedAt', (v) => !optional(v, positiveTime)) &&
    optional(game.scoreStreamSessionId, str));
  const resolved = resolvePeriods(game, team, configs);
  const counters = opponentActivity(game.opponentStats);
  const hasLineup = lineupActivity(game.liveLineup);
  const activity = Boolean(homeScore || awayScore || counters || hasLineup || game.servingTeam === 'away' ||
    any(game, 'status liveStatus', (v) => lower(v) === 'live') ||
    any(game, 'liveHasData liveClockRunning liveClockMs gameClockMs liveStartedAt trackingStartedAt scoreStreamSessionId', Boolean) ||
    any(game, 'period currentPeriod liveClockPeriod', (v) => present(v) && v !== resolved.choices[0]));
  return { ...resolved, homeScore, awayScore, activity };
}

const lowerIfString = (s) => str(s) ? lower(s) : null;

function tags(data) {
  if (!Object.hasOwn(data, 'liveStatsVersion') && !Object.hasOwn(data, 'liveStatsEpoch')) return null;
  const epoch = data.liveStatsEpoch;
  requireEvidence(data.liveStatsVersion === 1 && str(epoch) &&
    (epoch === '' || (epoch.startsWith('id:') && validId(epoch.slice(3))) ||
      (epoch.startsWith('time:') && Number(epoch.slice(5)) > 0 && String(Number(epoch.slice(5))) === epoch.slice(5) &&
        Number.isFinite(Number(epoch.slice(5))))));
  return epoch;
}

// The mutable finish projection keeps the log type but drops details such as
// the volleyball outcome. Older events may omit the type entirely.
const mutableEventTypes = new Set(keys('game_log stat foul goal note sub substitution volleyball'));

function validateMutable(row, state, limit) {
  const { data: d, id } = row;
  if (row.book === 'events') {
    const time = Math.floor(millis(d.timestamp));
    requireEvidence(time > 0 && time < limit && str(d.text) && optional(d.gameTime, str) &&
      optional(d.period, label) && optional(d.type, (type) => mutableEventTypes.has(type)) &&
      (state.volleyball || d.type !== 'volleyball') && optional(d.statKey, label) &&
      optional(d.value, Number.isFinite) && optional(d.playerId, validId) && optional(d.isOpponent, bool));
    if (d.type === 'stat' || d.statKey != null) requireEvidence(label(d.statKey) && Number.isFinite(d.value));
  } else {
    requireEvidence(optional(d.playerId, (v) => v === id) && optional(d.playerName, str) &&
      optional(d.playerNumber, (v) => str(v) || score(v)) && optional(d.participated, bool) &&
      optional(d.didNotPlay, bool) && optional(d.participationStatus, label) &&
      optional(d.timeMs, clock) && (plain(d.stats) ? Object.values(d.stats).every(Number.isFinite) :
        d.stats === undefined && (typeof d.participated === 'boolean' || typeof d.didNotPlay === 'boolean' || label(d.participationStatus))));
  }
  return tags(d);
}

// Match the normalized outcomes from applyVolleyballServeOutcome. Without
// the previous serve, a rally point can legitimately have either sideOut value.
function validVolleyballOutcome(d) {
  if (!side(d.pointWinner) || d.servingTeam !== d.pointWinner || !bool(d.sideOut) ||
    !(d[d.pointWinner + 'Score'] > 0)) return false;
  switch (d.outcome) {
    case 'ace': return !d.sideOut;
    case 'service_error': case 'service-error': case 'service error': return d.sideOut;
    case 'home_point': case 'home-point': case 'home point': return d.pointWinner === 'home';
    case 'away_point': case 'away-point': case 'away point': return d.pointWinner === 'away';
    default: return false;
  }
}

function validateBroadcast({ data: d, id, created }, limit) {
  const time = Math.floor(millis(d.createdAt));
  requireEvidence(time > 0 && time < limit && optional(d.eventId, (v) => v === id) &&
    optional(d.period, label) && optional(d.gameClockMs, clock) &&
    (d.homeScore === undefined && d.awayScore === undefined || score(d.homeScore) && score(d.awayScore)));
  const haveScore = score(d.homeScore) && score(d.awayScore);
  const haveClock = haveScore && clock(d.gameClockMs) && label(d.period);
  const lineup = (v) => Array.isArray(v) && v.every((p) => label(p) || (plain(p) && validId(p.id || p.playerId)));
  requireEvidence(optional(d.onCourt, lineup) && optional(d.bench, lineup) &&
    optional(d.description, str) && optional(d.createdBy, validId));
  switch (d.type) {
    case 'stat':
      requireEvidence(Number.isFinite(d.value) && label(d.statKey ?? d.stat) &&
        (validId(d.playerId) || d.isOpponent === true) && optional(d.isOpponent, bool));
      if (d.statKey == null) requireEvidence(label(d.period));
      break;
    case 'score_update': requireEvidence(haveScore); break;
    case 'clock_start': case 'clock_pause': case 'clock_sync': case 'period_change':
      requireEvidence(haveClock); break;
    case 'reset': requireEvidence(haveClock && !d.homeScore && !d.awayScore && !d.gameClockMs); break;
    case 'lineup': requireEvidence(lineup(d.onCourt) && lineup(d.bench)); break;
    case 'sub': case 'substitution': requireEvidence(label(d.description) || lineup(d.onCourt)); break;
    case 'goal': requireEvidence(haveScore && (label(d.description) || label(d.statKey))); break;
    case 'note': requireEvidence(label(d.description) || label(d.text) || label(d.note)); break;
    case 'undo': case 'log_remove': requireEvidence(label(d.description)); break;
    case 'volleyball': requireEvidence(haveClock && validVolleyballOutcome(d)); break;
    default: requireEvidence(false);
  }
  return { id, type: d.type, time, created: Math.floor(versionMs(created)), epoch: tags(d) };
}

function resolveHistory(game, state, rows, mutable, readVersion) {
  const limit = Math.floor(versionMs(readVersion));
  const rawStamp = game.liveResetAt == null ? null : millis(game.liveResetAt);
  const resetId = game.liveResetEventId == null ? '' : str(game.liveResetEventId) ? game.liveResetEventId.trim() : null;
  requireEvidence((rawStamp === null || (rawStamp > 0 && Math.floor(rawStamp) < limit)) &&
    (resetId === '' || validId(resetId)));
  const priorEpoch = resetId ? 'id:' + resetId : rawStamp ? 'time:' + rawStamp : '';
  const items = rows.map((row) => validateBroadcast(row, limit)).sort((a, b) => a.time - b.time);
  const markers = items.filter((row) => row.type === 'reset');
  const latest = markers.at(-1);
  const boundary = rawStamp == null ? latest?.time : Math.floor(rawStamp);
  requireEvidence(!resetId || boundary != null);
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    // Classic Live commits the game boundary before broadcasting its reset.
    // A late matching marker confirms the epoch but never moves the boundary.
    const lateMatch = m === latest && m.id === resetId;
    requireEvidence(m.time !== markers[i - 1]?.time && (m.time <= boundary || lateMatch) &&
      (m.epoch === null || m.epoch === 'id:' + m.id) &&
      (m.time !== boundary || !resetId || m.id === resetId));
  }
  if (resetId && rawStamp === null) requireEvidence(latest?.id === resetId);
  const matching = resetId && markers.find((m) => m.id === resetId);
  requireEvidence(!matching || matching === latest);
  let activity = state.activity || mutable.length > 0;
  for (const row of mutable) {
    const epoch = validateMutable(row, state, limit);
    requireEvidence(epoch === null || epoch === priorEpoch);
  }
  let nextMarker = 0;
  let lastTaggedGeneration = -1;
  let lastTaggedTime;
  for (const item of items) {
    if (item.type === 'reset') continue;
    while (markers[nextMarker]?.time < item.time) nextMarker++;
    requireEvidence(item.time !== boundary && markers[nextMarker]?.time !== item.time &&
      !(matching && item.time > matching.time && item.time < boundary));
    if (boundary != null && item.time < boundary) {
      requireEvidence(item.created < boundary);
      if (item.epoch === null) continue;
      const before = markers[nextMarker - 1];
      const after = markers[nextMarker];
      let generation = -1;
      if (before && item.epoch === 'id:' + before.id) {
        generation = nextMarker - 1;
      } else if (after && after.time < boundary && item.epoch === 'id:' + after.id) {
        // The reset stamp was replaced by a later reset. Its late marker
        // can corroborate a tagged play, but never across another marker.
        generation = nextMarker;
      } else {
        // A time-only generation need not have produced a marker.
        const epochTime = item.epoch.startsWith('time:') ? Number(item.epoch.slice(5)) : null;
        requireEvidence(!before && (item.epoch === '' || (epochTime && Math.floor(epochTime) < item.time)));
      }
      requireEvidence(generation >= lastTaggedGeneration &&
        (generation === lastTaggedGeneration || item.time !== lastTaggedTime));
      lastTaggedGeneration = generation;
      lastTaggedTime = item.time;
    } else {
      requireEvidence((item.epoch === null || item.epoch === priorEpoch) && (state.volleyball || item.type !== 'volleyball'));
      activity = true;
    }
  }
  return { activity, priorEpoch };
}

module.exports = { PreviewError, requireEvidence, plain, validId, exactVersion, resolvePeriods, resolveGame, resolveHistory };
