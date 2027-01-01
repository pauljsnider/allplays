import { hasScorekeepingTeamAccess } from '@legacy/team-access.js';
import { isLegacyTrackingEngine } from '@legacy/tracking-engine.js';
import { resolveLiveSport } from '@legacy/live-sport-config.js';
import { isVolleyballSport } from '@legacy/live-scorekeeping-volleyball.js';
import { getLiveScoreBlockReason } from '../liveScoreEligibility';
import type { AuthUser } from '../types';

type Data = Record<string, unknown>;
type Session = Readonly<{ uid: string; emailVerified: boolean; email: string | null }>;
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

// The scoring helper also permits delegated roles and normalizes more whitespace
// than the rules. Both checks are required; only token facts may grant email access.
export function canManageLegacyLivePlays({ uid, email, emailVerified }: Session, user: Data, team: Data, game: Data) {
  const tokenEmail = emailVerified && email ? email : '';
  const isAdmin = user.isAdmin === true;
  if (!hasScorekeepingTeamAccess({ uid, email: tokenEmail, isAdmin }, team, game, null)) return false;
  if (team.ownerId === uid || isAdmin) return true;
  if (!tokenEmail) return false;
  const lower = tokenEmail.toLowerCase();
  const aliases = ['ownerEmail', 'ownerEmailLower'].map((key) => (own(team, key) ? team[key] : ''));
  return (
    ((!own(team, 'ownerId') || team.ownerId === '') &&
      aliases.some((alias) => alias !== '') &&
      aliases.every((alias) => typeof alias === 'string' && (!alias || alias.toLowerCase() === lower))) ||
    (Array.isArray(team.adminEmails) &&
      [tokenEmail, lower].some((e) =>
        ['', ' '].some((left) => ['', ' '].some((right) => (team.adminEmails as unknown[]).includes(left + e + right)))
      ))
  );
}

const shares = [
  'sharedGameId',
  'sharedGamePath',
  '_sharedGamePath',
  'sharedScheduleId',
  'sharedScheduleSourceTeamId',
  'sharedScheduleOpponentTeamId',
  'sharedScheduleOpponentGameId'
];
const closed = ['cancelled', 'canceled', 'deleted', 'final', 'completed'];

export function isLegacyLivePlaysGame(game: Data, gameId: string) {
  return (
    (!own(game, 'type') || game.type === 'game') &&
      !/^(ics-|shared_|sharedh_|shared::)|__\d{4}-\d\d-\d\d$/.test(gameId) &&
      game.isDbGame !== false &&
      game.sourceType !== 'calendar' &&
      game.sourceType !== 'practice-session' &&
      !['isPublicProjection', 'isSharedGame', 'hasReplayShareMarker', 'badgeScoreControl', 'isCancelled', 'deleted', 'isDeleted'].some(
        (flag) => game[flag] === true
      ) &&
      shares.every((key) => game[key] == null || game[key] === '') &&
      isLegacyTrackingEngine(game.trackingEngine) &&
      ![game.status, game.liveStatus].some((s) => typeof s === 'string' && closed.includes(s.trim().toLowerCase()))
  );
}

export function livePlaysCandidateHints(
  user: AuthUser | null, team: Record<string, unknown>,
  game: { id: string; livePlaysSportHint?: string; livePlaysBlocked?: boolean; status?: string | null; liveStatus?: string | null }, date: Date
) {
  return {
    livePlaysSportHint: game.livePlaysSportHint || (team.sport ? String(team.sport) : undefined),
    livePlaysManagerHint: !!user && Number.isFinite(date.getTime()) &&
      !game.livePlaysBlocked && isLegacyLivePlaysGame(game, game.id) && !getLiveScoreBlockReason({ ...game, date }, Date.now()) &&
      canManageLegacyLivePlays({ uid: user.uid, email: user.email, emailVerified: user.emailVerified === true },
        { isAdmin: user.isAdmin }, team, game)
  };
}

export function isLivePlaysCandidate(sportHint: string | undefined, config: { baseType?: string | null }) {
  return isVolleyballSport(resolveLiveSport({ game: { sport: sportHint }, config }));
}
