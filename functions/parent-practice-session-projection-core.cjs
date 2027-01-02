'use strict';

const { Timestamp } = require('firebase-admin/firestore');

function isPlainMap(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return !Array.isArray(value) && (prototype === Object.prototype || prototype === null);
}

function own(map, key) {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

function nonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function label(value, fallback) {
  return nonblank(value) ? value.trim() : fallback;
}

function decodePracticeDate(value) {
  let date;
  if (value instanceof Timestamp) {
    // The Admin SDK floors sub-millisecond nanos. Use this for display, not paging.
    date = new Date(value.toMillis());
  } else if (value instanceof Date) {
    date = value;
  } else if ((typeof value === 'string' && value.length > 0) ||
             (Number.isFinite(value) && value !== 0)) {
    // Match Classic parsing in the UTC Functions runtime.
    date = new Date(value);
  } else {
    return null;
  }
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999 ? date.toISOString() : null;
}

function packetMinutes(value) {
  if (typeof value === 'string' && value.length > 0 && !/[^0-9]/.test(value)) {
    value = Number(value);
  }
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function projectHomePacket(data) {
  if (own(data, 'homePacketGenerated') !== true) return null;
  const content = own(data, 'homePacketContent');
  if (!isPlainMap(content)) return null;
  const rawBlocks = own(content, 'blocks');
  if (!Array.isArray(rawBlocks)) return null;

  const blocks = [];
  let durationSum = 0;
  for (const rawBlock of rawBlocks) {
    if (!isPlainMap(rawBlock)) continue;
    const duration = packetMinutes(own(rawBlock, 'duration'));
    if (duration !== null && duration > Number.MAX_SAFE_INTEGER - durationSum) continue;
    const block = {};
    for (const key of ['type', 'drillTitle', 'title', 'description']) {
      const value = own(rawBlock, key);
      if (nonblank(value)) block[key] = value;
    }
    if (duration !== null) {
      block.duration = duration;
      durationSum += duration;
    }
    if (Object.keys(block).length > 0) blocks.push(block);
  }

  if (blocks.length === 0) return null;
  return { blocks, totalMinutes: packetMinutes(own(content, 'totalMinutes')) || durationSum };
}

function projectAttendance(attendance) {
  if (!isPlainMap(attendance)) return null;
  const players = own(attendance, 'players');
  if (!Array.isArray(players)) return null;

  let recordedCount = 0;
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;
  let legacyVisible = Boolean(own(attendance, 'editedAt'));
  for (const player of players) {
    if (!isPlainMap(player)) continue;
    recordedCount++;
    const status = own(player, 'status');
    if (status === 'present' || status === 'late') presentCount++;
    if (status === 'late') lateCount++;
    if (status === 'absent') absentCount++;
    if ((status && status !== 'present') || nonblank(own(player, 'note'))) legacyVisible = true;
  }
  if (recordedCount === 0) return null;

  // Classic's visibility and denominator are based on rows, not React's roster.
  legacyVisible ||= (own(attendance, 'checkedInCount') ?? recordedCount) !== recordedCount;
  const rawRoster = own(attendance, 'rosterSize');
  const parsedRoster = typeof rawRoster === 'string' || typeof rawRoster === 'number'
    ? Number.parseInt(rawRoster, 10)
    : 0;
  const rosterSize = Math.max(recordedCount, Number.isSafeInteger(parsedRoster) ? parsedRoster : 0);
  return { hasRecordedAttendance: true, legacyVisible, recordedCount, rosterSize, presentCount, lateCount, absentCount };
}

// For an existing teams/{teamId}/practiceSessions/{id} document.
function projectParentPracticeSession(snapshot) {
  const raw = snapshot.data();
  const data = isPlainMap(raw) ? raw : {};
  const eventId = own(data, 'eventId');
  const homePacketContent = projectHomePacket(data);
  return {
    id: snapshot.id,
    teamId: snapshot.ref.parent.parent.id,
    eventId: typeof eventId === 'string' ? eventId : null,
    title: label(own(data, 'title'), 'Practice'),
    date: decodePracticeDate(own(data, 'date')),
    endDate: decodePracticeDate(own(data, 'endDate') ?? own(data, 'end')),
    location: label(own(data, 'location'), ''),
    status: label(own(data, 'status'), 'draft'),
    homePacketGenerated: homePacketContent !== null,
    homePacketContent,
    attendance: projectAttendance(own(data, 'attendance'))
  };
}

// Allow legacy date syntax, not arbitrary text that V8 happens to parse.
// Keep the original spelling for the browser. Canonicalize only the private
// span calculation to UTC; do not interpret zone-less text for the client.
const isoDay = String.raw`\d{4}-\d{2}-\d{2}`;
const clock = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?`;
const zone = String.raw`(?:Z|(?:GMT|UTC)?[+-]\d{2}:?\d{2}|GMT|UTC|[ECMP][SD]T)`;
const weekday = '(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)';
const month = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const namedDay = String.raw`(?:${month} \d{1,2},? \d{4}|\d{1,2} ${month} \d{4})`;
const isoText = new RegExp(String.raw`^${isoDay}(?:[T ]${clock}(?<zone>Z|[+-]\d{2}:?\d{2})?)?$`, 'i');
const legacyText = new RegExp(String.raw`^(?:(?:${weekday},? )?${namedDay}|\d{1,4}/\d{1,2}/\d{1,4})(?: ${clock}(?: ?[AP]M)?(?: ?(?<zone>${zone}))?)?$`, 'i');

function classicTextMillis(value) {
  if (value.length > 96 || /[^\x20-\x7e]/.test(value)) return NaN;
  const text = value.trim();
  const iso = isoText.exec(text);
  const match = iso ?? legacyText.exec(text);
  if (!match) return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || match.groups.zone || (iso && text.length === 10)) return parsed;
  if (iso && text[10].toUpperCase() === 'T') return Date.parse(text + 'Z');
  return Date.parse(text + ' UTC');
}

function classicNumericMillis(value) {
  return Number.isFinite(value) && value !== 0 ? new Date(value).getTime() : NaN;
}

function encodeClassicDate(value) {
  if (value instanceof Timestamp) {
    const { seconds, nanoseconds } = value;
    return { kind: 'timestamp', seconds, nanoseconds };
  }
  if (typeof value === 'string' && Number.isFinite(classicTextMillis(value))) return { kind: 'text', value };
  if (Number.isFinite(classicNumericMillis(value))) {
    return { kind: 'millis', value };
  }
  return null;
}

function classicSpanNanos(value) {
  if (value instanceof Timestamp) return BigInt(value.seconds) * 1000000000n + BigInt(value.nanoseconds);
  const millis = typeof value === 'string' ? classicTextMillis(value) : classicNumericMillis(value);
  return Number.isFinite(millis) ? BigInt(millis) * 1000000n : null;
}

function projectClassicHomePacket(data) {
  if (own(data, 'homePacketGenerated') !== true) return null;
  const content = own(data, 'homePacketContent');
  if (!isPlainMap(content)) return null;
  const rawBlocks = own(content, 'blocks');
  if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) return null;
  const blocks = [];
  let durationSum = 0;
  for (const raw of rawBlocks) {
    const block = {};
    if (isPlainMap(raw)) {
      for (const key of ['type', 'drillTitle', 'title', 'description']) {
        const value = own(raw, key);
        if (typeof value === 'string') block[key] = value;
      }
      const duration = own(raw, 'duration');
      if (typeof duration === 'string' || typeof duration === 'number') {
        block.duration = Number.parseInt(duration, 10) || 0;
        durationSum += block.duration;
        if (!Number.isSafeInteger(block.duration) || !Number.isSafeInteger(durationSum)) return null;
      }
    }
    blocks.push(block);
  }
  const total = own(content, 'totalMinutes');
  const totalMinutes = typeof total === 'string' && total.length && !/[^0-9]/.test(total)
    ? total : (Number.isSafeInteger(total) && total !== 0 ? total : durationSum);
  return { blocks, totalMinutes };
}

function projectClassicPracticeSession(snapshot) {
  const raw = snapshot.data();
  const data = isPlainMap(raw) ? raw : {};
  const text = (key, fallback) => {
    const value = own(data, key);
    return typeof value === 'string' && value ? value : fallback;
  };
  const eventId = own(data, 'eventId');
  const homePacketContent = projectClassicHomePacket(data);
  return {
    id: snapshot.id,
    teamId: snapshot.ref.parent.parent.id,
    eventId: typeof eventId === 'string' ? eventId : null,
    title: text('title', 'Practice'),
    date: encodeClassicDate(own(data, 'date')),
    endDate: encodeClassicDate(own(data, 'endDate') ?? own(data, 'end')),
    location: text('location', ''),
    status: own(data, 'status') === 'cancelled' ? 'cancelled' : 'draft',
    homePacketGenerated: homePacketContent !== null,
    homePacketContent,
    attendance: projectAttendance(own(data, 'attendance'))
  };
}

module.exports = { decodePracticeDate, projectParentPracticeSession, projectClassicPracticeSession, classicSpanNanos };
