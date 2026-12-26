export const AUTH_SESSION_CACHE_KEY = 'allplays.auth.sessionSnapshot.v1';
export const AUTH_SESSION_CACHE_VERSION = 1;
export const AUTH_SESSION_CACHE_TTL_MS = 3 * 60 * 1000;
export const AUTH_SESSION_CACHE_FUTURE_SKEW_MS = 5 * 1000;

function resolveSessionStorage(explicitStorage) {
    if (explicitStorage !== undefined) return explicitStorage;
    try {
        if (typeof window !== 'undefined' && window?.sessionStorage) {
            return window.sessionStorage;
        }
    } catch (_error) {
        return null;
    }
    try {
        if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
            return globalThis.sessionStorage;
        }
    } catch (_error) {
        return null;
    }
    return null;
}

export function sanitizeStringArray(value) {
    if (!Array.isArray(value)) return undefined;
    return value.filter((item) => typeof item === 'string');
}

function sanitizeOptionalScalar(value) {
    if (value === null) return null;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    return undefined;
}

function sanitizeLinkEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const teamId = typeof entry.teamId === 'string' ? entry.teamId : '';
    const playerId = typeof entry.playerId === 'string' ? entry.playerId : '';
    if (!teamId && !playerId) return null;
    const sanitized = {};
    if (teamId) sanitized.teamId = teamId;
    if (playerId) sanitized.playerId = playerId;
    for (const key of ['teamName', 'playerName', 'playerNumber', 'playerPhotoUrl', 'relation']) {
        if (Object.prototype.hasOwnProperty.call(entry, key)) {
            const value = sanitizeOptionalScalar(entry[key]);
            if (value !== undefined) sanitized[key] = value;
        }
    }
    return sanitized;
}

export function sanitizeParentOf(value) {
    if (!Array.isArray(value)) return [];
    return value.map(sanitizeLinkEntry).filter(Boolean);
}

export function sanitizePlayerOf(value) {
    if (!Array.isArray(value)) return undefined;
    return value.map(sanitizeLinkEntry).filter(Boolean);
}

function uniqueSortedStrings(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((item) => typeof item === 'string'))].sort();
}

function canonicalizeLinks(links) {
    if (!Array.isArray(links)) return [];
    return links
        .map((entry) => {
            if (!entry || typeof entry !== 'object') return '';
            return JSON.stringify([
                typeof entry.teamId === 'string' ? entry.teamId : '',
                typeof entry.playerId === 'string' ? entry.playerId : '',
                entry.teamName ?? null,
                entry.playerName ?? null,
                entry.playerNumber ?? null,
                entry.playerPhotoUrl ?? null,
                entry.relation ?? null
            ]);
        })
        .filter(Boolean)
        .sort();
}

export function extractProfileAuthState(profile) {
    const source = profile && typeof profile === 'object' ? profile : {};
    const state = {
        isAdmin: source.isAdmin === true,
        parentOf: sanitizeParentOf(source.parentOf)
    };

    if (typeof source.email === 'string' && source.email) {
        state.profileEmail = source.email;
    }

    const parentTeamIds = sanitizeStringArray(source.parentTeamIds);
    if (parentTeamIds) state.parentTeamIds = parentTeamIds;

    const parentPlayerKeys = sanitizeStringArray(source.parentPlayerKeys);
    if (parentPlayerKeys) state.parentPlayerKeys = parentPlayerKeys;

    const profileCoachOf = sanitizeStringArray(source.coachOf);
    if (profileCoachOf) {
        state.profileCoachOf = profileCoachOf;
        state.coachOf = [...profileCoachOf];
    }

    const roles = sanitizeStringArray(source.roles);
    if (roles) state.roles = roles;

    const teamMediaUploadTeamIds = sanitizeStringArray(source.teamMediaUploadTeamIds);
    if (teamMediaUploadTeamIds) state.teamMediaUploadTeamIds = teamMediaUploadTeamIds;

    const mediaUploadTeamIds = sanitizeStringArray(source.mediaUploadTeamIds);
    if (mediaUploadTeamIds) state.mediaUploadTeamIds = mediaUploadTeamIds;

    const playerKeys = sanitizeStringArray(source.playerKeys);
    if (playerKeys) state.playerKeys = playerKeys;

    const playerOf = sanitizePlayerOf(source.playerOf);
    if (playerOf) state.playerOf = playerOf;

    return state;
}

export function buildAuthSessionSnapshot({ uid, profile, coachOf, cachedAt = Date.now() } = {}) {
    const normalizedUid = typeof uid === 'string' ? uid.trim() : '';
    if (!normalizedUid) return null;

    const extracted = extractProfileAuthState(profile);
    const mergedCoachOf = Array.isArray(coachOf)
        ? [...new Set(coachOf.filter((item) => typeof item === 'string' && item))]
        : (Array.isArray(extracted.coachOf) ? [...extracted.coachOf] : []);

    return {
        version: AUTH_SESSION_CACHE_VERSION,
        uid: normalizedUid,
        cachedAt: Number(cachedAt),
        complete: true,
        ...extracted,
        coachOf: mergedCoachOf
    };
}

export function clearAuthSessionSnapshot({ storage } = {}) {
    const targetStorage = resolveSessionStorage(storage);
    if (!targetStorage || typeof targetStorage.removeItem !== 'function') return;
    try {
        targetStorage.removeItem(AUTH_SESSION_CACHE_KEY);
    } catch (_error) {
        // Ignore storage errors (private browsing / restricted environments).
    }
}

export function writeAuthSessionSnapshot(snapshot, { storage } = {}) {
    if (
        !snapshot
        || snapshot.version !== AUTH_SESSION_CACHE_VERSION
        || snapshot.complete !== true
        || typeof snapshot.uid !== 'string'
        || !snapshot.uid.trim()
        || !Number.isFinite(snapshot.cachedAt)
    ) {
        return false;
    }

    const targetStorage = resolveSessionStorage(storage);
    if (!targetStorage || typeof targetStorage.setItem !== 'function') return false;

    try {
        targetStorage.setItem(AUTH_SESSION_CACHE_KEY, JSON.stringify(snapshot));
        return true;
    } catch (_error) {
        return false;
    }
}

export function readAuthSessionSnapshot(uid, { now = Date.now(), storage } = {}) {
    const normalizedUid = typeof uid === 'string' ? uid.trim() : '';
    const targetStorage = resolveSessionStorage(storage);
    if (!targetStorage || typeof targetStorage.getItem !== 'function') return null;

    let raw = null;
    try {
        raw = targetStorage.getItem(AUTH_SESSION_CACHE_KEY);
    } catch (_error) {
        return null;
    }
    if (!raw) return null;

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (_error) {
        clearAuthSessionSnapshot({ storage: targetStorage });
        return null;
    }

    const isValidShape = parsed
        && typeof parsed === 'object'
        && !Array.isArray(parsed)
        && parsed.version === AUTH_SESSION_CACHE_VERSION
        && parsed.complete === true
        && typeof parsed.uid === 'string'
        && parsed.uid.trim().length > 0
        && Number.isFinite(parsed.cachedAt);

    if (!isValidShape || !normalizedUid || parsed.uid !== normalizedUid) {
        clearAuthSessionSnapshot({ storage: targetStorage });
        return null;
    }

    const ageMs = now - parsed.cachedAt;
    if (ageMs >= AUTH_SESSION_CACHE_TTL_MS || ageMs < -AUTH_SESSION_CACHE_FUTURE_SKEW_MS) {
        clearAuthSessionSnapshot({ storage: targetStorage });
        return null;
    }

    const snapshot = {
        version: AUTH_SESSION_CACHE_VERSION,
        uid: parsed.uid,
        cachedAt: parsed.cachedAt,
        complete: true,
        isAdmin: parsed.isAdmin === true,
        parentOf: sanitizeParentOf(parsed.parentOf),
        coachOf: sanitizeStringArray(parsed.coachOf) || []
    };

    if (typeof parsed.profileEmail === 'string' && parsed.profileEmail) {
        snapshot.profileEmail = parsed.profileEmail;
    }
    const parentTeamIds = sanitizeStringArray(parsed.parentTeamIds);
    if (parentTeamIds) snapshot.parentTeamIds = parentTeamIds;

    const parentPlayerKeys = sanitizeStringArray(parsed.parentPlayerKeys);
    if (parentPlayerKeys) snapshot.parentPlayerKeys = parentPlayerKeys;

    const profileCoachOf = sanitizeStringArray(parsed.profileCoachOf);
    if (profileCoachOf) snapshot.profileCoachOf = profileCoachOf;

    const roles = sanitizeStringArray(parsed.roles);
    if (roles) snapshot.roles = roles;

    const teamMediaUploadTeamIds = sanitizeStringArray(parsed.teamMediaUploadTeamIds);
    if (teamMediaUploadTeamIds) snapshot.teamMediaUploadTeamIds = teamMediaUploadTeamIds;

    const mediaUploadTeamIds = sanitizeStringArray(parsed.mediaUploadTeamIds);
    if (mediaUploadTeamIds) snapshot.mediaUploadTeamIds = mediaUploadTeamIds;

    const playerKeys = sanitizeStringArray(parsed.playerKeys);
    if (playerKeys) snapshot.playerKeys = playerKeys;

    const playerOf = sanitizePlayerOf(parsed.playerOf);
    if (playerOf) snapshot.playerOf = playerOf;

    return snapshot;
}

export function applyHydratedAuthState(user, state, { fromSessionCache = false } = {}) {
    if (!user || !state || typeof state !== 'object') return user;

    if (typeof state.profileEmail === 'string' && state.profileEmail) {
        user.profileEmail = state.profileEmail;
    } else {
        delete user.profileEmail;
    }

    if (state.isAdmin === true) {
        user.isAdmin = true;
    } else {
        delete user.isAdmin;
    }

    user.parentOf = sanitizeParentOf(state.parentOf);

    const parentTeamIds = sanitizeStringArray(state.parentTeamIds);
    if (parentTeamIds) user.parentTeamIds = [...parentTeamIds];
    else delete user.parentTeamIds;

    const parentPlayerKeys = sanitizeStringArray(state.parentPlayerKeys);
    if (parentPlayerKeys) user.parentPlayerKeys = [...parentPlayerKeys];
    else delete user.parentPlayerKeys;

    const teamMediaUploadTeamIds = sanitizeStringArray(state.teamMediaUploadTeamIds);
    if (teamMediaUploadTeamIds) user.teamMediaUploadTeamIds = [...teamMediaUploadTeamIds];
    else delete user.teamMediaUploadTeamIds;

    const mediaUploadTeamIds = sanitizeStringArray(state.mediaUploadTeamIds);
    if (mediaUploadTeamIds) user.mediaUploadTeamIds = [...mediaUploadTeamIds];
    else delete user.mediaUploadTeamIds;

    const coachOf = sanitizeStringArray(state.coachOf);
    if (coachOf) user.coachOf = [...coachOf];
    else delete user.coachOf;

    const roles = sanitizeStringArray(state.roles);
    if (roles) user.roles = [...roles];
    else delete user.roles;

    const playerKeys = sanitizeStringArray(state.playerKeys);
    if (playerKeys) user.playerKeys = [...playerKeys];
    else delete user.playerKeys;

    const playerOf = sanitizePlayerOf(state.playerOf);
    if (playerOf) user.playerOf = playerOf.map((entry) => ({ ...entry }));
    else delete user.playerOf;

    user._authProfileHydrated = true;
    user._authFromSessionCache = fromSessionCache === true;

    return user;
}

export function getProfileStateFingerprint(state) {
    if (!state || typeof state !== 'object') return 'null';
    return JSON.stringify({
        profileEmail: typeof state.profileEmail === 'string' ? state.profileEmail : '',
        isAdmin: state.isAdmin === true,
        parentOf: canonicalizeLinks(state.parentOf),
        parentTeamIds: uniqueSortedStrings(state.parentTeamIds),
        parentPlayerKeys: uniqueSortedStrings(state.parentPlayerKeys),
        profileCoachOf: uniqueSortedStrings(state.profileCoachOf),
        roles: uniqueSortedStrings(state.roles),
        teamMediaUploadTeamIds: uniqueSortedStrings(state.teamMediaUploadTeamIds),
        mediaUploadTeamIds: uniqueSortedStrings(state.mediaUploadTeamIds),
        playerKeys: uniqueSortedStrings(state.playerKeys),
        playerOf: canonicalizeLinks(state.playerOf)
    });
}

export function getAuthStateFingerprint(user) {
    if (!user) return 'null';
    return JSON.stringify({
        uid: typeof user.uid === 'string' ? user.uid : '',
        email: typeof user.email === 'string' ? user.email : null,
        emailVerified: user.emailVerified === true,
        profileEmail: typeof user.profileEmail === 'string' ? user.profileEmail : '',
        isAdmin: user.isAdmin === true,
        parentOf: canonicalizeLinks(user.parentOf),
        parentTeamIds: uniqueSortedStrings(user.parentTeamIds),
        parentPlayerKeys: uniqueSortedStrings(user.parentPlayerKeys),
        coachOf: uniqueSortedStrings(user.coachOf),
        roles: uniqueSortedStrings(user.roles),
        teamMediaUploadTeamIds: uniqueSortedStrings(user.teamMediaUploadTeamIds),
        mediaUploadTeamIds: uniqueSortedStrings(user.mediaUploadTeamIds),
        playerKeys: uniqueSortedStrings(user.playerKeys),
        playerOf: canonicalizeLinks(user.playerOf)
    });
}
