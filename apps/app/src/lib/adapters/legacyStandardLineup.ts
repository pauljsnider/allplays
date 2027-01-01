import { getLiveStatsEpoch as epoch } from '@legacy/live-aggregate-stats.js';
import { getPeriodsForFormation as periods } from '@legacy/game-day-periods.js';
import { restoreLiveLineup as restore } from '@legacy/live-tracker-lineup.js';
import { setPlayerFieldStatus as setStatus, getPlayerFieldElapsedMs as elapsed } from '@legacy/live-tracker-field-status.js';
import { isPlayingTimeExcluded as excluded } from '@legacy/playing-time-visibility.js';
import { hasScorekeepingTeamAccess as scorekeeping } from '@legacy/team-access.js';
import { isTeamActive as active } from '@legacy/team-visibility.js';

type Raw = Record<string, unknown>;
export type LineupPartition = { onCourt: string[]; bench: string[] };
type FieldState = Record<string, { status: 'bench' | 'onField'; elapsedMs: number; lastStartedAt: number | null }>;

export const restoreLineup = restore as (input: { liveLineup: Partial<LineupPartition>; roster: { id: string }[] }) => LineupPartition;
export const setFieldStatus = setStatus as (state: FieldState, id: string, status: 'bench' | 'onField', ms: number) => void;
export const fieldElapsed = elapsed as (state: FieldState, id: string, ms: number) => number;
export const getLiveStatsEpoch = epoch as (game: Raw) => string;
export const getPeriodsForFormation = periods as (formation: unknown) => string[];
export const isPlayingTimeExcluded = excluded as (input: { team: Raw; game: Raw }) => boolean;
export const hasScorekeepingTeamAccess = scorekeeping as (user: Raw, team: Raw, game: Raw) => boolean;
export const isTeamActive = active as (team: Raw) => boolean;
