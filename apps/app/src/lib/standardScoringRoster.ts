import * as db from './adapters/legacyScheduleDb';
import { assertPacketSession, capturePacketSession, firebaseAuth, type PacketSession } from './authService';
import { isLegacyTrackingEngine } from './trackingEngine';

type Fields = Record<string, unknown>;
type Request = { uid: string; teamId: string; gameId: string; isCurrent: () => boolean };
type Failure = 'auth' | 'stale' | 'timeout' | 'transport' | 'malformed' | 'denied' | 'ineligible';
class Refusal extends Error {
  constructor(readonly kind: Failure) { super(kind); }
}

function requireEvidence(ok: unknown, kind: Failure = 'malformed'): asserts ok {
  if (!ok) throw new Refusal(kind);
}

function record(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function documentId(id: unknown): id is string {
  return typeof id === 'string' && !!id && !id.includes('/') && id !== '.' && id !== '..' &&
    !/^__.*__$/s.test(id) && !/[\uD800-\uDFFF]/u.test(id) && new TextEncoder().encode(id).length <= 1500;
}

function roster(data: unknown) {
  requireEvidence(record(data) && Reflect.ownKeys(data).length === 1 && Object.prototype.hasOwnProperty.call(data, 'items') && Array.isArray(data.items));
  const ids = new Set<string>();
  const items = [];
  for (let i = 0; i < data.items.length; i++) {
    const row: unknown = data.items[i];
    requireEvidence(Object.prototype.hasOwnProperty.call(data.items, i) && record(row) && Reflect.ownKeys(row).length === 3 &&
      ['id', 'name', 'number'].every(key => Object.prototype.hasOwnProperty.call(row, key)));
    const { id, name, number } = row;
    requireEvidence(documentId(id) && !ids.has(id) && typeof name === 'string' && name.trim() && typeof number === 'string');
    ids.add(id);
    items.push({ id, name, number });
  }
  return items;
}

function dated(value: unknown) {
  if (typeof value === 'string') {
    const iso = /^(\d{4}-\d\d-\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.exec(value);
    return !!iso && Number.isFinite(Date.parse(value)) && new Date(iso[1]).toISOString().startsWith(iso[1]);
  }
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (value instanceof db.Timestamp) return Number.isFinite((value as { toMillis(): number }).toMillis());
  return typeof value === 'number' && Number.isFinite(new Date(value).getTime());
}

function active(row: Fields) {
  requireEvidence(row.active !== false && row.inactive !== true && row.archived !== true &&
    row.deleted !== true && row.isDeleted !== true && row.deletedAt == null, 'ineligible');
  requireEvidence(row.status == null || typeof row.status === 'string');
  requireEvidence(!['inactive', 'disabled', 'archived', 'deleted'].includes(row.status?.trim().toLowerCase() ?? ''), 'ineligible');
}

function eligible(game: Fields) {
  const flags = ['isPublicProjection', 'isSharedGame', 'isSynthetic', 'synthetic', 'isCalendarOnly', 'isCalendarEvent',
    'isPractice', 'isCancelled', 'cancelled', 'isCanceled', 'canceled', 'badgeScoreControl'];
  requireEvidence(dated(game.date) && (!('type' in game) || game.type === 'game') &&
    ['status', 'liveStatus'].every(key => !(key in game) || game[key] === 'scheduled' || game[key] === 'live') &&
    isLegacyTrackingEngine(game.trackingEngine) && (game.diamondScorebookInstanceId == null || game.diamondScorebookInstanceId === '') &&
    game.sourceType !== 'calendar' && game.sourceType !== 'practice-session' && game.isDbGame !== false &&
    !flags.some(key => game[key] === true) && game.cancelledAt == null && game.canceledAt == null &&
    ['sharedGamePath', '_sharedGamePath'].every(key => game[key] == null || typeof game[key] === 'string' && !game[key].trim()), 'ineligible');
  active(game);
}

function failure(error: unknown): Failure {
  if (error instanceof Refusal) return error.kind;
  const code = record(error) && typeof error.code === 'string' ? error.code.split('/').pop() : '';
  switch (code) {
    case 'permission-denied': return 'denied';
    case 'unauthenticated': return 'auth';
    case 'not-found': return 'ineligible';
    case 'deadline-exceeded': return 'timeout';
    case 'invalid-context': return 'malformed';
    default: return 'transport';
  }
}

export async function resolveGameScoringAccess({ uid, teamId, gameId, isCurrent }: Request) {
  if (![uid, teamId, gameId].every(id => documentId(id) && db.validPacketId(id) && id.length <= 128) ||
      /^(shared_|shared::|sharedh_|ics-)/.test(gameId)) return { kind: 'ineligible' } as const;

  let session: PacketSession;
  const app = firebaseAuth.app;
  const assertCurrent = () => {
    try {
      requireEvidence(isCurrent() && firebaseAuth.app === app && db.sameScoringApp(app));
      assertPacketSession(session, true);
      assertPacketSession(session, true, true);
    } catch { throw new Refusal('stale'); }
  };
  try {
    session = capturePacketSession(uid);
    requireEvidence(db.sameScoringApp(app));
    assertPacketSession(session, true, true);
  } catch { return { kind: 'auth' } as const; }

  // The returned guard must remain useful after the read timer is cleared.
  const deadline = Date.now() + 15000;
  let retired = false;
  const check = () => {
    assertCurrent();
    requireEvidence(!retired && Date.now() < deadline, 'timeout');
  };
  async function read<T>(dispatch: () => Promise<T>) {
    check();
    try { return await dispatch(); } finally { check(); }
  }
  async function snapshot(path: string, id: string, game = false) {
    const snap = await read(() => db.readScoringSnapshot(path));
    requireEvidence(snap?.ref?.firestore === db.db && snap.ref.path === path && snap.id === id && typeof snap.exists === 'function');
    requireEvidence(snap.metadata?.fromCache === false && snap.metadata.hasPendingWrites === false, 'transport');
    const exists = snap.exists();
    requireEvidence(typeof exists === 'boolean' && typeof snap.data === 'function');
    requireEvidence(exists, 'ineligible');
    const data: unknown = snap.data();
    requireEvidence(record(data) && (!('id' in data) || data.id === id) && (!('teamId' in data) || data.teamId === teamId) &&
      (!game || !('gameId' in data) || data.gameId === gameId));
    return data;
  }
  async function resolve() {
    const team = 'teams/' + teamId;
    const game = await snapshot(team + '/games/' + gameId, gameId, true);
    eligible(game);
    const context = await read(() => db.getDelegatedTeamContext(teamId, gameId, true));
    const access = context.delegatedAccess;
    requireEvidence(context.id === teamId && (!('teamId' in context) || context.teamId === teamId) &&
      context.isDelegatedTeamContext === true && typeof context.active === 'boolean' && typeof context.archived === 'boolean' &&
      (context.status === null || typeof context.status === 'string' && context.status.length <= 32) && record(access) &&
      ['scorekeeping', 'full', 'classicStatsManager'].every(key => typeof access[key] === 'boolean'));
    active(context);
    requireEvidence(access.scorekeeping, 'denied');
    const scope = { uid, teamId, gameId, game, assertCurrent };
    if (access.full && access.classicStatsManager) {
      active(await snapshot(team, teamId));
      return { ...scope, kind: 'full' } as const;
    }
    const items = roster(await read(() => db.getGameScoringPlayers(teamId, gameId)));
    return { ...scope, kind: 'limited', items } as const;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { retired = true; reject(new Refusal('timeout')); }, 15000);
    });
    const result = await Promise.race([resolve(), timeout]);
    check();
    return result;
  } catch (error) {
    try { check(); } catch (late) { return { kind: failure(late) }; }
    return { kind: failure(error) };
  } finally {
    retired = true;
    clearTimeout(timer);
  }
}
