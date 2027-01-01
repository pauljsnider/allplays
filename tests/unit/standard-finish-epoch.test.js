import { snapshot, storeReader, loadedGuard } from '../helpers/classic-snapshots.js';
const guardSource = readFileSync(new URL('../../js/classic-player-stat-guard.js', import.meta.url), 'utf8');
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { commitStandardTrackerFinishData, resetStandardTrackerData } from '../../js/track-finish.js';
import { createFinishSummaryDraft } from '../../js/track-finish-summary.js';
import { persistLiveEpochWrites, resetLiveTrackerData } from '../../js/live-aggregate-persistence.js';
import { applyLiveAggregateTotals, getLiveStatsEpoch, readLiveStatsForWrite, liveStatsMetadata } from '../../js/live-aggregate-stats.js';

const gamePath = 'teams/t/games/g';
const playerPath = `${gamePath}/aggregatedStats/p`;
const privatePlayerPath = `${gamePath}/privatePlayerStats/p`;
function fixture({ before = () => {}, retry = () => false, game = { liveResetAt: 1000 } } = {}) {
    const documents = new Map([[gamePath, game]]);
    let calls = 0;
    const committed = [];
    const payload = {
        db: {}, doc: (_db, path, id) => ({ path: `${path}/${id}` }),
        teamId: 't', gameId: 'g', currentUserUid: 'coach', expectedEpoch: 'time:1000',
        serverTimestamp: () => 'server timestamp',
        players: [{ id: 'p', name: 'Player' }], columns: ['PTS'],
        playerStatsByPlayerId: { p: { pts: 12 } }, finalHome: 12, finalAway: 3,
        runTransaction: async (_db, callback) => {
            calls++;
            before(calls, documents);
            for (let attempt = 0; attempt < 2; attempt++) {
                const staged = [];
                let writing = false;
                await callback({
                    get: async ref => {
                        expect(writing).toBe(false);
                        const data = structuredClone(documents.get(ref.path));
                        return snapshot(ref, data);
                    },
                    set: (ref, data) => { writing = true; staged.push(['set', ref.path, data]); },
                    update: (ref, data) => { writing = true; staged.push(['update', ref.path, data]); },
                    delete: ref => { writing = true; staged.push(['delete', ref.path]); }
                });
                // Models the SDK discarding staged writes and retrying after a
                // conflicting game update; not a Firestore emulator assertion.
                if (retry(calls, attempt, documents)) continue;
                for (const [kind, path, data] of staged) {
                    if (kind === 'delete') documents.delete(path);
                    else documents.set(path, kind === 'update' ? { ...documents.get(path), ...data } : data);
                }
                committed.push(staged);
                return;
            }
            throw new Error('test retry exhausted');
        }
    };
    return { payload, documents, committed };
}
const reset = docs => docs.set(gamePath, { liveResetEventId: 'new-reset' });

describe('standard and Basketball Beta epoch-safe finish', () => {
    it.each([undefined, 'live'])('attributes first completion from %s, even with no plays', async status => {
        const f = fixture({ game: { liveResetAt: 1000, ...(status ? { status } : {}) } });
        await commitStandardTrackerFinishData({ ...f.payload, players: [] });
        expect(f.committed).toEqual([[['update', gamePath, expect.objectContaining({
            status: 'completed', completedBy: 'coach', completedAt: 'server timestamp'
        })]]]);
        expect(f.documents.get(gamePath)).not.toHaveProperty('completedByName');
    });

    it.each(['status', 'liveStatus'])('uses the latest %s on a transaction retry and preserves first attribution', async key => {
        const original = { completedBy: 'first-scorer', completedAt: 'first timestamp', completedByName: 'Original scorer' };
        const f = fixture({ retry: (_call, attempt, docs) => {
            if (attempt !== 0) return false;
            docs.set(gamePath, { ...docs.get(gamePath), [key]: 'completed', ...original });
            return true;
        } });
        let timestamps = 0;
        await commitStandardTrackerFinishData({ ...f.payload, players: [],
            serverTimestamp: () => { timestamps++; return 'new timestamp'; }
        });
        expect(timestamps).toBe(1);
        expect(f.documents.get(gamePath)).toMatchObject(original);
        for (const field of Object.keys(original)) expect(f.committed[0][0][2]).not.toHaveProperty(field);
    });

    it.each(['status', 'liveStatus'])('does not invent historical completion attribution for %s', async key => {
        const f = fixture({ game: { liveResetAt: 1000, [key]: 'completed' } });
        await commitStandardTrackerFinishData({ ...f.payload, players: [],
            serverTimestamp: () => { throw new Error('Unexpected timestamp'); }
        });
        expect(f.documents.get(gamePath)).not.toHaveProperty('completedBy');
        expect(f.documents.get(gamePath)).not.toHaveProperty('completedAt');
    });

    it.each([{ currentUserUid: undefined }, { currentUserUid: ' ' }, { serverTimestamp: undefined }])(
        'rejects invalid attribution dependencies before any writes: %j', async overrides => {
            const f = fixture({ before: () => { throw new Error('Unexpected transaction'); } });
            await expect(commitStandardTrackerFinishData({ ...f.payload, ...overrides })).rejects.toThrow('completion attribution');
        }
    );

    it.each([false, true])('saved totals survive live reopen and both viewers (Beta=%s)', async includeTimeMs => {
        const { payload, documents } = fixture();
        if (includeTimeMs) payload.playerStatsByPlayerId.p.time = 9000;
        documents.set(playerPath, { stats: { pts: 10 }, ...liveStatsMetadata({ liveResetAt: 1000 }) });
        await commitStandardTrackerFinishData({ ...payload, includeTimeMs });
        const row = documents.get(playerPath);
        expect(row).toMatchObject({ liveStatsVersion: 1, liveStatsEpoch: 'time:1000', stats: { pts: 12 } });
        expect(row.timeMs).toBe(includeTimeMs ? 9000 : undefined);
        expect(readLiveStatsForWrite(row, documents.get(gamePath))).toEqual({ pts: 12 });
        for (const mode of ['overlay', 'legacy']) {
            const state = { game: documents.get(gamePath), stats: {}, mode };
            applyLiveAggregateTotals(state, [{ id: 'p', ...row }]);
            expect(state.stats.p).toEqual({ pts: 12 });
            expect(state.aggregateTotalsStatus).toBe('ready');
        }
        await commitStandardTrackerFinishData({ ...payload, includeTimeMs });
        expect(documents.get(playerPath).stats.pts).toBe(12);
    });
    it('rejects a stale session before even saving its events', async () => {
        const f = fixture({ before: (_n, docs) => reset(docs) });
        await expect(commitStandardTrackerFinishData({ ...f.payload, gameLog: [{ text: 'stale' }] })).rejects.toThrow('reset changed');
        expect(f.committed).toHaveLength(0);
    });
    it('rejects an SDK retry after a reset and discards the first staged totals', async () => {
        const f = fixture({ retry: (_n, attempt, docs) => { if (attempt === 0) { reset(docs); return true; } return false; } });
        await expect(commitStandardTrackerFinishData(f.payload)).rejects.toThrow('reset changed');
        expect(f.documents.has(playerPath)).toBe(false);
        expect(f.committed).toHaveLength(0);
    });
    it('stops between stats chunks and never completes the reset game', async () => {
        const f = fixture({ before: (n, docs) => { if (n === 2) reset(docs); } });
        await expect(commitStandardTrackerFinishData({ ...f.payload,
            players: [{ id: 'p', name: 'P' }, { id: 'q', name: 'Q' }], maxAggregatedStatsBatchWrites: 2
        })).rejects.toThrow('reset changed');
        expect(f.committed).toHaveLength(1);
        expect(f.documents.has(`${gamePath}/aggregatedStats/q`)).toBe(false);
        expect(f.documents.get(gamePath).status).toBeUndefined();
        expect(readLiveStatsForWrite(f.documents.get(playerPath), f.documents.get(gamePath))).toEqual({});
    });
    it('checks the final game transaction, including zero-player games', async () => {
        const f = fixture({ before: (n, docs) => { if (n === 2) reset(docs); } });
        await expect(commitStandardTrackerFinishData(f.payload)).rejects.toThrow('reset changed');
        expect(f.documents.get(gamePath).status).toBeUndefined();
        const empty = fixture({ before: (_n, docs) => reset(docs) });
        await expect(commitStandardTrackerFinishData({ ...empty.payload, players: [] })).rejects.toThrow('reset changed');
        expect(empty.committed).toHaveLength(0);
    });
    it('preserves ambiguous untagged history without certifying it', async () => {
        const f = fixture(); f.documents.set(playerPath, { stats: { pts: 99 } });
        await expect(commitStandardTrackerFinishData(f.payload)).rejects.toThrow('unknown reset epoch');
        expect(f.documents.get(playerPath)).toEqual({ stats: { pts: 99 } });
        expect(f.committed).toHaveLength(0);
    });
    it('rejects a concurrently created ambiguous private row without certifying or deleting it', async () => {
        const f = fixture({ before: (call, docs) => {
            if (call === 1) docs.set(privatePlayerPath, { stats: { effort: 99 } });
        } });
        await expect(commitStandardTrackerFinishData(f.payload)).rejects.toThrow('unknown reset epoch');
        expect(f.documents.get(privatePlayerPath)).toEqual({ stats: { effort: 99 } });
        expect(f.committed).toHaveLength(0);
    });
    it.each(['../../track.html', '../../js/track-basketball.js'])('pins %s to the loaded session, not a newly fetched reset', path => {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        if (path.endsWith('track.html')) {
            const submit = source.slice(source.indexOf("finishForm.addEventListener('submit'"));
            expect(submit.indexOf('const game = currentGame;')).toBeLessThan(submit.indexOf('const epoch = getLiveStatsEpoch(game);'));
            expect(submit.indexOf('const epoch = getLiveStatsEpoch(game);')).toBeGreaterThan(-1);
            expect(submit.indexOf('const epoch = getLiveStatsEpoch(game);')).toBeLessThan(submit.indexOf('await op.check()'));
            expect(submit).toContain('expectedEpoch: epoch');
            expect(source).toContain('runTransaction: visitTransaction(scope)');
            expect(submit).toContain('runTransaction: op.transaction');
        } else {
            const submit = source.slice(source.indexOf('async function saveAndComplete()'), source.indexOf('function copyEmailToClipboard()'));
            expect(submit).toContain('const game = currentGame;');
            expect(submit).toContain('expectedEpoch: getLiveStatsEpoch(game)');
            expect(submit).toContain('runTransaction: op.transaction');
            expect(guardSource).toContain('await write(() => runTransaction(database, async tx => {');
        }
        expect(source).toContain('guard.load(game,');
        expect(guardSource).toContain('readLiveStatsForWrite(data, game)');
        expect(source).not.toContain('expectedEpoch: getLiveStatsEpoch(latestGame)');
    });
});


describe('standard/Beta reset publication', () => {
    function resetPayload(f) {
        return { ...f.payload, resetEventId: 'fresh', resetAt: 2000,
            collection: (_db, path) => ({ path }),
            getDocs: async ref => ({ docs: [...f.documents.keys()].filter(path => path.startsWith(ref.path + '/'))
                .map(path => ({ ref: { path } })) }) };
    }
    it('advances the epoch after cleanup and refuses a pre-reset finish', async () => {
        const f = fixture({ game: { liveResetAt: 1000, status: 'completed', completedBy: 'first', completedAt: 'old timestamp' } });
        f.documents.set(playerPath, { stats: { pts: 12 }, ...liveStatsMetadata({ liveResetAt: 1000 }) });
        const patch = await resetStandardTrackerData(resetPayload(f));
        expect(patch.liveResetEventId).toBe('fresh');
        expect(f.documents.has(playerPath)).toBe(false);
        await expect(commitStandardTrackerFinishData(f.payload)).rejects.toThrow('reset changed');
        await commitStandardTrackerFinishData({ ...f.payload, expectedEpoch: 'id:fresh',
            playerStatsByPlayerId: { p: { pts: 3 } },
            gameLog: [{ text: 'Fresh play', time: '00:05', period: '1' }] });
        expect(f.documents.get(gamePath)).toMatchObject({ completedBy: 'coach', completedAt: 'server timestamp' });
        expect(f.documents.get(playerPath).stats).toEqual({ pts: 3 });
        expect(f.documents.get(gamePath + '/events/finish-log-000001').text).toBe('Fresh play');
        expect(f.documents.get(playerPath).liveStatsEpoch).toBe('id:fresh');
    });
    it('publishes the reset epoch before cleanup so an old finish cannot recreate deleted rows', async () => {
        const f = fixture();
        const oldFinish = { ...f.payload, gameLog: [{ text: 'old-session score' }] };
        f.documents.set(playerPath, { stats: { pts: 4 }, ...liveStatsMetadata({ liveResetAt: 1000 }) });
        const payload = resetPayload(f);
        const getDocs = payload.getDocs;
        payload.getDocs = async ref => {
            const snapshot = await getDocs(ref);
            if (ref.path.endsWith('/events')) {
                await expect(commitStandardTrackerFinishData(oldFinish)).rejects.toThrow('reset changed');
            }
            return snapshot;
        };

        const patch = await resetStandardTrackerData(payload);

        expect(patch).toMatchObject({ liveResetEventId: 'fresh', status: 'scheduled', summary: '' });
        expect(f.documents.has(`${gamePath}/events/finish-log-000001`)).toBe(false);
        expect(f.documents.has(playerPath)).toBe(false);
        expect(f.documents.get(gamePath)).toMatchObject({
            liveResetEventId: 'fresh', homeScore: 0, awayScore: 0,
            opponentStats: {}, status: 'scheduled', summary: ''
        });
    });
    it('preserves a current-epoch private save that replaces a captured cleanup row', async () => {
        const f = fixture({ before: (call, docs) => {
            if (call === 2) {
                docs.set(privatePlayerPath, {
                    stats: { effort: 8 },
                    liveStatsVersion: 1,
                    liveStatsEpoch: 'id:fresh'
                });
            }
        } });
        f.documents.set(privatePlayerPath, { stats: { effort: 3 } });

        await resetStandardTrackerData(resetPayload(f));

        expect(f.documents.get(privatePlayerPath)).toEqual({
            stats: { effort: 8 },
            liveStatsVersion: 1,
            liveStatsEpoch: 'id:fresh'
        });
    });
    it('cannot delete new-epoch rows when another reset wins between cleanup chunks', async () => {
        const f = fixture({ before: (n, docs) => {
            if (n === 2) {
                reset(docs);
                docs.set(`${gamePath}/aggregatedStats/p450`, { stats: { pts: 44 }, liveStatsVersion: 1, liveStatsEpoch: 'id:new-reset' });
            }
        } });
        for (let i = 0; i < 451; i++) f.documents.set(`${gamePath}/aggregatedStats/p${i}`, { stats: { pts: 1 } });
        await expect(resetStandardTrackerData(resetPayload(f))).rejects.toThrow('reset changed');
        expect(f.documents.get(`${gamePath}/aggregatedStats/p450`).stats.pts).toBe(44);
        expect(f.documents.get(gamePath).liveResetEventId).toBe('new-reset');
    });
    it('refuses ambiguous private totals on reopen instead of silently clearing them', () => {
        const game = { liveResetAt: 1000 };
        expect(readLiveStatsForWrite({ stats: { pts: 12 }, ...liveStatsMetadata(game) }, game)).toEqual({ pts: 12 });
        expect(() => readLiveStatsForWrite({ stats: { effort: 7 } }, game)).toThrow('unknown reset epoch');
        const beta = readFileSync(new URL('../../js/track-basketball.js', import.meta.url), 'utf8');
        expect(beta).toContain('beta: true');
        expect(guardSource).toContain("list('privatePlayerStats')");
        expect(guardSource).toContain('for (const source of [pub, companion])');
        expect(guardSource).toContain('readLiveStatsForWrite(data, game)');
    });
    it('publishes Live Tracker start-over before scanning and preserves accepted current-epoch rows', async () => {
        const f = fixture();
        const liveEventPath = `${gamePath}/liveEvents/old-live`;
        f.documents.set(playerPath, { stats: { pts: 4 }, ...liveStatsMetadata({ liveResetAt: 1000 }) });
        f.documents.set(privatePlayerPath, { stats: { effort: 3 } });
        f.documents.set(liveEventPath, { type: 'stat' });
        let staleFinishRejected = false;
        const collectionRefs = ['events', 'aggregatedStats', 'privatePlayerStats', 'liveEvents']
            .map(name => ({ path: `${gamePath}/${name}` }));
        const patch = await resetLiveTrackerData({
            db: f.payload.db,
            runTransaction: f.payload.runTransaction,
            gameRef: { path: gamePath },
            collectionRefs,
            getDocs: async ref => {
                expect(f.documents.get(gamePath).liveResetEventId).toBe('live-fresh');
                if (ref.path.endsWith('/events')) {
                    await expect(commitStandardTrackerFinishData({ ...f.payload,
                        gameLog: [{ text: 'stale finish' }]
                    })).rejects.toThrow('reset changed');
                    await expect(persistLiveEpochWrites({
                        db: f.payload.db,
                        runTransaction: f.payload.runTransaction,
                        gameRef: { path: gamePath },
                        expectedEpoch: 'time:1000',
                        writes: [{ kind: 'set', ref: { path: `${gamePath}/liveEvents/delayed-old` }, data: { type: 'stat' } }]
                    })).rejects.toThrow('reset changed');
                    staleFinishRejected = true;
                }
                if (ref.path.endsWith('/privatePlayerStats')) {
                    f.documents.set(privatePlayerPath, {
                        stats: { effort: 9 }, liveStatsVersion: 1, liveStatsEpoch: 'id:live-fresh'
                    });
                }
                return { docs: [...f.documents.keys()]
                    .filter(path => path.startsWith(`${ref.path}/`))
                    .map(path => ({ ref: { path } })) };
            },
            expectedEpoch: 'time:1000',
            resetEventId: 'live-fresh',
            resetAt: 3000,
            gamePatch: {
                homeScore: 0, awayScore: 0, status: 'scheduled', summary: '',
                liveStatus: 'scheduled', liveHasData: false, opponentStats: {}
            }
        });

        expect(staleFinishRejected).toBe(true);
        expect(patch).toMatchObject({ liveResetEventId: 'live-fresh', status: 'scheduled', summary: '' });
        expect(f.documents.has(playerPath)).toBe(false);
        expect(f.documents.has(liveEventPath)).toBe(false);
        expect(f.documents.get(privatePlayerPath)?.stats.effort).toBe(9);
        expect(f.documents.get(gamePath)).toMatchObject({
            liveResetEventId: 'live-fresh', homeScore: 0, awayScore: 0,
            status: 'scheduled', summary: '', liveStatus: 'scheduled', liveHasData: false
        });
        const liveTracker = readFileSync(new URL('../../js/live-tracker.js', import.meta.url), 'utf8');
        expect(liveTracker).toContain('const resetPatch = await resetLiveTrackerData({');
        expect(liveTracker.indexOf('const resetPatch = await resetLiveTrackerData({')).toBeLessThan(
            liveTracker.indexOf("await broadcastResetEvent('Tracker reset before restart. Live viewer state cleared.');")
        );
    });
    it.each(['../../track.html', '../../js/track-basketball.js'])('uses guarded reset and updates local epoch only after success in %s', path => {
        const source = readFileSync(new URL(path, import.meta.url), 'utf8');
        expect(guardSource).toContain('await resetStandardTrackerData(');
        const resetCall = source.indexOf('await scope.guard.reset()');
        expect(resetCall).toBeGreaterThan(0);
        const patch = source.indexOf(path.endsWith('track.html') ? 'Object.assign(game, data.patch)' : 'Object.assign(currentGame, data.patch)', resetCall);
        expect(patch).toBeGreaterThan(resetCall);
        if (path.endsWith('track.html')) expect(source.slice(resetCall, patch)).toContain('if (!owns(scope)) return;');
    });
});

// Run the shipped handlers against the same synthetic store as the epoch tests.
async function trackerFixture(beta, { existing = true, confirmClear = true, before, opponentStats = {
    opp1: { name: 'Opponent A', number: '7', shots: 2, retired: 9, ...(beta ? { fouls: 3 } : {}) },
    opp2: { name: 'Opponent B', number: '12', shots: 4 }
} } = {}) {
    const f = fixture({ before, game: { status: 'completed', liveResetAt: 1000, opponentStats, statTrackerConfigId: 'test' } });
    f.documents.set('teams/t/statTrackerConfigs/test', { columns: ['SHOTS'],
        statDefinitions: [{ id: 'effort', scope: 'player', visibility: 'private', acronym: 'EFFORT' }] });
    const game = structuredClone(f.documents.get(gamePath));
    if (existing) {
        f.documents.set(`${gamePath}/events/old`, {});
        f.documents.set(playerPath, { stats: { shots: 5 }, ...liveStatsMetadata(game) });
        f.documents.set(privatePlayerPath, { stats: { effort: 3 }, ...liveStatsMetadata(game) });
    }
    const source = readFileSync(new URL(beta ? '../../js/track-basketball.js' : '../../track.html', import.meta.url), 'utf8');
    const slice = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
    const nodes = {};
    const node = (key) => nodes[key] ??= {
        textContent: '0', value: '0', disabled: false, inert: false,
        classList: { add() {}, remove() {}, contains: () => !['finish-modal', 'panelFin'].includes(key) },
        addEventListener(event, fn) { this[event] = fn; }
    };
    const playerStats = { p: { shots: 5, time: 72000 } };
    const standard = { playerNotes: {}, elapsed: 0, playerStats, opponentStats: structuredClone(opponentStats),
        playerParticipationByPlayerId: { p: ['Q1'] }, gameLog: [] };
    const basketball = { clock: 0, stats: playerStats, home: 0, away: 0, log: [], subs: ['old'],
        onCourt: ['p'], history: ['old'], subQueue: ['old'], pendingOut: 'p', pendingIn: 'q',
        opp: Object.entries(opponentStats).map(([id, { name, number, ...stats }]) => ({ id, name, number, stats }))
    };
    const alerts = [];
    const sdk = storeReader(f.documents);
    const io = { getDocs: sdk.getDocsFromServer, getGame: async () => f.documents.get(gamePath) };
    const guard = await loadedGuard(game, { ...sdk, beta, runTransaction: f.payload.runTransaction,
        getDocFromServer: async ref => ref.path === gamePath ? snapshot(ref, await io.getGame()) : sdk.getDocFromServer(ref),
        getDocsFromServer: ref => io.getDocs(ref), resetStandardTrackerData });
    const context = {
        ...f.payload, guard, renderStatsTable() {}, renderLive() {}, isPointsColumn: () => false, currentTeamId: 't', currentGameId: 'g', currentUser: { uid: 'coach' },
        currentGame: game, currentConfig: { columns: ['SHOTS'] }, roster: f.payload.players,
        collection: (_db, path) => ({ path }), getDocs: ref => io.getDocs(ref), getGame: () => io.getGame(),
        getLiveStatsEpoch, resetStandardTrackerData, commitStandardTrackerFinishData,
        isCancelledGame: () => false, confirm: () => confirmClear, alert: message => alerts.push(message),
        document: { getElementById: node, querySelector: node, querySelectorAll: () => [] },
        q: node, els: new Proxy({}, { get: (_, key) => node(key) }),
        gameState: standard, state: basketball, opponentPlayers: basketball.opp.map(({ id, name }) => ({ id, name })),
        finishSummaryDraft: createFinishSummaryDraft(node(beta ? 'notesFinal' : 'gameSummary'), node('summaryCheck')),
        deleteDoc: () => { throw new Error('Unexpected Cancel'); }, window: { location: {} }, renderOpponentTable() {}, renderGameLog() {}, renderAll() {}, renderFinish() {},
        updateScoreDisplay() {}, updateTimer() {}, renderQueue() {}, updateSubsButton() {}, setSubMode() {},
        closeSubModal() { basketball.pendingIn = basketball.pendingOut = null; },
        isScoringStatKey: () => false,
        addLogEntry: (text, undoData) => standard.gameLog.unshift({ text, undoData }), setInterval: () => 0, tick() {},
        pauseTimer() { basketball.running = false; }, updateEmailPreview() {},
        resolveFinalScoreForCompletion: ({ requestedHome, requestedAway }) => ({ home: requestedHome, away: requestedAway })
    };
    const code = beta
        ? slice('function installTotals(', 'async function init(') + slice('function statDefaults(', 'let subSequence') +
          slice('let trackerBusy', 'function tick()') +
          slice('async function saveAndComplete()', 'function copyEmailToClipboard') +
          'return { start: startStop, pause: startStop, finish: saveAndComplete };'
        : slice('window.updateOpponentName =', 'let trackerBusy') +
          slice('let trackerBusy', 'function updateTimer()') +
          slice('function getGameTime()', 'async function addLogEntry') +
          slice('window.undoLogEntry =', 'function generateEmailBody(') +
          slice("finishForm.addEventListener('submit'", "document.getElementById('startBtn').addEventListener") +
          'trackerReady = true; return { start: startTimer, pause: stopTimer, reset: resetTimer, cancel: cancelGame, edit: window.updateOpponentName, shot: window.incrementStat, undo: window.undoLogEntry, finish: () => finishForm.submit({ preventDefault() {} }) };';
    const handlers = new Function(...Object.keys(context), `
        let homeScore = 0, awayScore = 0, isFinishing = false, finishSubmissionActive = false, reportTimeout;
        const visit = { ready: true, guard, teamId: currentTeamId, gameId: currentGameId, uid: currentUser.uid };
        const owns = scope => visit === scope;
        const assertVisit = scope => { if (!owns(scope)) throw Error('Unexpected visit'); };
        ${beta ? '' : slice('function visitTransaction(', 'function retireVisit(')}
        const finishForm = document.getElementById('finish-form'), modal = document.getElementById('finish-modal');
        function setFinishSubmissionActive(active) { finishSubmissionActive = active; setTrackerBusy(active); }
        ${code}
    `)(...Object.values(context));
    return { ...f, ...handlers, guard, game, standard, basketball, alerts, io, node, draft: context.finishSummaryDraft };
}

describe('tracker clear and same-tab completion', () => {
    it.each(['reset', 'standard', 'beta'])('%s saves only the new baseline, including editable opponent identities', async mode => {
        const f = await trackerFixture(mode === 'beta');
        const lateSummary = f.draft.startAI(() => {});
        f.node(mode === 'beta' ? 'notesFinal' : 'gameSummary').value = 'Old draft';
        await (mode === 'reset' ? f.reset() : f.start());
        if (mode === 'reset') await f.start();
        expect(lateSummary.accept('Old AI result')).toBe(false);
        expect(f.node(mode === 'beta' ? 'notesFinal' : 'gameSummary').value).toBe('');
        await f.finish();

        expect(f.documents.get(gamePath).opponentStats).toEqual({
            opp1: { name: 'Opponent A', number: '7', shots: 0, ...(mode === 'beta' ? { fouls: 0 } : {}) },
            opp2: { name: 'Opponent B', number: '12', shots: 0, ...(mode === 'beta' ? { fouls: 0 } : {}) }
        });
        expect(f.documents.has(privatePlayerPath)).toBe(false);
        expect(f.documents.get(playerPath)?.stats.shots || 0).toBe(0);
        if (mode === 'beta') {
            expect(f.documents.get(playerPath).timeMs).toBe(0);
            expect(f.basketball).toMatchObject({ onCourt: ['p'], history: [], subs: [], subQueue: [],
                pendingIn: null, pendingOut: null, scoreLogIsComplete: true });
        }
    });
});

describe.each(['standard', 'beta'])('%s tracker operations', mode => {
    const beta = mode === 'beta';
    const create = options => trackerFixture(beta, options);
    const running = f => beta ? f.basketball.running : f.standard.isRunning;
    const controls = f => f.node(beta ? 'main' : 'standard-tracker');

    it.each([true, false])('rechecks activity after queued play before cold Start (activity=%s)', async activity => {
        const f = await create({});
        const log = beta ? f.basketball.log : f.standard.gameLog;
        const pending = f.guard.intent(['shots'], () => {
            if (activity) log.push({ text: 'Play' });
        });
        const starting = f.start();
        await pending;
        await starting;
        expect(running(f)).toBe(true);
        expect(Boolean(f.game.liveResetEventId)).toBe(!activity);
        expect(f.alerts).toEqual([]);
    });

    it.each(['ordinary', 'declined', 'reopened'])('preserves saved totals on %s completion', async scenario => {
        const f = await create({ existing: scenario !== 'ordinary', confirmClear: false });
        if (scenario !== 'reopened') await f.start();
        if (scenario === 'ordinary') {
            expect(running(f)).toBe(true);
            await f.pause();
            await f.start();
            expect(running(f)).toBe(true);
        } else {
            expect(running(f)).toBeFalsy();
        }
        expect(f.committed).toHaveLength(0);
        expect(controls(f).inert).toBe(false);
        await f.finish();
        expect(f.alerts).toEqual([]);
        expect(f.committed.length).toBeGreaterThan(0);
        expect(f.documents.get(gamePath)).toMatchObject({
            liveResetAt: 1000, opponentStats: { opp1: { shots: 2 }, opp2: { shots: 4 } }
        });
        if (beta) {
            expect(f.documents.get(gamePath).opponentStats.opp1.fouls).toBe(3);
            expect(f.documents.get(playerPath).timeMs).toBe(72000);
        }
    });

    it.each(['read', 'cleanup'])('blocks overlapping actions during %s and applies success once', async phase => {
        const f = await create();
        const getDocs = f.io.getDocs;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        let enter;
        const entered = new Promise(resolve => { enter = resolve; });
        f.io.getDocs = async ref => {
            const isCleanup = !!f.documents.get(gamePath).liveResetEventId;
            if (ref.path.endsWith('/events') && isCleanup === (phase === 'cleanup')) {
                enter();
                await pending;
            }
            return getDocs(ref);
        };
        const start = f.start();
        await entered;

        expect(controls(f).inert).toBe(true);
        expect(running(f)).toBeFalsy();
        await f.start();
        await f.reset?.();
        await f.cancel?.();
        await f.finish();
        expect(f.committed).toHaveLength(phase === 'cleanup' ? 1 : 0);
        expect(f.game.liveResetEventId).toBeUndefined();

        release();
        await start;
        expect(running(f)).toBe(true);
        expect(controls(f).inert).toBe(false);
        expect(f.game.liveResetEventId).toBe(f.documents.get(gamePath).liveResetEventId);
        expect(f.committed).toHaveLength(3); // Publish epoch, delete captured rows, finalize.
    });

    it('blocks Start, Reset and Cancel while Finish reads the game', async () => {
        const f = await create();
        let release;
        const fresh = f.io.getGame;
        f.io.getGame = () => new Promise(resolve => { f.io.getGame = fresh; release = resolve; });
        const finish = f.finish();
        expect(controls(f).inert).toBe(true);
        await f.start();
        await f.reset?.();
        await f.cancel?.();
        expect(f.committed).toHaveLength(0);
        expect(running(f)).toBeFalsy();
        release(f.documents.get(gamePath));
        await finish;
        expect(f.alerts).toEqual([]);
        expect(f.committed.length).toBeGreaterThan(0);
        expect(f.documents.get(gamePath).opponentStats.opp1.shots).toBe(2);
    });

    it.each(['read', 'cleanup'])('keeps the old data and requires reload after failed %s', async phase => {
        const f = await create();
        const getDocs = f.io.getDocs;
        f.io.getDocs = async ref => {
            if (phase === 'read' || f.documents.get(gamePath).liveResetEventId) throw Error('Offline');
            return getDocs(ref);
        };
        await f.start();
        expect(f.alerts).toEqual(['Error resetting game: Offline Reload before trying again.']);
        expect(running(f)).toBeFalsy();
        expect(f.game.liveResetEventId).toBeUndefined();
        expect(beta ? f.basketball.opp[0].stats.shots : f.standard.opponentStats.opp1.shots).toBe(2);
        await f.start();
        await f.finish();
        expect(f.committed).toHaveLength(phase === 'cleanup' ? 1 : 0);
        if (phase === 'cleanup') {
            await expect(commitStandardTrackerFinishData(f.payload)).rejects.toThrow('reset changed');
            expect(f.documents.get(gamePath).opponentStats).toEqual({});
        }
    });
});

it('declining Standard Reset does not change the game or its draft', async () => {
    const f = await trackerFixture(false, { confirmClear: false });
    f.node('gameSummary').value = 'Draft';
    await f.reset();
    expect(f.committed).toHaveLength(0);
    expect(f.node('gameSummary').value).toBe('Draft');
    expect(f.standard.opponentStats.opp1.shots).toBe(2);
});

it('does not clear Standard local state when the reset write is refused', async () => {
    const f = await trackerFixture(false, { before: () => { throw Error('Permission denied'); } });
    f.node('gameSummary').value = 'Draft';
    await f.reset();
    expect(f.alerts).toEqual(['Error resetting game: Permission denied Reload before trying again.']);
    expect(f.committed).toHaveLength(0);
    expect(f.game.liveResetEventId).toBeUndefined();
    expect(f.node('gameSummary').value).toBe('Draft');
    expect(f.standard.opponentStats.opp1.shots).toBe(2);
});

it.each([false, true])('saves only the new Standard shot after adding a row (undo=%s)', async undo => {
    const f = await trackerFixture(false);
    await f.reset();
    await f.start();
    f.node('addOpponentBtn').click();
    f.edit('opp1', 'Renamed synthetic opponent');
    await f.shot('opp1', 'shots', 1, true);
    if (undo) f.undo(0);
    await f.finish();

    const { opp1, opp2, ...added } = f.documents.get(gamePath).opponentStats;
    expect(opp1).toEqual({ name: 'Renamed synthetic opponent', number: '7', shots: undo ? 0 : 1 });
    expect(opp2).toEqual({ name: 'Opponent B', number: '12', shots: 0 });
    expect(Object.values(added)).toEqual([{ name: '', number: '', shots: 0 }]);
});
