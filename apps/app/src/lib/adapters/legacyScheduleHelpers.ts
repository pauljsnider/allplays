import { parsePacketCalendar } from '@legacy/packet-calendar.js';
import { awaitScheduleRead, type ScheduleReadGuard } from '../scheduleReadGuard';
import { sendPublicRsvpReminderEmails as legacySendPublicRsvpReminderEmails } from '@legacy/schedule-notifications.js';
import { normalizeOfficialLinkEmail as legacyNormalizeOfficialLinkEmail, normalizeOfficialLinkPhone as legacyNormalizeOfficialLinkPhone } from '@legacy/admin-user-official-links.js';
import { getAssignedOfficiatingSlots as legacyGetAssignedOfficiatingSlots, getOpenOfficiatingSlots as legacyGetOpenOfficiatingSlots } from '@legacy/officiating-utils.js';
import {
    expandRecurrence as legacyExpandRecurrence,
    extractOpponent as legacyExtractOpponent,
    fetchAndParseCalendar as legacyFetchAndParseCalendar,
    fetchPacketCalendar,
    generateSeriesId as legacyGenerateSeriesId,
    getCalendarEventTrackingId as legacyGetCalendarEventTrackingId,
    isPracticeEvent as legacyIsPracticeEvent,
    isTrackedCalendarEvent as legacyIsTrackedCalendarEvent
} from '@legacy/utils.js';
import { filterVisiblePracticeSessions as legacyFilterVisiblePracticeSessions } from '@legacy/parent-dashboard-practice-sessions.js';
import { buildPracticePacketCompletionPayload as legacyBuildPracticePacketCompletionPayload } from '@legacy/parent-dashboard-packets.js';
import { resolveMyRsvpByChildForGame as legacyResolveMyRsvpByChildForGame } from '@legacy/parent-dashboard-rsvp.js';
import { buildGameDayRsvpBreakdown as legacyBuildGameDayRsvpBreakdown } from '@legacy/game-day-rsvp-breakdown.js';
import { getPeriodsForFormation as legacyGetPeriodsForFormation } from '@legacy/game-day-periods.js';
import { getEventRideshareSummary as legacyGetEventRideshareSummary } from '@legacy/rideshare-helpers.js';
import { mergeAssignmentsWithClaims as legacyMergeAssignmentsWithClaims } from '@legacy/snack-helpers.js';
import { hasScorekeepingTeamAccess as legacyHasScorekeepingTeamAccess } from '@legacy/team-access.js';
import { isTeamActive as legacyIsTeamActive } from '@legacy/team-visibility.js';
import {
    applyLiveSubstitution as legacyApplyLiveSubstitution,
    getSubstitutionOptions as legacyGetSubstitutionOptions
} from '@legacy/game-day-live-substitutions.js';
import { buildRotationPlanFromGamePlan as legacyBuildRotationPlanFromGamePlan } from '@legacy/game-plan-interop.js';
import { applyPracticeRecurrenceFields as legacyApplyPracticeRecurrenceFields } from '@legacy/edit-schedule-practice-payload.js';

type LegacyRecord = Record<string, unknown>;

type LegacyCalendarEvent = LegacyRecord & {
    uid?: string;
    summary?: string;
    location?: string;
    dtstart?: string | Date;
};

type LegacyPracticeOccurrence = LegacyRecord & {
    masterId?: string;
    instanceDate?: string;
    date: string | Date;
    endDate?: string | Date;
    end?: string | Date;
    location?: string;
    title?: string;
    notes?: string;
};

type LegacyRsvpBreakdownRow = LegacyRecord & {
    playerId?: string;
    playerName?: string;
    response?: string;
};

type LegacyUnmatchedRsvpResponder = LegacyRecord & {
    responderUserId?: string | null;
    responderName?: string;
    response?: string;
    respondedAt?: unknown;
};

export type LegacyGameDayRsvpBreakdown = {
    grouped: {
        going: LegacyRsvpBreakdownRow[];
        maybe: LegacyRsvpBreakdownRow[];
        not_going: LegacyRsvpBreakdownRow[];
        not_responded: LegacyRsvpBreakdownRow[];
    };
    unmatchedResponders: LegacyUnmatchedRsvpResponder[];
    counts: Record<string, number>;
};

export type LegacyRotationPlan = Record<string, Record<string, string>>;

export type LegacySubstitutionPlayer = {
    id: string;
    name: string;
    number?: string | null;
};

export type LegacySubstitutionOptions = {
    onField: Record<string, string>;
    onFieldPlayers: LegacySubstitutionPlayer[];
    offFieldPlayers: LegacySubstitutionPlayer[];
};

export type LegacyRotationActualEntry = LegacyRecord & {
    position?: string;
    out?: string;
    outId?: string;
    outPlayerId?: string;
    in?: string;
    inId?: string;
    inPlayerId?: string;
    appliedAt?: string;
};

export type LegacyRotationActual = Record<string, Record<string, LegacyRotationActualEntry[]>>;

export type LegacyLiveSubstitutionResult = {
    position: string;
    outPlayer: LegacySubstitutionPlayer;
    inPlayer: LegacySubstitutionPlayer;
    rotationPlan: LegacyRotationPlan;
    rotationActual: LegacyRotationActual;
} | null;

function normalizeArray<T = unknown>(value: unknown): T[] {
    return Array.isArray(value) ? value as T[] : [];
}

function normalizeRecord<T extends LegacyRecord = LegacyRecord>(value: unknown): T {
    return (value && typeof value === 'object' ? value : {}) as T;
}

function normalizeCalendarEvent(value: unknown): LegacyCalendarEvent {
    return normalizeRecord<LegacyCalendarEvent>(value);
}

function normalizePracticeOccurrence(value: unknown): LegacyPracticeOccurrence | null {
    const record = normalizeRecord(value);
    const date = record.date ?? record.instanceDate;
    if (!(typeof date === 'string' || date instanceof Date)) return null;
    return {
        ...record,
        date
    } as LegacyPracticeOccurrence;
}

function normalizeSubstitutionPlayer(value: unknown): LegacySubstitutionPlayer {
    const record = normalizeRecord(value);
    return {
        id: String(record.id || '').trim(),
        name: String(record.name || '').trim() || 'Player',
        number: record.number == null ? null : String(record.number || '').trim() || null
    };
}

function normalizeRotationPlan(value: unknown): LegacyRotationPlan {
    return Object.entries(normalizeRecord(value)).reduce<LegacyRotationPlan>((acc, [period, slots]) => {
        const normalizedSlots = Object.entries(normalizeRecord(slots)).reduce<Record<string, string>>((slotAcc, [slotId, playerId]) => {
            const safeSlotId = String(slotId || '').trim();
            const safePlayerId = String(playerId || '').trim();
            if (!safeSlotId || !safePlayerId) return slotAcc;
            slotAcc[safeSlotId] = safePlayerId;
            return slotAcc;
        }, {});
        if (Object.keys(normalizedSlots).length > 0) {
            acc[String(period || '').trim()] = normalizedSlots;
        }
        return acc;
    }, {});
}

function normalizeRotationActual(value: unknown): LegacyRotationActual {
    return Object.entries(normalizeRecord(value)).reduce<LegacyRotationActual>((acc, [period, entries]) => {
        const normalizedEntries = Object.entries(normalizeRecord(entries)).reduce<Record<string, LegacyRotationActualEntry[]>>((entryAcc, [entryId, items]) => {
            const safeEntryId = String(entryId || '').trim();
            if (!safeEntryId) return entryAcc;
            entryAcc[safeEntryId] = normalizeArray(items).map((item) => normalizeRecord<LegacyRotationActualEntry>(item));
            return entryAcc;
        }, {});
        if (Object.keys(normalizedEntries).length > 0) {
            acc[String(period || '').trim()] = normalizedEntries;
        }
        return acc;
    }, {});
}

export async function sendPublicRsvpReminderEmails(payload: {
    auth?: unknown;
    teamId?: string;
    gameId?: string;
    eventType?: string;
    eventTitle?: string;
    eventDate?: unknown;
}) {
    return await Promise.resolve(legacySendPublicRsvpReminderEmails(payload));
}

export function normalizeOfficialLinkEmail(value: unknown): string {
    return String(legacyNormalizeOfficialLinkEmail(value) || '').trim().toLowerCase();
}

export function normalizeOfficialLinkPhone(value: unknown): string {
    return String(legacyNormalizeOfficialLinkPhone(value) || '').trim();
}

export function getAssignedOfficiatingSlots(game: unknown, user: unknown): LegacyRecord[] {
    return normalizeArray(legacyGetAssignedOfficiatingSlots(normalizeRecord(game), normalizeRecord(user))) as LegacyRecord[];
}

export function getOpenOfficiatingSlots(game: unknown): LegacyRecord[] {
    return normalizeArray(legacyGetOpenOfficiatingSlots(game)) as LegacyRecord[];
}

export function expandRecurrence(game: unknown): LegacyPracticeOccurrence[] {
    return normalizeArray(legacyExpandRecurrence(game)).map(normalizePracticeOccurrence).filter(Boolean) as LegacyPracticeOccurrence[];
}

export function extractOpponent(summary: unknown, teamName: unknown): string {
    return String(legacyExtractOpponent(summary, teamName) || '').trim();
}

export async function fetchAndParseCalendar(url: string, options?: { forceRefresh?: boolean; guard?: ScheduleReadGuard }): Promise<LegacyCalendarEvent[]> {
    const guard = options?.guard;
    if (guard) {
        return awaitScheduleRead(guard, async () => normalizeArray<LegacyCalendarEvent>(
            await legacyFetchAndParseCalendar(url, {
                ...options,
                guard,
                getHeaders: async (requestUrl: string) => {
                    guard.assertCurrent();
                    const { getGuardedPrimaryAppCheckHeaders } = await import('./legacyFirebaseAppCheck');
                    return getGuardedPrimaryAppCheckHeaders({}, requestUrl, () => guard.assertCurrent());
                }
            }) as LegacyCalendarEvent[]
        ));
    }
    return normalizeArray<LegacyCalendarEvent>(await Promise.resolve(options ? legacyFetchAndParseCalendar(url, options) : legacyFetchAndParseCalendar(url)) as LegacyCalendarEvent[]);
}

export function getCalendarEventTrackingId(event: unknown): string {
    return String(legacyGetCalendarEventTrackingId(event) || '').trim();
}

export function isPracticeEvent(summary: unknown): boolean {
    return legacyIsPracticeEvent(summary);
}

export function isTrackedCalendarEvent(event: unknown, trackedUids: string[]): boolean {
    return legacyIsTrackedCalendarEvent(normalizeCalendarEvent(event), normalizeArray(trackedUids));
}

export function filterVisiblePracticeSessions(sessions: unknown[], games: unknown[]): LegacyRecord[] {
    return normalizeArray(legacyFilterVisiblePracticeSessions(normalizeArray(sessions), normalizeArray(games))) as LegacyRecord[];
}

export function buildPracticePacketCompletionPayload(payload: Record<string, unknown>): LegacyRecord {
    return normalizeRecord(legacyBuildPracticePacketCompletionPayload(payload));
}

export function resolveMyRsvpByChildForGame(events: unknown[], teamId: string, gameId: string, rsvps: unknown[], userId: string): LegacyRecord {
    return normalizeRecord(legacyResolveMyRsvpByChildForGame(normalizeArray(events), teamId, gameId, normalizeArray(rsvps), userId));
}

export function buildGameDayRsvpBreakdown(input: { players: unknown[]; rsvps: unknown[]; fallbackByUser?: Map<string, string[]> }): LegacyGameDayRsvpBreakdown {
    const breakdown = normalizeRecord<LegacyGameDayRsvpBreakdown>(legacyBuildGameDayRsvpBreakdown({
        players: normalizeArray(input.players),
        rsvps: normalizeArray(input.rsvps),
        fallbackByUser: input.fallbackByUser || new Map()
    }));
    return {
        grouped: {
            going: normalizeArray(breakdown.grouped?.going),
            maybe: normalizeArray(breakdown.grouped?.maybe),
            not_going: normalizeArray(breakdown.grouped?.not_going),
            not_responded: normalizeArray(breakdown.grouped?.not_responded)
        },
        unmatchedResponders: normalizeArray(breakdown.unmatchedResponders),
        counts: normalizeRecord<Record<string, number>>(breakdown.counts)
    };
}

export function getPeriodsForFormation(value: unknown): string[] {
    return normalizeArray(legacyGetPeriodsForFormation(value)).map((period) => String(period || '').trim()).filter(Boolean);
}

export function getEventRideshareSummary(offers: unknown[]): LegacyRecord {
    return normalizeRecord(legacyGetEventRideshareSummary(normalizeArray(offers)));
}

export function mergeAssignmentsWithClaims(assignments: unknown[], claims: Record<string, unknown>): LegacyRecord[] {
    return normalizeArray(legacyMergeAssignmentsWithClaims(normalizeArray(assignments), normalizeRecord(claims))) as LegacyRecord[];
}

export function hasScorekeepingTeamAccess(user: unknown, team: unknown, game: unknown, fallback: unknown): boolean {
    return legacyHasScorekeepingTeamAccess(user, team, game, fallback);
}

export function isTeamActive(team: unknown): boolean {
    return legacyIsTeamActive(team);
}

export function buildRotationPlanFromGamePlan(gamePlan: unknown): LegacyRotationPlan {
    return normalizeRotationPlan(legacyBuildRotationPlanFromGamePlan(normalizeRecord(gamePlan)));
}

export function getSubstitutionOptions(input: Record<string, unknown>): LegacySubstitutionOptions {
    const result = normalizeRecord(legacyGetSubstitutionOptions(normalizeRecord(input)));
    return {
        onField: Object.entries(normalizeRecord(result.onField)).reduce<Record<string, string>>((acc, [position, playerId]) => {
            const safePosition = String(position || '').trim();
            const safePlayerId = String(playerId || '').trim();
            if (!safePosition || !safePlayerId) return acc;
            acc[safePosition] = safePlayerId;
            return acc;
        }, {}),
        onFieldPlayers: normalizeArray(result.onFieldPlayers).map(normalizeSubstitutionPlayer).filter((player) => player.id),
        offFieldPlayers: normalizeArray(result.offFieldPlayers).map(normalizeSubstitutionPlayer).filter((player) => player.id)
    };
}

export function applyLiveSubstitution(input: Record<string, unknown>): LegacyLiveSubstitutionResult {
    const result = legacyApplyLiveSubstitution(normalizeRecord(input));
    if (!result || typeof result !== 'object') return null;
    const normalized = normalizeRecord(result);
    return {
        position: String(normalized.position || '').trim() || 'unknown',
        outPlayer: normalizeSubstitutionPlayer(normalized.outPlayer),
        inPlayer: normalizeSubstitutionPlayer(normalized.inPlayer),
        rotationPlan: normalizeRotationPlan(normalized.rotationPlan),
        rotationActual: normalizeRotationActual(normalized.rotationActual)
    };
}

export function generateSeriesId(): string {
    return String(legacyGenerateSeriesId() || '').trim();
}

export function applyPracticeRecurrenceFields(payload: {
    practiceData: Record<string, any>;
    isRecurring?: boolean;
    editingPracticeId?: string | null;
    editingSeriesId?: string | null;
    recurrenceConfig?: Record<string, unknown>;
    startDate?: Date;
    endDate?: Date;
    timeZone?: string;
    Timestamp: { fromDate: (date: Date) => unknown };
    deleteField: () => unknown;
    generateSeriesId?: () => string;
}): Record<string, any> {
    return legacyApplyPracticeRecurrenceFields({
        ...payload,
        generateSeriesId: payload.generateSeriesId || generateSeriesId
    }) as Record<string, any>;
}

type PacketZone = 'UTC' | 'America/Chicago';
type PacketOccurrence = {
    id: string;
    uid: string;
    summary: string;
    dtstart: Date;
    dtend: Date | null;
    recurrenceId: Date | null;
    startZone: PacketZone;
    anchorZone: PacketZone | null;
    isCancelled: boolean;
};

export function importPacketCalendar(url: string, operation: {
    check: () => void;
    step: <T>(start: () => Promise<T>) => Promise<T>;
    signal: AbortSignal;
    headers: (requestUrl: string) => Promise<Record<string, string>>;
}): Promise<PacketOccurrence[]> {
    return fetchPacketCalendar(url, operation, parsePacketCalendar);
}
