import { playerActions as loadActions, sharePlayerClip as shareClip } from '@legacy/player-replay.js';

export function playerActions(input: {
  teamId: string;
  game: Record<string, unknown>;
  team: unknown;
  configs: unknown[];
  playerId: string;
  finalized: Record<string, unknown>[];
}): Promise<Record<string, unknown>[]> {
  return loadActions({ ...input, href: 'https://allplays.ai/' });
}

export function sharePlayerClip(url: string): Promise<string> {
  return shareClip(url);
}
