'use strict';

const { exactStoredEqual, hasDiscardableLifecycle } = require('./game-notification-core.cjs');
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

const compareVersion = (a, b) => a[0] - b[0] || a[1] - b[1];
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

// Persisted lists use IDs; older broadcasts may also carry player objects.
function validLineupLists(lists, getId) {
  const seen = new Set();
  return lists.every((list) => Array.isArray(list) && list.every((player) => {
    const id = getId(player);
    if (!validId(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  }));
}

function broadcastLineupId(player) {
  if (!plain(player)) return player;
  const id = player.id ?? player.playerId;
  if (!optional(player.id, (v) => v === id) || !optional(player.playerId, (v) => v === id)) return null;
  return id;
}

function lineupActivity(lineup) {
  if (lineup == null) return false;
  requireEvidence(plain(lineup) && validLineupLists([lineup.onCourt, lineup.bench], (id) => id));
  return lineup.onCourt.length > 0;
}

function resolveGame(game, team, ids, configs, readVersion, retainedLineup = false) {
  requireEvidence(hasDiscardableLifecycle(game) &&
    Object.entries(ids).every(([k, id]) => optional(game[k], (v) => v === id)) &&
    (positiveTime(game.date) || (str(game.date) && Number.isFinite(Date.parse(game.date)))));
  requireEvidence(!any(game, 'isSharedGame isPublicProjection isSynthetic badgeScoreControl', (v) => !optional(v, (b) => b === false)) &&
    !any(game, 'completedAt completedBy completedByName cancelledAt cancelledBy cancelledByName canceledAt canceledBy canceledByName deletedAt deletedBy deletedByName startedAt opponentTeamId sharedGameId sharedGamePath _sharedGamePath sharedScheduleId sharedScheduleSourceTeamId sharedScheduleOpponentTeamId sharedScheduleOpponentGameId statSheetPhotoUrl', present) &&
    !any(game, 'activationId liveBaseballState liveFootballState inning currentInning halfInning balls strikes outs', (v) => v != null) &&
    !Object.keys(game).some((k) => /^(diamond|trackingEngineActivat|trackingEngineRevision)/.test(k) && game[k] != null) &&
    [undefined, null, '', 'legacy', 'legacy-v1', 'classic', 'standard'].includes(game.trackingEngine) &&
    [undefined, null, '', 'venue'].includes(game.scoreOrientation) && optional(game.isHome, bool) &&
    !any(game, 'events liveEvents plays playByPlay gameLog scoringPlays pitches aggregatedStats playerStats teamStats boxScore statTotals stats liveStats privatePlayerStats', nonemptyBook));
  const noScores = !Object.hasOwn(game, 'homeScore') && !Object.hasOwn(game, 'awayScore');
  const { homeScore, awayScore } = noScores ? { homeScore: 0, awayScore: 0 } : game;
  const pair = getTeamScorePair({ ...game, homeScore, awayScore });
  // Classic resume reads the legacy clock only when neither modern alias is set.
  const fallbackClock = game.liveClockMs == null && game.gameClockMs == null ? game.clock : undefined;
  requireEvidence(score(homeScore) && score(awayScore) &&
    Object.keys(pair).every((key) => optional(game[key], (v) => v === pair[key])) &&
    optional(game.score, (s) => plain(s) && Object.keys(s).length === 2 && s.home === homeScore && s.away === awayScore) &&
    !any(game, 'liveClockMs gameClockMs', (v) => !optional(v, clock)) && optional(fallbackClock, clock) &&
    !any(game, 'liveHasData liveClockRunning', (v) => !optional(v, bool)) &&
    !any(game, 'period currentPeriod liveClockPeriod', (v) => !optional(v, label)) &&
    !any(game, 'liveStartedAt trackingStartedAt', (v) => !optional(v,
      (stamp) => positiveTime(stamp) && millis(stamp) <= versionMs(readVersion))) &&
    optional(game.scoreStreamSessionId, str));
  const resolved = resolvePeriods(game, team, configs);
  const counters = opponentActivity(game.opponentStats);
  const hasLineup = lineupActivity(game.liveLineup);
  const activity = Boolean(homeScore || awayScore || fallbackClock || counters || (hasLineup && !retainedLineup) || game.servingTeam === 'away' ||
    any(game, 'status liveStatus', (v) => lower(v) === 'live') ||
    any(game, 'liveHasData liveClockRunning liveClockMs gameClockMs liveStartedAt trackingStartedAt scoreStreamSessionId', Boolean) ||
    any(game, 'period currentPeriod liveClockPeriod', (v) => present(v) && v !== resolved.choices[0]));
  return { ...resolved, homeScore, awayScore, activity };
}

function validEpoch(epoch) {
  if (!str(epoch)) return false;
  if (epoch === '') return true;
  if (epoch.startsWith('id:')) return validId(epoch.slice(3));
  const time = Number(epoch.slice(5));
  return epoch.startsWith('time:') && Number.isFinite(time) && time > 0 && 'time:' + time === epoch;
}

function tags(data) {
  if (!Object.hasOwn(data, 'liveStatsVersion') && !Object.hasOwn(data, 'liveStatsEpoch')) return null;
  requireEvidence(data.liveStatsVersion === 1 && validEpoch(data.liveStatsEpoch));
  return data.liveStatsEpoch;
}

// The mutable finish projection keeps the log type but drops details such as
// the volleyball outcome. Older events may omit the type entirely.
const mutableEventTypes = new Set(keys('game_log stat foul goal note sub substitution volleyball'));

function validGoalStat(d) {
  return d.statKey === 'goals' && d.value === 1 &&
    optional(d.playerId, validId) && optional(d.isOpponent, bool);
}

function validParticipation(d) {
  const status = d.participationStatus;
  if (!optional(d.participated, bool) || !optional(d.didNotPlay, bool) ||
      !optional(status, (v) => v === 'appeared' || v === 'did-not-appear')) return false;
  const appeared = d.participated === true || status === 'appeared';
  const didNotAppear = d.participated === false || status === 'did-not-appear' || d.didNotPlay === true;
  return !(appeared && didNotAppear);
}

function validateMutable(row, state, limit) {
  const { data: d, id } = row;
  if (row.book === 'events') {
    const time = Math.floor(millis(d.timestamp));
    // Both Classic resume paths project a pre-clock broadcast into a finish
    // log with no period label. The game and broadcast shapes are unchanged.
    const preClockFinishLog = d.period === '' && /^finish-log-[0-9]{6,}$/.test(id);
    requireEvidence(time > 0 && time < limit && str(d.text) && optional(d.gameTime, str) &&
      (preClockFinishLog || optional(d.period, label)) && optional(d.type, (type) => mutableEventTypes.has(type)) &&
      (state.volleyball || d.type !== 'volleyball') && optional(d.statKey, label) &&
      optional(d.value, Number.isFinite) && optional(d.playerId, validId) && optional(d.isOpponent, bool));
    if (d.type === 'goal') requireEvidence(validGoalStat(d));
    else if (d.type === 'stat' || d.statKey != null) requireEvidence(label(d.statKey) && Number.isFinite(d.value));
  } else {
    requireEvidence(optional(d.playerId, (v) => v === id) && optional(d.playerName, str) &&
      optional(d.playerNumber, (v) => str(v) || score(v)) && validParticipation(d) &&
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

function validateBroadcast({ data: d, id, created }, limit, readVersion) {
  const time = Math.floor(millis(d.createdAt));
  const precise = readVersion && exactVersion(d.createdAt);
  requireEvidence(time > 0 && (precise ? compareVersion(precise, readVersion) < 0 : time < limit) && optional(d.eventId, (v) => v === id) &&
    optional(d.period, label) && optional(d.gameClockMs, clock) &&
    (d.homeScore === undefined && d.awayScore === undefined || score(d.homeScore) && score(d.awayScore)));
  const haveScore = score(d.homeScore) && score(d.awayScore);
  const haveClock = haveScore && clock(d.gameClockMs) && label(d.period);
  requireEvidence(validLineupLists([d.onCourt ?? [], d.bench ?? []], broadcastLineupId) &&
    optional(d.description, str) && optional(d.createdBy, validId) &&
    optional(d.sport, str) && optional(d.servingTeam, side) &&
    !any(d, 'baseballState liveBaseballState footballState liveFootballState', (v) => v != null));
  const sport = lower(d.sport);
  requireEvidence(!sport.includes('football') && !['baseball', 'softball'].includes(sport));
  const volleyball = d.type === 'volleyball' || sport === 'volleyball' || d.servingTeam != null;
  requireEvidence(!volleyball || !sport || sport === 'volleyball');
  switch (d.type) {
    case 'stat':
      requireEvidence(Number.isFinite(d.value) && optional(d.isOpponent, bool));
      if (d.statKey == null) {
        requireEvidence(label(d.stat) && label(d.period) && validId(d.playerId));
      } else {
        requireEvidence(label(d.statKey) && optional(d.playerId, validId) &&
          (d.playerId != null || d.isOpponent === true));
      }
      break;
    case 'score_update':
      requireEvidence(haveScore && optional(d.previousHomeScore, score) && optional(d.previousAwayScore, score));
      break;
    case 'clock_start': case 'clock_pause': case 'clock_sync': case 'period_change':
      requireEvidence(haveClock); break;
    case 'reset': requireEvidence(haveClock && !d.homeScore && !d.awayScore && !d.gameClockMs); break;
    case 'lineup': requireEvidence(Array.isArray(d.onCourt) && Array.isArray(d.bench)); break;
    case 'sub': case 'substitution': requireEvidence(label(d.description) || Array.isArray(d.onCourt)); break;
    case 'goal': {
      // Older broadcasts can omit teamSide; the viewer uses isOpponent to
      // choose the stat book. If both are supplied they must agree.
      const teamSide = d.isOpponent ? 'away' : 'home';
      requireEvidence(haveScore && validGoalStat(d) && optional(d.teamSide, (v) => v === teamSide) &&
        d[teamSide + 'Score'] > 0);
      break;
    }
    case 'note': requireEvidence(label(d.description) || label(d.text) || label(d.note)); break;
    case 'undo': case 'log_remove': requireEvidence(label(d.description)); break;
    case 'volleyball': requireEvidence(haveClock && validVolleyballOutcome(d)); break;
    default: requireEvidence(false);
  }
  return { id, type: d.type, volleyball, time, created: Math.floor(versionMs(created)), epoch: tags(d) };
}

// Keep legacy numeric evidence conservative: no ordering within its millisecond.
function strictlyBeforeReset(row, marker) {
  const event = exactVersion(row.data.createdAt);
  const cutoff = exactVersion(marker.data.createdAt);
  return cutoff && (event ? compareVersion(event, cutoff) < 0 :
    Math.floor(millis(row.data.createdAt)) < Math.floor(versionMs(cutoff))) &&
    compareVersion(row.created, marker.created) < 0 && compareVersion(row.version, marker.created) < 0;
}

function resolveHistory(game, state, rows, mutable, readVersion, proven) {
  const limit = Math.floor(versionMs(readVersion));
  const rawStamp = game.liveResetAt == null ? null : millis(game.liveResetAt);
  const resetId = game.liveResetEventId == null ? '' : str(game.liveResetEventId) ? game.liveResetEventId.trim() : null;
  const current = proven && resetId === proven.id && exactStoredEqual(game.liveResetAt, proven.data.createdAt);
  if (proven) {
    requireEvidence(compareVersion(exactVersion(proven.data.createdAt), readVersion) < 0 &&
      compareVersion(proven.version, readVersion) < 0, 'internal');
    rows = rows.filter((row) => {
      if (row.id === proven.id) return !current;
      if (strictlyBeforeReset(row, proven)) {
        validateBroadcast(row, limit, readVersion);
        return false;
      }
      const event = exactVersion(row.data.createdAt);
      const stamp = exactVersion(proven.data.createdAt);
      requireEvidence((event ? compareVersion(event, stamp) > 0 :
        Math.floor(millis(row.data.createdAt)) > Math.floor(versionMs(stamp))) &&
        compareVersion(row.created, proven.version) > 0 && compareVersion(row.version, proven.version) > 0);
      return true;
    });
  }
  if (current) {
    const priorEpoch = 'id:' + resetId;
    for (const row of mutable) {
      const epoch = validateMutable(row, state, limit);
      requireEvidence(epoch === null || epoch === priorEpoch);
    }
    for (const row of rows) {
      const item = validateBroadcast(row, limit, readVersion);
      requireEvidence(item.type !== 'reset' && (item.epoch === null || item.epoch === priorEpoch) &&
        (state.volleyball || !item.volleyball));
    }
    return { activity: Boolean(state.activity || mutable.length || rows.length), priorEpoch };
  }
  requireEvidence((rawStamp === null || (rawStamp > 0 && Math.floor(rawStamp) < limit)) &&
    (resetId === '' || validId(resetId)));
  const priorEpoch = resetId ? 'id:' + resetId : rawStamp ? 'time:' + rawStamp : '';
  const items = rows.map((row) => validateBroadcast(row, limit)).sort((a, b) => a.time - b.time);
  requireEvidence(!resetId || !items.some((row) => row.id === resetId && row.type !== 'reset'));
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
  // Track Live publishes its matching marker before the game reset. A play
  // crossing either write is ambiguous even if its request predates both.
  const retirementCutoff = matching ? Math.min(matching.time, boundary) : boundary;
  let activity = state.activity || mutable.length > 0;
  for (const row of mutable) {
    const epoch = validateMutable(row, state, limit);
    requireEvidence(epoch === null || epoch === priorEpoch);
  }
  let nextMarker = 0;
  // Time-only resets have no marker; they precede the retired ID
  // generations corroborated by the ordered markers. Initial v1 is time 0.
  let lastGeneration = null;
  let lastTaggedTime;
  let latestCreatedInGeneration = 0;
  for (const item of items) {
    if (item.type === 'reset') continue;
    while (markers[nextMarker]?.time < item.time) nextMarker++;
    requireEvidence(item.time !== boundary && markers[nextMarker]?.time !== item.time);
    if (boundary != null && item.time < boundary) {
      requireEvidence(item.time < retirementCutoff && item.created < retirementCutoff);
      if (item.epoch === null) continue;
      const before = markers[nextMarker - 1];
      const after = markers[nextMarker];
      requireEvidence(!resetId || item.epoch !== priorEpoch);
      let markerIndex = -1;
      let epochTime = 0;
      if (before && item.epoch === 'id:' + before.id) {
        markerIndex = nextMarker - 1;
      } else if (after && after.time < boundary && item.epoch === 'id:' + after.id) {
        // The reset stamp was replaced by a later reset. Its late marker
        // can corroborate a tagged play, but never across another marker.
        markerIndex = nextMarker;
      } else {
        // A time-only generation need not have produced a marker.
        epochTime = item.epoch.startsWith('time:') ? Number(item.epoch.slice(5)) : 0;
        requireEvidence(!before && (item.epoch === '' || (epochTime && Math.floor(epochTime) < item.time)));
      }
      const nextBoundary = markers[markerIndex + 1]?.time ?? boundary;
      requireEvidence(item.created < nextBoundary);
      if (lastGeneration) {
        const order = markerIndex - lastGeneration.markerIndex || epochTime - lastGeneration.epochTime;
        requireEvidence(order >= 0 && (order === 0 ||
          (item.time !== lastTaggedTime && (!epochTime ||
            Math.max(lastTaggedTime, latestCreatedInGeneration) < Math.floor(epochTime)))));
        if (order > 0) latestCreatedInGeneration = 0;
      }
      lastGeneration = { markerIndex, epochTime };
      lastTaggedTime = item.time;
      latestCreatedInGeneration = Math.max(latestCreatedInGeneration, item.created);
    } else {
      requireEvidence((item.epoch === null || item.epoch === priorEpoch) && (state.volleyball || !item.volleyball));
      activity = true;
    }
  }
  return { activity, priorEpoch };
}

module.exports = { PreviewError, requireEvidence, plain, validId, validEpoch, exactVersion, compareVersion, resolvePeriods, resolveGame, resolveHistory, strictlyBeforeReset };
