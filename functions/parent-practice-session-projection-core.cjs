const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 150;
const MAX_DATE_RANGE_DAYS = 366;
const MAX_DATE_RANGE_MS = MAX_DATE_RANGE_DAYS * 24 * 60 * 60 * 1000;
const DEFAULT_HALF_WINDOW_MS = Math.floor(MAX_DATE_RANGE_MS / 2);

const ALLOWED_HOME_PACKET_BLOCK_FIELDS = [
  'id',
  'type',
  'title',
  'drillTitle',
  'duration',
  'description',
  'instructions',
  'coachingPoints',
  'equipment',
  'videoUrl',
  'diagramUrl',
  'imageUrl',
  'category',
  'intensity',
  'reps',
  'sets'
];

function createError(HttpsError, code, message) {
  if (typeof HttpsError === 'function') {
    return new HttpsError(code, message);
  }
  const err = new Error(message);
  err.code = code;
  return err;
}

function normalizeTeamId(value, HttpsError) {
  const teamId = typeof value === 'string' ? value.trim() : '';
  if (!teamId || teamId.length > 128 || teamId.includes('/')) {
    throw createError(HttpsError, 'invalid-argument', 'A valid teamId is required.');
  }
  return teamId;
}

function normalizeOptionalEventId(value, HttpsError) {
  if (value === undefined || value === null || value === '') return null;
  const eventId = typeof value === 'string' ? value.trim() : '';
  if (!eventId || eventId.length > 256 || eventId.includes('/')) {
    throw createError(HttpsError, 'invalid-argument', 'eventId must be a valid non-empty identifier.');
  }
  return eventId;
}

function normalizeLimit(value, HttpsError) {
  if (value === undefined || value === null || value === '') return DEFAULT_LIMIT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    throw createError(HttpsError, 'invalid-argument', `limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }
  return parsed;
}

function toDateValue(value) {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'object' && typeof value.toDate === 'function') {
    const converted = value.toDate();
    return converted instanceof Date && !Number.isNaN(converted.getTime()) ? converted : null;
  }
  if (typeof value === 'object' && Number.isFinite(Number(value._seconds ?? value.seconds))) {
    const seconds = Number(value._seconds ?? value.seconds);
    const nanoseconds = Number(value._nanoseconds ?? value.nanoseconds ?? 0);
    const converted = new Date(seconds * 1000 + Math.floor(nanoseconds / 1e6));
    return Number.isNaN(converted.getTime()) ? null : converted;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const converted = new Date(value);
    return Number.isNaN(converted.getTime()) ? null : converted;
  }
  return null;
}

function toIsoStringOrNull(value) {
  const date = toDateValue(value);
  return date ? date.toISOString() : null;
}

function normalizeDateRange(startInput, endInput, now, HttpsError) {
  const hasStart = startInput !== undefined && startInput !== null && startInput !== '';
  const hasEnd = endInput !== undefined && endInput !== null && endInput !== '';
  const parsedStart = hasStart ? toDateValue(startInput) : null;
  const parsedEnd = hasEnd ? toDateValue(endInput) : null;

  if (hasStart && !parsedStart) {
    throw createError(HttpsError, 'invalid-argument', 'startDate must be a valid date.');
  }
  if (hasEnd && !parsedEnd) {
    throw createError(HttpsError, 'invalid-argument', 'endDate must be a valid date.');
  }

  let startDate = parsedStart;
  let endDate = parsedEnd;
  if (!startDate && !endDate) {
    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    startDate = new Date(nowMs - DEFAULT_HALF_WINDOW_MS);
    endDate = new Date(nowMs + DEFAULT_HALF_WINDOW_MS);
  } else if (startDate && !endDate) {
    endDate = new Date(startDate.getTime() + MAX_DATE_RANGE_MS);
  } else if (!startDate && endDate) {
    startDate = new Date(endDate.getTime() - MAX_DATE_RANGE_MS);
  }

  if (endDate.getTime() < startDate.getTime()) {
    throw createError(HttpsError, 'invalid-argument', 'endDate must be on or after startDate.');
  }
  if (endDate.getTime() - startDate.getTime() > MAX_DATE_RANGE_MS) {
    throw createError(
      HttpsError,
      'invalid-argument',
      `Date range cannot exceed ${MAX_DATE_RANGE_DAYS} days.`
    );
  }
  return { startDate, endDate };
}

function hasLiveParentMembershipForTeam(userData, teamId) {
  if (!userData || typeof userData !== 'object') return false;
  const parentTeamIds = Array.isArray(userData.parentTeamIds)
    ? userData.parentTeamIds.map((entry) => String(entry || '').trim()).filter(Boolean)
    : [];
  if (!parentTeamIds.includes(teamId)) return false;
  if (Array.isArray(userData.parentOf)) {
    return userData.parentOf.some((link) => String(link?.teamId || '').trim() === teamId);
  }
  return true;
}

function projectHomePacketBlock(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
  const projected = {};
  for (const field of ALLOWED_HOME_PACKET_BLOCK_FIELDS) {
    if (block[field] === undefined || block[field] === null) continue;
    if (field === 'duration') {
      const parsed = Number.parseInt(String(block[field]), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        projected.duration = parsed;
      }
      continue;
    }
    if (typeof block[field] === 'string' || typeof block[field] === 'number' || typeof block[field] === 'boolean') {
      projected[field] = block[field];
    } else if (Array.isArray(block[field])) {
      const strings = block[field]
        .filter((entry) => typeof entry === 'string' && entry.trim())
        .map((entry) => entry.trim());
      if (strings.length > 0) projected[field] = strings;
    }
  }
  return Object.keys(projected).length > 0 ? projected : null;
}

function projectHomePacketContent(homePacketContent) {
  if (!homePacketContent || typeof homePacketContent !== 'object' || Array.isArray(homePacketContent)) {
    return null;
  }
  const blocks = Array.isArray(homePacketContent.blocks)
    ? homePacketContent.blocks.map(projectHomePacketBlock).filter(Boolean)
    : [];
  if (blocks.length === 0) return null;

  const projected = { blocks };
  const totalMinutes = Number.parseInt(String(homePacketContent.totalMinutes ?? ''), 10);
  if (Number.isFinite(totalMinutes) && totalMinutes >= 0) {
    projected.totalMinutes = totalMinutes;
  } else {
    projected.totalMinutes = blocks.reduce((sum, block) => sum + (Number(block.duration) || 0), 0);
  }

  for (const textField of ['title', 'packetTitle', 'subtitle', 'summary', 'notes']) {
    if (typeof homePacketContent[textField] === 'string' && homePacketContent[textField].trim()) {
      projected[textField] = homePacketContent[textField];
    }
  }
  for (const dateField of ['dueDate', 'dueAt', 'generatedAt', 'updatedAt']) {
    const iso = toIsoStringOrNull(homePacketContent[dateField]);
    if (iso) projected[dateField] = iso;
  }
  return projected;
}

function projectAggregateAttendance(attendance) {
  if (!attendance || typeof attendance !== 'object' || Array.isArray(attendance)) {
    return null;
  }

  if (Array.isArray(attendance.players)) {
    const players = attendance.players.filter((entry) => entry && typeof entry === 'object');
    if (players.length === 0) return null;

    let onTimeCount = 0;
    let lateCount = 0;
    let absentCount = 0;
    let excusedCount = 0;
    for (const player of players) {
      const status = typeof player.status === 'string' ? player.status.trim().toLowerCase() : '';
      if (status === 'present') onTimeCount += 1;
      else if (status === 'late') lateCount += 1;
      else if (status === 'absent') absentCount += 1;
      else if (status === 'excused') excusedCount += 1;
    }

    const recordedCount = players.length;
    const presentCount = onTimeCount + lateCount;
    const parsedRosterSize = Number.parseInt(String(attendance.rosterSize ?? ''), 10);
    const rosterSize = Math.max(recordedCount, Number.isFinite(parsedRosterSize) ? parsedRosterSize : 0);
    const unrecordedCount = Math.max(0, rosterSize - recordedCount);

    return {
      hasRecordedAttendance: true,
      rosterSize,
      checkedInCount: presentCount,
      presentCount,
      onTimeCount,
      lateCount,
      absentCount,
      excusedCount,
      unrecordedCount,
      recordedCount
    };
  }

  if (attendance.hasRecordedAttendance === true) {
    const nonNegativeInt = (value) => {
      const parsed = Number.parseInt(String(value ?? 0), 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    };
    const lateCount = nonNegativeInt(attendance.lateCount);
    const onTimeCount = nonNegativeInt(attendance.onTimeCount);
    const presentCount = Math.max(nonNegativeInt(attendance.presentCount), onTimeCount + lateCount);
    const absentCount = nonNegativeInt(attendance.absentCount);
    const excusedCount = nonNegativeInt(attendance.excusedCount);
    const recordedCount = Math.max(
      nonNegativeInt(attendance.recordedCount),
      presentCount + absentCount + excusedCount
    );
    const rosterSize = Math.max(nonNegativeInt(attendance.rosterSize), recordedCount);
    const unrecordedCount = Math.max(0, rosterSize - recordedCount);
    return {
      hasRecordedAttendance: true,
      rosterSize,
      checkedInCount: presentCount,
      presentCount,
      onTimeCount,
      lateCount,
      absentCount,
      excusedCount,
      unrecordedCount,
      recordedCount
    };
  }

  return null;
}

function projectParentPracticeSession(docId, session, teamId) {
  if (!session || typeof session !== 'object') return null;
  const id = String(docId || session.id || '').trim();
  if (!id) return null;

  const homePacketContent = session.homePacketGenerated === false
    ? null
    : projectHomePacketContent(session.homePacketContent);
  const homePacketGenerated = Boolean(homePacketContent);
  const attendance = projectAggregateAttendance(session.attendance);

  const projected = {
    id,
    teamId: String(teamId || session.teamId || '').trim(),
    eventId: typeof session.eventId === 'string' && session.eventId.trim() ? session.eventId.trim() : null,
    title: typeof session.title === 'string' && session.title.trim() ? session.title.trim() : 'Practice',
    date: toIsoStringOrNull(session.date),
    location: typeof session.location === 'string' && session.location.trim() ? session.location.trim() : '',
    status: typeof session.status === 'string' && session.status.trim() ? session.status.trim() : 'draft',
    homePacketGenerated,
    homePacketContent,
    attendance
  };

  const endDate = toIsoStringOrNull(session.endDate ?? session.end);
  if (endDate) projected.endDate = endDate;
  if (typeof session.duration === 'number' && Number.isFinite(session.duration) && session.duration >= 0) {
    projected.duration = session.duration;
  }
  return projected;
}

function createListParentPracticeSessionsHandler({
  firestore,
  HttpsError,
  nowProvider = () => new Date()
}) {
  return async (data = {}, context = {}) => {
    const uid = typeof context?.auth?.uid === 'string' ? context.auth.uid.trim() : '';
    if (!uid) {
      throw createError(HttpsError, 'unauthenticated', 'Authentication is required.');
    }

    const teamId = normalizeTeamId(data?.teamId, HttpsError);
    const eventId = normalizeOptionalEventId(data?.eventId, HttpsError);
    const limit = eventId ? 1 : normalizeLimit(data?.limit, HttpsError);
    const { startDate, endDate } = eventId
      ? { startDate: null, endDate: null }
      : normalizeDateRange(data?.startDate, data?.endDate, nowProvider(), HttpsError);

    const userSnap = await firestore.doc(`users/${uid}`).get();
    const userData = userSnap && userSnap.exists ? (userSnap.data() || {}) : null;
    if (!hasLiveParentMembershipForTeam(userData, teamId)) {
      throw createError(
        HttpsError,
        'permission-denied',
        'Live parent membership for this team is required.'
      );
    }

    const sessionsCollection = firestore.collection(`teams/${teamId}/practiceSessions`);
    let queryRef = sessionsCollection;
    if (eventId) {
      queryRef = queryRef.where('eventId', '==', eventId).limit(1);
    } else {
      queryRef = queryRef
        .where('date', '>=', startDate)
        .where('date', '<=', endDate)
        .orderBy('date', 'desc')
        .limit(limit);
    }

    const snapshot = await queryRef.get();
    const docs = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
    const items = docs
      .map((docSnap) => projectParentPracticeSession(docSnap.id, docSnap.data(), teamId))
      .filter(Boolean);

    return {
      teamId,
      items,
      ...(startDate ? { startDate: startDate.toISOString() } : {}),
      ...(endDate ? { endDate: endDate.toISOString() } : {}),
      limit
    };
  };
}

module.exports = {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_DATE_RANGE_DAYS,
  MAX_DATE_RANGE_MS,
  hasLiveParentMembershipForTeam,
  projectAggregateAttendance,
  projectHomePacketContent,
  projectParentPracticeSession,
  createListParentPracticeSessionsHandler
};
