import { auth, db } from './firebase.js?v=4433200';
import { onAuthStateChanged } from './vendor/firebase-auth.js';
import { doc, collection, getDocFromServer, getDocsFromServer, getCountFromServer, Timestamp } from './vendor/firebase-firestore.js';
import { createWebTrackerLaunchVerifier } from './tracker-launch-web.js?v=1';
import { trackerArrivalTarget, requireNoBasketballWork, documentId, record, queryRows, same } from './tracker-launch.js?v=1';

async function rosterFor(teamId) {
    const path = `teams/${teamId}/players`;
    const ref = collection(db, path);
    const [query, count] = await Promise.all([getDocsFromServer(ref), getCountFromServer(ref)]);
    const docs = queryRows(query);
    if (count.data().count !== docs.length) throw new Error('Incomplete roster');
    const rows = Object.create(null);
    const players = [];
    for (const snap of docs) {
        const id = snap.id;
        if (!documentId(id) || Object.hasOwn(rows, id)) throw new Error('Invalid roster ID');
        const raw = record(snap, `${path}/${id}`, id);
        if (!raw || (Object.hasOwn(raw, 'id') && raw.id !== id)
            || (Object.hasOwn(raw, 'active') && typeof raw.active !== 'boolean')
            || ['name', 'position', 'pos', 'photoUrl', 'photo'].some(key => raw[key] != null && typeof raw[key] !== 'string')
            || ['number', 'num'].some(key => raw[key] != null && typeof raw[key] !== 'string' && !Number.isFinite(raw[key]))) {
            throw new Error('Malformed roster');
        }
        rows[id] = raw;
        if (raw.active === false || raw.archived === true || raw.deleted === true || raw.isDeleted === true || raw.deletedAt != null) continue;
        players.push({
            id, name: raw.name || '', number: String(raw.number ?? raw.num ?? ''),
            pos: raw.position || raw.pos || '', photoUrl: raw.photoUrl || raw.photo || ''
        });
    }
    players.sort((a, b) => {
        const an = a.number.trim(), bn = b.number.trim();
        const ai = parseInt(an, 10), bi = parseInt(bn, 10);
        if (Number.isFinite(ai)) return Number.isFinite(bi) ? ai - bi : -1;
        if (Number.isFinite(bi)) return 1;
        return an !== bn ? an.localeCompare(bn) : a.name.localeCompare(b.name);
    });
    return { rows, players };
}

async function opponentFor(id) {
    if (!documentId(id)) return null;
    try {
        const path = `teams/${id}`;
        const [snapshot, roster] = await Promise.all([getDocFromServer(doc(db, path)), rosterFor(id)]);
        const team = record(snapshot, path, id);
        if (typeof team?.name !== 'string' || !team.name.trim() || (team.photoUrl != null && typeof team.photoUrl !== 'string')) return null;
        return { team: { id, name: team.name, photoUrl: team.photoUrl || '' }, players: roster.players };
    } catch {
        return null;
    }
}

export async function runTrackerArrival(boot, mode, loadTracker) {
    if (boot.generation()) return;
    const url = new URL(boot.original);
    const params = new URLSearchParams(url.hash.slice(1));
    const teamId = params.get('teamId'), gameId = params.get('gameId');
    let target;
    try { target = trackerArrivalTarget(teamId, gameId, mode); } catch { /* Invalid route. */ }
    if (!target || url.href !== url.origin + target) return boot.fail();

    const gameRoute = `/schedule/${encodeURIComponent(teamId)}/${encodeURIComponent(gameId)}?section=game`;
    const returnToGame = '/app/#' + gameRoute;
    const fail = (text) => boot.fail(text, returnToGame, 'Return to Game');
    let user, unsubscribe, timer, cleanup, revealed = false;
    const generation = boot.generation();
    const current = () => generation === boot.generation() && location.href === boot.original
        && user?.uid === auth.currentUser?.uid;
    const onOffline = () => { if (!revealed) fail(); };
    if (!boot.ready(() => {
        clearTimeout(timer);
        unsubscribe?.();
        window.removeEventListener('offline', onOffline);
        cleanup?.();
    })) return;
    window.addEventListener('offline', onOffline);
    async function bounded(operation) {
        const deadline = performance.now() + 15000;
        try {
            const value = await Promise.race([operation, new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Arrival timed out')), 15000);
            })]);
            if (!current() || navigator.onLine !== true || performance.now() >= deadline) throw new Error('Obsolete arrival');
            return value;
        } finally { clearTimeout(timer); }
    }
    function requireCurrent() {
        if (!current() || navigator.onLine !== true) throw new Error('Obsolete arrival');
    }
    try {
        if (navigator.onLine !== true) return fail();
        await bounded(new Promise((resolve, reject) => {
            unsubscribe = onAuthStateChanged(auth, (next) => {
                if (generation !== boot.generation()) return;
                if (user === undefined) { user = next; resolve(); }
                else if (user?.uid !== next?.uid) fail('Tracking unavailable.');
            }, reject);
        }));
        if (!user) {
            const next = new URLSearchParams({ next: gameRoute + '&tracker=' + mode });
            return boot.fail('Sign in to continue', '/app/#/auth?' + next, 'Sign in to continue');
        }
        let tracker;
        try { tracker = await bounded(loadTracker()); }
        catch { if (!boot.generation()) boot.fail(); return; }
        const { resolveMarkedSetup: setup, commitMarkedArrival: commit, retireMarkedArrival } = tracker;
        cleanup = retireMarkedArrival;
        const { verify, takeInputs } = createWebTrackerLaunchVerifier(boot.generation, { arrival: true });
        async function check(previous) {
            requireCurrent();
            const result = await bounded(verify({ teamId, gameId, mode, previous }));
            if (result.status !== 'verified') {
                fail(result.reason === 'denied' ? 'Tracking unavailable.'
                    : ['ineligible', 'changed', 'missing-setup'].includes(result.reason) ? 'Game changed.' : undefined);
                return null;
            }
            const inputs = result.destination === target && takeInputs(result);
            if (!inputs) throw new Error('Missing arrival inputs');
            const resolved = setup(inputs);
            if (!resolved) { fail('Game changed.'); return null; }
            return { result, inputs, resolved };
        }
        const first = await check();
        if (!first) return;
        requireCurrent();
        const [roster, opponent, fresh] = await bounded((async () => {
            const [roster, opponent] = await Promise.all([rosterFor(teamId), opponentFor(first.inputs.game.opponentTeamId)]);
            requireCurrent();
            return [roster, opponent, await rosterFor(teamId)];
        })());
        if (!same(roster.rows, fresh.rows, Timestamp)) return fail('Game changed.');
        const final = await check(first.result);
        if (!final) return;
        requireCurrent();
        try { requireNoBasketballWork(localStorage, teamId, gameId); }
        catch (error) { return fail(error.message === 'ineligible' ? 'Game changed.' : undefined); }
        requireCurrent();
        commit({ ...final.inputs, ...final.resolved, teamId, gameId, user, players: fresh.players, opponent });
        revealed = true;
        boot.reveal();
    } catch {
        if (generation === boot.generation() && location.href === boot.original) fail();
    }
}
