import { rememberDraftNumbers, draftNumberPatch } from './drills-session.js?v=2';
import { orderTrackerWrite, trackerPatchKeys } from './tracker-write-order.js?v=2';
import { compareRosterPlayers } from './player-roster-order.js?v=1';
import { publicReportTerminalStatus } from './final-game-lock.js?v=1';
import { resolveSafeProfilePhotoWriteUrl } from './safe-image-url.js?v=1';
import { getLiveStatsEpoch, liveStatsMetadata, readLiveStatsForWrite } from './live-aggregate-stats.js?v=2';
import {
    db,
    auth,
    storage,
    collection,
    getDocs,
    getDoc,
    doc,
    addDoc,
    updateDoc,
    deleteDoc,
    setDoc,
    query,
    where,
    orderBy,
    Timestamp,
    increment,
    arrayUnion,
    arrayRemove,
    deleteField,
    limit,
    startAfter,
    getCountFromServer,
    onSnapshot,
    serverTimestamp,
    collectionGroup,
    documentId,
    writeBatch,
    runTransaction,
    functions,
    httpsCallable,
    ref,
    uploadBytes,
    getDownloadURL,
    deleteObject
} from './firebase.js?v=4433200';
import { getPrimaryAppCheckHeaders } from './firebase-app-check-rest.js?v=2';
import { imageStorage, ensureImageAuth, requireImageAuth } from './firebase-images.js?v=18';
import { uploadBytesResumable } from './vendor/firebase-storage.js';
import { buildDrillDiagramUploadPaths } from './drill-upload-paths.js?v=3';
import { buildChatAttachmentFallbackPath, buildGameClipFallbackPath, buildGameScopedStatSheetFallbackPath } from './fallback-media-paths.js?v=4';
import { createSecureUploadToken } from './secure-upload-token.js?v=1';
import {
    buildPlayerProfilePhotoPath,
    buildTeamProfilePhotoPath,
    buildUserProfilePhotoPath,
    validateProfilePhotoFile
} from './profile-photo-paths.js?v=3';
import { isAccessCodeExpired } from './access-code-utils.js?v=2';
import {
    buildParentMembershipRequestId,
    buildParentMembershipRequestUpdate,
    mergeApprovedParentMembershipRequests
} from './parent-membership-utils.js?v=3';
import { buildCoachOverrideRsvpDocId, shouldDeleteLegacyRsvpForOverride } from './rsvp-doc-ids.js';
import { computeEffectiveRsvpSummary } from './rsvp-summary.js?v=2';
import { assertTeamFeeRecipientLimit, normalizeTeamFeeRecipientRecords } from './team-fee-batch-limits.js?v=1';
import { buildGameDayRsvpBreakdown } from './game-day-rsvp-breakdown.js?v=3';
import {
    buildRsvpFallbackPlayerIdsByUser,
    extractDirectRsvpPlayerIds,
    extractPlayerIdsFromParentScope,
    uniqueNonEmptyIds
} from './rsvp-player-fallback.js?v=1';
import { isAvailabilityLocked, normalizeAvailabilityPreferences } from './availability-preferences.js?v=1';
import {
    collectOfficialLookupQueryTargets,
    collectOfficialLookupTargets,
    normalizeOfficialLinkEmail,
    normalizeOfficialLinkPhone
} from './admin-user-official-links.js?v=4';
import {
    ADMIN_OFFICIAL_ENRICHMENT_QUERY_CEILING,
    ADMIN_OFFICIAL_ENRICHMENT_USER_LIMIT,
    ADMIN_USER_SEARCH_CONTACT_LIMIT,
    ADMIN_USER_SEARCH_RESULT_LIMIT,
    ADMIN_USER_SEARCH_TEAM_LIMIT,
    buildAdminUserSearchStrategies,
    mergeBoundedAdminUserCandidates
} from './admin-search.js?v=8';
import { resolveAvailabilityCutoffEventDate } from './availability-cutoff-date.js?v=1';
import { normalizeFamilyShareCalendarUrls, normalizeFamilyShareChildren } from './family-share-utils.js?v=3';
import { normalizeChatAttachments } from './team-chat-media.js';
import {
    DEFAULT_TEAM_CONVERSATION_ID,
    buildConversationId,
    buildDefaultTeamConversation,
    isDefaultTeamConversation,
    isUserInConversation,
    normalizeConversationParticipantIds,
    normalizeConversationType
} from './team-chat-conversations.js?v=3';
import {
    shouldMirrorSharedGame,
    createSharedScheduleId,
    buildMirroredGamePayload,
    buildSharedScheduleSourceUpdate,
    buildSharedScheduleDetachUpdate,
    createFinalSchedulePairWriter
} from './shared-schedule-sync.js?v=7';
import { normalizeTeamNotificationPreferences } from './notification-preferences.js?v=1';
import { normalizeAdSpaceSponsors, normalizeLocalAttractionSponsors } from './local-attractions.js?v=2';
import { generateJoinCode, normalizeJoinCode } from './join-code.js?v=3';
import { buildRosterFieldDefinitionPayload } from './roster-profile-fields.js?v=2';
import { commitFamilyRsvpWrite } from './rsvp-family-write.js?v=1';
import {
    buildSharedGameSyntheticId,
    decodeSharedGameSyntheticId,
    isSharedGameSyntheticId,
    mergeGamesForTeam,
    projectSharedGameForTeam
} from './shared-games.js?v=2';
import {
    MAX_ATHLETE_PROFILE_CLIPS,
    MAX_ATHLETE_PROFILE_CLIP_TEXT_LENGTH,
    normalizeAthleteProfileClipUrl,
    normalizeAthleteProfileDraft,
    collectAthleteProfileMediaCleanupPaths,
    summarizeAthleteProfileCareer,
    collectAthleteGameClipsForPlayer
} from './athlete-profile-utils.js?v=9';
import { loadCompleteAthleteProfileSeasonStats } from './diamond-legacy-game-context.js?v=6';
import {
    DIAMOND_PLAYER_STAT_CATALOG,
    resolveDiamondPublicTeamStatDocument
} from './diamond-stat-presentation.js?v=7';
import {
    isTeamActive,
    filterTeamsByActive,
    shouldIncludeTeamInLiveOrUpcoming,
    shouldIncludeTeamInReplay
} from './team-visibility.js?v=2';
import {
    FRIEND_INVITE_TYPE,
    buildFriendInviteAccessCodeData
} from './friend-invite.js?v=2';
import { commitCertificateDefaults } from './certificates/persistence.js?v=12';

export async function normalizeParentScopeLinks(parentLinks = []) {
    // Dedupe first (no I/O) so every remaining link is fetched exactly once.
    const seenKeys = new Set();
    const uniqueEntries = [];
    for (const link of (Array.isArray(parentLinks) ? parentLinks : [])) {
        const teamId = String(link?.teamId || '').trim();
        const playerId = String(link?.playerId || '').trim();
        if (!teamId || !playerId) continue;

        const playerKey = `${teamId}::${playerId}`;
        if (seenKeys.has(playerKey)) continue;
        seenKeys.add(playerKey);
        uniqueEntries.push({ link, teamId, playerId, playerKey });
    }

    // Team reads gate whether a player read is needed at all, so fetch all
    // unique teams in parallel first, then only the players whose team is
    // still active — instead of resolving each link's team+player one at a
    // time, which serializes every parent's page load behind N round trips.
    const uniqueTeamIds = [...new Set(uniqueEntries.map((entry) => entry.teamId))];
    const teamResults = await Promise.all(
        uniqueTeamIds.map((teamId) => getTeam(teamId, { includeInactive: true }))
    );
    const teamById = new Map(uniqueTeamIds.map((teamId, index) => [teamId, teamResults[index] || null]));

    let staleLinkCount = 0;
    const activeEntries = [];
    uniqueEntries.forEach((entry) => {
        const team = teamById.get(entry.teamId);
        if (!team || !isTeamActive(team)) {
            staleLinkCount += 1;
            return;
        }
        activeEntries.push({ ...entry, team });
    });

    const playerSnaps = await Promise.all(
        activeEntries.map(async ({ teamId, playerId }) => {
            try {
                return await getDoc(doc(db, `teams/${teamId}/players`, playerId));
            } catch (error) {
                if (error?.code === 'permission-denied') {
                    console.warn('[parent-scope] Preserving legacy player link while roster permissions are being repaired:', error);
                    return { blockedByPermissions: true };
                }
                throw error;
            }
        })
    );

    const activeLinks = [];
    const accessLinks = [];
    let blockedLinkCount = 0;

    activeEntries.forEach(({ link, teamId, playerId, team }, index) => {
        const playerSnap = playerSnaps[index];

        if (playerSnap?.blockedByPermissions) {
            blockedLinkCount += 1;
            const normalizedLink = {
                ...link,
                teamId,
                playerId,
                teamName: team.name || link.teamName || '',
                playerName: link.playerName || '',
                playerNumber: link.playerNumber ?? '',
                playerPhotoUrl: link.playerPhotoUrl || null
            };
            activeLinks.push(normalizedLink);
            accessLinks.push(normalizedLink);
            return;
        }

        if (!playerSnap?.exists()) {
            staleLinkCount += 1;
            return;
        }

        const player = { id: playerSnap.id, ...playerSnap.data() };
        const normalizedLink = {
            ...link,
            teamId,
            playerId,
            teamName: team.name || link.teamName || '',
            playerName: player.name || link.playerName || '',
            playerNumber: player.number ?? link.playerNumber ?? '',
            playerPhotoUrl: player.photoUrl || link.playerPhotoUrl || null
        };

        if (player.active === false) {
            accessLinks.push(normalizedLink);
            return;
        }

        activeLinks.push(normalizedLink);
        accessLinks.push(normalizedLink);
    });

    return {
        activeLinks,
        parentTeamIds: [...new Set(activeLinks.map((link) => link.teamId))],
        parentPlayerKeys: [...new Set(accessLinks.map((link) => `${link.teamId}::${link.playerId}`))],
        blockedLinkCount,
        staleLinkCount
    };
}
import { normalizeStatTrackerConfig, splitPlayerStatsByVisibility } from './stat-leaderboards.js?v=11';
import { buildPublishedBracketView } from './bracket-management.js?v=1';
import { buildRolloverPlayerCopy, buildRolloverPrivateRosterFields } from './team-rollover.js?v=4';
import { isPublicTrackingItem, normalizeTrackingItem, normalizeTrackingStatus } from './player-tracking-summary.js?v=1';
import {
    buildRegistrationRosterDecision,
    buildRegistrationStatusUpdate,
    getRegistrationGuardianDrafts,
    getRegistrationPlayerDraft,
    matchesRegistrationReviewStatus,
    normalizeRegistrationStatus,
    summarizeRegistration
} from './registration-review.js?v=6';
import {
    assertVolunteerScreeningCleared,
    loadVolunteerScreeningTargetRegistrations
} from './volunteer-screening-access.js?v=2';
import { buildTournamentGroupOverrideKey, buildTournamentPoolOverrideKey, matchesTournamentStandingsGroup } from './tournament-standings.js?v=4';
import { buildBulkDeleteUpdates, buildMoveUpdates, buildReorderUpdates, isSafeTeamMediaUrl, isSupportedTeamMediaDocument, isSupportedTeamMediaImage, normalizeTeamMediaFolderDraft, normalizeTeamMediaVideoDraft, normalizeAlbumVisibility, sortByMediaOrder } from './team-media-utils.js?v=44341';
import { getApp } from './vendor/firebase-app.js';
import {
    computeOfficiatingCoverageStatus,
    updateOfficiatingSlotResponse,
    updateOfficiatingSlotResult
} from './officiating-utils.js?v=5';
import { buildOfficiatingNotificationRecord } from './officiating-notifications.js?v=3';
import {
    getTeamEmailAttachmentTotalBytes,
    normalizeTeamEmailAttachments
} from './team-email-attachments.js?v=14';
export {
    TEAM_EMAIL_ATTACHMENT_LIMIT_BYTES,
    assertTeamEmailAttachmentLimit,
    deleteTeamEmailAttachment,
    getTeamEmailAttachmentTotalBytes,
    getTeamEmailDraft,
    normalizeTeamEmailAttachments,
    uploadTeamEmailAttachment
} from './team-email-attachments.js?v=14';
// import { getAI, getGenerativeModel, GoogleAIBackend } from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-vertexai.js';
export { collection, getDocs, deleteDoc, query };
const limitQuery = limit;
const startAfterQuery = startAfter;
const DEFAULT_PUBLIC_TEAM_DISCOVERY_PAGE_SIZE = 24;
const MAX_PUBLIC_TEAM_ROSTER_COUNT = 200;
export const DEFAULT_CHAT_CONVERSATION_PAGE_SIZE = 25;
export const DEFAULT_TEAM_EMAIL_SAVED_PAGE_SIZE = 25;
const CHAT_REACTIONS = [
    { key: 'thumbs_up', emoji: '👍' },
    { key: 'heart', emoji: '❤️' },
    { key: 'joy', emoji: '😂' },
    { key: 'wow', emoji: '😮' },
    { key: 'sad', emoji: '😢' },
    { key: 'clap', emoji: '👏' }
];
const CHAT_REACTION_KEYS = new Set(CHAT_REACTIONS.map(r => r.key));

function normalizeDelimitedStrings(value) {
    const values = Array.isArray(value) ? value : String(value || '').split(',');
    return Array.from(new Set(values
        .map((item) => String(item || '').trim())
        .filter(Boolean)));
}

export function normalizeOfficialDraft(draft = {}) {
    const name = String(draft.name || '').trim();
    const email = String(draft.email || '').trim();
    const phone = String(draft.phone || '').trim();
    const roles = normalizeDelimitedStrings(draft.roles);
    const tags = normalizeDelimitedStrings(draft.tags);

    if (!name) {
        throw new Error('Official name is required');
    }
    if (!email && !phone) {
        throw new Error('Official email or phone is required');
    }
    if (roles.length === 0) {
        throw new Error('At least one officiating role is required');
    }

    return {
        name,
        email: email || null,
        emailLower: normalizeOfficialLinkEmail(email) || null,
        phone: phone || null,
        phoneDigits: normalizeOfficialLinkPhone(phone) || null,
        roles,
        tags
    };
}

function getTeamGameDocRef(teamId, gameId) {
    return doc(db, 'teams', teamId, 'games', gameId);
}

let finalSchedulePairWriter;

function getFinalSchedulePairWriter() {
    return finalSchedulePairWriter ??= createFinalSchedulePairWriter({
        currentUser: () => auth.currentUser,
        gameRef: getTeamGameDocRef,
        transact: (operation) => runTransaction(db, operation),
        Timestamp,
        deleteField
    });
}

export async function openFinalSchedulePair(teamId, gameId) {
    return getFinalSchedulePairWriter().openFinalSchedulePair(teamId, gameId);
}

export async function saveFinalSchedulePair(baseline, patch) {
    return getFinalSchedulePairWriter().saveFinalSchedulePair(baseline, patch);
}

function getTeamGameCollectionRef(teamId) {
    return collection(db, `teams/${teamId}/games`);
}

function getSharedGameDocRefFromId(gameId) {
    const sharedPath = decodeSharedGameSyntheticId(gameId);
    if (!sharedPath) return null;
    return doc(db, sharedPath);
}

function getGameDocRef(teamId, gameId) {
    return getSharedGameDocRefFromId(gameId) || getTeamGameDocRef(teamId, gameId);
}

function getGameSubcollectionRef(teamId, gameId, subcollectionName) {
    const baseRef = getGameDocRef(teamId, gameId);
    return collection(db, `${baseRef.path}/${subcollectionName}`);
}

function normalizeSharedGameSnapshot(docSnap) {
    return {
        id: docSnap.id,
        ...docSnap.data(),
        _sharedGamePath: docSnap.ref.path
    };
}

const GAME_INVENTORY_CACHE_ONLY_ERROR_CODE = 'allplays/game-inventory-cache-only';

function buildGameInventoryCacheOnlyError() {
    const error = new Error('Game inventory was loaded only from the local cache.');
    error.code = GAME_INVENTORY_CACHE_ONLY_ERROR_CODE;
    return error;
}

function isGameInventoryCacheOnlyError(error) {
    return error?.code === GAME_INVENTORY_CACHE_ONLY_ERROR_CODE;
}

function requireServerGameSnapshot(snapshot, required) {
    if (required && snapshot?.metadata?.fromCache === true) {
        throw buildGameInventoryCacheOnlyError();
    }
    return snapshot;
}

async function getSharedGamesForTeam(teamId, options = {}) {
    const sharedGamesRef = collectionGroup(db, 'sharedGames');
    const startDate = options?.startDate ?? null;
    const endDate = options?.endDate ?? null;
    const requireComplete = options?.requireComplete === true;
    const requireServerSnapshots = options?.requireServerSnapshots === true;
    const dateConstraints = [];
    if (startDate instanceof Date) dateConstraints.push(where('date', '>=', Timestamp.fromDate(startDate)));
    if (endDate instanceof Date) dateConstraints.push(where('date', '<=', Timestamp.fromDate(endDate)));
    const orderedDateConstraints = [...dateConstraints, orderBy('date')];
    const teamConstraints = [
        where('homeTeamId', '==', teamId),
        where('awayTeamId', '==', teamId)
    ];
    const queries = teamConstraints.flatMap((teamConstraint) => (
        dateConstraints.length > 0
            ? [
                query(sharedGamesRef, teamConstraint, ...orderedDateConstraints),
                query(sharedGamesRef, teamConstraint, where('date', '==', null))
            ]
            // Full-history reads intentionally use the team-only collection-group
            // indexes so legacy documents with no date field remain visible.
            : [query(sharedGamesRef, teamConstraint)]
    ));

    const snapshots = await Promise.allSettled(queries.map((q) => getDocs(q)));
    if (requireComplete) {
        const failedQuery = snapshots.find((result) => result.status === 'rejected');
        if (failedQuery) throw failedQuery.reason;
    }
    if (requireServerSnapshots && snapshots.some((result) => (
        result.status === 'fulfilled' && result.value?.metadata?.fromCache === true
    ))) {
        throw buildGameInventoryCacheOnlyError();
    }
    const sharedGamesByPath = new Map();

    snapshots.forEach((result) => {
        if (result.status !== 'fulfilled') return;
        result.value.docs.forEach((docSnap) => {
            sharedGamesByPath.set(docSnap.ref.path, normalizeSharedGameSnapshot(docSnap));
        });
    });

    return Array.from(sharedGamesByPath.values())
        .filter((game) => isGameWithinDateRange(game, startDate, endDate));
}

function daysAgoDate(days) {
    const safeDays = Number.isFinite(days) ? Math.max(1, days) : 7;
    return new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
}

function toDateKey(date) {
    return date.toISOString().slice(0, 10);
}

function mapSnapshot(snapshot) {
    return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

// Must match the finite server-side aggregate shard count. Query limits scale
// by this factor so the admin dashboard retains its pre-sharding logical range.
const TELEMETRY_AGGREGATE_SHARD_COUNT = 16;

export async function getTelemetryEvents({ days = 7, maxEvents = 1500 } = {}) {
    const startDate = Timestamp.fromDate(daysAgoDate(days));
    const safeLimit = Math.min(Math.max(Number(maxEvents) || 1500, 100), 5000);
    const q = query(
        collection(db, 'telemetryEvents'),
        where('createdAt', '>=', startDate),
        orderBy('createdAt', 'desc'),
        limitQuery(safeLimit)
    );
    return mapSnapshot(await getDocs(q));
}

export async function getTelemetryDaily({ days = 30 } = {}) {
    const startKey = toDateKey(daysAgoDate(days));
    const q = query(
        collection(db, 'telemetryDaily'),
        where('date', '>=', startKey),
        orderBy('date', 'desc'),
        limitQuery(Math.min(
            Math.max((days + 2) * TELEMETRY_AGGREGATE_SHARD_COUNT, 7),
            60 * TELEMETRY_AGGREGATE_SHARD_COUNT
        ))
    );
    return mapSnapshot(await getDocs(q));
}

export async function getTelemetryPageDaily({ days = 30, maxPages = 500 } = {}) {
    const startKey = toDateKey(daysAgoDate(days));
    const q = query(
        collection(db, 'telemetryPagesDaily'),
        where('date', '>=', startKey),
        orderBy('date', 'desc'),
        limitQuery(Math.min(
            Math.max((Number(maxPages) || 500) * TELEMETRY_AGGREGATE_SHARD_COUNT, 50),
            1000 * TELEMETRY_AGGREGATE_SHARD_COUNT
        ))
    );
    return mapSnapshot(await getDocs(q));
}

export async function getTelemetryRouteDaily({ days = 30, maxRoutes = 500 } = {}) {
    const startKey = toDateKey(daysAgoDate(days));
    const q = query(
        collection(db, 'telemetryRoutesDaily'),
        where('date', '>=', startKey),
        orderBy('date', 'desc'),
        limitQuery(Math.min(
            Math.max((Number(maxRoutes) || 500) * TELEMETRY_AGGREGATE_SHARD_COUNT, 50),
            1000 * TELEMETRY_AGGREGATE_SHARD_COUNT
        ))
    );
    return mapSnapshot(await getDocs(q));
}

export async function getTelemetryEventDaily({ days = 30, maxEvents = 500 } = {}) {
    const startKey = toDateKey(daysAgoDate(days));
    const q = query(
        collection(db, 'telemetryEventsDaily'),
        where('date', '>=', startKey),
        orderBy('date', 'desc'),
        limitQuery(Math.min(
            Math.max((Number(maxEvents) || 500) * TELEMETRY_AGGREGATE_SHARD_COUNT, 50),
            1000 * TELEMETRY_AGGREGATE_SHARD_COUNT
        ))
    );
    return mapSnapshot(await getDocs(q));
}

export async function getTelemetrySessions({ maxSessions = 200 } = {}) {
    const q = query(
        collection(db, 'telemetrySessions'),
        orderBy('updatedAt', 'desc'),
        limitQuery(Math.min(Math.max(Number(maxSessions) || 200, 50), 500))
    );
    return mapSnapshot(await getDocs(q));
}

async function getDownloadUrlOrDeleteUpload(storageRef) {
    try {
        return await getDownloadURL(storageRef);
    } catch (error) {
        await deleteObject(storageRef).catch(() => undefined);
        throw error;
    }
}

async function uploadStorageCandidateOrDelete(storageRef, file, metadata = {}) {
    try {
        return await uploadBytes(storageRef, file, metadata);
    } catch (error) {
        await deleteObject(storageRef).catch(() => undefined);
        throw error;
    }
}

export async function deleteLegacyImageUpload(path) {
    const normalizedPath = String(path || '').trim();
    if (!normalizedPath) return;
    if (normalizedPath.startsWith('profile-photos/')) {
        await deleteObject(ref(storage, normalizedPath));
        return;
    }
    if (!/^(team-photos|player-photos|user-photos)\//.test(normalizedPath)) {
        throw new Error('Invalid legacy image upload path.');
    }
    await ensureImageAuth();
    await deleteObject(ref(imageStorage, normalizedPath));
}

export async function uploadTeamPhoto(file, options = {}) {
    console.log('Starting photo upload...', {
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type
    });

    validateProfilePhotoFile(file);
    getRequiredSignedInUserId();
    const path = buildTeamProfilePhotoPath(options?.teamId, file.name);
    console.log('Upload path:', path);

    const storageRef = ref(storage, path);
    console.log('Storage reference created');

    const snapshot = await uploadStorageCandidateOrDelete(storageRef, file, {
        contentType: file.type || 'application/octet-stream'
    });
    console.log('Upload complete, getting download URL...');

    const downloadURL = await getDownloadUrlOrDeleteUpload(snapshot.ref);
    console.log('Download URL obtained:', downloadURL);

    return { url: downloadURL, path };
}

export async function uploadPlayerPhoto(file, options = {}) {
    console.log('Starting player photo upload...', {
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type
    });

    validateProfilePhotoFile(file);
    getRequiredSignedInUserId();
    const path = buildPlayerProfilePhotoPath(options?.teamId, options?.playerId, file.name);
    const storageRef = ref(storage, path);

    const snapshot = await uploadStorageCandidateOrDelete(storageRef, file, {
        contentType: file.type || 'application/octet-stream'
    });
    const downloadURL = await getDownloadUrlOrDeleteUpload(snapshot.ref);
    console.log('Player photo URL:', downloadURL);

    return { url: downloadURL, path };
}

export async function uploadUserPhoto(file, uid = '', options = {}) {
    console.log('Starting user photo upload...', {
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type
    });

    validateProfilePhotoFile(file);
    const userId = getRequiredSignedInUserId();
    if (uid && String(uid).trim() !== userId) {
        throw new Error('The signed-in account does not match this profile photo upload.');
    }
    const path = buildUserProfilePhotoPath(userId, file.name);
    const storageRef = ref(storage, path);

    const snapshot = await uploadStorageCandidateOrDelete(storageRef, file, {
        contentType: file.type || 'application/octet-stream'
    });
    const downloadURL = await getDownloadUrlOrDeleteUpload(snapshot.ref);

    return { url: downloadURL, path };
}

function getRequiredSignedInUserId() {
    const userId = auth.currentUser?.uid || null;
    if (!userId) {
        throw new Error('You must be signed in to upload team media.');
    }
    return userId;
}

async function canUseLegacyImageStorage(label) {
    try {
        await requireImageAuth();
        return true;
    } catch (error) {
        console.warn(`Image authentication unavailable for ${label}; using main storage:`, error?.message || error);
        return false;
    }
}

async function withDeadline(operation, timeoutMs, message) {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
    });
    try {
        return await Promise.race([operation, timeoutPromise]);
    } finally {
        clearTimeout(timeoutId);
    }
}

const CHAT_MEDIA_UPLOAD_TIMEOUT_MS = 25000;

async function withChatMediaTimeout(operation) {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
            reject(new Error('Chat media upload timed out. Check your connection and try again.'));
        }, CHAT_MEDIA_UPLOAD_TIMEOUT_MS);
    });

    try {
        return await Promise.race([operation, timeoutPromise]);
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function uploadChatImage(teamId, file, { conversationId = DEFAULT_TEAM_CONVERSATION_ID } = {}) {
    const ts = Date.now();
    const userId = getRequiredSignedInUserId();
    const path = buildChatAttachmentFallbackPath(teamId, conversationId, userId, file.name, ts);
    const storageRef = ref(storage, path);
    if (storage && typeof storage === 'object') {
        storage.maxUploadRetryTime = CHAT_MEDIA_UPLOAD_TIMEOUT_MS;
        storage.maxOperationRetryTime = CHAT_MEDIA_UPLOAD_TIMEOUT_MS;
    }
    let snapshot;
    try {
        snapshot = await withChatMediaTimeout(uploadBytes(storageRef, file, {
            contentType: file.type || 'application/octet-stream'
        }));
    } catch (error) {
        await withChatMediaTimeout(deleteObject(storageRef)).catch(() => undefined);
        throw error;
    }
    let url;
    try {
        url = await withChatMediaTimeout(getDownloadURL(snapshot.ref));
    } catch (error) {
        try {
            await withChatMediaTimeout(deleteObject(snapshot.ref));
        } catch (cleanupError) {
            console.warn('Failed to clean up chat media after URL lookup failure:', cleanupError);
        }
        throw error;
    }
    return {
        url,
        path,
        name: file.name || null,
        type: file.type || null,
        size: Number.isFinite(file.size) ? file.size : null,
        thumbnailUrl: null
    };
}

export async function deleteUploadedMediaObjects(attachments = []) {
    const deletions = attachments
        .filter((attachment) => attachment?.path)
        .map(async (attachment) => {
            const usesImageStorage = attachment.storage === 'image'
                || (attachment.storage !== 'primary' && (
                    attachment.path.startsWith('team-photos/')
                    || attachment.path.startsWith('team-videos/')
                    || attachment.path.startsWith('drill-diagrams/')
                    || attachment.path.startsWith('player-photos/')
                    || attachment.path.startsWith('user-photos/')
                ));
            const storageRef = ref(usesImageStorage ? imageStorage : storage, attachment.path);
            await deleteObject(storageRef);
        });

    const results = await Promise.allSettled(deletions);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) {
        throw failure.reason;
    }
}

export async function deleteUploadedChatAttachments(attachments = []) {
    return deleteUploadedMediaObjects(attachments);
}

export async function uploadGameClip(teamId, gameId, file) {
    const ts = Date.now();
    const nonce = createSecureUploadToken();
    const userId = getRequiredSignedInUserId();
    const safeName = String(file.name || 'clip').replace(/[^\w.\-]+/g, '_');
    const clipPath = `team-videos/${ts}_${nonce}_game-clip_${teamId}_${gameId}_${safeName}`;

    if (await canUseLegacyImageStorage('game clip upload')) {
        try {
            const storageRef = ref(imageStorage, clipPath);
            const snapshot = await uploadStorageCandidateOrDelete(storageRef, file);
            const url = await getDownloadUrlOrDeleteUpload(snapshot.ref);
            return {
                url,
                path: clipPath,
                storage: 'image',
                name: file.name || null,
                type: file.type || null,
                size: Number.isFinite(file.size) ? file.size : null,
                source: 'upload'
            };
        } catch (error) {
            const code = error?.code || '';
            if (code !== 'storage/unauthorized' && code !== 'storage/unauthenticated') throw error;
            console.warn('Image storage denied game clip upload, falling back to main storage:', error?.message || error);
        }
    }

    const fallbackPath = buildGameClipFallbackPath(teamId, gameId, userId, file.name, ts, nonce);
    const fallbackRef = ref(storage, fallbackPath);
    const fallbackSnapshot = await uploadStorageCandidateOrDelete(fallbackRef, file);
    const fallbackUrl = await getDownloadUrlOrDeleteUpload(fallbackSnapshot.ref);
    return {
        url: fallbackUrl,
        path: fallbackPath,
        storage: 'primary',
        name: file.name || null,
        type: file.type || null,
        size: Number.isFinite(file.size) ? file.size : null,
        source: 'upload'
    };
}

const STAT_SHEET_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export function validateStatSheetPhotoUpload(teamId, gameId, file) {
    if (typeof teamId !== 'string' || !teamId.trim()) {
        throw new Error('Team-scoped stat sheet upload requires a team.');
    }
    if (typeof gameId !== 'string' || !gameId.trim()) {
        throw new Error('Game-scoped stat sheet upload requires a game.');
    }
    if (!file || typeof file !== 'object') {
        throw new Error('Stat sheet upload requires a file.');
    }
    if (typeof file.type !== 'string' || !/^image\/.+/i.test(file.type.trim())) {
        throw new Error('Stat sheet upload requires an image file.');
    }
    if (typeof file.size !== 'number' || !Number.isFinite(file.size) || file.size <= 0) {
        throw new Error('Stat sheet upload requires a non-empty file.');
    }
    if (file.size > STAT_SHEET_MAX_UPLOAD_BYTES) {
        throw new Error('Stat sheet upload cannot exceed 20 MB.');
    }
}

export async function uploadStatSheetPhoto(teamId, gameId, file, options = {}) {
    validateStatSheetPhotoUpload(teamId, gameId, file);
    console.log('Starting stat sheet upload...', {
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type
    });

    const userId = getRequiredSignedInUserId();
    const ts = Date.now();
    const nonce = createSecureUploadToken();
    const path = buildGameScopedStatSheetFallbackPath(teamId, gameId, userId, file.name, ts, nonce);
    const storageRef = ref(storage, path);
    const snapshot = await uploadStorageCandidateOrDelete(storageRef, file);
    const downloadURL = await getDownloadUrlOrDeleteUpload(snapshot.ref);
    console.log('Stat sheet URL (main storage):', downloadURL);
    return options?.returnUpload === true
        ? { url: downloadURL, path, storage: 'primary' }
        : downloadURL;
}

import { resolveZip } from './utils.js?v=443436'; // Import resolveZip

function normalizePublicTeamSearchValue(value, { uppercase = false } = {}) {
    const normalized = String(value || '').trim();
    return uppercase ? normalized.toUpperCase() : normalized.toLowerCase();
}

function toTitleCase(value) {
    return String(value || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase())
        .join(' ');
}

function buildPublicTeamSearchFields(teamData = {}) {
    const searchFields = {};

    if (Object.prototype.hasOwnProperty.call(teamData, 'name')) {
        searchFields.publicSearchName = normalizePublicTeamSearchValue(teamData.name);
    }

    if (Object.prototype.hasOwnProperty.call(teamData, 'city')) {
        searchFields.publicSearchCity = normalizePublicTeamSearchValue(teamData.city);
    }

    if (Object.prototype.hasOwnProperty.call(teamData, 'state')) {
        searchFields.publicSearchState = normalizePublicTeamSearchValue(teamData.state, { uppercase: true });
    }

    if (Object.prototype.hasOwnProperty.call(teamData, 'zip')) {
        searchFields.publicSearchZip = String(teamData.zip || '').trim();
    }

    if (Object.prototype.hasOwnProperty.call(searchFields, 'publicSearchCity') || Object.prototype.hasOwnProperty.call(searchFields, 'publicSearchState')) {
        const city = Object.prototype.hasOwnProperty.call(searchFields, 'publicSearchCity')
            ? searchFields.publicSearchCity
            : normalizePublicTeamSearchValue(teamData.city);
        const state = Object.prototype.hasOwnProperty.call(searchFields, 'publicSearchState')
            ? searchFields.publicSearchState
            : normalizePublicTeamSearchValue(teamData.state, { uppercase: true });
        searchFields.publicSearchCityState = city && state ? `${city}, ${state.toLowerCase()}` : '';
    }

    return searchFields;
}

function normalizePublicTeamSearchInput(value) {
    return String(value || '').trim();
}

function buildPublicTeamSearchDescriptor(searchText = '') {
    const trimmed = normalizePublicTeamSearchInput(searchText);
    if (!trimmed) return null;

    if (/^\d{1,5}$/.test(trimmed)) {
        return {
            type: 'zip',
            normalized: trimmed
        };
    }

    if (/^[A-Za-z]{2}$/.test(trimmed) && !trimmed.includes(',')) {
        return {
            type: 'state',
            normalized: trimmed.toLowerCase(),
            state: trimmed.toUpperCase()
        };
    }

    return {
        type: 'location',
        normalized: trimmed.toLowerCase()
    };
}

function buildPublicTeamSearchStrategies(searchText = '') {
    const descriptor = buildPublicTeamSearchDescriptor(searchText);
    const rawTrimmed = normalizePublicTeamSearchInput(searchText);
    const trimmed = descriptor?.normalized || rawTrimmed;
    if (!descriptor) return [];

    const strategies = [];
    const normalizedName = normalizePublicTeamSearchValue(rawTrimmed);
    const legacyNameSearch = toTitleCase(rawTrimmed);
    if (normalizedName) {
        strategies.push(
            { field: 'publicSearchName', start: normalizedName, end: `${normalizedName}\uf8ff` },
            { field: 'name', start: legacyNameSearch, end: `${legacyNameSearch}\uf8ff` }
        );
    }

    if (descriptor.type === 'zip') {
        strategies.push(
            { field: 'publicSearchZip', start: trimmed, end: `${trimmed}\uf8ff` },
            { field: 'zip', start: trimmed, end: `${trimmed}\uf8ff` }
        );
        return strategies;
    }

    const [rawCityPart, rawStatePart = ''] = trimmed.split(',').map((part) => part.trim()).filter((part, index, parts) => index === 0 || part || parts.length > 1);

    if (descriptor.type === 'state') {
        const normalizedState = descriptor.state;
        strategies.push(
            { field: 'publicSearchState', start: normalizedState, end: `${normalizedState}\uf8ff` },
            { field: 'state', start: normalizedState, end: `${normalizedState}\uf8ff` }
        );
        return strategies;
    }

    const citySearch = normalizePublicTeamSearchValue(rawCityPart || trimmed);
    const legacyCitySearch = toTitleCase(rawCityPart || trimmed);
    const normalizedState = rawStatePart ? rawStatePart.toUpperCase() : '';
    const filterByState = normalizedState
        ? (team) => String(team.publicSearchState || team.state || '').trim().toUpperCase().startsWith(normalizedState)
        : null;

    strategies.push(
        { field: 'publicSearchCity', start: citySearch, end: `${citySearch}\uf8ff`, filter: filterByState },
        { field: 'city', start: legacyCitySearch, end: `${legacyCitySearch}\uf8ff`, filter: filterByState }
    );

    return strategies;
}

function sortTeamsByName(teams = []) {
    return [...teams].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

function buildPublicTeamSearchPageCursor(searchText, strategyCursors = [], bufferedTeams = []) {
    if (!bufferedTeams.length && !strategyCursors.some(Boolean)) {
        return null;
    }

    return {
        kind: 'public-team-search',
        searchText,
        strategyCursors,
        bufferedTeams
    };
}

function readPublicTeamSearchPageCursor(cursor, searchText, strategyCount) {
    if (!cursor || typeof cursor !== 'object' || cursor.kind !== 'public-team-search') {
        return {
            strategyCursors: Array.from({ length: strategyCount }, () => null),
            bufferedTeams: []
        };
    }

    if (normalizePublicTeamSearchInput(cursor.searchText || '') !== searchText) {
        return {
            strategyCursors: Array.from({ length: strategyCount }, () => null),
            bufferedTeams: []
        };
    }

    return {
        strategyCursors: Array.from({ length: strategyCount }, (_, index) => cursor.strategyCursors?.[index] || null),
        bufferedTeams: Array.isArray(cursor.bufferedTeams) ? cursor.bufferedTeams : []
    };
}

export async function discoverPublicTeams(options = {}) {
    const rawPageSize = Number(options.pageSize);
    const pageSize = Number.isFinite(rawPageSize)
        ? Math.min(Math.max(Math.floor(rawPageSize), 1), 100)
        : DEFAULT_PUBLIC_TEAM_DISCOVERY_PAGE_SIZE;
    const searchText = normalizePublicTeamSearchInput(options.searchText || options.locationFilter || '');
    const callable = httpsCallable(functions, 'listPublicTeams');
    const response = await callable({
        searchText,
        pageSize,
        cursor: typeof options.cursor === 'string' ? options.cursor : null
    });
    return {
        teams: filterTeamsByActive(Array.isArray(response?.data?.items) ? response.data.items : [], false),
        nextCursor: typeof response?.data?.nextCursor === 'string' ? response.data.nextCursor : null
    };
}

async function getAllPublicTeamProjections() {
    const teams = [];
    let cursor = null;
    do {
        const page = await discoverPublicTeams({ pageSize: 100, cursor });
        teams.push(...page.teams);
        cursor = page.nextCursor;
    } while (cursor);
    return teams;
}

export async function getPublicTeamRosterCount(teamId) {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) {
        throw new Error('Team is required to count the public roster.');
    }

    // Aggregations return only a count, not public roster documents. Keep the
    // query capped as well so browse pages cannot introduce an unbounded scan.
    const rosterQuery = query(
        collection(db, `teams/${normalizedTeamId}/players`),
        limitQuery(MAX_PUBLIC_TEAM_ROSTER_COUNT + 1)
    );
    const snapshot = await getCountFromServer(rosterQuery);
    const count = Math.max(0, Number(snapshot.data().count) || 0);

    return {
        count: Math.min(count, MAX_PUBLIC_TEAM_ROSTER_COUNT),
        isCapped: count > MAX_PUBLIC_TEAM_ROSTER_COUNT
    };
}

// Teams
// Legacy callers still require complete authorized collections. Page internally
// so every request satisfies the global-admin list rule without truncating data.
const COMPLETE_COLLECTION_PAGE_SIZE = 100;

async function getAllOrderedCollectionDocuments(collectionRef, fieldName) {
    const documents = [];
    let cursor = null;

    do {
        const constraints = [orderBy(fieldName)];
        if (cursor) {
            constraints.push(startAfterQuery(cursor));
        }
        constraints.push(limitQuery(COMPLETE_COLLECTION_PAGE_SIZE));

        const snapshot = await getDocs(query(collectionRef, ...constraints));
        documents.push(...snapshot.docs);
        cursor = snapshot.docs.length === COMPLETE_COLLECTION_PAGE_SIZE
            ? snapshot.docs[snapshot.docs.length - 1]
            : null;
    } while (cursor);

    return documents;
}

export async function getTeams(options = {}) {
    const includeInactive = !!options.includeInactive;
    const publicOnly = options.publicOnly === true;
    const includePrivate = options.includePrivate === true || includeInactive;
    const locationFilter = String(options.locationFilter || '').trim().toLowerCase();

    const teamsRef = collection(db, "teams");
    let teams = [];
    if (includePrivate) {
        teams = (await getAllOrderedCollectionDocuments(teamsRef, "name"))
            .map(doc => ({ id: doc.id, ...doc.data() }));
    } else if (publicOnly) {
        teams = await getAllPublicTeamProjections();
    } else {
        const currentUser = auth.currentUser;
        const currentUserEmail = String(currentUser?.email || '').trim().toLowerCase();
        const [publicTeams, ...teamSnapshots] = await Promise.all([
            getAllPublicTeamProjections(),
            currentUser?.uid
                ? getDocs(query(teamsRef, where("ownerId", "==", currentUser.uid)))
                : Promise.resolve({ docs: [] }),
            currentUserEmail
                ? getDocs(query(teamsRef, where("adminEmails", "array-contains", currentUserEmail)))
                    .catch((error) => {
                        console.warn('Unable to load teams granted through admin email; continuing with public and owned teams.', error);
                        return { docs: [] };
                    })
                : Promise.resolve({ docs: [] })
        ]);
        const teamsById = new Map(publicTeams.map((team) => [team.id, team]));
        teamSnapshots.forEach((snapshot) => {
            snapshot.docs.forEach(doc => teamsById.set(doc.id, { id: doc.id, ...doc.data() }));
        });
        teams = Array.from(teamsById.values()).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    }

    // Apply location filter if provided
    if (locationFilter) {
        const filteredTeams = [];
        const zipToLocationCache = new Map(); // Local cache for this function call

        for (const team of teams) {
            if (team.zip) {
                let resolvedLocation = zipToLocationCache.get(team.zip);
                if (resolvedLocation === undefined) {
                    resolvedLocation = await resolveZip(team.zip);
                    zipToLocationCache.set(team.zip, resolvedLocation);
                }

                const teamLocation = resolvedLocation ? String(resolvedLocation).toLowerCase() : '';

                // Match zip code directly or resolved city/state
                if (team.zip.toLowerCase().includes(locationFilter) || teamLocation.includes(locationFilter)) {
                    filteredTeams.push(team);
                }
            } else if (team.city && team.state) {
                const teamCityState = `${team.city.toLowerCase()}, ${team.state.toLowerCase()}`;
                if (teamCityState.includes(locationFilter)) {
                    filteredTeams.push(team);
                }
            }
        }
        teams = filteredTeams;
    }

    return filterTeamsByActive(teams, includeInactive);
}

function isPublicProjectionTransportFallbackError(error) {
    const code = String(error?.code || '').toLowerCase();
    return (
        code === 'functions/internal'
        || code === 'internal'
        || code === 'functions/unavailable'
        || code === 'unavailable'
        || code === 'functions/unknown'
        || code === 'unknown'
        || code === 'functions/deadline-exceeded'
        || code === 'deadline-exceeded'
    );
}

// Evidence belongs to this returned snapshot, not the document data or a fallback.
function notifyCanonicalRead(onCanonicalRead, snapshot, expectedPath) {
    if (typeof onCanonicalRead !== 'function') return;
    try {
        const path = snapshot.ref?.path;
        if (!path || path !== expectedPath) return;
        onCanonicalRead({
            path,
            metadata: {
                fromCache: snapshot.metadata?.fromCache,
                hasPendingWrites: snapshot.metadata?.hasPendingWrites
            }
        });
    } catch {
        // An observer cannot change the result or trigger the read's error handling.
    }
}

export async function getTeam(teamId, options = {}) {
    const includeInactive = !!options.includeInactive;
    const onCanonicalRead = options.onCanonicalRead;
    const readPublicProfile = async () => {
        const callable = httpsCallable(functions, 'getPublicTeamProfile');
        try {
            const response = await callable({ teamId });
            const team = response?.data?.item || null;
            if (!team || (!includeInactive && !isTeamActive(team))) return null;
            return team;
        } catch (projectionError) {
            if (projectionError?.code === 'functions/not-found' || projectionError?.code === 'not-found') {
                return null;
            }
            throw projectionError;
        }
    };
    let preferredProjectionError = null;
    if (options?.preferPublicProjection === true) {
        try {
            return await readPublicProfile();
        } catch (projectionError) {
            if (!isPublicProjectionTransportFallbackError(projectionError)) {
                throw projectionError;
            }
            preferredProjectionError = projectionError;
        }
    }
    const docRef = doc(db, "teams", teamId);
    try {
        const docSnap = await getDoc(docRef);
        if (!docSnap.exists()) return null;
        const team = { id: docSnap.id, ...docSnap.data() };
        if (!includeInactive && !isTeamActive(team)) return null;
        notifyCanonicalRead(onCanonicalRead, docSnap, `teams/${teamId}`);
        return team;
    } catch (error) {
        if (!isPermissionDeniedError(error)) throw error;
        if (preferredProjectionError) throw preferredProjectionError;
        return readPublicProfile();
    }
}

export async function getDelegatedTeamContext(teamId, gameId = null, options = {}) {
    const includeInactive = options.includeInactive === true;
    const callable = httpsCallable(functions, 'getDelegatedTeamContext');
    const response = await callable({
        teamId,
        ...(gameId ? { gameId } : {})
    });
    const team = response?.data?.item || null;
    if (!team || (!includeInactive && !isTeamActive(team))) return null;
    return team;
}

export async function getGameDayTeamContext(teamId, gameId = null, options = {}) {
    try {
        return await getDelegatedTeamContext(teamId, gameId, options);
    } catch (error) {
        const code = String(error?.code || '');
        if (!['functions/permission-denied', 'permission-denied', 'functions/unauthenticated', 'unauthenticated'].includes(code)) {
            throw error;
        }
        const callable = httpsCallable(functions, 'getPublicTeamProfile');
        const response = await callable({ teamId });
        const team = response?.data?.item || null;
        if (!team || (!options.includeInactive && !isTeamActive(team))) return null;
        return team;
    }
}

function getTeamMediaFoldersRef(teamId) {
    return collection(db, `teams/${teamId}/mediaFolders`);
}

function getTeamMediaItemsRef(teamId) {
    return collection(db, `teams/${teamId}/mediaItems`);
}

export async function getTeamMediaFolders(teamId, options = {}) {
    if (!teamId) return [];
    const includePrivate = options.includePrivate === true;
    const foldersRef = getTeamMediaFoldersRef(teamId);
    const snapshot = await getDocs(includePrivate ? foldersRef : query(foldersRef, where('visibility', '==', 'team')));
    return sortByMediaOrder(snapshot.docs.map((folderDoc) => {
        const data = folderDoc.data();
        return { id: folderDoc.id, ...data, visibility: normalizeAlbumVisibility(data.visibility) };
    }));
}

async function removeLegacyTeamMediaUrls(teamId, itemId, item = {}) {
    const legacyUrlFields = ['downloadUrl', 'url', 'src']
        .filter((field) => String(item?.[field] || '').trim());
    if (legacyUrlFields.length === 0) {
        return Promise.resolve();
    }

    const updatePayload = {
        updatedAt: serverTimestamp()
    };
    legacyUrlFields.forEach((field) => {
        updatePayload[field] = deleteField();
    });

    return updateDoc(doc(db, `teams/${teamId}/mediaItems`, itemId), updatePayload).catch((error) => {
        console.warn('Unable to remove legacy cached team media URL fields:', error);
    });
}

async function resolveAuthorizedTeamMediaItem(teamId, item) {
    if (!['photo', 'file'].includes(String(item?.type || '').toLowerCase())) return item;

    if (!item.storagePath) {
        return item;
    }

    removeLegacyTeamMediaUrls(teamId, item.id, item);

    const sanitizedItem = { ...item };
    delete sanitizedItem.downloadUrl;
    delete sanitizedItem.url;
    delete sanitizedItem.src;

    try {
        const url = await getDownloadURL(ref(storage, item.storagePath));
        return { ...sanitizedItem, url };
    } catch (error) {
        console.warn('Unable to resolve authorized team media download URL:', error);
        return sanitizedItem;
    }
}

export async function getTeamMediaItems(teamId, folderId = null) {
    if (!teamId) return [];
    const itemsRef = getTeamMediaItemsRef(teamId);
    const snapshot = await getDocs(folderId ? query(itemsRef, where('folderId', '==', folderId)) : itemsRef);
    const items = snapshot.docs
        .map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() }))
        .filter((item) => item.deleted !== true)
        .filter((item) => !folderId || item.folderId === folderId);

    const resolvedItems = await Promise.all(items.map((item) => resolveAuthorizedTeamMediaItem(teamId, item)));

    return sortByMediaOrder(resolvedItems);
}

function isFiniteTeamMediaOrder(value) {
    return Number.isFinite(Number(value));
}

function isOrderedTeamMediaDoc(itemDoc, folderId) {
    const item = itemDoc?.data?.() || {};
    return item.deleted !== true && item.folderId === folderId && isFiniteTeamMediaOrder(item.order);
}

function isLegacyTeamMediaDoc(itemDoc, folderId) {
    const item = itemDoc?.data?.() || {};
    return item.deleted !== true && item.folderId === folderId && !isFiniteTeamMediaOrder(item.order);
}

function getOrderedTeamMediaCursor(cursor, folderId) {
    if (!cursor || cursor === 'legacy') return null;
    if (cursor?.kind === 'team-media-items-page') {
        const cursorFolderId = String(cursor.folderId || '').trim();
        if (cursorFolderId && cursorFolderId !== folderId) return null;
        if (cursor.phase === 'legacy') return null;
        return cursor.lastDoc || cursor.afterDoc || cursor.doc || cursor.snapshot || null;
    }
    return cursor;
}

function getLegacyTeamMediaOffset(cursor, folderId) {
    if (Number.isFinite(Number(cursor))) {
        return Math.max(0, Math.floor(Number(cursor)));
    }

    if (cursor?.kind === 'team-media-items-page') {
        const cursorFolderId = String(cursor.folderId || '').trim();
        if (!cursorFolderId || cursorFolderId === folderId) {
            const offset = Number(cursor.offset);
            if (Number.isFinite(offset)) {
                return Math.max(0, Math.floor(offset));
            }
        }
    }

    return 0;
}

async function getOrderedTeamMediaPage(teamId, folderId, pageSize, cursor) {
    const itemsRef = getTeamMediaItemsRef(teamId);
    const overfetch = Math.min(Math.max(pageSize + 5, pageSize), 100);
    const pageDocs = [];
    let scanAfterDoc = getOrderedTeamMediaCursor(cursor, folderId);
    let lastReturnedDoc = null;
    let hasMore = false;
    let exhausted = false;

    while (pageDocs.length < pageSize) {
        const constraints = [
            where('folderId', '==', folderId),
            orderBy('order')
        ];
        if (scanAfterDoc) {
            constraints.push(startAfter(scanAfterDoc));
        }
        constraints.push(limit(overfetch));

        const snapshot = await getDocs(query(itemsRef, ...constraints));
        const fetchedDocs = Array.isArray(snapshot?.docs) ? snapshot.docs : [];
        if (fetchedDocs.length === 0) {
            exhausted = true;
            hasMore = false;
            break;
        }

        scanAfterDoc = fetchedDocs[fetchedDocs.length - 1] || scanAfterDoc;
        const liveDocs = fetchedDocs.filter((itemDoc) => isOrderedTeamMediaDoc(itemDoc, folderId));

        while (pageDocs.length < pageSize && liveDocs.length > 0) {
            const nextDoc = liveDocs.shift();
            pageDocs.push(nextDoc);
            lastReturnedDoc = nextDoc;
        }

        if (pageDocs.length >= pageSize) {
            hasMore = liveDocs.length > 0 || fetchedDocs.length === overfetch;
            exhausted = !hasMore && fetchedDocs.length < overfetch;
            break;
        }

        if (fetchedDocs.length < overfetch) {
            exhausted = true;
            hasMore = false;
            break;
        }
    }

    return {
        docs: pageDocs,
        lastDoc: lastReturnedDoc,
        nextCursor: hasMore && lastReturnedDoc
            ? {
                kind: 'team-media-items-page',
                folderId,
                phase: 'ordered',
                lastDoc: lastReturnedDoc
            }
            : null,
        hasMore,
        exhausted
    };
}

async function getLegacyTeamMediaPage(teamId, folderId, pageSize, cursor) {
    const snapshot = await getDocs(query(
        getTeamMediaItemsRef(teamId),
        where('folderId', '==', folderId)
    ));
    const legacyDocs = (Array.isArray(snapshot?.docs) ? snapshot.docs : [])
        .filter((itemDoc) => isLegacyTeamMediaDoc(itemDoc, folderId));
    const docsById = new Map(legacyDocs.map((itemDoc) => [itemDoc.id, itemDoc]));
    const sortedDocs = sortByMediaOrder(legacyDocs.map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() })))
        .map((item) => docsById.get(item.id))
        .filter(Boolean);
    const startOffset = getLegacyTeamMediaOffset(cursor, folderId);
    const pageDocs = pageSize > 0 ? sortedDocs.slice(startOffset, startOffset + pageSize) : [];
    const hasMore = startOffset + pageDocs.length < sortedDocs.length;
    const lastDoc = pageDocs[pageDocs.length - 1] || null;

    return {
        docs: pageDocs,
        lastDoc,
        nextCursor: hasMore
            ? {
                kind: 'team-media-items-page',
                folderId,
                phase: 'legacy',
                offset: startOffset + pageDocs.length
            }
            : null,
        hasMore,
        hasAny: sortedDocs.length > startOffset
    };
}

export async function getTeamMediaItemsPage(teamId, folderId, options = {}) {
    if (!teamId) {
        return { items: [], lastDoc: null, nextCursor: null, hasMore: false };
    }

    const cleanFolderId = String(folderId || '').trim();
    if (!cleanFolderId) {
        return { items: [], lastDoc: null, nextCursor: null, hasMore: false };
    }

    const requestedPageSize = Number(options.pageSize || 24);
    const pageSize = Number.isFinite(requestedPageSize)
        ? Math.min(Math.max(Math.floor(requestedPageSize), 1), 100)
        : 24;
    const cursor = options.cursor || options.afterDoc || null;
    const isLegacyCursor = cursor?.kind === 'team-media-items-page' && cursor.phase === 'legacy';

    const orderedPage = isLegacyCursor
        ? { docs: [], lastDoc: null, nextCursor: null, hasMore: false, exhausted: true }
        : await getOrderedTeamMediaPage(teamId, cleanFolderId, pageSize, cursor);
    const remainingSlots = Math.max(pageSize - orderedPage.docs.length, 0);

    let legacyPage = { docs: [], lastDoc: null, nextCursor: null, hasMore: false, hasAny: false };
    if (isLegacyCursor) {
        legacyPage = await getLegacyTeamMediaPage(teamId, cleanFolderId, pageSize, cursor);
    } else if (remainingSlots > 0 || orderedPage.exhausted) {
        legacyPage = await getLegacyTeamMediaPage(
            teamId,
            cleanFolderId,
            remainingSlots > 0 ? remainingSlots : 1,
            remainingSlots > 0 ? null : { kind: 'team-media-items-page', folderId: cleanFolderId, phase: 'legacy', offset: 0 }
        );
        if (remainingSlots === 0) {
            legacyPage.docs = [];
            legacyPage.lastDoc = null;
            legacyPage.nextCursor = legacyPage.hasAny
                ? { kind: 'team-media-items-page', folderId: cleanFolderId, phase: 'legacy', offset: 0 }
                : null;
            legacyPage.hasMore = legacyPage.hasAny;
        }
    }

    const pageDocs = [...orderedPage.docs, ...legacyPage.docs];
    const items = pageDocs.map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() }));
    const resolvedItems = await Promise.all(items.map((item) => resolveAuthorizedTeamMediaItem(teamId, item)));
    const lastDoc = legacyPage.lastDoc || orderedPage.lastDoc || null;
    const nextCursor = legacyPage.nextCursor || orderedPage.nextCursor || null;

    return {
        items: sortByMediaOrder(resolvedItems),
        lastDoc,
        nextCursor,
        hasMore: legacyPage.hasMore || orderedPage.hasMore
    };
}

export async function createTeamMediaFolder(teamId, draft = {}) {
    const folder = normalizeTeamMediaFolderDraft(typeof draft === 'string' ? { name: draft } : draft);
    if (!teamId) throw new Error('Team is required.');
    const existingFolders = await getTeamMediaFolders(teamId, { includePrivate: true });
    const docRef = await addDoc(getTeamMediaFoldersRef(teamId), {
        name: folder.name,
        visibility: folder.visibility,
        order: existingFolders.length,
        nextMediaOrder: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    });
    return docRef.id;
}

export async function reserveTeamMediaOrderRange(teamId, folderId, count = 1) {
    const cleanTeamId = String(teamId || '').trim();
    const cleanFolderId = String(folderId || '').trim();
    if (!cleanTeamId || !cleanFolderId) {
        throw new Error('Choose a folder for this media item.');
    }
    if (!Number.isInteger(count) || count < 1 || count > 20) {
        throw new Error('Team media order reservation size must be an integer from 1 to 20.');
    }

    const folderRef = doc(db, `teams/${cleanTeamId}/mediaFolders`, cleanFolderId);
    return runTransaction(db, async (transaction) => {
        const folderSnapshot = await transaction.get(folderRef);
        if (!folderSnapshot.exists()) {
            throw new Error('Choose a folder for this media item.');
        }

        const folderData = folderSnapshot.data() || {};
        const nextMediaOrder = Number.isSafeInteger(folderData.nextMediaOrder) && folderData.nextMediaOrder >= 0
            ? folderData.nextMediaOrder
            : 0;

        transaction.update(folderRef, {
            nextMediaOrder: nextMediaOrder + count,
            updatedAt: serverTimestamp()
        });

        return Array.from({ length: count }, (_, index) => nextMediaOrder + index);
    });
}

async function reserveNextTeamMediaOrder(teamId, folderId) {
    const [order] = await reserveTeamMediaOrderRange(teamId, folderId, 1);
    return order;
}

export async function updateTeamMediaFolder(teamId, folderId, draft = {}) {
    const folder = normalizeTeamMediaFolderDraft(draft);
    if (!teamId || !folderId) throw new Error('Album is required.');
    await updateDoc(doc(db, `teams/${teamId}/mediaFolders`, folderId), {
        name: folder.name,
        visibility: folder.visibility,
        updatedAt: serverTimestamp()
    });
}

export async function deleteTeamMediaFolder(teamId, folderId) {
    if (!teamId || !folderId) throw new Error('Album is required.');
    const snapshot = await getDocs(query(getTeamMediaItemsRef(teamId), where('folderId', '==', folderId)));
    const folderItems = snapshot.docs
        .map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() }))
        .filter((item) => item.deleted !== true && item.folderId === folderId);
    const batches = [];
    const createBatch = () => {
        const batch = writeBatch(db);
        batches.push({ batch, writeCount: 0 });
        return batches[batches.length - 1];
    };
    let currentBatch = null;
    const getCurrentBatch = () => {
        if (!currentBatch || currentBatch.writeCount >= 450) {
            currentBatch = createBatch();
        }
        return currentBatch;
    };

    folderItems.forEach((item) => {
        currentBatch = getCurrentBatch();
        currentBatch.batch.update(doc(db, `teams/${teamId}/mediaItems`, item.id), {
            deleted: true,
            deletedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        currentBatch.writeCount += 1;
    });
    currentBatch = getCurrentBatch();
    currentBatch.batch.delete(doc(db, `teams/${teamId}/mediaFolders`, folderId));
    currentBatch.writeCount += 1;

    for (const { batch } of batches) {
        await batch.commit();
    }
}

export async function createTeamMediaLink(teamId, folderId, media = {}) {
    const cleanFolderId = String(folderId || '').trim();
    if (!teamId || !cleanFolderId) throw new Error('Choose a folder for this media link.');
    const normalized = normalizeTeamMediaVideoDraft(media);
    const order = await reserveNextTeamMediaOrder(teamId, cleanFolderId);
    const docRef = await addDoc(getTeamMediaItemsRef(teamId), {
        folderId: cleanFolderId,
        title: normalized.title,
        url: normalized.url,
        type: 'video-link',
        order,
        deleted: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    });
    return docRef.id;
}

export async function setTeamMediaAlbumCover(teamId, folderId, item = {}) {
    const cleanFolderId = String(folderId || '').trim();
    const itemId = String(item.id || '').trim();
    const coverPhotoUrl = String(item.downloadUrl || item.url || item.src || '').trim();
    if (!teamId || !cleanFolderId || !itemId) throw new Error('Choose a photo to use as the album cover.');
    if (!isSafeTeamMediaUrl(coverPhotoUrl)) throw new Error('Album cover must use a valid photo URL.');
    await updateDoc(doc(db, `teams/${teamId}/mediaFolders`, cleanFolderId), {
        coverPhotoId: itemId,
        coverPhotoUrl,
        coverPhotoTitle: String(item.title || item.fileName || '').trim(),
        updatedAt: serverTimestamp()
    });
}

function sanitizeTeamMediaFileName(name) {
    return String(name || 'photo')
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 120) || 'photo';
}

function parseTeamMediaStoragePath(storagePath) {
    const match = String(storagePath || '').match(/^team-media\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!match) return null;
    return {
        teamId: match[1],
        folderId: match[2],
        userId: match[3],
        fileName: match[4]
    };
}

function buildMovedTeamMediaStoragePath(teamId, targetFolderId, item = {}) {
    const parsedPath = parseTeamMediaStoragePath(item.storagePath);
    const userId = parsedPath?.userId || String(item.uploadedBy || auth.currentUser?.uid || '').trim() || getRequiredSignedInUserId();
    const fileName = parsedPath?.fileName
        || `${Date.now()}-${createSecureUploadToken()}-${sanitizeTeamMediaFileName(item.fileName || item.title || item.id || 'media')}`;
    return `team-media/${teamId}/${targetFolderId}/${userId}/${fileName}`;
}

async function copyTeamMediaStorageObject(sourcePath, destinationPath, mimeType) {
    const sourceUrl = await getDownloadURL(ref(storage, sourcePath));
    const response = await fetch(sourceUrl);
    if (!response.ok) {
        throw new Error(`Unable to copy team media object from ${sourcePath}: ${response.status}`);
    }
    const blob = await response.blob();
    await uploadBytes(ref(storage, destinationPath), blob, {
        contentType: mimeType || blob.type || 'application/octet-stream'
    });
}

async function moveTeamMediaStorageBackedItem(teamId, item = {}, update = {}) {
    if (!item.storagePath) {
        throw new Error('Cannot move media: missing file reference');
    }

    const nextStoragePath = buildMovedTeamMediaStoragePath(teamId, update.folderId, item);
    if (nextStoragePath === item.storagePath) {
        await updateDoc(doc(db, `teams/${teamId}/mediaItems`, item.id), {
            folderId: update.folderId,
            order: update.order,
            updatedAt: serverTimestamp()
        });
        return;
    }

    await copyTeamMediaStorageObject(item.storagePath, nextStoragePath, item.mimeType);

    const itemRef = doc(db, `teams/${teamId}/mediaItems`, item.id);
    try {
        await updateDoc(itemRef, {
            folderId: update.folderId,
            order: update.order,
            storagePath: nextStoragePath,
            updatedAt: serverTimestamp()
        });
    } catch (error) {
        await deleteObject(ref(storage, nextStoragePath)).catch(() => undefined);
        throw error;
    }

    try {
        await deleteObject(ref(storage, item.storagePath));
    } catch (error) {
        await updateDoc(itemRef, {
            folderId: item.folderId,
            order: item.order,
            storagePath: item.storagePath,
            updatedAt: serverTimestamp()
        }).catch(() => undefined);
        await deleteObject(ref(storage, nextStoragePath)).catch(() => undefined);
        throw error;
    }
}

async function clearMovedTeamMediaAlbumCover(teamId, item = {}, targetFolderId) {
    const sourceFolderId = String(item.folderId || '').trim();
    if (!sourceFolderId || sourceFolderId === String(targetFolderId || '').trim()) return;

    const sourceFolderRef = doc(db, `teams/${teamId}/mediaFolders`, sourceFolderId);
    await runTransaction(db, async (transaction) => {
        const sourceFolderSnapshot = await transaction.get(sourceFolderRef);
        if (!sourceFolderSnapshot.exists() || sourceFolderSnapshot.data()?.coverPhotoId !== item.id) return;

        transaction.update(sourceFolderRef, {
            coverPhotoId: deleteField(),
            coverPhotoUrl: deleteField(),
            coverPhotoTitle: deleteField(),
            updatedAt: serverTimestamp()
        });
    });
}

export async function uploadTeamMediaPhoto(teamId, folderId, file, options = {}) {
    const cleanTeamId = String(teamId || '').trim();
    const cleanFolderId = String(folderId || '').trim();
    const currentUser = auth.currentUser;
    if (!cleanTeamId || !cleanFolderId) throw new Error('Choose an album before uploading photos.');
    if (!currentUser?.uid) throw new Error('Sign in before uploading photos.');
    if (!isSupportedTeamMediaImage(file)) throw new Error('Choose an image file that is 10 MB or smaller.');
    if (options?.order !== undefined && (!Number.isSafeInteger(options.order) || options.order < 0)) {
        throw new Error('Team media order must be a non-negative safe integer.');
    }

    const storagePath = `team-media/${cleanTeamId}/${cleanFolderId}/${currentUser.uid}/${Date.now()}-${createSecureUploadToken()}-${sanitizeTeamMediaFileName(file.name)}`;
    const storageRef = ref(storage, storagePath);
    const uploadTask = uploadBytesResumable(storageRef, file, { contentType: file.type || 'image/jpeg' });

    try {
        const snapshot = await new Promise((resolve, reject) => {
            uploadTask.on('state_changed', (progressSnapshot) => {
                if (typeof options.onProgress === 'function') {
                    const percent = progressSnapshot.totalBytes > 0
                        ? Math.round((progressSnapshot.bytesTransferred / progressSnapshot.totalBytes) * 100)
                        : 0;
                    options.onProgress({
                        bytesTransferred: progressSnapshot.bytesTransferred,
                        totalBytes: progressSnapshot.totalBytes,
                        percent
                    });
                }
            }, reject, () => resolve(uploadTask.snapshot));
        });
        const runtimeUrl = options?.returnItem === true ? await getDownloadURL(snapshot.ref) : '';
        const order = options?.order === undefined
            ? await reserveNextTeamMediaOrder(cleanTeamId, cleanFolderId)
            : options.order;
        const mediaItem = {
            folderId: cleanFolderId,
            title: String(file.name || 'Uploaded photo').trim() || 'Uploaded photo',
            type: 'photo',
            storagePath,
            uploadedBy: currentUser.uid,
            size: Number(file.size || 0),
            mimeType: file.type || 'image/jpeg',
            order,
            deleted: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        };
        const docRef = await addDoc(getTeamMediaItemsRef(cleanTeamId), mediaItem);
        if (options?.returnItem === true) {
            return { id: docRef.id, ...mediaItem, url: runtimeUrl };
        }
        return docRef.id;
    } catch (error) {
        await deleteObject(storageRef).catch(() => undefined);
        throw error;
    }
}

export async function uploadTeamMediaFile(teamId, folderId, file, options = {}) {
    const cleanTeamId = String(teamId || '').trim();
    const cleanFolderId = String(folderId || '').trim();
    const currentUser = auth.currentUser;
    if (!cleanTeamId || !cleanFolderId) throw new Error('Choose an album before uploading files.');
    if (!currentUser?.uid) throw new Error('Sign in before uploading files.');
    if (!isSupportedTeamMediaDocument(file)) throw new Error('Choose a supported document file that is 10 MB or smaller.');
    if (options?.order !== undefined && (!Number.isSafeInteger(options.order) || options.order < 0)) {
        throw new Error('Team media order must be a non-negative safe integer.');
    }

    const storagePath = `team-media/${cleanTeamId}/${cleanFolderId}/${currentUser.uid}/${Date.now()}-${createSecureUploadToken()}-${sanitizeTeamMediaFileName(file.name)}`;
    const storageRef = ref(storage, storagePath);
    const uploadTask = uploadBytesResumable(storageRef, file, { contentType: file.type });

    try {
        const snapshot = await new Promise((resolve, reject) => {
            uploadTask.on('state_changed', (progressSnapshot) => {
                if (typeof options.onProgress === 'function') {
                    const percent = progressSnapshot.totalBytes > 0
                        ? Math.round((progressSnapshot.bytesTransferred / progressSnapshot.totalBytes) * 100)
                        : 0;
                    options.onProgress({
                        bytesTransferred: progressSnapshot.bytesTransferred,
                        totalBytes: progressSnapshot.totalBytes,
                        percent
                    });
                }
            }, reject, () => resolve(uploadTask.snapshot));
        });
        const runtimeUrl = options?.returnItem === true ? await getDownloadURL(snapshot.ref) : '';
        const order = options?.order === undefined
            ? await reserveNextTeamMediaOrder(cleanTeamId, cleanFolderId)
            : options.order;
        const mediaItem = {
            folderId: cleanFolderId,
            title: String(file.name || 'Uploaded file').trim() || 'Uploaded file',
            fileName: String(file.name || '').trim(),
            type: 'file',
            storagePath,
            uploadedBy: currentUser.uid,
            size: Number(file.size || 0),
            mimeType: file.type,
            order,
            deleted: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        };
        const docRef = await addDoc(getTeamMediaItemsRef(cleanTeamId), mediaItem);
        if (options?.returnItem === true) {
            return { id: docRef.id, ...mediaItem, url: runtimeUrl };
        }
        return docRef.id;
    } catch (error) {
        await deleteObject(storageRef).catch(() => undefined);
        throw error;
    }
}

export async function deleteTeamMediaItem(teamId, item) {
    const cleanTeamId = String(teamId || '').trim();
    const itemId = String(item?.id || '').trim();
    if (!cleanTeamId || !itemId) throw new Error('Media item is required.');
    if (['photo', 'file'].includes(item?.type) && !item.storagePath) {
        console.error('Media object missing file reference:', itemId);
        throw new Error('Cannot delete media: missing file reference');
    }

    const mediaDocRef = doc(db, `teams/${cleanTeamId}/mediaItems`, itemId);
    if (!mediaDocRef) {
        console.error('Media object missing document reference:', itemId);
        throw new Error('Cannot delete media: missing document reference');
    }

    await updateDoc(mediaDocRef, {
        deleted: true,
        deletedAt: serverTimestamp(),
        deletedBy: auth.currentUser?.uid || null,
        updatedAt: serverTimestamp()
    });

    if (['photo', 'file'].includes(item?.type)) {
        try {
            await deleteObject(ref(storage, item.storagePath));
        } catch (error) {
            console.warn('Unable to delete team media storage object:', error);
        }
    }
}

export async function updateTeamMediaItem(teamId, itemId, updates) {
    const cleanTeamId = String(teamId || '').trim();
    const cleanItemId = String(itemId || '').trim();
    if (!cleanTeamId || !cleanItemId) throw new Error('Media item is required.');
    
    // Sanitize title if it's being updated
    if (Object.prototype.hasOwnProperty.call(updates, 'title')) {
        updates.title = String(updates.title || '').trim();
        if (updates.title === '') {
            throw new Error('Media item title cannot be empty.');
        }
    }

    const mediaItemRef = doc(db, `teams/${cleanTeamId}/mediaItems`, cleanItemId);
    await updateDoc(mediaItemRef, {
        ...updates,
        updatedAt: serverTimestamp(),
    });
}

export async function reorderTeamMediaFolders(teamId, folderIds = []) {
    const updates = buildReorderUpdates(folderIds);
    if (!teamId || updates.length === 0) return;
    const batch = writeBatch(db);
    updates.forEach(({ id, order }) => {
        batch.update(doc(db, `teams/${teamId}/mediaFolders`, id), {
            order,
            updatedAt: serverTimestamp()
        });
    });
    await batch.commit();
}

export async function reorderTeamMediaItems(teamId, itemIds = []) {
    const updates = buildReorderUpdates(itemIds);
    if (!teamId || updates.length === 0) return;
    const batch = writeBatch(db);
    updates.forEach(({ id, order }) => {
        batch.update(doc(db, `teams/${teamId}/mediaItems`, id), {
            order,
            updatedAt: serverTimestamp()
        });
    });
    await batch.commit();
}

export async function moveTeamMediaItems(teamId, itemIds = [], targetFolderId) {
    if (!teamId) throw new Error('Team is required.');
    const targetItems = await getTeamMediaItems(teamId, targetFolderId);
    const updates = buildMoveUpdates(itemIds, targetFolderId, targetItems.length);
    if (updates.length === 0) throw new Error('Select at least one media item to move.');

    const selectedIds = new Set(updates.map(({ id }) => id));
    const itemsSnapshot = await getDocs(getTeamMediaItemsRef(teamId));
    const itemsById = new Map(itemsSnapshot.docs.map((itemDoc) => [itemDoc.id, { id: itemDoc.id, ...itemDoc.data() }]));

    for (const update of updates) {
        const item = itemsById.get(update.id);
        if (!item || !selectedIds.has(update.id)) continue;

        if (['photo', 'file'].includes(String(item.type || '').toLowerCase())) {
            await moveTeamMediaStorageBackedItem(teamId, item, update);
            await clearMovedTeamMediaAlbumCover(teamId, item, update.folderId);
            continue;
        }

        await updateDoc(doc(db, `teams/${teamId}/mediaItems`, update.id), {
            folderId: update.folderId,
            order: update.order,
            updatedAt: serverTimestamp()
        });
    }
}

export async function bulkDeleteTeamMediaItems(teamId, itemIds = []) {
    const updates = buildBulkDeleteUpdates(itemIds);
    if (!teamId) throw new Error('Team is required.');
    if (updates.length === 0) throw new Error('Select at least one media item to delete.');
    const batch = writeBatch(db);
    updates.forEach(({ id }) => {
        batch.update(doc(db, `teams/${teamId}/mediaItems`, id), {
            deleted: true,
            deletedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
    });
    await batch.commit();
}

async function getPublishedSponsors(teamId) {
    if (!teamId) return [];

    const sponsorsRef = collection(db, `teams/${teamId}/sponsors`);
    const sponsorQueries = [
        query(sponsorsRef, where("status", "==", "published")),
        query(sponsorsRef, where("status", "==", "active")),
        query(sponsorsRef, where("published", "==", true)),
        query(sponsorsRef, where("isPublished", "==", true))
    ];
    const snapshots = await Promise.allSettled(sponsorQueries.map((q) => getDocs(q)));
    const successfulSnapshots = snapshots.filter((result) => result.status === 'fulfilled');

    if (successfulSnapshots.length === 0) {
        throw snapshots[0]?.reason || new Error('Unable to load sponsor placements');
    }

    const sponsorsById = new Map();
    successfulSnapshots.forEach((result) => {
        result.value.docs.forEach(doc => sponsorsById.set(doc.id, { id: doc.id, ...doc.data() }));
    });

    return Array.from(sponsorsById.values());
}

export async function getLocalAttractionSponsors(teamId) {
    return normalizeLocalAttractionSponsors(await getPublishedSponsors(teamId));
}

export async function getAdSpaceSponsors(teamId) {
    return normalizeAdSpaceSponsors(await getPublishedSponsors(teamId));
}

export async function getUserTeams(userId, options = {}) {
    const includeInactive = !!options.includeInactive;
    const q = query(collection(db, "teams"), where("ownerId", "==", userId));
    const snapshot = await getDocs(q);
    // Sort in memory instead of query to avoid composite index requirement
    const teams = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).sort((a, b) => a.name.localeCompare(b.name));
    return filterTeamsByActive(teams, includeInactive);
}

const MANAGED_TEAMS_HTTP_HEDGE_DELAY_MS = 2000;

// The SDK callable and this authenticated REST endpoint reach the same
// server-authorized listManagedTeams function, so either result is equally
// authoritative — this exists purely so a cold SDK transport doesn't have to
// be the only thing standing between the caller and an answer.
async function fetchManagedTeamsViaRest() {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in to load your teams.');
    const token = await user.getIdToken();
    const projectId = auth.app?.options?.projectId;
    if (!projectId) throw new Error('Firebase project ID is not configured.');
    const requestUrl = `https://us-central1-${projectId}.cloudfunctions.net/listManagedTeams`;
    const response = await fetch(requestUrl, {
        method: 'POST',
        headers: await getPrimaryAppCheckHeaders({
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        }, requestUrl),
        body: JSON.stringify({ data: {} })
    });
    const payload = await response.json().catch(() => ({}));
    const result = payload.result || payload.data;
    if (!response.ok || payload.error || !Array.isArray(result?.items)) {
        throw new Error(payload.error?.message || 'Managed teams response is invalid.');
    }
    return { items: result.items, isPartial: result.isPartial === true };
}

function requireCompleteManagedTeamsResult(result) {
    if (result?.isPartial !== true) return result;
    const error = new Error('Managed team discovery returned partial results.');
    error.code = 'managed-team-discovery-partial';
    error.partialResult = result;
    throw error;
}

// Cold instances of listManagedTeams have been observed taking 4-5s+ in
// production. Rather than always waiting on the SDK callable, start an
// authenticated REST hedge shortly after if it hasn't resolved yet, and take
// whichever source actually answers first. The hedge timer is cleared once
// either side wins, so the common (warm) case never fires the extra request.
async function raceManagedTeamsDiscovery(callPromise) {
    let hedgeTimerId;
    let hedgePromise = null;
    const completeCallPromise = callPromise.then(requireCompleteManagedTeamsResult);
    const hedgeAfterDelay = new Promise((resolve) => {
        hedgeTimerId = setTimeout(() => {
            hedgePromise = fetchManagedTeamsViaRest().then(requireCompleteManagedTeamsResult);
            resolve(hedgePromise);
        }, MANAGED_TEAMS_HTTP_HEDGE_DELAY_MS);
    });

    try {
        return await Promise.any([completeCallPromise, hedgeAfterDelay]);
    } catch (aggregateError) {
        const partialError = aggregateError?.errors?.find((error) => error?.partialResult);
        if (partialError) return partialError.partialResult;
        throw aggregateError?.errors?.[0] || aggregateError;
    } finally {
        clearTimeout(hedgeTimerId);
        // Surface an unhandled rejection from whichever source lost the race
        // as a quiet warning instead of letting it hit the console unhandled.
        if (hedgePromise) hedgePromise.catch(() => {});
    }
}

export async function getUserTeamsWithAccess(userId, email, options = {}) {
    const includeInactive = !!options.includeInactive;
    if (!String(userId || '').trim()) return [];
    // Firestore cannot authorize a legacy owner-email list query while also
    // proving ownerId is absent on every possible result. Discover managed
    // teams through the server, which evaluates each canonical document.
    const callable = httpsCallable(functions, 'listManagedTeams');
    const callPromise = callable({}).then((response) => ({
        items: response?.data?.items,
        isPartial: response?.data?.isPartial === true
    }));
    const racePromise = raceManagedTeamsDiscovery(callPromise);
    const result = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? await withDeadline(racePromise, options.timeoutMs, 'Managed team discovery timed out.')
        : await racePromise;
    if (!Array.isArray(result?.items)) {
        throw new Error('Managed teams response is invalid.');
    }
    const teams = result.items
        .filter((team) => team && typeof team === 'object' && !Array.isArray(team))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const activeTeams = filterTeamsByActive(teams, includeInactive);
    if (result.isPartial === true) {
        const error = new Error('Managed team discovery returned partial results.');
        error.code = 'managed-team-discovery-partial';
        error.partialTeams = activeTeams;
        throw error;
    }
    return activeTeams;
}

/**
 * Get teams where the user is connected as a parent (via parentOf)
 * This is used to power the "My Teams" view for parents, in a read-only way.
 */
export async function getParentTeams(userId, options = {}) {
    const includeInactive = !!options.includeInactive;
    // Callers that already fetched the profile this page load (e.g. an auth
    // check that ran moments ago) can pass its parentOf directly to skip a
    // redundant read; everyone else falls back to fetching it here.
    const parentOf = Array.isArray(options.parentOf) ? options.parentOf : (await getUserProfile(userId))?.parentOf;
    if (!Array.isArray(parentOf) || parentOf.length === 0) {
        return [];
    }

    const teamIds = [...new Set(parentOf.map(p => p.teamId).filter(Boolean))];
    if (teamIds.length === 0) return [];

    const teams = (await Promise.all(
        teamIds.map((teamId) => getTeam(teamId, { includeInactive }))
    )).filter(Boolean);

    // Sort by name for consistency with other helpers
    return teams.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

// User profiles
export async function getUserProfile(userId, options = {}) {
    const onCanonicalRead = options?.onCanonicalRead;
    const docRef = doc(db, "users", userId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const profile = snap.data();
    if (profile != null) notifyCanonicalRead(onCanonicalRead, snap, `users/${userId}`);
    return profile;
}

function compactPublicProfileString(value) {
    return String(value || '').trim();
}

async function buildPublicUserProfilePresentationPayload(userData = {}) {
    const fullName = compactPublicProfileString(userData.fullName || userData.displayName || userData.name);
    const displayName = compactPublicProfileString(userData.displayName || userData.fullName || userData.name);
    return {
        displayName: displayName || null,
        fullName: fullName || null,
        photoUrl: resolveSafeProfilePhotoWriteUrl(userData.photoUrl) || null,
        updatedAt: Timestamp.now()
    };
}

async function requestTrustedPublicUserProfileProjectionSync(userId) {
    const syncProjection = httpsCallable(functions, 'syncPublicUserProfileProjection');
    await syncProjection({ userId });
}

async function syncPublicUserProfile(userId, userData = null) {
    const nextUserData = userData || await getUserProfile(userId) || {};
    const payload = await buildPublicUserProfilePresentationPayload(nextUserData);
    try {
        await setDoc(doc(db, 'publicUserProfiles', userId), payload, { merge: true });
    } catch (error) {
        // Public projections are derived, best-effort data. In particular, an
        // unverified account must still be able to complete self-profile and
        // invite bootstrap while enforce mode defers this sensitive write.
        console.warn('[public-user-profile] Presentation sync deferred:', error);
        return;
    }
    if (auth.currentUser?.uid !== userId) {
        console.warn('[public-user-profile] Trusted projection sync deferred to the server for non-owner profile.');
        return;
    }
    try {
        await requestTrustedPublicUserProfileProjectionSync(userId);
    } catch (callableError) {
        // The callable intentionally shares the verified-email guard. A
        // blocked or temporarily unavailable projection must not turn an
        // otherwise successful sign-in or invite redemption into failure.
        console.warn('[public-user-profile] Trusted projection sync deferred:', callableError);
    }
}

export async function updateUserProfile(userId, profile) {
    const docRef = doc(db, "users", userId);
    const payload = { ...profile, updatedAt: Timestamp.now() };
    if (Object.prototype.hasOwnProperty.call(profile, 'photoUrl')) {
        payload.photoUrl = resolveSafeProfilePhotoWriteUrl(profile.photoUrl) || null;
    }
    if (payload.photoPath && !payload.photoUrl) {
        throw new Error('Profile photo URL is invalid. Please try uploading again.');
    }
    await setDoc(docRef, payload, { merge: true });
    await syncPublicUserProfile(userId);
}

export async function createAccountMergeRequest(userId, { primaryEmail, secondaryEmail }) {
    if (!auth.currentUser || auth.currentUser.uid !== userId) {
        throw new Error('You must be signed in to request an account merge');
    }

    const normalizedPrimaryEmail = String(primaryEmail || '').trim().toLowerCase();
    const normalizedSecondaryEmail = String(secondaryEmail || '').trim().toLowerCase();
    if (!normalizedPrimaryEmail || !normalizedSecondaryEmail) {
        throw new Error('Both account emails are required');
    }

    const now = Timestamp.now();
    const requestRef = await addDoc(collection(db, 'users', userId, 'accountMergeRequests'), {
        requestedBy: userId,
        primaryEmail: normalizedPrimaryEmail,
        secondaryEmail: normalizedSecondaryEmail,
        status: 'pending_verification',
        createdAt: now,
        updatedAt: now
    });
    return requestRef.id;
}

export async function getNotificationPreferencesForTeam(userId, teamId) {
    if (!userId || !teamId) return null;
    const prefRef = doc(db, 'users', userId, 'notificationPreferences', teamId);
    const snap = await getDoc(prefRef);
    if (!snap.exists()) return null;
    return normalizeTeamNotificationPreferences(snap.data());
}

export async function saveNotificationPreferencesForTeam(userId, teamId, preferences) {
    if (!userId || !teamId) {
        throw new Error('Missing userId or teamId for notification preferences');
    }

    const normalized = normalizeTeamNotificationPreferences(preferences);
    const prefRef = doc(db, 'users', userId, 'notificationPreferences', teamId);
    await setDoc(prefRef, {
        ...normalized,
        updatedAt: Timestamp.now()
    }, { merge: true });
    return normalized;
}

function getNotificationDeviceId(token) {
    const normalized = String(token || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (normalized) return normalized.slice(0, 180);
    return `device_${Date.now()}`;
}

export async function upsertNotificationDeviceToken(userId, { token, platform = 'web', userAgent = '' } = {}) {
    if (!userId) {
        throw new Error('Missing userId for notification device token');
    }
    const normalizedToken = String(token || '').trim();
    if (!normalizedToken) {
        throw new Error('Missing device token');
    }

    const deviceId = getNotificationDeviceId(normalizedToken);
    const deviceRef = doc(db, 'users', userId, 'notificationDevices', deviceId);
    await setDoc(deviceRef, {
        token: normalizedToken,
        platform,
        userAgent,
        updatedAt: Timestamp.now(),
        createdAt: Timestamp.now()
    }, { merge: true });
    return deviceId;
}

function normalizeRegistrationSourceScopeStrings(values = []) {
    return [...new Set((Array.isArray(values) ? values : [values])
        .map((value) => String(value || '').trim())
        .filter(Boolean))];
}

async function getRegistrationSourceAdminTeamIds(userId, userEmail) {
    const snapshots = await Promise.all([
        getDocs(query(collection(db, 'teams'), where('ownerId', '==', userId))),
        userEmail
            ? getDocs(query(collection(db, 'teams'), where('adminEmails', 'array-contains', userEmail)))
            : Promise.resolve(null)
    ]);

    return normalizeRegistrationSourceScopeStrings(snapshots.flatMap((snapshot) => (
        snapshot?.docs?.map((docSnap) => docSnap.id) || []
    )));
}

async function getScopedRegistrationSourceDocs(fieldName, teamIds = []) {
    const docs = [];
    for (let index = 0; index < teamIds.length; index += 10) {
        const teamIdsChunk = teamIds.slice(index, index + 10);
        if (teamIdsChunk.length === 0) continue;
        const snapshot = await getDocs(query(collection(db, 'registrationSources'), where(fieldName, 'in', teamIdsChunk)));
        docs.push(...snapshot.docs);
    }
    return docs;
}

function mapRegistrationSourceDoc(docSnap) {
    return { id: docSnap.id, ...docSnap.data() };
}

function sortRegistrationSources(sources = []) {
    return [...sources].sort((left, right) => {
        const leftLabel = String(left?.externalTeamName || left?.teamName || left?.name || left?.provider || '').trim();
        const rightLabel = String(right?.externalTeamName || right?.teamName || right?.name || right?.provider || '').trim();
        return leftLabel.localeCompare(rightLabel);
    });
}

export async function getRegistrationSources() {
    const userId = auth.currentUser?.uid || '';
    const userEmail = String(auth.currentUser?.email || '').trim().toLowerCase();
    if (!userId) {
        return [];
    }

    const registrationSourcesRef = collection(db, 'registrationSources');
    const profile = await getUserProfile(userId);
    if (profile?.isAdmin === true) {
        const snapshot = await getDocs(registrationSourcesRef);
        return sortRegistrationSources(snapshot.docs.map(mapRegistrationSourceDoc));
    }

    const [ownedSourcesSnapshot, delegatedSourcesSnapshot, organizationOwnedSourcesSnapshot, organizationDelegatedSourcesSnapshot, adminTeamIds] = await Promise.all([
        getDocs(query(registrationSourcesRef, where('ownerId', '==', userId))),
        userEmail
            ? getDocs(query(registrationSourcesRef, where('adminEmails', 'array-contains', userEmail)))
            : Promise.resolve(null),
        getDocs(query(registrationSourcesRef, where('organizationOwnerId', '==', userId))),
        userEmail
            ? getDocs(query(registrationSourcesRef, where('organizationAdminEmails', 'array-contains', userEmail)))
            : Promise.resolve(null),
        getRegistrationSourceAdminTeamIds(userId, userEmail)
    ]);

    const [teamSources, organizationSources] = await Promise.all([
        getScopedRegistrationSourceDocs('teamId', adminTeamIds),
        getScopedRegistrationSourceDocs('organizationTeamId', adminTeamIds)
    ]);

    const sourcesById = new Map();
    [
        ...ownedSourcesSnapshot.docs,
        ...(delegatedSourcesSnapshot?.docs || []),
        ...organizationOwnedSourcesSnapshot.docs,
        ...(organizationDelegatedSourcesSnapshot?.docs || []),
        ...teamSources,
        ...organizationSources
    ].forEach((docSnap) => {
        sourcesById.set(docSnap.id, mapRegistrationSourceDoc(docSnap));
    });

    return sortRegistrationSources([...sourcesById.values()]);
}

const DEFAULT_ADMIN_COLLECTION_PAGE_SIZE = 25;

function normalizeAdminCollectionPageSize(rawPageSize) {
    const pageSize = Number(rawPageSize);
    if (!Number.isFinite(pageSize)) return DEFAULT_ADMIN_COLLECTION_PAGE_SIZE;
    return Math.min(Math.max(Math.floor(pageSize), 1), 100);
}

export async function getAdminTeamsPage(options = {}) {
    const pageSize = normalizeAdminCollectionPageSize(options.pageSize);
    const constraints = [orderBy('name')];
    if (options.cursor) {
        constraints.push(startAfterQuery(options.cursor));
    }
    constraints.push(limitQuery(pageSize));

    const snapshot = await getDocs(query(collection(db, 'teams'), ...constraints));
    return {
        teams: snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })),
        nextCursor: snapshot.docs.length === pageSize ? snapshot.docs[snapshot.docs.length - 1] : null
    };
}

export async function getAdminUsersPage(options = {}) {
    const pageSize = normalizeAdminCollectionPageSize(options.pageSize);
    const constraints = [orderBy('email')];
    if (options.cursor) {
        constraints.push(startAfterQuery(options.cursor));
    }
    constraints.push(limitQuery(pageSize));

    const snapshot = await getDocs(query(collection(db, 'users'), ...constraints));
    return {
        users: snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })),
        nextCursor: snapshot.docs.length === pageSize ? snapshot.docs[snapshot.docs.length - 1] : null
    };
}

function mapAdminSearchDocs(snapshot) {
    return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

function buildAdminPrefixQuery(reference, strategy, resultLimit = ADMIN_USER_SEARCH_RESULT_LIMIT) {
    if (!strategy.field) {
        return query(reference, limitQuery(resultLimit));
    }
    return query(
        reference,
        where(strategy.field, '>=', strategy.prefix),
        where(strategy.field, '<=', `${strategy.prefix}\uf8ff`),
        orderBy(strategy.field),
        limitQuery(resultLimit)
    );
}

/**
 * Runs at most 17 Firestore queries: 3 user prefixes, 1 substring-index lookup,
 * 2 indexed-user lookups, 3 official prefixes, 1 team prefix, 3 bounded
 * team-official reads, and 4 contact-to-user lookups. Official enrichment is
 * separately capped at 8 queries, for 25 total per search.
 */
export async function searchAdminUsers(searchTerm = '') {
    const strategies = buildAdminUserSearchStrategies(searchTerm);
    if (!strategies?.users?.length) return [];

    const usersRef = collection(db, 'users');
    const userSearchRef = collection(db, 'adminUserSearch');
    const officialsRef = collectionGroup(db, 'officials');
    const teamsRef = collection(db, 'teams');
    const [userSnapshots, userSearchSnapshot, officialSnapshots, teamSnapshots] = await Promise.all([
        Promise.all(strategies.users.map((strategy) =>
            getDocs(buildAdminPrefixQuery(usersRef, strategy))
        )),
        getDocs(query(
            userSearchRef,
            where('hashes', 'array-contains', strategies.indexHash),
            limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)
        )),
        Promise.all(strategies.officials.map((strategy) =>
            getDocs(buildAdminPrefixQuery(officialsRef, strategy))
        )),
        Promise.all(strategies.teams.map((strategy) =>
            getDocs(buildAdminPrefixQuery(teamsRef, strategy, ADMIN_USER_SEARCH_TEAM_LIMIT))
        ))
    ]);

    const indexedUserIds = userSearchSnapshot.docs
        .map((docSnap) => String(docSnap.data()?.userId || docSnap.id || '').trim())
        .filter(Boolean)
        .slice(0, ADMIN_USER_SEARCH_RESULT_LIMIT);
    const indexedUserSnapshots = await Promise.all(chunkArray(indexedUserIds).map((userIds) =>
        getDocs(query(
            usersRef,
            where(documentId(), 'in', userIds),
            limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)
        ))
    ));
    const matchedTeams = teamSnapshots
        .flatMap(mapAdminSearchDocs)
        .slice(0, ADMIN_USER_SEARCH_TEAM_LIMIT);
    const teamOfficialSnapshots = await Promise.all(matchedTeams.map((team) =>
        getDocs(query(collection(db, `teams/${team.id}/officials`), limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)))
    ));
    const matchedOfficials = [
        ...officialSnapshots.flatMap(mapAdminSearchDocs),
        ...teamOfficialSnapshots.flatMap(mapAdminSearchDocs)
    ].slice(0, ADMIN_USER_SEARCH_RESULT_LIMIT);
    const contactTargets = collectOfficialLookupQueryTargets(matchedOfficials);
    const emailChunks = chunkArray(contactTargets.emails.slice(0, ADMIN_USER_SEARCH_CONTACT_LIMIT));
    const phoneChunks = chunkArray(contactTargets.phones.slice(0, ADMIN_USER_SEARCH_CONTACT_LIMIT));
    const contactUserSnapshots = await Promise.all([
        ...emailChunks.map((emails) =>
            getDocs(query(usersRef, where('email', 'in', emails), limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)))
        ),
        ...phoneChunks.map((phones) =>
            getDocs(query(usersRef, where('phone', 'in', phones), limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)))
        )
    ]);

    return mergeBoundedAdminUserCandidates([
        indexedUserSnapshots.flatMap(mapAdminSearchDocs),
        userSnapshots.flatMap(mapAdminSearchDocs),
        contactUserSnapshots.flatMap(mapAdminSearchDocs)
    ]);
}

export async function getAllUsers() {
    const userDocs = await getAllOrderedCollectionDocuments(collection(db, "users"), "email");
    return userDocs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function getUserByEmail(email) {
    const q = query(collection(db, "users"), where("email", "==", email), limitQuery(1));
    const snapshot = await getDocs(q);
    if (snapshot.empty) return null;
    return { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
}

export async function getUsersByParentPlayerKey(parentPlayerKey) {
    const normalizedKey = String(parentPlayerKey || '').trim();
    if (!normalizedKey) return [];
    const q = query(collection(db, "users"), where("parentPlayerKeys", "array-contains", normalizedKey), limit(25));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function getUsersByParentTeamId(teamId) {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) return [];
    const q = query(collection(db, "users"), where("parentTeamIds", "array-contains", normalizedTeamId), limit(100));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function createTeam(teamData) {
    if (teamData.ownerEmail) {
        teamData.ownerEmailLower = String(teamData.ownerEmail).trim().toLowerCase();
    }
    teamData.createdAt = Timestamp.now();
    teamData.updatedAt = Timestamp.now();
    Object.assign(teamData, buildPublicTeamSearchFields(teamData));
    if (!Object.prototype.hasOwnProperty.call(teamData, 'active')) {
        teamData.active = true;
    }
    if (!Object.prototype.hasOwnProperty.call(teamData, 'deactivatedAt')) {
        teamData.deactivatedAt = null;
    }
    if (!Object.prototype.hasOwnProperty.call(teamData, 'deactivatedBy')) {
        teamData.deactivatedBy = null;
    }
    const docRef = await addDoc(collection(db, "teams"), teamData);
    return docRef.id;
}

function getSelectedTeamMediaManagerIds(teamPermissions = {}) {
    const permission = teamPermissions?.teamMediaManagement;
    if (!permission || permission.mode !== 'selected') return [];
    return Array.from(new Set((Array.isArray(permission.memberIds) ? permission.memberIds : [])
        .map((memberUserId) => String(memberUserId || '').trim())
        .filter(Boolean)));
}

async function assertTeamMediaManagerPermissionUpdateCleared(teamId, teamData = {}) {
    const nextPermissions = teamData?.teamPermissions;
    if (!nextPermissions || !Object.prototype.hasOwnProperty.call(nextPermissions, 'teamMediaManagement')) return;

    const teamRef = doc(db, "teams", teamId);
    const teamSnap = await getDoc(teamRef);
    const existingIds = new Set(getSelectedTeamMediaManagerIds(teamSnap.exists() ? teamSnap.data()?.teamPermissions : {}));
    const addedIds = getSelectedTeamMediaManagerIds(nextPermissions)
        .filter((memberUserId) => !existingIds.has(memberUserId));

    for (const memberUserId of addedIds) {
        await assertVolunteerScreeningClearedForTeamGrant(teamId, { userId: memberUserId });
    }
}

export async function updateTeam(teamId, teamData) {
    await assertTeamMediaManagerPermissionUpdateCleared(teamId, teamData);
    if (Object.prototype.hasOwnProperty.call(teamData, 'ownerEmail')) {
        teamData.ownerEmailLower = teamData.ownerEmail ? String(teamData.ownerEmail).trim().toLowerCase() : '';
    }
    teamData.updatedAt = Timestamp.now();
    const docRef = doc(db, "teams", teamId);
    if (teamData.registrationSource === null) {
        teamData.registrationProvider = deleteField();
    }
    Object.assign(teamData, buildPublicTeamSearchFields(teamData));
    await updateDoc(docRef, teamData);
}

export async function saveTeamAvailabilityPreferences(teamId, preferences) {
    if (!teamId) throw new Error('Missing team for availability preferences');
    const normalized = normalizeAvailabilityPreferences(preferences);
    await updateTeam(teamId, { availabilityPreferences: normalized });
    return normalized;
}

function mapSnapshotWithIds(snapshot) {
    return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

function sortByFields(records, fields) {
    return [...records].sort((a, b) => {
        for (const field of fields) {
            const comparison = String(a?.[field] || '').localeCompare(String(b?.[field] || ''));
            if (comparison !== 0) return comparison;
        }
        return 0;
    });
}

export async function listOrganizationScheduleControls(teamId) {
    if (!teamId) throw new Error('Missing team for organization schedule controls');

    const [availabilitySnapshot, organizationBlackoutsSnapshot, venueBlackoutsSnapshot] = await Promise.all([
        getDocs(collection(db, `teams/${teamId}/venueAvailability`)),
        getDocs(collection(db, `teams/${teamId}/organizationBlackouts`)),
        getDocs(collection(db, `teams/${teamId}/venueBlackouts`))
    ]);

    return {
        availability: sortByFields(mapSnapshotWithIds(availabilitySnapshot), ['dayOfWeek', 'startTime', 'venueName']),
        organizationBlackouts: sortByFields(mapSnapshotWithIds(organizationBlackoutsSnapshot), ['startDate', 'endDate']),
        venueBlackouts: sortByFields(mapSnapshotWithIds(venueBlackoutsSnapshot), ['startDate', 'endDate', 'venueName'])
    };
}

export async function createVenueAvailability(teamId, availabilityData = {}) {
    if (!teamId) throw new Error('Missing team for venue availability');
    const allowedFields = {
        venueName: availabilityData.venueName,
        subVenueName: availabilityData.subVenueName,
        dayOfWeek: availabilityData.dayOfWeek,
        startTime: availabilityData.startTime,
        endTime: availabilityData.endTime,
        notes: availabilityData.notes
    };
    const docRef = await addDoc(collection(db, `teams/${teamId}/venueAvailability`), {
        ...allowedFields,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
    return docRef.id;
}

export async function createOrganizationBlackout(teamId, blackoutData = {}) {
    if (!teamId) throw new Error('Missing team for organization blackout');
    const allowedFields = {
        startDate: blackoutData.startDate,
        endDate: blackoutData.endDate,
        reason: blackoutData.reason
    };
    const docRef = await addDoc(collection(db, `teams/${teamId}/organizationBlackouts`), {
        ...allowedFields,
        scope: 'organization',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
    return docRef.id;
}

export async function createVenueBlackout(teamId, blackoutData = {}) {
    if (!teamId) throw new Error('Missing team for venue blackout');
    const allowedFields = {
        venueName: blackoutData.venueName,
        subVenueName: blackoutData.subVenueName,
        startDate: blackoutData.startDate,
        endDate: blackoutData.endDate,
        reason: blackoutData.reason
    };
    const docRef = await addDoc(collection(db, `teams/${teamId}/venueBlackouts`), {
        ...allowedFields,
        scope: 'venue',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
    return docRef.id;
}

async function listVolunteerScreeningRegistrationsForTeamGrantTarget(teamId, target = {}) {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) return [];

    let formsPromise = null;
    const loadForms = async () => {
        if (!formsPromise) formsPromise = listTeamRegistrationForms(normalizedTeamId);
        return formsPromise;
    };

    const mapRegistrationDoc = (registrationDoc, formId) => ({
        id: registrationDoc.id,
        formId,
        teamId: normalizedTeamId,
        refPath: registrationDoc.ref?.path || '',
        ...(registrationDoc.data() || {})
    });

    const registrations = await loadVolunteerScreeningTargetRegistrations(target, async ({ fieldPath, value }) => {
        const forms = await loadForms();
        if (forms.length === 0) return [];

        const registrationSnapshots = await Promise.all(forms.map(async (form) => {
            const formId = String(form?.id || '').trim();
            if (!formId) return [];

            const registrationsRef = collection(db, `teams/${normalizedTeamId}/registrationForms/${formId}/registrations`);
            const snapshot = await getDocs(query(registrationsRef, where(fieldPath, '==', value)));
            return snapshot.docs.map((registrationDoc) => mapRegistrationDoc(registrationDoc, formId));
        }));

        return registrationSnapshots.flat();
    });

    return registrations;
}

async function assertVolunteerScreeningClearedForTeamGrant(teamId, target = {}) {
    const normalizedTarget = {
        userId: String(target.userId || '').trim(),
        email: String(target.email || '').trim().toLowerCase()
    };

    if (normalizedTarget.userId && !normalizedTarget.email) {
        const profile = await getUserProfile(normalizedTarget.userId);
        normalizedTarget.email = String(profile?.email || '').trim().toLowerCase();
    }
    try {
        const registrations = await listVolunteerScreeningRegistrationsForTeamGrantTarget(teamId, normalizedTarget);
        assertVolunteerScreeningCleared(registrations, normalizedTarget);
    } catch (error) {
        console.error('Failed to access registration records for volunteer screening:', error);
        throw error;
    }
}

export async function grantScorekeeperAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for scorekeeper access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    await assertVolunteerScreeningClearedForTeamGrant(teamId, { userId: normalizedUserId });

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.scorekeeping.mode': 'selected',
        'teamPermissions.scorekeeping.memberIds': arrayUnion(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function revokeScorekeeperAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for scorekeeper access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.scorekeeping.memberIds': arrayRemove(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function grantVideographerAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for videographer access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    await assertVolunteerScreeningClearedForTeamGrant(teamId, { userId: normalizedUserId });

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.videography.mode': 'selected',
        'teamPermissions.videography.memberIds': arrayUnion(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function revokeVideographerAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for videographer access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.videography.memberIds': arrayRemove(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function grantTeamMediaManagerAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for Team Media manager access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    await assertVolunteerScreeningClearedForTeamGrant(teamId, { userId: normalizedUserId });

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.teamMediaManagement.mode': 'selected',
        'teamPermissions.teamMediaManagement.memberIds': arrayUnion(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function revokeTeamMediaManagerAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for Team Media manager access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.teamMediaManagement.memberIds': arrayRemove(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function grantStreamScoreAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for Stream & Score access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    await assertVolunteerScreeningClearedForTeamGrant(teamId, { userId: normalizedUserId });

    const docRef = doc(db, "teams", teamId);
    const teamSnap = await getDoc(docRef);
    const teamData = teamSnap.exists() ? teamSnap.data() : {};
    const currentStreamingMode = teamData?.teamPermissions?.streaming?.mode;

    const updatePayload = {
        'teamPermissions.scorekeeping.mode': 'selected',
        'teamPermissions.scorekeeping.memberIds': arrayUnion(normalizedUserId),
        'teamPermissions.streaming.memberIds': arrayUnion(normalizedUserId),
        updatedAt: Timestamp.now()
    };

    // Only force streaming mode to 'selected' if it's not currently 'all_confirmed'
    if (currentStreamingMode !== 'all_confirmed') {
        updatePayload['teamPermissions.streaming.mode'] = 'selected';
    }

    await updateDoc(docRef, updatePayload);
}

export async function revokeStreamScoreAccess(teamId, memberUserId) {
    const normalizedUserId = String(memberUserId || '').trim();
    if (!teamId) throw new Error('Missing team for Stream & Score access');
    if (!normalizedUserId) throw new Error('Team member user ID is required');

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        'teamPermissions.scorekeeping.memberIds': arrayRemove(normalizedUserId),
        'teamPermissions.streaming.memberIds': arrayRemove(normalizedUserId),
        updatedAt: Timestamp.now()
    });
}

export async function addOfficial(teamId, officialData) {
    const payload = {
        ...normalizeOfficialDraft(officialData),
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    };
    const docRef = await addDoc(collection(db, `teams/${teamId}/officials`), payload);
    return docRef.id;
}

export async function updateOfficial(teamId, officialId, officialData) {
    const payload = {
        ...normalizeOfficialDraft(officialData),
        updatedAt: Timestamp.now()
    };
    await updateDoc(doc(db, "teams", teamId, "officials", officialId), payload);
}

export async function deleteOfficial(teamId, officialId) {
    await deleteDoc(doc(db, "teams", teamId, "officials", officialId));
}

function normalizeTournamentPoolOverrideName(poolName) {
    return String(poolName || '').trim();
}

function collectTournamentPoolOverrideKeys(poolOverrides = {}, poolName, groupKey = null) {
    const normalizedPoolName = normalizeTournamentPoolOverrideName(poolName);
    if (!normalizedPoolName) return [];

    const structuredKey = buildTournamentGroupOverrideKey(groupKey);
    const keys = new Set(structuredKey ? [structuredKey] : [buildTournamentPoolOverrideKey(normalizedPoolName)]);
    Object.entries(poolOverrides || {}).forEach(([key, override]) => {
        const matchesLegacyPool = !override?.groupKey
            && normalizeTournamentPoolOverrideName(override?.poolName) === normalizedPoolName;
        const matchesGroup = groupKey
            ? normalizeTournamentPoolOverrideName(override?.groupKey) === groupKey || matchesLegacyPool
            : matchesLegacyPool;
        if (matchesGroup) {
            keys.add(key);
        }
    });
    return Array.from(keys);
}

export async function saveTournamentPoolOverride(teamId, override = {}) {
    const poolName = normalizeTournamentPoolOverrideName(override?.poolName);
    const groupKey = normalizeTournamentPoolOverrideName(override?.groupKey);
    if (!teamId || !poolName) {
        throw new Error('Missing teamId or poolName for tournament pool override');
    }

    const teamOrder = Array.isArray(override?.teamOrder)
        ? override.teamOrder.map((teamName) => String(teamName || '').trim()).filter(Boolean)
        : [];

    const teamRef = doc(db, "teams", teamId);
    const teamSnapshot = await getDoc(teamRef);
    const existingOverrides = teamSnapshot.exists() ? (teamSnapshot.data()?.tournamentPoolOverrides || {}) : {};
    const key = buildTournamentGroupOverrideKey(groupKey) || buildTournamentPoolOverrideKey(poolName);
    const updatePayload = {
        [`tournamentPoolOverrides.${key}`]: {
            poolName,
            ...(groupKey ? { groupKey } : {}),
            teamOrder,
            finalizedAt: override?.finalizedAt || Timestamp.now(),
            finalizedBy: {
                userId: override?.finalizedBy?.userId || null,
                name: override?.finalizedBy?.name || null,
                email: override?.finalizedBy?.email || null
            }
        }
    };

    collectTournamentPoolOverrideKeys(existingOverrides, poolName, groupKey)
        .filter((existingKey) => existingKey !== key)
        .forEach((existingKey) => {
            updatePayload[`tournamentPoolOverrides.${existingKey}`] = deleteField();
        });

    await updateTeam(teamId, updatePayload);
}

export async function clearTournamentPoolOverride(teamId, poolName, groupKey = null) {
    const normalizedPoolName = normalizeTournamentPoolOverrideName(poolName);
    const normalizedGroupKey = normalizeTournamentPoolOverrideName(groupKey);
    if (!teamId || !normalizedPoolName) {
        throw new Error('Missing teamId or poolName for tournament pool override clear');
    }

    const teamRef = doc(db, "teams", teamId);
    const teamSnapshot = await getDoc(teamRef);
    const existingOverrides = teamSnapshot.exists() ? (teamSnapshot.data()?.tournamentPoolOverrides || {}) : {};
    const keysToDelete = collectTournamentPoolOverrideKeys(existingOverrides, normalizedPoolName, normalizedGroupKey);
    if (!keysToDelete.length) return;

    const updatePayload = {};
    keysToDelete.forEach((key) => {
        updatePayload[`tournamentPoolOverrides.${key}`] = deleteField();
    });

    await updateTeam(teamId, updatePayload);
}

export async function addTeamAdminEmail(teamId, email) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail) {
        throw new Error('Admin email is required');
    }

    await assertVolunteerScreeningClearedForTeamGrant(teamId, { email: normalizedEmail });

    const docRef = doc(db, "teams", teamId);
    await updateDoc(docRef, {
        adminEmails: arrayUnion(normalizedEmail),
        updatedAt: Timestamp.now()
    });
}

export async function deleteTeam(teamId) {
    const userId = auth.currentUser?.uid || null;
    await updateDoc(doc(db, "teams", teamId), {
        active: false,
        deactivatedAt: Timestamp.now(),
        deactivatedBy: userId,
        updatedAt: Timestamp.now()
    });
}

// Players
function assertNoSensitivePlayerFields(playerData) {
    if (!playerData || typeof playerData !== 'object') return;
    const forbidden = [
        'birthDate', 'gender', 'grade', 'school', 'jerseySize', 'memberId', 'dominantHandFoot', 'address',
        'medicalInfo', 'medical_info', 'medicalNotes', 'medical_notes',
        'emergencyContact', 'emergency_contact', 'emergencyContactName', 'emergencyContactPhone',
        'contacts', 'contact', 'contactInfo', 'contact_info', 'contactEmail', 'contactPhone', 'contactRelation',
        'parents', 'parent', 'parentEmail', 'parentPhone', 'parentRelation',
        'guardian', 'guardians', 'guardianEmail', 'guardianPhone', 'guardianRelation',
        'householdContact', 'householdContacts', 'householdEmail', 'householdPhone', 'householdRelation',
        'photoPath'
    ];
    const present = forbidden.filter(k => Object.prototype.hasOwnProperty.call(playerData, k));
    const rosterFieldSources = ['rosterFieldValues', 'customFields', 'profileFields', 'extraFields'];
    const inspectSource = (source, sourcePath) => {
        if (!source || typeof source !== 'object') return;
        forbidden.forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(source, key)) {
                present.push(`${sourcePath}.${key}`);
            }
        });
    };
    rosterFieldSources.forEach((sourceKey) => inspectSource(playerData[sourceKey], sourceKey));
    const profile = playerData.profile;
    inspectSource(profile, 'profile');
    rosterFieldSources.forEach((sourceKey) => {
        inspectSource(profile?.[sourceKey], `profile.${sourceKey}`);
    });
    if (present.length) {
        throw new Error(`Do not write sensitive fields to public player doc: ${present.join(', ')}`);
    }
}

export async function getRosterFieldDefinitions(teamId, team = null) {
    const teamFields = team?.rosterFields || team?.rosterProfileFields || team?.playerProfileFields || team?.customRosterFields || [];

    const fieldsByKey = new Map();
    if (Array.isArray(teamFields)) {
        teamFields.forEach((field, index) => {
            try {
                const normalized = buildRosterFieldDefinitionPayload(field, index);
                fieldsByKey.set(normalized.key, { ...field, key: normalized.key });
            } catch (e) {
                // Skip malformed legacy team-level definitions.
            }
        });
    }

    try {
        const snapshot = await getDocs(collection(db, `teams/${teamId}/rosterFields`));
        snapshot.docs.forEach((docSnap) => {
            fieldsByKey.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
        });
    } catch (e) {
        console.warn('Failed to load roster field definitions from subcollection:', e);
    }

    return Array.from(fieldsByKey.values());
}

export async function saveRosterFieldDefinition(teamId, field) {
    const payload = buildRosterFieldDefinitionPayload(field);
    const fieldRef = doc(db, `teams/${teamId}/rosterFields`, payload.key);
    await setDoc(fieldRef, {
        ...payload,
        updatedAt: Timestamp.now()
    }, { merge: true });
    return { id: payload.key, ...payload };
}

export async function disableRosterFieldDefinition(teamId, fieldId) {
    await setDoc(doc(db, `teams/${teamId}/rosterFields`, fieldId), {
        key: fieldId,
        active: false,
        updatedAt: Timestamp.now()
    }, { merge: true });
}

export async function reorderRosterFieldDefinitions(teamId, fields = []) {
    const batch = writeBatch(db);
    fields.forEach((field, index) => {
        const fieldId = field.id || field.key;
        if (!fieldId) return;
        batch.set(doc(db, `teams/${teamId}/rosterFields`, fieldId), {
            key: fieldId,
            sortOrder: index,
            updatedAt: Timestamp.now()
        }, { merge: true });
    });
    await batch.commit();
}

export async function getOfficials(teamId) {
    const mapOfficial = (docSnap) => ({ id: docSnap.id, ...docSnap.data() });
    try {
        const q = query(collection(db, `teams/${teamId}/officials`), orderBy('name'));
        const snapshot = await getDocs(q);
        return snapshot.docs.map(mapOfficial);
    } catch (e) {
        const code = e?.code || '';
        if (code !== 'failed-precondition') throw e;
        const snapshot = await getDocs(collection(db, `teams/${teamId}/officials`));
        return snapshot.docs
            .map(mapOfficial)
            .sort((a, b) => String(a.name || a.displayName || a.email || '').localeCompare(String(b.name || b.displayName || b.email || '')));
    }
}

function chunkArray(values = [], chunkSize = 30) {
    const chunks = [];
    for (let index = 0; index < values.length; index += chunkSize) {
        chunks.push(values.slice(index, index + chunkSize));
    }
    return chunks;
}

export async function getOfficialsForUsers(users = []) {
    const boundedUsers = users.slice(0, ADMIN_OFFICIAL_ENRICHMENT_USER_LIMIT);
    const normalizedTargets = collectOfficialLookupTargets(boundedUsers);
    const queryTargets = collectOfficialLookupQueryTargets(boundedUsers);
    if (!normalizedTargets.emails.length && !normalizedTargets.phones.length) {
        return [];
    }

    const entries = [];
    const seenDocKeys = new Set();
    const addSnapshotEntries = (snapshot) => {
        snapshot.docs.forEach((docSnap) => {
            const teamId = docSnap.ref.parent.parent?.id || '';
            const docKey = `${teamId}:${docSnap.id}`;
            if (!teamId || seenDocKeys.has(docKey)) return;
            seenDocKeys.add(docKey);
            entries.push({
                teamId,
                official: { id: docSnap.id, ...docSnap.data() }
            });
        });
    };

    const maxChunksPerField = ADMIN_OFFICIAL_ENRICHMENT_QUERY_CEILING / 2;
    const emailQueries = chunkArray(queryTargets.emails).slice(0, maxChunksPerField).map(async (chunk) => {
        const snapshot = await getDocs(query(
            collectionGroup(db, 'officials'),
            where('email', 'in', chunk),
            limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)
        ));
        addSnapshotEntries(snapshot);
    });
    const phoneQueries = chunkArray(queryTargets.phones).slice(0, maxChunksPerField).map(async (chunk) => {
        const snapshot = await getDocs(query(
            collectionGroup(db, 'officials'),
            where('phone', 'in', chunk),
            limitQuery(ADMIN_USER_SEARCH_RESULT_LIMIT)
        ));
        addSnapshotEntries(snapshot);
    });

    await Promise.all([...emailQueries, ...phoneQueries]);
    return entries;
}

export async function getPlayers(teamId, options = {}) {
    const includeInactive = !!options.includeInactive;
    const isActivePlayer = (player) => player?.active !== false;
    // Firestore orderBy omits documents where the ordered field is missing.
    // Read the complete roster first so name-only players remain visible, then
    // keep ordering stable and human-friendly on the client.
    const snapshot = await getDocs(collection(db, `teams/${teamId}/players`));
    if (options.requireServer && snapshot.metadata?.fromCache) throw new Error('The roster could not be confirmed');
    const players = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const sorted = players.sort(compareRosterPlayers);
    return includeInactive ? sorted : sorted.filter(isActivePlayer);
}

export async function getPlayersWithPrivateRosterContacts(teamId, options = {}) {
    const players = Array.isArray(options.players)
        ? options.players
        : await getPlayers(teamId, options);
    return Promise.all(players.map(async (player) => {
        if (!player?.id) return player;
        try {
            const privateProfile = await getPlayerPrivateProfile(teamId, player.id);
            return {
                ...player,
                // Cleanup paths can contain authorization-sensitive storage
                // coordinates. Merge them only after this privileged read.
                photoPath: privateProfile?.photoPath || player?.photoPath || null,
                photoOwnershipLoaded: true,
                privateProfileRosterFields: privateProfile?.rosterFields && typeof privateProfile.rosterFields === 'object' ? privateProfile.rosterFields : {},
                privateProfileParents: Array.isArray(privateProfile?.parents) ? privateProfile.parents : [],
                privateProfileContacts: Array.isArray(privateProfile?.contacts) ? privateProfile.contacts : []
            };
        } catch (error) {
            if (error?.code === 'permission-denied') {
                return { ...player, photoOwnershipLoaded: false };
            }
            throw error;
        }
    }));
}

function playerHasRosterContactFields(player = {}) {
    return Boolean(
        (Array.isArray(player?.parents) && player.parents.length > 0) ||
        String(player?.parentEmail || '').trim() ||
        String(player?.guardianEmail || '').trim() ||
        String(player?.parentUserId || '').trim() ||
        String(player?.guardianUserId || '').trim()
    );
}

function playerHasRosterParentUserIds(player = {}) {
    const parents = Array.isArray(player?.parents) ? player.parents : [];
    const meaningfulParents = parents.filter((parent) => Boolean(
        String(parent?.userId || parent?.uid || parent?.parentUserId || parent?.accountUserId || '').trim() ||
        String(parent?.email || parent?.name || parent?.phone || parent?.relation || '').trim()
    ));
    const parentUserId = String(player?.parentUserId || '').trim();
    const guardianUserId = String(player?.guardianUserId || '').trim();
    const everyParentHasUserId = meaningfulParents.every((parent) => Boolean(
        String(parent?.userId || parent?.uid || parent?.parentUserId || parent?.accountUserId || '').trim()
    ));
    const parentEmailIsLinked = !String(player?.parentEmail || '').trim() || Boolean(parentUserId);
    const guardianEmailIsLinked = !String(player?.guardianEmail || '').trim() || Boolean(guardianUserId);
    const hasAnyUserId = meaningfulParents.some((parent) => Boolean(
        String(parent?.userId || parent?.uid || parent?.parentUserId || parent?.accountUserId || '').trim()
    )) || Boolean(parentUserId) || Boolean(guardianUserId);
    return hasAnyUserId && everyParentHasUserId && parentEmailIsLinked && guardianEmailIsLinked;
}

async function mergePlayerPrivateProfileParents(teamId, players = []) {
    const rosterPlayers = Array.isArray(players) ? players : [];
    return Promise.all(rosterPlayers.map(async (player) => {
        if (!player?.id || (playerHasRosterContactFields(player) && playerHasRosterParentUserIds(player))) return player;
        try {
            const privateProfile = await getPlayerPrivateProfile(teamId, player.id);
            const privateParents = Array.isArray(privateProfile?.parents) ? privateProfile.parents : [];
            if (privateParents.length === 0) return player;
            const privateRosterFields = privateProfile?.rosterFields && typeof privateProfile.rosterFields === 'object'
                ? privateProfile.rosterFields
                : null;
            const mergedPlayer = {
                ...player,
                privateProfileParents: privateParents
            };
            if (privateRosterFields && Object.keys(privateRosterFields).length > 0) {
                mergedPlayer.privateProfileRosterFields = privateRosterFields;
            }
            return mergedPlayer;
        } catch (error) {
            if (error?.code === 'permission-denied') return player;
            throw error;
        }
    }));
}

export async function addPlayer(teamId, playerData) {
    assertNoSensitivePlayerFields(playerData);
    playerData.createdAt = Timestamp.now();
    if (!Object.prototype.hasOwnProperty.call(playerData, 'active')) {
        playerData.active = true;
    }
    const docRef = await addDoc(collection(db, `teams/${teamId}/players`), playerData);
    return docRef.id;
}

export async function copySelectedPlayersForTeamRollover(sourceTeamId, targetTeamId, selectedPlayerIds = []) {
    const sourceId = String(sourceTeamId || '').trim();
    const targetId = String(targetTeamId || '').trim();
    const selectedIds = new Set((selectedPlayerIds || []).map(id => String(id || '').trim()).filter(Boolean));

    if (!sourceId) throw new Error('Choose a source team to copy players from.');
    if (!targetId) throw new Error('New team is required before copying players.');
    if (sourceId === targetId) throw new Error('Choose a different source team for roster rollover.');
    if (selectedIds.size === 0) return { copiedCount: 0 };

    const sourcePlayers = await getPlayers(sourceId);
    const playersToCopy = sourcePlayers.filter(player => selectedIds.has(String(player.id || '')));
    if (playersToCopy.length !== selectedIds.size) {
        throw new Error('One or more selected players could not be found on the source team. Refresh and try again.');
    }
    const playersWithPrivateRosterFields = await Promise.all(playersToCopy.map(async (player) => {
        const privateProfile = await getPlayerPrivateProfile(sourceId, player.id);
        return {
            ...player,
            privateProfileRosterFields: privateProfile?.rosterFields && typeof privateProfile.rosterFields === 'object'
                ? privateProfile.rosterFields
                : {}
        };
    }));

    const batch = writeBatch(db);
    const rolledOverAt = Timestamp.now();
    playersWithPrivateRosterFields.forEach((player) => {
        const playerCopy = buildRolloverPlayerCopy(player, sourceId, rolledOverAt);
        const privateRosterFields = buildRolloverPrivateRosterFields(player);
        assertNoSensitivePlayerFields(playerCopy);
        playerCopy.createdAt = Timestamp.now();
        const targetRef = doc(collection(db, `teams/${targetId}/players`));
        batch.set(targetRef, playerCopy);
        if (Object.keys(privateRosterFields).length > 0) {
            const privateProfileRef = doc(db, `teams/${targetId}/players/${targetRef.id}/private/profile`);
            batch.set(privateProfileRef, {
                rosterFields: privateRosterFields,
                updatedAt: rolledOverAt
            }, { merge: true });
        }
    });

    await batch.commit();
    return { copiedCount: playersToCopy.length };
}

export async function updatePlayer(teamId, playerId, playerData) {
    const publicPlayerData = { ...(playerData || {}) };
    const hasPhotoPath = Object.prototype.hasOwnProperty.call(publicPlayerData, 'photoPath');
    const photoPath = hasPhotoPath ? (publicPlayerData.photoPath || null) : undefined;
    delete publicPlayerData.photoPath;
    assertNoSensitivePlayerFields(publicPlayerData);
    const updatedAt = Timestamp.now();
    if (!hasPhotoPath) {
        await updateDoc(doc(db, `teams/${teamId}/players`, playerId), {
            ...publicPlayerData,
            updatedAt
        });
        return;
    }
    const batch = writeBatch(db);
    batch.update(doc(db, `teams/${teamId}/players`, playerId), {
        ...publicPlayerData,
        photoPath: deleteField(),
        updatedAt
    });
    batch.set(doc(db, `teams/${teamId}/players/${playerId}/private/profile`), {
        photoPath,
        updatedAt
    }, { merge: true });
    await batch.commit();
}

export async function setPlayerPrivateRosterProfileFields(teamId, playerId, rosterFields = {}, extraData = {}) {
    const privateProfileUpdate = {
        updatedAt: Timestamp.now()
    };
    if (rosterFields && typeof rosterFields === 'object' && Object.keys(rosterFields).length > 0) {
        privateProfileUpdate.rosterFields = rosterFields;
    }
    if (Array.isArray(extraData?.parents)) {
        privateProfileUpdate.parents = extraData.parents;
    }
    if (Array.isArray(extraData?.contacts)) {
        privateProfileUpdate.contacts = extraData.contacts;
    }
    if (Object.prototype.hasOwnProperty.call(extraData || {}, 'photoPath')) {
        privateProfileUpdate.photoPath = extraData.photoPath || null;
    }
    await setDoc(doc(db, `teams/${teamId}/players/${playerId}/private/profile`), privateProfileUpdate, { merge: true });
}

export async function updatePlayerWithPrivateRosterProfileFields(teamId, playerId, playerData, rosterFields = null) {
    const publicPlayerData = { ...(playerData || {}) };
    const hasPhotoPath = Object.prototype.hasOwnProperty.call(publicPlayerData, 'photoPath');
    const photoPath = hasPhotoPath ? (publicPlayerData.photoPath || null) : undefined;
    delete publicPlayerData.photoPath;
    assertNoSensitivePlayerFields(publicPlayerData);
    const updatedAt = Timestamp.now();
    const batch = writeBatch(db);
    batch.update(doc(db, `teams/${teamId}/players`, playerId), {
        ...publicPlayerData,
        ...(hasPhotoPath ? { photoPath: deleteField() } : {}),
        updatedAt
    });
    batch.set(doc(db, `teams/${teamId}/players/${playerId}/private/profile`), {
        rosterFields: rosterFields || {},
        ...(hasPhotoPath ? { photoPath } : {}),
        updatedAt
    }, { merge: true });
    await batch.commit();
}

export async function applyRosterCsvImportOperations(teamId, operations = [], options = {}) {
    const normalizedTeamId = String(teamId || '').trim();
    const plannedOperations = Array.isArray(operations) ? operations : [];
    const pendingActionId = String(options?.pendingActionId || '').trim();
    const executionUserId = String(options?.userId || '').trim();
    if (!normalizedTeamId) throw new Error('Team is required for roster import.');
    if (plannedOperations.length === 0) return [];
    // Each row uses at most two writes (player + private profile). Keep the
    // entire reviewed import below Firestore's 500-write batch ceiling so a
    // service failure cannot leave half of the roster applied.
    if (plannedOperations.length > 200) {
        throw new Error('Import at most 200 roster rows at a time.');
    }

    const batch = writeBatch(db);
    const savedOperations = plannedOperations.map((operation) => {
        const type = operation?.type;
        if (!['add', 'update', 'deactivate', 'reactivate'].includes(type)) {
            throw new Error('Roster import contains an unsupported operation.');
        }
        const payload = { ...(operation.payload || {}) };
        const hasPhotoPath = Object.prototype.hasOwnProperty.call(payload, 'photoPath');
        const photoPath = hasPhotoPath ? (payload.photoPath || null) : undefined;
        delete payload.photoPath;
        assertNoSensitivePlayerFields(payload);
        const existingPlayerId = String(operation.playerId || '').trim();
        if (type !== 'add' && !existingPlayerId) {
            throw new Error(`Roster import ${type} is missing a player.`);
        }
        const playerRef = type === 'add'
            ? existingPlayerId
                ? doc(db, `teams/${normalizedTeamId}/players`, existingPlayerId)
                : doc(collection(db, `teams/${normalizedTeamId}/players`))
            : doc(db, `teams/${normalizedTeamId}/players`, existingPlayerId);
        if (!playerRef.id) throw new Error('Roster import player is required.');

        if (type === 'update') {
            batch.update(playerRef, {
                ...payload,
                ...(hasPhotoPath ? { photoPath: deleteField() } : {}),
                updatedAt: Timestamp.now()
            });
        } else if (type === 'add') {
            batch.set(playerRef, {
                ...payload,
                number: Object.prototype.hasOwnProperty.call(payload, 'number') ? payload.number : '',
                active: Object.prototype.hasOwnProperty.call(payload, 'active') ? payload.active : true,
                createdAt: Timestamp.now()
            });
        } else if (type === 'deactivate') {
            batch.update(playerRef, {
                active: false,
                deactivatedAt: Timestamp.now(),
                updatedAt: Timestamp.now()
            });
        } else {
            batch.update(playerRef, {
                active: true,
                deactivatedAt: deleteField(),
                updatedAt: Timestamp.now()
            });
        }

        if ((type === 'add' || type === 'update') && (operation.privateRosterFields || operation.privateFamilyContacts || hasPhotoPath)) {
            const privateProfileUpdate = {
                updatedAt: Timestamp.now()
            };
            if (hasPhotoPath) {
                privateProfileUpdate.photoPath = photoPath;
            }
            if (operation.privateRosterFields && Object.keys(operation.privateRosterFields).length > 0) {
                privateProfileUpdate.rosterFields = operation.privateRosterFields;
            }
            if (Array.isArray(operation.privateFamilyContacts?.parents)) {
                privateProfileUpdate.parents = operation.privateFamilyContacts.parents;
            }
            if (Array.isArray(operation.privateFamilyContacts?.contacts)) {
                privateProfileUpdate.contacts = operation.privateFamilyContacts.contacts;
            }
            batch.set(doc(db, `teams/${normalizedTeamId}/players/${playerRef.id}/private/profile`), privateProfileUpdate, { merge: true });
        }

        return { ...operation, playerId: playerRef.id };
    });

    if (pendingActionId && executionUserId) {
        batch.set(doc(db, `teams/${normalizedTeamId}/privateAiPendingActions`, pendingActionId), {
            execution: {
                rosterApplied: true,
                rosterAppliedAt: Timestamp.now(),
                rosterAppliedBy: executionUserId
            }
        }, { merge: true });
    }
    await batch.commit();
    return savedOperations;
}

export async function deletePlayer(teamId, playerId) {
    await updateDoc(doc(db, `teams/${teamId}/players`, playerId), {
        active: false,
        deactivatedAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
}

export async function deactivatePlayer(teamId, playerId) {
    await updateDoc(doc(db, `teams/${teamId}/players`, playerId), {
        active: false,
        deactivatedAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
}

export async function reactivatePlayer(teamId, playerId) {
    await updateDoc(doc(db, `teams/${teamId}/players`, playerId), {
        active: true,
        deactivatedAt: deleteField(),
        updatedAt: Timestamp.now()
    });
}

function sortRegistrationReviews(registrations = []) {
    return [...registrations].sort((a, b) => {
        const aTime = a?.submittedAt?.toMillis ? a.submittedAt.toMillis() : (a?.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a?.submittedAt || a?.createdAt || 0).getTime());
        const bTime = b?.submittedAt?.toMillis ? b.submittedAt.toMillis() : (b?.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b?.submittedAt || b?.createdAt || 0).getTime());
        return bTime - aTime;
    });
}

export async function listTeamTrackingItems(teamId) {
    const itemsRef = collection(db, `teams/${teamId}/trackingItems`);
    const snapshot = await getDocs(itemsRef);
    return snapshot.docs
        .map((docSnap) => {
            const data = docSnap.data();
            return {
                id: docSnap.id,
                ...data,
                title: data.title || data.name || ''
            };
        })
        .filter((item) => item.active !== false && item.archived !== true && (!item.status || item.status === 'active') && (!item.scope || item.scope === 'players'))
        .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
}

export async function createTeamTrackingItem(teamId, itemData = {}) {
    const currentUserId = auth.currentUser?.uid;
    if (!currentUserId) {
        throw new Error('You must be signed in to create tracking items');
    }

    const name = String(itemData.name || itemData.title || '').trim();
    if (!name) {
        throw new Error('Tracking item title is required');
    }

    const itemsRef = collection(db, `teams/${teamId}/trackingItems`);
    const docRef = await addDoc(itemsRef, {
        teamId,
        name,
        description: itemData.description || '',
        visibility: itemData.visibility || 'private',
        status: 'active',
        active: true,
        archived: false,
        createdAt: serverTimestamp(),
        createdBy: currentUserId,
        updatedAt: serverTimestamp(),
        updatedBy: currentUserId
    });
    return docRef.id;
}

export async function listTeamTrackingStatuses(teamId, trackingItemId) {
    const statusesRef = collection(db, `teams/${teamId}/trackingItems/${trackingItemId}/memberTracking`);
    const snapshot = await getDocs(statusesRef);
    return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

export async function setTeamTrackingStatus(teamId, trackingItemId, playerId, statusData) {
    const statusRef = doc(db, `teams/${teamId}/trackingItems/${trackingItemId}/memberTracking/${playerId}`);
    await setDoc(statusRef, {
        ...statusData,
        teamId,
        trackingItemId,
        playerId,
        updatedAt: serverTimestamp()
    }, { merge: true });
}

export async function listTeamRegistrationForms(teamId) {
    if (!teamId) return [];
    const snapshot = await getDocs(collection(db, `teams/${teamId}/registrationForms`));
    return snapshot.docs
        .map((formDoc) => ({ id: formDoc.id, ...formDoc.data() }))
        .sort((a, b) => String(a.name || a.title || a.id).localeCompare(String(b.name || b.title || b.id)));
}

export async function listPublishedTeamRegistrationForms(teamId, options = {}) {
    if (!teamId) return [];
    const pageSize = Math.max(1, Math.min(100, Number(options.pageSize) || 50));
    const formsRef = collection(db, `teams/${teamId}/registrationForms`);
    const snapshots = await Promise.all([
        getDocs(query(formsRef, where('status', '==', 'published'), limit(pageSize))),
        getDocs(query(formsRef, where('published', '==', true), limit(pageSize)))
    ]);
    const formsById = new Map();
    snapshots.forEach((snapshot) => {
        snapshot.docs.forEach((formDoc) => {
            formsById.set(formDoc.id, { id: formDoc.id, ...formDoc.data() });
        });
    });
    return Array.from(formsById.values())
        .sort((a, b) => String(a.name || a.title || a.id).localeCompare(String(b.name || b.title || b.id)));
}

export async function getTeamRegistrationForm(teamId, formId) {
    if (!teamId || !formId) return null;
    const formSnap = await getDoc(doc(db, 'teams', teamId, 'registrationForms', formId));
    if (!formSnap.exists()) return null;
    return {
        id: formSnap.id,
        ...formSnap.data()
    };
}

export async function listTeamRegistrationReviews(teamId, formId, status = 'all') {
    if (!teamId || !formId) return [];
    const snapshot = await getDocs(collection(db, `teams/${teamId}/registrationForms/${formId}/registrations`));
    return sortRegistrationReviews(snapshot.docs.map((registrationDoc) => {
        const registration = {
            id: registrationDoc.id,
            formId,
            teamId,
            ...registrationDoc.data()
        };
        return {
            ...registration,
            reviewSummary: summarizeRegistration(registration)
        };
    })).filter((registration) => matchesRegistrationReviewStatus(registration, status));
}

export async function listTeamRegistrationReviewsPage(teamId, formId, { status = 'all', pageSize = 25, afterDoc = null } = {}) {
    if (!teamId || !formId) return { registrations: [], lastDoc: null, hasMore: false };
    const collectionRef = collection(db, `teams/${teamId}/registrationForms/${formId}/registrations`);
    const constraints = [];
    if (status !== 'all') {
        constraints.push(where('status', '==', status));
    }
    constraints.push(orderBy('submittedAt', 'desc'));
    constraints.push(limit(pageSize));
    if (afterDoc) {
        constraints.push(startAfter(afterDoc));
    }
    const snapshot = await getDocs(query(collectionRef, ...constraints));
    return {
        registrations: snapshot.docs.map((d) => ({ id: d.id, ...d.data() })),
        lastDoc: snapshot.docs[snapshot.docs.length - 1] || null,
        hasMore: snapshot.docs.length === pageSize
    };
}

async function getExistingGuardianUsers(guardians = []) {
    const lookups = guardians
        .map((guardian) => guardian.email)
        .filter(Boolean)
        .map(async (email) => getUserByEmail(email).catch(() => null));
    return (await Promise.all(lookups)).filter(Boolean);
}

export async function approveTeamRegistration(teamId, formId, registrationId, options = {}) {
    const currentUser = auth.currentUser;
    if (!currentUser?.uid) {
        throw new Error('You must be signed in to approve registrations');
    }
    if (!teamId || !formId || !registrationId) {
        throw new Error('Team, form, and registration are required');
    }

    const registrationRef = doc(db, `teams/${teamId}/registrationForms/${formId}/registrations`, registrationId);
    const teamRef = doc(db, 'teams', teamId);
    const [registrationSnap, teamSnap] = await Promise.all([
        getDoc(registrationRef),
        getDoc(teamRef)
    ]);
    if (!registrationSnap.exists()) throw new Error('Registration not found');
    if (!teamSnap.exists()) throw new Error('Team not found');

    const registration = { id: registrationId, formId, teamId, ...registrationSnap.data() };
    const reviewStatus = normalizeRegistrationStatus(registration.status);
    if (!['pending', 'offer-accepted'].includes(reviewStatus)) {
        throw new Error('Only pending or offer accepted registrations can be approved');
    }

    const team = { id: teamId, ...teamSnap.data() };
    const guardians = getRegistrationGuardianDrafts(registration);
    const existingGuardianUsers = await getExistingGuardianUsers(guardians);
    const existingGuardianByEmail = new Map(existingGuardianUsers.map((user) => [String(user.email || '').toLowerCase(), user]));
    const now = Timestamp.now();
    let playerRef = null;
    let existingPlayer = null;
    const selectedPlayerId = String(options.playerId || registration.linkedPlayerId || registration.playerId || '').trim();

    if (selectedPlayerId) {
        playerRef = doc(db, `teams/${teamId}/players`, selectedPlayerId);
        const playerSnap = await getDoc(playerRef);
        if (!playerSnap.exists()) throw new Error('Selected player not found');
        existingPlayer = { id: playerSnap.id, ...playerSnap.data() };
    } else {
        playerRef = doc(collection(db, `teams/${teamId}/players`));
    }

    const decision = buildRegistrationRosterDecision({
        registration,
        team,
        playerId: playerRef.id,
        rosterDestinationType: existingPlayer ? 'existing-player' : 'new-player',
        reviewer: {
            userId: currentUser.uid,
            email: currentUser.email || '',
            name: currentUser.displayName || currentUser.email || 'Admin'
        },
        now,
        decisionNote: options.decisionNote || ''
    });
    const playerDraft = getRegistrationPlayerDraft(registration);
    assertNoSensitivePlayerFields(playerDraft);

    const guardianLinks = guardians.map((guardian) => {
        const user = guardian.email ? existingGuardianByEmail.get(guardian.email) : null;
        return {
            userId: user?.id || null,
            email: guardian.email || user?.email || '',
            name: guardian.name || user?.fullName || user?.displayName || guardian.email || 'Guardian',
            relation: guardian.relation || 'Guardian',
            phone: guardian.phone || '',
            linkedAt: now,
            source: 'registration'
        };
    });
    const existingParents = Array.isArray(existingPlayer?.parents) ? existingPlayer.parents : [];
    const existingParentKeys = new Set(existingParents.map((parent) => parent?.userId || parent?.email).filter(Boolean));
    const mergedParents = [
        ...existingParents,
        ...guardianLinks.filter((guardian) => !existingParentKeys.has(guardian.userId || guardian.email))
    ];

    const batch = writeBatch(db);
    const playerUpdate = {
        ...decision.player,
        parents: mergedParents,
        updatedAt: now
    };
    if (existingPlayer) {
        batch.set(playerRef, playerUpdate, { merge: true });
    } else {
        batch.set(playerRef, {
            ...playerUpdate,
            createdAt: now
        });
    }

    batch.update(registrationRef, {
        ...decision.registrationUpdate,
        activeWaitlistDemand: false,
        linkedPlayerId: playerRef.id,
        guardianLinks,
        updatedAt: now
    });
    await batch.commit();

    return { success: true, playerId: playerRef.id, linkedGuardians: guardianLinks.length };
}

export async function updateTeamRegistrationWaitlistStatus(teamId, formId, registrationId, status, decisionNote = '') {
    const currentUser = auth.currentUser;
    if (!currentUser?.uid) {
        throw new Error('You must be signed in to manage waitlist registrations');
    }
    if (!teamId || !formId || !registrationId) {
        throw new Error('Team, form, and registration are required');
    }
    const registrationRef = doc(db, `teams/${teamId}/registrationForms/${formId}/registrations`, registrationId);
    const registrationSnap = await getDoc(registrationRef);
    if (!registrationSnap.exists()) throw new Error('Registration not found');
    const now = Timestamp.now();
    const update = buildRegistrationStatusUpdate({
        registration: { id: registrationId, formId, teamId, ...registrationSnap.data() },
        status,
        reviewer: {
            userId: currentUser.uid,
            email: currentUser.email || '',
            name: currentUser.displayName || currentUser.email || 'Admin'
        },
        now,
        decisionNote
    });
    await updateDoc(registrationRef, update);
    return { success: true, status: update.status };
}

export function extendTeamRegistrationOffer(teamId, formId, registrationId, decisionNote = '') {
    return updateTeamRegistrationWaitlistStatus(teamId, formId, registrationId, 'offer-extended', decisionNote);
}

export function acceptTeamRegistrationOffer(teamId, formId, registrationId, decisionNote = '') {
    return updateTeamRegistrationWaitlistStatus(teamId, formId, registrationId, 'offer-accepted', decisionNote);
}

export function releaseTeamRegistrationWaitlist(teamId, formId, registrationId, decisionNote = '') {
    return updateTeamRegistrationWaitlistStatus(teamId, formId, registrationId, 'released', decisionNote);
}

export async function rejectTeamRegistration(teamId, formId, registrationId, decisionNote = '') {
    const currentUser = auth.currentUser;
    if (!currentUser?.uid) {
        throw new Error('You must be signed in to reject registrations');
    }
    if (!teamId || !formId || !registrationId) {
        throw new Error('Team, form, and registration are required');
    }
    const formRef = doc(db, `teams/${teamId}/registrationForms`, formId);
    const registrationRef = doc(db, `teams/${teamId}/registrationForms/${formId}/registrations`, registrationId);
    const now = Timestamp.now();
    await runTransaction(db, async (transaction) => {
        const [registrationSnap, formSnap] = await Promise.all([
            transaction.get(registrationRef),
            transaction.get(formRef)
        ]);
        if (!registrationSnap.exists()) throw new Error('Registration not found');

        const registration = registrationSnap.data() || {};
        const currentStatus = normalizeRegistrationStatus(registration.status);
        if (currentStatus === 'rejected' && registration.registrationCapacityReleased === true) {
            return;
        }
        if (!['pending', 'waitlisted', 'offer-extended', 'offer-accepted'].includes(currentStatus)) {
            throw new Error('Only pending, waitlisted, or active offer registrations can be rejected');
        }
        const checkoutStatus = String(registration.checkoutStatus || '').trim().toLowerCase();
        const paymentStatus = String(registration.paymentStatus || '').trim().toLowerCase();
        const checkoutCreationReservationId = String(registration.checkoutCreationReservationId || '').trim();
        const checkoutCreationStartedAt = registration.checkoutCreationStartedAt;
        const checkoutCreationStartedAtMs = typeof checkoutCreationStartedAt?.toMillis === 'function'
            ? checkoutCreationStartedAt.toMillis()
            : (typeof checkoutCreationStartedAt?.seconds === 'number'
                ? checkoutCreationStartedAt.seconds * 1000
                : Number(checkoutCreationStartedAt));
        const checkoutCreationReservationIsActive = checkoutCreationReservationId
            && Number.isFinite(checkoutCreationStartedAtMs)
            && Date.now() - checkoutCreationStartedAtMs < 15 * 60 * 1000;
        if (checkoutCreationReservationIsActive
            || ['open', 'async_pending'].includes(checkoutStatus)
            || ['checkout_open', 'pending_payment'].includes(paymentStatus)) {
            throw new Error('Registration cannot be rejected while its online payment is still processing');
        }

        const selectedOption = registration.selectedOption || {};
        const countKey = String(selectedOption.countKey || selectedOption.id || '').trim();
        if (countKey && registration.registrationCapacityReleased !== true) {
            if (!formSnap.exists()) throw new Error('Registration form not found');
            const optionCounts = formSnap.data()?.registrationOptionCounts?.[countKey];
            if (!optionCounts || typeof optionCounts !== 'object') {
                throw new Error('Registration form capacity tracking is not properly configured');
            }
            const countField = currentStatus === 'pending' ? 'enrolled' : 'waitlisted';
            transaction.update(formRef, {
                [`registrationOptionCounts.${countKey}.${countField}`]: Math.max(0, Number(optionCounts[countField] || 0) - 1),
                registrationCapacityUpdateId: registrationId,
                updatedAt: now
            });
        }

        transaction.update(registrationRef, {
            status: 'rejected',
            activeWaitlistDemand: false,
            registrationCapacityReleased: true,
            capacityReleasedAt: now,
            decidedAt: now,
            decidedBy: currentUser.uid,
            decidedByName: currentUser.displayName || currentUser.email || 'Admin',
            decisionNote: String(decisionNote || '').trim(),
            updatedAt: now
        });
    });
    return { success: true };
}

/**
 * Atomically remove a parent link from the player's private profile and user grants
 * via the server-authoritative removeParentFromPlayer callable.
 */
export async function removeParentFromPlayer(teamId, playerId, parentUserId) {
    const normalizedTeamId = typeof teamId === 'string' ? teamId.trim() : '';
    const normalizedPlayerId = typeof playerId === 'string' ? playerId.trim() : '';
    const normalizedParentUserId = typeof parentUserId === 'string' ? parentUserId.trim() : '';
    if (!normalizedTeamId || !normalizedPlayerId || !normalizedParentUserId) {
        throw new Error('teamId, playerId, and parentUserId are required to remove a parent connection.');
    }
    const callable = httpsCallable(functions, 'removeParentFromPlayer');
    const response = await callable({
        teamId: normalizedTeamId,
        playerId: normalizedPlayerId,
        parentUserId: normalizedParentUserId
    });
    const data = response?.data;
    if (!data || data.ok !== true) {
        throw new Error('Parent connection removal could not be confirmed.');
    }
    return data;
}

function sortParentMembershipRequests(requests = []) {
    return [...requests].sort((a, b) => {
        const aTime = a?.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a?.createdAt || 0).getTime();
        const bTime = b?.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b?.createdAt || 0).getTime();
        return bTime - aTime;
    });
}

function getCurrentUserIdentity() {
    return {
        userId: auth.currentUser?.uid || '',
        email: (auth.currentUser?.email || '').toLowerCase().trim(),
        name: auth.currentUser?.displayName || auth.currentUser?.email || 'Parent'
    };
}

export async function createParentMembershipRequest(teamId, playerId, relation = 'Parent', { active = () => true } = {}) {
    const requester = auth.currentUser;
    const identity = getCurrentUserIdentity();
    if (!identity.userId) {
        throw new Error('You must be signed in to request parent access');
    }
    if (!teamId || !playerId) {
        throw new Error('Team and player are required');
    }

    const assertActive = () => {
        if (!active() || auth.currentUser !== requester || requester.uid !== identity.userId) {
            throw new Error('The signed-in account changed before the request was submitted');
        }
    };
    assertActive();
    const [team, players, profile] = await Promise.all([
        getTeam(teamId),
        getPlayers(teamId),
        getUserProfile(identity.userId)
    ]);
    assertActive();
    const player = (players || []).find((entry) => entry.id === playerId);

    if (!team || !player) {
        throw new Error('Team or player not found');
    }

    const alreadyLinked = (Array.isArray(profile?.parentOf) ? profile.parentOf : []).some((link) => (
        link?.teamId === teamId && link?.playerId === playerId
    ));
    if (alreadyLinked) {
        throw new Error('You already have access to this player');
    }

    const requestId = buildParentMembershipRequestId(identity.userId, playerId);
    const requestRef = doc(db, `teams/${teamId}/membershipRequests`, requestId);
    const existingSnap = await getDoc(requestRef);
    assertActive();
    if (existingSnap.exists()) {
        const existingData = existingSnap.data() || {};
        if (existingData.status === 'pending') {
            throw new Error('A request for this player is already pending');
        }
        if (existingData.status === 'approved') {
            throw new Error('This player access request was already approved');
        }
    }

    const now = Timestamp.now();
    const requesterName = profile?.fullName || profile?.displayName || identity.name;
    await setDoc(requestRef, {
        requesterUserId: identity.userId,
        requesterEmail: identity.email || profile?.email || null,
        requesterName: requesterName || 'Parent',
        teamId,
        teamName: team.name || null,
        playerId,
        playerName: player.name || null,
        playerNumber: player.number || null,
        relation: relation || 'Parent',
        status: 'pending',
        createdAt: existingSnap.exists() ? (existingSnap.data()?.createdAt || now) : now,
        updatedAt: now,
        decidedAt: null,
        decidedBy: null,
        decidedByName: null,
        decisionNote: null
    }, { merge: false });

    return { success: true, requestId };
}

export async function listMyParentMembershipRequests(userId) {
    if (!userId) return [];
    const snapshot = await getDocs(query(
        collectionGroup(db, 'membershipRequests'),
        where('requesterUserId', '==', userId)
    ));
    return sortParentMembershipRequests(snapshot.docs.map((requestDoc) => ({
        id: requestDoc.id,
        ...requestDoc.data()
    })));
}

export async function listTeamParentMembershipRequests(teamId) {
    if (!teamId) return [];
    const snapshot = await getDocs(collection(db, `teams/${teamId}/membershipRequests`));
    return sortParentMembershipRequests(snapshot.docs.map((requestDoc) => ({
        id: requestDoc.id,
        ...requestDoc.data()
    })));
}

export async function approveParentMembershipRequest(teamId, requestId, decisionNote = '') {
    const currentUser = auth.currentUser;
    if (!currentUser?.uid) {
        throw new Error('You must be signed in to approve parent access');
    }

    const requestRef = doc(db, `teams/${teamId}/membershipRequests`, requestId);
    await runTransaction(db, async (transaction) => {
        const requestSnap = await transaction.get(requestRef);
        if (!requestSnap.exists()) {
            throw new Error('Request not found');
        }

        const requestData = requestSnap.data() || {};
        const requestUpdate = buildParentMembershipRequestUpdate({
            currentStatus: requestData.status,
            nextStatus: 'approved',
            decidedBy: currentUser.uid,
            decidedByName: currentUser.displayName || currentUser.email || 'Coach',
            decisionNote
        });

        const teamRef = doc(db, 'teams', teamId);
        const playerRef = doc(db, `teams/${teamId}/players`, requestData.playerId);
        const [teamSnap, playerSnap] = await Promise.all([
            transaction.get(teamRef),
            transaction.get(playerRef)
        ]);

        if (!teamSnap.exists() || !playerSnap.exists()) {
            throw new Error('Team or player not found');
        }

        const player = { id: playerSnap.id, ...(playerSnap.data() || {}) };
        const currentParents = Array.isArray(player.parents) ? player.parents : [];
        const hasParentEntry = currentParents.some((parent) => parent?.userId === requestData.requesterUserId);
        const now = Timestamp.now();

        transaction.set(playerRef, {
            parents: hasParentEntry ? currentParents : [...currentParents, {
                userId: requestData.requesterUserId,
                email: requestData.requesterEmail || 'pending',
                relation: requestData.relation || null,
                addedAt: now
            }],
            updatedAt: now
        }, { merge: true });
        transaction.update(requestRef, {
            ...requestUpdate,
            updatedAt: now,
            decidedAt: now
        });
    });

    return { success: true };
}

export async function denyParentMembershipRequest(teamId, requestId, decisionNote = '') {
    const currentUser = auth.currentUser;
    if (!currentUser?.uid) {
        throw new Error('You must be signed in to deny parent access');
    }

    const requestRef = doc(db, `teams/${teamId}/membershipRequests`, requestId);
    await runTransaction(db, async (transaction) => {
        const requestSnap = await transaction.get(requestRef);
        if (!requestSnap.exists()) {
            throw new Error('Request not found');
        }

        const requestData = requestSnap.data() || {};
        const requestUpdate = buildParentMembershipRequestUpdate({
            currentStatus: requestData.status,
            nextStatus: 'denied',
            decidedBy: currentUser.uid,
            decidedByName: currentUser.displayName || currentUser.email || 'Coach',
            decisionNote
        });
        const now = Timestamp.now();
        transaction.update(requestRef, {
            ...requestUpdate,
            updatedAt: now,
            decidedAt: now
        });
    });

    return { success: true };
}

// Games
function toComparableGameDate(value) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value?.toDate === 'function') {
        const date = value.toDate();
        return Number.isNaN(date?.getTime?.()) ? null : date;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isGameWithinDateRange(game, startDate, endDate) {
    if (!startDate && !endDate) return true;
    if (recurringPracticeMasterMayOverlapDateRange(game, startDate, endDate)) return true;
    const date = toComparableGameDate(game?.date);
    if (!date) return true; // Keep undated/legacy games rather than silently dropping them.
    if (startDate && date < startDate) return false;
    if (endDate && date > endDate) return false;
    return true;
}

function isRecurringPracticeMasterGame(game) {
    return game?.type === 'practice' && game?.isSeriesMaster === true && Boolean(game?.recurrence);
}

function recurringPracticeMasterMayOverlapDateRange(game, startDate, endDate) {
    if (!isRecurringPracticeMasterGame(game) || (!startDate && !endDate)) return false;
    const firstDate = toComparableGameDate(game?.date);
    const untilDate = toComparableGameDate(game?.recurrence?.until || game?.recurrence?.endDate || game?.recurrence?.untilDate);
    if (endDate && firstDate && firstDate > endDate) return false;
    if (startDate && untilDate && untilDate < startDate) return false;
    return true;
}

function mergeGamesById(primaryGames, supplementalGames = []) {
    const gamesById = new Map();
    [...(Array.isArray(primaryGames) ? primaryGames : []), ...(Array.isArray(supplementalGames) ? supplementalGames : [])]
        .forEach(game => {
            const id = String(game?.id || game?.gameId || '').trim();
            if (!id || gamesById.has(id)) return;
            gamesById.set(id, game);
        });
    return Array.from(gamesById.values());
}

function isPermissionDeniedError(error) {
    const code = String(error?.code || '').toLowerCase();
    return code === 'permission-denied' || code.endsWith('/permission-denied');
}

function toPublicProjectionDate(value) {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) return undefined;
    return value.toISOString().slice(0, 10);
}

function shiftPublicProjectionDate(value, yearOffset) {
    const shifted = new Date(value);
    const targetYear = shifted.getUTCFullYear() + yearOffset;
    const month = shifted.getUTCMonth();
    const day = shifted.getUTCDate();
    shifted.setUTCDate(1);
    shifted.setUTCFullYear(targetYear);
    shifted.setUTCMonth(month);
    const lastDay = new Date(Date.UTC(targetYear, month + 1, 0)).getUTCDate();
    shifted.setUTCDate(Math.min(day, lastDay));
    return shifted;
}

function getPublicProjectionRange(options = {}) {
    let fromDate = options?.startDate instanceof Date && !Number.isNaN(options.startDate.getTime())
        ? options.startDate
        : null;
    let toDate = options?.endDate instanceof Date && !Number.isNaN(options.endDate.getTime())
        ? options.endDate
        : null;
    if (!fromDate && !toDate) {
        const now = new Date();
        fromDate = shiftPublicProjectionDate(now, -7);
        toDate = shiftPublicProjectionDate(now, 2);
    } else if (fromDate && !toDate) {
        toDate = shiftPublicProjectionDate(fromDate, 9);
    } else if (!fromDate && toDate) {
        fromDate = shiftPublicProjectionDate(toDate, -9);
    }
    return {
        from: toPublicProjectionDate(fromDate),
        to: toPublicProjectionDate(toDate)
    };
}

const PUBLIC_DIAMOND_UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PUBLIC_DIAMOND_SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/;
const PUBLIC_DIAMOND_COVERAGE_STATUSES = new Set(['complete', 'partial', 'not_collected']);
const PUBLIC_DIAMOND_PLAYER_STAT_IDS = new Set(DIAMOND_PLAYER_STAT_CATALOG.map(({ id }) => id));

function exactPublicDiamondResourceId(value) {
    return typeof value === 'string'
        && value.length >= 1
        && value.length <= 128
        && value === value.trim()
        && value !== '.'
        && value !== '..'
        && !value.includes('/')
        && !/[\u0000-\u001f\u007f]/.test(value)
        ? value
        : '';
}

function decodePublicDiamondSharedGameId(gameId) {
    if (typeof gameId !== 'string' || !gameId.startsWith('shared_')) return '';
    let path;
    try {
        path = decodeURIComponent(gameId.slice('shared_'.length));
    } catch {
        return '';
    }
    const segments = path.split('/');
    return segments.length === 4
        && ['organizations', 'tournaments'].includes(segments[0])
        && segments[2] === 'sharedGames'
        && segments.every((segment) => exactPublicDiamondResourceId(segment))
        && `shared_${encodeURIComponent(path)}` === gameId
        ? path
        : '';
}

function mapExactPublicDiamondOpponentStats(value, sourceRevision) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const entries = Object.entries(value);
    if (entries.length > 100) return null;
    const result = {};
    for (const [rawId, rawStats] of entries) {
        const playerId = exactPublicDiamondResourceId(rawId);
        if (
            !playerId
            || playerId !== rawId
            || !rawStats
            || typeof rawStats !== 'object'
            || Array.isArray(rawStats)
            || exactPublicDiamondResourceId(rawStats.playerId) !== playerId
            || rawStats.diamondSourceRevision !== sourceRevision
            || !rawStats.diamondCoverage
            || typeof rawStats.diamondCoverage !== 'object'
            || Array.isArray(rawStats.diamondCoverage)
        ) return null;
        const coverageEntries = Object.entries(rawStats.diamondCoverage);
        if (
            coverageEntries.length === 0
            || coverageEntries.length > 32
            || coverageEntries.some(([family, status]) => (
                !/^[a-z0-9][a-z0-9_]{0,63}$/.test(family)
                || !PUBLIC_DIAMOND_COVERAGE_STATUSES.has(status)
            ))
        ) return null;
        const mapped = {
            playerId,
            diamondCoverage: Object.fromEntries(coverageEntries),
            diamondSourceRevision: sourceRevision
        };
        if (typeof rawStats.name === 'string' && rawStats.name.length <= 160) mapped.name = rawStats.name;
        if (typeof rawStats.number === 'string' && rawStats.number.length <= 32) mapped.number = rawStats.number;
        if (typeof rawStats.photoUrl === 'string' && rawStats.photoUrl.length <= 2048) {
            try {
                const photoUrl = new URL(rawStats.photoUrl);
                if (
                    ['https:', 'http:'].includes(photoUrl.protocol)
                    && !photoUrl.username
                    && !photoUrl.password
                ) mapped.photoUrl = photoUrl.toString();
            } catch {
                // Invalid presentation metadata is omitted, never reflected.
            }
        }
        Object.entries(rawStats).forEach(([key, statValue]) => {
            if (!PUBLIC_DIAMOND_PLAYER_STAT_IDS.has(key)) return;
            if (typeof statValue === 'number' && Number.isFinite(statValue) && statValue >= 0) {
                mapped[key] = statValue;
            } else if (key === 'innings_pitched' && typeof statValue === 'string' && /^\d+\.[012]$/.test(statValue)) {
                mapped[key] = statValue;
            }
        });
        result[playerId] = mapped;
    }
    return result;
}

function mapExactPublicDiamondEnvelope(game = {}, teamId = '') {
    if (game?.trackingEngine !== 'diamond-v2') return null;
    const sharedGamePath = decodePublicDiamondSharedGameId(game.id);
    const isSharedGame = game.isSharedGame === true;
    if (Boolean(sharedGamePath) !== isSharedGame) return null;
    const id = isSharedGame
        ? (typeof game.id === 'string' && game.id.length <= 1000 ? game.id : '')
        : exactPublicDiamondResourceId(game.id);
    const statTrackerConfigId = exactPublicDiamondResourceId(game.statTrackerConfigId);
    const status = game.diamondProjectionStatus;
    const instanceId = game.diamondScorebookInstanceId;
    const sourceRevision = game.diamondProjectionRevision;
    const checkpointHash = game.diamondProjectionCheckpointHash;
    const statConfigSnapshotHash = game.diamondStatConfigSnapshotHash;
    const projectionHash = game.diamondProjectionHash;
    if (
        !id
        || !statTrackerConfigId
        || !['current', 'complete'].includes(status)
        || game.diamondProjectionComplete !== true
        || typeof instanceId !== 'string'
        || !PUBLIC_DIAMOND_UUID_V4_PATTERN.test(instanceId)
        || !Number.isSafeInteger(sourceRevision)
        || sourceRevision < 0
        || typeof checkpointHash !== 'string'
        || !PUBLIC_DIAMOND_SHA256_PATTERN.test(checkpointHash)
        || typeof statConfigSnapshotHash !== 'string'
        || !PUBLIC_DIAMOND_SHA256_PATTERN.test(statConfigSnapshotHash)
        || typeof projectionHash !== 'string'
        || !PUBLIC_DIAMOND_SHA256_PATTERN.test(projectionHash)
    ) return null;

    let readTeamId = teamId;
    let readGameId = id;
    const sourceBinding = {};
    if (isSharedGame) {
        const sourceTeamId = exactPublicDiamondResourceId(game.diamondSourceTeamId);
        const sourceGameId = exactPublicDiamondResourceId(game.diamondSourceGameId);
        // Public player/team projections are source-oriented. Do not map an
        // opponent team's source projection onto this viewing team's report.
        if (!sourceTeamId || sourceTeamId !== teamId || !sourceGameId) return null;
        readTeamId = sourceTeamId;
        readGameId = sourceGameId;
        sourceBinding.diamondSourceTeamId = sourceTeamId;
        sourceBinding.diamondSourceGameId = sourceGameId;
    } else if (
        Object.prototype.hasOwnProperty.call(game, 'diamondSourceTeamId')
        || Object.prototype.hasOwnProperty.call(game, 'diamondSourceGameId')
    ) {
        return null;
    }

    const identity = {
        statTrackerConfigId,
        diamondProjectionStatus: status,
        diamondProjectionComplete: true,
        diamondScorebookInstanceId: instanceId,
        diamondProjectionRevision: sourceRevision,
        diamondProjectionCheckpointHash: checkpointHash,
        diamondStatConfigSnapshotHash: statConfigSnapshotHash,
        diamondProjectionHash: projectionHash,
        ...sourceBinding
    };
    const teamStats = game.diamondPublicTeamStats;
    if (
        !teamStats
        || typeof teamStats !== 'object'
        || Array.isArray(teamStats)
        || teamStats.teamId !== readTeamId
        || teamStats.diamondGameId !== readGameId
        || teamStats.instanceId !== instanceId
        || teamStats.diamondScorebookInstanceId !== instanceId
        || teamStats.projectionGeneration !== instanceId
        || teamStats.sourceRevision !== sourceRevision
        || teamStats.checkpointHash !== checkpointHash
        || teamStats.statConfigSnapshotHash !== statConfigSnapshotHash
        || teamStats.projectionHash !== projectionHash
    ) return null;
    const teamStatsResolution = resolveDiamondPublicTeamStatDocument({
        game: {
            ...game,
            ...identity,
            id: readGameId,
            gameId: readGameId,
            teamId: readTeamId
        }
    });
    if (teamStatsResolution.status !== 'complete' || !teamStatsResolution.document) return null;
    const opponentStats = mapExactPublicDiamondOpponentStats(game.opponentStats, sourceRevision);
    if (opponentStats === null) return null;
    return {
        ...identity,
        opponentStats,
        diamondPublicTeamStats: teamStatsResolution.document
    };
}

function mapPublicGameProjection(game = {}, teamId = '', exactReportScores = false) {
    const startsAt = game?.startsAt ? new Date(game.startsAt) : null;
    const endsAt = game?.endsAt ? new Date(game.endsAt) : null;
    const liveResetAt = game?.liveResetAt ? new Date(game.liveResetAt) : null;
    const isHome = game?.isHome !== false;
    const teamScore = Number.isFinite(game?.teamScore) ? game.teamScore : null;
    const opponentScore = Number.isFinite(game?.opponentScore) ? game.opponentScore : null;
    const exactDiamondEnvelope = mapExactPublicDiamondEnvelope(game, teamId);
    const projectedSharedGame = game?.isSharedGame === true
        && Boolean(decodeSharedGameSyntheticId(String(game?.id || '')));
    const projection = {
        id: String(game?.id || ''),
        teamId,
        type: 'game',
        date: startsAt && !Number.isNaN(startsAt.getTime()) ? startsAt : null,
        endDate: endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt : null,
        opponent: String(game?.opponent || 'TBD'),
        location: String(game?.location || ''),
        isHome,
        status: Object.prototype.hasOwnProperty.call(game, 'sourceStatus')
            ? String(game?.sourceStatus || '')
            : String(game?.status || 'scheduled'),
        liveStatus: Object.prototype.hasOwnProperty.call(game, 'liveStatus')
            ? String(game?.liveStatus || '')
            : String(game?.status || 'scheduled'),
        // This mapper reconstructs venue fields from explicit team/opponent totals.
        scoreOrientation: 'venue',
        homeScore: isHome ? teamScore : opponentScore,
        awayScore: isHome ? opponentScore : teamScore,
        summary: game?.summary || null,
        publicSummary: game?.summary || null,
        videoUrl: game?.videoUrl || null,
        ...(typeof game?.hasRecordedReplay === 'boolean'
            ? { hasRecordedReplay: game.hasRecordedReplay }
            : {}),
        seasonLabel: game?.seasonLabel || null,
        competitionType: game?.competitionType || null,
        countsTowardSeasonRecord: game?.countsTowardSeasonRecord !== false,
        tournament: game?.tournament || null,
        opponentStats: game?.trackingEngine === 'diamond-v2'
            ? (exactDiamondEnvelope?.opponentStats || {})
            : (game?.opponentStats || {}),
        teamName: game?.teamName || null,
        homeTeamName: game?.homeTeamName || null,
        sport: game?.sport || null,
        ...(game?.trackingEngine === 'diamond-v2'
            ? { trackingEngine: 'diamond-v2' }
            : {}),
        ...(exactDiamondEnvelope || {}),
        teamPhotoUrl: game?.teamPhotoUrl || null,
        homeTeamPhoto: game?.homeTeamPhoto || game?.teamPhotoUrl || null,
        opponentTeamPhoto: game?.opponentTeamPhoto || null,
        statSheetPhotoUrl: game?.statSheetPhotoUrl || null,
        liveResetAt: liveResetAt && !Number.isNaN(liveResetAt.getTime()) ? liveResetAt : null,
        liveResetEventId: typeof game?.liveResetEventId === 'string'
            ? game.liveResetEventId.trim().slice(0, 128)
            : '',
        isSharedGame: projectedSharedGame,
        isPublicProjection: true
    };
    if (exactReportScores) {
        const terminal = game.status === 'postponed' && game.reportTerminalStatus === 'completed'
            ? 'completed' : game.status;
        if (terminal === 'completed' || terminal === 'cancelled') {
            Object.defineProperty(projection, publicReportTerminalStatus, { value: terminal });
        }
    }
    return projection;
}

function markCanonicalGameProjectionProvenance(game) {
    if (!game || typeof game !== 'object') return game;
    return {
        ...game,
        // This marker is trusted only when this module constructs a sanitized
        // callable projection through mapPublicGameProjection(). A canonical
        // Firestore document cannot opt itself into projection-only behavior.
        isPublicProjection: false
    };
}

function getSourceOwnedDiamondSharedReportHydrationMode(data, teamId, gameId) {
    const visibility = typeof data?.visibility === 'string'
        ? data.visibility.trim().toLowerCase()
        : '';
    const status = typeof data?.status === 'string' ? data.status.trim().toLowerCase() : '';
    const liveStatus = typeof data?.liveStatus === 'string' ? data.liveStatus.trim().toLowerCase() : '';
    if (
        !decodePublicDiamondSharedGameId(gameId)
        || data?.trackingEngine !== 'diamond-v2'
        || exactPublicDiamondResourceId(data?.diamondSourceTeamId) !== teamId
        || !exactPublicDiamondResourceId(data?.diamondSourceGameId)
        || visibility === 'private'
        || data?.isPrivate === true
        || data?.private === true
        || data?.deleted === true
        || data?.isDeleted === true
        || status === 'deleted'
        || liveStatus === 'deleted'
    ) return '';
    const hasExplicitPublicMarker = visibility === 'public'
        || data.isPublic === true
        || data.public === true
        || data.shareable === true
        || data.isShareable === true
        || data.publicCalendar === true;
    // Public teams commonly omit a per-game visibility marker. Probe the
    // server-authoritative exact projection for those source-owned shared
    // games, but preserve the directly authorized private result when the
    // server says the unmarked game is not public.
    return hasExplicitPublicMarker ? 'required' : 'probe';
}

function normalizeTournamentStandingsGroups(options = {}) {
    const rawTournamentGroups = Array.isArray(options?.tournamentGroups)
        ? options.tournamentGroups
        : options?.tournamentGroup ? [options.tournamentGroup] : [];
    const tournamentGroupsByKey = new Map();
    rawTournamentGroups.forEach((group) => {
        if (!group || typeof group !== 'object') return;
        const normalized = {
            poolName: String(group.poolName || '').trim(),
            divisionName: String(group.divisionName || group.division || '').trim()
        };
        if (!normalized.poolName && !normalized.divisionName) return;
        tournamentGroupsByKey.set(JSON.stringify([normalized.divisionName, normalized.poolName]), normalized);
    });
    return Array.from(tournamentGroupsByKey.values());
}

async function getPublicGamesProjection(teamId, options = {}) {
    const callable = httpsCallable(functions, 'getPublicTeamGamesProjection');
    const range = getPublicProjectionRange(options);
    const pages = await getAllPublicProjectionPages(callable, {
        teamId,
        from: range.from,
        to: range.to,
        limit: 500
    }, 'games');
    const games = pages
        .map((game) => mapPublicGameProjection(game, teamId))
        .filter((game) => game.id && game.date);
    const tournamentGroups = normalizeTournamentStandingsGroups(options);
    return tournamentGroups.length
        ? games.filter((game) => tournamentGroups.some((group) => matchesTournamentStandingsGroup(game, group)))
        : games;
}

export async function getPublicTeamCalendarEvents(teamId, options = {}) {
    const callable = httpsCallable(functions, 'getPublicTeamCalendarProjection');
    const range = getPublicProjectionRange(options);
    const pages = await getAllPublicProjectionPages(callable, {
        teamId,
        from: range.from,
        to: range.to,
        limit: 500
    }, 'events');
    return pages
        .map((event) => {
            const startsAt = event?.startsAt ? new Date(event.startsAt) : null;
            const endsAt = event?.endsAt ? new Date(event.endsAt) : null;
            if (!startsAt || Number.isNaN(startsAt.getTime())) return null;
            const type = event?.type === 'practice' ? 'practice' : 'game';
            const status = String(event?.status || 'scheduled').toUpperCase();
            const summary = type === 'practice'
                ? String(event?.title || 'Practice')
                : `vs. ${String(event?.opponent || 'TBD')}`;
            return {
                id: String(event?.id || ''),
                uid: String(event?.id || ''),
                type,
                dtstart: startsAt,
                dtend: endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt : null,
                summary,
                location: String(event?.location || 'TBD'),
                status,
                isPublicProjection: true
            };
        })
        .filter(Boolean);
}

async function getAllPublicProjectionPages(callable, request, itemKey) {
    const items = [];
    const seenCursors = new Set();
    let cursor = null;
    do {
        const response = await callable(cursor ? { ...request, cursor } : request);
        const data = response?.data || {};
        if (Array.isArray(data[itemKey])) items.push(...data[itemKey]);
        if (data?.range?.truncated !== true) break;
        cursor = typeof data.nextCursor === 'string' ? data.nextCursor : '';
        if (!cursor || seenCursors.has(cursor)) {
            throw new Error(`Public ${itemKey} projection pagination did not provide a usable cursor.`);
        }
        seenCursors.add(cursor);
    } while (cursor);
    return items;
}

async function getPublicGameProjection(teamId, gameId, options = {}) {
    const exact = options.exactReportScores === true;
    const sharedPath = exact ? decodeSharedGameSyntheticId(gameId) : null;
    if (sharedPath) gameId = buildSharedGameSyntheticId(sharedPath);
    const callable = httpsCallable(functions, 'getPublicGameProjection');
    try {
        const response = await callable({ teamId, gameId, ...(exact ? { exactReportScores: true } : {}) });
        const item = response?.data?.item;
        if (exact && (!item || typeof item.startsAt !== 'string' || !Number.isFinite(Date.parse(item.startsAt))
            || typeof item.isHome !== 'boolean' || !['scheduled', 'live', 'completed', 'cancelled', 'postponed'].includes(item.status)
            || !['sourceStatus', 'liveStatus'].every(key => Object.hasOwn(item, key)
                && (item[key] === null || typeof item[key] === 'string'))
            || (sharedPath && item.isSharedGame !== true))) throw unverifiedReportGame();
        if (!item) return null;
        if (response.data.item.id !== gameId) {
            const mismatch = new Error('The public game projection did not match the requested game.');
            mismatch.code = 'public-game-projection-mismatch';
            throw mismatch;
        }
        return mapPublicGameProjection(item, teamId, exact);
    } catch (error) {
        if (String(error?.code || '').endsWith('/not-found') || error?.code === 'not-found') {
            return null;
        }
        throw error;
    }
}

async function getRecurringPracticeMastersForDateRange(gamesRef, startDate, endDate, options = {}) {
    if (!startDate && !endDate) return [];
    const snapshot = requireServerGameSnapshot(
        await getDocs(query(gamesRef, where("isSeriesMaster", "==", true))),
        options?.requireServerSnapshot === true
    );
    return snapshot.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .filter(game => recurringPracticeMasterMayOverlapDateRange(game, startDate, endDate));
}

// Pass { startDate, endDate } (Date objects) to window ordinary schedule reads.
// Direct tournament details pass { tournamentGroup } so standings load every
// matching pool/division game through equality queries without scanning a
// team's entire multi-season history (#2034).
// Called with no options this preserves the original full-collection behavior.
export async function getGames(teamId, options = {}) {
    const startDate = options?.startDate ?? null;
    const endDate = options?.endDate ?? null;
    const requireCompleteSharedGames = options?.requireCompleteSharedGames === true;
    const tournamentGroups = normalizeTournamentStandingsGroups(options);
    const hasTournamentGroup = tournamentGroups.length > 0;
    let preferredProjectionError = null;
    if (options?.preferPublicProjection === true && !hasTournamentGroup && !requireCompleteSharedGames) {
        try {
            return await getPublicGamesProjection(teamId, options);
        } catch (projectionError) {
            if (!isPublicProjectionTransportFallbackError(projectionError)) {
                throw projectionError;
            }
            preferredProjectionError = projectionError;
        }
    }
    const gamesRef = getTeamGameCollectionRef(teamId);
    let teamGames = [];
    const rangeConstraints = [];
    if (startDate instanceof Date) rangeConstraints.push(where("date", ">=", Timestamp.fromDate(startDate)));
    if (endDate instanceof Date) rangeConstraints.push(where("date", "<=", Timestamp.fromDate(endDate)));
    try {
        if (hasTournamentGroup) {
            const groupGames = await Promise.all(tournamentGroups.map(async (tournamentGroup) => {
                if (tournamentGroup.poolName) {
                    const snapshot = requireServerGameSnapshot(
                        await getDocs(query(gamesRef, where("tournament.poolName", "==", tournamentGroup.poolName))),
                        requireCompleteSharedGames
                    );
                    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                }
                const snapshots = (await Promise.all([
                    getDocs(query(gamesRef, where("tournament.divisionName", "==", tournamentGroup.divisionName))),
                    getDocs(query(gamesRef, where("tournament.division", "==", tournamentGroup.divisionName)))
                ])).map((snapshot) => requireServerGameSnapshot(snapshot, requireCompleteSharedGames));
                return mergeGamesById(
                    snapshots[0].docs.map(doc => ({ id: doc.id, ...doc.data() })),
                    snapshots[1].docs.map(doc => ({ id: doc.id, ...doc.data() }))
                );
            }));
            teamGames = groupGames.reduce((merged, games) => mergeGamesById(merged, games), []);
        } else {
            const snapshot = requireServerGameSnapshot(
                await getDocs(query(gamesRef, ...rangeConstraints, orderBy("date"))),
                requireCompleteSharedGames
            );
            teamGames = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        }
    } catch (error) {
        if (requireCompleteSharedGames && isGameInventoryCacheOnlyError(error)) throw error;
        if (isPermissionDeniedError(error)) {
            if (preferredProjectionError) throw preferredProjectionError;
            return getPublicGamesProjection(teamId, options);
        }
        // Tournament group equality queries use single fields and need no
        // composite index. Never replace them with an unbounded history read.
        if (hasTournamentGroup) throw error;
        // Fallback when indexes are still building or unavailable: read the
        // collection and apply the range client-side so results stay correct.
        const snapshot = requireServerGameSnapshot(
            await getDocs(gamesRef),
            requireCompleteSharedGames
        );
        teamGames = snapshot.docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(game => isGameWithinDateRange(game, startDate, endDate));
    }
    if (!hasTournamentGroup && (startDate || endDate)) {
        try {
            const recurringMasters = await getRecurringPracticeMastersForDateRange(gamesRef, startDate, endDate, {
                requireServerSnapshot: requireCompleteSharedGames
            });
            teamGames = mergeGamesById(teamGames, recurringMasters);
        } catch (error) {
            if (requireCompleteSharedGames && isGameInventoryCacheOnlyError(error)) throw error;
            console.warn('[getGames] Failed to load recurring practice masters for team', teamId, error);
        }
    }

    let sharedGames = [];
    try {
        sharedGames = await getSharedGamesForTeam(teamId, {
            startDate,
            endDate,
            requireComplete: hasTournamentGroup || requireCompleteSharedGames,
            requireServerSnapshots: requireCompleteSharedGames
        });
    } catch (error) {
        if (hasTournamentGroup || requireCompleteSharedGames) throw error;
        console.warn('[getGames] Failed to load shared games for team', teamId, error);
    }

    const merged = mergeGamesForTeam(teamGames, sharedGames, teamId);
    if (hasTournamentGroup) {
        return merged.filter(game => tournamentGroups.some((group) => matchesTournamentStandingsGroup(game, group)));
    }
    return (startDate || endDate)
        ? merged.filter(game => isGameWithinDateRange(game, startDate, endDate))
        : merged;
}

export async function getOfficiatingGames(teamId, user = auth.currentUser) {
    const uid = String(user?.uid || '').trim();
    const email = String(user?.email || '').trim().toLowerCase();
    if (!teamId || (!uid && !email)) return [];
    const gamesRef = getTeamGameCollectionRef(teamId);
    const queries = [];
    if (uid) {
        queries.push(query(gamesRef, where('officiatingAuthorizedUserIds', 'array-contains', uid)));
    }
    if (email) {
        queries.push(query(gamesRef, where('officiatingAuthorizedEmails', 'array-contains', email)));
    }
    const snapshots = await Promise.all(queries.map((officialQuery) => getDocs(officialQuery)));
    const gamesById = new Map();
    snapshots.forEach((snapshot) => {
        snapshot.docs.forEach((gameDoc) => {
            gamesById.set(gameDoc.id, { id: gameDoc.id, ...gameDoc.data() });
        });
    });
    return Array.from(gamesById.values())
        .sort((left, right) => (toComparableGameDate(left?.date)?.getTime() || 0) - (toComparableGameDate(right?.date)?.getTime() || 0));
}

export async function getAggregatedStatsForGames(teamId, gameIds) {
    const totalsByPlayer = {};
    const validGameIds = Array.isArray(gameIds) ? gameIds.filter(Boolean) : [];
    if (validGameIds.length === 0) return totalsByPlayer;

    const snapshots = await Promise.all(
        validGameIds.map(gameId =>
            getDocs(getGameSubcollectionRef(teamId, gameId, 'aggregatedStats'))
        )
    );

    snapshots.forEach((snap) => {
        snap.forEach((docSnap) => {
            const data = docSnap.data() || {};
            const stats = data.stats || {};
            const playerId = docSnap.id;
            if (!totalsByPlayer[playerId]) {
                totalsByPlayer[playerId] = {};
            }
            Object.entries(stats).forEach(([key, value]) => {
                const num = typeof value === 'number' ? value : parseFloat(value) || 0;
                totalsByPlayer[playerId][key] = (totalsByPlayer[playerId][key] || 0) + num;
            });
        });
    });

    return totalsByPlayer;
}

// Keep the SDK snapshot intact so callers can distinguish missing data from an unverified read.
export async function getTeamStatsForGameSnapshot(teamId, gameId) {
    const docRef = doc(db, `${getGameDocRef(teamId, gameId).path}/teamStats`, 'team');
    return getDoc(docRef);
}

export async function getTeamStatsForGame(teamId, gameId) {
    try {
        const docSnap = await getTeamStatsForGameSnapshot(teamId, gameId);
        if (!docSnap.exists()) return {};
        const data = docSnap.data() || {};
        return data.stats || {};
    } catch (error) {
        console.error('[getTeamStatsForGame] failed to load team stats', {
            teamId,
            gameId,
            error,
        });
        throw new Error(`Unable to load team stats: ${error.message}`);
    }
}

export async function getAggregatedStatsForPlayer(teamId, gameId, playerId) {
    try {
        const data = await getAggregatedStatsDocumentForPlayer(teamId, gameId, playerId);
        return data.stats || {};
    } catch (error) {
        console.error('[getAggregatedStatsForPlayer] failed to load aggregated stats', {
            teamId,
            gameId,
            playerId,
            error,
        });
        throw new Error(`Unable to load stats for player ${playerId}: ${error.message}`);
    }
}

export async function getAggregatedStatsDocumentForPlayer(teamId, gameId, playerId) {
    const docRef = doc(db, `${getGameDocRef(teamId, gameId).path}/aggregatedStats`, playerId);
    const docSnap = await getDoc(docRef);
    if (!docSnap.exists()) return {};
    return docSnap.data() || {};
}

function unverifiedReportGame() {
    return Object.assign(new Error('Game report could not be verified.'), { code: 'allplays/game-report-unverified' });
}

function readReportSnapshotEvidence(snapshot, ref, teamId, gameId) {
    if (snapshot.ref?.path !== ref.path || snapshot.metadata?.fromCache !== false
        || snapshot.metadata?.hasPendingWrites !== false) return 'unverified';
    if (!snapshot.exists()) return 'lost';
    if (isSharedGameSyntheticId(gameId)) {
        const data = snapshot.data();
        if (decodeSharedGameSyntheticId(gameId) !== ref.path) return 'unverified';
        if (data?.homeTeamId !== teamId && data?.awayTeamId !== teamId) return 'lost';
    }
    return 'server';
}

export async function getGame(teamId, gameId, options = {}) {
    const onCanonicalRead = options?.onCanonicalRead;
    const report = options.reportFreshness === true;
    const current = () => !report || options.reportIsCurrent?.() !== false;
    if (!current()) return null;
    let preferredProjectionError = null;
    if (options?.preferPublicProjection === true) {
        try {
            return await getPublicGameProjection(teamId, gameId, options);
        } catch (projectionError) {
            if (!isPublicProjectionTransportFallbackError(projectionError)) {
                throw projectionError;
            }
            preferredProjectionError = projectionError;
        }
    }
    if (!current()) return null;
    const docRef = getGameDocRef(teamId, gameId);
    let docSnap;
    try {
        docSnap = await getDoc(docRef);
    } catch (error) {
        if (!current()) return null;
        if (isPermissionDeniedError(error)) {
            if (preferredProjectionError) throw preferredProjectionError;
            return getPublicGameProjection(teamId, gameId, options);
        }
        throw error;
    }
    if (!current()) return null;
    if (report) {
        const verified = readReportSnapshotEvidence(docSnap, docRef, teamId, gameId);
        if (verified === 'lost') return null;
        if (verified !== 'server' && (options.allowCachedReport === false || !docSnap.exists() || docSnap.metadata?.hasPendingWrites === true
            || docSnap.ref?.path !== docRef.path)) throw unverifiedReportGame();
        options.onReportEvidence?.(verified);
    }
    if (docSnap.exists()) {
        const data = docSnap.data();
        if (isSharedGameSyntheticId(gameId)) {
            const reportHydrationMode = options?.exactPublicDiamondReport === true
                ? getSourceOwnedDiamondSharedReportHydrationMode(data, teamId,
                    report && decodeSharedGameSyntheticId(gameId) ? buildSharedGameSyntheticId(docRef.path) : gameId)
                : '';
            if (reportHydrationMode && current()) {
                const exactProjection = await getPublicGameProjection(teamId, gameId, options);
                if (!current()) return null;
                if (exactProjection) return exactProjection;
                if (reportHydrationMode === 'required') {
                    const unavailable = new Error('The exact public Diamond report is unavailable.');
                    unavailable.code = 'allplays/diamond-public-report-unavailable';
                    throw unavailable;
                }
            }
            return markCanonicalGameProjectionProvenance(projectSharedGameForTeam({
                id: docSnap.id,
                ...data,
                ...(report ? { id: docSnap.id } : {}),
                _sharedGamePath: docRef.path
            }, teamId) || {
                id: gameId,
                ...data,
                sharedGameId: docSnap.id,
                sharedGamePath: docRef.path,
                isSharedGame: true
            });
        }
        const game = markCanonicalGameProjectionProvenance({
            id: docSnap.id,
            ...data,
            ...(report ? { id: docSnap.id } : {})
        });
        notifyCanonicalRead(onCanonicalRead, docSnap, `teams/${teamId}/games/${gameId}`);
        return game;
    } else {
        return null;
    }
}

export function subscribeGame(teamId, gameId, callback, onError, options = {}) {
    const docRef = getGameDocRef(teamId, gameId);
    let stopped = false;
    let projectionTimer = null;
    let projectionPollingStarted = false;
    let projectionPollRevision = 0;
    let latestSettledProjectionPollRevision = 0;
    const pollProjection = async () => {
        if (stopped) return;
        // Order completed requests without suppressing every response when the
        // projection service is consistently slower than the polling interval.
        const pollRevision = ++projectionPollRevision;
        if (options.reportFreshness) options.onProjectionPollStart?.();
        let projectedGame;
        try {
            projectedGame = await getPublicGameProjection(teamId, gameId, options);
        } catch (error) {
            if (stopped || pollRevision <= latestSettledProjectionPollRevision) return;
            latestSettledProjectionPollRevision = pollRevision;
            if (typeof onError === 'function') onError(error);
            return;
        }
        if (stopped || pollRevision <= latestSettledProjectionPollRevision) return;
        latestSettledProjectionPollRevision = pollRevision;
        try {
            callback(projectedGame);
        } catch (error) {
            if (!stopped && typeof onError === 'function') onError(error);
        }
    };
    const startProjectionPolling = () => {
        if (projectionPollingStarted || stopped) return;
        projectionPollingStarted = true;
        void pollProjection();
        projectionTimer = globalThis.setInterval(() => void pollProjection(), 15000);
    };
    const stopSubscription = (unsubscribe = null) => {
        stopped = true;
        if (typeof unsubscribe === 'function') unsubscribe();
        if (projectionTimer !== null) globalThis.clearInterval(projectionTimer);
    };
    if (options.publicProjection === true) {
        startProjectionPolling();
        return () => stopSubscription();
    }
    const handleSnapshot = (snapshot) => {
        if (options.reportFreshness) {
            if (stopped) return;
            const evidence = readReportSnapshotEvidence(snapshot, docRef, teamId, gameId);
            if (evidence === 'lost') return callback(null);
            if (evidence !== 'server') return options.onUnverified?.();
        }
        if (!snapshot.exists()) {
            callback(null);
            return;
        }
        const data = snapshot.data();
        if (isSharedGameSyntheticId(gameId)) {
            callback(markCanonicalGameProjectionProvenance(projectSharedGameForTeam({
                id: snapshot.id,
                ...data,
                ...(options.reportFreshness ? { id: snapshot.id } : {}),
                _sharedGamePath: docRef.path
            }, teamId) || {
                id: gameId,
                ...data,
                sharedGameId: snapshot.id,
                sharedGamePath: docRef.path,
                isSharedGame: true
            }));
            return;
        }
        callback(markCanonicalGameProjectionProvenance({
            id: snapshot.id,
            ...data,
            ...(options.reportFreshness ? { id: snapshot.id } : {})
        }));
    };
    const handleError = (error) => {
        if (options.reportFreshness && stopped) return;
        if (isPermissionDeniedError(error) && !options.reportFreshness) {
            startProjectionPolling();
            return;
        }
        if (typeof onError === 'function') onError(error);
    };
    const unsubscribe = options.reportFreshness
        ? onSnapshot(docRef, { includeMetadataChanges: true }, handleSnapshot, handleError)
        : onSnapshot(docRef, handleSnapshot, handleError);
    return () => stopSubscription(unsubscribe);
}

export async function getGameEvents(teamId, gameId, { limit = 50 } = {}) {
    const q = query(
        getGameSubcollectionRef(teamId, gameId, 'events'),
        orderBy('timestamp', 'desc'),
        limitQuery(limit)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
}

async function deleteSharedScheduleCounterpart(game) {
    const counterpartTeamId = String(game?.sharedScheduleOpponentTeamId || '').trim();
    const counterpartGameId = String(game?.sharedScheduleOpponentGameId || '').trim();
    if (!counterpartTeamId || !counterpartGameId) return;

    try {
        await deleteDoc(doc(db, `teams/${counterpartTeamId}/games`, counterpartGameId));
    } catch (error) {
        console.warn('Failed to delete shared schedule counterpart:', error);
    }
}

// A Game Hub launch scopes scoring to one local game, not its schedule link.
const trackerGameLiveFields = new Set([
    'homeScore', 'awayScore', 'scoreOrientation', 'liveHasData', 'liveLineup', 'opponentStats',
    'liveClockMs', 'liveClockRunning', 'liveClockPeriod', 'liveClockUpdatedAt',
    'liveStreamStartedAtMs', 'videoTimestampCaptureEnabled'
]);

async function updateGameInTrackerScope(teamId, gameId, gameData, isCurrent) {
    if (!isCurrent()) return;
    if (isSharedGameSyntheticId(gameId) || Object.keys(gameData).some(key => !trackerGameLiveFields.has(key))) {
        throw new Error('Tracker snapshots can only change live fields on the checked game.');
    }
    const sourceRef = getTeamGameDocRef(teamId, gameId);
    const assertCurrent = () => {
        if (!isCurrent()) throw new Error('Tracker scope retired.');
    };
    try {
        await runTransaction(db, async (transaction) => {
            assertCurrent();
            const snapshot = await transaction.get(sourceRef);
            assertCurrent();
            if (!snapshot.exists()) throw new Error('Game no longer exists.');
            transaction.update(sourceRef, gameData);
            assertCurrent();
        });
    } catch (error) {
        if (isCurrent()) throw error;
    }
}

async function syncSharedScheduleCounterpart(teamId, gameId, sourceGame, previousGame = null) {
    const sourceRef = doc(db, `teams/${teamId}/games`, gameId);
    const hadCounterpart = !!(previousGame?.sharedScheduleOpponentTeamId && previousGame?.sharedScheduleOpponentGameId);
    const nextShouldMirror = shouldMirrorSharedGame(sourceGame, teamId);
    const opponentTeamChanged = hadCounterpart && previousGame.sharedScheduleOpponentTeamId !== sourceGame.opponentTeamId;

    if (hadCounterpart && (!nextShouldMirror || opponentTeamChanged)) {
        await deleteSharedScheduleCounterpart(previousGame);
        await updateDoc(sourceRef, buildSharedScheduleDetachUpdate());
    }
    if (!nextShouldMirror) return;

    const sourceTeam = await getTeam(teamId, { includeInactive: true });
    if (!sourceTeam) {
        console.warn('Failed to sync shared schedule counterpart: source team not found', teamId);
        return;
    }

    const sharedScheduleId = previousGame?.sharedScheduleId || createSharedScheduleId(teamId, gameId);
    const counterpartTeamId = sourceGame.opponentTeamId;
    const counterpartRef = (!opponentTeamChanged && previousGame?.sharedScheduleOpponentGameId)
        ? doc(db, `teams/${counterpartTeamId}/games`, previousGame.sharedScheduleOpponentGameId)
        : null;
    const mirrorPayload = buildMirroredGamePayload({
        sourceTeamId: teamId,
        sourceTeam,
        sourceGameId: gameId,
        sourceGame,
        sharedScheduleId
    });

    let counterpartGameId = previousGame?.sharedScheduleOpponentGameId || null;
    let createdCounterpartRef = null;

    if (counterpartRef && counterpartGameId) {
        await updateDoc(counterpartRef, mirrorPayload);
    } else {
        const newCounterpartRef = await addDoc(collection(db, `teams/${counterpartTeamId}/games`), mirrorPayload);
        counterpartGameId = newCounterpartRef.id;
        createdCounterpartRef = newCounterpartRef;
    }

    try {
        await updateDoc(sourceRef, buildSharedScheduleSourceUpdate({
            sharedScheduleId,
            counterpartTeamId,
            counterpartGameId
        }));
    } catch (error) {
        if (createdCounterpartRef) {
            try {
                await deleteDoc(createdCounterpartRef);
            } catch (rollbackError) {
                console.warn('Failed to roll back shared schedule counterpart:', rollbackError);
            }
        }
        throw error;
    }
}

export async function addGame(teamId, gameData) {
    gameData.createdAt = Timestamp.now();
    gameData.createdBy = gameData.createdBy || auth.currentUser?.uid || null;
    const docRef = await addDoc(getTeamGameCollectionRef(teamId), gameData);
    if (shouldMirrorSharedGame(gameData, teamId)) {
        try {
            await syncSharedScheduleCounterpart(teamId, docRef.id, { ...gameData, id: docRef.id });
        } catch (error) {
            console.warn('Failed to create shared schedule counterpart:', error);
            try {
                await deleteDoc(docRef);
            } catch (rollbackError) {
                console.warn('Failed to roll back shared schedule source game:', rollbackError);
            }
            const detail = error?.message ? ` ${error.message}` : '';
            throw new Error(`Shared matchup was not fully published.${detail}`);
        }
    }
    return docRef.id;
}

export async function saveGamePlan(teamId, gameId, gamePlan) {
    const docRef = getTeamGameDocRef(teamId, gameId);
    await updateDoc(docRef, { gamePlan });
}

export async function updateGame(teamId, gameId, gameData, { isCurrent } = {}) {
    if (isCurrent) {
        // Hold the field slots until every Firestore retry
        // has settled, not just until preparation or first dispatch.
        return orderTrackerWrite(isCurrent, teamId, gameId, trackerPatchKeys(gameData),
            () => updateGameInTrackerScope(teamId, gameId, gameData, isCurrent));
    }
    const previousGame = await getGame(teamId, gameId);
    const docRef = getGameDocRef(teamId, gameId);
    await updateDoc(docRef, gameData);
    if (isSharedGameSyntheticId(gameId)) {
        return;
    }
    const nextGame = {
        ...(previousGame || {}),
        ...gameData,
        id: gameId
    };
    const shouldSync = shouldMirrorSharedGame(nextGame, teamId) || !!previousGame?.sharedScheduleId;
    if (shouldSync) {
        try {
            await syncSharedScheduleCounterpart(teamId, gameId, nextGame, previousGame);
        } catch (error) {
            console.warn('Failed to sync shared schedule counterpart:', error);
        }
    }
}

export async function applyTournamentAdvancementPatches(teamId, patches = [], existingGames = []) {
    const safePatches = Array.isArray(patches) ? patches.filter((patch) => patch?.gameId && patch?.tournament) : [];
    if (!safePatches.length) return 0;

    const existingGamesById = new Map((existingGames || []).filter((game) => game?.id).map((game) => [game.id, game]));
    const maxBatchOperations = 450;

    for (let i = 0; i < safePatches.length; i += maxBatchOperations) {
        const batch = writeBatch(db);
        safePatches.slice(i, i + maxBatchOperations).forEach(({ gameId, tournament }) => {
            const existingGame = existingGamesById.get(gameId);
            batch.update(getGameDocRef(teamId, gameId), {
                tournament: {
                    ...(existingGame?.tournament || {}),
                    ...tournament
                }
            });
        });
        await batch.commit();
    }

    return safePatches.length;
}

export async function deleteGame(teamId, gameId) {
    const existingGame = await getGame(teamId, gameId);
    await deleteDoc(getGameDocRef(teamId, gameId));
    if (!isSharedGameSyntheticId(gameId) && existingGame?.sharedScheduleId) {
        await deleteSharedScheduleCounterpart(existingGame);
    }
}

// Brackets
export async function getBrackets(teamId, options = {}) {
    const onlyPublished = !!options.onlyPublished;
    const bracketsRef = collection(db, `teams/${teamId}/brackets`);
    let brackets = [];
    try {
        const q = onlyPublished
            ? query(bracketsRef, where('status', '==', 'published'), orderBy("createdAt", "desc"))
            : query(bracketsRef, orderBy("createdAt", "desc"));
        const snapshot = await getDocs(q);
        brackets = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    } catch (error) {
        const fallbackQuery = onlyPublished
            ? query(bracketsRef, where('status', '==', 'published'))
            : bracketsRef;
        const snapshot = await getDocs(fallbackQuery);
        brackets = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() }));
    }

    if (onlyPublished) {
        return brackets.filter(bracket => bracket.status === 'published');
    }
    return brackets;
}

export async function getBracket(teamId, bracketId) {
    const bracketRef = doc(db, `teams/${teamId}/brackets`, bracketId);
    const snapshot = await getDoc(bracketRef);
    if (!snapshot.exists()) return null;
    return { id: snapshot.id, ...snapshot.data() };
}

export async function addBracket(teamId, bracketData) {
    const payload = {
        ...bracketData,
        format: bracketData?.format || 'single_elimination',
        status: bracketData?.status || 'draft',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    };
    const bracketRef = await addDoc(collection(db, `teams/${teamId}/brackets`), payload);
    return bracketRef.id;
}

export async function updateBracket(teamId, bracketId, bracketData) {
    const bracketRef = doc(db, `teams/${teamId}/brackets`, bracketId);
    await updateDoc(bracketRef, {
        ...bracketData,
        updatedAt: Timestamp.now()
    });
}

export async function publishBracket(teamId, bracketId, options) {
    const bracketRef = doc(db, `teams/${teamId}/brackets`, bracketId);
    const bracketSnapshot = await getDoc(bracketRef);
    if (!bracketSnapshot.exists()) {
        throw new Error('Bracket not found');
    }

    const publishOptions = options || {};
    const existingBracket = { id: bracketSnapshot.id, ...bracketSnapshot.data() };
    const publishedAt = Timestamp.now();
    const publishedBy = publishOptions.publishedBy || auth?.currentUser?.uid || null;
    const publishedBracket = {
        ...existingBracket,
        status: 'published',
        publishedBy,
        publishedAt: publishedAt
    };
    const publishedView = buildPublishedBracketView(publishedBracket);

    await updateDoc(bracketRef, {
        status: 'published',
        publishedAt: publishedAt,
        publishedBy,
        publishedView,
        updatedAt: Timestamp.now()
    });

    return {
        ...publishedBracket,
        publishedView
    };
}

// ============================================
// Events (Games + Practices) - Phase 1
// ============================================

/**
 * Normalize legacy game docs with defaults for backward compatibility
 * @param {Object} doc - Raw document from Firestore
 * @returns {Object} Normalized event with type and title defaults
 */
export function normalizeEvent(doc) {
    return {
        ...doc,
        type: doc.type || 'game',
        title: doc.title || (doc.type === 'practice' ? 'Practice' : null),
        end: doc.end || null
    };
}

/**
 * Get all events (games + practices) with optional filtering
 * @param {string} teamId - Team ID
 * @param {Object} options - { type: 'game' | 'practice' | 'all' }
 * @returns {Promise<Array>} Array of normalized events
 */
export async function getEvents(teamId, options = {}) {
    const events = (await getGames(teamId)).map((event) => normalizeEvent(event));

    if (options.type && options.type !== 'all') {
        return events.filter(e => e.type === options.type);
    }
    return events;
}

/**
 * Add a generic event (game or practice)
 * @param {string} teamId - Team ID
 * @param {Object} eventData - Event data including type field
 * @returns {Promise<string>} New document ID
 */
export async function addEvent(teamId, eventData) {
    eventData.createdAt = Timestamp.now();
    eventData.createdBy = eventData.createdBy || auth.currentUser?.uid || null;
    eventData.type = eventData.type || 'game';
    const docRef = await addDoc(collection(db, `teams/${teamId}/games`), eventData);
    return docRef.id;
}

/**
 * Add a practice event
 * @param {string} teamId - Team ID
 * @param {Object} practiceData - { title, date, end, location, notes, recurrence? }
 * @returns {Promise<string>} New document ID
 */
export async function addPractice(teamId, practiceData) {
    return addEvent(teamId, {
        ...practiceData,
        type: 'practice',
        title: practiceData.title || 'Practice',
        opponent: null,
        status: 'scheduled',
        homeScore: 0,
        awayScore: 0,
        statTrackerConfigId: null
    });
}

/**
 * Update any event (game or practice)
 * @param {string} teamId - Team ID
 * @param {string} eventId - Event document ID
 * @param {Object} eventData - Fields to update
 */
export async function updateEvent(teamId, eventId, eventData) {
    const docRef = doc(db, `teams/${teamId}/games`, eventId);
    await updateDoc(docRef, eventData);
}

/**
 * Delete any event (game or practice)
 * @param {string} teamId - Team ID
 * @param {string} eventId - Event document ID
 */
export async function deleteEvent(teamId, eventId) {
    await deleteDoc(doc(db, `teams/${teamId}/games`, eventId));
}

// ============================================
// Recurring Practices - Phase 2
// ============================================

/**
 * Cancel a single occurrence of a recurring practice
 * @param {string} teamId - Team ID
 * @param {string} masterId - The series master document ID
 * @param {string} isoDate - The date to cancel (e.g., '2024-12-24')
 */
export async function cancelOccurrence(teamId, masterId, isoDate) {
    const docRef = doc(db, `teams/${teamId}/games`, masterId);
    await updateDoc(docRef, {
        exDates: arrayUnion(isoDate)
    });
}

/**
 * Update a single occurrence of a recurring practice
 * @param {string} teamId - Team ID
 * @param {string} masterId - The series master document ID
 * @param {string} isoDate - The date to override (e.g., '2024-12-19')
 * @param {Object} changes - The fields to override { startTime, endTime, location, title, notes }
 */
export async function updateOccurrence(teamId, masterId, isoDate, changes) {
    const docRef = doc(db, `teams/${teamId}/games`, masterId);

    // Build the update object with dot notation for nested field
    const updateData = {};
    Object.keys(changes).forEach(key => {
        updateData[`overrides.${isoDate}.${key}`] = changes[key];
    });

    await updateDoc(docRef, updateData);
}

/**
 * Restore a previously cancelled occurrence
 * @param {string} teamId - Team ID
 * @param {string} masterId - The series master document ID
 * @param {string} isoDate - The date to restore (e.g., '2024-12-24')
 */
export async function restoreOccurrence(teamId, masterId, isoDate) {
    const docRef = doc(db, `teams/${teamId}/games`, masterId);
    await updateDoc(docRef, {
        exDates: arrayRemove(isoDate)
    });
}

/**
 * Remove override for a specific occurrence, reverting to series defaults
 * @param {string} teamId - Team ID
 * @param {string} masterId - The series master document ID
 * @param {string} isoDate - The date to clear override for
 */
export async function clearOccurrenceOverride(teamId, masterId, isoDate) {
    const docRef = doc(db, `teams/${teamId}/games`, masterId);
    await updateDoc(docRef, {
        [`overrides.${isoDate}`]: deleteField()
    });
}

/**
 * Update the entire recurring series (affects all future occurrences)
 * @param {string} teamId - Team ID
 * @param {string} masterId - The series master document ID
 * @param {Object} seriesData - Fields to update on the master
 */
export async function updateSeries(teamId, masterId, seriesData) {
    const docRef = doc(db, `teams/${teamId}/games`, masterId);
    await updateDoc(docRef, seriesData);
}

/**
 * Delete the entire recurring series and all its occurrences
 * @param {string} teamId - Team ID
 * @param {string} masterId - The series master document ID
 */
export async function deleteSeries(teamId, masterId) {
    await deleteDoc(doc(db, `teams/${teamId}/games`, masterId));
}

/**
 * Find the series master document by its seriesId
 * @param {string} teamId - Team ID
 * @param {string} seriesId - The UUID of the series
 * @returns {Promise<Object|null>} The master document or null
 */
export async function getSeriesMaster(teamId, seriesId) {
    const q = query(
        collection(db, `teams/${teamId}/games`),
        where("seriesId", "==", seriesId),
        where("isSeriesMaster", "==", true)
    );
    const snapshot = await getDocs(q);
    if (snapshot.empty) return null;
    return { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
}

// Configs
export async function getConfigs(teamId, options = {}) {
    const constraints = [orderBy("name")];
    const requestedLimit = Number(options?.limit);
    if (Number.isFinite(requestedLimit)) {
        constraints.push(limitQuery(Math.min(Math.max(Math.floor(requestedLimit), 1), 100)));
    }
    const q = query(collection(db, `teams/${teamId}/statTrackerConfigs`), ...constraints);
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => normalizeStatTrackerConfig({ id: doc.id, ...doc.data() }));
}

export async function createConfig(teamId, configData) {
    const normalizedConfig = normalizeStatTrackerConfig(configData);
    normalizedConfig.createdAt = Timestamp.now();
    const docRef = await addDoc(collection(db, `teams/${teamId}/statTrackerConfigs`), normalizedConfig);
    return docRef.id;
}

export async function updateConfig(teamId, configId, configData) {
    const normalizedConfig = normalizeStatTrackerConfig(configData);
    normalizedConfig.updatedAt = Timestamp.now();
    await updateDoc(doc(db, `teams/${teamId}/statTrackerConfigs`, configId), normalizedConfig);
}

// Backwards-compat helper: older pages import addConfig
// Route through createConfig so default templates can be created without breaking
export async function addConfig(teamId, configData) {
    return createConfig(teamId, configData);
}

export async function deleteConfig(teamId, configId) {
    const callable = httpsCallable(functions, 'deleteStatConfig');
    const response = await callable({ teamId, configId });
    if (typeof response?.data?.deleted !== 'boolean') {
        throw new Error('Stat config deletion response is invalid.');
    }
    return response.data.deleted;
}

export async function resetTeamStatConfigs(teamId) {
    const callable = httpsCallable(functions, 'resetTeamStatConfigs');
    const response = await callable({ teamId });
    const resetCount = Number(response?.data?.resetCount);
    if (!Number.isInteger(resetCount) || resetCount < 0) {
        throw new Error('Stat config reset response is invalid.');
    }
    return resetCount;
}

// Stats
export async function logStatEvent(teamId, gameId, eventData) {
    eventData.timestamp = Timestamp.now();
    await addDoc(getGameSubcollectionRef(teamId, gameId, 'events'), eventData);
}

export async function updatePlayerStats(teamId, gameId, playerId, statKey, change, playerName, playerNumber, options = {}) {
    const normalizedStatKey = String(statKey || '').trim().toLowerCase();
    const split = splitPlayerStatsByVisibility(options.statTrackerConfig || {}, { [normalizedStatKey]: change });
    const subcollectionName = Object.prototype.hasOwnProperty.call(split.privateStats, normalizedStatKey) ? 'privatePlayerStats' : 'aggregatedStats';
    const docRef = doc(db, `${getGameDocRef(teamId, gameId).path}/${subcollectionName}`, playerId);
    const gameRef = getGameDocRef(teamId, gameId);
    await runTransaction(db, async transaction => {
        const [gameSnapshot, statsSnapshot] = await Promise.all([transaction.get(gameRef), transaction.get(docRef)]);
        const game = gameSnapshot.data() || {};
        const stats = readLiveStatsForWrite(statsSnapshot.data() || {}, game);
        stats[normalizedStatKey] = (stats[normalizedStatKey] || 0) + change;
        const payload = { playerName, playerNumber, stats, ...liveStatsMetadata(game) };
        transaction.set(docRef, payload, { mergeFields: Object.keys(payload) });
    });
}

export async function setCompletedGamePlayerStats(teamId, gameId, playerId, statsPayload = {}) {
    const { publicStats, privateStats } = splitPlayerStatsByVisibility(
        statsPayload.statTrackerConfig || {},
        statsPayload.stats || {}
    );
    const didNotPlay = statsPayload.didNotPlay === true;
    const basePayload = {
        playerName: statsPayload.playerName || '',
        playerNumber: statsPayload.playerNumber || '',
        timeMs: Number.isFinite(Number(statsPayload.timeMs)) ? Number(statsPayload.timeMs) : 0,
        didNotPlay,
        participated: !didNotPlay,
        participationStatus: didNotPlay ? 'did-not-appear' : (statsPayload.participationStatus || 'appeared'),
        participationSource: didNotPlay ? '' : (statsPayload.participationSource || 'post-game-stat-editor')
    };
    const gameRef = getGameDocRef(teamId, gameId);
    const publicDocRef = doc(db, `${gameRef.path}/aggregatedStats`, playerId);
    const privateDocRef = doc(db, `${gameRef.path}/privatePlayerStats`, playerId);

    if (typeof statsPayload.expectedEpoch !== 'string') throw new Error('Missing player totals reset epoch.');
    await runTransaction(db, async transaction => {
        const game = (await transaction.get(gameRef)).data();
        if (!game || getLiveStatsEpoch(game) !== statsPayload.expectedEpoch) throw new Error('Tracking reset changed; edit was not saved.');
        const metadata = liveStatsMetadata(game);
        transaction.set(publicDocRef, { ...basePayload, stats: publicStats, ...metadata });
        if (Object.keys(privateStats).length) transaction.set(privateDocRef, { ...basePayload, stats: privateStats, ...metadata });
        else transaction.delete(privateDocRef);
    });
}

export async function setCompletedGameTeamStats(teamId, gameId, statsPayload = {}) {
    const docRef = doc(db, `${getGameDocRef(teamId, gameId).path}/teamStats`, 'team');
    await setDoc(docRef, {
        stats: statsPayload.stats || {},
        updatedAt: serverTimestamp()
    }, { merge: true });
}

// Calendar Functions
export async function addCalendarToTeam(teamId, calendarUrl) {
    const team = await getTeam(teamId);
    const calendarUrls = team.calendarUrls || [];

    if (!calendarUrls.includes(calendarUrl)) {
        calendarUrls.push(calendarUrl);
        await updateTeam(teamId, { calendarUrls });
    }
}

export async function removeCalendarFromTeam(teamId, calendarUrl) {
    const team = await getTeam(teamId);
    const calendarUrls = (team.calendarUrls || []).filter(url => url !== calendarUrl);
    await updateTeam(teamId, { calendarUrls });
}

export function getTrackedCalendarEventUidsFromGames(games = []) {
    return games
        .filter(game => game.calendarEventUid)
        .map(game => game.calendarEventUid);
}

export async function getTrackedCalendarEventUids(teamId, preloadedGames = null) {
    const games = Array.isArray(preloadedGames) ? preloadedGames : await getGames(teamId);
    return getTrackedCalendarEventUidsFromGames(games);
}

// Access Codes
const ACCESS_CODE_MAX_ATTEMPTS = 100;

export function generateAccessCode() {
    return generateJoinCode();
}

async function buildAccessCodeIdempotencyId(value) {
    const cryptoApi = globalThis.crypto || globalThis.msCrypto;
    if (!cryptoApi?.subtle || typeof TextEncoder === 'undefined') {
        throw new Error('Secure invite idempotency is not available in this browser.');
    }
    const digest = await cryptoApi.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(String(value || ''))
    );
    return `parent_${Array.from(new Uint8Array(digest))
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('')}`;
}

function matchesReusableAccessCode(existing = {}, expected = {}) {
    return existing.type === expected.type &&
        String(existing.teamId || '') === String(expected.teamId || '') &&
        String(existing.playerId || '') === String(expected.playerId || '') &&
        String(existing.email || '').trim().toLowerCase() === String(expected.email || '').trim().toLowerCase();
}

function isReusableAccessCodeEligible(existing = {}, expected = {}) {
    const status = String(existing.status || 'active').trim().toLowerCase();
    return matchesReusableAccessCode(existing, expected) &&
        existing.used !== true &&
        existing.revoked !== true &&
        existing.autoAccepted !== true &&
        existing.active !== false &&
        !['removed', 'cancelled', 'revoked'].includes(status) &&
        !isAccessCodeExpired(existing.expiresAt);
}

function isCompletedParentAccessCode(existing = {}, expected = {}) {
    const status = String(existing.status || '').trim().toLowerCase();
    return matchesReusableAccessCode(existing, expected) &&
        existing.type === 'parent_invite' &&
        existing.used === true &&
        status === 'accepted' &&
        Boolean(String(existing.usedBy || '').trim()) &&
        existing.revoked !== true &&
        existing.active !== false;
}

async function createUniqueAccessCode(accessCodeData, preferredCode, options = {}) {
    const idempotencyKey = String(options?.idempotencyKey || '').trim();
    const idempotencyRef = idempotencyKey && accessCodeData.type === 'parent_invite' && accessCodeData.teamId
        ? doc(
            db,
            'teams',
            String(accessCodeData.teamId),
            'inviteIdempotency',
            await buildAccessCodeIdempotencyId(idempotencyKey)
        )
        : null;
    for (let attempt = 0; attempt < ACCESS_CODE_MAX_ATTEMPTS; attempt += 1) {
        const candidateCode = normalizeJoinCode(
            attempt === 0 && preferredCode
                ? preferredCode
                : generateAccessCode()
        );
        if (!candidateCode) {
            continue;
        }

        const codeRef = doc(db, "accessCodes", candidateCode);
        const created = await runTransaction(db, async (transaction) => {
            let idempotencySnapshot = null;
            if (idempotencyRef) {
                idempotencySnapshot = await transaction.get(idempotencyRef);
                if (idempotencySnapshot.exists()) {
                    const idempotencyData = idempotencySnapshot.data() || {};
                    const existingCode = normalizeJoinCode(idempotencyData.accessCode);
                    if (existingCode) {
                        const existingRef = doc(db, 'accessCodes', existingCode);
                        const existingSnapshot = await transaction.get(existingRef);
                        if (existingSnapshot.exists()) {
                            const existingData = existingSnapshot.data() || {};
                            if (
                                isReusableAccessCodeEligible(existingData, accessCodeData) ||
                                isCompletedParentAccessCode(existingData, accessCodeData)
                            ) {
                                return {
                                    id: existingRef.id || existingCode,
                                    code: existingCode,
                                    reused: true,
                                    completed: isCompletedParentAccessCode(existingData, accessCodeData),
                                    existingData
                                };
                            }
                        }
                    }
                }
            }

            const codeSnapshot = await transaction.get(codeRef);
            if (codeSnapshot.exists()) {
                return null;
            }

            const payload = {
                ...accessCodeData,
                code: candidateCode
            };
            transaction.set(codeRef, payload);
            if (idempotencyRef) {
                const previousIdempotencyData = idempotencySnapshot?.exists()
                    ? idempotencySnapshot.data() || {}
                    : {};
                transaction.set(idempotencyRef, {
                    accessCode: candidateCode,
                    type: accessCodeData.type,
                    playerId: String(accessCodeData.playerId || ''),
                    email: String(accessCodeData.email || '').trim().toLowerCase(),
                    generatedBy: String(accessCodeData.generatedBy || ''),
                    createdAt: previousIdempotencyData.createdAt || accessCodeData.createdAt,
                    updatedAt: accessCodeData.createdAt
                });
            }
            return {
                id: codeRef.id || candidateCode,
                code: candidateCode
            };
        });

        if (created) {
            return created;
        }
    }

    throw new Error('Could not generate a unique invite code. Please try again.');
}

export async function createAccessCode(userId, email, phone, code, options = {}) {
    const type = options.type || 'standard';
    const now = Timestamp.now();
    const friendInviteInviterProfile = type === FRIEND_INVITE_TYPE
        ? await getUserProfile(userId).catch(() => ({})) || {}
        : {};
    const accessCodeData = type === FRIEND_INVITE_TYPE
        ? buildFriendInviteAccessCodeData({
            code,
            generatedBy: userId,
            email,
            phone,
            inviterProfile: {
                ...friendInviteInviterProfile,
                discoveryTeamIds: uniqueNonEmptyIds([
                    ...(Array.isArray(friendInviteInviterProfile.parentOf)
                        ? friendInviteInviterProfile.parentOf.map((link) => link?.teamId)
                        : []),
                    ...(Array.isArray(friendInviteInviterProfile.parentTeamIds)
                        ? friendInviteInviterProfile.parentTeamIds
                        : [])
                ])
            },
            now,
            expiresAt: options.expiresAt || Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000)
        })
        : {
            type,
            generatedBy: userId,
            email: email || null,
            phone: phone || null,
            createdAt: now,
            used: false,
            usedBy: null,
            usedAt: null
        };
    return createUniqueAccessCode(accessCodeData, code);
}

export async function getUserAccessCodes(userId) {
    const q = query(
        collection(db, "accessCodes"),
        where("generatedBy", "==", userId)
    );
    const snapshot = await getDocs(q);
    const codes = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    // Sort by createdAt in JavaScript instead of Firestore to avoid needing an index
    return codes.sort((a, b) => {
        if (!a.createdAt) return 1;
        if (!b.createdAt) return -1;
        return b.createdAt.toMillis() - a.createdAt.toMillis();
    });
}

export async function getUserAccessCodesPage(userId, options = {}) {
    const rawPageSize = Number(options.pageSize);
    const pageSize = Number.isFinite(rawPageSize)
        ? Math.min(Math.max(Math.floor(rawPageSize), 1), 50)
        : 10;
    const codes = await getUserAccessCodes(userId);
    const rawCursor = options.cursor;
    let offset = typeof rawCursor === 'number' && Number.isFinite(rawCursor)
        ? Math.max(0, Math.floor(rawCursor))
        : 0;
    if (!offset && rawCursor && typeof rawCursor === 'object') {
        const cursorId = rawCursor.id || rawCursor.ref?.id;
        if (cursorId) {
            const cursorIndex = codes.findIndex(code => code.id === cursorId);
            offset = cursorIndex >= 0 ? cursorIndex + 1 : 0;
        }
    }
    const pageCodes = codes.slice(offset, offset + pageSize);
    const nextOffset = offset + pageCodes.length;
    return {
        codes: pageCodes,
        nextCursor: nextOffset < codes.length ? nextOffset : null
    };
}

export async function getTeamAccessCodes(teamId) {
    const normalizedTeamId = String(teamId || '').trim();
    if (!normalizedTeamId) {
        return [];
    }

    const q = query(
        collection(db, "accessCodes"),
        where("teamId", "==", normalizedTeamId)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

export async function validateAccessCode(code, options = {}) {
    const normalizedCode = String(code || '').trim().toUpperCase();
    if (!normalizedCode) {
        return { valid: false, message: "Invalid access code" };
    }
    let authenticatedSessionToken = typeof options?.nativeAuthToken === 'string'
        ? options.nativeAuthToken.trim()
        : '';
    if (!authenticatedSessionToken && typeof auth.currentUser?.getIdToken === 'function') {
        authenticatedSessionToken = String(
            await auth.currentUser.getIdToken().catch(() => '')
        ).trim();
    }

    const callable = httpsCallable(functions, 'validateAccessCodeForAcceptance');
    const response = await callable({
        code: normalizedCode,
        ...(authenticatedSessionToken ? { nativeAuthToken: authenticatedSessionToken } : {})
    });
    const payload = response?.data || response;
    return payload && typeof payload === 'object'
        ? payload
        : { valid: false, message: "Invalid access code" };
}

async function getValidatedAccessCodeDoc(code) {
    const validation = await validateAccessCode(code);
    if (!validation?.valid || !validation.codeId) {
        throw new Error(validation?.message || 'Invalid or used code');
    }

    const codeSnapshot = await getDoc(doc(db, "accessCodes", validation.codeId));
    if (!codeSnapshot.exists()) {
        throw new Error("Invalid or used code");
    }

    return codeSnapshot;
}

export async function markAccessCodeAsUsed(codeId, userId) {
    const codeRef = doc(db, "accessCodes", codeId);
    try {
        await runTransaction(db, async (transaction) => {
            transaction.update(codeRef, {
                used: true,
                usedBy: userId,
                usedAt: serverTimestamp()
            });
        });
    } catch (error) {
        const message = String(error?.message || '').toLowerCase();
        if (error?.code === 'permission-denied' ||
            error?.code === 'not-found' ||
            message.includes('no document')) {
            throw new Error('Activation code is invalid, expired, or already used.');
        }
        throw error;
    }
}

export async function redeemAdminInviteAtomicPersistence({
    teamId,
    userId,
    userEmail,
    codeId
}) {
    if (!userId) {
        throw new Error('Missing userId for admin invite persistence');
    }
    if (!codeId) {
        throw new Error('Missing codeId for admin invite persistence');
    }

    const normalizedEmail = String(userEmail || '').trim().toLowerCase();
    if (!normalizedEmail) {
        throw new Error('Missing user email for admin invite persistence');
    }

    const userRef = doc(db, "users", userId);
    const codeRef = doc(db, "accessCodes", codeId);
    let userGrantApplied = false;
    let userAlreadyCoachedTeam = false;
    let userAlreadyHadCoachRole = false;
    let resolvedTeamId = String(teamId || '').trim();
    try {
        const [codeSnapshot, userSnapshot] = await Promise.all([
            getDoc(codeRef),
            getDoc(userRef)
        ]);

        if (!codeSnapshot.exists()) {
            throw new Error('Access code not found for admin invite persistence');
        }

        const codeData = codeSnapshot.data() || {};
        if (codeData.type !== 'admin_invite') {
            throw new Error('Access code is not an admin invite');
        }

        resolvedTeamId = String(codeData.teamId || '').trim();
        if (!resolvedTeamId) {
            throw new Error('Admin invite is missing teamId');
        }
        if (teamId && resolvedTeamId !== teamId) {
            throw new Error('Access code team does not match admin invite target');
        }

        const teamRef = doc(db, "teams", resolvedTeamId);
        const teamSnapshot = await getDoc(teamRef);
        if (!teamSnapshot.exists()) {
            throw new Error('Team not found for admin invite persistence');
        }

        const invitedEmail = String(codeData.email || '').trim().toLowerCase();
        if (!invitedEmail) {
            throw new Error('Admin invite is missing invited email');
        }

        if (normalizedEmail !== invitedEmail) {
            throw new Error('Admin invite email does not match signed-in user');
        }

        if (codeData.used === true) {
            throw new Error('Access code has already been used');
        }
        if (isAccessCodeExpired(codeData.expiresAt)) {
            throw new Error('Code has expired');
        }

        const existingUserData = userSnapshot.exists() ? (userSnapshot.data() || {}) : {};
        const existingCoachOf = Array.isArray(existingUserData.coachOf) ? existingUserData.coachOf : [];
        const existingRoles = Array.isArray(existingUserData.roles) ? existingUserData.roles : [];
        userAlreadyCoachedTeam = existingCoachOf.includes(resolvedTeamId);
        userAlreadyHadCoachRole = existingRoles.includes('coach');

        const userGrantTimestamp = Timestamp.now();
        await setDoc(userRef, {
            coachOf: arrayUnion(resolvedTeamId),
            roles: arrayUnion('coach'),
            updatedAt: userGrantTimestamp
        }, { merge: true });
        userGrantApplied = true;

        await runTransaction(db, async (transaction) => {
            const [teamSnapshotAfterGrant, codeSnapshotAfterGrant] = await Promise.all([
                transaction.get(teamRef),
                transaction.get(codeRef)
            ]);

            if (!teamSnapshotAfterGrant.exists()) {
                throw new Error('Team not found for admin invite persistence');
            }
            if (!codeSnapshotAfterGrant.exists()) {
                throw new Error('Access code not found for admin invite persistence');
            }

            const latestCodeData = codeSnapshotAfterGrant.data() || {};
            if (latestCodeData.type !== 'admin_invite') {
                throw new Error('Access code is not an admin invite');
            }
            if ((latestCodeData.teamId || null) !== resolvedTeamId) {
                throw new Error('Access code team does not match admin invite target');
            }
            const latestInvitedEmail = String(latestCodeData.email || '').trim().toLowerCase();
            if (!latestInvitedEmail) {
                throw new Error('Admin invite is missing invited email');
            }
            if (normalizedEmail !== latestInvitedEmail) {
                throw new Error('Admin invite email does not match signed-in user');
            }
            if (latestCodeData.used === true) {
                throw new Error('Access code has already been used');
            }
            if (isAccessCodeExpired(latestCodeData.expiresAt)) {
                throw new Error('Code has expired');
            }

            const now = Timestamp.now();
            transaction.update(teamRef, {
                adminEmails: arrayUnion(normalizedEmail),
                updatedAt: now
            });
            transaction.update(codeRef, {
                used: true,
                usedBy: userId,
                usedAt: now
            });
        });

        return {
            success: true,
            teamId: resolvedTeamId,
            teamName: teamSnapshot.data()?.name || null
        };
    } catch (error) {
        let rollbackError = null;
        if (userGrantApplied) {
            const rollbackUpdate = {
                updatedAt: Timestamp.now()
            };

            if (!userAlreadyCoachedTeam) {
                rollbackUpdate.coachOf = arrayRemove(resolvedTeamId);
            }
            if (!userAlreadyHadCoachRole) {
                rollbackUpdate.roles = arrayRemove('coach');
            }

            if (rollbackUpdate.coachOf || rollbackUpdate.roles) {
                try {
                    await updateDoc(userRef, rollbackUpdate);
                } catch (rollbackFailure) {
                    rollbackError = rollbackFailure;
                }
            }
        }

        const baseMessage = `Admin invite atomic persistence failed: ${error?.message || error}`;
        if (rollbackError) {
            throw new Error(`${baseMessage}. Rollback failed: ${rollbackError?.message || rollbackError}`);
        }
        throw new Error(baseMessage);
    }
}

export async function redeemAdminInviteAtomically(codeId, userId, fallbackEmail = null) {
    return runTransaction(db, async (transaction) => {
        const codeRef = doc(db, "accessCodes", codeId);
        const codeSnap = await transaction.get(codeRef);

        if (!codeSnap.exists()) {
            throw new Error("Invalid access code");
        }

        const codeData = codeSnap.data() || {};
        if (codeData.used) {
            throw new Error("Code already used");
        }

        if (codeData.type !== 'admin_invite') {
            throw new Error("Not an admin invite code");
        }

        if (codeData.expiresAt) {
            const expiresAtMs = codeData.expiresAt.toMillis ? codeData.expiresAt.toMillis() : codeData.expiresAt;
            if (Date.now() > expiresAtMs) {
                throw new Error("Code has expired");
            }
        }

        const teamId = codeData.teamId;
        const teamRef = doc(db, "teams", teamId);
        const userRef = doc(db, "users", userId);

        const [teamSnap, userSnap] = await Promise.all([
            transaction.get(teamRef),
            transaction.get(userRef)
        ]);

        if (!teamSnap.exists()) {
            throw new Error("Team not found");
        }

        const teamData = teamSnap.data() || {};
        const userData = userSnap.exists() ? (userSnap.data() || {}) : {};
        const authEmail = auth.currentUser?.email || '';
        const userEmail = (userData.email || authEmail || fallbackEmail || '').toLowerCase().trim();
        if (!userEmail) {
            throw new Error('Unable to determine user email for admin invite');
        }

        const invitedEmail = String(codeData.email || '').trim().toLowerCase();
        if (!invitedEmail) {
            throw new Error('Admin invite is missing invited email');
        }

        if (userEmail !== invitedEmail) {
            throw new Error('Admin invite email does not match signed-in user');
        }

        transaction.set(teamRef, {
            adminEmails: arrayUnion(userEmail)
        }, { merge: true });

        transaction.set(userRef, {
            coachOf: arrayUnion(teamId),
            roles: arrayUnion('coach')
        }, { merge: true });

        transaction.update(codeRef, {
            used: true,
            usedBy: userId,
            usedAt: Timestamp.now()
        });

        return {
            success: true,
            teamId,
            teamName: teamData.name || null
        };
    });
}

// ============================================
// Parent Role Functions
// ============================================

async function autoAcceptParentInviteForExistingUser(accessCodeId) {
    const autoAcceptParentInvite = httpsCallable(functions, 'autoAcceptParentInviteForExistingUser');
    const result = await autoAcceptParentInvite({ codeId: accessCodeId });
    const payload = result?.data || {};
    const autoLinked = payload.autoLinked === true;
    return {
        autoLinked,
        existingUser: payload.existingUser === true || autoLinked
    };
}

export async function inviteParent(teamId, playerId, playerNum, parentEmail, relation, options = {}) {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        throw new Error('You must be signed in to invite a parent');
    }

    const normalizedParentEmail = String(parentEmail || '').trim().toLowerCase();
    const createParentInvite = httpsCallable(functions, 'createParentInvite');
    const response = await createParentInvite({
        teamId: String(teamId || '').trim(),
        playerId: String(playerId || '').trim(),
        email: normalizedParentEmail,
        relation: String(relation || '').trim() || 'Parent',
        ...(String(options?.idempotencyKey || '').trim()
            ? { idempotencyKey: String(options.idempotencyKey).trim() }
            : {})
    });
    const inviteResult = response?.data || response || {};
    const accessCodeId = String(inviteResult.id || inviteResult.code || '').trim().toUpperCase();
    const code = String(inviteResult.code || '').trim().toUpperCase();
    if (!accessCodeId || !code) {
        throw new Error('Invite code was not created.');
    }
    const reused = inviteResult.reused === true;
    const completed = inviteResult.completed === true;

    // Let the server decide whether a user with this email already exists.
    // Non-global-admin team owners/admins cannot query /users from the client,
    // so a client-side lookup would throw permission-denied here even though
    // the invite code was already created and the invite email already queued.
    let autoLinked = inviteResult.autoLinked === true;
    let existingUser = inviteResult.existingUser === true || autoLinked;
    if (normalizedParentEmail && !completed) {
        try {
            const autoAcceptResult = await autoAcceptParentInviteForExistingUser(accessCodeId);
            existingUser = autoAcceptResult.existingUser;
            autoLinked = autoAcceptResult.autoLinked;
        } catch (error) {
            // The invite was already created; never fail it on auto-link.
            // The server trigger still queues the correct invite-or-linked email.
            console.warn(`Could not auto-link existing parent invite: ${error?.message || 'Unknown error'}`);
        }
    }

    return {
        id: accessCodeId,
        code,
        teamName: inviteResult.teamName || null,
        playerName: inviteResult.playerName || null,
        existingUser,
        autoLinked,
        completed,
        completedBy: completed ? String(inviteResult.completedBy || '').trim() || null : null,
        completedAt: completed ? inviteResult.completedAt || null : null,
        reused,
        created: inviteResult.created === true
    };
}

/**
 * Invite an admin to a team
 * @param {string} teamId - The team ID
 * @param {string} adminEmail - The admin's email address
 * @returns {Promise<{id: string, code: string, teamName: string, existingUser: boolean}>}
 */
export async function inviteAdmin(teamId, adminEmail) {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        throw new Error('You must be signed in to invite an admin');
    }

    const normalizedEmail = String(adminEmail || '').trim().toLowerCase();
    if (!normalizedEmail) {
        throw new Error('Admin email is required');
    }

    await assertVolunteerScreeningClearedForTeamGrant(teamId, { email: normalizedEmail });

    const team = await getTeam(teamId);
    if (!team) {
        throw new Error('Team not found');
    }

    const accessCodeData = {
        type: 'admin_invite',
        teamId,
        teamName: team.name || null,
        email: normalizedEmail,
        generatedBy: currentUser.uid,
        createdAt: Timestamp.now(),
        // 7 days from now
        expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000),
        used: false,
        usedBy: null,
        usedAt: null
    };
    const { id: accessCodeId, code } = await createUniqueAccessCode(accessCodeData);

    // Check if user already exists (best-effort: non-global-admins cannot
    // query /users, and the invite code is already created either way)
    let existingUser = null;
    try {
        existingUser = await getUserByEmail(normalizedEmail);
    } catch (error) {
        console.warn(`Could not check for existing admin user: ${error?.message || 'Unknown error'}`);
    }

    return {
        id: accessCodeId,
        code,
        teamName: team.name || null,
        existingUser: !!existingUser
    };
}

/**
 * Invite a co-parent to a specific athlete.
 * This generates a special invite code that links a new parent/guardian
 * to an existing athlete profile.
 * @param {string} primaryParentUid - The user ID of the primary parent sending the invite
 * @param {string} teamId - The team ID of the athlete
 * @param {string} playerId - The player ID of the athlete
 * @param {string} coParentEmail - The email of the co-parent to invite
 * @param {string} playerName - The name of the athlete (for context)
 * @returns {Promise<{id: string, code: string, teamName: string, playerName: string, existingUser: boolean}>}
 */
export async function inviteCoParentToAthlete(primaryParentUid, teamId, playerId, coParentEmail, playerName) {
    const currentUser = auth.currentUser;
    if (!currentUser || currentUser.uid !== primaryParentUid) {
        throw new Error('You must be signed in as the primary parent to invite a co-parent');
    }

    const normalizedEmail = String(coParentEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        throw new Error('Please enter a valid email address.');
    }

    // Get team and player info for the invite
    let team;
    let player;
    try {
        [team, player] = await Promise.all([
            getTeam(teamId),
            getPlayers(teamId).then(ps => ps.find(p => p.id === playerId))
        ]);
    } catch (error) {
        throw new Error(`Failed to fetch team or player data: ${error?.message || 'Unknown error'}`);
    }

    if (!team || !player) {
        throw new Error('Team or player not found');
    }

    const accessCodeData = {
        type: 'coparent_invite', // New type for co-parent invites
        teamId,
        playerId,
        playerName: player?.name || playerName || null,
        teamName: team?.name || null,
        email: normalizedEmail,
        generatedBy: primaryParentUid,
        createdAt: Timestamp.now(),
        // 7 days from now
        expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000),
        used: false,
        usedBy: null,
        usedAt: null
    };
    const { id: accessCodeId, code } = await createUniqueAccessCode(accessCodeData);

    // Check if user with this email already exists
    let existingUser = null;
    try {
        existingUser = await getUserByEmail(normalizedEmail);
    } catch (error) {
        console.warn(`Could not check for existing co-parent user: ${error?.message || 'Unknown error'}`);
    }

    return {
        id: accessCodeId,
        code,
        teamName: team?.name || null,
        playerName: player?.name || playerName || null,
        existingUser: !!existingUser
    };
}


export async function redeemParentInvite(userId, code, authEmail = null) {
    console.log('[redeemParentInvite] start', { userId, code });
    if (!userId) {
        throw new Error('You must be signed in to accept a parent invite');
    }

    const redeemParentInviteCallable = httpsCallable(functions, 'redeemParentInvite');
    const result = await redeemParentInviteCallable({
        userId,
        code: String(code || '').trim().toUpperCase()
    });
    const payload = result?.data || result || {};

    await syncPublicUserProfile(userId);

    console.log('[redeemParentInvite] completed', { codeId: payload.codeId });
    return {
        success: payload.success === true,
        teamId: payload.teamId || null,
        teamName: payload.teamName || null,
        playerId: payload.playerId || null,
        playerName: payload.playerName || null,
        playerNum: payload.playerNum ?? null
    };
}

export async function redeemCoParentInvite(userId, code, authEmail = null) {
    console.log('[redeemCoParentInvite] start', { userId, code });
    if (!userId) {
        throw new Error('You must be signed in to accept a co-parent invite');
    }

    const redeemCoParentInviteCallable = httpsCallable(functions, 'redeemCoParentInvite');
    const result = await redeemCoParentInviteCallable({
        userId,
        code: String(code || '').trim().toUpperCase()
    });
    const payload = result?.data || result || {};

    await syncPublicUserProfile(userId);

    console.log('[redeemCoParentInvite] completed', { codeId: payload.codeId });
    return {
        success: payload.success === true,
        teamId: payload.teamId || null,
        teamName: payload.teamName || null,
        playerId: payload.playerId || null,
        playerName: payload.playerName || null,
        playerNum: payload.playerNum ?? null
    };
}


export async function redeemHouseholdInvite(userId, code) {
    console.log('[redeemHouseholdInvite] start', { userId, code });
    if (!userId) {
        throw new Error('You must be signed in to accept a household invite');
    }

    const redeemHouseholdInviteCallable = httpsCallable(functions, 'redeemHouseholdInvite');
    const result = await redeemHouseholdInviteCallable({
        userId,
        code: String(code || '').trim().toUpperCase()
    });
    const payload = result?.data || result || {};

    await syncPublicUserProfile(userId);

    console.log('[redeemHouseholdInvite] completed', { codeId: payload.codeId });
    return {
        success: payload.success === true,
        teamId: payload.teamId || null,
        teamName: payload.teamName || null,
        playerId: payload.playerId || null,
        playerName: payload.playerName || null,
        playerNum: payload.playerNum ?? null
    };
}

export async function redeemFriendInvite(userId, code, fallbackEmail = null) {
    const normalizedCode = String(code || '').trim().toUpperCase();
    if (!userId || !normalizedCode) {
        throw new Error('User and invite code are required');
    }

    const currentUserId = String(auth.currentUser?.uid || '').trim();
    if (!currentUserId || currentUserId !== userId) {
        throw new Error('Unable to redeem friend invite.');
    }

    const callable = httpsCallable(functions, 'redeemFriendInvite');
    const result = await callable({ code: normalizedCode });
    const payload = result?.data || result || {};
    if (payload.success !== true) {
        throw new Error('Unable to redeem friend invite.');
    }
    return payload;
}

export async function rollbackParentInviteRedemption(userId, code) {
    console.log('[rollbackParentInviteRedemption] start', { userId, code });

    const normalizedCode = String(code || '').toUpperCase();
    if (!userId || !normalizedCode) {
        throw new Error('User and code are required to rollback parent invite redemption');
    }

    const cleanupFailedInviteSignup = httpsCallable(functions, 'cleanupFailedInviteSignup');
    const result = await cleanupFailedInviteSignup({
        userId,
        code: normalizedCode
    });
    const payload = result?.data || result || {};

    console.log('[rollbackParentInviteRedemption] completed', payload);
    return payload;
}

export async function listParentTeamFeeRecipients(userId, _children = []) {
    if (!userId) return [];

    const callable = httpsCallable(functions, 'listParentTeamFeeRecipients');
    const result = await callable({});
    const items = result?.data?.items;
    if (!Array.isArray(items)) {
        throw new Error('Parent team fees response is invalid.');
    }
    return items;
}

export async function getTeamFeeBatch(teamId, batchId) {
    if (!teamId || !batchId) return null;
    const batchRef = doc(db, 'teams', teamId, 'feeBatches', batchId);
    const batchSnap = await getDoc(batchRef);
    return batchSnap.exists() ? { id: batchSnap.id, ...batchSnap.data() } : null;
}

export async function listTeamFeeBatches(teamId) {
    if (!teamId) return [];
    const batchesRef = collection(db, 'teams', teamId, 'feeBatches');
    const snapshot = await getDocs(query(batchesRef, orderBy('createdAt', 'desc'), limit(25)));
    return snapshot.docs.map((batchDoc) => ({ id: batchDoc.id, ...batchDoc.data() }));
}

export async function listTeamFeeRecipients(teamId, batchId, { hydrateAdminBilling = true, requireServer = false } = {}) {
    if (!teamId || !batchId) return [];
    const recipientsRef = collection(db, 'teams', teamId, 'feeBatches', batchId, 'feeRecipients');
    const snapshot = await getDocs(recipientsRef);
    if (requireServer && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Unable to confirm the fee balance from the server.');
    }
    const recipients = snapshot.docs.map((recipientDoc) => ({ id: recipientDoc.id, ...recipientDoc.data() }));
    const sortRecipients = (items) => items.sort((a, b) => String(a.playerName || a.childName || a.parentName || a.parentEmail || '').localeCompare(String(b.playerName || b.childName || b.parentName || b.parentEmail || '')));
    if (!hydrateAdminBilling) return sortRecipients(recipients);

    const hydratedRecipients = await Promise.all(recipients.map(async (recipient) => {
        if (recipient?.hasAdminBilling !== true) return recipient;

        try {
            const adminBillingRef = doc(db, 'teams', teamId, 'feeBatches', batchId, 'feeRecipients', recipient.id, 'adminBilling', 'latest');
            const adminBillingSnap = await getDoc(adminBillingRef);
            if (!adminBillingSnap.exists()) return recipient;
            return {
                ...recipient,
                adminBilling: adminBillingSnap.data() || {}
            };
        } catch (error) {
            console.warn('Unable to load team fee admin billing metadata:', error);
            return recipient;
        }
    }));

    return sortRecipients(hydratedRecipients);
}

const PRIVATE_TEAM_FEE_RECIPIENT_FIELDS = new Set([
    'stripeCheckoutSessionId',
    'stripePaymentIntentId',
    'stripeCustomerId',
    'stripeChargeId',
    'stripeRefundId',
    'stripeLastRefundId',
    'stripeEventId',
    'checkoutSessionId',
    'paymentIntentId',
    'receiptEmail',
    'eventId',
    'refundedBy',
    'recordedBy',
    'adjustedBy',
    'canceledBy',
    'latestAuditActorId',
    'internalNote',
    'adminNote',
    'note',
    'reason'
]);

function sanitizeTeamFeeRecipientValue(value, { topLevel = false } = {}) {
    if (Array.isArray(value)) {
        return value.map((item) => sanitizeTeamFeeRecipientValue(item));
    }
    if (!value || typeof value !== 'object') return value;

    return Object.fromEntries(Object.entries(value)
        .filter(([key]) => topLevel && key === 'notes' ? true : !PRIVATE_TEAM_FEE_RECIPIENT_FIELDS.has(key))
        .map(([key, childValue]) => [key, sanitizeTeamFeeRecipientValue(childValue)]));
}

function deriveTeamFeeAdminBillingPayload(recipientUpdates = {}, ledgerEntries = []) {
    const canceled = recipientUpdates?.canceled && typeof recipientUpdates.canceled === 'object'
        ? recipientUpdates.canceled
        : null;
    const cancellationEntry = Array.isArray(ledgerEntries)
        ? ledgerEntries.find((entry) => entry?.type === 'cancellation')
        : null;

    if ((recipientUpdates?.status || '') !== 'canceled' && !canceled && !cancellationEntry) {
        return null;
    }

    const reason = String(canceled?.note || cancellationEntry?.reason || '').trim();
    const canceledBy = canceled?.canceledBy || cancellationEntry?.canceledBy || null;
    if (!reason && !canceledBy) {
        return null;
    }

    return {
        type: 'cancellation',
        ...(reason ? { reason } : {}),
        ...(canceledBy ? { canceledBy } : {})
    };
}

function createTeamFeeLedgerEntryId(prefix = 'ledger') {
    if (globalThis.crypto?.randomUUID) {
        return `${prefix}_${globalThis.crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function addManualPaymentLedgerEntryIds(ledgerEntries = []) {
    return ledgerEntries.map((entry) => {
        if (entry?.type !== 'offline_payment' || entry.ledgerEntryId) {
            return entry;
        }
        return {
            ...entry,
            ledgerEntryId: createTeamFeeLedgerEntryId('offline_payment')
        };
    });
}

const TEAM_FEE_AUDIT_FIELDS = [
    'status',
    'amountCents',
    'amountDueCents',
    'adjustedAmountCents',
    'balanceDueCents',
    'remainingBalanceCents',
    'amountPaidCents',
    'paidAmountCents',
    'amountRefundedCents',
    'refundedAmountCents'
];

function getTeamFeeMutationActorId(updates = {}) {
    const billing = updates?.adminBilling || {};
    return String(
        updates?.auditActorId
        || billing.recordedBy
        || billing.adjustedBy
        || billing.refundedBy
        || billing.canceledBy
        || updates?.canceled?.canceledBy
        || ''
    ).trim();
}

export async function updateTeamFeeRecipient(teamId, batchId, recipientId, updates = {}) {
    if (!teamId || !batchId || !recipientId) {
        throw new Error('Missing fee recipient context.');
    }

    const recipientRef = doc(db, 'teams', teamId, 'feeBatches', batchId, 'feeRecipients', recipientId);
    const adminBillingRef = doc(db, 'teams', teamId, 'feeBatches', batchId, 'feeRecipients', recipientId, 'adminBilling', 'latest');
    const {
        ledgerEntries = [], adminBilling = null, auditActorId = null,
        expectedDueCents, expectedPaidCents, expectedLatestAuditId, ...unsafeRecipientUpdates
    } = updates;
    const recipientUpdates = sanitizeTeamFeeRecipientValue(unsafeRecipientUpdates, { topLevel: true });
    const safeLedgerEntries = Array.isArray(ledgerEntries)
        ? addManualPaymentLedgerEntryIds(sanitizeTeamFeeRecipientValue(ledgerEntries))
        : [];
    const isManualPaymentUpdate = Object.prototype.hasOwnProperty.call(recipientUpdates, 'manualPayment')
        || safeLedgerEntries.some((entry) => entry?.type === 'offline_payment');
    const isBalanceAdjustmentUpdate = Object.prototype.hasOwnProperty.call(recipientUpdates, 'adjustment')
        || safeLedgerEntries.some((entry) => entry?.type === 'balance_adjustment');
    const isCancellationUpdate = recipientUpdates.status === 'canceled'
        || safeLedgerEntries.some((entry) => entry?.type === 'cancellation');
    const financialMutationTypeCount = [
        isManualPaymentUpdate,
        isBalanceAdjustmentUpdate,
        isCancellationUpdate
    ].filter(Boolean).length;
    if (financialMutationTypeCount > 1) {
        throw new Error('Only one financial mutation type can be applied at a time.');
    }
    if (safeLedgerEntries.filter((entry) => entry?.type === 'balance_adjustment').length > 1) {
        throw new Error('Only one balance adjustment entry can be applied at a time.');
    }
    const explicitAdminBilling = adminBilling && typeof adminBilling === 'object' && !Array.isArray(adminBilling)
        ? adminBilling
        : null;
    const adminBillingDetails = explicitAdminBilling || deriveTeamFeeAdminBillingPayload(unsafeRecipientUpdates, ledgerEntries);
    const hasAdminBilling = Boolean(adminBillingDetails);
    const requestedAuditFields = TEAM_FEE_AUDIT_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(recipientUpdates, field));
    if (isManualPaymentUpdate) {
        ['status', 'amountPaidCents', 'remainingBalanceCents'].forEach((field) => {
            if (!requestedAuditFields.includes(field)) requestedAuditFields.push(field);
        });
    }
    const mutationActorId = getTeamFeeMutationActorId({ ...unsafeRecipientUpdates, adminBilling, auditActorId });
    const mutationTimestamp = serverTimestamp();

    const updatePayload = {
        ...recipientUpdates,
        teamId,
        batchId,
        ...(hasAdminBilling ? { hasAdminBilling: true } : {}),
        updatedAt: mutationTimestamp
    };

    const adminBillingPayload = hasAdminBilling ? {
        ...adminBillingDetails,
        teamId,
        batchId,
        recipientId,
        updatedAt: serverTimestamp()
    } : null;

    const invalidatesOnlineCheckout = [
        'status',
        'amountDueCents',
        'balanceDueCents',
        'remainingBalanceCents',
        'amountPaidCents',
        'paidAmountCents',
        'amountRefundedCents',
        'refundedAmountCents',
        'manualPayment',
        'refunded',
        'adjustment',
        'paidAt',
        'lastRefundedAt'
    ].some((key) => Object.prototype.hasOwnProperty.call(recipientUpdates, key));

    const checkoutInvalidation = invalidatesOnlineCheckout ? {
        checkoutStatus: 'stale',
        checkoutAttemptToken: deleteField(),
        checkoutUrl: deleteField(),
        paymentLink: deleteField(),
        stripeCheckoutSessionId: deleteField(),
        checkoutAmountCents: deleteField()
    } : {};
    const guardedPayment = isManualPaymentUpdate
        && [expectedDueCents, expectedPaidCents, expectedLatestAuditId].some((value) => value !== undefined);

    if (safeLedgerEntries.length > 0 && !isBalanceAdjustmentUpdate) {
        updatePayload.paymentLedger = arrayUnion(...safeLedgerEntries);
    }

    if (isManualPaymentUpdate || isBalanceAdjustmentUpdate || isCancellationUpdate || requestedAuditFields.length > 0) {
        await runTransaction(db, async (transaction) => {
            const recipientSnapshot = await transaction.get(recipientRef);
            if (!recipientSnapshot.exists()) {
                throw new Error('Fee recipient not found.');
            }
            const recipient = recipientSnapshot.data() || {};
            const transactionUpdatePayload = { ...updatePayload };
            let transactionAdminBillingPayload = adminBillingPayload;
            const amountDueRaw = recipient.amountDueCents ?? recipient.adjustedAmountCents ?? recipient.amountCents ?? 0;
            const amountDueCents = Number.isFinite(Number(amountDueRaw)) ? Math.max(0, Number(amountDueRaw)) : 0;
            const priorPaidRaw = recipient.amountPaidCents ?? recipient.paidAmountCents ?? 0;
            const priorPaidCents = Number.isFinite(Number(priorPaidRaw)) ? Math.max(0, Number(priorPaidRaw)) : 0;

            if (!guardedPayment) Object.assign(transactionUpdatePayload, checkoutInvalidation);

            if (guardedPayment) {
                if (!Number.isSafeInteger(expectedDueCents) || expectedDueCents < 0
                    || !Number.isSafeInteger(expectedPaidCents) || expectedPaidCents < 0
                    || !(expectedLatestAuditId === null || (typeof expectedLatestAuditId === 'string' && expectedLatestAuditId))) {
                    throw new Error('Missing payment balance snapshot.');
                }
                if (expectedDueCents !== amountDueCents || expectedPaidCents !== priorPaidCents
                    || expectedLatestAuditId !== (recipient.latestAuditId ?? null)
                    || !['unpaid', 'partial', 'adjusted'].includes(String(recipient.status || 'unpaid').trim().toLowerCase())) {
                    throw Object.assign(new Error('Balance changed. Refresh before recording another payment.'), { code: 'fee-balance-changed' });
                }

                // Keep in sync with serverOwnedTeamFeeCheckoutFields in firestore.rules.
                const checkoutFields = [
                    'checkoutUrl', 'checkoutURL', 'paymentLink', 'paymentLinkUrl', 'paymentUrl',
                    'checkoutStatus', 'checkoutAttemptToken', 'checkoutAmountCents', 'checkoutCreatedAt',
                    'checkoutCreationReservationId', 'checkoutCreationStartedAt', 'checkoutCreationPayerUid',
                    'checkoutCreationAmountCents', 'checkoutCreationRequest', 'paymentProvider',
                    'stripePaymentStatus', 'stripePaymentAmountCents', 'stripeCheckoutSessionId',
                    'checkoutSessionId', 'lastPaidStripeCheckoutSessionId'
                ];
                const mode = String(recipient.collectionMode || recipient.paymentMode || '').trim().toLowerCase();
                if (!['offline_manual', 'offline', 'manual'].includes(mode)
                    || checkoutFields.some((field) => Object.hasOwn(recipient, field) || Object.hasOwn(unsafeRecipientUpdates, field))) {
                    throw Object.assign(new Error('This recipient is not eligible for offline payment.'), { code: 'fee-payment-validation' });
                }
            }

            if (isManualPaymentUpdate) {
                const remainingBalanceCents = Math.max(0, amountDueCents - priorPaidCents);
                const offlinePaymentEntry = safeLedgerEntries.find((entry) => entry?.type === 'offline_payment');
                const manualPaymentAmountRaw = recipientUpdates.manualPayment?.amountPaidCents
                    ?? offlinePaymentEntry?.amountCents;
                const manualPaymentAmountCents = Number(manualPaymentAmountRaw);

                if (!Number.isFinite(manualPaymentAmountCents) || manualPaymentAmountCents <= 0) {
                    throw new Error('Manual payment amount is required.');
                }
                if (manualPaymentAmountCents > remainingBalanceCents) {
                    throw new Error('Manual payment amount cannot exceed the remaining balance.');
                }

                const amountPaidCents = priorPaidCents + manualPaymentAmountCents;
                const updatedRemainingBalanceCents = Math.max(0, amountDueCents - amountPaidCents);
                const status = updatedRemainingBalanceCents === 0 ? 'paid' : 'partial';
                transactionUpdatePayload.amountPaidCents = amountPaidCents;
                transactionUpdatePayload.remainingBalanceCents = updatedRemainingBalanceCents;
                transactionUpdatePayload.status = status;
                transactionUpdatePayload.paidAt = status === 'paid'
                    ? (recipientUpdates.manualPayment?.paidAt ?? offlinePaymentEntry?.paymentDate ?? serverTimestamp())
                    : null;
            }

            if (isBalanceAdjustmentUpdate) {
                const balanceAdjustmentEntry = safeLedgerEntries.find((entry) => entry?.type === 'balance_adjustment');
                const nestedAdjustmentAmount = recipientUpdates.adjustment?.amountCents;
                const ledgerAdjustmentAmount = balanceAdjustmentEntry?.amountCents;
                const nestedAdjustmentCents = Number(nestedAdjustmentAmount);
                const ledgerAdjustmentCents = Number(ledgerAdjustmentAmount);

                if (
                    nestedAdjustmentAmount !== undefined
                    && ledgerAdjustmentAmount !== undefined
                    && (
                        !Number.isFinite(nestedAdjustmentCents)
                        || !Number.isFinite(ledgerAdjustmentCents)
                        || nestedAdjustmentCents !== ledgerAdjustmentCents
                    )
                ) {
                    throw new Error('Balance adjustment amounts must match.');
                }

                const adjustmentCents = Number(
                    nestedAdjustmentAmount
                    ?? ledgerAdjustmentAmount
                );
                if (!Number.isFinite(adjustmentCents) || adjustmentCents === 0) {
                    throw new Error('Balance adjustment amount is required.');
                }

                const updatedAmountDueCents = Math.max(0, amountDueCents - adjustmentCents);
                const updatedRemainingBalanceCents = Math.max(0, updatedAmountDueCents - priorPaidCents);
                const status = updatedRemainingBalanceCents === 0
                    ? 'paid'
                    : priorPaidCents > 0
                        ? 'partial'
                        : 'unpaid';

                transactionUpdatePayload.status = status;
                transactionUpdatePayload.amountDueCents = updatedAmountDueCents;
                transactionUpdatePayload.remainingBalanceCents = updatedRemainingBalanceCents;
                ['amountPaidCents', 'paidAmountCents'].forEach((field) => {
                    if (Object.prototype.hasOwnProperty.call(transactionUpdatePayload, field)) {
                        transactionUpdatePayload[field] = priorPaidCents;
                    }
                });
                transactionUpdatePayload.adjustment = {
                    ...(recipientUpdates.adjustment || {}),
                    amountCents: adjustmentCents,
                    previousAmountDueCents: amountDueCents,
                    amountDueCents: updatedAmountDueCents
                };

                if (safeLedgerEntries.length > 0) {
                    const reconciledLedgerEntries = safeLedgerEntries.map((entry) => (
                        entry?.type === 'balance_adjustment'
                            ? {
                                ...entry,
                                amountCents: adjustmentCents,
                                previousAmountDueCents: amountDueCents,
                                amountDueCents: updatedAmountDueCents
                            }
                            : entry
                    ));
                    transactionUpdatePayload.paymentLedger = arrayUnion(...reconciledLedgerEntries);
                }

                if (transactionAdminBillingPayload) {
                    transactionAdminBillingPayload = {
                        ...transactionAdminBillingPayload,
                        amountCents: adjustmentCents,
                        previousAmountDueCents: amountDueCents,
                        amountDueCents: updatedAmountDueCents
                    };
                }
            }

            if (isCancellationUpdate && priorPaidCents > 0) {
                throw new Error('Paid recipients must be refunded before canceling the balance.');
            }

            const auditedChangedFields = TEAM_FEE_AUDIT_FIELDS.filter((field) => (
                Object.prototype.hasOwnProperty.call(transactionUpdatePayload, field)
                && !Object.is(transactionUpdatePayload[field], recipient[field])
            ));
            if (auditedChangedFields.length > 0 && !mutationActorId) {
                throw new Error('Fee amount and status changes require an audit actor.');
            }

            if (auditedChangedFields.length > 0) {
                const auditId = createTeamFeeLedgerEntryId('fee_mutation');
                const auditRef = doc(db, 'teams', teamId, 'feeBatches', batchId, 'feeRecipients', recipientId, 'audit', auditId);
                transactionUpdatePayload.latestAuditId = auditId;
                transactionUpdatePayload.latestAuditActorId = deleteField();
                transactionUpdatePayload.latestAuditAt = mutationTimestamp;
                transaction.set(auditRef, {
                    teamId,
                    batchId,
                    recipientId,
                    actorId: mutationActorId,
                    changedFields: auditedChangedFields,
                    mutationType: String(adminBillingDetails?.type || 'fee_update'),
                    changedAt: mutationTimestamp
                });
            }

            transaction.update(recipientRef, transactionUpdatePayload);
            if (transactionAdminBillingPayload) {
                transaction.set(adminBillingRef, transactionAdminBillingPayload, { merge: true });
            }
        });
        return;
    }

    await updateDoc(recipientRef, { ...updatePayload, ...checkoutInvalidation });
    if (adminBillingPayload) {
        await setDoc(adminBillingRef, adminBillingPayload, { merge: true });
    }
}

export async function createTeamFeeBatch(teamId, feeDraft, recipients = [], user = {}) {
    if (!teamId) throw new Error('Team ID is required.');
    if (!feeDraft?.title) throw new Error('Fee title is required.');
    if (!feeDraft?.amountCents || feeDraft.amountCents <= 0) throw new Error('Fee amount is required.');
    if (!feeDraft?.dueDate) throw new Error('Due date is required.');
    const normalizedCollectionMode = String(feeDraft?.collectionMode || 'offline_manual').trim().toLowerCase();
    const collectionMode = ['online_stripe', 'online', 'stripe', 'stripe_checkout'].includes(normalizedCollectionMode)
        ? 'online_stripe'
        : ['offline_manual', 'offline', 'manual', ''].includes(normalizedCollectionMode)
            ? 'offline_manual'
            : null;
    if (!collectionMode) throw new Error('Choose how families should pay this fee.');
    if (collectionMode === 'online_stripe' && recipients.some((recipient) => !recipient?.playerId)) {
        throw new Error('Online Stripe collection requires roster recipients with player IDs.');
    }

    const normalizedRecipients = normalizeTeamFeeRecipientRecords(recipients);
    if (!normalizedRecipients.length) throw new Error('At least one recipient is required.');
    assertTeamFeeRecipientLimit(normalizedRecipients.length);

    const batchRef = doc(collection(db, `teams/${teamId}/feeBatches`));
    const write = writeBatch(db);
    const now = serverTimestamp();
    const offlinePaymentInstructions = collectionMode === 'offline_manual'
        ? (feeDraft.offlinePaymentInstructions || 'Collect payment outside ALL PLAYS. No online payment is processed.')
        : '';

    write.set(batchRef, {
        teamId,
        title: feeDraft.title,
        amountCents: feeDraft.amountCents,
        dueDate: feeDraft.dueDate,
        notes: feeDraft.notes || '',
        recipientCount: normalizedRecipients.length,
        status: 'open',
        collectionMode,
        offlinePaymentInstructions,
        lineItems: feeDraft.lineItems || [],
        installments: feeDraft.installments || [],
        createdBy: user.uid || null,
        createdByEmail: user.email || user.profileEmail || null,
        createdAt: now,
        updatedAt: now
    });

    normalizedRecipients.forEach((recipient) => {
        const recipientRef = doc(db, `teams/${teamId}/feeBatches/${batchRef.id}/feeRecipients/${recipient.playerId}`);
        write.set(recipientRef, {
            ...recipient,
            batchId: batchRef.id,
            teamId,
            feeTitle: feeDraft.title,
            amountCents: feeDraft.amountCents,
            dueDate: feeDraft.dueDate,
            notes: feeDraft.notes || '',
            status: 'unpaid',
            collectionMode,
            offlinePaymentInstructions,
            lineItems: feeDraft.lineItems || [],
            installments: feeDraft.installments || [],
            createdAt: now,
            updatedAt: now
        });
    });

    await write.commit();
    return { id: batchRef.id };
}

function normalizeParentRegistrationEmail(value = '') {
    return String(value || '').trim().toLowerCase();
}

function formatParentRegistrationStatusLabel(status = '') {
    const normalized = normalizeRegistrationStatus(status);
    const labels = {
        pending: 'Pending Review',
        waitlisted: 'Waitlisted',
        'offer-extended': 'Offer Extended',
        'offer-accepted': 'Offer Accepted',
        enrolled: 'Enrolled',
        released: 'Released',
        rejected: 'Rejected'
    };
    return labels[normalized] || 'Pending Review';
}

export const PARENT_REGISTRATION_IDENTITY_QUERY_LIMIT = 10;

async function queryRegistrationIdentityPage(fieldPath, value, previousCursor = null) {
    const constraints = [
        where(fieldPath, '==', value),
        orderBy(documentId(), 'desc')
    ];
    if (previousCursor) constraints.push(startAfterQuery(previousCursor));
    constraints.push(limitQuery(PARENT_REGISTRATION_IDENTITY_QUERY_LIMIT));

    const snapshot = await getDocs(query(collectionGroup(db, 'registrations'), ...constraints));
    return {
        snapshot,
        cursor: snapshot.docs.at(-1) || null,
        hasMore: snapshot.docs.length === PARENT_REGISTRATION_IDENTITY_QUERY_LIMIT
    };
}

export async function queryRegistrationsByGuardianEmail(email, previousCursor = null) {
    const normalizedEmail = normalizeParentRegistrationEmail(email);
    if (!normalizedEmail) return { snapshot: { docs: [] }, cursor: null };
    return queryRegistrationIdentityPage('guardian.email', normalizedEmail, previousCursor);
}

export async function queryRegistrationsBySubmitterUid(userId, previousCursor = null) {
    const normalizedUserId = String(userId || '').trim();
    if (!normalizedUserId) return { snapshot: { docs: [] }, cursor: null };
    return queryRegistrationIdentityPage('submittedByUserId', normalizedUserId, previousCursor);
}

function getParentRegistrationDocumentKey(registrationDoc) {
    const registrationData = registrationDoc.data() || {};
    return registrationDoc.ref?.path || [registrationData.teamId, registrationData.formId, registrationDoc.id].join('/');
}

function getParentRegistrationSubmittedAtSortParts(registrationDoc) {
    const registration = registrationDoc.data() || {};
    const submittedAt = registration.submittedAt || registration.createdAt;
    if (Number.isFinite(submittedAt?.seconds) && Number.isFinite(submittedAt?.nanoseconds)) {
        return {
            seconds: submittedAt.seconds,
            nanoseconds: submittedAt.nanoseconds
        };
    }

    const milliseconds = submittedAt?.toMillis
        ? submittedAt.toMillis()
        : (submittedAt ? new Date(submittedAt).getTime() : 0);
    if (!Number.isFinite(milliseconds)) return { seconds: 0, nanoseconds: 0 };

    const seconds = Math.floor(milliseconds / 1000);
    return {
        seconds,
        nanoseconds: Math.floor((milliseconds - (seconds * 1000)) * 1000000)
    };
}

function compareParentRegistrationDocuments(a, b) {
    const aSubmittedAt = getParentRegistrationSubmittedAtSortParts(a);
    const bSubmittedAt = getParentRegistrationSubmittedAtSortParts(b);
    if (aSubmittedAt.seconds !== bSubmittedAt.seconds) {
        return bSubmittedAt.seconds - aSubmittedAt.seconds;
    }
    if (aSubmittedAt.nanoseconds !== bSubmittedAt.nanoseconds) {
        return bSubmittedAt.nanoseconds - aSubmittedAt.nanoseconds;
    }

    const aKey = getParentRegistrationDocumentKey(a);
    const bKey = getParentRegistrationDocumentKey(b);
    if (aKey === bKey) return 0;
    return aKey < bKey ? 1 : -1;
}

export function mergeParentRegistrationQueryResults(querySnapshots = []) {
    const documentsByKey = new Map();
    querySnapshots.forEach((snapshot) => {
        (snapshot?.docs || []).forEach((registrationDoc) => {
            const key = getParentRegistrationDocumentKey(registrationDoc);
            if (!documentsByKey.has(key)) documentsByKey.set(key, registrationDoc);
        });
    });

    return [...documentsByKey.values()].sort(compareParentRegistrationDocuments);
}

export const PARENT_REGISTRATION_APPLICATION_PAGE_SIZE = 10;

function buildParentRegistrationError(kind, identity) {
    const messages = {
        query: 'Some registration applications could not be loaded. Retry this registration page.',
        enrichment: 'Some registration application details could not be loaded. Retry this registration page.'
    };
    return {
        code: `parent-registration-${kind}-failed`,
        identity,
        retryable: true,
        message: messages[kind]
    };
}

async function enrichParentRegistrationApplicationDocuments(registrationDocs = []) {
    const teamCache = new Map();
    const formCache = new Map();
    const enriched = await Promise.all(registrationDocs.map(async (registrationDoc) => {
        const registration = { id: registrationDoc.id, ...(registrationDoc.data() || {}) };
        const registrationKey = getParentRegistrationDocumentKey(registrationDoc);
        const teamId = registration.teamId || '';
        const formId = registration.formId || '';
        const player = getRegistrationPlayerDraft(registration);
        const guardians = getRegistrationGuardianDrafts(registration);
        const errors = [];

        let team = null;
        if (teamId) {
            if (!teamCache.has(teamId)) {
                teamCache.set(teamId, getTeam(teamId)
                    .then((value) => ({ value, error: null }))
                    .catch(() => ({
                        value: null,
                        error: buildParentRegistrationError('enrichment', `team:${teamId}`)
                    })));
            }
            const teamResult = await teamCache.get(teamId);
            team = teamResult.value;
            if (teamResult.error) {
                errors.push({
                    ...teamResult.error,
                    registrationId: registration.id,
                    registrationKey
                });
            }
        }

        let form = null;
        if (!registration.programName && teamId && formId) {
            const formKey = `${teamId}::${formId}`;
            if (!formCache.has(formKey)) {
                formCache.set(formKey, getDoc(doc(db, `teams/${teamId}/registrationForms`, formId))
                    .then((snapshot) => ({
                        value: snapshot.exists() ? (snapshot.data() || {}) : null,
                        error: null
                    }))
                    .catch(() => ({
                        value: null,
                        error: buildParentRegistrationError('enrichment', `form:${formKey}`)
                    })));
            }
            const formResult = await formCache.get(formKey);
            form = formResult.value;
            if (formResult.error) {
                errors.push({
                    ...formResult.error,
                    registrationId: registration.id,
                    registrationKey
                });
            }
        }

        const selectedOption = registration.selectedOption || {};
        return {
            application: {
                id: registration.id,
                registrationKey,
                teamId,
                formId,
                teamName: team?.name || registration.teamName || form?.teamName || 'Team registration',
                programName: registration.programName || form?.programName || form?.title || 'Registration',
                playerName: player.name || registration.participant?.name || 'Unnamed player',
                guardianEmail: guardians[0]?.email || registration.guardian?.email || '',
                status: normalizeRegistrationStatus(registration.status),
                statusLabel: formatParentRegistrationStatusLabel(registration.status),
                selectedOptionLabel: selectedOption.title || selectedOption.label || '',
                submittedAt: registration.submittedAt || registration.createdAt || null
            },
            errors
        };
    }));

    return {
        applications: enriched.map((result) => result.application),
        errors: enriched.flatMap((result) => result.errors)
    };
}

export async function listParentRegistrationApplicationsPage(userProfile = {}, options = {}) {
    const email = normalizeParentRegistrationEmail(userProfile.email || auth.currentUser?.email);
    const userId = String(userProfile.id || userProfile.uid || auth.currentUser?.uid || '').trim();
    const cursor = options.cursor || {};
    const queryDefinitions = [
        email ? {
            identity: 'guardian-email',
            cursorKey: 'guardianEmail',
            load: () => queryRegistrationsByGuardianEmail(email, cursor.guardianEmail || null)
        } : null,
        userId ? {
            identity: 'submitter-uid',
            cursorKey: 'submittedByUserId',
            load: () => queryRegistrationsBySubmitterUid(userId, cursor.submittedByUserId || null)
        } : null
    ].filter(Boolean);
    const nextCursor = {
        guardianEmail: cursor.guardianEmail || null,
        submittedByUserId: cursor.submittedByUserId || null
    };

    if (queryDefinitions.length === 0) {
        return { applications: [], nextCursor: null, retryCursor: null, hasMore: false, errors: [] };
    }

    const queryResults = await Promise.all(queryDefinitions.map(async (definition) => {
        try {
            return { definition, page: await definition.load(), error: null };
        } catch {
            return {
                definition,
                page: { snapshot: { docs: [] }, cursor: null, hasMore: false },
                error: buildParentRegistrationError('query', definition.identity)
            };
        }
    }));
    const pageDocuments = mergeParentRegistrationQueryResults(
        queryResults.map((result) => result.page.snapshot)
    ).slice(0, PARENT_REGISTRATION_APPLICATION_PAGE_SIZE);
    const pageDocumentKeys = new Set(pageDocuments.map(getParentRegistrationDocumentKey));

    let hasMore = queryResults.some((result) => result.error);
    queryResults.forEach((result) => {
        if (result.error) return;
        let consumedCount = 0;
        for (const registrationDoc of result.page.snapshot.docs) {
            if (!pageDocumentKeys.has(getParentRegistrationDocumentKey(registrationDoc))) break;
            nextCursor[result.definition.cursorKey] = registrationDoc;
            consumedCount += 1;
        }
        if (consumedCount < result.page.snapshot.docs.length || result.page.hasMore) {
            hasMore = true;
        }
    });

    const enrichment = await enrichParentRegistrationApplicationDocuments(pageDocuments);
    const errors = [
        ...queryResults.map((result) => result.error).filter(Boolean),
        ...enrichment.errors
    ];
    return {
        applications: enrichment.applications,
        nextCursor: (hasMore || enrichment.errors.length > 0) ? nextCursor : null,
        retryCursor: errors.length > 0 ? cursor : null,
        hasMore,
        errors
    };
}

async function listParentRegistrationApplicationsForProfile(userProfile = {}) {
    const email = normalizeParentRegistrationEmail(userProfile.email || auth.currentUser?.email);
    const userId = String(userProfile.id || userProfile.uid || auth.currentUser?.uid || '').trim();
    if (!email && !userId) return [];

    const registrationQueryLoaders = [];
    if (email) {
        registrationQueryLoaders.push((cursor) => queryRegistrationsByGuardianEmail(email, cursor));
    }
    if (userId) {
        registrationQueryLoaders.push((cursor) => queryRegistrationsBySubmitterUid(userId, cursor));
    }

    const queryResults = await Promise.all(registrationQueryLoaders.map(async (loadRegistrationPage) => {
        try {
            const snapshots = [];
            let cursor = null;
            let hasMore = true;
            while (hasMore) {
                const page = await loadRegistrationPage(cursor);
                snapshots.push(page.snapshot);
                cursor = page.cursor;
                hasMore = page.hasMore && Boolean(cursor);
            }
            return { snapshots, error: null };
        } catch (error) {
            return { snapshots: null, error };
        }
    }));
    const successfulResults = queryResults.filter((result) => result.snapshots);
    if (successfulResults.length === 0) {
        throw queryResults.find((result) => result.error)?.error || new Error('Registration applications could not be loaded.');
    }
    const registrationDocs = mergeParentRegistrationQueryResults(
        successfulResults.flatMap((result) => result.snapshots)
    );

    const teamCache = new Map();
    const formCache = new Map();

    const applications = await Promise.all(registrationDocs.map(async (registrationDoc) => {
        const registration = { id: registrationDoc.id, ...(registrationDoc.data() || {}) };
        const teamId = registration.teamId || '';
        const formId = registration.formId || '';
        const player = getRegistrationPlayerDraft(registration);
        const guardians = getRegistrationGuardianDrafts(registration);

        let team = null;
        if (teamId) {
            if (!teamCache.has(teamId)) teamCache.set(teamId, await getTeam(teamId));
            team = await teamCache.get(teamId);
        }

        let form = null;
        if (!registration.programName && teamId && formId) {
            const formKey = `${teamId}::${formId}`;
            if (!formCache.has(formKey)) {
                formCache.set(formKey, getDoc(doc(db, `teams/${teamId}/registrationForms`, formId)).then((snap) => snap.exists() ? (snap.data() || {}) : null));
            }
            form = await formCache.get(formKey);
        }

        const selectedOption = registration.selectedOption || {};
        return {
            id: registration.id,
            teamId,
            formId,
            teamName: team?.name || registration.teamName || form?.teamName || 'Team registration',
            programName: registration.programName || form?.programName || form?.title || 'Registration',
            playerName: player.name || registration.participant?.name || 'Unnamed player',
            guardianEmail: guardians[0]?.email || registration.guardian?.email || '',
            status: normalizeRegistrationStatus(registration.status),
            statusLabel: formatParentRegistrationStatusLabel(registration.status),
            selectedOptionLabel: selectedOption.title || selectedOption.label || '',
            submittedAt: registration.submittedAt || registration.createdAt || null
        };
    }));

    return applications;
}

export async function getParentDashboardData(userId) {
    const userProfile = (await getUserProfile(userId)) || {};

    try {
        const approvedRequests = await listMyParentMembershipRequests(userId);
        const parentRequestSync = mergeApprovedParentMembershipRequests(userProfile, approvedRequests);
        if (parentRequestSync.changed) {
            await updateUserProfile(userId, parentRequestSync.userUpdate);
            Object.assign(userProfile, parentRequestSync.userUpdate);
        }
    } catch (error) {
        console.warn('[parent-dashboard] Failed to sync approved parent membership requests:', error);
    }

    if (!userProfile.parentOf || userProfile.parentOf.length === 0) {
        return {
            upcomingGames: [],
            children: [],
            dashboardState: {
                kind: 'no-links',
                blockedLinkCount: 0,
                staleLinkCount: 0,
                teamEventErrors: 0
            }
        };
    }

    const normalizedParentScope = await normalizeParentScopeLinks(userProfile.parentOf);
    const children = normalizedParentScope.activeLinks;
    const dashboardState = {
        kind: 'ready',
        blockedLinkCount: normalizedParentScope.blockedLinkCount || 0,
        staleLinkCount: normalizedParentScope.staleLinkCount || 0,
        teamEventErrors: 0
    };
    const existingParentTeamIds = Array.isArray(userProfile.parentTeamIds) ? userProfile.parentTeamIds : [];
    const existingParentPlayerKeys = Array.isArray(userProfile.parentPlayerKeys) ? userProfile.parentPlayerKeys : [];
    const normalizedParentTeamIds = normalizedParentScope.parentTeamIds;
    const expectedParentPlayerKeys = normalizedParentScope.parentPlayerKeys;
    const needsParentAccessBackfill =
        JSON.stringify(normalizedParentTeamIds.slice().sort()) !== JSON.stringify(existingParentTeamIds.slice().sort()) ||
        JSON.stringify(expectedParentPlayerKeys.slice().sort()) !== JSON.stringify(existingParentPlayerKeys.slice().sort());
    if (needsParentAccessBackfill) {
        try {
            await updateUserProfile(userId, {
                parentTeamIds: normalizedParentTeamIds,
                parentPlayerKeys: expectedParentPlayerKeys
            });
        } catch (error) {
            console.warn('[parent-dashboard] Failed to backfill parent access keys before loading roster:', error);
        }
    }

    const activeChildren = [];
    const upcomingGames = [];

    // Cache events per team to avoid duplicate reads when a parent
    // has multiple players on the same team.
    const eventsByTeam = new Map();

    // Use a single "today" boundary for all filtering
    const now = new Date();
    now.setHours(0, 0, 0, 0);

    for (const child of children) {
        activeChildren.push(child);

        let events = eventsByTeam.get(child.teamId);
        if (events === undefined) {
            try {
                events = await getEvents(child.teamId);
            } catch (error) {
                console.warn('[parent-dashboard] Failed to load team events for parent child link:', {
                    teamId: child.teamId,
                    playerId: child.playerId,
                    error
                });
                dashboardState.teamEventErrors += 1;
                events = [];
            }
            eventsByTeam.set(child.teamId, events);
        }

        const futureEvents = events
            .filter(e => {
                const d = e.date?.toDate ? e.date.toDate() : new Date(e.date);
                return d >= now;
            })
            .map(e => ({
                ...e,
                teamId: child.teamId,
                teamName: child.teamName,
                childName: child.playerName
            }));

        upcomingGames.push(...futureEvents);
    }

    // Sort by date
    upcomingGames.sort((a, b) => {
        const dA = a.date.toDate ? a.date.toDate() : new Date(a.date);
        const dB = b.date.toDate ? b.date.toDate() : new Date(b.date);
        return dA - dB;
    });

    if (activeChildren.length === 0) {
        if (dashboardState.blockedLinkCount > 0) {
            dashboardState.kind = 'access-blocked';
        } else if (dashboardState.staleLinkCount > 0) {
            dashboardState.kind = 'stale-links';
        } else {
            dashboardState.kind = 'no-links';
        }
    } else if (dashboardState.blockedLinkCount > 0 || dashboardState.teamEventErrors > 0) {
        dashboardState.kind = 'degraded';
    }

    return { upcomingGames, children: activeChildren, dashboardState };
}

export async function updatePlayerProfile(teamId, playerId, data) {
    // Restricted update for parents.
    // SECURITY: sensitive fields must never live on the public player doc.
    const publicInput = { ...(data || {}) };
    const hasPhotoPath = Object.prototype.hasOwnProperty.call(publicInput, 'photoPath');
    const photoPath = hasPhotoPath ? (publicInput.photoPath || null) : undefined;
    delete publicInput.photoPath;
    assertNoSensitivePlayerFields(publicInput);
    const now = Timestamp.now();

    // Public player doc: allow the display URL and non-sensitive roster profile
    // fields. The cleanup path is stored in the linked private profile because
    // Firebase download URLs expose encoded object paths.
    const publicUpdate = {};
    if (Object.prototype.hasOwnProperty.call(publicInput, 'photoUrl')) {
        publicUpdate.photoUrl = publicInput.photoUrl || null;
    }
    if (Object.prototype.hasOwnProperty.call(publicInput, 'profile')) {
        publicUpdate.profile = publicInput.profile || {};
    }
    if (!hasPhotoPath) {
        if (Object.keys(publicUpdate).length > 0) {
            await updateDoc(doc(db, `teams/${teamId}/players`, playerId), {
                ...publicUpdate,
                updatedAt: now
            });
        }
        return;
    }
    const batch = writeBatch(db);
    batch.update(doc(db, `teams/${teamId}/players`, playerId), {
            ...publicUpdate,
            photoPath: deleteField(),
            updatedAt: now
    });
    batch.set(doc(db, `teams/${teamId}/players/${playerId}/private/profile`), {
        photoPath,
        updatedAt: now
    }, { merge: true });
    await batch.commit();
}

export async function updatePlayerPrivateProfile(teamId, playerId, data) {
    const privateUpdate = {};
    if (Object.prototype.hasOwnProperty.call(data, 'emergencyContact')) {
        privateUpdate.emergencyContact = data.emergencyContact || null;
    }
    if (Object.prototype.hasOwnProperty.call(data, 'medicalInfo')) {
        privateUpdate.medicalInfo = data.medicalInfo || '';
    }
    if (Object.prototype.hasOwnProperty.call(data, 'photoPath')) {
        privateUpdate.photoPath = data.photoPath || null;
    }
    if (Object.keys(privateUpdate).length > 0) {
        privateUpdate.updatedAt = Timestamp.now();
        const ref = doc(db, `teams/${teamId}/players/${playerId}/private/profile`);
        await setDoc(ref, privateUpdate, { merge: true });
    }
}

export async function getPlayerPrivateProfile(teamId, playerId) {
    const ref = doc(db, `teams/${teamId}/players/${playerId}/private/profile`);
    const snap = await getDoc(ref);
    return snap.exists() ? (snap.data() || {}) : null;
}

function buildParentSeasonKey(teamId, playerId) {
    return `${teamId || ''}::${playerId || ''}`;
}

function resolveAllowedAthleteSeasonLinks(parentLinks = []) {
    const allowed = new Map();
    (parentLinks || []).forEach((link) => {
        if (!link?.teamId || !link?.playerId) return;
        allowed.set(buildParentSeasonKey(link.teamId, link.playerId), link);
    });
    return allowed;
}

async function buildAthleteProfileSeasonSummary(link) {
    const [team, playerSnap, games] = await Promise.all([
        getTeam(link.teamId, { includeInactive: true }),
        getDoc(doc(db, `teams/${link.teamId}/players`, link.playerId)),
        getGames(link.teamId, { requireCompleteSharedGames: true })
    ]);

    if (!team || !playerSnap.exists()) {
        return null;
    }

    const player = playerSnap.data() || {};
    const seasonStatGames = (games || []).filter((game) => {
        if (String(game?.trackingEngine || '').trim().toLowerCase() !== 'diamond-v2') return true;
        const status = String(game?.status || '').trim().toLowerCase();
        const liveStatus = String(game?.liveStatus || '').trim().toLowerCase();
        return ['completed', 'complete', 'final'].includes(status)
            || ['completed', 'complete', 'final'].includes(liveStatus);
    });
    const seasonStats = await loadCompleteAthleteProfileSeasonStats({
        teamId: link.teamId,
        games: seasonStatGames,
        playerId: link.playerId,
        loadClassicPlayerRecord: async (teamId, gameId, playerId) => {
            const gameRef = getGameDocRef(teamId, gameId);
            const statsSnap = await getDoc(doc(db, `${gameRef.path}/aggregatedStats`, playerId));
            return statsSnap.exists() ? (statsSnap.data() || {}) : null;
        }
    });

    return {
        seasonKey: buildParentSeasonKey(link.teamId, link.playerId),
        teamId: link.teamId,
        teamName: team.name || link.teamName || 'Team',
        playerId: link.playerId,
        playerName: link.playerName || player.name || 'Athlete',
        playerPhotoUrl: player.photoUrl || link.playerPhotoUrl || null,
        gamesPlayed: seasonStats.gamesPlayed,
        totalTimeMs: seasonStats.totalTimeMs,
        statTotals: seasonStats.statTotals,
        ...(seasonStats.evidence
            ? {
                playingTimeComplete: seasonStats.playingTimeComplete,
                playingTimeEvidence: {
                    complete: seasonStats.evidence.playingTime?.complete === true,
                    instructions: seasonStats.evidence.playingTime?.instructions || 'Unavailable playing time is unknown, never zero.'
                },
                statEvidence: {
                    complete: seasonStats.evidence.complete === true,
                    readComplete: seasonStats.evidence.readComplete === true,
                    visibility: 'public',
                    completeStatKeys: Array.isArray(seasonStats.evidence.completeStatKeys)
                        ? seasonStats.evidence.completeStatKeys
                        : [],
                    omittedOrIncompleteStatKeys: Array.isArray(seasonStats.evidence.omittedOrIncompleteStatKeys)
                        ? seasonStats.evidence.omittedOrIncompleteStatKeys
                        : [],
                    instructions: 'Only complete public totals are stored. Omitted counters are unknown, never zero.'
                }
            }
            : {}),
        gameClips: collectAthleteGameClipsForPlayer(games, {
            teamId: link.teamId,
            teamName: team.name || link.teamName || 'Team',
            playerId: link.playerId
        })
    };
}

function sanitizeAthleteProfileMediaName(fileName) {
    return String(fileName || 'media').replace(/[^\w.\-]+/g, '_');
}

const PRIMARY_ATHLETE_PROFILE_MEDIA_PREFIX = 'primary://';

function buildPrimaryAthleteProfileMediaPath(storagePath) {
    return `${PRIMARY_ATHLETE_PROFILE_MEDIA_PREFIX}${storagePath}`;
}

function resolveAthleteProfileMediaStorage(storagePath) {
    const normalizedPath = String(storagePath || '').trim();
    if (normalizedPath.startsWith(PRIMARY_ATHLETE_PROFILE_MEDIA_PREFIX)) {
        return {
            storageClient: storage,
            objectPath: normalizedPath.slice(PRIMARY_ATHLETE_PROFILE_MEDIA_PREFIX.length)
        };
    }
    return {
        storageClient: imageStorage,
        objectPath: normalizedPath
    };
}

export async function reserveAthleteProfileMediaOwnership(userId, profileId, options = {}) {
    const normalizedUserId = String(userId || '').trim();
    const normalizedProfileId = String(profileId || '').trim();
    if (!normalizedUserId) {
        throw new Error('A signed-in parent account is required to reserve athlete profile media.');
    }
    if (!normalizedProfileId) {
        throw new Error('A profile id is required to reserve athlete profile media.');
    }

    const profileRef = doc(db, 'athleteProfiles', normalizedProfileId);
    if (options.isNewProfile === true) {
        await setDoc(profileRef, {
            parentUserId: normalizedUserId,
            mediaUploadReservation: true,
            updatedAt: serverTimestamp()
        }, { merge: true });
        return { id: normalizedProfileId, created: true };
    }

    return runTransaction(db, async (transaction) => {
        const profileSnap = await transaction.get(profileRef);
        if (profileSnap.exists()) {
            if (profileSnap.data()?.parentUserId !== normalizedUserId) {
                throw new Error('You do not have permission to upload media for this athlete profile.');
            }
            return { id: normalizedProfileId, created: false };
        }

        transaction.set(profileRef, {
            parentUserId: normalizedUserId,
            privacy: 'private',
            mediaUploadReservation: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
        return { id: normalizedProfileId, created: true };
    });
}

export async function releaseAthleteProfileMediaReservation(userId, profileId) {
    const normalizedUserId = String(userId || '').trim();
    const normalizedProfileId = String(profileId || '').trim();
    if (!normalizedUserId || !normalizedProfileId) return false;

    const profileRef = doc(db, 'athleteProfiles', normalizedProfileId);
    return runTransaction(db, async (transaction) => {
        const profileSnap = await transaction.get(profileRef);
        if (!profileSnap.exists()) return false;
        const profile = profileSnap.data() || {};
        if (profile.parentUserId !== normalizedUserId || profile.mediaUploadReservation !== true) {
            return false;
        }

        const hasSavedProfileData = Object.prototype.hasOwnProperty.call(profile, 'athlete') ||
            Array.isArray(profile.seasons);
        if (hasSavedProfileData) {
            transaction.update(profileRef, {
                mediaUploadReservation: deleteField(),
                updatedAt: serverTimestamp()
            });
            return true;
        }

        transaction.delete(profileRef);
        return true;
    });
}

export async function uploadAthleteProfileMedia(userId, profileId, file, options = {}) {
    if (!userId) {
        throw new Error('A signed-in parent account is required to upload athlete profile media.');
    }
    if (!profileId) {
        throw new Error('A profile id is required to upload athlete profile media.');
    }
    if (!file) {
        throw new Error('Select a media file to upload.');
    }

    if (!auth.currentUser || auth.currentUser.uid !== userId) {
        throw new Error('The signed-in parent account does not match this athlete profile upload.');
    }

    const safeName = sanitizeAthleteProfileMediaName(file.name);
    const kind = options.kind === 'profile-photo' ? 'profile-photo' : 'clip';
    const storagePath = `athlete-profile-media/${userId}/${profileId}/${Date.now()}_${createSecureUploadToken()}_${kind}_${safeName}`;
    const storageRef = ref(storage, storagePath);
    const snapshot = await uploadStorageCandidateOrDelete(storageRef, file);
    const url = await getDownloadUrlOrDeleteUpload(snapshot.ref);
    const mimeType = String(file.type || '').trim();
    const mediaType = kind === 'profile-photo'
        ? 'image'
        : (mimeType.startsWith('video/') ? 'video' : (mimeType.startsWith('image/') ? 'image' : 'link'));

    return {
        url,
        storagePath: buildPrimaryAthleteProfileMediaPath(storagePath),
        mimeType,
        sizeBytes: Number.isFinite(file.size) ? file.size : null,
        uploadedAtMs: Date.now(),
        mediaType
    };
}

export async function deleteAthleteProfileMediaByPath(storagePath) {
    if (!storagePath) return;
    const resolved = resolveAthleteProfileMediaStorage(storagePath);
    if (!resolved.objectPath) return;
    const storageRef = ref(resolved.storageClient, resolved.objectPath);
    await deleteObject(storageRef);
}

export async function listAthleteProfilesForParent(userId) {
    const snapshot = await getDocs(query(
        collection(db, 'athleteProfiles'),
        where('parentUserId', '==', userId)
    ));

    return snapshot.docs
        .map((docSnap) => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
        .filter((profile) => profile.mediaUploadReservation !== true)
        .sort((a, b) => {
            const aTime = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : 0;
            const bTime = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : 0;
            return bTime - aTime;
        });
}

export async function getAthleteProfile(profileId) {
    const profileRef = doc(db, 'athleteProfiles', profileId);
    const profileSnap = await getDoc(profileRef);
    if (!profileSnap.exists()) {
        return null;
    }

    const profile = { id: profileSnap.id, ...(profileSnap.data() || {}) };
    const currentUserId = auth.currentUser?.uid || null;
    const isOwner = currentUserId && profile.parentUserId === currentUserId;
    if (profile.privacy !== 'public' && !isOwner) {
        return null;
    }

    return profile;
}

export async function saveAthleteProfile(userId, draft, options = {}) {
    // Do not let normalization silently drop media and schedule its Storage cleanup.
    const clips = Array.isArray(draft?.clips) ? draft.clips : [];
    if (clips.length > MAX_ATHLETE_PROFILE_CLIPS) {
        throw new Error('Save at most ' + MAX_ATHLETE_PROFILE_CLIPS + ' highlight clips.');
    }
    if (clips.some((clip) => (clip?.url || clip?.storagePath) && !normalizeAthleteProfileClipUrl(clip.url))) {
        throw new Error('Fix or remove invalid highlight clip links before saving.');
    }
    for (const [index, clip] of clips.entries()) {
        for (const [field, name] of [['title', 'title'], ['label', 'note']]) {
            if (String(clip?.[field] || '').trim().length > MAX_ATHLETE_PROFILE_CLIP_TEXT_LENGTH) {
                throw new Error(`Highlight clip ${index + 1} ${name} must be at most ${MAX_ATHLETE_PROFILE_CLIP_TEXT_LENGTH} characters.`);
            }
        }
    }
    const userProfile = await getUserProfile(userId);
    const parentLinks = Array.isArray(userProfile?.parentOf) ? userProfile.parentOf : [];
    const allowedSeasons = resolveAllowedAthleteSeasonLinks(parentLinks);
    const normalized = normalizeAthleteProfileDraft(draft);
    const selectedSeasonKeys = normalized.selectedSeasonKeys.filter((key) => allowedSeasons.has(key));

    if (!selectedSeasonKeys.length) {
        throw new Error('Select at least one linked season to build an athlete profile.');
    }

    const seasonSummaries = [];
    for (const seasonKey of selectedSeasonKeys) {
        const seasonLink = allowedSeasons.get(seasonKey);
        if (!seasonLink) {
            console.warn(`Season key ${seasonKey} not found in allowed seasons, skipping`);
            continue;
        }

        const summary = await buildAthleteProfileSeasonSummary(seasonLink);
        if (summary) seasonSummaries.push(summary);
    }

    if (!seasonSummaries.length) {
        throw new Error('No eligible linked seasons were found for this athlete profile.');
    }

    const coverSeason = seasonSummaries.find((season) => season.playerPhotoUrl) || seasonSummaries[0];
    const profileRef = options.profileId
        ? doc(db, 'athleteProfiles', options.profileId)
        : doc(collection(db, 'athleteProfiles'));
    const existingSnap = options.profileId && options.isNewProfile !== true ? await getDoc(profileRef) : null;
    const existingProfile = existingSnap?.exists() ? { id: existingSnap.id, ...(existingSnap.data() || {}) } : null;
    if (existingProfile && existingProfile.parentUserId !== userId) {
        throw new Error('You do not have permission to edit this athlete profile.');
    }

    const cleanupPaths = collectAthleteProfileMediaCleanupPaths(existingProfile || {}, normalized);
    const payload = {
        parentUserId: userId,
        athlete: {
            name: normalized.athlete.name || coverSeason.playerName,
            headline: normalized.athlete.headline
        },
        bio: normalized.bio,
        privacy: normalized.privacy,
        clips: normalized.clips,
        gameClips: seasonSummaries.flatMap((season) => Array.isArray(season.gameClips) ? season.gameClips : []),
        seasons: seasonSummaries,
        careerSummary: summarizeAthleteProfileCareer(seasonSummaries),
        profilePhotoUrl: normalized.profilePhoto?.url || coverSeason.playerPhotoUrl || null,
        profilePhotoPath: normalized.profilePhoto?.storagePath || null,
        profilePhotoMimeType: normalized.profilePhoto?.mimeType || null,
        profilePhotoSizeBytes: normalized.profilePhoto?.sizeBytes ?? null,
        profilePhotoUploadedAtMs: normalized.profilePhoto?.uploadedAtMs ?? null,
        updatedAt: serverTimestamp()
    };

    if (!existingProfile) {
        payload.createdAt = serverTimestamp();
    }

    await setDoc(profileRef, {
        ...payload,
        mediaUploadReservation: deleteField()
    }, { merge: true });

    const cleanupResults = await Promise.allSettled(cleanupPaths.map((path) => deleteAthleteProfileMediaByPath(path)));
    cleanupResults.forEach((result) => {
        if (result.status === 'rejected') {
            console.warn('Failed to clean up removed athlete profile media', result.reason);
        }
    });

    const savedProfile = {
        id: profileRef.id,
        ...(existingProfile || {}),
        ...payload
    };
    delete savedProfile.mediaUploadReservation;
    return savedProfile;
}

// ============================================
// Team Chat Functions
// ============================================

/**
 * Check if a user can access a team's chat.
 * Access granted to: team owner, team admins, global admins, and parents of players on the team.
 */
export function canAccessTeamChat(user, team) {
    if (!user || !team) return false;

    // Team owner
    if (team.ownerId === user.uid) return true;

    const legacyOwnerEmails = [...new Set([team.ownerEmailLower, team.ownerEmail]
        .map((email) => String(email || '').trim().toLowerCase())
        .filter(Boolean))];
    if (!String(team.ownerId || '').trim() && legacyOwnerEmails.length === 1 && user.email && legacyOwnerEmails[0] === user.email.trim().toLowerCase()) {
        return true;
    }

    // Team admin (email in adminEmails)
    if (user.email && team.adminEmails?.map(e => e.toLowerCase()).includes(user.email.toLowerCase())) {
        return true;
    }

    // Global admin
    if (user.isAdmin) return true;

    // Normalized membership is authoritative once present. Legacy profiles
    // without parentTeamIds retain access through their parentOf links until
    // the normal profile backfill runs.
    if (Array.isArray(user.parentTeamIds)) {
        if (user.parentTeamIds.includes(team.id)) return true;
    } else if (user.parentOf?.some(p => p.teamId === team.id)) {
        return true;
    }

    return false;
}

/**
 * Check if a user can moderate (delete others' messages) in a team's chat.
 * Moderation allowed for: team owner, team admins, global admins.
 * Parents can only delete their own messages.
 */
export function canModerateChat(user, team) {
    if (!user || !team) return false;

    // Team owner
    if (team.ownerId === user.uid) return true;

    const legacyOwnerEmails = [...new Set([team.ownerEmailLower, team.ownerEmail]
        .map((email) => String(email || '').trim().toLowerCase())
        .filter(Boolean))];
    if (!String(team.ownerId || '').trim() && legacyOwnerEmails.length === 1 && user.email && legacyOwnerEmails[0] === user.email.trim().toLowerCase()) {
        return true;
    }

    // Team admin (email in adminEmails)
    if (user.email && team.adminEmails?.map(e => e.toLowerCase()).includes(user.email.toLowerCase())) {
        return true;
    }

    // Global admin
    if (user.isAdmin) return true;

    return false;
}

function getNormalizedCertificateEmail(user) {
    return String(user?.email || '').trim().toLowerCase();
}

function hasCertificateCoachAccess(user, team) {
    if (!user || !team) return false;
    if (team.ownerId === user.uid) return true;
    if (user.isAdmin === true) return true;

    const email = getNormalizedCertificateEmail(user);
    const adminEmails = Array.isArray(team.adminEmails) ? team.adminEmails : [];
    return Boolean(email && adminEmails.map((item) => String(item || '').trim().toLowerCase()).includes(email));
}

function hasCertificateParentPlayerAccess(user, teamId, playerId) {
    if (!user || !teamId || !playerId) return false;
    const key = `${teamId}::${playerId}`;
    if (Array.isArray(user.parentPlayerKeys) && user.parentPlayerKeys.includes(key)) return true;
    return Array.isArray(user.parentOf) && user.parentOf.some((entry) => (
        entry?.teamId === teamId && entry?.playerId === playerId
    ));
}

export function canAccessCertificates(user, team) {
    return hasCertificateCoachAccess(user, team);
}

export function canViewSavedCertificate(user, team, certificate) {
    if (!user || !team || !certificate) return false;
    if (hasCertificateCoachAccess(user, team)) return true;
    return certificate.status === 'published'
        && hasCertificateParentPlayerAccess(user, team.id, certificate.playerId);
}

function getCertificateActor() {
    const user = auth.currentUser || {};
    return {
        actorId: user.uid || null,
        actorEmail: user.email || null
    };
}

function getCertificateTimestamp(value = null) {
    return value || Timestamp.now();
}

function getUpdatedCertificatePayload(data = {}, now = Timestamp.now()) {
    const actor = getCertificateActor();
    return {
        ...data,
        updatedAt: getCertificateTimestamp(data.updatedAt || now),
        updatedBy: data.updatedBy || actor.actorId
    };
}

async function writeCertificateAudit(teamId, certificateId, event = {}) {
    if (!teamId || !certificateId) return null;
    const actor = getCertificateActor();
    const eventRef = await addDoc(collection(db, 'teams', teamId, 'certificates', certificateId, 'audit'), {
        action: event.action || 'updated',
        format: event.format || null,
        actorId: event.actorId || actor.actorId,
        actorEmail: event.actorEmail || actor.actorEmail,
        at: event.at || Timestamp.now()
    });
    return eventRef.id;
}

export async function getCertificateDefaults(teamId) {
    if (!teamId) return null;
    const snap = await getDoc(doc(db, 'teams', teamId, 'settings', 'certificateDefaults'));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function setCertificateDefaults(teamId, defaults = {}) {
    return commitCertificateDefaults(teamId, defaults);
}

export async function listCertificateAssets(teamId) {
    if (!teamId) return [];
    const assetsRef = collection(db, 'teams', teamId, 'certificateAssets');
    try {
        const snapshot = await getDocs(query(assetsRef, orderBy('uploadedAt', 'desc')));
        return snapshot.docs.map((assetDoc) => ({ id: assetDoc.id, ...assetDoc.data() }));
    } catch (error) {
        const snapshot = await getDocs(assetsRef);
        return snapshot.docs
            .map((assetDoc) => ({ id: assetDoc.id, ...assetDoc.data() }))
            .sort((a, b) => {
                const aTime = a.uploadedAt?.toMillis ? a.uploadedAt.toMillis() : 0;
                const bTime = b.uploadedAt?.toMillis ? b.uploadedAt.toMillis() : 0;
                return bTime - aTime;
            });
    }
}

export async function writeCertificateBatchAudit(teamId, batchId, event = {}) {
    if (!teamId || !batchId) return null;
    const actor = getCertificateActor();
    const eventRef = await addDoc(collection(db, 'teams', teamId, 'certificateBatches', batchId, 'audit'), {
        action: event.action || 'updated',
        actorId: event.actorId || actor.actorId,
        actorEmail: event.actorEmail || actor.actorEmail,
        at: event.at || Timestamp.now()
    });
    return eventRef.id;
}

export async function createCertificateBatch(teamId, data = {}) {
    if (!teamId) throw new Error('Missing team for certificate batch');
    const actor = getCertificateActor();
    const now = Timestamp.now();
    const docRef = await addDoc(collection(db, 'teams', teamId, 'certificateBatches'), {
        ...data,
        status: data.status || 'draft',
        createdBy: data.createdBy || actor.actorId,
        createdAt: data.createdAt || now,
        updatedBy: data.updatedBy || actor.actorId,
        updatedAt: data.updatedAt || now
    });
    await writeCertificateBatchAudit(teamId, docRef.id, { action: 'created' });
    return docRef.id;
}

export async function updateCertificateBatch(teamId, batchId, data = {}) {
    if (!teamId || !batchId) throw new Error('Missing certificate batch');
    const payload = getUpdatedCertificatePayload(data);
    await updateDoc(doc(db, 'teams', teamId, 'certificateBatches', batchId), payload);
    await writeCertificateBatchAudit(teamId, batchId, { action: data.status === 'published' ? 'published' : 'updated' });
}

export async function getCertificateBatch(teamId, batchId) {
    if (!teamId || !batchId) return null;
    const snap = await getDoc(doc(db, 'teams', teamId, 'certificateBatches', batchId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function listCertificateBatches(teamId, options = {}) {
    if (!teamId) return [];
    const batchesRef = collection(db, 'teams', teamId, 'certificateBatches');
    const status = String(options.status || '').trim();
    try {
        const baseQuery = status
            ? query(batchesRef, where('status', '==', status), orderBy('updatedAt', 'desc'), limit(options.limit || 100))
            : query(batchesRef, orderBy('updatedAt', 'desc'), limit(options.limit || 100));
        const snapshot = await getDocs(baseQuery);
        return snapshot.docs.map((batchDoc) => ({ id: batchDoc.id, ...batchDoc.data() }));
    } catch (error) {
        const snapshot = await getDocs(batchesRef);
        return snapshot.docs
            .map((batchDoc) => ({ id: batchDoc.id, ...batchDoc.data() }))
            .filter((batch) => !status || batch.status === status)
            .sort((a, b) => {
                const aTime = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : 0;
                const bTime = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : 0;
                return bTime - aTime;
            })
            .slice(0, options.limit || 100);
    }
}

export async function createCertificate(teamId, data = {}) {
    if (!teamId) throw new Error('Missing team for certificate');
    const actor = getCertificateActor();
    const now = Timestamp.now();
    const docRef = await addDoc(collection(db, 'teams', teamId, 'certificates'), {
        ...data,
        status: data.status || 'draft',
        createdBy: data.createdBy || actor.actorId,
        createdAt: data.createdAt || now,
        updatedBy: data.updatedBy || actor.actorId,
        updatedAt: data.updatedAt || now
    });
    await writeCertificateAudit(teamId, docRef.id, { action: 'created' });
    return docRef.id;
}

export async function updateCertificate(teamId, certificateId, data = {}, auditEvent = null) {
    if (!teamId || !certificateId) throw new Error('Missing certificate');
    const payload = getUpdatedCertificatePayload(data);
    await updateDoc(doc(db, 'teams', teamId, 'certificates', certificateId), payload);
    await writeCertificateAudit(teamId, certificateId, auditEvent || { action: data.status === 'published' ? 'published' : 'updated' });
}

export async function getCertificate(teamId, certificateId) {
    if (!teamId || !certificateId) return null;
    const snap = await getDoc(doc(db, 'teams', teamId, 'certificates', certificateId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function listCertificates(teamId, options = {}) {
    if (!teamId) return [];
    const certsRef = collection(db, 'teams', teamId, 'certificates');
    const status = String(options.status || '').trim();
    const statuses = Array.isArray(options.statuses)
        ? options.statuses.map((value) => String(value || '').trim()).filter(Boolean).slice(0, 10)
        : [];
    try {
        const baseQuery = statuses.length
            ? query(certsRef, where('status', 'in', statuses), orderBy('updatedAt', 'desc'), limit(options.limit || 250))
            : status
            ? query(certsRef, where('status', '==', status), orderBy('updatedAt', 'desc'), limit(options.limit || 250))
            : query(certsRef, orderBy('updatedAt', 'desc'), limit(options.limit || 250));
        const snapshot = await getDocs(baseQuery);
        return snapshot.docs.map((certDoc) => ({ id: certDoc.id, ...certDoc.data() }));
    } catch (error) {
        const snapshot = await getDocs(certsRef);
        return snapshot.docs
            .map((certDoc) => ({ id: certDoc.id, ...certDoc.data() }))
            .filter((cert) => statuses.length ? statuses.includes(cert.status) : (!status || cert.status === status))
            .sort((a, b) => {
                const aTime = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : 0;
                const bTime = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : 0;
                return bTime - aTime;
            })
            .slice(0, options.limit || 250);
    }
}

export async function listCertificatesForPlayer(teamId, playerId, options = {}) {
    if (!teamId || !playerId) return [];
    const certsRef = collection(db, 'teams', teamId, 'certificates');
    const status = String(options.status || 'published').trim();
    try {
        const snapshot = await getDocs(query(
            certsRef,
            where('playerId', '==', playerId),
            where('status', '==', status),
            orderBy('updatedAt', 'desc'),
            limit(options.limit || 25)
        ));
        return snapshot.docs.map((certDoc) => ({ id: certDoc.id, ...certDoc.data() }));
    } catch (error) {
        const snapshot = await getDocs(certsRef);
        return snapshot.docs
            .map((certDoc) => ({ id: certDoc.id, ...certDoc.data() }))
            .filter((cert) => cert.playerId === playerId && (!status || cert.status === status))
            .sort((a, b) => {
                const aTime = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : 0;
                const bTime = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : 0;
                return bTime - aTime;
            })
            .slice(0, options.limit || 25);
    }
}

export async function archiveCertificate(teamId, certificateId) {
    await updateCertificate(teamId, certificateId, { status: 'archived' }, { action: 'archived' });
}


function getTeamEmailDraftsRef(teamId) {
    return collection(db, 'teams', teamId, 'emailDrafts');
}

function getTeamEmailTemplatesRef(teamId) {
    return collection(db, 'teams', teamId, 'emailTemplates');
}

function normalizeEmailDraftRecipient(recipient = {}) {
    const email = String(recipient.email || '').trim().toLowerCase();
    return {
        key: String(recipient.key || `email:${email}`).trim(),
        email,
        name: String(recipient.name || email).trim(),
        detail: String(recipient.detail || '').trim()
    };
}

function normalizeTeamEmailTemplatePayload(template = {}) {
    const name = String(template.name || '').trim();
    const subject = String(template.subject || '').trim();
    const body = String(template.body || '').trim();

    if (!name) throw new Error('Enter a template name before saving.');
    if (!subject) throw new Error('Enter a subject before saving.');
    if (!body) throw new Error('Enter a body before saving.');

    return {
        name,
        subject,
        body,
        authorId: template.authorId || auth.currentUser?.uid || null,
        authorEmail: template.authorEmail || auth.currentUser?.email || null,
        authorName: template.authorName || null
    };
}

function normalizeTeamEmailDraftPayload(draft = {}) {
    const subject = String(draft.subject || '').trim();
    const body = String(draft.body || '').trim();
    const recipients = Array.isArray(draft.recipients)
        ? draft.recipients.map(normalizeEmailDraftRecipient).filter((recipient) => (
            recipient.key && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email)
        ))
        : [];
    const recipientIds = Array.from(new Set(
        (Array.isArray(draft.recipientIds) ? draft.recipientIds : recipients.map((recipient) => recipient.key))
            .map((recipientId) => String(recipientId || '').trim())
            .filter(Boolean)
    ));

    if (recipientIds.length === 0) throw new Error('Choose at least one recipient before saving.');
    if (!subject) throw new Error('Enter a subject before saving.');
    if (!body) throw new Error('Enter a body before saving.');

    return {
        subject,
        body,
        recipientIds,
        recipients,
        recipientEmails: recipients.map((recipient) => recipient.email),
        authorId: draft.authorId || auth.currentUser?.uid || null,
        authorEmail: draft.authorEmail || auth.currentUser?.email || null,
        authorName: draft.authorName || null,
        status: 'draft'
    };
}

function normalizeTeamEmailSavedPageSize(pageSize = DEFAULT_TEAM_EMAIL_SAVED_PAGE_SIZE) {
    const numericPageSize = Number(pageSize);
    if (!Number.isFinite(numericPageSize) || numericPageSize <= 0) {
        return DEFAULT_TEAM_EMAIL_SAVED_PAGE_SIZE;
    }
    return Math.min(Math.max(Math.floor(numericPageSize), 1), 100);
}

async function getTeamEmailSavedPage(itemsRef, { pageSize = DEFAULT_TEAM_EMAIL_SAVED_PAGE_SIZE, cursor = null } = {}) {
    const normalizedPageSize = normalizeTeamEmailSavedPageSize(pageSize);
    const constraints = [
        orderBy('updatedAt', 'desc'),
        orderBy(documentId(), 'desc')
    ];
    if (cursor?.updatedAt && cursor?.id) {
        constraints.push(startAfterQuery(cursor.updatedAt, cursor.id));
    }
    constraints.push(limitQuery(normalizedPageSize));

    const snapshot = await getDocs(query(itemsRef, ...constraints));
    const items = snapshot.docs.map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() }));
    const lastDoc = snapshot.docs.at(-1);
    return {
        items,
        nextCursor: snapshot.docs.length === normalizedPageSize && lastDoc
            ? { updatedAt: lastDoc.data()?.updatedAt || null, id: lastDoc.id }
            : null
    };
}

export async function getTeamEmailTemplates(teamId, options = {}) {
    if (!teamId) return { items: [], nextCursor: null };
    return getTeamEmailSavedPage(getTeamEmailTemplatesRef(teamId), options);
}

export async function saveTeamEmailTemplate(teamId, template, { templateId = null } = {}) {
    if (!teamId) throw new Error('Team is required to save an email template.');
    const now = Timestamp.now();
    const payload = {
        ...normalizeTeamEmailTemplatePayload(template),
        updatedAt: now
    };

    if (templateId) {
        const templateRef = doc(db, 'teams', teamId, 'emailTemplates', templateId);
        await setDoc(templateRef, payload, { merge: true });
        return { id: templateId, ...payload };
    }

    const templateRef = await addDoc(getTeamEmailTemplatesRef(teamId), {
        ...payload,
        createdAt: now
    });
    return { id: templateRef.id, ...payload, createdAt: now };
}

export async function deleteTeamEmailTemplate(teamId, templateId) {
    if (!teamId || !templateId) throw new Error('Team and template are required.');
    await deleteDoc(doc(db, 'teams', teamId, 'emailTemplates', templateId));
}

export async function getTeamEmailDrafts(teamId, options = {}) {
    if (!teamId) return { items: [], nextCursor: null };
    return getTeamEmailSavedPage(getTeamEmailDraftsRef(teamId), options);
}

export async function saveTeamEmailDraft(teamId, draft, { draftId = null } = {}) {
    const now = Timestamp.now();
    const payload = {
        ...normalizeTeamEmailDraftPayload(draft),
        updatedAt: now
    };
    if (Array.isArray(draft?.attachments)) {
        const attachments = normalizeTeamEmailAttachments(draft.attachments);
        payload.attachments = attachments;
        payload.attachmentTotalBytes = getTeamEmailAttachmentTotalBytes(attachments);
    }

    if (draftId) {
        const draftRef = doc(db, 'teams', teamId, 'emailDrafts', draftId);
        await setDoc(draftRef, payload, { merge: true });
        return { id: draftId, ...payload };
    }

    const draftRef = await addDoc(getTeamEmailDraftsRef(teamId), {
        ...payload,
        createdAt: now
    });
    return { id: draftRef.id, ...payload, createdAt: now };
}

function getTeamChatMessagesRef(teamId, conversationId = DEFAULT_TEAM_CONVERSATION_ID) {
    if (isDefaultTeamConversation(conversationId)) {
        return collection(db, 'teams', teamId, 'chatMessages');
    }
    return collection(db, 'teams', teamId, 'chatConversations', conversationId, 'chatMessages');
}

function getDefaultTeamChatMessageConstraints(conversationId = DEFAULT_TEAM_CONVERSATION_ID) {
    return isDefaultTeamConversation(conversationId)
        ? [where('targetType', '==', 'full_team'), where('recipientIds', '==', [])]
        : [];
}

/**
 * Get conversations for a team. The default team-wide channel is virtual and keeps
 * using teams/{teamId}/chatMessages for backwards compatibility.
 */
function normalizeChatConversationPageSize(pageSize = DEFAULT_CHAT_CONVERSATION_PAGE_SIZE) {
    const numericPageSize = Number(pageSize);
    if (!Number.isFinite(numericPageSize) || numericPageSize <= 0) {
        return DEFAULT_CHAT_CONVERSATION_PAGE_SIZE;
    }
    return Math.min(Math.max(Math.floor(numericPageSize), 1), 100);
}

function normalizeRequestedChatConversationId(conversationId) {
    const normalized = String(conversationId || '').trim();
    if (!normalized || isDefaultTeamConversation(normalized) || normalized.includes('/')) {
        return '';
    }
    return normalized;
}

async function loadChatConversationQuerySnapshots(
    participantQueries,
    legacyDirectParticipantQueries,
    loadQuery = getDocs
) {
    const [snapshots, legacyResults] = await Promise.all([
        Promise.all(participantQueries.map((conversationQuery) => loadQuery(conversationQuery))),
        Promise.allSettled(legacyDirectParticipantQueries.map((conversationQuery) => loadQuery(conversationQuery)))
    ]);
    return [
        ...snapshots,
        ...legacyResults
            .filter((result) => result.status === 'fulfilled')
            .map((result) => result.value)
    ];
}

export async function getChatConversations(teamId, user = null, {
    team = null,
    canModerate = false,
    pageSize = DEFAULT_CHAT_CONVERSATION_PAGE_SIZE,
    includeConversationId = '',
    activeConversationId = '',
    strictIncludeConversationId = false
} = {}) {
    const conversationsRef = collection(db, 'teams', teamId, 'chatConversations');
    const normalizedEmail = user?.email ? String(user.email).trim().toLowerCase() : '';
    const conversationPageSize = normalizeChatConversationPageSize(pageSize);
    const participantQueries = [
        ...(canModerate ? [
            query(conversationsRef, where('type', 'in', ['team', 'group']), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize)),
            query(conversationsRef, where('directAccess', '==', 'team_admin'), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize))
        ] : []),
        ...(user?.uid ? [
            query(conversationsRef, where('directUserIds', 'array-contains', user.uid), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize)),
            query(conversationsRef, where('participantIds', 'array-contains', user.uid), where('type', 'in', ['team', 'group']), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize)),
            query(conversationsRef, where('participantIds', 'array-contains', `user:${user.uid}`), where('type', 'in', ['team', 'group']), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize))
        ] : []),
        ...(normalizedEmail ? [
            query(conversationsRef, where('participantIds', 'array-contains', `email:${normalizedEmail}`), where('type', 'in', ['team', 'group']), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize))
        ] : [])
    ];
    // Legacy direct conversations predate directUserIds/directAccess. Their
    // participant-only queries cannot prove the modern directUserIds rule for
    // every potential document, so keep them best-effort: a denied legacy read
    // must not discard the modern participant-safe inbox queries above.
    const legacyDirectParticipantQueries = user?.uid ? [
        query(conversationsRef, where('participantIds', 'array-contains', user.uid), where('type', '==', 'direct'), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize)),
        query(conversationsRef, where('participantIds', 'array-contains', `user:${user.uid}`), where('type', '==', 'direct'), orderBy('updatedAt', 'desc'), limitQuery(conversationPageSize))
    ] : [];
    const snapshots = participantQueries.length > 0
        ? await loadChatConversationQuerySnapshots(participantQueries, legacyDirectParticipantQueries)
        : [];
    const conversationsById = new Map();
    snapshots.forEach((snapshot) => {
        snapshot.docs.forEach((d) => {
            conversationsById.set(d.id, { id: d.id, ...d.data() });
        });
    });
    const stored = Array.from(conversationsById.values())
        .filter((conversation) => !user || isUserInConversation(conversation, user, { canModerate }));
    stored.sort((a, b) => {
        const aTime = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : new Date(a.updatedAt || 0).getTime();
        const bTime = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : new Date(b.updatedAt || 0).getTime();
        return bTime - aTime;
    });

    const boundedStored = stored.slice(0, conversationPageSize);
    const requestedConversationId = normalizeRequestedChatConversationId(includeConversationId || activeConversationId);
    if (requestedConversationId && !boundedStored.some((conversation) => conversation.id === requestedConversationId)) {
        try {
            const requestedConversationSnap = await getDoc(doc(db, 'teams', teamId, 'chatConversations', requestedConversationId));
            if (requestedConversationSnap.exists()) {
                const requestedConversation = { id: requestedConversationSnap.id, ...requestedConversationSnap.data() };
                if (!user || isUserInConversation(requestedConversation, user, { canModerate })) {
                    boundedStored.push(requestedConversation);
                }
            }
        } catch (error) {
            if (strictIncludeConversationId) throw error;
            console.warn('Ignoring unavailable requested chat conversation.', { teamId, requestedConversationId, error });
        }
    }

    return [buildDefaultTeamConversation(team), ...boundedStored];
}

/**
 * Create or update a lightweight conversation record.
 */
export async function createAuthorizedChatConversation(teamId, participantSelectors = [], { name = null } = {}) {
    const createConversation = httpsCallable(functions, 'createAuthorizedChatConversation');
    const response = await createConversation({
        teamId,
        participantSelectors: normalizeConversationParticipantIds(participantSelectors),
        name: name || null
    });
    return response.data;
}

export async function upsertChatConversation(teamId, conversation = {}) {
    const {
        type = 'group',
        participantIds = [],
        participantRoles = [],
        mutedBy = [],
        name = null,
        directAccess = null,
        directUserIds = [],
        friendshipId = null,
        initiatedBy = null,
        createOnly = false
    } = conversation;
    const normalizedType = normalizeConversationType(type);
    const normalizedParticipantIds = normalizeConversationParticipantIds(participantIds);
    const normalizedParticipantRoles = Array.from(new Set((Array.isArray(participantRoles) ? participantRoles : [])
        .map((role) => String(role || '').trim())
        .filter(Boolean)))
        .sort();
    const isCanonicalStaffConversation = normalizedType === 'group' &&
        normalizedParticipantIds.length === 0 &&
        normalizedParticipantRoles.length === 1 &&
        normalizedParticipantRoles[0] === 'staff';
    if (!isCanonicalStaffConversation &&
        normalizedParticipantIds.length > 0 &&
        (normalizedType === 'direct' || normalizedType === 'group')) {
        return createAuthorizedChatConversation(teamId, normalizedParticipantIds, { name });
    }
    const conversationId = buildConversationId(normalizedType, normalizedParticipantIds, normalizedParticipantRoles);
    const now = Timestamp.now();
    const conversationRef = doc(db, 'teams', teamId, 'chatConversations', conversationId);
    const normalizedMutedBy = Array.from(new Set(Array.isArray(mutedBy) ? mutedBy : []));
    const hasMutedByUpdate = Object.prototype.hasOwnProperty.call(conversation, 'mutedBy');
    const normalizedDirectAccess = directAccess === 'accepted_friend' || directAccess === 'team_admin'
        ? directAccess
        : null;
    const normalizedDirectUserIds = Array.from(new Set((Array.isArray(directUserIds) ? directUserIds : [])
        .map((userId) => String(userId || '').trim())
        .filter(Boolean)))
        .sort();
    const normalizedFriendshipId = String(friendshipId || '').trim() || null;
    const normalizedInitiatedBy = String(initiatedBy || '').trim() || null;
    const directMetadata = normalizedType === 'direct' && normalizedDirectAccess && normalizedDirectUserIds.length === 2
        ? {
            directAccess: normalizedDirectAccess,
            directUserIds: normalizedDirectUserIds,
            friendshipId: normalizedDirectAccess === 'accepted_friend' ? normalizedFriendshipId : null,
            initiatedBy: normalizedDirectAccess === 'team_admin' ? normalizedInitiatedBy : null
        }
        : {};
    const payload = {
        type: normalizedType,
        participantIds: normalizedParticipantIds,
        participantRoles: normalizedParticipantRoles,
        mutedBy: normalizedMutedBy,
        ...directMetadata,
        updatedAt: now
    };
    if (name) {
        payload.name = name;
    }
    payload.createdAt = now;

    let createError = null;
    if (createOnly) {
        try {
            // A blind write lets Firestore evaluate this as a create without a
            // forbidden get of a missing participant-private direct thread.
            // If another client won the deterministic-ID race, the update is
            // rejected and the existing participant can safely read it below.
            await setDoc(conversationRef, payload);
            return { id: conversationId, ...payload };
        } catch (error) {
            createError = error;
        }
    }

    let existing;
    try {
        existing = await getDoc(conversationRef);
    } catch (error) {
        if (createError) throw createError;
        throw error;
    }
    if (createError && !existing.exists()) {
        throw createError;
    }

    if (existing.exists()) {
        const existingData = existing.data() || {};
        const shouldBackfillName = Boolean(name && !existingData.name);
        const shouldRepairCanonicalStaffConversation = isCanonicalStaffConversation && (
            existingData.type !== normalizedType ||
            !Array.isArray(existingData.participantIds) ||
            existingData.participantIds.length !== 0 ||
            !Array.isArray(existingData.participantRoles) ||
            existingData.participantRoles.length !== 1 ||
            existingData.participantRoles[0] !== 'staff'
        );
        const existingUpdate = {
            ...(shouldRepairCanonicalStaffConversation ? {
                type: normalizedType,
                participantIds: normalizedParticipantIds,
                participantRoles: normalizedParticipantRoles
            } : {}),
            ...(hasMutedByUpdate ? { mutedBy: normalizedMutedBy } : {}),
            ...(shouldBackfillName ? { name } : {}),
            ...(!existingData.directAccess && directMetadata.directAccess ? directMetadata : {})
        };
        if (Object.keys(existingUpdate).length > 0) {
            await setDoc(conversationRef, {
                ...existingUpdate,
                updatedAt: now
            }, { merge: true });
        }
        return {
            id: conversationId,
            ...existingData,
            ...(shouldRepairCanonicalStaffConversation ? {
                type: normalizedType,
                participantIds: normalizedParticipantIds,
                participantRoles: normalizedParticipantRoles,
                updatedAt: now
            } : {}),
            ...(hasMutedByUpdate ? {
                mutedBy: normalizedMutedBy,
                updatedAt: now
            } : {}),
            ...(shouldBackfillName ? { name, updatedAt: now } : {}),
            ...(!existingData.directAccess && directMetadata.directAccess ? { ...directMetadata, updatedAt: now } : {}),
            participantIds: shouldRepairCanonicalStaffConversation
                ? normalizedParticipantIds
                : (existingData.participantIds || normalizedParticipantIds),
            participantRoles: shouldRepairCanonicalStaffConversation
                ? normalizedParticipantRoles
                : (existingData.participantRoles || normalizedParticipantRoles),
            ...((existingData.directAccess || directMetadata.directAccess) ? {
                directAccess: existingData.directAccess || directMetadata.directAccess,
                directUserIds: existingData.directUserIds || directMetadata.directUserIds || [],
                friendshipId: existingData.friendshipId || directMetadata.friendshipId || null,
                initiatedBy: existingData.initiatedBy || directMetadata.initiatedBy || null
            } : {}),
            name: existingData.name || name || null
        };
    }

    await setDoc(conversationRef, payload, { merge: true });
    return { id: conversationId, ...payload };
}

/**
 * Repair a legacy two-participant direct thread that predates authorization
 * metadata. The thread retains its history and participant boundary by
 * becoming an in-place participant-scoped group.
 */
export async function repairLegacyDirectConversation(teamId, conversationId) {
    const normalizedConversationId = normalizeRequestedChatConversationId(conversationId);
    if (!normalizedConversationId) {
        throw new Error('A valid legacy conversation is required.');
    }
    const conversationRef = doc(db, 'teams', teamId, 'chatConversations', normalizedConversationId);
    const snapshot = await getDoc(conversationRef);
    if (!snapshot.exists()) {
        throw new Error('Legacy conversation not found.');
    }
    const conversation = snapshot.data() || {};
    if (conversation.type === 'group') {
        return { id: snapshot.id, ...conversation };
    }
    const participantIds = normalizeConversationParticipantIds(conversation.participantIds);
    if (conversation.type !== 'direct' || conversation.directAccess || participantIds.length !== 2) {
        throw new Error('Only legacy direct conversations without authorization metadata can be repaired.');
    }
    const updatedAt = serverTimestamp();
    await updateDoc(conversationRef, {
        type: 'group',
        updatedAt
    });
    return {
        id: snapshot.id,
        ...conversation,
        type: 'group',
        participantIds,
        updatedAt
    };
}

// Backward-compatible export for clients that loaded the first repair API.
export const repairLegacyAliasDirectConversation = repairLegacyDirectConversation;

/**
 * Get chat messages for a team with pagination support.
 * Returns messages ordered by createdAt descending (newest first).
 */
export async function getChatMessages(teamId, { limit = 50, startAfterDoc = null, conversationId = DEFAULT_TEAM_CONVERSATION_ID } = {}) {
    const messagesRef = getTeamChatMessagesRef(teamId, conversationId);
    const defaultMessageConstraints = getDefaultTeamChatMessageConstraints(conversationId);
    let q = query(messagesRef, ...defaultMessageConstraints, orderBy('createdAt', 'desc'), limitQuery(limit));

    if (startAfterDoc) {
        q = query(messagesRef, ...defaultMessageConstraints, orderBy('createdAt', 'desc'), startAfterQuery(startAfterDoc), limitQuery(limit));
    }

    const snapshot = await getDocs(q);
    return snapshot.docs.map(d => ({ id: d.id, ...d.data(), _doc: d }));
}

/**
 * Subscribe to chat messages in real time (newest first).
 * Returns an unsubscribe function.
 */
export function subscribeToChatMessages(teamId, { limit = 50, conversationId = DEFAULT_TEAM_CONVERSATION_ID } = {}, onMessages, onError = null) {
    const messagesRef = getTeamChatMessagesRef(teamId, conversationId);
    const q = query(messagesRef, ...getDefaultTeamChatMessageConstraints(conversationId), orderBy('createdAt', 'desc'), limitQuery(limit));
    return onSnapshot(q, (snapshot) => {
        const docs = snapshot.docs.map(d => ({ id: d.id, ...d.data(), _doc: d }));
        const oldestDoc = snapshot.docs.length ? snapshot.docs[snapshot.docs.length - 1] : null;
        onMessages(docs, oldestDoc);
    }, (error) => {
        if (onError) {
            onError(error);
        } else {
            console.error('Error subscribing to chat messages:', error);
        }
    });
}

export async function sendTeamEmail(teamId, {
    subject,
    body,
    targetType,
    recipientIds = [],
    draftId = null,
    attachments = []
} = {}) {
    const callable = httpsCallable(functions, 'sendTeamEmail');
    const payload = {
        teamId,
        subject,
        body,
        recipientIds,
        draftId,
        attachments
    };
    if (targetType !== undefined && targetType !== null && targetType !== '') {
        payload.targetType = targetType;
    }
    const result = await callable(payload);
    return result.data;
}

export async function syncRegistrationProvider(teamId) {
    const callable = httpsCallable(functions, 'syncRegistrationProvider');
    const result = await callable({ teamId });
    return result.data;
}

export async function postSharedGameCancellationNotification({
    teamId,
    gameId,
    counterpartTeamId,
    text,
    senderName,
    senderEmail
} = {}) {
    const callable = httpsCallable(functions, 'postSharedGameCancellationNotification');
    const result = await callable({
        teamId,
        gameId,
        counterpartTeamId,
        text,
        senderName,
        senderEmail
    });
    return result.data;
}

export async function createRegistrationCheckoutSession(
    teamId,
    formId,
    registrationId,
    selectedOptionId,
    paymentPlanId,
    quantity,
    amountCents,
    currency,
    checkoutAttemptToken = '',
    retryPayment = false,
    publicCheckoutCapability = ''
) {
    const callable = httpsCallable(functions, 'createStripeRegistrationCheckout');
    const result = await callable({
        teamId,
        formId,
        registrationId,
        selectedOptionId,
        paymentPlanId,
        quantity,
        amountCents,
        currency,
        checkoutAttemptToken,
        retryPayment,
        publicCheckoutCapability
    });
    return result.data;
}

export async function getSentTeamEmails(teamId, { limit = 25 } = {}) {
    const emailsRef = collection(db, 'teams', teamId, 'teamEmails');
    const snapshot = await getDocs(query(emailsRef, orderBy('sentAt', 'desc'), limitQuery(limit)));
    return snapshot.docs.map((d) => ({ id: d.id, ...d.data(), _doc: d }));
}

function normalizeChatClientMessageId(clientMessageId) {
    const normalized = String(clientMessageId || '')
        .trim()
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .slice(0, 120);
    return normalized || null;
}

/**
 * Post a new chat message.
 */
export async function postChatMessage(teamId, {
    clientMessageId = null,
    text,
    senderId,
    senderName,
    senderEmail,
    senderPhotoUrl,
    attachments = [],
    imageUrl = null,
    imagePath = null,
    imageName = null,
    imageType = null,
    imageSize = null,
    ai = false,
    aiName = null,
    aiQuestion = null,
    aiMeta = null,
    targetType = 'full_team',
    recipientIds = [],
    targetRole = null,
    conversationId = DEFAULT_TEAM_CONVERSATION_ID
}) {
    const messagesRef = getTeamChatMessagesRef(teamId, conversationId);
    const attachmentUploadedAt = Timestamp.now();
    const createdAt = serverTimestamp();
    const normalizedMedia = normalizeChatAttachments(
        attachments.length > 0
            ? attachments
            : (imageUrl ? [{
                url: imageUrl,
                path: imagePath,
                name: imageName,
                type: imageType || 'image/*',
                size: imageSize
            }] : [])
    );
    const storedAttachments = normalizedMedia.attachments.map((attachment) => ({
        ...attachment,
        uploadedAt: attachmentUploadedAt
    }));
    const allowedTargetTypes = new Set(['full_team', 'staff', 'individuals']);
    const normalizedTargetType = allowedTargetTypes.has(targetType) ? targetType : 'full_team';
    const normalizedRecipientIds = normalizedTargetType === 'individuals'
        ? Array.from(new Set((Array.isArray(recipientIds) ? recipientIds : [])
            .map((id) => String(id || '').trim())
            .filter(Boolean)))
        : [];
    if (normalizedTargetType === 'individuals' && normalizedRecipientIds.length === 0) {
        throw new Error('Selected-member chat messages require at least one recipient.');
    }
    const effectiveTargetType = normalizedTargetType;
    if (isDefaultTeamConversation(conversationId) && effectiveTargetType !== 'full_team') {
        throw new Error('Targeted team chat messages must use a non-default conversation.');
    }
    const normalizedClientMessageId = normalizeChatClientMessageId(clientMessageId);
    const messageData = {
        clientMessageId: normalizedClientMessageId,
        text,
        senderId,
        senderName: senderName || null,
        senderEmail: senderEmail || null,
        senderPhotoUrl: senderPhotoUrl || null,
        attachments: storedAttachments,
        imageUrl: null,
        imagePath: null,
        imageName: null,
        imageType: null,
        imageSize: null,
        createdAt,
        editedAt: null,
        deleted: false,
        ai: false,
        aiName: null,
        aiQuestion: null,
        aiMeta: null,
        targetType: effectiveTargetType,
        recipientIds: normalizedRecipientIds,
        targetRole: effectiveTargetType === 'staff' ? (targetRole || 'staff') : null,
        conversationId: isDefaultTeamConversation(conversationId) ? null : conversationId
    };
    let docRef;
    if (normalizedClientMessageId) {
        docRef = doc(messagesRef, normalizedClientMessageId);
        await setDoc(docRef, messageData);
    } else {
        docRef = await addDoc(messagesRef, messageData);
    }

    if (!isDefaultTeamConversation(conversationId)) {
        const conversationRef = doc(db, 'teams', teamId, 'chatConversations', conversationId);
        await setDoc(conversationRef, {
            lastMessageAt: createdAt,
            updatedAt: createdAt
        }, { merge: true });
    }

    return docRef;
}

/**
 * Edit an existing chat message (sender only).
 */
export async function editChatMessage(teamId, messageId, newText, { conversationId = DEFAULT_TEAM_CONVERSATION_ID } = {}) {
    const messageRef = isDefaultTeamConversation(conversationId)
        ? doc(db, 'teams', teamId, 'chatMessages', messageId)
        : doc(db, 'teams', teamId, 'chatConversations', conversationId, 'chatMessages', messageId);
    return await updateDoc(messageRef, {
        text: newText,
        editedAt: serverTimestamp()
    });
}

/**
 * Soft-delete a chat message.
 */
export async function deleteChatMessage(teamId, messageId, { conversationId = DEFAULT_TEAM_CONVERSATION_ID } = {}) {
    const messageRef = isDefaultTeamConversation(conversationId)
        ? doc(db, 'teams', teamId, 'chatMessages', messageId)
        : doc(db, 'teams', teamId, 'chatConversations', conversationId, 'chatMessages', messageId);
    return await updateDoc(messageRef, {
        deleted: true
    });
}

export async function toggleChatReaction(teamId, messageId, reactionKey, userId, { conversationId = DEFAULT_TEAM_CONVERSATION_ID } = {}) {
    if (!CHAT_REACTION_KEYS.has(reactionKey)) {
        throw new Error('Unsupported reaction key');
    }
    if (!userId) {
        throw new Error('Missing userId for reaction');
    }

    const messageRef = isDefaultTeamConversation(conversationId)
        ? doc(db, 'teams', teamId, 'chatMessages', messageId)
        : doc(db, 'teams', teamId, 'chatConversations', conversationId, 'chatMessages', messageId);
    const snap = await getDoc(messageRef);
    if (!snap.exists()) {
        throw new Error('Message not found');
    }

    const data = snap.data() || {};
    const raw = (data && typeof data.reactions === 'object' && data.reactions) ? data.reactions : {};
    const existing = Array.isArray(raw[reactionKey]) ? raw[reactionKey] : [];
    const hasReaction = existing.includes(userId);

    await updateDoc(messageRef, {
        [`reactions.${reactionKey}`]: hasReaction ? arrayRemove(userId) : arrayUnion(userId)
    });

    return !hasReaction;
}

/**
 * Update the user's last read timestamp for a team chat
 * @param {string} userId - The user's ID
 * @param {string} teamId - The team ID
 */
export async function updateChatLastRead(userId, teamId, conversationId = DEFAULT_TEAM_CONVERSATION_ID) {
    const userRef = doc(db, 'users', userId);
    const lastReadAt = Timestamp.now();

    if (isDefaultTeamConversation(conversationId)) {
        return await updateDoc(userRef, {
            [`chatLastRead.${teamId}`]: lastReadAt,
            [`teamChatState.${teamId}.lastReadAt`]: lastReadAt
        });
    }

    return await setDoc(userRef, {
        teamChatState: {
            [teamId]: {
                lastReadByConversation: {
                    [conversationId]: lastReadAt
                }
            }
        }
    }, { merge: true });
}

export async function updateChatMuted(userId, teamId, conversationId = DEFAULT_TEAM_CONVERSATION_ID) {
    const userRef = doc(db, 'users', userId);
    const mutedAt = Timestamp.now();
    const updates = {
        teamChatState: {
            [teamId]: {
                mutedConversations: {
                    [conversationId]: mutedAt
                }
            }
        }
    };
    if (isDefaultTeamConversation(conversationId)) {
        updates.chatMuted = {
            [teamId]: mutedAt
        };
    }
    return await setDoc(userRef, updates, { merge: true });
}

export async function clearChatMuted(userId, teamId, conversationId = DEFAULT_TEAM_CONVERSATION_ID) {
    const userRef = doc(db, 'users', userId);
    const updates = {
        teamChatState: {
            [teamId]: {
                mutedConversations: {
                    [conversationId]: deleteField()
                }
            }
        }
    };
    if (isDefaultTeamConversation(conversationId)) {
        updates.chatMuted = {
            [teamId]: deleteField()
        };
    }
    return await setDoc(userRef, updates, { merge: true });
}

/**
 * Get unread message count for a team chat
 * @param {string} userId - The user's ID
 * @param {string} teamId - The team ID
 * @returns {Promise<number>} Number of unread messages
 */
export async function getUnreadChatCount(userId, teamId, options = {}) {
    const userData = options.userData || (await getDoc(doc(db, 'users', userId))).data();
    const conversationId = options.conversationId || DEFAULT_TEAM_CONVERSATION_ID;
    const teamChatState = userData?.teamChatState?.[teamId] || {};
    const lastRead = isDefaultTeamConversation(conversationId)
        ? teamChatState?.lastReadAt || userData?.chatLastRead?.[teamId] || null
        : teamChatState?.lastReadByConversation?.[conversationId] || null;
    const messagesRef = isDefaultTeamConversation(conversationId)
        ? collection(db, 'teams', teamId, 'chatMessages')
        : collection(db, 'teams', teamId, 'chatConversations', conversationId, 'chatMessages');
    const toMillis = (value) => {
        if (!value) return 0;
        if (typeof value?.toMillis === 'function') return value.toMillis();
        if (value instanceof Date) return value.getTime();
        if (typeof value?.seconds === 'number') {
            return (value.seconds * 1000) + Math.floor(Number(value.nanoseconds || 0) / 1000000);
        }
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
    };
    let latestMessageAt = options.latestMessageAt;

    if (latestMessageAt === undefined) {
        const latestMessageSnapshot = await getDocs(query(messagesRef, ...getDefaultTeamChatMessageConstraints(conversationId), orderBy('createdAt', 'desc'), limit(1)));
        latestMessageAt = latestMessageSnapshot.docs[0]?.data?.()?.createdAt || null;
    }

    if (!latestMessageAt) {
        return 0;
    }

    if (lastRead && toMillis(latestMessageAt) <= toMillis(lastRead)) {
        return 0;
    }

    const unreadConstraints = getDefaultTeamChatMessageConstraints(conversationId);

    if (lastRead) {
        unreadConstraints.push(where('createdAt', '>', lastRead));
    }

    const totalUnreadQuery = query(messagesRef, ...unreadConstraints);
    const ownUnreadQuery = query(messagesRef, ...unreadConstraints, where('senderId', '==', userId));

    const [totalUnreadSnapshot, ownUnreadSnapshot] = await Promise.all([
        getCountFromServer(totalUnreadQuery),
        getCountFromServer(ownUnreadQuery)
    ]);

    const totalUnread = Number(totalUnreadSnapshot?.data?.().count || 0);
    const ownUnread = Number(ownUnreadSnapshot?.data?.().count || 0);
    return Math.max(0, totalUnread - ownUnread);
}

/**
 * Get unread counts for multiple teams
 * @param {string} userId - The user's ID
 * @param {string[]} teamIds - Array of team IDs
 * @returns {Promise<Object>} Map of teamId to unread count
 */
// One count job can issue two Firestore aggregation reads, so keep the global
// ceiling low enough to protect large inboxes while still filling normal ones.
export const UNREAD_CHAT_COUNT_CONCURRENCY = 6;

const unreadChatCountJobQueue = [];
let activeUnreadChatCountJobs = 0;

function drainUnreadChatCountJobQueue() {
    while (activeUnreadChatCountJobs < UNREAD_CHAT_COUNT_CONCURRENCY && unreadChatCountJobQueue.length > 0) {
        const entry = unreadChatCountJobQueue.shift();
        if (entry.deadlineTimer) clearTimeout(entry.deadlineTimer);
        if (entry.deadlineAt !== null && Date.now() >= entry.deadlineAt) {
            entry.resolve();
            continue;
        }

        activeUnreadChatCountJobs += 1;
        void Promise.resolve()
            .then(entry.run)
            .then(entry.resolve, entry.reject)
            .finally(() => {
                activeUnreadChatCountJobs -= 1;
                drainUnreadChatCountJobQueue();
            });
    }
}

function enqueueUnreadChatCountJob(run, deadlineAt) {
    return new Promise((resolve, reject) => {
        const entry = { run, deadlineAt, resolve, reject, deadlineTimer: null };
        if (deadlineAt !== null) {
            const remainingMs = deadlineAt - Date.now();
            if (remainingMs <= 0) {
                resolve();
                return;
            }
            entry.deadlineTimer = setTimeout(() => {
                const queueIndex = unreadChatCountJobQueue.indexOf(entry);
                if (queueIndex === -1) return;
                unreadChatCountJobQueue.splice(queueIndex, 1);
                resolve();
            }, remainingMs);
        }
        unreadChatCountJobQueue.push(entry);
        drainUnreadChatCountJobQueue();
    });
}

export async function getUnreadChatCounts(userId, teamIds, options = {}) {
    const uniqueTeamIds = Array.from(new Set(teamIds));
    // Missing keys are intentionally unknown. Only publish zero after every
    // job for that team has completed, so deadline results cannot hide unread
    // messages behind an authoritative-looking partial zero.
    const counts = {};
    const latestMessageAtByTeam = options?.latestMessageAtByTeam || {};
    const latestMessageAtByConversationByTeam = options?.latestMessageAtByConversationByTeam || {};
    const conversationIdsByTeam = options?.conversationIdsByTeam || {};
    const conversationLookupByTeam = options?.conversationLookupByTeam || {};
    const defaultConversationOnly = options?.defaultConversationOnly === true;
    const deadlineAt = Number.isFinite(options?.deadlineAt) ? Number(options.deadlineAt) : null;
    let userData = {};

    try {
        const userDocRead = getDoc(doc(db, 'users', userId));
        const userDoc = deadlineAt === null
            ? await userDocRead
            : await withDeadline(
                userDocRead,
                Math.max(1, deadlineAt - Date.now()),
                'Unread chat profile read timed out.'
            );
        userData = userDoc.data() || {};
    } catch (err) {
        console.warn(`Failed to load chat state for user ${userId}:`, err);
        return counts;
    }

    const teamStates = Object.fromEntries(uniqueTeamIds.map((teamId) => [teamId, {
        pending: 0,
        total: 0,
        complete: true
    }]));
    const jobs = [];
    const conversationIdsForTeam = (loadedConversationIds) => Array.from(new Set([
        DEFAULT_TEAM_CONVERSATION_ID,
        ...loadedConversationIds.filter((conversationId) => !isDefaultTeamConversation(conversationId))
    ]));
    const addConversationJobs = (teamId, conversationIds) => {
        teamStates[teamId].pending += conversationIds.length;
        conversationIds.forEach((conversationId) => {
            jobs.push({ type: 'count', teamId, conversationId });
        });
    };

    uniqueTeamIds.forEach((teamId) => {
        const storedConversationIds = Array.isArray(conversationIdsByTeam?.[teamId])
            ? conversationIdsByTeam[teamId]
            : null;
        if (storedConversationIds || defaultConversationOnly) {
            addConversationJobs(teamId, conversationIdsForTeam(storedConversationIds || [DEFAULT_TEAM_CONVERSATION_ID]));
            return;
        }

        teamStates[teamId].pending = 1;
        jobs.push({ type: 'discover', teamId });
    });

    return await new Promise((resolve) => {
        let activeJobs = 0;
        let nextJobIndex = 0;
        let settled = false;
        let deadlineTimer = null;

        const finish = () => {
            if (settled) return;
            settled = true;
            if (deadlineTimer) clearTimeout(deadlineTimer);
            resolve({ ...counts });
        };
        const isExpired = () => deadlineAt !== null && Date.now() >= deadlineAt;
        const completeTeamJob = (teamId, count = 0, succeeded = true) => {
            const state = teamStates[teamId];
            if (!succeeded) state.complete = false;
            state.total += Number(count || 0);
            state.pending -= 1;
            if (state.pending === 0 && state.complete) counts[teamId] = state.total;
        };
        const runJob = async (job) => {
            if (job.type === 'discover') {
                try {
                    const conversationLookup = conversationLookupByTeam?.[job.teamId] || {};
                    const loadedConversationIds = (await getChatConversations(
                        job.teamId,
                        conversationLookup.user || null,
                        {
                            team: conversationLookup.team || null,
                            canModerate: conversationLookup.canModerate === true
                        }
                    )).map((conversation) => conversation?.id).filter(Boolean);
                    if (settled || isExpired()) return;
                    const conversationIds = conversationIdsForTeam(loadedConversationIds);
                    teamStates[job.teamId].pending += conversationIds.length - 1;
                    conversationIds.forEach((conversationId) => {
                        jobs.push({ type: 'count', teamId: job.teamId, conversationId });
                    });
                } catch (err) {
                    console.warn(`Failed to get unread count for team ${job.teamId}:`, err);
                    if (!settled) completeTeamJob(job.teamId, 0, false);
                }
                return;
            }

            try {
                const latestMessageAtByConversation = latestMessageAtByConversationByTeam?.[job.teamId] || {};
                const count = await getUnreadChatCount(userId, job.teamId, {
                    userData,
                    conversationId: job.conversationId,
                    latestMessageAt: Object.prototype.hasOwnProperty.call(latestMessageAtByConversation, job.conversationId)
                        ? latestMessageAtByConversation[job.conversationId]
                        : isDefaultTeamConversation(job.conversationId)
                            && Object.prototype.hasOwnProperty.call(latestMessageAtByTeam, job.teamId)
                            ? latestMessageAtByTeam[job.teamId]
                            : undefined
                });
                if (!settled) completeTeamJob(job.teamId, count);
            } catch (err) {
                console.warn(`Failed to get unread count for team ${job.teamId} conversation ${job.conversationId}:`, err);
                if (!settled) completeTeamJob(job.teamId, 0, false);
            }
        };
        const scheduleNext = () => {
            if (settled) return;
            if (isExpired()) {
                finish();
                return;
            }
            const job = jobs[nextJobIndex];
            if (!job) {
                if (activeJobs === 0) finish();
                return;
            }
            nextJobIndex += 1;
            activeJobs += 1;
            void enqueueUnreadChatCountJob(() => runJob(job), deadlineAt).finally(() => {
                activeJobs -= 1;
                scheduleNext();
            });
        };

        if (deadlineAt !== null) {
            const remainingMs = deadlineAt - Date.now();
            if (remainingMs <= 0) {
                finish();
                return;
            }
            deadlineTimer = setTimeout(finish, remainingMs);
        }

        const workerCount = Math.min(UNREAD_CHAT_COUNT_CONCURRENCY, jobs.length);
        for (let workerIndex = 0; workerIndex < workerCount; workerIndex += 1) scheduleNext();
        if (workerCount === 0) finish();
    });
}


function normalizeGameDateValue(value) {
    if (!value) return null;
    if (typeof value?.toDate === 'function') return value.toDate();
    if (value instanceof Date) return value;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function compareGamesByDateAsc(a, b) {
    const aDate = normalizeGameDateValue(a?.date);
    const bDate = normalizeGameDateValue(b?.date);
    if (!aDate && !bDate) return 0;
    if (!aDate) return 1;
    if (!bDate) return -1;
    return aDate - bDate;
}

function compareGamesByDateDesc(a, b) {
    return compareGamesByDateAsc(b, a);
}

function getSharedHomepageTeamIds(sharedGame) {
    return Array.from(new Set([
        sharedGame?.homeTeamId,
        sharedGame?.awayTeamId,
        ...(Array.isArray(sharedGame?.teamIds) ? sharedGame.teamIds : [])
    ].filter(Boolean)));
}

async function projectSharedHomepageGame(sharedGame, shouldIncludeTeam) {
    const teamIds = getSharedHomepageTeamIds(sharedGame);

    for (const teamId of teamIds) {
        const teamSnap = await getDoc(doc(db, 'teams', teamId));
        if (!teamSnap.exists()) {
            continue;
        }

        const team = { id: teamSnap.id, ...teamSnap.data() };
        if (!shouldIncludeTeam(team)) {
            continue;
        }

        const projectedGame = projectSharedGameForTeam(sharedGame, teamId);
        if (!projectedGame) {
            continue;
        }

        return {
            ...projectedGame,
            team
        };
    }

    return null;
}

async function getSharedHomepageGames(queryConstraints, shouldIncludeTeam, maxResults) {
    const sharedGamesRef = collectionGroup(db, 'sharedGames');
    const snapshot = await getDocs(query(sharedGamesRef, ...queryConstraints));
    const games = [];

    for (const docSnap of snapshot.docs) {
        const sharedGame = normalizeSharedGameSnapshot(docSnap);
        const projectedGame = await projectSharedHomepageGame(sharedGame, shouldIncludeTeam);
        if (!projectedGame) {
            continue;
        }

        games.push(projectedGame);
        if (maxResults && games.length >= maxResults) {
            break;
        }
    }

    return games;
}

// ============ LIVE GAME EVENTS ============

/**
 * Broadcast a live event (fire-and-forget from tracker)
 */
export async function broadcastLiveEvent(teamId, gameId, eventData) {
    const eventsRef = getGameSubcollectionRef(teamId, gameId, 'liveEvents');
    const eventId = typeof eventData?.eventId === 'string' ? eventData.eventId.trim() : '';
    const eventPayload = {
        ...eventData,
        ...(eventId ? { eventId } : {}),
        createdAt: serverTimestamp()
    };

    if (eventId && !eventId.includes('/')) {
        const eventRef = doc(eventsRef, eventId);
        try {
            await setDoc(eventRef, eventPayload);
            return eventRef;
        } catch (error) {
            const confirmedSnap = await getDoc(eventRef).catch(() => null);
            if (confirmedSnap?.exists?.() && confirmedSnap.data()?.eventId === eventId) {
                return eventRef;
            }
            throw error;
        }
    }

    return addDoc(eventsRef, {
        ...eventPayload
    });
}

/**
 * Subscribe to live events (for viewer)
 */
export function subscribeLiveEvents(teamId, gameId, callback, onError) {
    const eventsRef = getGameSubcollectionRef(teamId, gameId, 'liveEvents');
    const q = query(eventsRef, orderBy('createdAt', 'desc'), limit(20));

    return onSnapshot(q, (snapshot) => {
        const events = snapshot.docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .reverse();
        callback(events);
    }, onError);
}

/**
 * Get all live events (for replay)
 */
export async function getLiveEvents(teamId, gameId, { completed = false } = {}) {
    const eventsRef = getGameSubcollectionRef(teamId, gameId, 'liveEvents');
    const events = [];
    let cursor = null;
    // Active games permit at most 20 events per read, including manager reads.
    // Rules lift that bound once a game is completed, so callers that know the
    // game is over can avoid one sequential round trip per 20 events.
    let pageSize = completed ? 1000 : 20;
    // Use the document cursor so events sharing a timestamp are not skipped.
    while (true) {
        const constraints = [orderBy('createdAt', 'asc'), limit(pageSize)];
        if (cursor) constraints.push(startAfter(cursor));
        let snapshot;
        try {
            snapshot = await getDocs(query(eventsRef, ...constraints));
        } catch (error) {
            // The caller's game may be stale, for example after a reopen.
            if (pageSize === 20 || !isPermissionDeniedError(error)) throw error;
            pageSize = 20;
            continue;
        }
        events.push(...snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
        if (snapshot.docs.length < pageSize) return events;
        cursor = snapshot.docs[snapshot.docs.length - 1];
    }
}

/**
 * Subscribe to aggregated stats (real-time) for Game Day Command Center
 */
export function subscribeAggregatedStats(teamId, gameId, callback, onError) {
    const ref = getGameSubcollectionRef(teamId, gameId, 'aggregatedStats');
    return onSnapshot(ref, snap => {
        const stats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        callback(stats);
    }, onError);
}

/**
 * Subscribe to manager-only team stats for a game.
 */
export function subscribeTeamStats(teamId, gameId, callback, onError) {
    const ref = getGameSubcollectionRef(teamId, gameId, 'teamStats');
    return onSnapshot(ref, snap => {
        const stats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        callback(stats);
    }, onError);
}

/**
 * Update game live status
 */
export async function setGameLiveStatus(teamId, gameId, status) {
    const gameRef = getGameDocRef(teamId, gameId);
    const updates = { liveStatus: status };

    if (status === 'live') {
        updates.liveStartedAt = serverTimestamp();
    }

    return updateDoc(gameRef, updates);
}

// ============ LIVE CHAT ============

/**
 * Subscribe to live game chat
 */
export function subscribeLiveChat(teamId, gameId, options, callback, onError) {
    const chatRef = getGameSubcollectionRef(teamId, gameId, 'liveChat');
    const q = query(chatRef, orderBy('createdAt', 'desc'), limitQuery(options.limit || 100));

    return onSnapshot(q, (snapshot) => {
        const messages = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        callback(messages);
    }, onError);
}

/**
 * Post a message to live game chat
 */
export async function postLiveChatMessage(teamId, gameId, messageData) {
    const chatRef = getGameSubcollectionRef(teamId, gameId, 'liveChat');
    return addDoc(chatRef, {
        ...messageData,
        createdAt: serverTimestamp()
    });
}

/**
 * Get the newest chat messages for replay in chronological order.
 */
export async function getLiveChatHistory(teamId, gameId) {
    const chatRef = getGameSubcollectionRef(teamId, gameId, 'liveChat');
    const q = query(chatRef, orderBy('createdAt', 'desc'), limitQuery(100));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).reverse();
}

// ============ LIVE REACTIONS ============

/**
 * Send a reaction (ephemeral)
 */
export async function sendReaction(teamId, gameId, reactionData) {
    const reactionsRef = getGameSubcollectionRef(teamId, gameId, 'liveReactions');
    return addDoc(reactionsRef, {
        ...reactionData,
        createdAt: serverTimestamp()
    });
}

/**
 * Subscribe to reactions (real-time) - only recent reactions
 */
export function subscribeReactions(teamId, gameId, callback, onError) {
    const reactionsRef = getGameSubcollectionRef(teamId, gameId, 'liveReactions');
    const q = query(reactionsRef, orderBy('createdAt', 'desc'), limitQuery(20));

    return onSnapshot(q, (snapshot) => {
        snapshot.docChanges().forEach(change => {
            if (change.type === 'added') {
                callback({ id: change.doc.id, ...change.doc.data() });
            }
        });
    }, onError);
}

/**
 * Get the newest reactions for replay in chronological order.
 */
export async function getLiveReactions(teamId, gameId) {
    const reactionsRef = getGameSubcollectionRef(teamId, gameId, 'liveReactions');
    const q = query(reactionsRef, orderBy('createdAt', 'desc'), limitQuery(100));
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).reverse();
}

// ============ VIEWER PRESENCE ============

/**
 * Track viewer presence and get count updates
 */
export function trackViewerPresence(teamId, gameId, onCountChange) {
    const gameRef = getGameDocRef(teamId, gameId);

    // Increment on connect
    updateDoc(gameRef, {
        liveViewerCount: increment(1)
    }).catch(err => console.warn('Failed to increment viewer count:', err));

    // Subscribe to count changes
    const unsubscribe = onSnapshot(gameRef, (snapshot) => {
        const data = snapshot.data();
        onCountChange(data?.liveViewerCount || 0);
    });

    // Decrement on disconnect
    const cleanup = () => {
        updateDoc(gameRef, {
            liveViewerCount: increment(-1)
        }).catch(err => console.warn('Failed to decrement viewer count:', err));
        unsubscribe();
    };

    // Handle page unload
    window.addEventListener('beforeunload', cleanup);

    return () => {
        window.removeEventListener('beforeunload', cleanup);
        cleanup();
    };
}

// ============ GAME DISCOVERY ============

/**
 * Get upcoming live games across all public teams
 */
function isExcludedHomepageUpcomingStatus(status) {
    if (typeof status !== 'string') {
        return false;
    }

    const normalizedStatus = status.trim().toLowerCase();
    return normalizedStatus === 'completed'
        || normalizedStatus === 'cancelled'
        || normalizedStatus === 'canceled'
        || normalizedStatus === 'deleted';
}

export async function getUpcomingLiveGames(limitCount = 10) {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const oneWeekFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const fetchBatchSize = Math.max(limitCount * 3, 20);

    const gamesRef = collectionGroup(db, 'games');
    const queryConstraints = [
        where('date', '>=', Timestamp.fromDate(startOfToday)),
        where('date', '<=', Timestamp.fromDate(oneWeekFromNow)),
        orderBy('date', 'asc')
    ];
    const games = [];
    let snapshot;

    try {
        let lastDoc = null;
        let exhausted = false;

        while (games.length < limitCount && !exhausted) {
            const pageConstraints = [...queryConstraints, limitQuery(fetchBatchSize)];
            if (lastDoc) {
                pageConstraints.push(startAfterQuery(lastDoc));
            }

            snapshot = await getDocs(query(gamesRef, ...pageConstraints));
            if (snapshot.empty) {
                break;
            }

            lastDoc = snapshot.docs[snapshot.docs.length - 1];

            for (const docSnap of snapshot.docs) {
                const gameData = { id: docSnap.id, ...docSnap.data() };
                if (gameData.type === 'practice' || isExcludedHomepageUpcomingStatus(gameData.status) || gameData.liveStatus === 'completed') {
                    continue;
                }
                if (!gameData.type) {
                    gameData.type = 'game';
                }
                const gameDate = gameData.date?.toDate ? gameData.date.toDate() : new Date(gameData.date);
                if (gameDate < startOfToday || gameDate > oneWeekFromNow) {
                    continue;
                }
                // Get team info (parent document)
                const teamRef = docSnap.ref.parent.parent;
                const teamSnap = await getDoc(teamRef);
                if (teamSnap.exists()) {
                    gameData.team = { id: teamSnap.id, ...teamSnap.data() };
                    gameData.teamId = teamSnap.id;
                    if (!shouldIncludeTeamInLiveOrUpcoming(gameData.team)) {
                        continue;
                    }
                } else {
                    continue;
                }
                games.push(gameData);
                if (games.length >= limitCount) {
                    break;
                }
            }

            exhausted = snapshot.docs.length < fetchBatchSize;
        }
    } catch (error) {
        // Fallback when the collection group date index isn't ready yet.
        // Pull a limited sample and filter client-side.
        const fallbackQuery = query(gamesRef, limitQuery(200));
        snapshot = await getDocs(fallbackQuery);
        for (const docSnap of snapshot.docs) {
            const gameData = { id: docSnap.id, ...docSnap.data() };
            if (gameData.type === 'practice' || isExcludedHomepageUpcomingStatus(gameData.status) || gameData.liveStatus === 'completed') {
                continue;
            }
            if (!gameData.type) {
                gameData.type = 'game';
            }
            const gameDate = gameData.date?.toDate ? gameData.date.toDate() : new Date(gameData.date);
            if (gameDate < startOfToday || gameDate > oneWeekFromNow) {
                continue;
            }
            // Get team info (parent document)
            const teamRef = docSnap.ref.parent.parent;
            const teamSnap = await getDoc(teamRef);
            if (teamSnap.exists()) {
                gameData.team = { id: teamSnap.id, ...teamSnap.data() };
                gameData.teamId = teamSnap.id;
                if (!shouldIncludeTeamInLiveOrUpcoming(gameData.team)) {
                    continue;
                }
            } else {
                continue;
            }
            games.push(gameData);
            if (games.length >= limitCount) {
                break;
            }
        }
    }

    try {
        const sharedGames = await getSharedHomepageGames([
            ...queryConstraints,
            limitQuery(fetchBatchSize)
        ], shouldIncludeTeamInLiveOrUpcoming);
        games.push(...sharedGames.filter((game) => {
            return game.type !== 'practice'
                && !isExcludedHomepageUpcomingStatus(game.status)
                && game.liveStatus !== 'completed';
        }));
    } catch (error) {
        console.warn('Could not load shared upcoming live games:', error?.message || error);
    }

    games.sort(compareGamesByDateAsc);

    return games.slice(0, limitCount);
}

// ============================================
// Drill Library CRUD (Practice Command Center)
// ============================================

/**
 * Get community drills with optional filters
 * @param {Object} options - { sport, type, level, skill, searchText, limitCount, startAfterDoc }
 * @returns {Promise<{ drills: Array, lastDoc: Object|null }>}
 */
export async function getDrills(options = {}) {
    const constraints = [];
    // Security + index-safe query:
    // only fetch community docs server-side so Firestore rules never evaluate
    // inaccessible custom documents from other teams.
    constraints.push(where('source', '==', 'community'));
    constraints.push(orderBy('title'));
    const pageSize = options.limitCount || 24;
    const fetchLimit = Math.max(pageSize * 2, 24);
    const term = options.searchText ? options.searchText.toLowerCase() : null;
    const drills = [];
    let cursor = options.startAfterDoc || null;
    let lastReturnedDoc = null;
    let safety = 0;
    let hasMore = true;

    while (drills.length < pageSize && hasMore && safety < 8) {
        const pageConstraints = [...constraints, limitQuery(fetchLimit)];
        if (cursor) pageConstraints.push(startAfterQuery(cursor));
        const q = query(collection(db, 'drillLibrary'), ...pageConstraints);
        const snapshot = await getDocs(q);
        if (snapshot.empty) {
            hasMore = false;
            break;
        }

        const page = snapshot.docs.map(d => ({ id: d.id, ...d.data(), _doc: d }));
        let filtered = page;
        if (options.sport) {
            filtered = filtered.filter(d => d.sport === options.sport);
        }
        if (options.type) filtered = filtered.filter(d => d.type === options.type);
        if (options.level) filtered = filtered.filter(d => d.level === options.level);
        if (options.skill) filtered = filtered.filter(d => Array.isArray(d.skills) && d.skills.includes(options.skill));
        if (term) {
            filtered = filtered.filter(d =>
                (d.title || '').toLowerCase().includes(term) ||
                (d.description || '').toLowerCase().includes(term) ||
                (d.skills || []).some(s => s.toLowerCase().includes(term))
            );
        }

        for (const d of filtered) {
            if (drills.length >= pageSize) break;
            drills.push(d);
            lastReturnedDoc = d._doc;
        }

        const lastFetchedDoc = snapshot.docs[snapshot.docs.length - 1];
        cursor = lastFetchedDoc || null;
        hasMore = snapshot.docs.length >= fetchLimit;
        safety += 1;
    }

    const lastDoc = drills.length >= pageSize ? lastReturnedDoc : null;
    return { drills, lastDoc };
}

/**
 * Get drills published by teams to the community feed.
 * Uses explicit query guards so Firestore rules evaluate safely for all documents.
 * @param {Object} options - { sport, type, level, skill, searchText, limitCount }
 * @returns {Promise<Array>}
 */
export async function getPublishedDrills(options = {}) {
    const q = query(
        collection(db, 'drillLibrary'),
        where('publishedToCommunity', '==', true),
        limitQuery(options.limitCount || 40)
    );
    const snapshot = await getDocs(q);
    let drills = snapshot.docs
        .map(d => ({ id: d.id, ...d.data(), _doc: d }))
        .filter(d => d.source === 'custom');
    const term = options.searchText ? options.searchText.toLowerCase() : null;
    if (options.sport) {
        drills = drills.filter(d => d.sport === options.sport);
    }
    if (options.type) drills = drills.filter(d => d.type === options.type);
    if (options.level) drills = drills.filter(d => d.level === options.level);
    if (options.skill) drills = drills.filter(d => Array.isArray(d.skills) && d.skills.includes(options.skill));
    if (term) {
        drills = drills.filter(d =>
            (d.title || '').toLowerCase().includes(term) ||
            (d.description || '').toLowerCase().includes(term) ||
            (d.skills || []).some(s => s.toLowerCase().includes(term))
        );
    }
    drills.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    return drills;
}

/**
 * Get custom drills for a specific team
 */
export async function getTeamDrills(teamId) {
    const q = query(
        collection(db, 'drillLibrary'),
        where('source', '==', 'custom'),
        where('teamId', '==', teamId),
        orderBy('title')
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(d => ({ id: d.id, ...d.data(), _doc: d }));
}

/**
 * Get a single drill by ID
 */
export async function getDrill(drillId) {
    const docRef = doc(db, 'drillLibrary', drillId);
    const docSnap = await getDoc(docRef);
    return docSnap.exists() ? { id: docSnap.id, ...docSnap.data() } : null;
}

/**
 * Create a custom drill for a team
 */
export async function createDrill(teamId, data) {
    const user = auth.currentUser;
    const isPublished = !!data.publishedToCommunity;
    const authorName = user?.displayName || user?.email || 'Team Coach';
    const drillData = {
        ...data,
        source: 'custom',
        teamId,
        createdBy: user ? user.uid : null,
        author: isPublished ? authorName : (data.author || null),
        authorId: isPublished ? (user?.uid || null) : (data.authorId || null),
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    };
    const docRef = await addDoc(collection(db, 'drillLibrary'), drillData);
    return docRef.id;
}

/**
 * Update a custom drill
 */
export async function updateDrill(drillId, data) {
    const user = auth.currentUser;
    if (data.publishedToCommunity === true) {
        data.author = user?.displayName || user?.email || data.author || 'Team Coach';
        data.authorId = user?.uid || data.authorId || null;
    }
    data.updatedAt = Timestamp.now();
    await updateDoc(doc(db, 'drillLibrary', drillId), data);
}

/**
 * Delete a custom drill
 */
export async function deleteDrill(drillId) {
    await deleteDoc(doc(db, 'drillLibrary', drillId));
}

// ============================================
// Drill Diagrams
// ============================================

export async function uploadDrillDiagram(teamId, drillId, file, options = {}) {
    const userId = auth.currentUser?.uid;
    if (!teamId || !userId) {
        throw new Error('Team-scoped drill upload requires a signed-in team user.');
    }
    const { imagePath, fallbackPath } = buildDrillDiagramUploadPaths(teamId, drillId, userId, file?.name, Date.now());
    if (await canUseLegacyImageStorage('drill upload')) {
        try {
            const storageRef = ref(imageStorage, imagePath);
            const snapshot = await uploadStorageCandidateOrDelete(storageRef, file);
            const url = await getDownloadUrlOrDeleteUpload(snapshot.ref);
            return options?.returnUpload === true ? { url, path: imagePath, storage: 'image' } : url;
        } catch (error) {
            const code = error?.code || '';
            if (!['storage/unauthorized', 'storage/unauthenticated', 'storage/unknown'].includes(code)) throw error;
            console.warn('Image storage denied drill upload, falling back to main storage:', error?.message || error);
        }
    }

    const fallbackRef = ref(storage, fallbackPath);
    const snapshot = await uploadStorageCandidateOrDelete(fallbackRef, file);
    const url = await getDownloadUrlOrDeleteUpload(snapshot.ref);
    return options?.returnUpload === true ? { url, path: fallbackPath, storage: 'primary' } : url;
}

// ============================================
// Drill Favorites
// ============================================

/**
 * Get all favorite drill IDs for a team
 * @returns {Promise<string[]>} Array of drill IDs
 */
export async function getDrillFavorites(teamId) {
    const snapshot = await getDocs(collection(db, `teams/${teamId}/drillFavorites`));
    return snapshot.docs.map(d => d.id);
}

/**
 * Add a drill to team favorites
 */
export async function addDrillFavorite(teamId, drillId) {
    const user = auth.currentUser;
    await setDoc(doc(db, `teams/${teamId}/drillFavorites`, drillId), {
        addedBy: user ? user.uid : null,
        addedAt: Timestamp.now()
    });
}

/**
 * Remove a drill from team favorites
 */
export async function removeDrillFavorite(teamId, drillId) {
    await deleteDoc(doc(db, `teams/${teamId}/drillFavorites`, drillId));
}

// ============================================
// Practice Sessions
// ============================================

/**
 * Get all practice sessions for a team
 */
function isPracticeSessionWithinDateRange(session, startDate, endDate) {
    const date = toComparableGameDate(session?.date);
    if (!date) return true;
    if (startDate && date < startDate) return false;
    if (endDate && date > endDate) return false;
    return true;
}

export async function getPracticeSessions(teamId, options = {}) {
    const startDate = options?.startDate ?? null;
    const endDate = options?.endDate ?? null;
    const constraints = [];
    if (startDate instanceof Date) constraints.push(where('date', '>=', Timestamp.fromDate(startDate)));
    if (endDate instanceof Date) constraints.push(where('date', '<=', Timestamp.fromDate(endDate)));
    constraints.push(orderBy('date', 'desc'));

    try {
        const snapshot = await getDocs(query(
            collection(db, `teams/${teamId}/practiceSessions`),
            ...constraints
        ));
        return snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (error) {
        const snapshot = await getDocs(query(
            collection(db, `teams/${teamId}/practiceSessions`),
            orderBy('date', 'desc')
        ));
        return snapshot.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(session => isPracticeSessionWithinDateRange(session, startDate, endDate));
    }
}

/**
 * Get a single practice session
 */
export async function getPracticeSession(teamId, sessionId, { useDocumentId = false } = {}) {
    const docRef = doc(db, `teams/${teamId}/practiceSessions`, sessionId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const data = snap.data();
    if (useDocumentId && Array.isArray(data.blocks)) rememberDraftNumbers(data.blocks, snap);
    return useDocumentId ? { ...data, id: snap.id } : { id: snap.id, ...data };
}

/**
 * Get a practice session linked to a specific schedule event
 */
export async function getPracticeSessionByEvent(teamId, eventId, { classic = false, useDocumentId = false } = {}) {
    if (!teamId || !eventId) return null;
    const q = query(
        collection(db, `teams/${teamId}/practiceSessions`),
        where('eventId', '==', eventId),
        limitQuery(1)
    );
    const snapshot = await getDocs(q);
    if (classic && snapshot.empty && snapshot.metadata?.fromCache) throw new Error('Practice lookup unavailable');
    if (snapshot.empty) return null;
    const d = snapshot.docs[0];
    const data = d.data();
    if (useDocumentId && Array.isArray(data.blocks)) rememberDraftNumbers(data.blocks, d);
    return (classic || useDocumentId) ? { ...data, id: d.id } : { id: d.id, ...data };
}

/**
 * Create a new practice session
 */
export async function createPracticeSession(teamId, data, { classic = false } = {}) {
    const user = auth.currentUser;
    const attendance = classic && data.attendance == null ? null : data.attendance || {
        rosterSize: 0,
        checkedInCount: 0,
        updatedAt: Timestamp.now(),
        players: []
    };
    const sessionData = {
        ...data,
        createdBy: user ? user.uid : null,
        status: data.status || 'draft',
        blocks: data.blocks || [],
        aiChatHistory: data.aiChatHistory || [],
        attendance,
        attendancePlayers: data.attendancePlayers ?? attendance?.checkedInCount ?? 0,
        homePacketGenerated: data.homePacketGenerated ?? false,
        homePacketContent: data.homePacketContent ?? null,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    };
    const docRef = await addDoc(collection(db, `teams/${teamId}/practiceSessions`), sessionData);
    return docRef.id;
}

/**
 * Update a practice session
 */
export async function updatePracticeSession(teamId, sessionId, data) {
    data.updatedAt = Timestamp.now();
    const ref = doc(db, `teams/${teamId}/practiceSessions`, sessionId);
    const restore = draftNumberPatch(data.blocks);
    if (!restore) return updateDoc(ref, data);
    const batch = writeBatch(db);
    batch.update(ref, data);
    restore(batch);
    await batch.commit();
}

/**
 * Create or update a practice session linked to a schedule event
 */
export async function upsertPracticeSessionForEvent(teamId, eventId, data = {}, { classic = false, reuseExisting = false, onCreated, current = () => true } = {}) {
    // Only Classic distinguishes initial hydration from an explicit save on an upsert hit.
    const existing = await getPracticeSessionByEvent(teamId, eventId, { classic });
    if (!current()) throw new Error('Practice changed before saving');
    if (existing && classic && reuseExisting) return existing.id;
    if (existing) {
        if (classic) {
            data = { ...data };
            delete data.attendance;
            delete data.attendancePlayers;
            delete data.aiContext;
        }
        await updatePracticeSession(teamId, existing.id, {
            ...data,
            eventId,
            eventType: 'practice'
        });
        return existing.id;
    }
    const sessionId = await createPracticeSession(teamId, {
        ...data,
        eventId,
        eventType: 'practice',
        sourcePage: data.sourcePage || 'edit-schedule'
    }, { classic });
    onCreated?.();
    return sessionId;
}

function sameClassicSaveValue(before, after) {
    if (Object.is(before, after)) return true;
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return false;
    if (Array.isArray(before) && Array.isArray(after)) {
        return before.length === after.length && before.every((value, index) => sameClassicSaveValue(value, after[index]));
    }
    if (Object.getPrototypeOf(before) !== Object.prototype || Object.getPrototypeOf(after) !== Object.prototype) return false;
    const keys = Object.keys(before);
    return keys.length === Object.keys(after).length &&
        keys.every(key => Object.hasOwn(after, key) && sameClassicSaveValue(before[key], after[key]));
}

const classicCreationContextKeys = ['gameIntelligence', 'lastPractice'];

function matchesClassicRosterSaveBaseline(baseline, fresh) {
    if (!baseline || !fresh) return false;
    if (sameClassicSaveValue(baseline, fresh)) return true;

    const { aiContext: original, ...originalFields } = baseline;
    const { aiContext: incoming, ...incomingFields } = fresh;
    if ((original && !original.mapValue) || !incoming?.mapValue) return false;
    const originalContext = original?.mapValue.fields ?? {};
    const incomingContext = { ...incoming.mapValue.fields };
    for (const key of classicCreationContextKeys) {
        if (!Object.hasOwn(originalContext, key)) delete incomingContext[key];
    }
    return sameClassicSaveValue(originalFields, incomingFields) &&
        sameClassicSaveValue(originalContext, incomingContext);
}

// Only the creator can finish an uninitialized roster. Every retry must
// still match the first snapshot except for additions by the two context seeds.
export async function saveClassicPracticeWithRoster(teamId, eventId, sessionId, data, roster, current) {
    const target = doc(db, `teams/${teamId}/practiceSessions`, sessionId);
    let baseline, attempted = false;
    await runTransaction(db, async transaction => {
        if (!current()) throw new Error('Practice changed before saving');
        const snapshot = await transaction.get(target);
        if (!current() || !snapshot.exists() || snapshot.get('eventId') !== eventId) {
            throw new Error('Practice changed before saving');
        }
        // Like the linked Draft path, use the pinned SDK's wire values: data()
        // can collapse distinct Firestore integers and doubles into the same number.
        const fields = snapshot._document?.data?.value?.mapValue?.fields;
        if (!attempted) {
            baseline = fields;
            attempted = true;
        } else if (!matchesClassicRosterSaveBaseline(baseline, fields)) {
            throw new Error('Practice changed before saving');
        }
        const seed = snapshot.get('attendance') === null && snapshot.get('attendancePlayers') === 0
            ? { attendance: roster, attendancePlayers: roster.checkedInCount }
            : {};
        transaction.update(target, { ...data, ...seed, updatedAt: Timestamp.now() });
    }, { maxAttempts: 5 });
}

// Only the caller that created this exact Classic document hands late context here.
// Keep the decision and leaf-only write in the same version-checked transaction.
export async function fillClassicPracticeCreationContext(teamId, sessionId, branches, current) {
    const target = doc(db, `teams/${teamId}/practiceSessions`, sessionId);
    await runTransaction(db, async transaction => {
        if (!current()) return;
        const snapshot = await transaction.get(target);
        if (!current() || !snapshot.exists()) return;
        const data = snapshot.data();
        const context = data.aiContext;
        if (context !== undefined && (!context || Object.getPrototypeOf(context) !== Object.prototype)) return;
        const patch = {};
        for (const key of classicCreationContextKeys) {
            if (Object.hasOwn(branches, key) && !Object.hasOwn(context ?? {}, key)) {
                patch['aiContext.' + key] = branches[key];
            }
        }
        if (Object.keys(patch).length) transaction.update(target, patch);
    });
}

/**
 * Update attendance for a practice session
 */
export async function updatePracticeAttendance(teamId, sessionId, attendance) {
    const players = (attendance?.players || []).map(p => ({
        playerId: p.playerId,
        displayName: p.displayName || '',
        status: p.status || 'absent',
        checkedInAt: p.checkedInAt || null,
        note: p.note || null
    }));
    const rawEditedAt = attendance?.editedAt || null;
    let editedAt = Timestamp.now();
    if (rawEditedAt) {
        if (typeof rawEditedAt?.toDate === 'function' || rawEditedAt instanceof Timestamp) {
            editedAt = rawEditedAt;
        } else {
            const parsed = new Date(rawEditedAt);
            editedAt = Number.isNaN(parsed.getTime()) ? Timestamp.now() : Timestamp.fromDate(parsed);
        }
    }
    const checkedInCount = players.filter(p => p.status === 'present' || p.status === 'late').length;
    const absentCount = players.filter(p => p.status === 'absent').length;
    const lateCount = players.filter(p => p.status === 'late').length;
    const normalized = {
        rosterSize: Math.max(players.length, Number.parseInt(attendance?.rosterSize, 10) || 0),
        checkedInCount,
        updatedAt: Timestamp.now(),
        editedAt,
        players
    };
    await updatePracticeSession(teamId, sessionId, {
        attendance: normalized,
        attendancePlayers: checkedInCount,
        aiContext: {
            presentPlayerIds: players.filter(p => p.status === 'present' || p.status === 'late').map(p => p.playerId),
            attendanceSummary: { present: checkedInCount - lateCount, late: lateCount, absent: absentCount }
        }
    });
}

/**
 * Delete a practice session
 */
export async function deletePracticeSession(teamId, sessionId) {
    await deleteDoc(doc(db, `teams/${teamId}/practiceSessions`, sessionId));
}

/**
 * Get packet completion records for a practice session
 */
export async function getPracticePacketCompletions(teamId, sessionId) {
    const snapshot = await getDocs(collection(db, `teams/${teamId}/practiceSessions/${sessionId}/packetCompletions`));
    return snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Parent marks a specific child's packet as completed
 */
export async function upsertPracticePacketCompletion(teamId, sessionId, payload) {
    const user = auth.currentUser;
    const parentUserId = payload?.parentUserId || user?.uid || null;
    const childId = payload?.childId || null;
    if (!parentUserId || !childId) throw new Error('parentUserId and childId are required');
    const docId = `${parentUserId}__${childId}`;
    await setDoc(doc(db, `teams/${teamId}/practiceSessions/${sessionId}/packetCompletions`, docId), {
        parentUserId,
        parentName: payload?.parentName || user?.displayName || user?.email || 'Parent',
        childId,
        childName: payload?.childName || null,
        status: 'completed',
        completedAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    }, { merge: true });
}

// ==================== PRACTICE TEMPLATES ====================

/**
 * Save a practice plan as a reusable template
 */
export async function savePracticeTemplate(teamId, { name, blocks, totalMinutes, createdBy }) {
    return await addDoc(collection(db, `teams/${teamId}/practiceTemplates`), {
        name,
        blocks,
        totalMinutes: totalMinutes || 0,
        createdBy,
        createdAt: Timestamp.now()
    });
}

/**
 * Get all practice templates for a team, newest first
 */
export async function getPracticeTemplates(teamId) {
    const ref = collection(db, `teams/${teamId}/practiceTemplates`);
    const q = query(ref, orderBy('createdAt', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Delete a practice template
 */
export async function deletePracticeTemplate(teamId, templateId) {
    await deleteDoc(doc(db, `teams/${teamId}/practiceTemplates`, templateId));
}

/**
 * Get currently live games
 */
export async function getLiveGamesNow() {
    const gamesRef = collectionGroup(db, 'games');
    const q = query(
        gamesRef,
        where('liveStatus', '==', 'live')
    );

    const snapshot = await getDocs(q);
    const games = [];

    for (const docSnap of snapshot.docs) {
        const gameData = { id: docSnap.id, ...docSnap.data() };
        if (isExcludedHomepageUpcomingStatus(gameData.status)) {
            continue;
        }
        const teamRef = docSnap.ref.parent.parent;
        const teamSnap = await getDoc(teamRef);
        if (teamSnap.exists()) {
            gameData.team = { id: teamSnap.id, ...teamSnap.data() };
            gameData.teamId = teamSnap.id;
            if (!shouldIncludeTeamInLiveOrUpcoming(gameData.team)) {
                continue;
            }
        } else {
            continue;
        }
        games.push(gameData);
    }

    try {
        const sharedGames = await getSharedHomepageGames([
            where('liveStatus', '==', 'live')
        ], shouldIncludeTeamInLiveOrUpcoming);
        games.push(...sharedGames.filter(game => !isExcludedHomepageUpcomingStatus(game.status)));
    } catch (error) {
        console.warn('Could not load shared live games:', error?.message || error);
    }

    return games;
}

/**
 * Get recently completed live-tracked games (for replay section)
 */
export async function getRecentLiveTrackedGames(limitCount = 6) {
    const now = new Date();
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const recentQueryConstraints = [
        where('liveStatus', '==', 'completed'),
        where('date', '>=', Timestamp.fromDate(oneWeekAgo)),
        orderBy('date', 'desc'),
        limitQuery(limitCount)
    ];

    const gamesRef = collectionGroup(db, 'games');
    const q = query(
        gamesRef,
        ...recentQueryConstraints
    );

    const snapshot = await getDocs(q);
    const games = [];

    for (const docSnap of snapshot.docs) {
        const gameData = { id: docSnap.id, ...docSnap.data() };
        const teamRef = docSnap.ref.parent.parent;
        const teamSnap = await getDoc(teamRef);
        if (teamSnap.exists()) {
            gameData.team = { id: teamSnap.id, ...teamSnap.data() };
            gameData.teamId = teamSnap.id;
            if (!shouldIncludeTeamInReplay(gameData.team)) {
                continue;
            }
        } else {
            continue;
        }
        games.push(gameData);
    }

    try {
        const sharedGames = await getSharedHomepageGames(recentQueryConstraints, shouldIncludeTeamInReplay, limitCount);
        games.push(...sharedGames);
    } catch (error) {
        console.warn('Could not load shared replay games:', error?.message || error);
    }

    games.sort(compareGamesByDateDesc);

    return games.slice(0, limitCount);
}

// ============================================
// Game Cancellation
// ============================================

export async function cancelGame(teamId, gameId, userId) {
    await updateGame(teamId, gameId, {
        status: 'cancelled',
        liveStatus: 'cancelled',
        cancelledAt: Timestamp.now(),
        cancelledBy: userId
    });
}


// ============================================
// Officiating Assignments
// ============================================

export async function createOfficiatingAssignmentNotificationRecords(teamId, records = []) {
    if (!teamId || !Array.isArray(records) || records.length === 0) return [];

    const collectionRef = collection(db, `teams/${teamId}/officiatingNotifications`);
    const writeResults = await Promise.allSettled(records.map((record) => addDoc(collectionRef, {
        ...record,
        timestamp: record.timestamp || Timestamp.now(),
        createdAt: Timestamp.now()
    })));
    const failures = writeResults.filter((result) => result.status === 'rejected');
    if (failures.length) {
        throw new Error(failures[0].reason?.message || 'Failed to create officiating notification record');
    }
    return writeResults.map((result) => result.value.id);
}

async function tryCreateOfficiatingAssignmentNotificationRecords(teamId, records = []) {
    try {
        await createOfficiatingAssignmentNotificationRecords(teamId, records);
    } catch (error) {
        console.warn('Officiating assignment notification creation failed:', error);
    }
}

export async function respondToOfficiatingAssignment(teamId, gameId, slotId, status) {
    const docRef = getGameDocRef(teamId, gameId);
    let notificationRecord = null;
    await runTransaction(db, async (transaction) => {
        const snap = await transaction.get(docRef);
        if (!snap.exists()) throw new Error('Game not found');
        const game = snap.data() || {};
        const officiatingSlots = updateOfficiatingSlotResponse(game.officiatingSlots || [], slotId, status);
        const updatedSlot = officiatingSlots.find((slot) => slot.id === slotId) || null;
        if (updatedSlot) {
            notificationRecord = buildOfficiatingNotificationRecord({
                teamId,
                gameId,
                game,
                slot: updatedSlot,
                event: status === 'declined' || status === 'cant_make' ? 'declined' : 'accepted',
                status,
                recipientType: 'assigner',
                actor: auth.currentUser || {},
                timestamp: Timestamp.now()
            });
        }
        transaction.update(docRef, {
            officiatingSlots,
            officiatingCoverageStatus: computeOfficiatingCoverageStatus(officiatingSlots),
            officiatingUpdatedAt: Timestamp.now()
        });
    });

    await tryCreateOfficiatingAssignmentNotificationRecords(teamId, notificationRecord ? [notificationRecord] : []);
}

function isEligibleOpenOfficiatingSlotParticipant(team = {}, userProfile = {}, user = {}) {
    const uid = String(user?.uid || '').trim();
    const email = String(user?.email || '').trim().toLowerCase();
    if (!uid) return false;
    if (team.ownerId === uid) return true;
    if (email && Array.isArray(team.adminEmails) && team.adminEmails.map((adminEmail) => String(adminEmail || '').trim().toLowerCase()).includes(email)) return true;
    if (userProfile?.isAdmin === true) return true;
    if (Array.isArray(userProfile?.parentTeamIds) && userProfile.parentTeamIds.includes(team.id)) return true;
    return false;
}

export async function claimOpenOfficiatingSlot(teamId, gameId, slotId, official = auth.currentUser) {
    const [team, userProfile] = await Promise.all([
        getTeam(teamId, { includeInactive: true }),
        official?.uid ? getUserProfile(official.uid) : Promise.resolve(null)
    ]);
    if (!isEligibleOpenOfficiatingSlotParticipant(team || {}, userProfile || {}, official || {})) {
        throw new Error('Only team owners, admins, or parents can claim open officiating slots.');
    }

    const callable = httpsCallable(functions, 'claimOpenOfficiatingSlot');
    await callable({
        teamId,
        gameId,
        slotId,
        displayName: official?.displayName || official?.email || 'Official'
    });
}

export async function submitOfficiatingAssignmentResult(teamId, gameId, slotId, result, official = auth.currentUser) {
    const docRef = getGameDocRef(teamId, gameId);
    await runTransaction(db, async (transaction) => {
        const snap = await transaction.get(docRef);
        if (!snap.exists()) throw new Error('Game not found');

        const game = snap.data() || {};
        if (String(game.status || '').trim().toLowerCase() === 'cancelled') {
            throw new Error('Cancelled games cannot accept final results.');
        }

        const timestamp = Timestamp.now();
        const officiatingSlots = updateOfficiatingSlotResult(game.officiatingSlots || [], slotId, result, official, {
            submittedAt: timestamp
        });
        const submittedResult = officiatingSlots.find((slot) => slot.id === slotId)?.submittedResult;
        if (!submittedResult) {
            throw new Error('Final result submission could not be recorded.');
        }

        transaction.update(docRef, {
            homeScore: submittedResult.homeScore,
            awayScore: submittedResult.awayScore,
            status: 'completed',
            liveStatus: 'completed',
            scoreUpdatedAt: timestamp,
            scoreUpdatedBy: submittedResult.submittedByUserId || String(official?.uid || '').trim() || null,
            officiatingSlots,
            officiatingCoverageStatus: computeOfficiatingCoverageStatus(officiatingSlots),
            officiatingUpdatedAt: timestamp
        });
    });
}

// ============================================
// Game Assignments - Carry Forward
// ============================================

export async function getLatestGameAssignments(teamId) {
    const gamesRef = collection(db, `teams/${teamId}/games`);
    const q = query(gamesRef, where('type', '==', 'game'), orderBy('date', 'desc'), limit(20));
    const snap = await getDocs(q);
    for (const docSnap of snap.docs) {
        const data = docSnap.data();
        if (data.assignments && data.assignments.length > 0) {
            return data.assignments;
        }
    }
    return [];
}

// ============================================
// RSVP / Availability
// ============================================

function normalizeRsvpResponse(response) {
    if (response === 'going' || response === 'maybe' || response === 'not_going') {
        return response;
    }
    return 'not_responded';
}

function normalizeRsvpDisplayName(value) {
    const normalized = typeof value === 'string' ? value.trim().slice(0, 160) : '';
    return normalized && !normalized.includes('@') ? normalized : null;
}

const rsvpSummaryHydrationCacheByTeam = new Map();

function getRsvpSummaryHydrationCache(teamId) {
    if (!rsvpSummaryHydrationCacheByTeam.has(teamId)) {
        rsvpSummaryHydrationCacheByTeam.set(teamId, {
            rosterPromise: null,
            playerIdsByUserPromise: new Map()
        });
    }
    return rsvpSummaryHydrationCacheByTeam.get(teamId);
}

function getCachedRsvpRoster(teamId, { forceRefresh = false } = {}) {
    const cache = getRsvpSummaryHydrationCache(teamId);
    if (forceRefresh || !cache.rosterPromise) {
        cache.rosterPromise = getPlayers(teamId).catch((err) => {
            cache.rosterPromise = null;
            throw err;
        });
    }
    return cache.rosterPromise;
}

function getCachedFallbackPlayerIdsForUser(teamId, userId) {
    if (!userId) return Promise.resolve([]);
    const cache = getRsvpSummaryHydrationCache(teamId);
    if (!cache.playerIdsByUserPromise.has(userId)) {
        const playerIdsPromise = (async () => {
            try {
                const profile = await getUserProfile(userId);
                return extractPlayerIdsFromParentScope(teamId, profile);
            } catch (err) {
                if (err?.code === 'permission-denied') return [];
                throw err;
            }
        })().catch((err) => {
            cache.playerIdsByUserPromise.delete(userId);
            throw err;
        });
        cache.playerIdsByUserPromise.set(userId, playerIdsPromise);
    }
    return cache.playerIdsByUserPromise.get(userId);
}

async function buildFallbackPlayerIdsByUser(teamId, rsvps, options = {}) {
    const resolveIdsForUser = typeof options.resolveIdsForUser === 'function'
        ? options.resolveIdsForUser
        : async (uid) => {
            try {
                const profile = await getUserProfile(uid);
                return extractPlayerIdsFromParentScope(teamId, profile);
            } catch (err) {
                if (err?.code === 'permission-denied') return [];
                throw err;
            }
        };

    return buildRsvpFallbackPlayerIdsByUser({
        teamId,
        rsvps,
        players: options.players || [],
        resolveIdsForUser,
        resolveUsersByParentPlayerKey: options.resolveUsersByParentPlayerKey
    });
}

function resolveRsvpPlayerIds(rsvp, fallbackByUser) {
    const direct = extractDirectRsvpPlayerIds(rsvp);
    if (direct.length) return direct;
    const uid = rsvp?.userId || rsvp?.id;
    return uid ? uniqueNonEmptyIds(fallbackByUser.get(uid) || []) : [];
}
export { buildCoachOverrideRsvpDocId };

const RSVP_PRIVATE_NOTE_FIELDS = [
    'note',
    'notes',
    'adminNote',
    'adminOnlyNote',
    'privateNote',
    'availabilityNote',
    'privateAvailabilityNote'
];

function stripRsvpPrivateNoteFields(rsvp = {}) {
    const sanitized = { ...rsvp };
    RSVP_PRIVATE_NOTE_FIELDS.forEach((fieldName) => {
        delete sanitized[fieldName];
    });
    return sanitized;
}

function normalizeRsvpNoteText(note) {
    return typeof note === 'string' ? note.trim() : '';
}

function getRsvpNoteVisibility(team) {
    const preferences = normalizeAvailabilityPreferences(team?.availabilityPreferences);
    return preferences.noteVisibility === 'team' ? 'team' : 'admins';
}

function mapRsvpNoteSnapshot(docSnap) {
    const data = docSnap.data() || {};
    return {
        id: docSnap.id,
        ...data,
        note: normalizeRsvpNoteText(data.note) || null
    };
}

function mergeRsvpNotesIntoRsvps(rsvps = [], notes = []) {
    const notesById = new Map(
        (Array.isArray(notes) ? notes : [])
            .filter((note) => note?.id)
            .map((note) => [note.id, note])
    );
    return (Array.isArray(rsvps) ? rsvps : []).map((rsvp) => {
        const sanitized = stripRsvpPrivateNoteFields(rsvp);
        const note = notesById.get(sanitized.id);
        if (!note) return sanitized;
        return {
            ...sanitized,
            note: normalizeRsvpNoteText(note.note) || null
        };
    });
}

async function getRsvpNoteDocs(noteQuery) {
    const snap = await getDocs(noteQuery);
    return snap.docs.map(mapRsvpNoteSnapshot);
}

async function loadTeamRsvpNoteVisibility(teamId) {
    try {
        return getRsvpNoteVisibility(await getTeam(teamId));
    } catch (_) {
        return 'admins';
    }
}

async function loadAccessibleRsvpNotes(teamId, gameId) {
    const notesById = new Map();
    const addNotes = (notes) => {
        (Array.isArray(notes) ? notes : []).forEach((note) => {
            if (note?.id) notesById.set(note.id, note);
        });
    };
    const notesRef = collection(db, `teams/${teamId}/games/${gameId}/rsvpNotes`);

    try {
        addNotes(await getRsvpNoteDocs(notesRef));
        return [...notesById.values()];
    } catch (_) {
        // Parent users cannot list admin-only note docs. Fall back to explicitly
        // authorized shared notes and the current user's own note docs.
    }

    if (await loadTeamRsvpNoteVisibility(teamId) === 'team') {
        try {
            addNotes(await getRsvpNoteDocs(query(notesRef, where('visibility', '==', 'team'))));
        } catch (_) {}
    }

    const currentUserId = auth.currentUser?.uid || '';
    if (currentUserId) {
        try {
            addNotes(await getRsvpNoteDocs(query(notesRef, where('userId', '==', currentUserId))));
        } catch (_) {}
    }

    return [...notesById.values()];
}

async function loadRsvpNotesByIds(teamId, gameId, rsvpIds = []) {
    const uniqueIds = uniqueNonEmptyIds(rsvpIds);
    if (uniqueIds.length === 0) return [];
    const results = await Promise.allSettled(uniqueIds.map(async (rsvpId) => {
        const snap = await getDoc(doc(db, `teams/${teamId}/games/${gameId}/rsvpNotes`, rsvpId));
        return snap.exists() ? mapRsvpNoteSnapshot(snap) : null;
    }));
    return results
        .filter((result) => result.status === 'fulfilled' && result.value)
        .map((result) => result.value);
}

async function mergeRsvpNotesForExistingRsvps(teamId, gameId, rsvps = []) {
    const notes = await loadRsvpNotesByIds(teamId, gameId, (Array.isArray(rsvps) ? rsvps : []).map((rsvp) => rsvp?.id));
    return mergeRsvpNotesIntoRsvps(rsvps, notes);
}

function assertActiveSave(active) {
    if (active && !active()) throw new Error('Sign-in changed before the save finished.');
}

async function writeRsvpNote(teamId, gameId, rsvpId, { userId, displayName, playerIds, response, note, respondedAt }, active) {
    const visibility = await loadTeamRsvpNoteVisibility(teamId);
    const noteRef = doc(db, `teams/${teamId}/games/${gameId}/rsvpNotes`, rsvpId);
    const normalizedPlayerIds = uniqueNonEmptyIds(playerIds);
    const primaryPlayerId = normalizedPlayerIds.length === 1 ? normalizedPlayerIds[0] : null;
    assertActiveSave(active);
    await setDoc(noteRef, {
        userId,
        parentEmail: deleteField(),
        email: deleteField(),
        guardianEmail: deleteField(),
        displayName: normalizeRsvpDisplayName(displayName),
        playerIds: normalizedPlayerIds,
        playerId: primaryPlayerId,
        childId: primaryPlayerId,
        response: response || 'not_responded',
        respondedAt: respondedAt || null,
        note: normalizeRsvpNoteText(note) || null,
        visibility,
        updatedAt: Timestamp.now()
    }, { merge: true });
}

async function computeRsvpSummary(teamId, gameId, options = {}) {
    const { freshRoster = false } = options;
    const [rsvps, roster] = await Promise.all([
        getRsvps(teamId, gameId),
        getCachedRsvpRoster(teamId, { forceRefresh: freshRoster })
    ]);
    const fallbackByUser = await buildFallbackPlayerIdsByUser(teamId, rsvps, {
        players: roster,
        resolveIdsForUser: (uid) => getCachedFallbackPlayerIdsForUser(teamId, uid)
    });
    const activeRosterIds = new Set(roster.map((player) => player.id));
    return computeEffectiveRsvpSummary({
        rsvps,
        activeRosterIds,
        fallbackByUser,
        normalizeResponse: normalizeRsvpResponse,
        resolvePlayerIds: resolveRsvpPlayerIds
    });
}

export async function getRsvpSummaries(teamId, gameIds) {
    const uniqueGameIds = uniqueNonEmptyIds(gameIds);
    const summaries = new Map();
    if (!teamId || uniqueGameIds.length === 0) return summaries;

    const roster = await getCachedRsvpRoster(teamId);
    const activeRosterIds = new Set(roster.map((player) => player.id));

    const rsvpResults = await Promise.allSettled(
        uniqueGameIds.map((gameId) => getRsvps(teamId, gameId))
    );

    await Promise.all(rsvpResults.map(async (result, index) => {
        const gameId = uniqueGameIds[index];
        if (result.status !== 'fulfilled') {
            summaries.set(gameId, null);
            return;
        }

        const rsvps = result.value;
        const fallbackByUser = await buildFallbackPlayerIdsByUser(teamId, rsvps, {
            players: roster,
            resolveIdsForUser: (uid) => getCachedFallbackPlayerIdsForUser(teamId, uid)
        });
        const summary = computeEffectiveRsvpSummary({
            rsvps,
            activeRosterIds,
            fallbackByUser,
            normalizeResponse: normalizeRsvpResponse,
            resolvePlayerIds: resolveRsvpPlayerIds
        });
        summaries.set(gameId, summary);
    }));

    return summaries;
}

async function getEventDateForAvailabilityCutoff(teamId, gameId) {
    const [masterId, instanceDate] = String(gameId || '').split('__');
    const gameRef = doc(db, `teams/${teamId}/games`, masterId || gameId);
    const snap = await getDoc(gameRef);
    if (!snap.exists()) return null;
    return resolveAvailabilityCutoffEventDate(snap.data(), instanceDate);
}

async function assertAvailabilityOpen(teamId, gameId) {
    const team = await getTeam(teamId);
    const preferences = normalizeAvailabilityPreferences(team?.availabilityPreferences);
    const eventDate = await getEventDateForAvailabilityCutoff(teamId, gameId);
    if (eventDate && isAvailabilityLocked(eventDate, preferences)) {
        throw new Error('Availability is locked for this event. Contact a coach or admin for changes.');
    }
}

// Recompute and persist the denormalized RSVP summary WITHOUT blocking the
// caller. By the time this runs the user's RSVP is already written, so a slow
// or failing summary recompute must never make a saved RSVP look failed or
// time out. Fire-and-forget; errors are swallowed (the summary is best-effort
// denormalization and self-heals on the next submit/read).
function refreshGameRsvpSummaryInBackground(teamId, gameId, options = {}) {
    Promise.resolve()
        .then(() => options.active && !options.active() ? null : computeRsvpSummary(teamId, gameId, options))
        .then((summary) => {
            if (!summary || (options.active && !options.active())) return undefined;
            return updateDoc(doc(db, `teams/${teamId}/games`, gameId), { rsvpSummary: summary })
                .catch((err) => {
                    if (err?.code !== 'permission-denied' && err?.code !== 'not-found') {
                        console.warn('[rsvp] Failed to persist RSVP summary:', err);
                    }
                });
        })
        .catch((err) => {
            if (err?.code !== 'permission-denied') {
                console.warn('[rsvp] Failed to recompute RSVP summary:', err);
            }
        });
}

export async function submitRsvp(teamId, gameId, userId, { displayName, playerIds, response, note, active }) {
    await assertAvailabilityOpen(teamId, gameId);
    const authUid = auth.currentUser?.uid || null;
    if (userId && authUid && userId !== authUid) {
        throw new Error('RSVP user mismatch. Please refresh and try again.');
    }
    const effectiveUserId = userId || authUid || null;
    if (!effectiveUserId) {
        throw new Error('You must be signed in to submit RSVP');
    }

    const rsvpRef = doc(db, `teams/${teamId}/games/${gameId}/rsvps`, effectiveUserId);
    const respondedAt = Timestamp.now();
    const normalizedPlayerIds = uniqueNonEmptyIds(playerIds);
    const primaryPlayerId = normalizedPlayerIds.length === 1 ? normalizedPlayerIds[0] : null;
    const rsvpPayload = {
        userId: effectiveUserId,
        displayName: normalizeRsvpDisplayName(displayName),
        playerIds: normalizedPlayerIds,
        playerId: primaryPlayerId,
        childId: primaryPlayerId,
        response, // 'going' | 'maybe' | 'not_going'
        respondedAt
    };

    if (normalizedPlayerIds.length > 1) {
        const visibility = await loadTeamRsvpNoteVisibility(teamId);
        assertActiveSave(active);
        await commitFamilyRsvpWrite({
            db,
            writeBatch,
            doc,
            teamId,
            gameId,
            userId: effectiveUserId,
            childIds: normalizedPlayerIds,
            rsvpPayload,
            notePayload: {
                ...rsvpPayload,
                note: normalizeRsvpNoteText(note) || null,
                visibility,
                updatedAt: Timestamp.now()
            }
        });
    } else {
        assertActiveSave(active);
        await setDoc(rsvpRef, rsvpPayload);
        await writeRsvpNote(teamId, gameId, effectiveUserId, {
            userId: effectiveUserId,
            displayName,
            playerIds,
            response,
            note,
            respondedAt
        }, active);
    }

    // Best effort: aggregate summary if caller can read RSVPs.
    // Parent accounts may be able to write their own RSVP but still fail this read
    // depending on team linkage state in profile claims/data.
    // Denormalized summary refresh runs in the background so the RSVP resolves
    // as soon as the write lands (a slow summary must not time out the save).
    refreshGameRsvpSummaryInBackground(teamId, gameId, { active });

    return null;
}

export async function submitRsvpForPlayer(teamId, gameId, userId, { displayName, playerId, response, note, skipAvailabilityCutoff = false, active }) {
    if (!skipAvailabilityCutoff) {
        await assertAvailabilityOpen(teamId, gameId);
    }
    const authUid = auth.currentUser?.uid || null;
    if (userId && authUid && userId !== authUid) {
        throw new Error('RSVP user mismatch. Please refresh and try again.');
    }
    const effectiveUserId = userId || authUid || null;
    if (!effectiveUserId) {
        throw new Error('You must be signed in to submit RSVP');
    }

    const normalizedPlayerId = String(playerId || '').trim();
    if (!normalizedPlayerId) {
        throw new Error('Missing player for RSVP override');
    }

    const docId = buildCoachOverrideRsvpDocId(effectiveUserId, normalizedPlayerId);
    const rsvpRef = doc(db, `teams/${teamId}/games/${gameId}/rsvps`, docId);
    const respondedAt = Timestamp.now();
    assertActiveSave(active);
    await setDoc(rsvpRef, {
        userId: effectiveUserId,
        displayName: normalizeRsvpDisplayName(displayName),
        playerIds: [normalizedPlayerId],
        playerId: normalizedPlayerId,
        childId: normalizedPlayerId,
        response, // 'going' | 'maybe' | 'not_going'
        respondedAt
    });
    await writeRsvpNote(teamId, gameId, docId, {
        userId: effectiveUserId,
        displayName,
        playerIds: [normalizedPlayerId],
        response,
        note,
        respondedAt
    }, active);
    if (docId !== effectiveUserId) {
        const legacyRsvpRef = doc(db, `teams/${teamId}/games/${gameId}/rsvps`, effectiveUserId);
        assertActiveSave(active);
        let legacySnap = null;
        try {
            legacySnap = await getDoc(legacyRsvpRef);
        } catch (err) {
            if (err?.code !== 'permission-denied') throw err;
        }
        if (legacySnap?.exists() && shouldDeleteLegacyRsvpForOverride(legacySnap.data(), normalizedPlayerId)) {
            assertActiveSave(active);
            await deleteDoc(legacyRsvpRef);
        }
    }

    // Refresh the denormalized summary in the background (fresh roster) so the
    // RSVP write resolves immediately instead of blocking on the recompute.
    refreshGameRsvpSummaryInBackground(teamId, gameId, { freshRoster: true, active });

    return null;
}

export async function getRsvps(teamId, gameId) {
    const rsvpsRef = collection(db, `teams/${teamId}/games/${gameId}/rsvps`);
    const snap = await getDocs(rsvpsRef);
    const rsvps = snap.docs.map(d => stripRsvpPrivateNoteFields({ id: d.id, ...d.data() }));
    const notes = await loadAccessibleRsvpNotes(teamId, gameId);
    return mergeRsvpNotesIntoRsvps(rsvps, notes);
}

export async function getMyRsvps(teamId, gameId, userId, playerIds = []) {
    const normalizedUserId = String(userId || '').trim();
    if (!normalizedUserId) return [];
    const linkedPlayerIds = uniqueNonEmptyIds(playerIds);
    const collectionPath = `teams/${teamId}/games/${gameId}/rsvps`;
    const requestedIds = uniqueNonEmptyIds([
        normalizedUserId,
        ...linkedPlayerIds.map((playerId) => buildCoachOverrideRsvpDocId(normalizedUserId, playerId))
    ]);
    const results = await Promise.allSettled(requestedIds.map(async (rsvpId) => {
        const snap = await getDoc(doc(db, collectionPath, rsvpId));
        if (!snap.exists()) return null;
        const data = stripRsvpPrivateNoteFields({ id: snap.id, ...snap.data() });
        return data.userId === normalizedUserId ? data : null;
    }));
    const rsvps = results
        .filter((result) => result.status === 'fulfilled' && result.value)
        .map((result) => result.value);
    return mergeRsvpNotesForExistingRsvps(teamId, gameId, rsvps);
}

export async function getMyRsvp(teamId, gameId, userId, playerIds = []) {
    const rsvpCollectionPath = `teams/${teamId}/games/${gameId}/rsvps`;
    const linkedPlayerIds = uniqueNonEmptyIds(playerIds);
    const directRsvpRef = doc(db, rsvpCollectionPath, userId);

    if (linkedPlayerIds.length === 0) {
        const snap = await getDoc(directRsvpRef);
        if (!snap.exists()) return null;
        const [merged] = await mergeRsvpNotesForExistingRsvps(teamId, gameId, [{ id: snap.id, ...snap.data() }]);
        return merged || null;
    }

    const [directResult, ...overrideResults] = await Promise.allSettled([
        getDoc(directRsvpRef),
        ...linkedPlayerIds.map((playerId) => getDoc(doc(db, rsvpCollectionPath, buildCoachOverrideRsvpDocId(userId, playerId))))
    ]);

    const overrideRsvps = overrideResults
        .filter((result) => result.status === 'fulfilled' && result.value.exists())
        .map((result) => ({ id: result.value.id, ...result.value.data() }));

    if (overrideRsvps.length > 0) {
        const rsvpsWithNotes = await mergeRsvpNotesForExistingRsvps(teamId, gameId, overrideRsvps);
        const responses = Array.from(new Set(rsvpsWithNotes.map((rsvp) => normalizeRsvpResponse(rsvp.response))));
        if (responses.length === 1) {
            return {
                id: `${userId}__linkedPlayers`,
                userId,
                playerIds: rsvpsWithNotes.flatMap((rsvp) => extractDirectRsvpPlayerIds(rsvp)),
                response: responses[0],
                playerRsvps: rsvpsWithNotes
            };
        }
        return {
            id: `${userId}__linkedPlayers`,
            userId,
            playerIds: rsvpsWithNotes.flatMap((rsvp) => extractDirectRsvpPlayerIds(rsvp)),
            response: 'mixed',
            playerRsvps: rsvpsWithNotes
        };
    }

    if (directResult.status === 'rejected') throw directResult.reason;
    const snap = directResult.value;
    if (!snap.exists()) return null;
    const [merged] = await mergeRsvpNotesForExistingRsvps(teamId, gameId, [{ id: snap.id, ...snap.data() }]);
    return merged || null;
}

export async function getRsvpSummary(teamId, gameId) {
    return computeRsvpSummary(teamId, gameId);
}

const RIDE_OFFER_STATUS = {
    OPEN: 'open',
    CLOSED: 'closed',
    CANCELLED: 'cancelled'
};

const RIDE_REQUEST_STATUS = {
    PENDING: 'pending',
    CONFIRMED: 'confirmed',
    WAITLISTED: 'waitlisted',
    DECLINED: 'declined'
};

function normalizeRideOfferStatus(status) {
    const value = (status || '').toString().toLowerCase();
    if (value === RIDE_OFFER_STATUS.CLOSED || value === RIDE_OFFER_STATUS.CANCELLED) return value;
    return RIDE_OFFER_STATUS.OPEN;
}

function normalizeRideRequestStatus(status) {
    const value = (status || '').toString().toLowerCase();
    if (value === RIDE_REQUEST_STATUS.CONFIRMED) return RIDE_REQUEST_STATUS.CONFIRMED;
    if (value === RIDE_REQUEST_STATUS.WAITLISTED) return RIDE_REQUEST_STATUS.WAITLISTED;
    if (value === RIDE_REQUEST_STATUS.DECLINED) return RIDE_REQUEST_STATUS.DECLINED;
    return RIDE_REQUEST_STATUS.PENDING;
}

function isDecisionStatus(status) {
    const normalized = normalizeRideRequestStatus(status);
    return normalized === RIDE_REQUEST_STATUS.CONFIRMED ||
        normalized === RIDE_REQUEST_STATUS.WAITLISTED ||
        normalized === RIDE_REQUEST_STATUS.DECLINED;
}

function toNonNegativeInteger(value, fallback = 0) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return parsed;
}

function nextConfirmedSeatCount(currentSeatCountConfirmed, previousRequestStatus, nextRequestStatus) {
    const current = toNonNegativeInteger(currentSeatCountConfirmed, 0);
    const wasConfirmed = normalizeRideRequestStatus(previousRequestStatus) === RIDE_REQUEST_STATUS.CONFIRMED;
    const willBeConfirmed = normalizeRideRequestStatus(nextRequestStatus) === RIDE_REQUEST_STATUS.CONFIRMED;
    if (wasConfirmed === willBeConfirmed) return current;
    if (wasConfirmed && !willBeConfirmed) return Math.max(0, current - 1);
    return current + 1;
}

function normalizeRideEventIds(primaryGameId, fallbackGameIds = []) {
    const fallbackIds = Array.isArray(fallbackGameIds) ? fallbackGameIds : [fallbackGameIds];
    return [...new Set(
        [primaryGameId, ...fallbackIds]
            .map((gameId) => typeof gameId === 'string' ? gameId.trim() : '')
            .filter(Boolean)
    )];
}

function normalizeRideRequestReadOptions(options = {}) {
    return {
        requesterUserId: String(options?.requesterUserId || auth.currentUser?.uid || '').trim(),
        childIds: [...new Set((Array.isArray(options?.childIds) ? options.childIds : [])
            .map((childId) => String(childId || '').trim())
            .filter(Boolean))],
        canManageTeamRequests: options?.canManageTeamRequests === true
    };
}

function isRideRequestPermissionDenied(error) {
    const code = String(error?.code || '').toLowerCase();
    const message = String(error?.message || '').toLowerCase();
    return code.includes('permission-denied') || message.includes('permission denied') || message.includes('missing or insufficient permissions');
}

async function loadRideRequestsForOffer(teamId, gameId, offerId, offerData, options = {}) {
    const readOptions = normalizeRideRequestReadOptions(options);
    const requestsPath = `teams/${teamId}/games/${gameId}/rideOffers/${offerId}/requests`;
    let requestDocs = [];

    if (readOptions.canManageTeamRequests || offerData?.driverUserId === readOptions.requesterUserId) {
        const requestsSnap = await getDocs(collection(db, requestsPath));
        requestDocs = requestsSnap.docs;
    } else if (readOptions.requesterUserId && readOptions.childIds.length > 0) {
        const requestSnaps = await Promise.all(readOptions.childIds.map(async (childId) => {
            const requestId = `${readOptions.requesterUserId}__${childId}`;
            try {
                return await getDoc(doc(db, requestsPath, requestId));
            } catch (error) {
                // A stale or no-longer-linked child scope can be denied.
                // Treat that exact probe as unavailable; never broaden to a list.
                if (isRideRequestPermissionDenied(error)) return null;
                throw error;
            }
        }));
        requestDocs = requestSnaps.filter((requestSnap) => requestSnap?.exists?.());
    }

    return requestDocs
        .map((requestDoc) => ({ id: requestDoc.id, ...requestDoc.data() }))
        .sort((a, b) => {
            const at = a?.requestedAt?.toMillis?.() || 0;
            const bt = b?.requestedAt?.toMillis?.() || 0;
            return at - bt;
        });
}

async function loadRideOffersForGameId(teamId, gameId, options = {}) {
    options?.assertCurrent?.();
    const offersSnap = await getDocs(collection(db, `teams/${teamId}/games/${gameId}/rideOffers`));
    options?.assertCurrent?.();
    const offers = await Promise.all(offersSnap.docs.map(async (offerDoc) => {
        const offerData = offerDoc.data() || {};
        const requests = await loadRideRequestsForOffer(teamId, gameId, offerDoc.id, offerData, options);
        return {
            id: offerDoc.id,
            ...offerData,
            sourceGameId: gameId,
            status: normalizeRideOfferStatus(offerData.status),
            seatCapacity: toNonNegativeInteger(offerData.seatCapacity, 0),
            seatCountConfirmed: toNonNegativeInteger(offerData.seatCountConfirmed, 0),
            requests
        };
    }));

    offers.sort((a, b) => {
        const at = a?.createdAt?.toMillis?.() || 0;
        const bt = b?.createdAt?.toMillis?.() || 0;
        return bt - at;
    });
    return offers;
}

async function resolveRideOffersGameId(teamId, primaryGameId, fallbackGameIds = []) {
    const candidateGameIds = normalizeRideEventIds(primaryGameId, fallbackGameIds);
    for (const candidateGameId of candidateGameIds) {
        const offersSnap = await getDocs(collection(db, `teams/${teamId}/games/${candidateGameId}/rideOffers`));
        if (!offersSnap.empty) return candidateGameId;
    }
    return candidateGameIds[0] || '';
}

/**
 * Create a rideshare offer under a game/practice event.
 */
export async function createRideOffer(teamId, gameId, payload = {}, options = {}) {
    const user = auth.currentUser;
    if (!user?.uid) throw new Error('You must be signed in to offer a ride.');
    const targetGameId = await resolveRideOffersGameId(teamId, gameId, options?.fallbackGameIds);
    if (!targetGameId) throw new Error('gameId is required to offer a ride.');
    const seatCapacity = toNonNegativeInteger(payload.seatCapacity, 0);
    if (seatCapacity <= 0) throw new Error('Seat capacity must be at least 1.');

    const directionRaw = (payload.direction || '').toString().toLowerCase();
    const direction = directionRaw === 'to' || directionRaw === 'from' || directionRaw === 'round-trip'
        ? directionRaw
        : 'to';

    const note = typeof payload.note === 'string' ? payload.note.trim() : '';
    assertActiveSave(options?.active);
    const offerRef = await addDoc(collection(db, `teams/${teamId}/games/${targetGameId}/rideOffers`), {
        driverUserId: user.uid,
        driverName: payload.driverName || user.displayName || user.email || 'Parent Driver',
        seatCapacity,
        seatCountConfirmed: 0,
        direction,
        note: note || null,
        status: RIDE_OFFER_STATUS.OPEN,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
    return offerRef.id;
}

/**
 * List rideshare offers (with nested requests) for an event.
 */
export async function listRideOffersForEvent(teamId, gameId, options = {}) {
    const candidateGameIds = normalizeRideEventIds(gameId, options?.fallbackGameIds);
    if (candidateGameIds.length === 0) return [];

    for (let index = 0; index < candidateGameIds.length; index += 1) {
        const candidateGameId = candidateGameIds[index];
        const offers = await loadRideOffersForGameId(teamId, candidateGameId, options);
        if (offers.length > 0 || index === candidateGameIds.length - 1) {
            return offers;
        }
    }

    return [];
}

/**
 * Request a seat for a linked child.
 */
export async function requestRideSpot(teamId, gameId, offerId, payload = {}) {
    const user = auth.currentUser;
    if (!user?.uid) throw new Error('You must be signed in to request a ride.');
    const childId = (payload.childId || '').toString().trim();
    if (!childId) throw new Error('childId is required to request a ride.');
    const childName = (payload.childName || '').toString().trim();
    const requestId = `${user.uid}__${childId}`;
    const offerRef = doc(db, `teams/${teamId}/games/${gameId}/rideOffers`, offerId);
    const requestRef = doc(db, `teams/${teamId}/games/${gameId}/rideOffers/${offerId}/requests`, requestId);

    return runTransaction(db, async (tx) => {
        assertActiveSave(payload.active);
        const [offerSnap, existingRequestSnap] = await Promise.all([tx.get(offerRef), tx.get(requestRef)]);
        assertActiveSave(payload.active);
        if (!offerSnap.exists()) throw new Error('Ride offer not found.');

        const offer = offerSnap.data() || {};
        const offerStatus = normalizeRideOfferStatus(offer.status);
        if (offerStatus !== RIDE_OFFER_STATUS.OPEN) throw new Error('Ride offer is closed.');

        if (existingRequestSnap.exists()) {
            const existingRequest = existingRequestSnap.data() || {};
            const existingStatus = normalizeRideRequestStatus(existingRequest.status);
            if (existingStatus && existingStatus !== RIDE_REQUEST_STATUS.DECLINED && existingStatus !== RIDE_REQUEST_STATUS.WAITLISTED) {
                throw new Error('Ride request is already active.');
            }
        }

        const seatCapacity = toNonNegativeInteger(offer.seatCapacity, 0);
        const currentSeatCountConfirmed = toNonNegativeInteger(offer.seatCountConfirmed, 0);
        const requestStatus = currentSeatCountConfirmed >= seatCapacity
            ? RIDE_REQUEST_STATUS.WAITLISTED
            : RIDE_REQUEST_STATUS.PENDING;

        const requestedAt = Timestamp.now();
        const updatedAt = Timestamp.now();
        const requestPayload = {
            childName: childName || null,
            status: requestStatus,
            requestedAt: requestedAt,
            respondedAt: null,
            updatedAt
        };

        if (existingRequestSnap.exists()) {
            tx.update(requestRef, requestPayload);
            return requestId;
        }

        tx.set(requestRef, {
            parentUserId: user.uid,
            childId,
            ...requestPayload
        });
        return requestId;
    });
}

/**
 * Driver/admin updates request status with seat-capacity protection.
 */
export async function updateRideRequestStatus(teamId, gameId, offerId, requestId, nextStatus, { active } = {}) {
    const requestRef = doc(db, `teams/${teamId}/games/${gameId}/rideOffers/${offerId}/requests`, requestId);
    const offerRef = doc(db, `teams/${teamId}/games/${gameId}/rideOffers`, offerId);
    const normalizedNextStatus = normalizeRideRequestStatus(nextStatus);
    if (!isDecisionStatus(normalizedNextStatus)) {
        throw new Error('Status must be confirmed, waitlisted, or declined.');
    }

    return runTransaction(db, async (tx) => {
        assertActiveSave(active);
        const [offerSnap, requestSnap] = await Promise.all([tx.get(offerRef), tx.get(requestRef)]);
        assertActiveSave(active);
        if (!offerSnap.exists()) throw new Error('Ride offer not found.');
        if (!requestSnap.exists()) throw new Error('Ride request not found.');

        const offer = offerSnap.data() || {};
        const request = requestSnap.data() || {};
        const offerStatus = normalizeRideOfferStatus(offer.status);
        if (offerStatus !== RIDE_OFFER_STATUS.OPEN) throw new Error('Ride offer is closed.');

        const seatCapacity = toNonNegativeInteger(offer.seatCapacity, 0);
        const currentSeatCountConfirmed = toNonNegativeInteger(offer.seatCountConfirmed, 0);
        const nextSeatCount = nextConfirmedSeatCount(currentSeatCountConfirmed, request.status, normalizedNextStatus);
        if (nextSeatCount > seatCapacity) throw new Error('Offer is full.');

        tx.update(requestRef, {
            status: normalizedNextStatus,
            respondedAt: Timestamp.now(),
            updatedAt: Timestamp.now()
        });
        tx.update(offerRef, {
            seatCountConfirmed: nextSeatCount,
            updatedAt: Timestamp.now()
        });
        return { seatCountConfirmed: nextSeatCount };
    });
}

export async function closeRideOffer(teamId, gameId, offerId, status = RIDE_OFFER_STATUS.CLOSED) {
    const normalizedStatus = normalizeRideOfferStatus(status);
    await updateDoc(doc(db, `teams/${teamId}/games/${gameId}/rideOffers`, offerId), {
        status: normalizedStatus,
        updatedAt: Timestamp.now()
    });
}

export async function cancelRideRequest(teamId, gameId, offerId, requestId, { active } = {}) {
    const requestRef = doc(db, `teams/${teamId}/games/${gameId}/rideOffers/${offerId}/requests`, requestId);
    const offerRef = doc(db, `teams/${teamId}/games/${gameId}/rideOffers`, offerId);

    return runTransaction(db, async (tx) => {
        assertActiveSave(active);
        const [offerSnap, requestSnap] = await Promise.all([tx.get(offerRef), tx.get(requestRef)]);
        assertActiveSave(active);
        if (!requestSnap.exists()) return;
        const offer = offerSnap.exists() ? (offerSnap.data() || {}) : null;
        const request = requestSnap.data() || {};
        tx.delete(requestRef);
        if (!offer) return;
        const nextSeatCount = nextConfirmedSeatCount(
            toNonNegativeInteger(offer.seatCountConfirmed, 0),
            request.status,
            RIDE_REQUEST_STATUS.DECLINED
        );
        tx.update(offerRef, {
            seatCountConfirmed: nextSeatCount,
            updatedAt: Timestamp.now()
        });
    });
}

export async function getRsvpBreakdownByPlayer(teamId, gameId) {
    const [players, rsvps] = await Promise.all([
        getPlayers(teamId, { includeInactive: true }),
        getRsvps(teamId, gameId)
    ]);
    const playersWithPrivateContacts = await mergePlayerPrivateProfileParents(teamId, players);
    const fallbackByUser = await buildFallbackPlayerIdsByUser(teamId, rsvps, {
        players: playersWithPrivateContacts
    });
    const breakdown = buildGameDayRsvpBreakdown({ players: playersWithPrivateContacts, rsvps, fallbackByUser });
    return { ...breakdown, players: playersWithPrivateContacts, rsvps };
}

export async function getPublicTrackingItems(teamId) {
    const snap = await getDocs(query(
        collection(db, `teams/${teamId}/trackingItems`),
        where('visibility', '==', 'public'),
        where('status', '==', 'active'),
        where('archived', '==', false),
        where('active', '==', true)
    ));
    return snap.docs
        .map((docSnap) => normalizeTrackingItem({ id: docSnap.id, ...docSnap.data() }))
        .filter((item) => isPublicTrackingItem(item));
}

export async function getPlayerTrackingStatuses(teamId, playerIds = []) {
    const uniquePlayerIds = Array.from(new Set((Array.isArray(playerIds) ? playerIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)));
    if (uniquePlayerIds.length === 0) return [];

    const publicItems = await getPublicTrackingItems(teamId);
    if (!publicItems.length) return [];

    const statusDocs = await Promise.all(publicItems.flatMap((item) => (
        uniquePlayerIds.map(async (playerId) => {
            const statusSnap = await getDoc(doc(db, `teams/${teamId}/trackingItems/${item.id}/memberTracking/${playerId}`));
            if (!statusSnap.exists()) return null;
            return normalizeTrackingStatus({
                id: statusSnap.id,
                trackingItemId: item.id,
                ...statusSnap.data()
            });
        })
    )));

    const statusesById = new Map();
    statusDocs.filter(Boolean).forEach((status) => {
        statusesById.set(`${status.playerId}::${status.itemId}`, status);
    });

    return Array.from(statusesById.values());
}

// ===== ASSIGNMENT CLAIMS (snack sign-up) =====

/**
 * Claim an open assignment slot on behalf of the signed-in parent.
 * Fails if the slot is already claimed by someone else.
 */
export async function claimAssignmentSlot(teamId, gameId, role, { name, active } = {}) {
    const user = auth.currentUser;
    if (!user?.uid) throw new Error('You must be signed in to claim a slot.');
    const trimmedRole = (role || '').toString().trim();
    if (!trimmedRole) throw new Error('Role is required.');
    const trimmedName = (name || '').toString().trim();
    if (!trimmedName) throw new Error('Name is required.');

    const claimRef = doc(db, `teams/${teamId}/games/${gameId}/assignmentClaims`, trimmedRole);

    await runTransaction(db, async (tx) => {
        assertActiveSave(active);
        const snap = await tx.get(claimRef);
        assertActiveSave(active);
        if (snap.exists()) throw new Error('This slot has already been claimed.');
        tx.set(claimRef, {
            claimedByUserId: user.uid,
            claimedByName: trimmedName.slice(0, 100),
            claimedAt: Timestamp.now()
        });
    });
}

/**
 * Release a claim on an assignment slot.
 * Parents may only release their own claim; admins may release any claim
 * (enforced by Firestore rules).
 */
export async function releaseAssignmentClaim(teamId, gameId, role, { active } = {}) {
    const user = auth.currentUser;
    if (!user?.uid) throw new Error('You must be signed in to release a claim.');
    const trimmedRole = (role || '').toString().trim();
    if (!trimmedRole) throw new Error('Role is required.');

    const claimRef = doc(db, `teams/${teamId}/games/${gameId}/assignmentClaims`, trimmedRole);
    const snap = await getDoc(claimRef);
    if (!snap.exists()) return;
    assertActiveSave(active);
    await deleteDoc(claimRef);
}

/**
 * Load all assignment claims for a game/event.
 * Returns a plain object keyed by role name.
 */
export async function getAssignmentClaims(teamId, gameId) {
    const snap = await getDocs(collection(db, `teams/${teamId}/games/${gameId}/assignmentClaims`));
    const claims = {};
    snap.forEach((docSnap) => {
        claims[docSnap.id] = { id: docSnap.id, ...docSnap.data() };
    });
    return claims;
}

// ── Family Share Tokens ──────────────────────────────────────────────────────

function generateShareToken() {
    const bytes = new Uint8Array(20);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

const FAMILY_SHARE_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export async function createFamilyShareToken(ownerUserId, children, label, extraCalendarUrls = []) {
    const normalizedChildren = normalizeFamilyShareChildren(children);
    if (!ownerUserId) {
        throw new Error('Sign in before creating a family share link.');
    }
    if (!normalizedChildren.length) {
        throw new Error('No linked players are available to share yet.');
    }
    const tokenId = generateShareToken();
    const now = Timestamp.now();
    const expiresAt = Timestamp.fromMillis(now.toMillis() + FAMILY_SHARE_TOKEN_LIFETIME_MS);
    await setDoc(doc(db, 'familyShareTokens', tokenId), {
        ownerUserId,
        label: String(label || '').trim().slice(0, 60),
        children: normalizedChildren,
        extraCalendarUrls: normalizeFamilyShareCalendarUrls(extraCalendarUrls),
        createdAt: now,
        expiresAt,
        updatedAt: now,
        active: true
    });
    return tokenId;
}

export async function updateFamilyShareTokenCalendars(tokenId, urls) {
    await updateDoc(doc(db, 'familyShareTokens', tokenId), {
        extraCalendarUrls: normalizeFamilyShareCalendarUrls(urls),
        updatedAt: Timestamp.now()
    });
}

export async function getFamilyShareToken(tokenId) {
    if (!tokenId) return null;
    const snap = await getDoc(doc(db, 'familyShareTokens', tokenId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...snap.data() };
}

export async function resolveFamilyShareTokenChildren(tokenId) {
    const normalizedTokenId = String(tokenId || '').trim();
    if (!normalizedTokenId) return [];
    const callable = httpsCallable(functions, 'resolveFamilyShareTokenChildren');
    const response = await callable({ tokenId: normalizedTokenId });
    return normalizeFamilyShareChildren(response?.data?.children || []);
}

export async function getFamilyShareView(tokenId) {
    const normalizedTokenId = String(tokenId || '').trim();
    if (!normalizedTokenId) return null;
    const callable = httpsCallable(functions, 'getFamilyShareView');
    const response = await callable({ tokenId: normalizedTokenId });
    return response?.data || null;
}

export async function listFamilyShareTokens(ownerUserId) {
    const q = query(
        collection(db, 'familyShareTokens'),
        where('ownerUserId', '==', ownerUserId)
    );
    const snap = await getDocs(q);
    return snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(token => token.active !== false)
        .sort((a, b) => {
            const aTime = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime();
            const bTime = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime();
            return bTime - aTime;
        });
}

export async function revokeFamilyShareToken(tokenId) {
    await updateDoc(doc(db, 'familyShareTokens', tokenId), {
        active: false,
        revokedAt: Timestamp.now(),
        updatedAt: Timestamp.now()
    });
}
