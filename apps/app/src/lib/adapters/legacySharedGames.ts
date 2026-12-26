/* Typed app boundary for shared-game schedule projection. */
import {
  mergeGamesForTeam as legacyMergeGamesForTeam,
  projectSharedGameForTeam as legacyProjectSharedGameForTeam
} from '@legacy/shared-games.js';

export const projectSharedGameForTeam = legacyProjectSharedGameForTeam as (
  sharedGame: Record<string, unknown>,
  teamId: string
) => Record<string, unknown> | null;

export const mergeGamesForTeam = legacyMergeGamesForTeam as (
  teamGames: Record<string, unknown>[],
  sharedGames: Record<string, unknown>[],
  teamId: string
) => Record<string, unknown>[];
