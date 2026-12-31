import { decodeFirestoreFields } from './firestore/mappers';
import type { FirestoreValue } from './firestore/types';

export const trackerInventoryLimit = 100;
export type TrackerInventoryRow = { path: string; id: string; data: unknown };
export type TrackerInventoryOption = { id: string; name: string; baseType: string | null; columns: string[] };
export type TrackerInventory = { options: TrackerInventoryOption[]; sport: string | null; capped: boolean; nameWindowOnly?: boolean };
export type TrackerInventoryRequest = { purpose: 'single-create'; isCurrent: () => boolean; includeNameWindow?: boolean };

export function evidence(value: unknown): asserts value {
  if (!value) throw Error('Tracker inventory unavailable.');
}

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const hasOwn = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key);

function dense(value: unknown): value is unknown[] {
  return Array.isArray(value) && Array.from(value.keys()).every(i => hasOwn(value, i));
}

const utf8 = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function trackerId(id: unknown): id is string {
  if (typeof id !== 'string' || !id || id.trim() !== id || id.includes('/') || id === '.' || id === '..' ||
      (id.startsWith('__') && id.endsWith('__'))) return false;
  const bytes = utf8.encode(id);
  return bytes.length <= 1500 && decoder.decode(bytes) === id;
}

function compareIds(a: string, b: string) {
  const left = utf8.encode(a), right = utf8.encode(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i] - right[i];
  return left.length - right.length;
}

export function orderedTrackerId(previous: string | undefined, id: string) {
  evidence(trackerId(id) && (previous === undefined || compareIds(previous, id) < 0));
}

export function trackerData(row: TrackerInventoryRow, path: string, id: string) {
  const { data } = row;
  evidence(row.path === path && row.id === id && trackerId(id) && record(data) && (!hasOwn(data, 'id') || data.id === id));
  return data;
}

function optionalTrimmed(value: unknown) {
  evidence(value == null || typeof value === 'string');
  return value?.trim() || null;
}

export function trackerTeam(data: Record<string, unknown>) {
  for (const key of ['ownerId', 'ownerEmail', 'ownerEmailLower', 'status']) {
    evidence(!hasOwn(data, key) || typeof data[key] === 'string');
  }
  for (const key of ['active', 'archived']) evidence(!hasOwn(data, key) || typeof data[key] === 'boolean');
  const admins = data.adminEmails;
  evidence(!hasOwn(data, 'adminEmails') || (dense(admins) && admins.every(x => typeof x === 'string')));
  return optionalTrimmed(data.sport);
}

export function trackerCredential(token: string, uid: string, project: string) {
  const pieces = token.split('.');
  evidence(pieces.length === 3 && /^[A-Za-z0-9_-]+$/.test(pieces[1]));
  const bytes = Uint8Array.from(atob(pieces[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const claims: unknown = JSON.parse(decoder.decode(bytes));
  // These claims are only used with a successful server read under this credential.
  evidence(record(claims) && claims.sub === uid && (!hasOwn(claims, 'user_id') || claims.user_id === uid) &&
    claims.aud === project && claims.iss === 'https://securetoken.google.com/' + project &&
    typeof claims.exp === 'number' && Number.isFinite(claims.exp) && claims.exp > Date.now() / 1000);
  return { email: typeof claims.email === 'string' ? claims.email : null, verified: claims.email_verified === true };
}

export function trackerDirectStaff(data: Record<string, unknown>, uid: string, { email, verified }: ReturnType<typeof trackerCredential>) {
  if (data.ownerId === uid) return true;
  if (!verified || !email?.trim()) return false;
  const lower = email.toLowerCase(), admins = (data.adminEmails ?? []) as string[];
  for (const spelling of [email, lower]) {
    for (const prefix of ['', ' ']) for (const suffix of ['', ' ']) {
      if (admins.includes(prefix + spelling + suffix)) return true;
    }
  }
  const owner = (data.ownerEmail as string | undefined)?.toLowerCase() || '';
  const ownerLower = (data.ownerEmailLower as string | undefined)?.toLowerCase() || '';
  return !data.ownerId && (!owner || !ownerLower || owner === ownerLower) && (owner === lower || ownerLower === lower);
}

const names = new Intl.Collator('en', { sensitivity: 'variant', numeric: false, ignorePunctuation: false });
export function trackerOption(row: TrackerInventoryRow, collection: string): TrackerInventoryOption {
  const { id } = row;
  const data = trackerData(row, collection + '/' + id, id);
  evidence(typeof data.name === 'string' && data.name.trim());
  const columns = hasOwn(data, 'columns') ? data.columns : [];
  evidence(dense(columns) && columns.every((col): col is string => typeof col === 'string' && !!col.trim()));
  evidence(!hasOwn(data, 'isBasketball') || typeof data.isBasketball === 'boolean');
  const definitions = data.statDefinitions;
  evidence(!hasOwn(data, 'statDefinitions') || (dense(definitions) && definitions.every(def =>
    record(def) && ['id', 'label', 'acronym', 'scope', 'visibility'].every(key => !hasOwn(def, key) || typeof def[key] === 'string'))));
  return { id, name: data.name.trim(), baseType: optionalTrimmed(data.baseType), columns: columns.map(col => col.trim()) };
}

export function trackerOptions(options: TrackerInventoryOption[], sport: string | null): TrackerInventory {
  return {
    options: options.sort((a, b) => names.compare(a.name, b.name) || compareIds(a.id, b.id)),
    sport,
    capped: options.length >= trackerInventoryLimit
  };
}

function timestamp(value: unknown) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,9})?Z$/.exec(value);
  if (!match || match[0] !== value || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === match[1];
}

export function fields(value: unknown): value is Record<string, FirestoreValue> {
  return record(value) && !hasOwn(value, '__proto__') && Object.values(value).every(wireValue);
}

function wireValue(value: unknown): boolean {
  if (!record(value) || Object.keys(value).length !== 1) return false;
  const [[key, entry]] = Object.entries(value);
  switch (key) {
    case 'stringValue': case 'referenceValue': case 'bytesValue': return typeof entry === 'string';
    case 'booleanValue': return typeof entry === 'boolean';
    case 'integerValue': return typeof entry === 'string' && /^-?\d+$/.test(entry);
    case 'doubleValue': return typeof entry === 'number' ? Number.isFinite(entry) :
      entry === 'NaN' || entry === 'Infinity' || entry === '-Infinity';
    case 'nullValue': return entry === null || entry === 'NULL_VALUE';
    case 'timestampValue': return timestamp(entry);
    case 'geoPointValue': return record(entry) && Object.entries(entry).every(([axis, v]) =>
      typeof v === 'number' && Number.isFinite(v) && (axis === 'latitude' ? Math.abs(v) <= 90 : axis === 'longitude' && Math.abs(v) <= 180));
    case 'mapValue': return record(entry) && Object.keys(entry).every(k => k === 'fields') &&
      (!hasOwn(entry, 'fields') || fields(entry.fields));
    case 'arrayValue': return record(entry) && Object.keys(entry).every(k => k === 'values') &&
      (!hasOwn(entry, 'values') || (dense(entry.values) && entry.values.every(wireValue)));
    default: return false;
  }
}

export function trackerRestRow(raw: unknown, root: string, parent: string): TrackerInventoryRow {
  const prefix = root + parent + '/';
  evidence(record(raw) && typeof raw.name === 'string' && raw.name.startsWith(prefix) &&
    Object.keys(raw).every(k => ['name', 'fields', 'createTime', 'updateTime'].includes(k)) &&
    (!hasOwn(raw, 'createTime') || timestamp(raw.createTime)) &&
    (!hasOwn(raw, 'updateTime') || timestamp(raw.updateTime)) && fields(raw.fields));
  const id = raw.name.slice(prefix.length);
  evidence(trackerId(id));
  const path = parent + '/' + id;
  // The shared decoder maps unsupported wire values to null; don't let those
  // tags masquerade as valid nulls in the two nullable fields.
  for (const key of ['sport', 'baseType']) {
    const value = raw.fields[key];
    evidence(!hasOwn(raw.fields, key) || ('stringValue' in value || 'nullValue' in value));
  }
  return { path, id, data: decodeFirestoreFields(raw.fields) };
}

export function trackerRestPage(raw: unknown, remaining: number) {
  evidence(record(raw) && Object.keys(raw).every(k => k === 'documents' || k === 'nextPageToken'));
  const documents = hasOwn(raw, 'documents') ? raw.documents : [];
  const nextPageToken = raw.nextPageToken;
  evidence(dense(documents) && documents.length <= remaining);
  evidence(!hasOwn(raw, 'nextPageToken') ||
    (typeof nextPageToken === 'string' && !!nextPageToken && nextPageToken.trim() === nextPageToken));
  return { documents, nextPageToken: nextPageToken as string | undefined };
}
