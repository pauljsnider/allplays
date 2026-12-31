import { importPacketCalendar } from './adapters/legacyScheduleHelpers';
import type { DocumentSnapshot, QuerySnapshot, SnapshotMetadata, Timestamp } from 'firebase/firestore';
import { assertPacketSession, firebaseAuth, packetToken, type PacketSession } from './authService';
import { isNativeRuntime } from './nativeRuntime';
import { isRetryableReadTransportError } from './adapters/legacyHedgedRead';
import { listNativeFirestoreCollectionPages, nativeFirestoreListDefaultMaxDocuments, nativeFirestoreListDefaultPageSize } from './nativeFirestoreListPager';
import { getGuardedPrimaryAppCheckHeaders, getPrimaryAppCheckHeaders } from './adapters/legacyFirebaseAppCheck';
import * as db from './adapters/legacyScheduleDb';
import type { FirestoreValue } from './firestore/types';
import { decodeFirestoreFields } from './firestore/mappers';

type Target = Readonly<{ teamId: string; sessionId: string; childId: string }>;
type Payload = { parentUserId: string; childId: string; parentName?: string | null; childName?: string | null };
type Check = () => void;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validValue(value: unknown): boolean {
  if (!record(value) || Object.keys(value).length !== 1) return false;
  const [[type, v]] = Object.entries(value);
  switch (type) {
    case 'mapValue': return record(v) && (v.fields === undefined || validFields(v.fields));
    case 'arrayValue': return record(v) && (v.values === undefined || (Array.isArray(v.values) && v.values.every(validValue)));
    case 'nullValue': return v === null || v === 'NULL_VALUE';
    case 'booleanValue': return typeof v === 'boolean';
    case 'doubleValue': return typeof v === 'number' || ['NaN', 'Infinity', '-Infinity'].includes(String(v));
    case 'geoPointValue': return record(v);
    case 'timestampValue': return typeof v === 'string' && Number.isFinite(Date.parse(v));
    default: return ['integerValue', 'bytesValue', 'referenceValue', 'stringValue'].includes(type) && typeof v === 'string';
  }
}

function validFields(fields: unknown): fields is Record<string, FirestoreValue> {
  return record(fields) && !Object.hasOwnProperty.call(fields, '__proto__') && Object.values(fields).every(validValue);
}

export function isFirestoreTimestamp(value: unknown) {
  if (typeof value !== 'string') return false;
  // Firestore responses use UTC RFC 3339 with up to nanosecond precision.
  const match = /^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.[0-9]{1,9})?Z$/.exec(value);
  if (!match || match[0] !== value || value.startsWith('0000')) return false;
  const seconds = match[1] + 'Z';
  const parsed = new Date(seconds);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === match[1] + '.000Z';
}

function mergeBody(data: Payload) {
  const now = { timestampValue: new Date().toISOString() };
  const fields = {
    parentUserId: { stringValue: data.parentUserId },
    parentName: { stringValue: data.parentName },
    childId: { stringValue: data.childId },
    childName: data.childName ? { stringValue: data.childName } : { nullValue: 'NULL_VALUE' },
    status: { stringValue: 'completed' }, completedAt: now, updatedAt: now
  };
  const mask = new URLSearchParams();
  for (const key of Object.keys(fields)) mask.append('updateMask.fieldPaths', key);
  return { query: '?' + mask, body: JSON.stringify({ fields }) };
}

async function native(s: PacketSession, check: Check, target?: Target, data?: Payload) {
  const project = firebaseAuth.app?.options?.projectId;
  if (!project) throw Error('Missing project');
  const id = target ? s.uid + '__' + target.childId : s.uid;
  const parts = target ? ['teams', target.teamId, 'practiceSessions', target.sessionId, 'packetCompletions', id] : ['users', id];
  const base = 'projects/' + encodeURIComponent(project) + '/databases/(default)/documents/';
  const name = base + parts.join('/');
  const { query, body } = data ? mergeBody(data) : { query: '', body: undefined };
  const requestUrl = 'https://firestore.googleapis.com/v1/' + base + parts.map(encodeURIComponent).join('/') + query;
  const send = async (force: boolean) => {
    check();
    const token = await packetToken(s, force, check);
    check();
    if (!token) throw Error('Missing packet token');
    const headers = await getPrimaryAppCheckHeaders({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, requestUrl);
    check();
    const response = await fetch(requestUrl, { method: data ? 'PATCH' : 'GET', body, headers, redirect: 'error', cache: 'no-store' });
    check();
    if (response.redirected || (response.url && response.url !== requestUrl)) throw Error('Invalid packet response');
    return response;
  };
  let response = await send(!!data);
  check();
  if (response.status === 401) response = await send(true);
  check();
  const doc = await response.json();
  check();
  if (!record(doc)) throw Error('Invalid packet response');
  if (!response.ok) {
    const e = doc.error;
    // Match the isolated Firestore document error, never a generic endpoint 404.
    if (!data && response.status === 404 && record(e) && e.code === 404 && e.status === 'NOT_FOUND' &&
      e.message === 'Document (' + name + ') not found.' && (e.resourceName === undefined || e.resourceName === name) &&
      (e.details === undefined || (Array.isArray(e.details) && e.details.every(d =>
        record(d) && (d.resourceName === undefined || d.resourceName === name))))) return null;
    throw Error('Packet request failed');
  }
  if (response.status !== 200 || 'error' in doc || doc.name !== name || !validFields(doc.fields)) throw Error('Invalid packet document');
  const f = doc.fields;
  if (target && (f.parentUserId?.stringValue !== s.uid || f.childId?.stringValue !== target.childId || f.status?.stringValue !== 'completed')) {
    throw Error('Invalid packet status');
  }
  if (data && (f.parentName?.stringValue !== data.parentName ||
    (data.childName === null ? (f.childName?.nullValue !== null && f.childName?.nullValue !== 'NULL_VALUE') :
      f.childName?.stringValue !== data.childName) ||
    !isFirestoreTimestamp(f.completedAt?.timestampValue) || !isFirestoreTimestamp(f.updatedAt?.timestampValue))) {
    throw Error('Unconfirmed packet write');
  }
  const row = decodeFirestoreFields(f);
  return target ? { ...row, id } : row;
}

function transport(sdk: boolean) {
  async function run<T>(s: PacketSession, op: (check: Check) => Promise<T>) {
    let end = Date.now() + 15000;
    let timer: number | undefined;
    const check = () => {
      assertPacketSession(s, sdk);
      if (Date.now() >= end) throw Error('Packet request timed out');
    };
    check();
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => {
          end = 0;
          reject(Error('Packet request timed out'));
        }, 15000);
      });
      return await Promise.race([op(check), timeout]);
    } finally {
      window.clearTimeout(timer);
      check();
    }
  }
  function scope(s: PacketSession, { teamId, sessionId, childId }: Target) {
    if (![s.uid, teamId, sessionId, childId].every(db.validPacketId)) throw Error('Invalid packet scope');
    return { teamId, sessionId, childId };
  }
  return {
    profile: (s: PacketSession) => run(s, check => sdk ? db.getConfirmedPacketProfile(s.uid) : native(s, check)),
    async read(s: PacketSession, target: Target) {
      const t = scope(s, target);
      return run(s, check => sdk ? db.getParentPracticePacketCompletion(t.teamId, t.sessionId, s.uid, t.childId) : native(s, check, t));
    },
    async write(s: PacketSession, target: Target, payload: Payload) {
      const t = scope(s, target);
      if (payload.parentUserId !== s.uid || payload.childId !== t.childId) throw Error('Invalid packet owner');
      const data = { parentUserId: s.uid, childId: t.childId, parentName: payload.parentName || 'Parent', childName: payload.childName || null };
      if (typeof data.parentName !== 'string' || (data.childName !== null && typeof data.childName !== 'string')) throw Error('Invalid packet names');
      await run(s, check => sdk ? db.upsertPracticePacketCompletion(t.teamId, t.sessionId, data) : native(s, check, t, data));
    }
  };
}

export const sdkPackets = transport(true);
export const nativePackets = transport(false);

type Caller = Readonly<{ signal: AbortSignal; deadline: number; check: Check }>;
export type PacketOperation = Readonly<{
  original: PacketSession;
  signal: AbortSignal;
  deadline: number;
  check: (requireSdk?: boolean) => void;
  step: <T>(start: () => Promise<T>, requireSdk?: boolean) => Promise<T>;
  require: (condition: boolean) => void;
  pinCredential: (current: () => boolean) => void;
}>;

// One lifetime across queueing, checked starts and retries. An issued SDK call may
// outlive the operation, so keep observing both outcomes without delivering them.
export function runPacketOperation<T>(original: PacketSession, caller: Caller, work: (op: PacketOperation) => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const entered = Date.now(), owned = new AbortController();
    const unavailable = Error('Practice packet unavailable.');
    let ended = false, timer: ReturnType<typeof setTimeout>, poll: ReturnType<typeof setInterval>;
    let signal: AbortSignal, credentialCurrent = () => true;
    function finish(deliver?: Check) {
      if (ended) return;
      ended = true;
      signal?.removeEventListener('abort', stop);
      clearTimeout(timer);
      clearInterval(poll);
      owned.abort();
      if (deliver) deliver(); else reject(unavailable);
    }
    function stop() { finish(); }
    function require(condition: boolean) {
      if (!condition || ended) {
        stop();
        throw unavailable;
      }
    }
    try {
      const { deadline: cutoff, check: live } = caller;
      signal = caller.signal;
      const deadline = Math.min(cutoff, entered + 15000);
      const fence = () => require(!signal.aborted && Date.now() < deadline);
      function check(sdk = false) {
        try {
          fence();
          live.call(caller);
          fence();
          assertPacketSession(original, sdk, true);
          require(credentialCurrent());
          fence();
        } catch {
          stop();
          throw unavailable;
        }
      }
      async function step<R>(start: () => Promise<R>, sdk = false) {
        check(sdk);
        try { return await start(); } finally { check(sdk); }
      }
      require(Number.isFinite(cutoff));
      check();
      signal.addEventListener('abort', stop);
      timer = setTimeout(stop, deadline - Date.now());
      poll = setInterval(() => { try { check(); } catch { stop(); } }, 100);
      const pinCredential = (current: () => boolean) => { check(); credentialCurrent = current; check(); };
      const op = Object.freeze({ original, check, step, signal: owned.signal, deadline, require, pinCredential });
      step(() => work(op)).then(value => { check(); finish(() => resolve(value)); }).catch(stop);
    } catch { stop(); }
  });
}

type InventoryScope = { teamId: string; childIds: readonly string[] };
type InventoryRow = { path: string; id: string; data: Record<string, unknown> };
type Source = { kind: 'document'; path: string } | { kind: 'list'; path: string } | { kind: 'group'; field: 'homeTeamId' | 'awayTeamId' };
const maxRows = 8000,
  maxQuery = 2000;

function evidence(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid packet evidence');
}

function plain(value: unknown): value is Record<string, unknown> {
  return record(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function inspectValue(value: unknown) {
  if (typeof value === 'number') {
    evidence(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)));
  } else if (value instanceof db.Timestamp) {
    const { seconds, nanoseconds } = value as Timestamp;
    evidence(Number.isInteger(seconds) && seconds >= -62135596800 && seconds <= 253402300799);
    evidence(Number.isInteger(nanoseconds) && nanoseconds >= 0 && nanoseconds < 1e9);
  } else if (Array.isArray(value)) {
    for (const item of value) inspectValue(item);
  } else if (plain(value)) {
    Object.values(value).forEach(inspectValue);
  } else {
    // SDK references, bytes and geographic points are opaque, not field maps.
    evidence(value !== undefined);
  }
}

function checkFields(data: InventoryRow['data']) {
  inspectValue(data);
  const text = (v: unknown) => typeof v === 'string' && !!v.trim();
  for (const key of ['active', 'archived', 'hasCalendarSources', 'homePacketGenerated', 'isSharedGame']) {
    if (key in data) evidence(typeof data[key] === 'boolean');
  }
  for (const key of ['type', 'status', 'calendarEventUid', 'uid', 'sharedGameId', 'sharedGamePath', '_sharedGamePath']) {
    if (key in data) evidence(text(data[key]));
  }
  for (const key of [
    'eventId',
    'sharedScheduleId',
    'sharedScheduleSourceTeamId',
    'sharedScheduleOpponentTeamId',
    'sharedScheduleOpponentGameId'
  ]) {
    if (key in data && data[key] !== null) evidence(text(data[key]));
  }
  if ('calendarUrls' in data) evidence(Array.isArray(data.calendarUrls) && data.calendarUrls.every(text));
  const content = data.homePacketContent;
  if ('homePacketContent' in data && content !== null) evidence(plain(content) && Array.isArray(content.blocks));
}

// A fresh collector per pass: no projection, cross-source deduplication or partial result.
function collector(teamId: string) {
  let count = 0;
  function collect(source: Source, rows: InventoryRow[], pageSeen?: Set<string>) {
    // Validate pages before following a cursor; charge the assembled source only once.
    if (!pageSeen) count += rows.length;
    evidence(count <= maxRows && (source.kind === 'document' ? rows.length === 1 : rows.length <= maxQuery));
    const seen = pageSeen ?? new Set<string>();
    for (const { path, id, data } of rows) {
      evidence(typeof path === 'string');
      const parts = path.split('/');
      evidence(parts.length % 2 === 0 && parts.every(db.validPacketId) && parts.pop() === id);
      evidence(!seen.has(path) && plain(data) && (!('id' in data) || data.id === id));
      seen.add(path);
      if (source.kind === 'group') {
        evidence(parts.pop() === 'sharedGames' && data[source.field] === teamId);
      } else {
        evidence(path === (source.kind === 'document' ? source.path : source.path + '/' + id));
        evidence(!('teamId' in data) || data.teamId === teamId);
      }
      if (source.kind !== 'document') evidence(data.date instanceof db.Timestamp);
      checkFields(data);
    }
    return rows;
  }
  return { collect, remaining: () => maxRows - count };
}

function confirmed({ fromCache, hasPendingWrites }: SnapshotMetadata) {
  evidence(fromCache === false && hasPendingWrites === false);
}

function sdkRow(snapshot: DocumentSnapshot): InventoryRow {
  confirmed(snapshot.metadata);
  evidence(snapshot.exists() === true);
  return { path: snapshot.ref.path, id: snapshot.id, data: snapshot.data() };
}

class SdkReadFailure extends Error {
  constructor(readonly cause: unknown) {
    super('Packet read failed');
  }
}

async function sdkSource(op: PacketOperation, teamId: string, source: Source) {
  // Only a rejected read is a transport failure. Neither preparation nor invalid evidence is retryable here.
  function read<T>(start: () => Promise<T>) {
    return op.step(() => start().catch(rejected), true);
  }
  function rejected(cause: unknown): never {
    throw new SdkReadFailure(cause);
  }
  if (source.kind === 'document') {
    const ref = db.doc(db.db, source.path);
    const snapshot = await read<DocumentSnapshot>(() => db.getDoc(ref));
    op.check(true);
    return [sdkRow(snapshot)];
  }
  const query =
    source.kind === 'list'
      ? db.collection(db.db, source.path)
      : db.query(db.collectionGroup(db.db, 'sharedGames'), db.where(source.field, '==', teamId));
  const result = await read<QuerySnapshot>(() => db.getDocs(query));
  op.check(true);
  confirmed(result.metadata);
  const docs = result.docs;
  evidence(Array.isArray(docs) && docs.length <= maxQuery && docs.length === result.size && result.empty === (docs.length === 0));
  return Array.from(docs, (snapshot, i) => {
    evidence(Object.prototype.hasOwnProperty.call(docs, i));
    return sdkRow(snapshot);
  });
}

function envelope(value: unknown, ...keys: string[]): asserts value is Record<string, unknown> {
  evidence(plain(value) && Object.keys(value).every(k => keys.includes(k)));
}

// validFields checks single-kind values recursively. Keep wire-only kinds opaque;
// never turn links into reads or round a timestamp through milliseconds.
export function decodeInventory(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]));
}

function decodeValue(value: unknown): unknown {
  evidence(plain(value));
  const [[kind, v]] = Object.entries(value);
  switch (kind) {
    case 'nullValue': return null;
    case 'booleanValue':
    case 'stringValue': return v;
    case 'integerValue':
      evidence(typeof v === 'string' && /^-?(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v)));
      return Number(v);
    case 'doubleValue':
      evidence(typeof v === 'number');
      return v; // checkFields also checks nested numbers
    case 'timestampValue': {
      evidence(typeof v === 'string' && isFirestoreTimestamp(v));
      return new db.Timestamp(Date.parse(v.slice(0, 19) + 'Z') / 1000, Number(v.slice(20, -1).padEnd(9, '0')));
    }
    case 'mapValue':
      envelope(v, 'fields');
      evidence(v.fields === undefined || plain(v.fields));
      return decodeInventory(v.fields ?? {});
    case 'arrayValue':
      envelope(v, 'values');
      evidence(v.values === undefined || Array.isArray(v.values));
      return (v.values ?? []).map(decodeValue);
    case 'bytesValue':
      evidence(typeof v === 'string' && btoa(atob(v)) === v);
      return value;
    case 'referenceValue': {
      evidence(typeof v === 'string');
      const [projects, project, databases, database, documents, ...parts] = v.split('/');
      evidence(projects === 'projects' && databases === 'databases' && documents === 'documents');
      evidence(parts.length >= 2 && parts.length % 2 === 0 && [project, database, ...parts].every(db.validPacketId));
      return value;
    }
    case 'geoPointValue':
      envelope(v, 'latitude', 'longitude');
      evidence(typeof v.latitude === 'number' && Math.abs(v.latitude) <= 90 && typeof v.longitude === 'number' && Math.abs(v.longitude) <= 180);
      return value;
    default: throw Error('Invalid packet evidence');
  }
}

async function requestInventory(op: PacketOperation, url: string, body?: string): Promise<unknown> {
  const method = body ? 'POST' : 'GET';
  for (const force of [false, true]) {
    op.check();
    const token = await packetToken(op.original, force, op.check, op);
    const auth = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const headers = await op.step(() => getGuardedPrimaryAppCheckHeaders(auth, url, op.check));
    const response = await op.step(() => fetch(url, { method, body, headers, signal: op.signal, cache: 'no-store', redirect: 'error' }));
    op.check();
    evidence(!response.redirected && response.url === url);
    if (!force && response.status === 401) continue;
    evidence(response.status === 200);
    return op.step<unknown>(() => response.json());
  }
  throw Error('Packet request failed');
}

function groupRows(reply: unknown, row: (doc: unknown) => InventoryRow) {
  evidence(Array.isArray(reply) && reply.length > 0);
  const rows: InventoryRow[] = [];
  let timed = false, complete = false;
  for (const [i, frame] of reply.entries()) {
    envelope(frame, 'document', 'readTime', 'skippedResults', 'done');
    if ('readTime' in frame) evidence(isFirestoreTimestamp(frame.readTime));
    timed ||= 'readTime' in frame;
    complete = 'done' in frame;
    if (complete) evidence(frame.done === true && i === reply.length - 1);
    if ('skippedResults' in frame) evidence(frame.skippedResults === 0);
    if ('document' in frame) {
      evidence(rows.length < maxQuery);
      rows.push(row(frame.document));
    } else evidence('readTime' in frame || complete);
  }
  evidence(rows.length || (timed && (reply.length === 1 || complete)));
  return rows;
}

function restReader(op: PacketOperation, teamId: string, batch: ReturnType<typeof collector>) {
  const project = firebaseAuth.app?.options?.projectId;
  evidence(project && db.validPacketId(project));
  const prefix = 'projects/' + project + '/databases/(default)/documents/';
  const base = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(project) + '/databases/(default)/documents';
  function row(doc: unknown): InventoryRow {
    envelope(doc, 'name', 'fields', 'createTime', 'updateTime');
    for (const key of ['createTime', 'updateTime']) if (key in doc) evidence(isFirestoreTimestamp(doc[key]));
    evidence(typeof doc.name === 'string' && doc.name.startsWith(prefix) && plain(doc.fields) && validFields(doc.fields));
    const path = doc.name.slice(prefix.length);
    return { path, id: path.slice(path.lastIndexOf('/') + 1), data: decodeInventory(doc.fields) };
  }
  return async (source: Source) => {
    if (source.kind === 'group') {
      const fieldFilter = { field: { fieldPath: source.field }, op: 'EQUAL', value: { stringValue: teamId } };
      const structuredQuery = { from: [{ collectionId: 'sharedGames', allDescendants: true }], where: { fieldFilter } };
      const reply = await requestInventory(op, base + ':runQuery', JSON.stringify({ structuredQuery }));
      op.check();
      return groupRows(reply, row);
    }
    const path = source.path.split('/').map(encodeURIComponent).join('/');
    if (source.kind === 'document') {
      const doc = await requestInventory(op, base + '/' + path);
      op.check();
      return [row(doc)];
    }
    const seen = new Set<string>(), remaining = batch.remaining();
    return listNativeFirestoreCollectionPages<InventoryRow>(path, async suffix => {
      op.check();
      const page = await requestInventory(op, base + suffix);
      op.check();
      envelope(page, 'documents', 'nextPageToken');
      const { documents = [], nextPageToken } = page;
      evidence(Array.isArray(documents) && documents.length <= 100 && seen.size + documents.length <= remaining);
      if ('nextPageToken' in page) evidence(typeof nextPageToken === 'string' && nextPageToken.trim() && seen.size + documents.length < remaining);
      return { documents: batch.collect(source, documents.map(row), seen), nextPageToken };
    });
  };
}

async function inventoryPass(op: PacketOperation, { teamId, childIds }: InventoryScope, sdk: boolean) {
  op.check(sdk);
  const batch = collector(teamId);
  const read = sdk ? (source: Source) => sdkSource(op, teamId, source) : restReader(op, teamId, batch);
  async function load(source: Source) {
    op.check(sdk);
    const rows = await read(source);
    op.check(sdk);
    return batch.collect(source, rows);
  }
  const root = 'teams/' + teamId;
  const [team] = await load({ kind: 'document', path: root });
  const players: InventoryRow[] = [];
  for (const id of childIds) players.push(...(await load({ kind: 'document', path: root + '/players/' + id })));
  const games = await load({ kind: 'list', path: root + '/games' });
  const sessions = await load({ kind: 'list', path: root + '/practiceSessions' });
  const home = await load({ kind: 'group', field: 'homeTeamId' });
  const away = await load({ kind: 'group', field: 'awayTeamId' });
  op.check(sdk);
  return { team, players, games, sessions, home, away };
}

function retryPacketRead(error: unknown) {
  if (!isNativeRuntime() || !(error instanceof SdkReadFailure)) return false;
  const code = String((error.cause as { code?: unknown })?.code);
  return !/(^|\/)(permission-denied|unauthenticated|invalid-argument)$/i.test(code) && isRetryableReadTransportError(error.cause);
}

// Unlike completion reads, both profile checks belong to the caller's single inventory lifetime.
export async function readPacketProfile(op: PacketOperation, rest = false) {
  const { uid, sdk } = op.original;
  evidence(db.validPacketId(uid));
  const source = { kind: 'document', path: 'users/' + uid } as const;
  function profile([row]: InventoryRow[], route: 'auto' | 'rest') {
    op.check(route === 'auto');
    evidence(row.path === source.path && row.id === uid && plain(row.data));
    return { data: row.data, route };
  }
  if (sdk && !rest) {
    try {
      return profile(await sdkSource(op, '', source), 'auto');
    } catch (error) {
      op.check(true);
      if (!retryPacketRead(error)) throw error;
    }
  }
  return profile(await restReader(op, '', collector(''))(source), 'rest');
}

/** Internal only. A complete read is neither an eligibility decision nor a transactional snapshot. */
export async function readPacketInventory(original: PacketSession, caller: Caller, route: 'sdk' | 'rest' | 'auto', input: InventoryScope) {
  let scope: InventoryScope;
  try {
    const { teamId, childIds } = input;
    evidence(['sdk', 'rest', 'auto'].includes(route) && db.validPacketId(original.uid) && db.validPacketId(teamId));
    evidence(Array.isArray(childIds) && childIds.length > 0 && childIds.length < maxRows);
    const ids = new Set<string>();
    for (let i = 0, n = childIds.length; i < n; i++) {
      const id = childIds[i];
      evidence(Object.prototype.hasOwnProperty.call(childIds, i) && db.validPacketId(id) && !ids.has(id));
      ids.add(id);
    }
    scope = { teamId, childIds: [...ids] };
  } catch {
    throw Error('Practice packet unavailable.');
  }
  return runPacketOperation(original, caller, async op => {
    if (route === 'rest' || (route === 'auto' && !original.sdk)) return inventoryPass(op, scope, false);
    try {
      return await inventoryPass(op, scope, true);
    } catch (error) {
      op.check(true);
      if (route !== 'auto' || !retryPacketRead(error)) throw error;
      return inventoryPass(op, scope, false);
    }
  });
}

// The caller supplies the confirmed team and its original operation context.
// Snapshot just the selected primitive before any caller callback can run.
export function readPacketFeed(original: PacketSession, caller: Caller, team: InventoryRow, index: number) {
  let selected: unknown;
  try {
    const urls = team.data.calendarUrls;
    if (Array.isArray(urls) && Number.isInteger(index) && index >= 0 && index < urls.length &&
        Object.prototype.hasOwnProperty.call(urls, index)) selected = urls[index];
  } catch {
    return Promise.reject(Error('Practice packet unavailable.'));
  }
  if (typeof selected !== 'string' || !selected.trim()) return Promise.reject(Error('Practice packet unavailable.'));
  return runPacketOperation(original, caller, ({ check, step, signal }) =>
    importPacketCalendar(selected, {
      check, step, signal,
      headers: requestUrl => getGuardedPrimaryAppCheckHeaders({}, requestUrl, check)
    })
  );
}

type PracticeMatch = Readonly<{ by: 'alias' | 'recurring' | 'id'; value: string }>;
type PracticeRead = Readonly<{ teamId: string } & (
  | { kind: 'initial' | 'recheck'; eventId: string }
  | { kind: 'candidates'; matches: readonly PracticeMatch[] }
  | { kind: 'winner'; match: PracticeMatch; sessionId: string }
  | { kind: 'completions'; sessionId: string }
  | { kind: 'owned'; sessionId: string; childId: string }
  | { kind: 'document'; path: string }
)>;

const publication = ['eventId', 'homePacketGenerated', 'homePacketContent'];
const candidateFields = ['eventId', 'date'];
const completionFields = ['parentUserId', 'childId', 'status', 'parentName', 'childName', 'completedAt', 'updatedAt'];
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const selectFields = (data: Record<string, unknown>, fields: string[]) =>
  Object.fromEntries(fields.filter(k => Object.prototype.hasOwnProperty.call(data, k)).map(k => [k, data[k]]));
const eventValue = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function checkedRest(op: PacketOperation, project: string) {
  const prefix = 'projects/' + project + '/databases/(default)/documents/';
  const base = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(project) + '/databases/(default)/documents';
  const load = (suffix: string, body?: unknown) => requestInventory(op, base + suffix, body === undefined ? undefined : JSON.stringify(body));
  function row(raw: unknown, mask?: string[]): InventoryRow {
    envelope(raw, 'name', 'fields', 'createTime', 'updateTime');
    for (const k of ['createTime', 'updateTime']) if (k in raw) evidence(isFirestoreTimestamp(raw[k]));
    evidence(typeof raw.name === 'string' && raw.name.startsWith(prefix));
    const path = raw.name.slice(prefix.length), segments = path.split('/');
    evidence(segments.length % 2 === 0 && segments.every(db.validPacketId));
    const fields = 'fields' in raw ? raw.fields : {};
    evidence(plain(fields) && validFields(fields) && (!mask || Object.keys(fields).every(k => mask.includes(k))));
    return { path, id: segments[segments.length - 1], data: decodeInventory(fields) };
  }
  type Filter = { fieldFilter: { field: { fieldPath: string }; op: string; value: { stringValue: string } | { referenceValue: string } } };
  const filter = (fieldPath: string, value: string, comparator = 'EQUAL'): Filter => ({
    fieldFilter: { field: { fieldPath }, op: comparator, value: fieldPath === '__name__' ? { referenceValue: prefix + value } : { stringValue: value } }
  });
  return {
    filter,
    async query(path: string, filters: Filter[], mask?: string[], limit?: number) {
      const cut = path.lastIndexOf('/');
      const structuredQuery = {
        from: [{ collectionId: path.slice(cut + 1) }],
        where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } },
        ...(mask && { select: { fields: mask.map(fieldPath => ({ fieldPath })) } }),
        ...(limit && { limit })
      };
      const result = await load('/' + encodePath(path.slice(0, cut)) + ':runQuery', { structuredQuery });
      op.check();
      evidence(Array.isArray(result) && result.every((frame, i) => record(frame) &&
        ('document' in frame || i === result.length - 1)));
      return groupRows(result, raw => row(raw, mask));
    },
    async list(path: string, accept: (item: InventoryRow) => InventoryRow) {
      return listNativeFirestoreCollectionPages(encodePath(path), async suffix => {
        const page = await load(suffix);
        op.check();
        envelope(page, 'documents', 'nextPageToken');
        const { documents = [], nextPageToken } = page;
        evidence(Array.isArray(documents) && documents.length <= nativeFirestoreListDefaultPageSize);
        if ('nextPageToken' in page) evidence(typeof nextPageToken === 'string' && !!nextPageToken && !(/\s/.test(nextPageToken)));
        return { documents: documents.map(raw => accept(row(raw))), nextPageToken };
      });
    },
    async get(path: string, mask?: string[]) {
      const suffix = '/' + encodePath(path) + (mask ? '?' + new URLSearchParams(mask.map(k => ['mask.fieldPaths', k])) : '');
      const raw = await load(suffix);
      op.check();
      return row(raw, mask);
    },
    async optionalGame(path: string) {
      const name = prefix + path, result = await load(':batchGet', { documents: [name] });
      op.check();
      evidence(Array.isArray(result) && result.length === 1);
      const [frame] = result;
      envelope(frame, 'found', 'missing', 'readTime');
      evidence(isFirestoreTimestamp(frame.readTime) && ('found' in frame) !== ('missing' in frame));
      if ('found' in frame) {
        const item = row(frame.found);
        evidence(item.path === path);
        return item;
      }
      evidence(frame.missing === name);
      return null;
    }
  };
}

/** Dormant observations only. A row does not establish a live grant or permission to write. */
export async function readCheckedPractice<R extends PracticeRead>(original: PacketSession, caller: Caller, route: 'sdk' | 'rest' | 'auto', input: R) {
  // Copy request primitives before the first caller check can change the selection.
  const read = input.kind === 'candidates' ? { ...input, matches: input.matches.map(match => ({ ...match })) } :
    input.kind === 'winner' ? { ...input, match: { ...input.match } } : { ...input };
  const auth = firebaseAuth, app = auth.app, primary = db.db, project = app.options.projectId;
  if (!project) throw Error('Practice packet unavailable.');
  const { uid } = original, { teamId } = read;
  const team = 'teams/' + teamId, sessions = team + '/practiceSessions';
  const completions = 'sessionId' in read ? sessions + '/' + read.sessionId + '/packetCompletions' : '';
  const ownedId = read.kind === 'owned' ? uid + '__' + read.childId : '';
  const checkBinding = () => {
    evidence(auth === firebaseAuth && auth.app === app && app.options.projectId === project && db.isDefaultPracticeBinding(app, primary));
  };
  const callerCheck = () => { checkBinding(); caller.check(); checkBinding(); };
  const candidateSets: { match: PracticeMatch; rows: InventoryRow[] }[] = [];
  return runPacketOperation(original, { signal: caller.signal, deadline: caller.deadline, check: callerCheck }, async op => {
    const rows = await readRows(op);
    op.check();
    return { kind: read.kind as R['kind'], rows, ...(read.kind === 'candidates' && { candidateSets }) };
  });

  async function readRows(op: PacketOperation) {
    evidence([project, uid, teamId].every(db.validPacketId) && ['sdk', 'rest', 'auto'].includes(route));
    if ('sessionId' in read) evidence(db.validPacketId(read.sessionId));
    if ('eventId' in read) evidence(eventValue(read.eventId));
    const matches = read.kind === 'candidates' ? read.matches : read.kind === 'winner' ? [read.match] : [];
    evidence(matches.length <= 6 && (read.kind !== 'candidates' || matches.length > 0));
    for (const { by, value } of matches) evidence(['alias', 'recurring', 'id'].includes(by) &&
      (by === 'id' ? db.validPacketId(value) : eventValue(value)));
    if (read.kind === 'owned') evidence(db.validPacketId(read.childId) && db.validPacketId(ownedId));
    const rest = checkedRest(op, project);
    const statusRead = read.kind === 'owned' || read.kind === 'completions';
    const parent = statusRead ? completions : sessions;
    const seen = new Set<string>();
    function accept(item: { path: string; id: string; data: unknown }, match?: PracticeMatch): InventoryRow {
      const { id, path, data } = item;
      evidence(path === parent + '/' + id && db.validPacketId(id) && !seen.has(path) && plain(data));
      seen.add(path);
      if (statusRead) {
        const { parentUserId, childId, status } = data;
        evidence(typeof parentUserId === 'string' && typeof childId === 'string' && db.validPacketId(parentUserId) &&
          db.validPacketId(childId) && id === parentUserId + '__' + childId && status === 'completed');
        if (read.kind === 'owned') evidence(id === ownedId && parentUserId === uid && childId === read.childId);
      } else {
        const { eventId } = data;
        if ('eventId' in read) evidence(eventId === read.eventId);
        if (match) {
          const { by, value } = match;
          if (by === 'id') evidence(id === value && (!('eventId' in data) || eventId === null || eventValue(eventId)));
          else evidence(typeof eventId === 'string' && (by === 'alias' ? eventId === value : eventId.startsWith(value + '__')));
        }
        if (read.kind === 'winner') evidence(id === read.sessionId);
        if ('date' in data && read.kind === 'candidates') evidence(data.date === null || typeof data.date === 'string' || data.date instanceof db.Timestamp);
      }
      const fields = selectFields(data, statusRead ? completionFields : read.kind === 'candidates' ? candidateFields : publication);
      inspectValue(fields);
      if (!statusRead && read.kind !== 'candidates') {
        checkFields(fields);
        const content = fields.homePacketContent;
        if (plain(content) && Array.isArray(content.blocks)) evidence(content.blocks.every(plain));
      }
      for (const k of ['parentName', 'childName']) if (k in fields) evidence(fields[k] === null || typeof fields[k] === 'string');
      for (const k of ['completedAt', 'updatedAt']) if (k in fields) evidence(fields[k] instanceof db.Timestamp);
      return { path, id, data: fields };
    }
    const path = read.kind === 'document' ? read.path : '';
    let game = false;
    if (read.kind === 'document') {
      const parts = path.split('/');
      const shared = parts.length === 4 && ['organizations','tournaments'].includes(parts[0]) && parts[2] === 'sharedGames';
      game = shared || (parts.length === 4 && parts.slice(0, 3).join('/') === team + '/games');
      evidence(parts.every(db.validPacketId) && (game || path === 'users/' + uid || path === team ||
        (parts.length === 4 && parts.slice(0, 3).join('/') === team + '/players')));
    }
    const one = read.kind === 'initial' || read.kind === 'recheck' || read.kind === 'owned';
    const cap = one ? 1 : nativeFirestoreListDefaultMaxDocuments;
    async function fromRest() {
      if (read.kind === 'document') {
        const item = game ? await rest.optionalGame(path) : await rest.get(path);
        evidence(item === null ? game : item.path === path);
        if (item) inspectValue(item.data);
        return item === null ? [] : [{ ...item, data: Object.fromEntries(Object.entries(item.data).filter(([k]) => k !== 'id')) }];
      }
      if (read.kind === 'completions') return rest.list(parent, accept);
      if (read.kind === 'winner') return [accept(await rest.get(sessions + '/' + read.sessionId, publication), read.match)];
      if (read.kind === 'candidates') {
        const all = new Map<string, InventoryRow>();
        for (const match of read.matches) {
          const { by, value } = match;
          const predicates = by === 'id' ? [rest.filter('__name__', sessions + '/' + value)] :
            by === 'alias' ? [rest.filter('eventId', value)] : [rest.filter('eventId', value + '__', 'GREATER_THAN_OR_EQUAL'),
              rest.filter('eventId', value + '_`', 'LESS_THAN')];
          const reply = await rest.query(sessions, predicates, candidateFields);
          evidence(reply.length <= (by === 'id' ? 1 : cap));
          seen.clear();
          const rows = reply.map(row => accept(row, match));
          for (const row of rows) {
            const previous = all.get(row.path);
            if (previous) {
              const { date, eventId } = previous.data, currentDate = row.data.date;
              evidence(eventId === row.data.eventId && (date instanceof db.Timestamp && currentDate instanceof db.Timestamp
                ? (date as Timestamp).isEqual(currentDate as Timestamp) : date === currentDate));
            } else all.set(row.path, row);
          }
          evidence(all.size <= cap);
          candidateSets.push({ match, rows });
        }
        return [...all.values()];
      }
      evidence(read.kind === 'owned' || read.kind === 'initial' || read.kind === 'recheck');
      const filter = read.kind === 'owned' ? rest.filter('__name__', parent + '/' + ownedId) : rest.filter('eventId', read.eventId);
      const rows = await rest.query(parent, [filter], read.kind === 'recheck' ? publication : undefined, read.kind === 'owned' ? undefined : 1);
      evidence(rows.length <= cap);
      return rows.map(item => accept(item));
    }
    if (route === 'rest' || (route === 'auto' && !original.sdk) ||
        read.kind === 'candidates' || read.kind === 'winner' || read.kind === 'recheck') return fromRest();

    try {
      if (read.kind === 'document') {
        const item = await db.readCheckedPracticeDocument(path, op.step);
        if (!item) {
          evidence(game && (await rest.optionalGame(path)) === null);
          return [];
        }
        evidence(plain(item.data));
        inspectValue(item.data);
        return [{ ...item, data: Object.fromEntries(Object.entries(item.data).filter(([k]) => k !== 'id')) }];
      }
      const rows: InventoryRow[] = [];
      await db.readCheckedPracticeQuery(parent, read.kind === 'owned' ? { id: ownedId } :
        read.kind === 'initial' ? { eventId: read.eventId } : null, cap, op.step, item => { rows.push(accept(item)); });
      return rows;
    } catch (error) {
      op.check(true);
      const code = error instanceof db.CheckedPracticeSdkFailure ? String((error.cause as { code?: unknown })?.code) : '';
      if (seen.size || route !== 'auto' || !isNativeRuntime() || !/(^|\/)(unavailable|deadline-exceeded)$/i.test(code)) throw error;
      return fromRest();
    }
  }
}
