import { resolveTrustedAvatarUrl } from './adapters/legacyAvatarUrl';
import { readParentPlayer, readParentProfile, readParentTeam } from './adapters/parentAccessDb';
import {
  createAccessCode,
  createAccountMergeRequest,
  generateAccessCode,
  getNotificationPreferencesForTeam,
  getParentTeams,
  getUserAccessCodes,
  getUserAccessCodesPage,
  getUserProfile,
  getUserTeamsWithAccess,
  isTeamActive,
  normalizeTeamNotificationPreferences,
  saveNotificationPreferencesForTeam,
  updateUserProfile,
  upsertNotificationDeviceToken
} from './adapters/legacyProfileDb';
import { CapacitorHttp } from '@capacitor/core';
import { firebaseAuth, getNativeAuthIdToken } from './authService';
import { createLogger } from './logger';
import { getPrimaryAppCheckHeaders } from './adapters/legacyFirebaseAppCheck';
import { isNativeRuntime } from './nativeRuntime';
import { getNativeRestDedupKey, loadDedupedNativeRestRequest, shouldDedupNativeRestRequest } from './nativeRestDedup';
import { captureHandledAppError, createAppTimer } from './telemetry';
import { getFriendInviteTargetError } from './friendInviteCapabilities';
import { raceFirstSuccessfulRead } from './adapters/legacyHedgedRead';
import {
  getParentLinkKey,
  getParentScopeLinkKeys,
  handleParentPlayerReadError,
  isActiveParentPlayer,
  mergeParentAccessUser,
  mergeParentOfLinks,
  mergeParentScopeStrings,
  parseParentPlayerKey,
  playerListsParent,
  withParentAccessRetry
} from './parentAccessScope';
import type { AuthUser } from './types';

export {
  acquireProfilePhoto,
  normalizeProfilePhoto,
  uploadProfilePhoto,
  type ProfilePhotoSource
} from './profilePhotoService';

const profileTimeoutMs = 8000;
const primaryDataTimeoutMs = 3000;
const restReadHedgeDelayMs = 750;
const nativeBatchTeamLookupSize = 10;
const logger = createLogger('profile-service');

function logProfileWarning(message: string, operation: string, error: unknown, context: Record<string, unknown> = {}) {
    logger.warn(message, {
        operation,
        fallback: 'rest',
        ...context,
        error
    });
    captureHandledAppError(`profile ${operation}`, error, {
        service: 'profile',
        operation,
        fallback: 'rest',
        ...toSafeProfileTelemetryContext(context)
    });
}

function toSafeProfileTelemetryContext(context: Record<string, unknown> = {}) {
    const { userId, teamId, ...safeContext } = context;
    return {
        ...safeContext,
        ...(userId ? { userIdPresent: true } : {}),
        ...(teamId ? { teamIdPresent: true } : {})
    };
}

export type ProfileDocument = {
  email?: string;
  fullName?: string;
  displayName?: string;
  phone?: string;
  photoUrl?: string | null;
  photoPath?: string | null;
  signInMethod?: string;
  hasPassword?: boolean;
  updatedAt?: unknown;
};

export type NotificationCategory =
  | 'liveChat'
  | 'mentions'
  | 'liveScore'
  | 'gameDay'
  | 'schedule'
  | 'rsvp'
  | 'fees'
  | 'practice'
  | 'access'
  | 'rideshare'
  | 'media'
  | 'awards'
  | 'officiating';

export type NotificationPreferences = Record<NotificationCategory, boolean>;

export type NotificationTeam = {
  id: string;
  name?: string;
};

export type AccessCodeRecord = {
  id: string;
  code: string;
  email?: string | null;
  phone?: string | null;
  type?: string | null;
  used?: boolean;
  createdAt?: unknown;
  usedAt?: unknown;
};

export type AccessCodePage = {
  codes: AccessCodeRecord[];
  nextCursor: unknown | null;
};

export type NotificationDeviceTokenInput = {
  token: string;
  platform?: string;
  userAgent?: string;
};

export function normalizeNotificationPreferences(preferences?: Partial<NotificationPreferences> | null): NotificationPreferences {
  return normalizeTeamNotificationPreferences(preferences) as NotificationPreferences;
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = profileTimeoutMs): Promise<T> {
  let timeoutId: number | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(new Error(`${label} timed out.`));
    }, timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) {
      window.clearTimeout(timeoutId);
    }
  });
}

function getProjectId() {
  const projectId = firebaseAuth.app?.options?.projectId;
  if (!projectId) {
    throw new Error('Firebase project ID is missing.');
  }
  return projectId;
}

function getFirestoreBaseUrl() {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(getProjectId())}/databases/(default)/documents`;
}

async function getNativeHeaders(requestUrl: string, forceRefresh = false) {
  const token = await getNativeAuthIdToken(forceRefresh);
  if (!token) {
    throw new Error('Native auth token is unavailable.');
  }

  return getPrimaryAppCheckHeaders({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  }, requestUrl);
}

async function nativeFirestoreRequest(path: string, init: RequestInit = {}) {
  const url = `${getFirestoreBaseUrl()}${path}`;
  const runRequest = async () => {
    const method = String(init.method || 'GET').toUpperCase();
    const isReadOnly = method === 'GET' || path.includes(':runQuery');
    const execute = async (forceRefresh: boolean) => withTimeout(fetch(url, {
      ...init,
      headers: {
        ...(await getNativeHeaders(url, forceRefresh)),
        ...(init.headers || {})
      }
    }), 'Firestore REST request');
    let response = await execute(!isReadOnly);
    if (response.status === 401) {
      response = await execute(true);
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.error?.message || `Firestore request failed (${response.status}).`) as Error & { status?: number };
      error.status = response.status;
      if (response.status === 403 && payload?.error?.status === 'PERMISSION_DENIED') {
        Object.assign(error, { code: 'permission-denied' });
      }
      throw error;
    }
    return payload;
  };
  return init.cache !== 'no-store' && shouldDedupNativeRestRequest(path, init)
    ? loadDedupedNativeRestRequest(getNativeRestDedupKey(url, init), runRequest)
    : runRequest();
}

function encodeFirestoreValue(value: any): Record<string, unknown> {
  if (value === null || value === undefined) {
    return { nullValue: 'NULL_VALUE' };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map((entry) => encodeFirestoreValue(entry)) } };
  }
  if (typeof value === 'object') {
    const fields = Object.keys(value).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
      acc[key] = encodeFirestoreValue(value[key]);
      return acc;
    }, {});
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function decodeFirestoreValue(value: any): any {
  if (!value || typeof value !== 'object') {
    return null;
  }
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue || 0);
  if ('doubleValue' in value) return Number(value.doubleValue || 0);
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue?.values || []).map((entry: any) => decodeFirestoreValue(entry));
  if ('mapValue' in value) return decodeFirestoreFields(value.mapValue?.fields || {});
  return null;
}

function decodeFirestoreFields(fields: Record<string, any> = {}) {
  return Object.keys(fields).reduce<Record<string, any>>((acc, key) => {
    acc[key] = decodeFirestoreValue(fields[key]);
    return acc;
  }, {});
}

function decodeFirestoreDocument(document: any) {
  if (!document?.name) {
    return null;
  }
  const id = String(document.name).split('/').pop() || '';
  return {
    id,
    ...decodeFirestoreFields(document.fields || {})
  };
}

async function nativeGetDocument(path: string) {
  try {
    return decodeFirestoreDocument(await nativeFirestoreRequest(`/${path}`));
  } catch (error: any) {
    const message = String(error?.message || '').toLowerCase();
    if (error?.status === 404 || message.includes('not_found') || message.includes('not found')) {
      return null;
    }
    throw error;
  }
}

async function nativePatchDocument(path: string, data: Record<string, unknown>) {
  const fields = Object.keys(data).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
    acc[key] = encodeFirestoreValue(data[key]);
    return acc;
  }, {});
  const params = new URLSearchParams();
  Object.keys(data).forEach((key) => params.append('updateMask.fieldPaths', key));
  const suffix = params.toString() ? `?${params.toString()}` : '';
  await nativeFirestoreRequest(`/${path}${suffix}`, {
    method: 'PATCH',
    body: JSON.stringify({ fields })
  });
}

async function nativeRunQuery(collectionId: string, fieldPath: string, op: 'EQUAL' | 'ARRAY_CONTAINS', value: string) {
  const payload = await nativeFirestoreRequest(':runQuery', {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op,
            value: encodeFirestoreValue(value)
          }
        }
      }
    })
  });

  return Array.isArray(payload)
    ? payload.map((entry) => decodeFirestoreDocument(entry.document)).filter(Boolean)
    : [];
}

export async function loadManagedTeamsFromNativeCallable(options: { includeChatMetadata?: boolean; timeoutMs?: number } = {}) {
  const timeoutMs = options.timeoutMs ?? profileTimeoutMs;
  const requestUrl = `https://us-central1-${getProjectId()}.cloudfunctions.net/listManagedTeams`;
  const execute = async (forceRefresh: boolean) => {
    const token = await getNativeAuthIdToken(forceRefresh);
    if (!token) throw new Error('Native auth token is unavailable.');
    return withTimeout(CapacitorHttp.post({
      url: requestUrl,
      headers: await getPrimaryAppCheckHeaders({
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      }, requestUrl) as Record<string, string>,
      data: { data: options.includeChatMetadata === true ? { includeChatMetadata: true } : {} },
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs
    }), 'Managed team load', timeoutMs);
  };
  let response = await execute(false);
  if (response.status === 401) {
    response = await execute(true);
  }
  const payload = response.data && typeof response.data === 'object' ? response.data : {};
  const result = payload?.result || payload?.data;
  if (response.status < 200 || response.status >= 300 || !Array.isArray(result?.items)) {
    const error = new Error(payload?.error?.message || 'Managed teams response is invalid.') as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return {
    teams: result.items.filter((team: any) => team && typeof team === 'object' && !Array.isArray(team)),
    isPartial: result.isPartial === true
  };
}

function getProfileParentTeamIds(profile: ProfileDocument) {
  return [...new Set((Array.isArray((profile as any).parentOf) ? (profile as any).parentOf : [])
    .map((link: any) => link?.teamId)
    .filter(Boolean))] as string[];
}

async function nativeLoadTeamsByIds(teamIds: string[]) {
  if (!teamIds.length) {
    return [];
  }

  const chunks = Array.from(
    { length: Math.ceil(teamIds.length / nativeBatchTeamLookupSize) },
    (_, index) => teamIds.slice(index * nativeBatchTeamLookupSize, (index + 1) * nativeBatchTeamLookupSize)
  );

  const results = [] as any[];
  for (const chunk of chunks) {
    const teams = await Promise.all(
      chunk.map((teamId) => nativeGetDocument(`teams/${encodeURIComponent(teamId)}`).catch(() => null))
    );
    results.push(...teams.filter(Boolean));
  }

  return results;
}

function filterActiveTeams(teams: any[]) {
  return teams.filter(isTeamActive);
}

async function nativeLoadProfileDocument(userId: string): Promise<ProfileDocument> {
  return (await nativeGetDocument(`users/${encodeURIComponent(userId)}`) || {}) as ProfileDocument;
}

async function nativeSaveProfileDocument(userId: string, profile: ProfileDocument) {
  await nativePatchDocument(`users/${encodeURIComponent(userId)}`, {
    ...profile,
    updatedAt: new Date()
  });
}

async function nativeLoadNotificationTeams(userId: string, _email?: string | null): Promise<NotificationTeam[]> {
  const profile = await nativeLoadProfileDocument(userId).catch(() => ({}));
  const [managedTeamResult, parentTeams] = await Promise.all([
    loadManagedTeamsFromNativeCallable(),
    nativeLoadTeamsByIds(getProfileParentTeamIds(profile))
  ]);
  if (managedTeamResult.isPartial) {
    throw new Error('Managed team discovery returned partial results.');
  }
  const map = new Map<string, NotificationTeam>();
  filterActiveTeams([...managedTeamResult.teams, ...parentTeams])
    .forEach((team: any) => {
    if (team?.id) {
      map.set(team.id, { id: team.id, name: team.name || team.id });
    }
  });
  return [...map.values()].sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
}

async function nativeLoadParentTeams(userId: string): Promise<NotificationTeam[]> {
  const profile = await nativeLoadProfileDocument(userId).catch(() => ({}));
  const parentTeams = await nativeLoadTeamsByIds(getProfileParentTeamIds(profile));

  return filterActiveTeams(parentTeams)
    .filter((team: any) => team?.id)
    .map((team: any) => ({ id: team.id, name: team.name || team.id }))
    .sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
}

async function nativeLoadNotificationPreferences(userId: string, teamId: string) {
  return normalizeNotificationPreferences(await nativeGetDocument(`users/${encodeURIComponent(userId)}/notificationPreferences/${encodeURIComponent(teamId)}`) as Partial<NotificationPreferences> | null);
}

async function nativeSaveNotificationPreferences(userId: string, teamId: string, preferences: NotificationPreferences) {
  const normalized = normalizeNotificationPreferences(preferences);
  await nativePatchDocument(`users/${encodeURIComponent(userId)}/notificationPreferences/${encodeURIComponent(teamId)}`, {
    ...normalized,
    updatedAt: new Date()
  });
  return normalized;
}

function getNotificationDeviceId(token: string) {
  const normalized = String(token || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (normalized) {
    return normalized.slice(0, 180);
  }
  return `device_${Date.now()}`;
}

function normalizeFriendInviteContact(value: unknown) {
  const normalized = String(value || '').trim();
  return normalized || null;
}

function uniquePublicProfileStrings(values: unknown[] = []) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

function buildNativeFriendInviteInviterProfile(profile: Record<string, any> = {}) {
  const parentOfTeamIds = Array.isArray(profile.parentOf)
    ? profile.parentOf.map((link: any) => link?.teamId)
    : [];
  const parentTeamIds = Array.isArray(profile.parentTeamIds)
    ? profile.parentTeamIds
    : [];
  return {
    displayName: normalizeFriendInviteContact(profile.displayName || profile.fullName || profile.name),
    fullName: normalizeFriendInviteContact(profile.fullName || profile.displayName || profile.name),
    photoUrl: resolveTrustedAvatarUrl(profile.photoUrl),
    discoveryTeamIds: uniquePublicProfileStrings([...parentOfTeamIds, ...parentTeamIds])
  };
}

async function nativeSaveNotificationDeviceToken(userId: string, input: NotificationDeviceTokenInput) {
  const token = String(input.token || '').trim();
  if (!token) {
    throw new Error('Missing device token.');
  }

  const deviceId = getNotificationDeviceId(token);
  await nativePatchDocument(`users/${encodeURIComponent(userId)}/notificationDevices/${encodeURIComponent(deviceId)}`, {
    token,
    platform: input.platform || 'web',
    userAgent: input.userAgent || '',
    updatedAt: new Date(),
    createdAt: new Date()
  });
  return deviceId;
}

async function nativeCreateAccessCode(userId: string, email: string, phone: string, code: string) {
  const inviterProfile = buildNativeFriendInviteInviterProfile(
    (await nativeGetDocument(`users/${encodeURIComponent(userId)}`).catch(() => null) as Record<string, any> | null) || {}
  );
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidateCode = String(attempt === 0 ? code : generateAccessCode()).trim().toUpperCase();
    const existing = await nativeGetDocument(`accessCodes/${encodeURIComponent(candidateCode)}`).catch(() => null) as Record<string, unknown> | null;
    if (existing?.generatedBy === userId && existing?.code === candidateCode && existing?.used !== true) {
      return candidateCode;
    }

    try {
      const now = new Date();
      await nativeFirestoreRequest(`/accessCodes/${encodeURIComponent(candidateCode)}?currentDocument.exists=false`, {
        method: 'PATCH',
        body: JSON.stringify({
          fields: {
            code: encodeFirestoreValue(candidateCode),
            type: encodeFirestoreValue('friend_invite'),
            generatedBy: encodeFirestoreValue(userId),
            email: encodeFirestoreValue(email || null),
            phone: encodeFirestoreValue(phone || null),
            inviterProfile: encodeFirestoreValue(inviterProfile),
            createdAt: encodeFirestoreValue(now),
            expiresAt: encodeFirestoreValue(new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)),
            used: encodeFirestoreValue(false),
            usedBy: encodeFirestoreValue(null),
            usedAt: encodeFirestoreValue(null)
          }
        })
      });
      return candidateCode;
    } catch (error: any) {
      if (error?.status !== 409 && error?.status !== 412) {
        throw error;
      }
    }
  }

  throw new Error('Could not generate a unique invite code. Please try again.');
}

async function nativeCreateAccountMergeRequest(userId: string, primaryEmail: string, secondaryEmail: string) {
  const payload = {
    requestedBy: userId,
    primaryEmail,
    secondaryEmail,
    status: 'pending_verification',
    createdAt: new Date(),
    updatedAt: new Date()
  };

  const response = await nativeFirestoreRequest(`/users/${encodeURIComponent(userId)}/accountMergeRequests`, {
    method: 'POST',
    body: JSON.stringify({
      fields: Object.keys(payload).reduce<Record<string, Record<string, unknown>>>((acc, key) => {
        acc[key] = encodeFirestoreValue((payload as Record<string, unknown>)[key]);
        return acc;
      }, {})
    })
  });

  return String(response?.name || '').split('/').pop() || '';
}

async function nativeLoadAccessCodes(userId: string): Promise<AccessCodeRecord[]> {
  const codes = await nativeRunQuery('accessCodes', 'generatedBy', 'EQUAL', userId) as AccessCodeRecord[];
  return codes.sort((a, b) => {
    const aDate = getMillis(a.createdAt);
    const bDate = getMillis(b.createdAt);
    return bDate - aDate;
  });
}

async function nativeLoadAccessCodesPage(userId: string, { cursor = null, pageSize = 10 }: { cursor?: unknown | null; pageSize?: number } = {}): Promise<AccessCodePage> {
  const codes = await nativeLoadAccessCodes(userId);
  const offset = typeof cursor === 'number' && Number.isFinite(cursor) ? Math.max(0, cursor) : 0;
  const nextCodes = codes.slice(offset, offset + pageSize);
  const nextOffset = offset + nextCodes.length;
  return {
    codes: nextCodes,
    nextCursor: nextOffset < codes.length ? nextOffset : null
  };
}

function getMillis(value: any) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  return 0;
}

export async function loadProfileDocument(userId: string, options: { verifyParentAccess?: boolean } = {}): Promise<ProfileDocument> {
  const timer = createAppTimer('profile document service load', {
    category: 'service_load',
    service: 'profile',
    operation: 'profile-load'
  });
  try {
    const result = await raceFirstSuccessfulRead({
      primary: () => options.verifyParentAccess ? readParentProfile(userId) : Promise.resolve(getUserProfile(userId)),
      fallback: () => options.verifyParentAccess ? nativeParentDocument(['users', userId]) : nativeLoadProfileDocument(userId),
      label: 'Profile load',
      fallbackDelayMs: restReadHedgeDelayMs,
      primaryTimeoutMs: primaryDataTimeoutMs
    });
    if (result.source === 'fallback') {
      const error = result.primaryError || new Error('Profile SDK read exceeded the REST hedge delay.');
      logProfileWarning('Falling back to REST profile load.', 'profile-load', error, { userId });
      timer.end({ path: 'rest_fallback', fallback: true, userIdPresent: Boolean(userId) });
    } else {
      timer.end({ path: 'sdk', userIdPresent: Boolean(userId) });
    }
    return result.value || {};
  } catch (error) {
    logProfileWarning('REST profile load failed.', 'profile-load', error, { userId });
    timer.end({ path: 'rest_fallback', fallback: true, userIdPresent: Boolean(userId), error });
    throw error;
  }
}

export async function saveProfileDocument(userId: string, profile: ProfileDocument) {
  const payload = Object.prototype.hasOwnProperty.call(profile, 'photoUrl')
    ? { ...profile, photoUrl: resolveTrustedAvatarUrl(profile.photoUrl) }
    : profile;
  // Reject before either writer runs so the caller can roll back the new upload.
  if (payload.photoPath && !payload.photoUrl) {
    throw new Error('Profile photo URL is invalid. Please try uploading again.');
  }
  try {
    await withTimeout(Promise.resolve(updateUserProfile(userId, payload)), 'Profile save', primaryDataTimeoutMs);
  } catch (error) {
    logProfileWarning('Falling back to REST profile save.', 'profile-save', error, { userId });
    await nativeSaveProfileDocument(userId, payload);
  }
}

// Authorization needs the exact server document, not a display projection
// that can treat malformed responses as absence or trust a stored id field.
async function nativeParentDocument(path: string[]): Promise<Record<string, unknown> | null> {
  if (path.some(part => !part || part === '.' || part === '..' || part.includes('/'))) {
    throw new Error('Invalid linked document path.');
  }
  try {
    const document = await nativeFirestoreRequest('/' + path.map(encodeURIComponent).join('/'), { cache: 'no-store' });
    const expected = `projects/${getProjectId()}/databases/(default)/documents/${path.join('/')}`;
    if (document?.name !== expected || !document.fields || typeof document.fields !== 'object' || Array.isArray(document.fields)) {
      throw new Error('Invalid parent access document.');
    }
    return { ...decodeFirestoreFields(document.fields), id: path[path.length - 1] };
  } catch (error) {
    if ((error as { status?: number })?.status === 404) return null;
    throw error;
  }
}

async function readParentDocument(path: string[], primary: () => Promise<Record<string, unknown> | null>) {
  if (!isNativeRuntime()) return primary();
  const result = await raceFirstSuccessfulRead({
    primary,
    fallback: () => nativeParentDocument(path),
    label: 'Parent access verification',
    fallbackDelayMs: restReadHedgeDelayMs,
    primaryTimeoutMs: primaryDataTimeoutMs
  });
  return result.value;
}

// No consumer of this API carries a completeness bit. Return a complete
// result or reject so an unreadable document cannot become cached absence.
export async function hydrateParentAccessUser(user: AuthUser | null): Promise<AuthUser | null> {
  if (!user?.uid) return user;
  return withParentAccessRetry(() => loadParentAccessUser(user));
}

async function loadParentAccessUser(user: AuthUser): Promise<AuthUser> {
  const profile = await loadProfileDocument(user.uid, { verifyParentAccess: true }) as Record<string, unknown>;
  const profileKeys = getParentScopeLinkKeys(profile);
  const canonicalKeys = getParentScopeLinkKeys({ parentPlayerKeys: profile.parentPlayerKeys });
  const teamIds = new Set(mergeParentScopeStrings([], profile.parentTeamIds));
  const links = new Map(mergeParentOfLinks(profile.parentOf, user.parentOf).map((link) => [getParentLinkKey(link), link]));
  const legacyLinks = getParentScopeLinkKeys({ parentOf: profile.parentOf });
  const candidates = [...new Set([...getParentScopeLinkKeys(user), ...profileKeys])].flatMap((key) => {
    const pair = parseParentPlayerKey(key);
    if (!pair) return [];
    // A bare canonical key may belong to an inactive historical player.
    if (profileKeys.has(key) && !legacyLinks.has(key) && !teamIds.has(pair.teamId)) return [];
    return [{ key, ...pair }];
  });
  const candidateTeams = new Set(candidates.map(({ teamId }) => teamId));
  const requested = [...new Set([...teamIds, ...candidateTeams])];
  if (requested.some((id) => id.includes('/')) || candidates.some(({ playerId }) => playerId.includes('/'))) {
    throw new Error('Invalid linked document path.');
  }
  const teams = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < requested.length; i += nativeBatchTeamLookupSize) {
    const ids = requested.slice(i, i + nativeBatchTeamLookupSize);
    const batch = await withTimeout(Promise.all(ids.map(id =>
      readParentDocument(['teams', id], () => readParentTeam(id))
    )), 'Parent team verification');
    batch.forEach((team, index) => {
      if (team && isTeamActive(team)) teams.set(ids[index], team);
    });
  }

  const validatedSnapshotLinkKeys = new Set<string>();
  const missing = new Set<string>();
  const parentOf: Array<Record<string, unknown>> = [];
  for (let i = 0; i < candidates.length; i += nativeBatchTeamLookupSize) {
    const batch = candidates.slice(i, i + nativeBatchTeamLookupSize);
    const players = await withTimeout(Promise.all(batch.map(({ teamId, playerId, key }) => {
      if (!teams.has(teamId)) return null;
      const onDenied = (error: unknown) => handleParentPlayerReadError(error, canonicalKeys.has(key));
      // A definitive SDK denial without a current canonical key needs no fallback.
      return readParentDocument(['teams', teamId, 'players', playerId], () =>
        readParentPlayer(teamId, playerId).catch(onDenied)
      ).catch(onDenied);
    })), 'Parent player verification');
    batch.forEach(({ teamId, playerId, key }, index) => {
      const team = teams.get(teamId);
      const player = players[index];
      if (!team || !player) {
        missing.add(key);
        return;
      }
      if (!isActiveParentPlayer(player)) return;
      if (!profileKeys.has(key)) {
        if (!playerListsParent(player, user.uid)) return;
        validatedSnapshotLinkKeys.add(key);
      }
      const child: Record<string, unknown> = { ...links.get(key), teamId, playerId };
      if (team.name) child.teamName = team.name;
      if (player.name) child.playerName = player.name;
      if (player.number != null) child.playerNumber = String(player.number);
      parentOf.push(child);
    });
  }
  const merged = mergeParentAccessUser(user, profile, { validatedSnapshotLinkKeys })!;
  const activeTeams = new Set(parentOf.map((link) => link.teamId));
  return {
    ...merged,
    parentOf,
    parentTeamIds: merged.parentTeamIds?.filter((id) => teams.has(id) && (!candidateTeams.has(id) || activeTeams.has(id))),
    parentPlayerKeys: merged.parentPlayerKeys?.filter((key) => !missing.has(key))
  };
}

export async function loadNotificationTeams(userId: string, email?: string | null): Promise<NotificationTeam[]> {
  let memberTeams: NotificationTeam[] = [];
  let parentTeams: NotificationTeam[] = [];

  try {
    [memberTeams, parentTeams] = await withTimeout(Promise.all([
      getUserTeamsWithAccess(userId, email || ''),
      getParentTeams(userId)
    ]), 'Notification team load', primaryDataTimeoutMs);
  } catch (error) {
    logProfileWarning('Falling back to REST notification team load.', 'notification-team-load', error, { userId });
    return nativeLoadNotificationTeams(userId, email);
  }

  const map = new Map<string, NotificationTeam>();
  [...memberTeams, ...parentTeams].forEach((team: NotificationTeam) => {
    if (team?.id) {
      map.set(team.id, team);
    }
  });

  return [...map.values()].sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
}

export async function loadParentTeams(userId: string): Promise<NotificationTeam[]> {
  try {
    const teams = await withTimeout(Promise.resolve(getParentTeams(userId)), 'Parent team load', primaryDataTimeoutMs);
    return (teams || []).filter((team: NotificationTeam | null | undefined) => Boolean(team?.id));
  } catch (error) {
    logProfileWarning('Falling back to REST parent team load.', 'parent-team-load', error, { userId });
    return nativeLoadParentTeams(userId);
  }
}

export async function loadNotificationPreferences(userId: string, teamId: string) {
  try {
    return normalizeNotificationPreferences(await withTimeout(
      Promise.resolve(getNotificationPreferencesForTeam(userId, teamId)),
      'Notification preference load',
      primaryDataTimeoutMs
    ));
  } catch (error) {
    logProfileWarning('Falling back to REST notification preference load.', 'notification-preference-load', error, { userId, teamId });
    return nativeLoadNotificationPreferences(userId, teamId);
  }
}

export async function saveNotificationPreferences(userId: string, teamId: string, preferences: NotificationPreferences) {
  try {
    return normalizeNotificationPreferences(await withTimeout(
      Promise.resolve(saveNotificationPreferencesForTeam(userId, teamId, preferences)),
      'Notification preference save',
      primaryDataTimeoutMs
    ));
  } catch (error) {
    logProfileWarning('Falling back to REST notification preference save.', 'notification-preference-save', error, { userId, teamId });
    return nativeSaveNotificationPreferences(userId, teamId, preferences);
  }
}

export async function saveNotificationDeviceToken(userId: string, input: NotificationDeviceTokenInput) {
  try {
    return await withTimeout(
      Promise.resolve(upsertNotificationDeviceToken(userId, input)),
      'Notification device save',
      primaryDataTimeoutMs
    );
  } catch (error) {
    logProfileWarning('Falling back to REST notification device save.', 'notification-device-save', error, { userId });
    return nativeSaveNotificationDeviceToken(userId, input);
  }
}

export async function createProfileAccessCode(userId: string, email: string, phone: string) {
  const normalizedEmail = String(email || '').trim();
  const normalizedPhone = String(phone || '').trim();
  const targetError = getFriendInviteTargetError(normalizedEmail, normalizedPhone);
  if (targetError) {
    throw new Error(targetError);
  }

  const code = generateAccessCode();
  try {
    const result = await withTimeout(Promise.resolve(createAccessCode(userId, normalizedEmail, normalizedPhone, code, { type: 'friend_invite' })), 'Invite code create', primaryDataTimeoutMs);
    return String(result?.code || code).trim().toUpperCase();
  } catch (error) {
    logProfileWarning('Falling back to REST invite code create.', 'invite-code-create', error, { userId });
    return nativeCreateAccessCode(userId, normalizedEmail, normalizedPhone, code);
  }
}

export async function requestAccountMerge(userId: string, primaryEmail: string, secondaryEmail: string) {
  const normalizedPrimaryEmail = String(primaryEmail || '').trim().toLowerCase();
  const normalizedSecondaryEmail = String(secondaryEmail || '').trim().toLowerCase();

  if (!normalizedPrimaryEmail || !normalizedSecondaryEmail) {
    throw new Error('Both account emails are required');
  }

  try {
    return await withTimeout(
      Promise.resolve(createAccountMergeRequest(userId, {
        primaryEmail: normalizedPrimaryEmail,
        secondaryEmail: normalizedSecondaryEmail
      })),
      'Account merge request',
      primaryDataTimeoutMs
    );
  } catch (error) {
    logProfileWarning('Falling back to REST account merge request.', 'account-merge-request', error, { userId });
    return nativeCreateAccountMergeRequest(userId, normalizedPrimaryEmail, normalizedSecondaryEmail);
  }
}

export async function loadProfileAccessCodes(userId: string): Promise<AccessCodeRecord[]> {
  try {
    return await withTimeout(getUserAccessCodes(userId) as Promise<AccessCodeRecord[]>, 'Invite history load', primaryDataTimeoutMs);
  } catch (error) {
    logProfileWarning('Falling back to REST invite history load.', 'invite-history-load', error, { userId });
    return nativeLoadAccessCodes(userId);
  }
}

export async function loadProfileAccessCodesPage(userId: string, { cursor = null, pageSize = 10 }: { cursor?: unknown | null; pageSize?: number } = {}): Promise<AccessCodePage> {
  try {
    const page = await withTimeout(
      Promise.resolve(getUserAccessCodesPage(userId, { cursor, pageSize })) as Promise<AccessCodePage>,
      'Invite history load',
      primaryDataTimeoutMs
    );

    return {
      codes: Array.isArray(page?.codes) ? page.codes : [],
      nextCursor: page?.nextCursor ?? null
    };
  } catch (error) {
    logProfileWarning('Falling back to REST invite history load.', 'invite-history-load', error, { userId });
    return nativeLoadAccessCodesPage(userId, { cursor, pageSize });
  }
}
