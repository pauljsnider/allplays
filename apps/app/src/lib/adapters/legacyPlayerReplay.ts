import { playerActions as loadActions, playerHighlightPreviews, sharePlayerClip as shareClip } from '@legacy/player-replay.js';

export function playerActions(input: {
  teamId: string;
  game: Record<string, unknown>;
  team: unknown;
  configs: unknown[];
  playerId: string;
  finalized: Record<string, unknown>[];
}): Promise<Record<string, unknown>[]> {
  const database = {
    async getLiveEvents(teamId: string, gameId: string) {
      const { getLiveEvents } = await import('@legacy/db.js');
      return getLiveEvents(teamId, gameId);
    }
  };
  return loadActions({ ...input, href: 'https://allplays.ai/' }, { database });
}

export function sharePlayerClip(url: string): Promise<string> {
  return shareClip(url);
}

export type HighlightPreview = {
  key: string;
  play: string;
  share: string;
  poster?: string;
  role: string;
  gameLabel: string;
  gameDate: string;
  clock: string;
};

export function getHighlightPreviews(games: unknown[]): Promise<HighlightPreview[]> {
  return playerHighlightPreviews(games);
}
