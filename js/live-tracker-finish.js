import { canTrustScoreLogForFinalization, reconcileFinalScoreFromLog } from './live-tracker-integrity.js';
import { splitPlayerStatsByVisibility, getPrivatePlayerStatIds } from './stat-leaderboards.js?v=11';

export function buildScoreReconciliationNote(requestedHome, requestedAway, finalHome, finalAway) {
  return `Score reconciled from ${requestedHome}-${requestedAway} to ${finalHome}-${finalAway} based on scoring events`;
}

export function buildOpponentStatsSnapshotFromEntries({ opponentEntries = [], columns = [] } = {}) {
  const opponentStats = {};
  const safeColumns = Array.isArray(columns) ? columns : [];

  (Array.isArray(opponentEntries) ? opponentEntries : []).forEach((opp) => {
    if (!opp?.id) return;
    opponentStats[opp.id] = {
      name: opp.name || '',
      number: opp.number || '',
      playerId: opp.playerId || null,
      photoUrl: opp.photoUrl || ''
    };
    safeColumns.forEach((col) => {
      const key = col.toLowerCase();
      opponentStats[opp.id][key] = opp.stats?.[key] || 0;
    });
    opponentStats[opp.id].fouls = opp.stats?.fouls || 0;
  });

  return opponentStats;
}

function normalizeElapsedTimeMs(value) {
  const timeMs = Number(value);
  if (!Number.isFinite(timeMs)) return null;
  return Math.max(0, timeMs);
}

function getPlayerElapsedTimeMs(playerStats) {
  return normalizeElapsedTimeMs(playerStats?.time)
    ?? normalizeElapsedTimeMs(playerStats?.timeMs)
    ?? 0;
}

function collectExplicitAppearancePlayerIds({ activePlayerIds = [], substitutions = [] } = {}) {
  const playerIds = new Set();

  (Array.isArray(activePlayerIds) ? activePlayerIds : []).forEach((playerId) => {
    if (playerId) playerIds.add(playerId);
  });

  (Array.isArray(substitutions) ? substitutions : []).forEach((substitution) => {
    const outId = substitution?.out;
    const inId = substitution?.in;
    if (outId) playerIds.add(outId);
    if (inId) playerIds.add(inId);
  });

  return playerIds;
}

function hasLiveTrackerParticipation(playerStats = {}, columns = [], hasExplicitAppearance = false) {
  if (hasExplicitAppearance) return true;

  const timeMs = getPlayerElapsedTimeMs(playerStats);
  if (timeMs > 0) return true;

  return (Array.isArray(columns) ? columns : []).some((col) => {
    const key = String(col || '').toLowerCase();
    return Number(playerStats?.[key] || 0) !== 0;
  }) || Number(playerStats?.fouls || 0) !== 0;
}

export function buildFinishCompletionPlan({
  requestedHome,
  requestedAway,
  liveHome,
  liveAway,
  scoreLogIsComplete = false,
  log = [],
  currentPeriod = '',
  currentClock = '',
  summary = '',
  reportSummary,
  sendEmail = false,
  encodeRedirectIds = false,
  teamId,
  gameId,
  isHome = true,
  isSharedMirror = false,
  teamName = '',
  opponentName = 'Unknown Opponent',
  recipientEmail = '',
  columns = [],
  statTrackerConfig = {},
  roster = [],
  statsByPlayerId = {},
  activePlayerIds = [],
  substitutions = [],
  opponentEntries = [],
  currentUserUid = null,
  statsEpoch,
  buildEmailBody = () => ''
} = {}) {
  const privateStatIds = getPrivatePlayerStatIds(statTrackerConfig);

  let finalHome = Number.isFinite(Number(requestedHome)) ? Number(requestedHome) : 0;
  let finalAway = Number.isFinite(Number(requestedAway)) ? Number(requestedAway) : 0;
  let scoreReconciliation = {
    home: finalHome,
    away: finalAway,
    mismatch: false,
    derived: { home: finalHome, away: finalAway }
  };

  const normalizedLiveHome = Number.isFinite(Number(liveHome)) ? Number(liveHome) : 0;
  const normalizedLiveAway = Number.isFinite(Number(liveAway)) ? Number(liveAway) : 0;
  const requestedScoreMatchesLive = finalHome === normalizedLiveHome && finalAway === normalizedLiveAway;

  if (requestedScoreMatchesLive && scoreLogIsComplete && canTrustScoreLogForFinalization({ liveHome, liveAway, log })) {
    scoreReconciliation = reconcileFinalScoreFromLog({
      requestedHome: finalHome,
      requestedAway: finalAway,
      log
    });
    finalHome = scoreReconciliation.home;
    finalAway = scoreReconciliation.away;
  }

  const safeColumns = Array.isArray(columns) ? columns : [];
  const safeRoster = Array.isArray(roster) ? roster : {};
  const safeStatsByPlayerId = statsByPlayerId && typeof statsByPlayerId === 'object' ? statsByPlayerId : {};
  const explicitAppearancePlayerIds = collectExplicitAppearancePlayerIds({ activePlayerIds, substitutions });
  const effectiveLog = Array.isArray(log) ? [...log] : [];
  let reconciliationNote = '';

  if (scoreReconciliation.mismatch) {
    reconciliationNote = buildScoreReconciliationNote(requestedHome, requestedAway, finalHome, finalAway);
  }

  const eventWrites = effectiveLog.map((entry) => {
    const hasVideoTimestampMetadata = Object.prototype.hasOwnProperty.call(entry.undoData || {}, 'streamRelativeTimestampMs');
    return {
      data: {
        text: entry.text,
        gameTime: entry.clock,
        period: entry.period,
        timestamp: entry.ts || Date.now(),
        type: entry.undoData?.type || 'game_log',
        playerId: entry.undoData?.playerId || null,
        statKey: entry.undoData?.statKey || null,
        value: entry.undoData?.value || null,
        isOpponent: entry.undoData?.isOpponent || false,
        createdBy: currentUserUid,
        ...(hasVideoTimestampMetadata ? {
          videoTimestampCaptureActive: entry.undoData.videoTimestampCaptureActive,
          streamRelativeTimestampMs: entry.undoData.streamRelativeTimestampMs,
          videoTimestampUnavailableReason: entry.undoData.videoTimestampUnavailableReason
        } : {})
      }
    };
  });

  const aggregatedStatsWrites = safeRoster.map((player) => {
    const playerStats = safeStatsByPlayerId[player.id] || {};
    const statsObj = {};
    safeColumns.forEach((col) => {
      const key = col.toLowerCase();
      statsObj[key] = playerStats[key] || 0;
    });
    statsObj.fouls = playerStats.fouls || 0;
    const actuallyParticipated = hasLiveTrackerParticipation(
      playerStats,
      safeColumns,
      explicitAppearancePlayerIds.has(player.id)
    );

    const baseData = {
      playerName: player.name,
      playerNumber: player.num,
      timeMs: getPlayerElapsedTimeMs(playerStats),
      participated: actuallyParticipated,
      participationStatus: actuallyParticipated ? 'appeared' : 'did-not-appear',
      participationSource: 'live-tracker-finish',
      ...(actuallyParticipated ? {} : { didNotPlay: true })
    };

    const { publicStats, privateStats } = splitPlayerStatsByVisibility(statTrackerConfig, statsObj);

    const write = {
      playerId: player.id,
      data: {
        ...baseData,
        ...(typeof statsEpoch === 'string' ? { liveStatsVersion: 1, liveStatsEpoch: statsEpoch } : {}),
        stats: publicStats
      }
    };
    if (Object.keys(privateStats).length > 0) {
      write.privateData = {
        ...(typeof statsEpoch === 'string' ? { liveStatsVersion: 1, liveStatsEpoch: statsEpoch } : {}),
        participated: baseData.participated,
        participationSource: baseData.participationSource,
        stats: privateStats
      };
    }
    return write;
  });

  const gameUpdate = {
    scoreOrientation: isSharedMirror ? 'team-opponent' : 'venue',
    homeScore: isHome === false && !isSharedMirror ? finalAway : finalHome,
    awayScore: isHome === false && !isSharedMirror ? finalHome : finalAway,
    ...(typeof reportSummary === 'string' ? { summary: reportSummary.trim() ? reportSummary : '' } : {}),
    status: 'completed',
    liveStatus: 'completed',
    opponentStats: buildOpponentStatsSnapshotFromEntries({
      opponentEntries,
      columns: safeColumns
    })
  };

  const redirectHref = encodeRedirectIds
    ? 'game.html#' + new URLSearchParams({ teamId, gameId })
    : `game.html#teamId=${teamId}&gameId=${gameId}`;
  const navigation = [];

  if (sendEmail) {
    const subject = `${teamName} vs ${opponentName || 'Unknown Opponent'} - Game Summary`;
    const body = buildEmailBody(finalHome, finalAway, summary, effectiveLog);
    navigation.push({
      type: 'mailto',
      href: `mailto:${recipientEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
      delayMs: 0
    });
    navigation.push({
      type: 'redirect',
      href: redirectHref,
      delayMs: 500
    });
  } else {
    navigation.push({
      type: 'redirect',
      href: redirectHref,
      delayMs: 0
    });
  }

  return {
    finalHome,
    finalAway,
    ...(typeof statsEpoch === 'string' ? { statsEpoch } : {}),
    scoreReconciliation,
    reconciliationNote,
    eventWrites,
    aggregatedStatsWrites,
    gameUpdate,
    updateReportSummary: typeof reportSummary === 'string',
    navigation
  };
}

export function prepareFinishPlanForSave({
  finishPlanArgs = {},
  period = '',
  clock = '',
  now = () => Date.now(),
  buildPlan = buildFinishCompletionPlan
} = {}) {
  let finishPlan = buildPlan(finishPlanArgs);
  let addedReconciliationLogEntry = null;
  let updatedLog = Array.isArray(finishPlanArgs.log) ? finishPlanArgs.log : [];

  if (finishPlan.scoreReconciliation.mismatch) {
    addedReconciliationLogEntry = {
      text: finishPlan.reconciliationNote,
      ts: now(),
      period,
      clock
    };
    updatedLog = [addedReconciliationLogEntry, ...updatedLog];
    finishPlan = buildPlan({
      ...finishPlanArgs,
      log: updatedLog
    });
  }

  return {
    finishPlan,
    addedReconciliationLogEntry,
    updatedLog
  };
}

export function executeFinishNavigationPlan(navigation = [], {
  navigate = (href) => {
    window.location.href = href;
  },
  schedule = (callback, delayMs) => window.setTimeout(callback, delayMs),
  isCurrent = () => true
} = {}) {
  (Array.isArray(navigation) ? navigation : []).forEach((step) => {
    const run = () => { if (isCurrent()) navigate(step.href); };
    if ((step?.delayMs || 0) > 0) {
      schedule(run, step.delayMs);
      return;
    }
    run();
  });
}
