// Legacy Live v1. No page binding: callers must retire the generation on every session change.
import { getLiveStatsEpoch } from './live-aggregate-stats.js?v=2';
import { isSharedGameSyntheticId } from './shared-games.js?v=2';
import { shouldMirrorSharedGame } from './shared-schedule-sync.js?v=7';
import { getTeamScorePair } from './season-record.js';
import { createBaseballLiveState } from './live-scorekeeping-baseball.js?v=1';

const has = Object.hasOwn;
const map = v => v != null && typeof v === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(v));
const string = v => typeof v === 'string';
const label = v => string(v) && v.trim() !== '' && v.trim() === v;
const count = v => Number.isSafeInteger(v) && v >= 0;
const side = v => v === 'home' || v === 'away';
const active = v => v === 'scheduled' || v === 'live';
const segment = v => label(v) && !v.includes('/') && !['.', '..'].includes(v)
    && !/^__.*__$/s.test(v) && !/[\u0000-\u001f\u007f]/.test(v) && new TextEncoder().encode(v).length <= 1500;
const resetId = v => label(v) && v.length <= 128 && !v.includes('/');
const orientation = 'team-opponent';

class LiveRefusal extends Error {}

function requireLive(ok) {
    if (!ok) throw new LiveRefusal('Invalid or stale Live write.');
}

function shape(value, required, optional = []) {
    requireLive(map(value) && required.every(k => has(value, k))
        && Object.keys(value).every(k => required.includes(k) || optional.includes(k)));
}

function copy(value) {
    if (Array.isArray(value)) return Object.freeze(Array.from(value, copy));
    if (!value || typeof value !== 'object') return value;
    requireLive(map(value));
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)])));
}

function equal(a, b) {
    if (a === b) return true;
    if (!(map(a) && map(b)) && !(Array.isArray(a) && Array.isArray(b))) return false;
    return Object.keys(a).length === Object.keys(b).length
        && Object.keys(a).every(k => has(b, k) && equal(a[k], b[k]));
}

function physical({ db, gameRef }, teamId, gameId) {
    requireLive(db && segment(teamId) && segment(gameId) && !isSharedGameSyntheticId(gameId));
    const ref = gameRef(teamId, gameId);
    requireLive(ref.firestore === db && ref.path === `teams/${teamId}/games/${gameId}`);
    return ref;
}

// Capture synchronously. current() must return raw { uid, generation, path }, not a cached user.
export function captureActive(bindings, context, intent) {
    shape(context, ['uid', 'generation', 'teamId', 'gameId', 'path', 'expectedEpoch', 'current']);
    const captured = { ...context, intent: copy(intent) };
    requireLive(label(captured.uid) && count(captured.generation) && string(captured.expectedEpoch) && has(captured, 'expectedEpoch'));
    const ref = physical(bindings, captured.teamId, captured.gameId);
    const result = Object.freeze({ ...captured, ref, db: bindings.db, Timestamp: bindings.Timestamp });
    checkActive(result);
    return result;
}

function validTime(value, Timestamp) {
    if (string(value)) {
        if (!/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return false;
        const day = value.slice(0, 10);
        if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) return false;
    } else if (!(typeof value === 'number' || value instanceof Date || value instanceof Timestamp)) return false;
    return !!getLiveStatsEpoch({ liveResetAt: value });
}

function readActive(c, snap, ref) {
    requireLive(snap.ref.path === ref.path && snap.ref.firestore === c.db && snap.exists());
    const row = snap.data();
    requireLive(map(row) && ['status', 'liveStatus'].every(k => !has(row, k) || active(row[k])));
    if (has(row, 'liveResetAt')) requireLive(validTime(row.liveResetAt, c.Timestamp));
    if (has(row, 'liveResetEventId')) requireLive(string(row.liveResetEventId) && resetId(row.liveResetEventId.trim()));
    return row;
}

// Without a snapshot check only the session. Pass the transaction snapshot to fence the epoch too.
export function checkActive(c, snapshot) {
    const now = c.current();
    requireLive(now?.uid === c.uid && now.generation === c.generation && now.path === c.path
        && c.ref.path === c.path && c.ref.firestore === c.db);
    if (arguments.length === 1) return;
    const row = readActive(c, snapshot, c.ref);
    requireLive(getLiveStatsEpoch(row) === c.expectedEpoch);
    return row;
}

function validateDetails(p) {
    if (has(p, 'liveLineup')) {
        const { onCourt, bench } = p.liveLineup;
        shape(p.liveLineup, ['onCourt', 'bench']);
        requireLive(Array.isArray(onCourt) && Array.isArray(bench));
        const ids = [...onCourt, ...bench];
        requireLive(ids.every(segment) && new Set(ids).size === ids.length);
    }
    if (has(p, 'opponentStats')) {
        requireLive(map(p.opponentStats));
        for (const [id, row] of Object.entries(p.opponentStats)) {
            requireLive(segment(id) && !id.includes('.') && map(row) && string(row.name) && has(row, 'number'));
            for (const [key, value] of Object.entries(row)) {
                // Nested stat labels are literal map keys; shape checks the top-level update paths.
                requireLive(label(key) && (key === 'name' || count(value)
                    || (['number', 'playerNumber', 'jerseyNumber'].includes(key) && string(value))));
            }
        }
    }
    if (has(p, 'liveFootballState')) {
        const f = p.liveFootballState;
        shape(f, ['possession', 'down', 'distance', 'yardLine']);
        requireLive(side(f.possession) && ['1','2','3','4'].includes(f.down) && string(f.distance)
            && /^\d+$/.test(f.distance) && count(Number(f.distance)) && string(f.yardLine));
    }
    if (has(p, 'liveBaseballState') && p.liveBaseballState !== null) {
        const b = p.liveBaseballState;
        requireLive(map(b) && count(b.inning) && count(b.homeScore) && count(b.awayScore)
            && equal(b, createBaseballLiveState(b)) && !has(p, 'liveFootballState'));
    }
}

function validatePatch(p) {
    requireLive(map(p));
    if (has(p, 'homeScore')) {
        shape(p, ['homeScore', 'awayScore', 'scoreOrientation'], ['servingTeam']);
        requireLive(count(p.homeScore) && count(p.awayScore) && p.scoreOrientation === orientation
            && (!has(p, 'servingTeam') || side(p.servingTeam)));
    } else if (has(p, 'liveClockMs')) {
        shape(p, ['liveClockMs', 'liveClockRunning', 'liveClockPeriod', 'liveClockUpdatedAt']);
        requireLive(count(p.liveClockMs) && typeof p.liveClockRunning === 'boolean'
            && label(p.liveClockPeriod) && count(p.liveClockUpdatedAt) && p.liveClockUpdatedAt > 0);
    } else if (has(p, 'period')) {
        shape(p, ['period', has(p, 'liveFootballState') ? 'liveFootballState' : 'liveBaseballState']);
        requireLive(label(p.period) && p.liveBaseballState !== null);
    } else if (has(p, 'liveHasData')) {
        shape(p, ['liveHasData']);
        requireLive(p.liveHasData === true);
    } else shape(p, [has(p, 'liveLineup') ? 'liveLineup' : 'opponentStats']);
    validateDetails(p);
}

function resetIntent(input, timestamp) {
    requireLive(map(input) && has(input, 'liveResetAt') && timestamp.isEqual(input.liveResetAt));
    const p = { ...input };
    // Only this producer includes stale schedule metadata and an SDK sentinel.
    for (const key of ['opponent','opponentTeamId','opponentTeamName','opponentTeamPhoto','liveResetAt']) delete p[key];
    shape(p, ['homeScore','awayScore','period','liveClockMs','liveClockRunning','liveClockPeriod',
        'liveLineup','opponentStats','liveStatus','liveHasData','liveResetEventId','servingTeam'],
    ['status','liveBaseballState','liveFootballState']);
    requireLive(resetId(p.liveResetEventId) && p.homeScore === 0 && p.awayScore === 0
        && label(p.period) && p.liveClockPeriod === p.period && p.liveClockMs === 0 && p.liveClockRunning === false
        && p.liveHasData === false && p.servingTeam === 'home' && p.liveStatus === 'scheduled'
        && (!has(p, 'status') || p.status === 'scheduled'));
    return p;
}

const links = ['type','opponentTeamId','sharedScheduleId','sharedScheduleSourceTeamId',
    'sharedScheduleOpponentTeamId','sharedScheduleOpponentGameId'];
const scores = ['homeScore','awayScore','scoreOrientation'];
const targetFields = [...links, ...scores, 'isHome'];
const same = (before, after, keys) => keys.every(k => has(before, k) === has(after, k) && equal(before[k], after[k]));

function linked(row, team, other, game) {
    return shouldMirrorSharedGame(row, team) && (!has(row, 'type') || row.type === 'game')
        && row.opponentTeamId === other && row.sharedScheduleOpponentTeamId === other
        && row.sharedScheduleOpponentGameId === game && label(row.sharedScheduleId);
}

function original(row, team, peer) {
    return (!has(row, 'sharedScheduleSourceTeamId') || row.sharedScheduleSourceTeamId === team)
        && peer.sharedScheduleSourceTeamId === team;
}

export function createLiveActiveWrites({ db, gameRef, Timestamp, serverTimestamp, getDocFromServer, runTransaction }) {
    const bindings = { db, gameRef, Timestamp };

    async function pin(c) {
        const source = checkActive(c, await getDocFromServer(c.ref));
        try {
            const team = source.opponentTeamId;
            const game = source.sharedScheduleOpponentGameId;
            if (!linked(source, c.teamId, team, game)) return null;
            const ref = physical(bindings, team, game);
            checkActive(c);
            const snap = await getDocFromServer(ref);
            checkActive(c);
            const target = readActive(c, snap, ref);
            if (!['homeScore', 'awayScore'].every(k => !has(target, k) || count(target[k]))
                || (has(target, 'scoreOrientation') && ![orientation, 'venue'].includes(target.scoreOrientation))
                || (target.isHome != null && typeof target.isHome !== 'boolean')) return null;
            // Editing from the other end rewrites the mirror but keeps the editor's marker.
            const reciprocal = source.sharedScheduleSourceTeamId === team
                && target.sharedScheduleSourceTeamId === c.teamId;
            if (!linked(target, team, c.teamId, c.gameId) || source.sharedScheduleId !== target.sharedScheduleId
                || !(reciprocal || original(source, c.teamId, target) || original(target, team, source))) return null;
            return { ref, source, target, epoch: getLiveStatsEpoch(target) };
        } catch {
            checkActive(c);
            return null;
        }
    }

    function matches(c, row, reset) {
        return same(c.intent, row, Object.keys(c.intent)) && (!reset || row.liveResetAt instanceof Timestamp);
    }

    async function mirror(c, pair, reset) {
        try {
            checkActive(c);
            return await runTransaction(db, async tx => {
                checkActive(c);
                const row = checkActive(c, await tx.get(c.ref));
                const snap = await tx.get(pair.ref);
                checkActive(c);
                const target = readActive(c, snap, pair.ref);
                if (!matches(c, row, reset) || !same(pair.source, row, links)
                    || !same(pair.target, target, targetFields) || getLiveStatsEpoch(target) !== pair.epoch) return 'skipped';
                const { teamScore, opponentScore } = getTeamScorePair(row);
                checkActive(c);
                tx.update(pair.ref, { homeScore: opponentScore, awayScore: teamScore, scoreOrientation: orientation });
                return 'saved';
            });
        } catch (error) {
            checkActive(c);
            return error instanceof LiveRefusal ? 'skipped' : 'failed';
        }
    }

    async function write(c, transform) {
        const reset = transform === 'liveResetAt';
        const scoring = has(c.intent, 'homeScore');
        const epoch = reset ? 'id:' + c.intent.liveResetEventId : c.expectedEpoch;
        if (reset) requireLive(epoch !== c.expectedEpoch);
        const post = { ...c, expectedEpoch: epoch };
        // Do not discover a different target (or retry a denied lookup) on an SDK rerun.
        const pair = scoring ? await pin(c) : null;
        let staged = false, eligible = false, settlement;
        async function settle() {
            checkActive(c);
            const outcome = !scoring ? 'not-applicable' : eligible ? await mirror(post, pair, reset) : 'skipped';
            checkActive(c);
            return { status: 'committed', epoch, mirror: outcome };
        }
        // Keep the exact reset projection and original pins, never a second publication.
        async function checkAgain() {
            checkActive(c);
            try {
                await runTransaction(db, async tx => {
                    checkActive(c);
                    const row = checkActive(post, await tx.get(c.ref));
                    requireLive(matches(post, row, true));
                });
            } catch {
                checkActive(c);
                return { status: 'unresolved', checkAgain };
            }
            checkActive(c);
            return settlement ??= settle();
        }

        checkActive(c);
        try {
            await runTransaction(db, async tx => {
                checkActive(c);
                const row = checkActive(c, await tx.get(c.ref));
                eligible = pair && same(pair.source, row, links) && (reset || !same(row, c.intent, scores));
                const patch = transform ? { ...c.intent, [transform]: serverTimestamp() } : c.intent;
                checkActive(c);
                tx.update(c.ref, patch);
                staged = true;
                // A reset changes its own epoch. Confirm ambiguous delivery instead of replaying it.
            }, reset ? { maxAttempts: 1 } : undefined);
        } catch (error) {
            checkActive(c);
            if (!reset || !staged || error instanceof LiveRefusal || ['permission-denied','unauthenticated','invalid-argument','not-found',
                'failed-precondition','aborted'].includes(error.code)) throw error;
            return checkAgain();
        }
        return settle();
    }

    return {
        async savePatch(context, patch) {
            const c = captureActive(bindings, context, patch);
            validatePatch(c.intent);
            return write(c);
        },
        async setActiveStatus(context, mode) {
            requireLive(mode === 'start' || active(mode));
            const start = mode === 'start';
            return write(captureActive(bindings, context, { liveStatus: start ? 'live' : mode }), start && 'liveStartedAt');
        },
        async publishReset(context, input) {
            const c = captureActive(bindings, context, resetIntent(input, serverTimestamp()));
            validateDetails(c.intent);
            return write(c, 'liveResetAt');
        }
    };
}
