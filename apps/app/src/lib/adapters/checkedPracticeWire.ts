import { assertPacketSession, firebaseAuth, packetToken, type PacketSession } from '../authService';
import { isFirestoreTimestamp, runPacketOperation, type PacketOperation } from '../parentPacketTransport';
import { isNativeRuntime } from '../nativeRuntime';
import { evidence, fields, orderedTrackerId, trackerCredential, trackerId } from '../scheduleTrackerInventory';
import { db, waitForTrackerWrites } from './legacyScheduleDb';
import { getGuardedPrimaryAppCheckHeaders } from './legacyFirebaseAppCheck';

type Caller = { signal: AbortSignal; deadline: number; isCurrent: () => boolean };
export type PracticeFields = Record<string, import('../firestore/types').FirestoreValue>;
export type PracticeDocument = { id: string; name: string; version: string; fields: PracticeFields };
export const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && Object.getPrototypeOf(value) === Object.prototype;

function envelope(value: unknown, ...keys: string[]): asserts value is Record<string, unknown> {
  evidence(record(value) && Object.keys(value).every(key => keys.includes(key)));
}

export function instant(value: unknown) {
  evidence(typeof value === 'string' && isFirestoreTimestamp(value));
  return value.slice(0, 19) + '.' + value.slice(20, -1).padEnd(9, '0') + 'Z';
}

function validateFields(raw: unknown): asserts raw is PracticeFields {
  // Scratch normalization only; preserve original Value tags and precision.
  const copy: unknown = JSON.parse(JSON.stringify(raw), (key, value: unknown) =>
    key === 'doubleValue' && value === '-0' ? -0 : value);
  evidence(fields(copy));
}

function wire(op: PacketOperation, project: string, teamId: string) {
  const { original, check, step } = op, sdk = original.sdk;
  const root = `projects/${project}/databases/(default)/documents/`;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/(default)/documents`;
  const team = 'teams/' + teamId;
  let lastSdkToken: string | undefined;
  let admitted: ReturnType<typeof trackerCredential> | undefined;
  function validateToken(token: string) {
    const facts = trackerCredential(token, original.uid, project);
    admitted ??= facts;
    evidence(facts.email === admitted.email && facts.verified === admitted.verified);
    return facts;
  }
  async function token(force = false) {
    const value = sdk ? await step(() => sdk.getIdToken!(force), true) : await packetToken(original, force, check, op);
    evidence(typeof value === 'string');
    validateToken(value);
    return value;
  }
  async function request(relative: string, payload: object) {
    for (const force of [false, true]) {
      const credential = await token(force);
      const target = url + relative;
      const headers = await step(() => getGuardedPrimaryAppCheckHeaders({
        Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json'
      }, target, check));
      if (sdk) evidence(await token() === credential);
      const response = await step(() => {
        validateToken(credential);
        return fetch(target, { method: 'POST', body: JSON.stringify(payload), headers, signal: op.signal,
          cache: 'no-store', redirect: 'error' });
      }, !!sdk);
      evidence(!response.redirected && response.url === target);
      if (response.status === 401 && !force) continue;
      evidence(response.status === 200);
      if (sdk) lastSdkToken = credential;
      return step<unknown>(() => response.json());
    }
    throw Error('Practice read unavailable');
  }
  function document(raw: unknown, parent: string, expected?: string): PracticeDocument {
    envelope(raw, 'name', 'createTime', 'updateTime', 'fields');
    const prefix = root + parent + '/';
    evidence(typeof raw.name === 'string' && raw.name.startsWith(prefix));
    const id = raw.name.slice(prefix.length), version = instant(raw.updateTime);
    evidence(trackerId(id) && (expected === undefined || expected === id));
    if (has(raw, 'createTime')) evidence(instant(raw.createTime) <= version);
    const data = has(raw, 'fields') ? raw.fields : {};
    validateFields(data);
    evidence(!has(data, 'id') || data.id.stringValue === id);
    evidence(!parent.startsWith(team + '/') || !has(data, 'teamId') || data.teamId.stringValue === teamId);
    return { id, name: raw.name, version, fields: data };
  }
  async function exact(parent: 'teams' | 'users' | 'games' | 'practiceSessions', id: string) {
    evidence(trackerId(id));
    const path = parent === 'teams' || parent === 'users' ? parent : team + '/' + parent;
    const name = root + path + '/' + id;
    const result = await request(':batchGet', { documents: [name] });
    evidence(Array.isArray(result) && result.length === 1);
    const [frame] = result;
    envelope(frame, 'readTime', 'found', 'missing');
    const time = instant(frame.readTime);
    if (has(frame, 'missing')) {
      evidence(!has(frame, 'found') && frame.missing === name);
      return null;
    }
    const row = document(frame.found, path, id);
    evidence(row.version <= time);
    return row;
  }
  async function all(collectionId: 'players' | 'practiceSessions', eventId?: string) {
    const structuredQuery = {
      from: [{ collectionId }], orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      ...(eventId === undefined ? {} : { where: { fieldFilter: {
        field: { fieldPath: 'eventId' }, op: 'EQUAL', value: { stringValue: eventId }
      } } })
    };
    const parent = '/teams/' + encodeURIComponent(teamId);
    const reply = await request(parent + ':runQuery', { structuredQuery });
    evidence(Array.isArray(reply) && reply.length);
    let time = '', readTime: unknown;
    const rows: PracticeDocument[] = [];
    for (const [index, frame] of reply.entries()) {
      envelope(frame, 'document', 'readTime', 'done');
      evidence(!has(frame, 'done') || (frame.done === true && index === reply.length - 1));
      if (!has(frame, 'readTime')) {
        evidence(frame.done === true && time && !has(frame, 'document'));
        continue;
      }
      const next = instant(frame.readTime);
      evidence(next >= time);
      time = next;
      readTime = frame.readTime;
      if (!has(frame, 'document')) continue;
      const row = document(frame.document, team + '/' + collectionId);
      orderedTrackerId(rows[rows.length - 1]?.id, row.id);
      evidence(row.version <= time && (eventId === undefined || row.fields.eventId?.stringValue === eventId));
      rows.push(row);
    }
    evidence(time && time.endsWith('000Z'));
    const count = await request(parent + ':runAggregationQuery', {
      readTime, structuredAggregationQuery: { structuredQuery, aggregations: [{ alias: 'total', count: {} }] }
    });
    evidence(Array.isArray(count) && count.length);
    let results = 0;
    for (const [index, frame] of count.entries()) {
      envelope(frame, 'readTime', 'result', 'done');
      evidence(!has(frame, 'done') || (frame.done === true && index === count.length - 1));
      evidence(instant(frame.readTime) === time);
      if (!has(frame, 'result')) continue;
      envelope(frame.result, 'aggregateFields');
      envelope(frame.result.aggregateFields, 'total');
      envelope(frame.result.aggregateFields.total, 'integerValue');
      evidence(++results === 1 && frame.result.aggregateFields.total.integerValue === String(rows.length));
    }
    evidence(results === 1);
    return rows;
  }
  return { exact, all, token, facts: validateToken, project, check,
    confirmCredential: async () => {
      const current = await token();
      evidence(!sdk || current === lastSdkToken);
    },
    barrier: () => step(waitForTrackerWrites, true) };
}

export type PracticeWire = ReturnType<typeof wire>;

export async function checkedPracticeRead<T>(original: PacketSession, caller: Caller, teamId: string,
  work: (reader: PracticeWire) => Promise<T>) {
  const { sdk, uid, provider } = original;
  const { signal, isCurrent } = caller;
  const { deadline } = caller;
  const project = firebaseAuth.app?.options?.projectId;
  const check = () => {
    evidence(!signal.aborted && Date.now() < deadline && isCurrent() === true &&
      firebaseAuth.app?.options?.projectId === project && (!sdk || firebaseAuth.app === db.app));
    assertPacketSession(original, !!sdk, true);
  };
  try {
    check();
    evidence(trackerId(project) && trackerId(teamId) && trackerId(uid) &&
      (sdk ? typeof sdk.getIdToken === 'function' : isNativeRuntime() && provider));
    const value = await runPacketOperation(original, { signal, deadline, check }, op => work(wire(op, project, teamId)));
    check();
    return value;
  } catch {
    try { check(); } catch { return undefined; }
    return { status: 'unavailable' } as const;
  }
}
