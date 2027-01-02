'use strict';

const { isPracticeAnchorId, validatePracticeListEnvelope, readPracticeTimePage } =
  require('./parent-practice-time-page.cjs');
const { decodePracticeDate, classicSpanNanos } = require('./parent-practice-session-projection-core.cjs');

const WINDOW_MS = 366 * 86400000;
const SCOPE_KEYS = ['kind', 'teamId', 'startDate', 'endDate'];

function hasPositionFields(cursor, scope, fields) {
  if (cursor === null || typeof cursor !== 'object') return false;
  const prototype = Object.getPrototypeOf(cursor);
  const keys = Reflect.ownKeys(cursor);
  return (prototype === null || prototype === Object.prototype) && keys.length === fields.length &&
    keys.every(key => fields.includes(key) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(cursor, key), 'value')) &&
    Object.keys(scope).every(key => cursor[key] === scope[key]);
}

function numericRange(collection, idField, startMillis, endMillis) {
  // Date truncates toward zero; include fractions that decode inside the bounds.
  const low = startMillis ?? -62135596800000;
  const high = endMillis ?? 253402300799999;
  const lower = low > 0 ? low : low - 1;
  const upper = high < 0 ? high : high + 1;
  return {
    query: () => collection.where('date', low > 0 ? '>=' : '>', lower)
      .where('date', high < 0 ? '<=' : '<', upper)
      .orderBy('date', 'desc').orderBy(idField, 'desc').select('date'),
    includes: value => Number.isFinite(value) && (low > 0 ? value >= lower : value > lower) &&
      (high < 0 ? value <= upper : value < upper)
  };
}

function selectCandidates(candidates, text, limit, startMillis, endMillis) {
  const selected = [];
  let min = Infinity, max = -Infinity, consumed = 0;
  for (const candidate of candidates) {
    if (consumed === limit) break;
    const value = candidate.get('date');
    if (text ? typeof value === 'string' : Number.isFinite(value)) {
      const decoded = decodePracticeDate(value);
      if (decoded !== null) {
        const instant = Date.parse(decoded);
        if ((startMillis === null || instant >= startMillis) && (endMillis === null || instant <= endMillis)) {
          const nextMin = Math.min(min, instant), nextMax = Math.max(max, instant);
          if (nextMax - nextMin > WINDOW_MS) break;
          min = nextMin;
          max = nextMax;
          selected.push(candidate);
        }
      }
    }
    consumed++;
  }
  return { selected, consumed };
}

async function hydrate(tx, selected) {
  if (!selected.length) return [];
  const docs = await tx.getAll(...selected.map(doc => doc.ref));
  if (docs.length !== selected.length || docs.some((doc, i) =>
    !doc?.exists || doc.ref.path !== selected[i].ref.path || !doc.updateTime ||
    !doc.updateTime.isEqual(selected[i].updateTime))) {
    throw new Error('Practice page snapshot changed.');
  }
  return docs;
}

const CLASSIC_PROJECTION = 'classic-v1';
const classicFields = ['kind', 'teamId', 'afterId', 'seconds', 'nanoseconds'];
const WINDOW_NANOS = BigInt(WINDOW_MS) * 1000000n;

function validateClassicPracticeList(HttpsError, request, order) {
  const invalid = () => new HttpsError('invalid-argument', 'Invalid practice request.');
  const { projection, ...envelope } = request;
  if (projection !== CLASSIC_PROJECTION || order !== 'stored-v1' ||
      Object.hasOwn(envelope, 'startDate') || Object.hasOwn(envelope, 'endDate')) throw invalid();
  const { teamId, limit, cursor } = validatePracticeListEnvelope(HttpsError, envelope);
  if (cursor !== null && (!hasPositionFields(cursor, { teamId, kind: 'classicStored' }, classicFields) ||
      !isPracticeAnchorId(cursor.afterId) ||
      !Number.isInteger(cursor.seconds) || cursor.seconds < -62135596800 || cursor.seconds > 253402300799 ||
      !Number.isInteger(cursor.nanoseconds) || cursor.nanoseconds < 0 || cursor.nanoseconds > 999999999)) throw invalid();
  return { teamId, limit, cursor };
}

async function readClassicPracticePage({ firestore, documentId, HttpsError }, request, order) {
  const { teamId, limit, cursor } = validateClassicPracticeList(HttpsError, request, order);
  const collection = firestore.collection('teams/' + teamId + '/practiceSessions');
  return firestore.runTransaction(async tx => {
    let query = collection.orderBy('date', 'desc').orderBy(documentId(), 'desc').select('date');
    if (cursor !== null) {
      const ref = collection.doc(cursor.afterId);
      const [anchor] = await tx.getAll(ref, { fieldMask: ['date'] });
      const updated = anchor?.updateTime;
      if (!anchor?.exists || anchor.ref.path !== ref.path || anchor.get('date') === undefined ||
          updated?.seconds !== cursor.seconds || updated?.nanoseconds !== cursor.nanoseconds) {
        throw new HttpsError('invalid-argument', 'Invalid practice request.');
      }
      query = query.startAfter(anchor);
    }
    const { docs: candidates } = await tx.get(query.limit(limit + 1));
    let min = null, max = null, consumed = 0;
    for (const candidate of candidates) {
      if (consumed === limit) break;
      const instant = classicSpanNanos(candidate.get('date'));
      if (instant !== null) {
        const nextMin = min === null || instant < min ? instant : min;
        const nextMax = max === null || instant > max ? instant : max;
        if (nextMax - nextMin > WINDOW_NANOS) break;
        min = nextMin;
        max = nextMax;
      }
      consumed++;
    }
    const docs = await hydrate(tx, candidates.slice(0, consumed));
    let nextCursor = null;
    if (consumed < candidates.length) {
      const { id: afterId, updateTime: { seconds, nanoseconds } } = candidates[consumed - 1];
      nextCursor = { kind: 'classicStored', teamId, afterId, seconds, nanoseconds };
    }
    return { docs, limit, nextCursor };
  }, { readOnly: true });
}

// Internal only: callers must authorize the team and project full snapshots.
async function readPracticePage(deps, request, order) {
  if (Object.hasOwn(request, 'projection')) return readClassicPracticePage(deps, request, order);
  const { firestore, documentId, HttpsError } = deps;
  const { teamId, startDate, endDate, startMillis, endMillis, limit, cursor } =
    validatePracticeListEnvelope(HttpsError, request);
  const scope = { teamId, startDate, endDate };
  const continuation = (kind, afterId = null) => ({ kind, ...scope, afterId });
  const invalid = () => new HttpsError('invalid-argument', 'Invalid practice request.');
  if (order !== undefined && order !== 'stored-v1') throw invalid();
  const stored = order === 'stored-v1';
  const kind = cursor === null ? (stored ? 'storedText' : 'time') :
    Object.getOwnPropertyDescriptor(cursor, 'kind')?.value;
  if (kind === 'time' && !stored) {
    const page = await readPracticeTimePage(deps, request);
    return page.nextCursor === null ? { ...page, nextCursor: continuation('text') } : page;
  }
  if (kind === 'storedTime' && stored) {
    if (!hasPositionFields(cursor, scope, [...SCOPE_KEYS, 'upper', 'after'])) throw invalid();
    const { cursor: _cursor, ...timeRequest } = request;
    if (cursor.upper === null) {
      if (cursor.after !== null) throw invalid();
    } else {
      timeRequest.cursor = { ...cursor, kind: 'time' };
    }
    const page = await readPracticeTimePage(deps, timeRequest);
    return { ...page, nextCursor: page.nextCursor === null ? continuation('storedMillis') :
      { ...page.nextCursor, kind: 'storedTime' } };
  }
  const textKind = stored ? 'storedText' : 'text';
  const millisKind = stored ? 'storedMillis' : 'millis';
  if (kind !== textKind && kind !== millisKind) throw invalid();
  if (cursor !== null && (!hasPositionFields(cursor, scope, [...SCOPE_KEYS, 'afterId']) ||
      (cursor.afterId !== null && !isPracticeAnchorId(cursor.afterId)))) throw invalid();
  const afterId = cursor?.afterId ?? null;
  const text = kind === textKind;
  const collection = firestore.collection('teams/' + teamId + '/practiceSessions');
  const idField = documentId();
  const numeric = numericRange(collection, idField, startMillis, endMillis);
  return firestore.runTransaction(async tx => {
    // Filter by storage type, not by the spelling of an ISO bound.
    let query = !text ? numeric.query() : stored
      ? collection.where('date', '>=', '').orderBy('date', 'desc').orderBy(idField, 'desc').select('date')
      : collection.orderBy(idField, 'asc').select('date');
    if (afterId !== null) {
      const [anchor] = await tx.getAll(collection.doc(afterId), { fieldMask: ['date'] });
      if (!anchor?.exists || (!text && !numeric.includes(anchor.get('date'))) ||
          (text && stored && typeof anchor.get('date') !== 'string')) throw invalid();
      query = query.startAfter(anchor);
    }
    const { docs: candidates } = await tx.get(query.limit(limit + 1));
    const { selected, consumed } = selectCandidates(candidates, text, limit, startMillis, endMillis);
    let nextCursor = null;
    if (consumed < candidates.length) {
      nextCursor = continuation(kind, candidates[consumed - 1].id);
    } else if (kind === 'storedText') {
      nextCursor = { kind: 'storedTime', ...scope, upper: null, after: null };
    } else if (kind === 'text' && (await tx.get(numeric.query().limit(1))).docs.length) {
      nextCursor = continuation('millis');
    }
    return { docs: await hydrate(tx, selected), limit, nextCursor };
  }, { readOnly: true });
}

module.exports = { readPracticePage, validateClassicPracticeList, CLASSIC_PROJECTION };
