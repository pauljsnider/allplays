import { nativeFirebaseConfig } from '../../config/firebaseRuntimeConfig';
import {
    addGame as legacyAddGame,
    addEvent as legacyAddEvent,
    broadcastLiveEvent as legacyBroadcastLiveEvent,
    cancelOccurrence as legacyCancelOccurrence,
    deleteEvent as legacyDeleteEvent,
    deleteGame as legacyDeleteGame,
    deleteSeries as legacyDeleteSeries,
    clearOccurrenceOverride as legacyClearOccurrenceOverride,
    cancelRideRequest as legacyCancelRideRequest,
    claimAssignmentSlot as legacyClaimAssignmentSlot,
    claimOpenOfficiatingSlot as legacyClaimOpenOfficiatingSlot,
    closeRideOffer as legacyCloseRideOffer,
    createRideOffer as legacyCreateRideOffer,
    getConfigs as legacyGetConfigs,
    getAssignmentClaims as legacyGetAssignmentClaims,
    getGame as legacyGetGame,
    getGames as legacyGetGames,
    getLiveEvents as legacyGetLiveEvents,
    getPlayers as legacyGetPlayers,
    getPracticePacketCompletions as legacyGetPracticePacketCompletions,
    getPracticeSession as legacyGetPracticeSession,
    getPracticeSessionByEvent as legacyGetPracticeSessionByEvent,
    getPracticeSessions as legacyGetPracticeSessions,
    getPublicTeamCalendarEvents as legacyGetPublicTeamCalendarEvents,
    getRsvpBreakdownByPlayer as legacyGetRsvpBreakdownByPlayer,
    getRsvpSummaries as legacyGetRsvpSummaries,
    getMyRsvps as legacyGetMyRsvps,
    getRsvps as legacyGetRsvps,
    getTeam as legacyGetTeam,
    getTeams as legacyGetTeams,
    postChatMessage as legacyPostChatMessage,
    postSharedGameCancellationNotification as legacyPostSharedGameCancellationNotification,
    releaseAssignmentClaim as legacyReleaseAssignmentClaim,
    requestRideSpot as legacyRequestRideSpot,
    respondToOfficiatingAssignment as legacyRespondToOfficiatingAssignment,
    submitRsvp as legacySubmitRsvp,
    submitRsvpForPlayer as legacySubmitRsvpForPlayer,
    updateEvent as legacyUpdateEvent,
    updateGame as legacyUpdateGame,
    updateOccurrence as legacyUpdateOccurrence,
    updatePracticeAttendance as legacyUpdatePracticeAttendance,
    updatePracticeSession as legacyUpdatePracticeSession,
    updateRideRequestStatus as legacyUpdateRideRequestStatus,
    updateSeries as legacyUpdateSeries,
    updateTeam as legacyUpdateTeam,
    upsertPracticeSessionForEvent as legacyUpsertPracticeSessionForEvent,
    upsertPracticePacketCompletion as legacyUpsertPracticePacketCompletion,
    listRideOffersForEvent as legacyListRideOffersForEvent
} from '@legacy/db.js';
import {
    collection as legacyFirebaseCollection,
    collectionGroup as legacyFirebaseCollectionGroup,
    db as legacyFirebaseDb,
    doc as legacyFirebaseDoc,
    deleteField as legacyFirebaseDeleteField,
    getDoc as legacyFirebaseGetDoc,
    getFirebaseWriteTransport,
    getDocs as legacyFirebaseGetDocs,
    functions as legacyFirebaseFunctions,
    httpsCallable as legacyFirebaseHttpsCallable,
    increment as legacyFirebaseIncrement,
    limit as legacyFirebaseLimit,
    orderBy as legacyFirebaseOrderBy,
    query as legacyFirebaseQuery,
    runTransaction as legacyFirebaseRunTransaction,
    serverTimestamp as legacyFirebaseServerTimestamp,
    Timestamp as legacyFirebaseTimestamp,
    where as legacyFirebaseWhere
} from '@legacy/firebase.js';

import { getApp } from '@legacy/vendor/firebase-app.js';
import { documentId, endBefore, getCountFromServer, getDocFromServer, getDocsFromServer, getFirestore, queryEqual, refEqual, waitForPendingWrites } from '@legacy/vendor/firebase-firestore.js';

import * as packet from '@legacy/parent-packet-completion.js';

type PacketRead = Promise<Record<string, unknown> | null>;
export const validPacketId = packet.validPacketId as (id: unknown) => boolean;
export const getConfirmedPacketProfile = packet.getConfirmedPacketProfile as (uid: string) => PacketRead;
export const getParentPracticePacketCompletion = packet.getParentPracticePacketCompletion as (
    teamId: string, sessionId: string, uid: string, childId: string
) => PacketRead;

export const db = legacyFirebaseDb;
export const doc = legacyFirebaseDoc;
export const collection = legacyFirebaseCollection;
export const collectionGroup = legacyFirebaseCollectionGroup;
export const getDoc = legacyFirebaseGetDoc;
export const getDocs = legacyFirebaseGetDocs;
export const query = legacyFirebaseQuery;
export const runTransaction = legacyFirebaseRunTransaction;
export const where = legacyFirebaseWhere;
export const increment = legacyFirebaseIncrement;
export const serverTimestamp = legacyFirebaseServerTimestamp;
export const deleteField = legacyFirebaseDeleteField;
export const Timestamp = legacyFirebaseTimestamp;

type TrackerSnapshot = import('firebase/firestore').DocumentSnapshot;
type TrackerQuerySnapshot = import('firebase/firestore').QuerySnapshot;
function trackerClean(metadata: import('firebase/firestore').SnapshotMetadata | undefined) {
    return metadata?.fromCache === false && metadata?.hasPendingWrites === false;
}

function verifiedTrackerRow(snapshot: TrackerSnapshot, path: string) {
    const id = path.slice(path.lastIndexOf('/') + 1);
    if (!trackerClean(snapshot?.metadata) || snapshot.ref?.firestore !== db ||
        snapshot.ref?.path !== path || snapshot.ref.id !== id || snapshot.id !== id || !snapshot.exists()) {
        throw Error('Unverified tracker document');
    }
    return { path, id, data: snapshot.data() as unknown };
}

export function waitForTrackerWrites(): Promise<void> {
    return waitForPendingWrites(db);
}

export async function readTrackerDocument(path: string) {
    return verifiedTrackerRow(await getDocFromServer(doc(db, path)), path);
}

function trackerCollectionQuery(path: string, limit: number, before?: string) {
    return query(collection(db, path), legacyFirebaseOrderBy(documentId(), 'asc'),
        ...(before === undefined ? [] : [endBefore(before)]), legacyFirebaseLimit(limit));
}

async function readTrackerQuery(path: string, limit: number, source: ReturnType<typeof query>) {
    const snapshot: TrackerQuerySnapshot = await getDocsFromServer(source);
    if (!trackerClean(snapshot?.metadata) || !Array.isArray(snapshot.docs) || snapshot.docs.length > limit ||
        snapshot.size !== snapshot.docs.length || snapshot.empty !== (snapshot.size === 0)) {
        throw Error('Unverified tracker query');
    }
    return { snapshot, rows: Array.from(snapshot.docs, row => verifiedTrackerRow(row, path + '/' + row.id)) };
}

export function isDefaultPracticeBinding(app: unknown, firestore: unknown) {
    return app === getApp() && firestore === db && db.app === app && getFirestore(app) === db;
}

type ServerStep = <T>(start: () => Promise<T>, requireSdk: true) => Promise<T>;

// Keep server reads and aggregate I/O distinguishable from invalid evidence.
export class CheckedPracticeSdkFailure extends Error {
    constructor(readonly cause: unknown) { super('Practice SDK read failed'); }
}

function rejectedPracticeRead(cause: unknown): never {
    throw new CheckedPracticeSdkFailure(cause);
}

export async function readCheckedPracticeQuery(path: string, match: { eventId: string } | { id: string } | null, cap: number,
    step: ServerStep, validate: (row: { path: string; id: string; data: unknown }) => void) {
    const source = query(collection(db, path), ...(match === null ? [] : 'eventId' in match
        ? [where('eventId', '==', match.eventId), legacyFirebaseLimit(1)]
        : [where(documentId(), '==', match.id)]));
    const { snapshot, rows } = await step(() => readTrackerQuery(path, cap, source).catch(error => {
        // Validation errors have no SDK status code and must never restart on REST.
        if (typeof error?.code === 'string') rejectedPracticeRead(error);
        throw error;
    }), true);
    const docs = snapshot.docs;
    if (source.firestore !== db || snapshot.query.firestore !== db || !queryEqual(snapshot.query, source) ||
        rows.some((row, i) => !Object.prototype.hasOwnProperty.call(docs, i) ||
            docs[i].exists() !== true || !refEqual(docs[i].ref, doc(db, row.path)))) {
        throw Error('Unverified practice query');
    }
    rows.forEach(validate);
    // Snapshot metadata alone does not reveal a pending delete that removes a row.
    // Compare with the same server query, without waiting for unrelated writes.
    const count = await step<import('firebase/firestore').AggregateQuerySnapshot<{ count: import('firebase/firestore').AggregateField<number> }>>(
        () => getCountFromServer(source).catch(rejectedPracticeRead), true);
    const size = count.data().count;
    if (count.query.firestore !== db || !queryEqual(count.query, source) || !Number.isSafeInteger(size) || size !== rows.length) {
        throw Error('Unverified practice count');
    }
}

export async function readCheckedPracticeDocument(path: string, step: ServerStep) {
    const ref = doc(db, path);
    const snapshot: TrackerSnapshot = await step(() => getDocFromServer(ref).catch(rejectedPracticeRead), true);
    const exists = snapshot.exists();
    if (!trackerClean(snapshot.metadata) || snapshot.ref.firestore !== db || !refEqual(snapshot.ref, ref) ||
        snapshot.ref.path !== path || snapshot.id !== ref.id || (exists !== true && exists !== false)) {
        throw Error('Unverified practice document');
    }
    return exists ? verifiedTrackerRow(snapshot, path) : null;
}

export async function readTrackerRows(path: string, limit: number) {
    return (await readTrackerQuery(path, limit, trackerCollectionQuery(path, limit))).rows;
}

export async function readTrackerNameWindow(path: string, limit: number) {
    const collectionRef = collection(db, path);
    const order = legacyFirebaseOrderBy('name');
    const tie = legacyFirebaseOrderBy(documentId());
    const bound = legacyFirebaseLimit(limit);
    const source = query(collectionRef, order, tie, bound);
    const { snapshot, rows } = await readTrackerQuery(path, limit, source);
    const last = rows.length === limit ? snapshot.docs[limit - 1] : undefined;
    return {
        rows,
        async count() {
            const count = await getCountFromServer(last ? query(collectionRef, order, tie, endBefore(last), bound) : source);
            return count.data().count as unknown;
        }
    };
}

export async function countTrackerRows(path: string, limit: number, before?: string) {
    const snapshot = await getCountFromServer(trackerCollectionQuery(path, limit, before));
    return snapshot.data().count as unknown;
}

export type FinalRecapPatch = { summary: string; summaryUpdatedAt: Date; summaryUpdatedBy: string };
type WriteRef = { path: string; id: string; firestore: unknown; converter: unknown };
type WriteApp = { name: string; options: { projectId?: string } };
type WriteOwner = Readonly<{
    db: { app: WriteApp };
    auth: { app: WriteApp; currentUser: { uid: string; email: string | null; emailVerified: boolean } | null };
    doc(db: WriteOwner['db'], ...path: string[]): WriteRef;
    updateDoc(ref: WriteRef, patch: FinalRecapPatch): Promise<void>;
    Timestamp: typeof import('firebase/firestore').Timestamp;
}>;

export function getFinalRecapWriteOwner() {
    const owner = getFirebaseWriteTransport() as WriteOwner | undefined;
    if (owner?.db === legacyFirebaseDb && owner?.auth?.app === owner?.db?.app &&
        owner?.db?.app?.name === '[DEFAULT]' && owner.db.app.options?.projectId === nativeFirebaseConfig.projectId &&
        typeof owner.doc === 'function' && typeof owner.updateDoc === 'function' &&
        typeof owner.Timestamp === 'function' && typeof owner.Timestamp.fromDate === 'function') return owner;
}

export function dispatchFinalRecap(owner: WriteOwner, teamId: string, gameId: string, patch: FinalRecapPatch, guard: () => void) {
    const ref = owner.doc(owner.db, 'teams', teamId, 'games', gameId);
    if (ref.firestore !== owner.db || ref.converter !== null || ref.id !== gameId ||
        ref.path !== `teams/${teamId}/games/${gameId}`) throw Error('Invalid recap reference');
    const { summary, summaryUpdatedAt, summaryUpdatedBy } = patch;
    guard();
    return owner.updateDoc(ref, { summary, summaryUpdatedAt, summaryUpdatedBy });
}

export async function getAssignmentClaims(teamId: string, gameId: string) {
    return await Promise.resolve(legacyGetAssignmentClaims(teamId, gameId));
}

export async function claimOpenOfficiatingSlot(teamId: string, gameId: string, slotId: string, user: unknown) {
    return await Promise.resolve(legacyClaimOpenOfficiatingSlot(teamId, gameId, slotId, user));
}

export async function getGame(teamId: string, gameId: string) {
    return await Promise.resolve(legacyGetGame(teamId, gameId));
}

export type GamesQueryOptions = {
    requireCompleteSharedGames?: boolean;
    startDate?: Date | null;
    endDate?: Date | null;
    tournamentGroup?: { poolName: string; divisionName: string } | null;
    tournamentGroups?: Array<{ poolName: string; divisionName: string }> | null;
};

export async function getGames(teamId: string, options: GamesQueryOptions = {}) {
    if (options.requireCompleteSharedGames) await waitForPendingWrites(legacyFirebaseDb);
    return await Promise.resolve(legacyGetGames(teamId, options));
}

export async function getConfigs(teamId: string, options?: { limit?: number }) {
    return await Promise.resolve(options === undefined ? legacyGetConfigs(teamId) : legacyGetConfigs(teamId, options));
}

export async function getPracticePacketCompletions(teamId: string, sessionId: string) {
    return await Promise.resolve(legacyGetPracticePacketCompletions(teamId, sessionId));
}

export async function getPracticeSession(teamId: string, sessionId: string) {
    return await Promise.resolve(legacyGetPracticeSession(teamId, sessionId));
}

export async function getPracticeSessionByEvent(teamId: string, eventId: string) {
    return await Promise.resolve(legacyGetPracticeSessionByEvent(teamId, eventId));
}

export type PracticeSessionsQueryOptions = { startDate?: Date | null; endDate?: Date | null };

export async function getPracticeSessions(teamId: string, options: PracticeSessionsQueryOptions = {}) {
    return await Promise.resolve(legacyGetPracticeSessions(teamId, options));
}

// The chooser needs the full practice inventory and must not interpret a
// cache-only or optimistic snapshot as an authorized empty schedule.
export async function getCurrentPracticeSessions(teamId: string) {
    const ref = legacyFirebaseCollection(legacyFirebaseDb, `teams/${teamId}/practiceSessions`);
    const snapshot = await legacyFirebaseGetDocs(legacyFirebaseQuery(ref, legacyFirebaseOrderBy('date', 'desc')));
    if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        throw new Error('The practice schedule could not be verified.');
    }
    return snapshot.docs.map((row: { id: string; data: () => Record<string, unknown> }) => ({ id: row.id, ...row.data() }));
}

export async function getPublicTeamCalendarEvents(
    teamId: string,
    options: { startDate?: Date | null; endDate?: Date | null } = {}
) {
    return await Promise.resolve(legacyGetPublicTeamCalendarEvents(teamId, options));
}

export async function updatePracticeSession(teamId: string, sessionId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdatePracticeSession(teamId, sessionId, payload));
}

export async function upsertPracticeSessionForEvent(teamId: string, eventId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpsertPracticeSessionForEvent(teamId, eventId, payload));
}

export async function getPlayers(teamId: string, options?: { includeInactive?: boolean }) {
    return await Promise.resolve(options === undefined ? legacyGetPlayers(teamId) : legacyGetPlayers(teamId, options));
}

export async function getRsvps(teamId: string, gameId: string) {
    return await Promise.resolve(legacyGetRsvps(teamId, gameId));
}

export async function getMyRsvps(teamId: string, gameId: string, userId: string, playerIds: string[] = []) {
    return await Promise.resolve(legacyGetMyRsvps(teamId, gameId, userId, playerIds));
}


export async function getRsvpBreakdownByPlayer(teamId: string, gameId: string) {
    return await Promise.resolve(legacyGetRsvpBreakdownByPlayer(teamId, gameId));
}

export async function getRsvpSummaries(teamId: string, gameIds: string[]) {
    return await Promise.resolve(legacyGetRsvpSummaries(teamId, gameIds));
}

export async function getTeam(teamId: string, options?: { includeInactive?: boolean }) {
    return await Promise.resolve(options === undefined ? legacyGetTeam(teamId) : legacyGetTeam(teamId, options));
}

export function sameScoringApp(app: { name: string }) {
    return app?.name === '[DEFAULT]' && app === db.app && app === legacyFirebaseFunctions.app;
}

export function readScoringSnapshot(path: string): Promise<TrackerSnapshot> {
    return getDocFromServer(doc(db, path));
}

export async function getGameScoringPlayers(teamId: string, gameId: string): Promise<unknown> {
    const call = legacyFirebaseHttpsCallable(legacyFirebaseFunctions, 'getGameScoringPlayers');
    return (await call({ teamId, gameId }))?.data;
}

export async function getDelegatedTeamContext(teamId: string, gameId?: string | null, strict = false) {
    const callable = legacyFirebaseHttpsCallable(legacyFirebaseFunctions, 'getDelegatedTeamContext');
    const response = await callable({
        teamId,
        ...(gameId ? { gameId } : {})
    });
    const data = response?.data as Record<string, unknown> | undefined;
    const item = data?.item;
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        (strict && (!data || typeof data !== 'object' || Array.isArray(data) || Reflect.ownKeys(data).length !== 1 || !Object.prototype.hasOwnProperty.call(data, 'item')))) {
        throw Object.assign(new Error('Delegated team context response is invalid.'), { code: 'invalid-context' });
    }
    return item as Record<string, unknown>;
}

export async function getTeams(options?: { includePrivate?: boolean }) {
    return await Promise.resolve(options === undefined ? legacyGetTeams() : legacyGetTeams(options));
}

export type StaffTeamsQuery = {
    userId: string;
    email?: string | null;
    coachTeamIds?: string[];
};

export type StaffTeamsResult = {
    teams: Record<string, unknown>[];
    isPartial: boolean;
};

export type OfficialLinkedTeamsResult = {
    teamIds: string[];
    isPartial: boolean;
};

export async function getStaffTeams(_query: StaffTeamsQuery): Promise<StaffTeamsResult> {
    const callable = legacyFirebaseHttpsCallable(legacyFirebaseFunctions, 'listManagedTeams');
    const response = await callable({});
    const items = (response as any)?.data?.items;
    if (!Array.isArray(items)) throw new Error('Managed teams response is invalid.');
    return {
        teams: items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item))),
        isPartial: (response as any)?.data?.isPartial === true
    };
}

export async function getOfficialLinkedTeamIds(): Promise<OfficialLinkedTeamsResult> {
    const callable = legacyFirebaseHttpsCallable(legacyFirebaseFunctions, 'listOfficialLinkedTeamIds');
    const response = await callable({});
    const data = (response as any)?.data;
    if (!data || data.isPartial !== false || !Array.isArray(data.teamIds)) {
        throw new Error('Official team discovery response is invalid.');
    }
    const teamIds = data.teamIds.map((value: unknown) => typeof value === 'string' ? value.trim() : '');
    if (teamIds.some((teamId: string) => !teamId || teamId.length > 128 || teamId.includes('/'))) {
        throw new Error('Official team discovery response is invalid.');
    }
    return {
        teamIds: [...new Set<string>(teamIds)].sort(),
        isPartial: false
    };
}

export class LegacyTournamentGameAdapterValidationError extends Error {
    readonly code = 'legacy-tournament-game-adapter-validation-error';
    readonly field: string;

    constructor(field: string, message: string) {
        super(message);
        this.name = 'LegacyTournamentGameAdapterValidationError';
        this.field = field;
    }
}

function isPlainLegacyScheduleRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function requireLegacyTournamentText(value: unknown, field: string) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new LegacyTournamentGameAdapterValidationError(field, `Tournament adapter requires ${field}.`);
    }
}

function requireLegacyTournamentDate(value: unknown, field: string) {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        throw new LegacyTournamentGameAdapterValidationError(field, `Tournament adapter requires a valid ${field}.`);
    }
}

function validateLegacyTournamentGamePayload(payload: unknown) {
    if (!isPlainLegacyScheduleRecord(payload)) {
        throw new LegacyTournamentGameAdapterValidationError('payload', 'Tournament adapter requires a legacy game payload.');
    }
    if (payload.type !== 'game') {
        throw new LegacyTournamentGameAdapterValidationError('type', 'Tournament adapter requires a game payload.');
    }
    requireLegacyTournamentText(payload.opponent, 'opponent');
    requireLegacyTournamentDate(payload.date, 'date');
    if (payload.end !== null && payload.end !== undefined) {
        requireLegacyTournamentDate(payload.end, 'end');
        if ((payload.end as Date).getTime() <= (payload.date as Date).getTime()) {
            throw new LegacyTournamentGameAdapterValidationError('end', 'Tournament adapter requires end to be after date.');
        }
    }
    if (payload.arrivalTime !== null && payload.arrivalTime !== undefined) {
        requireLegacyTournamentDate(payload.arrivalTime, 'arrivalTime');
    }
}

function validateLegacyTournamentMetadata(tournament: unknown) {
    if (!isPlainLegacyScheduleRecord(tournament)) {
        throw new LegacyTournamentGameAdapterValidationError('tournament', 'Tournament adapter requires tournament metadata.');
    }
    requireLegacyTournamentText(tournament.divisionName, 'tournament.divisionName');
    requireLegacyTournamentText(tournament.bracketName, 'tournament.bracketName');
    requireLegacyTournamentText(tournament.roundName, 'tournament.roundName');
    if (tournament.poolName !== null && tournament.poolName !== undefined && (typeof tournament.poolName !== 'string' || !tournament.poolName.trim())) {
        throw new LegacyTournamentGameAdapterValidationError('tournament.poolName', 'Tournament adapter requires tournament.poolName to be a non-empty string when provided.');
    }
}

export function buildLegacyTournamentGameDocument(payload: Record<string, unknown>, tournament: Record<string, unknown>) {
    validateLegacyTournamentGamePayload(payload);
    validateLegacyTournamentMetadata(tournament);

    return {
        ...payload,
        competitionType: 'tournament',
        tournament: {
            ...tournament
        }
    };
}

export function buildSingleLegacyTournamentGameDocument(games: Array<Record<string, unknown> | null | undefined>, tournament: Record<string, unknown>) {
    if (!Array.isArray(games)) {
        throw new LegacyTournamentGameAdapterValidationError('games', 'Tournament adapter requires a single completed tournament game.');
    }
    if (games.length !== 1) {
        throw new LegacyTournamentGameAdapterValidationError('games', 'Tournament adapter only supports a single completed tournament game.');
    }
    if (!isPlainLegacyScheduleRecord(games[0])) {
        throw new LegacyTournamentGameAdapterValidationError('games[0]', 'Tournament adapter requires a complete tournament game payload.');
    }
    return buildLegacyTournamentGameDocument(games[0], tournament);
}

export function buildLegacyTournamentGameDocuments(games: Array<Record<string, unknown> | null | undefined>, tournament: Record<string, unknown>) {
    if (!Array.isArray(games)) {
        throw new LegacyTournamentGameAdapterValidationError('games', 'Tournament adapter requires tournament game payloads.');
    }
    validateLegacyTournamentMetadata(tournament);
    games.forEach((game, index) => {
        if (!isPlainLegacyScheduleRecord(game)) {
            throw new LegacyTournamentGameAdapterValidationError(`games[${index}]`, 'Tournament adapter requires complete tournament game payloads.');
        }
        validateLegacyTournamentGamePayload(game);
    });
    return games
        .map((game) => buildLegacyTournamentGameDocument(game as Record<string, unknown>, tournament));
}

export async function addGame(teamId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyAddGame(teamId, payload));
}

export async function addPractice(teamId: string, payload: Record<string, unknown>) {
    // Legacy addPractice replaces null scores with 0-0. The app already builds a complete practice.
    return legacyAddEvent(teamId, { ...payload, type: 'practice' });
}

export async function createRideOffer(teamId: string, gameId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyCreateRideOffer(teamId, gameId, payload));
}

export async function claimAssignmentSlot(teamId: string, gameId: string, role: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyClaimAssignmentSlot(teamId, gameId, role, payload));
}

export async function respondToOfficiatingAssignment(teamId: string, gameId: string, slotId: string, response: string) {
    return await Promise.resolve(legacyRespondToOfficiatingAssignment(teamId, gameId, slotId, response));
}

export async function requestRideSpot(teamId: string, gameId: string, offerId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyRequestRideSpot(teamId, gameId, offerId, payload));
}

export async function listRideOffersForEvent(teamId: string, gameId: string, options?: {
    assertCurrent?: () => void;
    fallbackGameIds?: string[];
    requesterUserId?: string;
    childIds?: string[];
    canManageTeamRequests?: boolean;
}) {
    return await Promise.resolve(options === undefined ? legacyListRideOffersForEvent(teamId, gameId) : legacyListRideOffersForEvent(teamId, gameId, options));
}

export async function updateRideRequestStatus(teamId: string, gameId: string, offerId: string, requestId: string, status: string) {
    return await Promise.resolve(legacyUpdateRideRequestStatus(teamId, gameId, offerId, requestId, status));
}

export async function closeRideOffer(teamId: string, gameId: string, offerId: string, status?: string) {
    return await Promise.resolve(status === undefined
        ? (legacyCloseRideOffer as any)(teamId, gameId, offerId)
        : (legacyCloseRideOffer as any)(teamId, gameId, offerId, status));
}

export async function cancelRideRequest(teamId: string, gameId: string, offerId: string, requestId: string) {
    return await Promise.resolve(legacyCancelRideRequest(teamId, gameId, offerId, requestId));
}

export async function releaseAssignmentClaim(teamId: string, gameId: string, role: string, _userId?: string) {
    return await Promise.resolve(legacyReleaseAssignmentClaim(teamId, gameId, role));
}

export async function submitRsvpForPlayer(teamId: string, gameId: string, userId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacySubmitRsvpForPlayer(teamId, gameId, userId, payload));
}

export async function submitRsvp(teamId: string, gameId: string, userId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacySubmitRsvp(teamId, gameId, userId, payload));
}

export async function broadcastLiveEvent(teamId: string, gameId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyBroadcastLiveEvent(teamId, gameId, payload));
}

export async function getLiveEvents(teamId: string, gameId: string, options: { fullHistory?: boolean; maxEvents?: number } = {}) {
    // Foul totals and undo history cannot be reconstructed from a recent-feed window.
    if (options.fullHistory) return await Promise.resolve(legacyGetLiveEvents(teamId, gameId));
    const game = await Promise.resolve(legacyGetGame(teamId, gameId));
    const status = [game?.status, game?.liveStatus]
        .map((value) => String(value || '').trim().toLowerCase());
    const isCompletedGame = status.some((value) => value === 'completed' || value === 'final');
    if (isCompletedGame) return await Promise.resolve(legacyGetLiveEvents(teamId, gameId));

    const eventsRef = legacyFirebaseCollection(
        legacyFirebaseDb,
        `teams/${teamId}/games/${gameId}/liveEvents`
    );
    const eventsQuery = legacyFirebaseQuery(
        eventsRef,
        legacyFirebaseOrderBy('createdAt', 'desc'),
        legacyFirebaseLimit(options.maxEvents ?? 20)
    );
    const snapshot = await legacyFirebaseGetDocs(eventsQuery);
    return snapshot.docs
        .map((eventDoc: any) => ({ id: eventDoc.id, ...eventDoc.data() }))
        .reverse();
}

export async function updateGame(teamId: string, gameId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdateGame(teamId, gameId, payload));
}

export async function updatePracticeAttendance(teamId: string, sessionId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdatePracticeAttendance(teamId, sessionId, payload));
}

export async function updateTeam(teamId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdateTeam(teamId, payload));
}

export async function upsertPracticePacketCompletion(teamId: string, sessionId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpsertPracticePacketCompletion(teamId, sessionId, payload));
}

export async function postChatMessage(teamId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyPostChatMessage(teamId, payload));
}

export async function postSharedGameCancellationNotification(payload: Record<string, unknown>) {
    return await Promise.resolve(legacyPostSharedGameCancellationNotification(payload));
}

export async function cancelOccurrence(teamId: string, masterId: string, instanceDate: string, payload?: Record<string, unknown>) {
    return await Promise.resolve(payload === undefined
        ? legacyCancelOccurrence(teamId, masterId, instanceDate)
        : legacyCancelOccurrence(teamId, masterId, instanceDate, payload));
}

export async function deleteGame(teamId: string, gameId: string) {
    return await Promise.resolve(legacyDeleteGame(teamId, gameId));
}

export async function deleteEvent(teamId: string, eventId: string) {
    return await Promise.resolve(legacyDeleteEvent(teamId, eventId));
}

export async function deleteSeries(teamId: string, masterId: string) {
    return await Promise.resolve(legacyDeleteSeries(teamId, masterId));
}

export async function updateEvent(teamId: string, eventId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdateEvent(teamId, eventId, payload));
}

export async function updateOccurrence(teamId: string, masterId: string, instanceDate: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdateOccurrence(teamId, masterId, instanceDate, payload));
}

export async function clearOccurrenceOverride(teamId: string, masterId: string, instanceDate: string) {
    return await Promise.resolve(legacyClearOccurrenceOverride(teamId, masterId, instanceDate));
}

export async function updateSeries(teamId: string, masterId: string, payload: Record<string, unknown>) {
    return await Promise.resolve(legacyUpdateSeries(teamId, masterId, payload));
}
