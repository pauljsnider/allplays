import { isTeamActive } from './team-visibility.js?v=2';
import { isLegacyTrackingEngine } from './tracking-engine.js';
import { normalizeStatTrackerConfig } from './stat-leaderboards.js?v=11';
import { validatePlayerStatConfig } from './player-stat-config-validation.js';
import { resolveLiveStatConfig, resolveLiveStatColumns, resolveGoalSportTrackerProfile } from './live-game-state.js?v=107';
import { getGoalSportProfile } from './live-sport-config.js';
import {
    buildLiveTrackerQueueStorageKey, buildLiveTrackerPendingFinishStorageKey, buildLiveTrackerStateStorageKey
} from './live-tracker-queue.js';

const historyCollections = ['events', 'liveEvents', 'aggregatedStats', 'privatePlayerStats', 'teamStats'];
const storageKeys = [buildLiveTrackerQueueStorageKey, buildLiveTrackerPendingFinishStorageKey, buildLiveTrackerStateStorageKey];
const destinations = new Map([
    ['basketball', '/live-tracker.html'], ['sideline', '/track-basketball.html'],
    ['simple', '/track-live.html?v=2'], ['full', '/track-live.html?v=2']
]);
const numericDefaults = 'homeScore awayScore teamScore opponentScore liveClockMs gameClockMs clock balls strikes outs'.split(' ');
const inactiveFlags = ('isCancelled cancelled isCanceled canceled deleted isDeleted liveHasData liveClockRunning started hasStarted ' +
    'live completed isFinal hasLegacyEvents hasLegacyAggregates hasLegacyLiveEvents hasLegacyTeamStats hasLegacyPrivatePlayerStats').split(' ');
const embeddedStats = ('opponentStats events liveEvents plays playByPlay gameLog scoringPlays pitches aggregatedStats ' +
    'privatePlayerStats playerStats teamStats boxScore statTotals').split(' ');
const activityFields = ('liveClockUpdatedAt clockUpdatedAt liveClockUpdatedBy scoreUpdatedAt scoreLastUpdatedAt scoreUpdatedBy ' +
    'scoreStreamSessionId startedAt liveStartedAt trackingStartedAt trackerStartedAt completedAt completedBy completedByName ' +
    'liveResetAt liveResetEventId period currentPeriod liveClockPeriod currentInning inningHalf servingTeam').split(' ');
class Refusal extends Error {}
const refuse = (reason = 'unverifiable') => { throw new Refusal(reason); };
const plain = value => value != null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const textOrNull = value => value === null || typeof value === 'string';
const has = (object, key) => Object.hasOwn(object, key);

export function isTrackerAccessDenied(error) {
    return /^(?:(?:functions|firestore)\/)?(?:permission-denied|unauthenticated)$/.test(error?.code);
}

export function documentId(value) {
    return typeof value === 'string' && value.length > 0 && value === value.trim()
        && !/^(?:\.{1,2}|__[\s\S]*__)$|[/\u0000-\u001f\u007f-\u009f]|[\ud800-\udfff]/u.test(value)
        && new TextEncoder().encode(value).length <= 1500;
}

function routeId(value) {
    return documentId(value) && value.length <= 128 && !/[%\\]/.test(value);
}

function link(teamId, gameId, mode, safeNext) {
    const t = encodeURIComponent(teamId), g = encodeURIComponent(gameId);
    const route = `/schedule/${t}/${g}?section=game&tracker=${mode}`;
    const parsed = new URL(route, 'https://allplays.local');
    // React Router decodes segments before ScheduleEventDetail decodes its params.
    const [, , team, game] = parsed.pathname.split('/').map(part => decodeURIComponent(decodeURIComponent(part)));
    if (route.length > 500 || team !== teamId || game !== gameId || (safeNext && safeNext(route) !== route)) refuse('ineligible');
    const hash = new URLSearchParams({ teamId, gameId, fromHub: '1' });
    if (mode === 'simple') hash.set('trackerMode', 'simple');
    const roundTrip = new URLSearchParams(hash.toString());
    if (roundTrip.get('teamId') !== teamId || roundTrip.get('gameId') !== gameId) refuse('ineligible');
    return `${destinations.get(mode)}#${hash}`;
}

export function trackerArrivalTarget(teamId, gameId, mode) {
    if (!routeId(teamId) || !routeId(gameId) || /^(shared_|shared::|sharedh_)/.test(gameId)
        || !destinations.has(mode) || (mode === 'basketball' && [teamId, gameId].some(id => id.includes(':')))) refuse('ineligible');
    return link(teamId, gameId, mode);
}

export function requireNoBasketballWork(storage, teamId, gameId) {
    if (storageKeys.some(key => storage.getItem(key(teamId, gameId)) !== null)) refuse('ineligible');
}

function copyInput(value, Timestamp) {
    if (value instanceof Timestamp) return new Timestamp(value.seconds, value.nanoseconds);
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(item => copyInput(item, Timestamp));
    if (plain(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyInput(item, Timestamp)]));
    if (value != null && typeof value === 'object') refuse();
    return value;
}

function gameTime(date, Timestamp) {
    if (date instanceof Timestamp) return date.toMillis();
    if (date instanceof Date) return date.getTime();
    if (Number.isFinite(date) && Math.abs(date) <= 8.64e15) return date;
    if (typeof date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(date)) return NaN;
    const day = date.slice(0, 10);
    const utc = new Date(day);
    return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === day ? Date.parse(date) : NaN;
}

function requireCleanGame(game, teamId, gameId, now, Timestamp) {
    if (game === null) refuse('ineligible');
    const time = gameTime(game.date, Timestamp);
    if (!Number.isFinite(time) || now - time > 72 * 3600000 || game.status !== 'scheduled'
        || ![undefined, null, '', 'scheduled'].includes(game.liveStatus)
        || (has(game, 'type') && game.type !== 'game') || !isLegacyTrackingEngine(game.trackingEngine)
        || (has(game, 'id') && game.id !== gameId) || (has(game, 'teamId') && game.teamId !== teamId)
        || ['sharedGameId', 'sharedGamePath', '_sharedGamePath', 'cancelledAt', 'canceledAt', 'deletedAt'].some(key => game[key] != null)
        || ![undefined, null, ''].includes(game.diamondScorebookInstanceId)) refuse('ineligible');
    if (game.sport !== undefined && !textOrNull(game.sport)) refuse();
    for (const key of [...inactiveFlags, 'badgeScoreControl', 'isPublicProjection', 'isSharedGame']) {
        if (game[key] === true) refuse('ineligible');
        if (has(game, key) && game[key] !== false) refuse();
    }
    for (const key of ['liveFootballState', 'liveBaseballState', 'liveLineup']) {
        if (game[key] != null) refuse(plain(game[key]) ? 'ineligible' : 'unverifiable');
    }
    if (activityFields.some(key => game[key] != null)) refuse('ineligible');
    for (const field of embeddedStats) {
        const value = game[field];
        if (value == null) continue;
        if (!Array.isArray(value) && !plain(value)) refuse();
        if (Object.keys(value).length) refuse('ineligible');
    }
    if (has(game, 'score') && (!plain(game.score) || Object.keys(game.score).some(key => !['home', 'away'].includes(key)))) refuse();
    for (const [record, fields] of [[game, numericDefaults], [game.score || {}, ['home', 'away']]]) {
        for (const key of fields) {
            if (!has(record, key)) continue;
            if (!Number.isFinite(record[key])) refuse();
            if (record[key] !== 0) refuse('ineligible');
        }
    }
}

function requireManager(team, teamId, uid) {
    if (!plain(team) || team.id !== teamId || team.isDelegatedTeamContext !== true || team.isPublicProjection === true
        || typeof team.active !== 'boolean' || typeof team.archived !== 'boolean'
        || !textOrNull(team.status) || !textOrNull(team.sport)) refuse();
    if (!isTeamActive(team)) refuse('ineligible');
    const access = team.delegatedAccess;
    if (!plain(access) || !plain(access.modes) || !plain(team.teamPermissions)
        || typeof access.scorekeeping !== 'boolean' || typeof access.full !== 'boolean'
        || (has(access, 'classicStatsManager') && typeof access.classicStatsManager !== 'boolean')) refuse();
    if (!access.scorekeeping || !access.full || access.classicStatsManager !== true) refuse('denied');
    const compatibility = team.teamPermissions.scorekeeping;
    if (access.modes.scorekeeping !== 'full' || !plain(compatibility) || compatibility.mode !== 'selected'
        || !Array.isArray(compatibility.memberIds) || compatibility.memberIds.length !== 1) refuse();
    if (compatibility.memberIds[0] !== uid) refuse('denied');
}

function fresh(snapshot) {
    if (snapshot?.metadata?.fromCache !== false || snapshot.metadata.hasPendingWrites !== false) refuse();
}

export function record(snapshot, path, id) {
    fresh(snapshot);
    if (snapshot.id !== id || snapshot.ref?.path !== path) refuse();
    const exists = snapshot.exists();
    if (exists === false) return null;
    const data = snapshot.data();
    if (exists !== true || !plain(data)) refuse();
    return data;
}

export function queryRows(snapshot) {
    fresh(snapshot);
    const rows = snapshot.docs;
    if (!Array.isArray(rows) || rows.length !== snapshot.size || snapshot.empty !== (rows.length === 0)) refuse();
    return rows;
}

// Compare the original read evidence, not normalized/collapsed values or just the resulting modes.
export function same(a, b, Timestamp) {
    if (Object.is(a, b)) return true;
    if (a instanceof Timestamp) return b instanceof Timestamp && a.isEqual(b);
    if (a instanceof Date) return b instanceof Date && Object.is(a.getTime(), b.getTime());
    if (Array.isArray(a)) {
        return Array.isArray(b) && a.length === b.length && a.every((value, i) => has(b, i) && same(value, b[i], Timestamp));
    }
    if (!plain(a) || !plain(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => has(b, key) && same(a[key], b[key], Timestamp));
}

function choices(team, game, configs) {
    const assignment = game.statTrackerConfigId;
    if (assignment != null && !documentId(assignment)) refuse();
    const assigned = configs.find(config => config.id === assignment);
    if (assignment != null && !assigned) return null;
    if (assigned?.baseType ? assigned.baseType.toLowerCase() === 'basketball' : team.sport?.toLowerCase().includes('basketball')) {
        return { recommended: 'basketball', modes: ['basketball', 'sideline'] };
    }
    const goal = getGoalSportProfile({ sport: game.sport || assigned?.baseType || team.sport || '' });
    if (goal) {
        const params = { configs, game, team };
        const config = resolveLiveStatConfig(params) || { baseType: team.sport || 'Basketball', columns: resolveLiveStatColumns(params) };
        if (resolveGoalSportTrackerProfile({ trackerMode: 'simple', game, team, config })?.sport === goal.sport) {
            return { recommended: 'simple', modes: ['simple', 'full'] };
        }
    }
    return { recommended: assigned ? 'standard' : 'full', modes: ['full'] };
}

/**
 * Create one verifier per caller scope. Increment the generation on auth, selection,
 * setup or lifecycle changes, including auth round trips. A new call retires the
 * previous in-flight attempt. Only this verifier can recheck its prior choices.
 */
export function createTrackerLaunchVerifier(sdk, getGeneration, receiveInputs) {
    const { db, Timestamp, doc, collection, query, limit, orderBy, getDocFromServer, getDocsFromServer,
        getCountFromServer, waitForPendingWrites, getContext, currentUid, safeNext,
        isOnline = () => globalThis.navigator?.onLine === true,
        getStorage = () => globalThis.localStorage, now = Date.now } = sdk;
    const evidence = new WeakMap();
    let sequence = 0;

    return async function verify({ teamId, gameId, mode, previous } = {}) {
        const attempt = ++sequence;
        const uid = currentUid(), generation = getGeneration();
        const deadline = now() + 15_000;
        let timer, expired = false;
        function check() {
            if (attempt !== sequence || !Object.is(getGeneration(), generation) || currentUid() !== uid) refuse('obsolete');
            if (expired || now() >= deadline || !isOnline()) refuse();
        }
        async function read(operation, ...args) {
            check();
            const result = await operation(...args);
            check();
            return result;
        }
        async function run() {
            check();
            if (!uid) refuse('denied');
            if (!routeId(teamId) || !routeId(gameId) || /^(shared_|shared::|sharedh_)/.test(gameId)
                || (mode !== undefined && !destinations.has(mode))) refuse('ineligible');
            // Both modes on either side of a choice fit the same fixed route budget.
            link(teamId, gameId, 'basketball', safeNext);
            const prior = evidence.get(previous);
            if (previous !== undefined && (!prior || prior.uid !== uid || prior.teamId !== teamId || prior.gameId !== gameId
                || !Object.is(prior.generation, generation))) refuse('obsolete');

            const path = `teams/${teamId}/games/${gameId}`;
            const configPath = `teams/${teamId}/statTrackerConfigs`;
            const gameRef = doc(db, path);
            const allConfigs = collection(db, configPath);
            const ordered = query(allConfigs, orderBy('name'));
            const probes = historyCollections.map(name => query(collection(db, `${path}/${name}`), limit(1)));
            const readTeam = () => read(getContext, teamId, gameId);
            const readGame = async () => record(await read(getDocFromServer, gameRef), path, gameId);
            async function count(ref) {
                const count = (await read(getCountFromServer, ref))?.data()?.count;
                if (!Number.isSafeInteger(count) || count < 0) refuse();
                return count;
            }
            async function readConfigs() {
                const rows = queryRows(await read(getDocsFromServer, ordered));
                if (await count(allConfigs) !== rows.length) refuse();
                const ids = new Set();
                return rows.map(snapshot => {
                    const id = snapshot.id;
                    if (!documentId(id) || ids.has(id)) refuse();
                    ids.add(id);
                    const raw = record(snapshot, `${configPath}/${id}`, id);
                    if (!raw || (has(raw, 'id') && raw.id !== id) || typeof raw.name !== 'string' || !raw.name.trim()
                        || (raw.baseType !== undefined && !textOrNull(raw.baseType))
                        || !Array.isArray(raw.columns) || !raw.columns.length
                        || raw.columns.some(value => typeof value !== 'string' || !value.trim())
                        || !validatePlayerStatConfig(raw, normalizeStatTrackerConfig)) refuse();
                    return { id, raw };
                });
            }
            const noHistory = () => Promise.all(probes.map(async ref => {
                if (queryRows(await read(getDocsFromServer, ref)).length) refuse('ineligible');
                // An empty local view can hide a pending delete; only an empty server count confirms it.
                if (await count(ref) !== 0) refuse();
            }));
            function noBasketballDraft(selection) {
                if (selection?.recommended !== 'basketball') return;
                if (teamId.includes(':') || gameId.includes(':')) refuse('ineligible');
                requireNoBasketballWork(getStorage(), teamId, gameId);
            }
            function unchanged(first, later) {
                if (!same(first, later, Timestamp)) refuse('changed');
            }
            await read(waitForPendingWrites, db);
            const team = await readTeam();
            requireManager(team, teamId, uid);
            const game = await readGame();
            if (prior) {
                unchanged(prior.team, team);
                unchanged(prior.game, game);
            }
            requireCleanGame(game, teamId, gameId, now(), Timestamp);
            const configs = await readConfigs();
            if (prior) unchanged(prior.configs, configs);
            const selection = choices(team, game, configs.map(({ id, raw }) => normalizeStatTrackerConfig({ id, ...raw })));
            noBasketballDraft(selection);
            await noHistory();
            unchanged(team, await readTeam());
            unchanged(game, await readGame());
            unchanged(configs, await readConfigs());
            await noHistory();
            unchanged(game, await readGame());
            unchanged(team, await readTeam());
            requireCleanGame(game, teamId, gameId, now(), Timestamp);
            noBasketballDraft(selection);
            check();
            if (!selection) refuse('missing-setup');
            if (mode !== undefined && !selection.modes.includes(mode)) refuse('ineligible');
            const result = Object.freeze({
                status: 'verified', teamId, gameId, recommended: selection.recommended, modes: Object.freeze(selection.modes),
                ...(mode === undefined ? {} : { destination: link(teamId, gameId, mode, safeNext) })
            });
            if (receiveInputs) receiveInputs(result, copyInput({
                team, game: { ...game, id: gameId },
                configs: configs.map(({ id, raw }) => normalizeStatTrackerConfig({ id, ...raw }))
            }, Timestamp), { generation, uid, deadline, attempt, currentAttempt: () => sequence });
            evidence.set(result, { uid, generation, teamId, gameId, team, game, configs });
            return result;
        }
        try {
            const timeout = new Promise((_, reject) => {
                timer = setTimeout(() => { expired = true; reject(new Refusal('unverifiable')); }, 15_000);
            });
            const result = await Promise.race([run(), timeout]);
            check();
            return result;
        } catch (error) {
            try { check(); } catch (state) { error = state; }
            const code = error?.code;
            const reason = error instanceof Refusal ? error.message
                : isTrackerAccessDenied(error) ? 'denied'
                : /^(?:(?:functions|firestore)\/)?not-found$/.test(code) ? 'ineligible' : 'unverifiable';
            return { status: 'refused', reason };
        } finally {
            expired = true;
            clearTimeout(timer);
        }
    };
}
