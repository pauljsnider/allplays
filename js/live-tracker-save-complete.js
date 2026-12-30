import { getLiveStatsEpoch } from './live-aggregate-stats.js?v=2';
import { acquireSingleFlightLock, releaseSingleFlightLock } from './live-tracker-integrity.js?v=5';
import { resolveSummaryRecipient } from './live-tracker-email.js?v=2';
import { buildFinishCompletionPlan, executeFinishNavigationPlan } from './live-tracker-finish.js?v=12';
import { normalizeLiveTrackerFinishPlan } from './live-tracker-queue.js?v=2';


const TRANSIENT_FINALIZATION_ERROR_CODES = new Set([
  'aborted',
  'deadline-exceeded',
  'unavailable'
]);

const PERMANENT_FINALIZATION_ERROR_CODES = new Set([
  'already-exists',
  'cancelled',
  'data-loss',
  'failed-precondition',
  'invalid-argument',
  'not-found',
  'out-of-range',
  'permission-denied',
  'resource-exhausted',
  'unauthenticated',
  'unimplemented'
]);

function normalizeErrorCode(error) {
  return String(error?.code || '')
    .trim()
    .toLowerCase()
    .replace(/^firestore\//, '');
}

export function isTransientFinalizationFailure(error, { navigatorRef = globalThis?.navigator } = {}) {
  if (navigatorRef?.onLine === false) {
    return true;
  }

  const code = normalizeErrorCode(error);
  if (code.startsWith('auth/') && code !== 'auth/network-request-failed') {
    return false;
  }
  if (PERMANENT_FINALIZATION_ERROR_CODES.has(code)) {
    return false;
  }
  if (TRANSIENT_FINALIZATION_ERROR_CODES.has(code) || code === 'auth/network-request-failed') {
    return true;
  }

  const message = String(error?.message || '').toLowerCase();
  return /\b(client is offline|offline|network error|network request failed|failed to fetch|internet connection)\b/.test(message);
}

export const LIVE_TRACKER_MAX_PRIMARY_BATCH_WRITES = 500;
export const LIVE_TRACKER_MAX_EVENT_BATCH_WRITES = 500;
export const LIVE_TRACKER_MAX_AGGREGATED_STATS_BATCH_WRITES = 450;

export function buildLiveTrackerFinishEventDocumentId(index) {
  return `finish-log-${String(Number(index || 0) + 1).padStart(6, '0')}`;
}

function defaultFormatClock(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60).toString().padStart(2, '0');
  const sec = (s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
}

export function addFinishPlanWritesToBatch({
  finishPlan,
  batch,
  db,
  currentTeamId,
  currentGameId,
  createCollectionRef,
  createDocRef
} = {}) {
  (finishPlan?.eventWrites || []).forEach(({ data }, index) => {
    const eventRef = createDocRef(
      db,
      `teams/${currentTeamId}/games/${currentGameId}/events`,
      buildLiveTrackerFinishEventDocumentId(index)
    );
    batch.set(eventRef, data);
  });

  const gameRef = createDocRef(db, `teams/${currentTeamId}/games`, currentGameId);
  batch.update(gameRef, normalizeLiveTrackerFinishPlan(finishPlan).gameUpdate);
}

export function addEventWritesToBatch({
  eventWrites = [],
  batch,
  db,
  currentTeamId,
  currentGameId,
  createCollectionRef,
  createDocRef,
  startIndex = 0
} = {}) {
  eventWrites.forEach(({ data }, index) => {
    const eventRef = createDocRef(
      db,
      `teams/${currentTeamId}/games/${currentGameId}/events`,
      buildLiveTrackerFinishEventDocumentId(startIndex + index)
    );
    batch.set(eventRef, data);
  });
}

export function addAggregatedStatsWritesToBatch({
  aggregatedStatsWrites = [],
  batch,
  db,
  currentTeamId,
  currentGameId,
  createDocRef
} = {}) {
  aggregatedStatsWrites.forEach(({ playerId, data, privateData }) => {
    const statsRef = createDocRef(db, `teams/${currentTeamId}/games/${currentGameId}/aggregatedStats`, playerId);
    const privateStatsRef = createDocRef(db, `teams/${currentTeamId}/games/${currentGameId}/privatePlayerStats`, playerId);
    batch.set(statsRef, data);
    if (privateData) {
      batch.set(privateStatsRef, privateData);
    } else {
      batch.delete(privateStatsRef);
    }
  });
}

export function getAggregatedStatsWriteOperationCount() {
  // Every player stages a public set and either a private set or a private
  // delete, so both public-only and public/private rows consume two writes.
  return 2;
}

export function countAggregatedStatsWriteOperations(aggregatedStatsWrites = []) {
  return aggregatedStatsWrites.reduce(
    (total, write) => total + getAggregatedStatsWriteOperationCount(write),
    0
  );
}

export async function commitFinishPlan({
  finishPlan,
  db,
  currentTeamId,
  currentGameId,
  createBatch,
  createCollectionRef,
  createDocRef,
  persistStats = null,
  persistFinishWrites = null,
  maxPrimaryBatchWrites = LIVE_TRACKER_MAX_PRIMARY_BATCH_WRITES,
  maxEventBatchWrites = LIVE_TRACKER_MAX_EVENT_BATCH_WRITES,
  maxAggregatedStatsBatchWrites = LIVE_TRACKER_MAX_AGGREGATED_STATS_BATCH_WRITES,
  beforePrimaryCommit = null,
  isCurrent = () => true
} = {}) {
  const requireCurrent = () => {
    if (!isCurrent()) throw new Error('Tracker scope retired.');
  };
  requireCurrent();
  if (persistStats && !persistFinishWrites) throw new Error('Missing epoch-checked finish writer.');
  finishPlan = normalizeLiveTrackerFinishPlan(finishPlan);
  const eventWrites = finishPlan.eventWrites || [];
  const aggregatedStatsWrites = finishPlan?.aggregatedStatsWrites || [];
  const legacyPrimaryBatchWriteCount = eventWrites.length + 1;

  if (typeof beforePrimaryCommit === 'function') {
    await beforePrimaryCommit({ finishPlan });
  }

  const eventBatchSizes = [];
  for (let i = 0; i < eventWrites.length; i += maxEventBatchWrites) {
    requireCurrent();
    const eventBatch = createBatch(db);
    const eventChunk = eventWrites.slice(i, i + maxEventBatchWrites);
    addEventWritesToBatch({
      eventWrites: eventChunk,
      batch: eventBatch,
      db,
      currentTeamId,
      currentGameId,
      createCollectionRef,
      createDocRef,
      startIndex: i
    });
    eventBatchSizes.push(eventChunk.length);
    if (persistFinishWrites) {
      await persistFinishWrites(eventChunk.map(({ data }, index) => ({
        kind: 'set',
        ref: createDocRef(db, `teams/${currentTeamId}/games/${currentGameId}/events`, buildLiveTrackerFinishEventDocumentId(i + index)),
        data
      })), finishPlan.statsEpoch);
    } else await eventBatch.commit();
  }

  const aggregatedStatsBatchSizes = [];
  for (let i = 0; i < aggregatedStatsWrites.length;) {
    requireCurrent();
    const statsBatch = createBatch(db);
    const statsChunk = [];
    let statsBatchWriteCount = 0;
    while (i < aggregatedStatsWrites.length) {
      const writeCount = getAggregatedStatsWriteOperationCount(aggregatedStatsWrites[i]);
      if (statsChunk.length > 0 && statsBatchWriteCount + writeCount > maxAggregatedStatsBatchWrites) {
        break;
      }
      statsChunk.push(aggregatedStatsWrites[i]);
      statsBatchWriteCount += writeCount;
      i += 1;
    }
    if (persistStats) {
      for (const write of statsChunk) {
        requireCurrent();
        await persistStats(write, finishPlan.statsEpoch);
      }
      aggregatedStatsBatchSizes.push(statsBatchWriteCount);
      continue;
    }
    addAggregatedStatsWritesToBatch({
      aggregatedStatsWrites: statsChunk,
      batch: statsBatch,
      db,
      currentTeamId,
      currentGameId,
      createDocRef
    });
    aggregatedStatsBatchSizes.push(statsBatchWriteCount);
    await statsBatch.commit();
  }

  requireCurrent();
  const gameUpdateBatch = createBatch(db);
  const gameRef = createDocRef(db, `teams/${currentTeamId}/games`, currentGameId);
  gameUpdateBatch.update(gameRef, finishPlan.gameUpdate);
  if (persistFinishWrites) await persistFinishWrites([{ kind: 'update', ref: gameRef, data: finishPlan.gameUpdate }], finishPlan.statsEpoch);
  else await gameUpdateBatch.commit();

  return {
    primaryBatchWriteCount: legacyPrimaryBatchWriteCount,
    eventBatchSizes,
    gameUpdateBatchSize: 1,
    aggregatedStatsBatchSizes,
    aggregatedStatsWriteCount: aggregatedStatsBatchSizes.reduce((total, size) => total + size, 0)
  };
}

export async function runSaveAndCompleteWorkflow({
  finishSubmissionLock,
  finishButton,
  homeFinalInput,
  awayFinalInput,
  notesFinalInput,
  finishSummaryDraft,
  finishSendEmailInput,
  state,
  currentTeam,
  currentGame,
  currentUser,
  currentConfig,
  currentTeamId,
  currentGameId,
  roster = [],
  db,
  createBatch,
  createCollectionRef,
  createDocRef,
  persistStats = null,
  persistFinishWrites = null,
  renderLog = () => {},
  endLiveBroadcast = async () => {},
  generateEmailBody = () => '',
  executeFinishNavigationPlan: executeNavigationPlan = executeFinishNavigationPlan,
  buildFinishCompletionPlan: buildPlan = buildFinishCompletionPlan,
  resolveSummaryRecipient: resolveRecipient = resolveSummaryRecipient,
  acquireLock = acquireSingleFlightLock,
  releaseLock = releaseSingleFlightLock,
  formatClock = defaultFormatClock,
  onFinishStateChange = () => {},
  beforeFinalizationCommit = null,
  onCommitFailure = null,
  isCurrent = () => true,
  encodeRedirectIds = false,
  alertFn = (message) => {
    if (typeof alert === 'function') {
      alert(message);
    }
  },
  now = () => Date.now()
} = {}) {
  const retired = { skipped: true, reason: 'retired' };
  if (!isCurrent()) return retired;
  if (!acquireLock(finishSubmissionLock)) {
    return { skipped: true, reason: 'locked' };
  }

  if (finishButton) {
    finishButton.disabled = true;
  }

  const submitted = finishSummaryDraft?.submit();
  const rawFinalHome = parseInt(homeFinalInput?.value, 10);
  const rawFinalAway = parseInt(awayFinalInput?.value, 10);
  const requestedHome = Number.isNaN(rawFinalHome) ? state.home : rawFinalHome;
  const requestedAway = Number.isNaN(rawFinalAway) ? state.away : rawFinalAway;
  const summary = notesFinalInput?.value?.trim() || '';
  const sendEmail = Boolean(finishSendEmailInput?.checked);
  const recipientEmail = resolveRecipient({
    teamNotificationEmail: currentTeam?.notificationEmail,
    userEmail: currentUser?.email
  });
  const finishPlanArgs = {
    requestedHome,
    requestedAway,
    liveHome: state.home,
    liveAway: state.away,
    scoreLogIsComplete: state.scoreLogIsComplete,
    log: state.log,
    currentPeriod: state.period,
    currentClock: formatClock(state.clock),
    summary,
    reportSummary: submitted?.summary,
    sendEmail,
    encodeRedirectIds,
    teamId: currentTeamId,
    gameId: currentGameId,
    isHome: currentGame?.isHome !== false,
    isSharedMirror: !!currentGame?.sharedScheduleSourceTeamId,
    teamName: currentTeam?.name || '',
    opponentName: currentGame?.opponent || 'Unknown Opponent',
    recipientEmail,
    columns: currentConfig?.columns || [],
    statTrackerConfig: currentConfig || {},
    statsEpoch: getLiveStatsEpoch(currentGame),
    roster,
    statsByPlayerId: state.stats,
    activePlayerIds: state.onCourt,
    substitutions: state.subs,
    opponentEntries: state.opp,
    currentUserUid: currentUser?.uid,
    buildEmailBody: (finalHome, finalAway, recapSummary, logEntries) => generateEmailBody(finalHome, finalAway, recapSummary, logEntries)
  };

  let finishPlan = buildPlan(finishPlanArgs);
  let addedReconciliationLogEntry = null;

  if (finishPlan.scoreReconciliation.mismatch) {
    addedReconciliationLogEntry = {
      text: finishPlan.reconciliationNote,
      ts: now(),
      period: state.period,
      clock: formatClock(state.clock)
    };
    state.log.unshift(addedReconciliationLogEntry);
    renderLog();
    if (homeFinalInput) {
      homeFinalInput.value = String(finishPlan.finalHome);
    }
    if (awayFinalInput) {
      awayFinalInput.value = String(finishPlan.finalAway);
    }
    finishPlan = buildPlan({
      ...finishPlanArgs,
      log: state.log
    });
  }

  try {
    await commitFinishPlan({
      finishPlan,
      db,
      currentTeamId,
      currentGameId,
      createBatch,
      createCollectionRef,
      createDocRef,
      persistStats,
      persistFinishWrites,
      beforePrimaryCommit: beforeFinalizationCommit,
      isCurrent
    });
    if (!isCurrent()) return retired;
    if (submitted) finishSummaryDraft.consume(submitted);
    await endLiveBroadcast();
    if (!isCurrent()) return retired;
    onFinishStateChange(true);

    executeNavigationPlan(finishPlan.navigation, { isCurrent });

    return {
      skipped: false,
      finalHome: finishPlan.finalHome,
      finalAway: finishPlan.finalAway,
      finishPlan
    };
  } catch (error) {
    if (!isCurrent()) return retired;
    if (typeof onCommitFailure === 'function') {
      try {
        const failureResult = await onCommitFailure({ error, finishPlan, submitted });
        if (!isCurrent()) return retired;
        if (failureResult?.pending) {
          releaseLock(finishSubmissionLock);
          onFinishStateChange(false);
          if (finishButton) {
            finishButton.disabled = false;
          }
          return {
            skipped: false,
            pending: true,
            finalHome: finishPlan.finalHome,
            finalAway: finishPlan.finalAway,
            finishPlan,
            error
          };
        }
      } catch (handlerError) {
        if (!isCurrent()) return retired;
        console.error('Error queuing pending game finalization:', handlerError);
      }
    }

    if (addedReconciliationLogEntry && state.log[0] === addedReconciliationLogEntry) {
      state.log.shift();
      renderLog();
    }
    releaseLock(finishSubmissionLock);
    onFinishStateChange(false);
    if (finishButton) {
      finishButton.disabled = false;
    }
    console.error('Error finishing game:', error);
    alertFn('Error finishing game: ' + error.message);

    return {
      skipped: false,
      error
    };
  }
}
