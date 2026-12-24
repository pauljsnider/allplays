import { AppServiceError } from './appErrors';
import type { AuthUser } from './types';

// Access callers cache complete results. Retry the full read, including the
// profile, so one failed document never becomes a cached negative result.
export async function withParentAccessRetry<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    try {
      return await read();
    } catch (cause) {
      throw new AppServiceError('unknown', 'Unable to verify linked players. Please retry.', { cause });
    }
  }
}

// A private player can become unreadable after unlinking. If the fresh
// profile also omits that player, the sign-in snapshot proves nothing.
// Never turn a transient failure or a profile-backed denial into absence.
export function handleParentPlayerReadError(error: unknown, profileBacked: boolean): null {
  const code = (error as { code?: string })?.code;
  if (!profileBacked && (code === 'permission-denied' || code === 'firestore/permission-denied')) return null;
  throw error;
}

export function isActiveParentPlayer(player: unknown): boolean {
  if (!player || typeof player !== 'object' || Array.isArray(player)) return false;
  const record = player as Record<string, unknown>;
  return record.active !== false && record.archived !== true && (!record.status || record.status === 'active');
}

function compactScopeString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function mergeParentScopeStrings(userValues: unknown, profileValues: unknown): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  [userValues, profileValues].forEach((values) => {
    (Array.isArray(values) ? values : []).forEach((value) => {
      const normalized = compactScopeString(value);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        merged.push(normalized);
      }
    });
  });
  return merged;
}

export function mergeParentOfLinks(userLinks: unknown, profileLinks: unknown): Array<Record<string, unknown>> {
  const merged: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  [userLinks, profileLinks].forEach((links) => {
    (Array.isArray(links) ? links : []).forEach((link: any) => {
      const teamId = compactScopeString(link?.teamId);
      const playerId = compactScopeString(link?.playerId || link?.childId);
      if (!teamId || !playerId) return;
      const key = `${teamId}::${playerId}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(link);
    });
  });
  return merged;
}

export function parseParentPlayerKey(value: unknown): { teamId: string; playerId: string } | null {
  const raw = compactScopeString(value);
  const separatorIndex = raw.indexOf('::');
  if (separatorIndex <= 0 || separatorIndex >= raw.length - 2) return null;
  const teamId = compactScopeString(raw.slice(0, separatorIndex));
  const playerId = compactScopeString(raw.slice(separatorIndex + 2));
  return teamId && playerId ? { teamId, playerId } : null;
}

export function getParentLinkKey(link: unknown): string {
  const teamId = compactScopeString((link as any)?.teamId);
  const playerId = compactScopeString((link as any)?.playerId || (link as any)?.childId);
  return teamId && playerId ? `${teamId}::${playerId}` : '';
}

export function getParentScopeLinkKeys(scope: Record<string, unknown> | AuthUser | null | undefined): Set<string> {
  const keys = new Set<string>();
  (Array.isArray(scope?.parentOf) ? scope.parentOf : []).forEach((link) => {
    const key = getParentLinkKey(link);
    if (key) keys.add(key);
  });
  (Array.isArray(scope?.parentPlayerKeys) ? scope.parentPlayerKeys : []).forEach((value) => {
    const parsed = parseParentPlayerKey(value);
    if (parsed) keys.add(`${parsed.teamId}::${parsed.playerId}`);
  });
  return keys;
}

export function profileHasParentScope(profile: Record<string, unknown> | null | undefined): boolean {
  return Boolean(profile) && ['parentOf', 'parentTeamIds', 'parentPlayerKeys'].some((key) => Array.isArray(profile![key]));
}

export function playerListsParent(player: unknown, parentUid: string): boolean {
  if (!parentUid || !isActiveParentPlayer(player)) return false;
  const record = player as Record<string, unknown>;
  if (record.parentUserId === parentUid || record.guardianUserId === parentUid) return true;
  return Array.isArray(record.parents) && record.parents.some((parent) =>
    (parent?.userId || parent?.uid || parent?.parentUserId || parent?.accountUserId) === parentUid
  );
}

type MergeParentAccessOptions = {
  validatedSnapshotLinkKeys?: ReadonlySet<string>;
};

export function mergeParentAccessUser(
  user: AuthUser | null,
  profile: Record<string, unknown> | null | undefined,
  options: MergeParentAccessOptions = {}
): AuthUser | null {
  if (!user?.uid) return user;
  if (!profile) return user;
  const profileKeys = getParentScopeLinkKeys(profile);
  const profileLinks = getParentScopeLinkKeys({ parentOf: profile.parentOf });
  const confirmed = options.validatedSnapshotLinkKeys || new Set<string>();
  const allowed = (key: string) => profileKeys.has(key) || confirmed.has(key);
  // A player-specific key can outlive active team membership. Never promote
  // that key, or stale sign-in metadata for it, to household or team access.
  const userLinks = (Array.isArray(user.parentOf) ? user.parentOf : []).filter((link) => {
    const key = getParentLinkKey(link);
    return profileLinks.has(key) || confirmed.has(key);
  });
  const parentOf = mergeParentOfLinks(userLinks, profile.parentOf);
  const parentPlayerKeys = mergeParentScopeStrings(user.parentPlayerKeys, profile.parentPlayerKeys).filter(allowed);
  const restoredTeams = [...getParentScopeLinkKeys(user)]
    .filter((key) => confirmed.has(key) && !profileKeys.has(key))
    .map((key) => parseParentPlayerKey(key)?.teamId);
  const parentTeamIds = mergeParentScopeStrings(restoredTeams, profile.parentTeamIds);
  return {
    ...user,
    parentOf,
    parentTeamIds,
    parentPlayerKeys,
    coachOf: Array.isArray(profile.coachOf)
      ? mergeParentScopeStrings([], profile.coachOf)
      : mergeParentScopeStrings(user.coachOf, undefined)
  };
}
