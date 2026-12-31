import { isOrdinaryGameRequest } from './game-day-requested-game.js?v=1';
import { pickBestGameId } from './game-day-entry.js?v=1';
import { isTeamActive } from './team-visibility.js?v=2';
import { decodeSharedGameSyntheticId, mergeGamesForTeam } from './shared-games.js?v=2';
import { buildSharedGameRouteId } from './coaches-only-game-notes.js?v=2';

const workspace = ['scorekeeping', 'streaming', 'videography'];
const capabilities = [...workspace, 'media'];
const discarded = ['cancelled', 'canceled', 'deleted'];
const terminal = [...discarded, 'completed', 'finished', 'final'];
const sharedId = id => typeof id === 'string' && /^(shared_|shared::|sharedh_)/.test(id);
const segment = id => typeof id === 'string' && id.length > 0 && !/\/|^\.{1,2}$/.test(id);
const plain = value => value && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
const normalize = value => ['string', 'number'].includes(typeof value)
    ? String(value).replace(/\s+/g, ' ').trim().slice(0, 32).toLowerCase() : '';
const teamWide = grants => grants?.full || workspace.some(key => grants?.modes[key] === 'selected');
const outcome = kind => ({ kind });
const requireValid = valid => { if (!valid) throw new Error('Invalid Game Day entry read.'); };
const hasCode = (error, code) => [code, `functions/${code}`, `firestore/${code}`].includes(error?.code);

function checkedTeam(result, teamId, gameId) {
    const team = result?.item;
    requireValid(exact(result, ['item']) && plain(team) && team.id === teamId && team.isDelegatedTeamContext === true
        && typeof team.active === 'boolean' && typeof team.archived === 'boolean'
        && (team.status === null || typeof team.status === 'string'));
    const access = team.delegatedAccess;
    const keys = ['full', 'parent', ...capabilities];
    requireValid(exact(access, [...keys, 'modes']) && keys.every(key => typeof access[key] === 'boolean'));
    const enabled = capabilities.filter(key => access[key]);
    const compatibility = key => key === 'media' ? 'teamMediaManagement' : key;
    requireValid(exact(access.modes, enabled) && exact(team.teamPermissions, enabled.map(compatibility))
        && (!access.full || enabled.length === capabilities.length));
    let memberId;
    for (const key of enabled) {
        const mode = access.modes[key];
        const conditional = mode === 'all_confirmed';
        requireValid(access.full ? mode === 'full' : mode === 'selected' || (conditional && gameId && key !== 'media'));
        const permission = team.teamPermissions[compatibility(key)];
        requireValid(exact(permission, ['mode', 'memberIds']) && Array.isArray(permission.memberIds));
        const [id] = permission.memberIds;
        requireValid(conditional ? permission.mode === mode && permission.memberIds.length === 0
            : permission.mode === 'selected' && permission.memberIds.length === 1
                && typeof id === 'string' && id.trim() && (memberId === undefined || memberId === id));
        if (!conditional) memberId = id;
    }
    return team;
}

function validStatus(value) {
    // The producer truncates UTF-16 before lowercasing, which can expand İ.
    return typeof value === 'string' && value.toLowerCase() === value && !/^ | {2}|[^\S ]/.test(value)
        && value.replace(/i\u0307/g, 'i').length <= 32 && (!value.endsWith(' ') || value.length >= 32)
        && !discarded.includes(value);
}

function checkedCandidates(result) {
    requireValid(exact(result, ['items']) && Array.isArray(result.items));
    const seen = new Set();
    let previous;
    return Array.from(result.items, row => {
        requireValid(exact(row, ['id', 'type', 'date', 'status', 'liveStatus']));
        const { id, type, date, status, liveStatus } = row;
        requireValid(segment(id) && id === id.trim() && id.length <= 128 && !/^__[\s\S]*__$/.test(id)
            && !sharedId(id) && !seen.has(id) && type === 'game'
            && (date === null || (Number.isFinite(date) && Math.abs(date) <= 8640000000000000))
            && status && validStatus(status) && validStatus(liveStatus));
        const time = date ?? Infinity;
        requireValid(!previous || time > previous.time || (time === previous.time && id > previous.id));
        previous = { id, time };
        seen.add(id);
        return { ...row, date: date === null ? null : new Date(date) };
    });
}

function gameType(row) {
    requireValid(plain(row) && (row.type == null || typeof row.type === 'string'));
    return normalize(row.type) || 'game';
}

const selectionRow = row => row.date === 0 ? { ...row, date: new Date(0) } : row;

async function choose(teamId, ordinary, shared, requested, now) {
    const originals = new Map();
    const eligibleShared = Array.from(shared, row => {
        const eligible = gameType(row) === 'game';
        const path = row._sharedGamePath;
        requireValid(typeof path === 'string' && path === row.sharedGamePath && !originals.has(path)
            && decodeSharedGameSyntheticId('shared_' + encodeURIComponent(path)) === path
            && path.split('/').every(segment) && path.split('/').at(-1) === row.id && row.teamId === teamId
            && (row.homeTeamId === teamId || row.awayTeamId === teamId));
        if (eligible) originals.set(path, row);
        return eligible ? selectionRow(row) : null;
    }).filter(Boolean);
    const merged = mergeGamesForTeam(ordinary, eligibleShared, teamId);
    let route = requested;
    if (sharedId(requested)) {
        route = null;
        const decoded = decodeSharedGameSyntheticId(requested);
        for (const row of merged) {
            if (row.isSharedGame !== true || !originals.has(row.sharedGamePath)) continue;
            const path = row.sharedGamePath;
            if (path === decoded || (requested.startsWith('sharedh_') && await buildSharedGameRouteId(path) === requested)) {
                route = row.id;
                break;
            }
        }
    }
    const id = pickBestGameId(merged, route, now);
    const row = merged.find(game => game.id === id);
    if (!row) return null;
    const original = originals.get(decodeSharedGameSyntheticId(id));
    requireValid(!sharedId(id) || (original && row.isSharedGame === true && row.sharedGamePath === original.sharedGamePath));
    return { id, target: original ? { kind: 'shared', row: original } : { kind: 'ordinary', id } };
}

function filterGrants(team, statuses) {
    const grants = { ...team.delegatedAccess, modes: { ...team.delegatedAccess.modes } };
    const teamPermissions = {};
    for (const key of capabilities) {
        const mode = grants.modes[key];
        if (mode === 'all_confirmed' && (key === 'videography' || statuses.some(status => terminal.includes(status)))) {
            grants[key] = false;
            delete grants.modes[key];
        } else if (mode) {
            const name = key === 'media' ? 'teamMediaManagement' : key;
            const { mode: compatibilityMode, memberIds } = team.teamPermissions[name];
            teamPermissions[name] = { mode: compatibilityMode, memberIds: [...memberIds] };
        }
    }
    return { ...team, delegatedAccess: grants, teamPermissions };
}

export async function resolveGameDayEntry({ teamId, requestedGameId, now = new Date() }, reads) {
    let stage = 'initial';
    let scope = null;
    try {
        requireValid(segment(teamId) && now instanceof Date && Number.isFinite(now.getTime()));
        const clock = new Date(now.getTime());
        let initial;
        try {
            initial = checkedTeam(await reads.context(teamId, null), teamId, null);
        } catch (error) {
            if (!hasCode(error, 'permission-denied')) throw error;
        }
        if (initial && !isTeamActive(initial)) return outcome('team-missing');
        const manager = initial?.delegatedAccess.full === true;
        const recover = manager && isOrdinaryGameRequest(teamId, requestedGameId);
        stage = manager ? 'manager' : 'candidates';
        const inventory = manager ? await reads.managerGames(teamId, ...(recover ? [requestedGameId] : [])) : checkedCandidates(await reads.candidates(teamId));
        stage = 'inventory';
        requireValid(Array.isArray(inventory));
        const ordinary = Array.from(inventory).filter(row => {
            const eligible = gameType(row) === 'game';
            requireValid(segment(row.id) && !sharedId(row.id) && (!manager || row.teamId === teamId));
            return eligible;
        }).map(selectionRow);
        const shared = teamWide(initial?.delegatedAccess) ? await reads.sharedGames(teamId, ...(recover ? [inventory] : [])) : [];
        requireValid(Array.isArray(shared));
        const winner = await choose(teamId, ordinary, shared, requestedGameId, clock);
        const sharedWinner = winner?.target.kind === 'shared';
        let game;
        let statuses = [];
        if (winner) {
            stage = 'detail';
            game = await reads.detail(teamId, winner.target);
            if (game === null) return outcome('game-missing');
            requireValid(gameType(game) === 'game' && game.id === winner.id && game.teamId === teamId && game.isPublicProjection !== true);
            if (sharedWinner) {
                requireValid(game.isSharedGame === true && game.sharedGamePath === winner.target.row.sharedGamePath
                    && game._sharedGamePath === game.sharedGamePath
                    && (game.homeTeamId === teamId || game.awayTeamId === teamId)
                    && game.isHome === (game.homeTeamId === teamId));
            } else {
                requireValid(game.isSharedGame !== true);
                scope = winner.id;
                if (!manager) {
                    statuses = [normalize(game.status), normalize(game.liveStatus)];
                    if (statuses.some(status => discarded.includes(status))) return outcome('denied');
                }
            }
        }
        stage = 'final';
        const team = filterGrants(checkedTeam(await reads.context(teamId, scope), teamId, scope), statuses);
        if (!isTeamActive(team)) return outcome('team-missing');
        const grants = team.delegatedAccess;
        if ((manager && !grants.full) || (!scope && !teamWide(grants))) return outcome('denied');
        if (!winner) return outcome('empty');
        if (scope && !workspace.some(key => grants[key])) return outcome('denied');
        return { kind: 'ready', teamId, gameId: winner.id, team, game, grants };
    } catch (error) {
        if (hasCode(error, 'not-found')) {
            const message = typeof error.message === 'string' && error.message.replace(/ \[404\]$/, '');
            if (['initial', 'candidates', 'final'].includes(stage) && message === 'Team not found.') return outcome('team-missing');
            if (stage === 'final' && scope && message === 'Game not found.') return outcome('game-missing');
        }
        return outcome(hasCode(error, 'permission-denied') || hasCode(error, 'unauthenticated') ? 'denied' : 'failed');
    }
}
