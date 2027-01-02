import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { applyOverlayGame, createOverlayState, reconcileOverlayLiveEvents } from '../../js/live-game-overlay-model.js';
import * as stateTools from '../../js/live-game-state.js';
import { buildMirroredGamePayload } from '../../js/shared-schedule-sync.js';
import { getTeamScorePair, calculateSeasonRecord } from '../../js/season-record.js';
import { persistLiveEpochWrites } from '../../js/live-aggregate-persistence.js';
import { getLiveStatsEpoch } from '../../js/live-aggregate-stats.js';
import { collectTournamentAdvancementPatches } from '../../js/tournament-brackets.js';
import { getBaseballSituationSummary } from '../../js/live-scorekeeping-baseball.js';
import { applyBaseballScorekeepingAction, createBaseballLiveState, getBaseballPeriodLabel, isBaseballScorekeepingSport } from '../../js/live-scorekeeping-baseball.js';
import { buildTrackLiveResumeState } from '../../js/track-live-state.js';

function readTrackLive() {
    return readFileSync(new URL('../../track-live.html', import.meta.url), 'utf8');
}

describe('track-live baseball scorekeeping wiring', () => {
    it('renders baseball controls and hides generic stat tables for baseball sports', () => {
        const source = readTrackLive();

        expect(source).toContain("import { applyBaseballScorekeepingAction, createBaseballLiveState");
        expect(source).toContain('id="baseballScorekeepingPanel"');
        expect(source).toContain('id="teamStatsPanel"');
        expect(source).toContain('id="opponentStatsPanel"');
        expect(source).toContain('isBaseballScorekeepingSport(liveSport)');
        expect(source).toContain('const allPeriodLabels = getSportPeriodLabels');
        expect(source).toContain('? allPeriodLabels');
        expect(source).not.toContain('.slice(0, gameState.isBaseballScorekeeping ? 8 : 5)');
        expect(source).toContain("teamStatsPanel.classList.toggle('hidden', gameState.isBaseballScorekeeping || volleyballMode || footballMode)");
        expect(source).toContain('data-baseball-action="ball"');
        expect(source).toContain('data-baseball-action="homeRun"');
    });

    it('publishes baseball live events through the existing live event flow', () => {
        const source = readTrackLive();

        expect(source).toContain("type: 'baseball'");
        expect(source).toContain("type: 'period_change'");
        expect(source).toContain("document.getElementById('period-selector')?.addEventListener('click'");
        expect(source).toContain('handlePeriodSelection(periodButton)');
        expect(source).toContain('baseballState: result.state');
        expect(source).toContain('situation: getBaseballSituationSummary(result.state)');
        expect(source).toContain('await addLogEntry(result.description');
    });
});

function setupUndo({ restored = false, sport = 'Baseball' } = {}) {
    const gameLog = [];
    const liveEvents = [];
    let baseballState = createBaseballLiveState();
    for (const action of ['walk', 'walk', 'walk', 'walk', 'out']) {
        const previousState = baseballState;
        const { state, description } = applyBaseballScorekeepingAction(previousState, action);
        baseballState = state;
        gameLog.unshift({ text: description, undoData: { type: 'baseball', previousState } });
        liveEvents.push({
            type: 'baseball',
            description,
            period: getBaseballPeriodLabel(state),
            createdAt: liveEvents.length + 1
        });
    }

    const context = {
        window: {},
        gameState: {
            gameLog: restored ? buildTrackLiveResumeState({ liveEvents }).gameLog : gameLog,
            isBaseballScorekeeping: isBaseballScorekeepingSport(sport),
            baseballState,
            currentPeriod: getBaseballPeriodLabel(baseballState),
            elapsed: 0
        },
        homeScore: baseballState.homeScore,
        awayScore: baseballState.awayScore,
        currentTeamId: 'test-team',
        currentGameId: 'test-game',
        currentGame: { isHome: true },
        currentUser: null,
        createBaseballLiveState,
        getBaseballPeriodLabel,
        alert: vi.fn(),
        updateActivePeriodButtons: vi.fn(),
        updateScoreDisplay: vi.fn(),
        renderBaseballScorekeeping: vi.fn(),
        renderGameLog: vi.fn(),
        scheduleScoreSync: vi.fn(),
        scheduleBaseballStateSync: vi.fn(),
        scheduleLiveHasData: vi.fn(),
        broadcastLiveEvent: vi.fn().mockResolvedValue(undefined),
        removeLiveNoteRecord: vi.fn()
    };
    const source = readTrackLive();
    // Run the page's real handler without initializing Firebase or the rest of the page.
    const start = source.indexOf('window.undoLogEntry = function (index)');
    const end = source.indexOf('function toMillis(value)', start);
    runInNewContext(boundaries() + source.slice(start, end), context);
    return context;
}

function expectRejectedUndo(context, index, warning) {
    const before = structuredClone(context.gameState);
    context.window.undoLogEntry(index);

    expect(context.alert).toHaveBeenCalledExactlyOnceWith(warning);
    expect(context.gameState).toEqual(before);
    expect([context.homeScore, context.awayScore]).toEqual([0, 1]);
    expect(context.gameState.baseballState).toMatchObject({
        outs: 1, bases: { first: true, second: true, third: true }
    });
    for (const effect of ['scheduleScoreSync', 'scheduleBaseballStateSync', 'scheduleLiveHasData',
        'broadcastLiveEvent', 'renderGameLog', 'updateActivePeriodButtons', 'updateScoreDisplay',
        'renderBaseballScorekeeping']) {
        expect(context[effect]).not.toHaveBeenCalled();
    }
}

describe('track-live baseball undo handler', () => {
    it.each([false, true])('rejects undo of the older scoring walk (restored: %s)', (restored) => {
        const context = setupUndo({ restored });
        expect(context.gameState.gameLog.slice(0, 2).map(({ text }) => text)).toEqual(['Out 1', 'Walk, 1 run scored']);
        expectRejectedUndo(context, 1, 'Undo plays from newest to oldest to keep the score, outs and bases accurate.');
    });

    it.each([false, true])('rejects the newest entry without prior state (restored: %s)', (restored) => {
        const context = setupUndo({ restored });
        if (!restored) delete context.gameState.gameLog[0].undoData.previousState;
        expectRejectedUndo(context, 0, 'This entry cannot be undone because its prior state is missing.');
    });

    it.each(['Baseball', 'Softball'])('undoes only the latest out in %s', (sport) => {
        const context = setupUndo({ sport });
        const remaining = context.gameState.gameLog.slice(1);
        context.window.undoLogEntry(0);

        expect(context.alert).not.toHaveBeenCalled();
        expect(context.gameState.gameLog).toEqual(remaining);
        expect([context.homeScore, context.awayScore]).toEqual([0, 1]);
        expect(context.gameState.baseballState).toMatchObject({
            outs: 0, bases: { first: true, second: true, third: true }
        });
        expect(context.broadcastLiveEvent).toHaveBeenCalledExactlyOnceWith('test-team', 'test-game',
            expect.objectContaining({
                type: 'undo', description: 'Undo: Out 1', baseballState: context.gameState.baseballState
            }));
    });

    it('still allows removing an older typed note', () => {
        const context = setupUndo();
        context.gameState.gameLog.push({
            text: 'Scorekeeper note',
            undoData: { type: 'note', liveNoteId: 'test-note', note: 'Scorekeeper note' }
        });
        context.window.undoLogEntry(5);

        expect(context.alert).not.toHaveBeenCalled();
        expect(context.removeLiveNoteRecord).toHaveBeenCalledWith('test-note', 'Scorekeeper note');
        expect(context.gameState.gameLog).toHaveLength(5);
    });
});

const source = readTrackLive();
const reportSource = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
const reportScore = new Function('game', 'getTeamScorePair',
    reportSource.match(/function resolveGameReportScoreView\(game = \{\}\) \{([\s\S]*?)\n        \}/)[1]);
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const boundaries = () => 'let revision = 0; const guard = { isPrivate: () => false, write: fn => fn(), canFinish: true };' +
    section('function privateEntry(', 'function generateEmailBody(') + section('function mayUndo(', 'function renderGameLog(') + section('function usesAwayBaseballScoreOrder(', 'function scheduleScoreSync()');

function tracker(game = { isHome: false }, sport = 'Baseball') {
    const dom = new JSDOM('<button id=finish-btn></button>' + section('<!-- Finish Game Modal -->', '<script type="module">'));
    const timers = [];
    const gameLog = [];
    const console = { warn: vi.fn(), error: vi.fn(), log: vi.fn() };
    const context = {
        document: dom.window.document, window: { location: {} }, console, game, currentGame: game,
        gameState: {
            isBaseballScorekeeping: isBaseballScorekeepingSport(sport), isRunning: true,
            elapsed: 1000, playerStats: { player: { pts: 9 } }, gameLog, opponentStats: {}
        },
        splitPlayerStatsByVisibility: (_, publicStats) => ({ publicStats }), currentConfig: {}, players: [{ id: 'player' }], homeScore: 0, awayScore: 0,
        currentTeamId: 'team', currentGameId: 'semi', currentUser: { uid: 'scorer' },
        updateScoreDisplay: vi.fn(), updateActivePeriodButtons: vi.fn(), renderBaseballScorekeeping: vi.fn(),
        renderGameLog: vi.fn(), scheduleBaseballStateSync: vi.fn(), scheduleLiveHasData: vi.fn(),
        addLogEntry: async (text, undoData) => gameLog.unshift({ text, undoData }),
        broadcastLiveEvent: vi.fn().mockResolvedValue(undefined), updateGame: vi.fn().mockResolvedValue(undefined),
        isVolleyballGame: () => false, liveSync: {}, setTimeout: callback => timers.push(callback),
        createBaseballLiveState, applyBaseballScorekeepingAction, getBaseballPeriodLabel,
        getBaseballSituationSummary, getTeamScorePair, alert: vi.fn()
    };
    runInNewContext(boundaries() +
        section('initializeTrackerScores(game);', 'gameState.footballState = createFootballLiveState(game.liveFootballState') +
        section('// Also load existing scores from aggregated stats', '\n            }\n\n            function mountIndependentControls') +
        section('function requireTrackingStarted()', 'function configureGoalSportControls()') +
        section('function scheduleScoreSync()', 'function buildOpponentStatsSnapshot()') +
        section('window.undoLogEntry = function (index)', 'function toMillis(value)'), context);
    return { context, document: context.document, flush: async () => {
        while (timers.length) await timers.shift()();
    } };
}

describe('track-live baseball score persistence', () => {
    it('starts a fresh visitor game at zero and stores its first HR team-first', async () => {
        const { context: c, flush } = tracker();
        expect([c.homeScore, c.awayScore]).toEqual([0, 0]);
        await c.recordBaseballAction('homeRun');
        await flush();
        expect([c.homeScore, c.awayScore]).toEqual([0, 1]);
        expect(c.updateGame).toHaveBeenCalledWith('team', 'semi', {
            homeScore: 1, awayScore: 0, scoreOrientation: 'team-opponent'
        });
        expect(c.broadcastLiveEvent).toHaveBeenCalledWith('team', 'semi', expect.objectContaining({
            homeScore: 1, awayScore: 0, baseballState: expect.objectContaining({ homeScore: 0, awayScore: 1 }),
            type: 'baseball', period: 'T1', baseballAction: 'homeRun', isOpponent: true,
            description: 'Home run, 1 run scored', createdBy: 'scorer', gameClockMs: 1000
        }));
    });

    it.each([
        ['Baseball', false], ['Baseball', true], ['Softball', false], ['Softball', true], ['Baseball', undefined]
    ])('scores both halves, undoes and reloads: %s isHome=%s', async (sport, isHome) => {
        const game = { isHome };
        const { context: c, flush } = tracker(game, sport);
        for (const action of ['homeRun', 'homeRun', 'out', 'out', 'out', 'homeRun']) {
            await c.recordBaseballAction(action);
            await flush();
        }
        const stored = (h, a) => isHome === false ? [a, h] : [h, a];
        function assertSaved(context, h, a) {
            const [homeScore, awayScore] = stored(h, a);
            expect(context.updateGame.mock.lastCall[2]).toMatchObject({ homeScore, awayScore });
            expect(context.broadcastLiveEvent.mock.lastCall[2]).toMatchObject({
                homeScore, awayScore, baseballState: { homeScore: h, awayScore: a }
            });
            expect([context.liveSync.lastSyncedHome, context.liveSync.lastSyncedAway]).toEqual([h, a]);
        }
        assertSaved(c, 1, 2);
        c.window.undoLogEntry(0);
        await flush();
        assertSaved(c, 0, 2);
        const reload = tracker({ ...game, ...c.updateGame.mock.lastCall[2], liveBaseballState: c.gameState.baseballState }, sport);
        expect(reload.context.gameState.baseballState).toMatchObject({ half: 'bottom', homeScore: 0, awayScore: 2 });
        await reload.context.recordBaseballAction('homeRun');
        await reload.flush();
        assertSaved(reload.context, 1, 2);
    });
});

const { serializePublicGame } = createRequire(import.meta.url)('../../functions/public-team-api-core.cjs');
const dbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
const mapperStart = dbSource.indexOf('function mapPublicGameProjection(');
const mapProjection = new Function('mapExactPublicDiamondEnvelope', `
    ${dbSource.slice(mapperStart, dbSource.indexOf('\n}', mapperStart) + 2)}
    return mapPublicGameProjection;
`)(() => null);

it.each([false, true])('keeps the visitor lead in either callback order (projected=%s)', async projected => {
    const team = { name: 'Visiting Owls', photoUrl: '/owls.png', sport: 'Baseball' };
    const game = { isHome: false, opponent: 'Host Foxes', opponentTeamPhoto: '/foxes.png',
        date: new Date('2026-01-01'), status: 'live', liveStatus: 'live', teamName: team.name, teamPhotoUrl: team.photoUrl };
    const { context: c, flush } = tracker(game);
    const docs = [];
    const plays = [];
    const projection = raw => projected ? mapProjection(serializePublicGame(raw), 'team') : raw;
    for (let i = 0; i < 2; i++) {
        await c.recordBaseballAction('homeRun');
        await flush();
        docs.push({ ...game, ...c.updateGame.mock.lastCall[2] });
        plays.push({ id: `hr-${i}`, createdAt: 1000 + i, ...c.broadcastLiveEvent.mock.lastCall[2] });
    }
    expect(buildMirroredGamePayload({ sourceGame: docs[1] })).toMatchObject({ isHome: true, homeScore: 0, awayScore: 2 });
    for (const eventFirst of [true, false]) {
        const state = createOverlayState({ team, game: projection(game) });
        const assertLead = runs => {
            const visitorIsAway = state.awayName === team.name;
            expect(visitorIsAway ? state.homeName : state.awayName).toBe(game.opponent);
            expect(visitorIsAway ? state.awayPhoto : state.homePhoto).toBe(team.photoUrl);
            expect(visitorIsAway ? [state.awayScore, state.homeScore] : [state.homeScore, state.awayScore]).toEqual([runs, 0]);
        };
        const deliver = rows => reconcileOverlayLiveEvents(state, rows, stateTools);
        if (eventFirst) deliver(plays.slice(0, 1));
        else applyOverlayGame(state, projection(docs[0]));
        assertLead(1);
        if (eventFirst) applyOverlayGame(state, projection(docs[0]), { preserveEventState: true });
        else deliver(plays.slice(0, 1));
        assertLead(1);
        expect(state.events.map(({ description, period }) => [description, period])).toEqual([['Home run, 1 run scored', 'T1']]);
        deliver(plays);
        applyOverlayGame(state, projection(docs[0]), { preserveEventState: true });
        assertLead(2);
        deliver([...plays, plays[1]]);
        assertLead(2);
        expect(state.events.map(({ id }) => id)).toEqual(['hr-1', 'hr-0']);
    }
});

it.each([
    [{}, {}], [{ homeScore: 0 }, { awayScore: 0 }], [{ awayScore: 0 }, { homeScore: 0 }]
])('preserves event identity, metadata and score field presence: %j', (input, output) => {
    const { context: c } = tracker();
    const metadata = { eventId: 'reset-id', createdBy: 'scorer', baseballState: { homeScore: 0, awayScore: 2 } };
    const original = Object.freeze({ ...metadata, ...input });
    const promise = c.broadcastTrackerLiveEvent('team', 'semi', original);
    expect(promise).toBe(c.broadcastLiveEvent.mock.results[0].value);
    const sent = c.broadcastLiveEvent.mock.lastCall[2];
    expect({ ...sent }).toStrictEqual({ ...metadata, ...output });
    expect(sent.baseballState).toBe(metadata.baseballState);
});

it('keeps local scores and recovers after independent game and event failures', async () => {
    const { context: c, flush } = tracker();
    c.updateGame.mockRejectedValueOnce(new Error('Offline score'));
    await c.recordBaseballAction('homeRun');
    await flush();
    expect(c.console.warn).toHaveBeenCalledWith('Failed to sync live scores:', expect.any(Error));
    expect(c.liveSync.lastSyncedAway).toBeUndefined();
    c.broadcastLiveEvent.mockRejectedValueOnce(new Error('Offline play'));
    await c.recordBaseballAction('homeRun');
    await flush();
    expect(c.console.warn).toHaveBeenCalledWith(expect.objectContaining({ message: 'Offline play' }));
    expect([c.homeScore, c.awayScore]).toEqual([0, 2]);
    await c.recordBaseballAction('homeRun');
    await flush();
    for (const spy of [c.updateGame, c.broadcastLiveEvent]) {
        expect(spy.mock.lastCall[2]).toMatchObject({ homeScore: 3, awayScore: 0 });
    }
    expect(c.liveSync.lastSyncedAway).toBe(3);
});

it.each([
    [{ isHome: false, homeScore: 3, awayScore: 1, opponentStats: {}, liveStartedAt: 1 }, [3, 1]],
    [{ isHome: false, homeScore: 3, awayScore: 1, opponentStats: {}, liveStartedAt: 1, sharedScheduleSourceTeamId: 'host' }, [1, 3]],
    [{ isHome: false, scoreOrientation: 'team-opponent', homeScore: 0, awayScore: null, liveBaseballState: { homeScore: 5, awayScore: 6 } }, [0, 0]]
])('loads the reader contract, not stale nested totals: %j', (game, scores) => {
    const { context: c } = tracker(game);
    expect([c.homeScore, c.awayScore]).toEqual(scores);
});

function finishTracker({
    isHome = false, failBatch = false, changedEpoch = false, sport = 'Softball', savedGames, gameId = 'semi'
} = {}) {
    const team = name => ({ sourceType: 'team', teamName: name });
    const result = outcome => ({ sourceType: 'game_result', gameId: 'semi', outcome });
    const bracket = (home, away) => ({
        bracketName: 'Fixture Cup', slotAssignments: { home, away }, custom: 'keep'
    });
    const semi = {
        id: 'semi', isHome, competitionType: 'tournament', status: 'live',
        tournament: bracket(team('Host Foxes'), team('Visiting Owls')),
        scoreOrientation: 'venue', homeScore: 0, awayScore: 2
    };
    const downstream = {
        id: 'final', competitionType: 'tournament', status: 'scheduled',
        tournament: bracket(result('winner'), result('loser'))
    };
    const unrelated = { id: 'unrelated', status: 'completed', scoreOrientation: 'venue', homeScore: 5, awayScore: 4 };
    const games = savedGames || new Map([semi, downstream, unrelated].map(game => [game.id, { ...game }]));
    const { context: c, document } = tracker(games.get(gameId), sport);
    c.currentGameId = gameId;
    const form = document.getElementById('finish-form');
    let submit;
    form.addEventListener = (_, callback) => { submit = callback; };
    const writeGame = (ref, patch) => Object.assign(games.get(ref.path.split('/').at(-1)), patch);
    const patches = [];
    Object.assign(c, {
        db: {}, isFinishing: false, liveState: {}, getLiveStatsEpoch, persistLiveEpochWrites,
        generateEmailBody: () => '', generateAIMatchReport: vi.fn(), isFootballTrackingConfig: () => false,
        finishSummaryDraft: { submit: () => ({}), consume: vi.fn() },
        doc: (_db, ...parts) => ({ path: parts.join('/') }),
        runTransaction: vi.fn(async (_db, callback) => callback({
            get: async () => ({ data: () => changedEpoch ? { ...semi, liveResetEventId: 'new-reset' } : games.get(gameId) }),
            update: writeGame
        })),
        collection: (_db, path) => path, query: path => path,
        getDocs: vi.fn(async () => ({ docs: [...games].map(([id, game]) => ({ id, data: () => ({ ...game }) })) })),
        collectTournamentAdvancementPatches,
        writeBatch: () => {
            const writes = [];
            return { update: (...args) => writes.push(args), commit: async () => {
                if (failBatch) throw new Error('Bracket unavailable');
                writes.forEach(args => { patches.push(args); writeGame(...args); });
            } };
        },
        setGameLiveStatus: vi.fn().mockResolvedValue(undefined)
    });
    // No roster stats or summaries are needed for this Finish fixture.
    c.players = [];
    c.gameState.playerStats = {};
    runInNewContext(section('// Finish Game Logic', "document.getElementById('startBtn').addEventListener"), c);
    const home = document.getElementById('finalHomeScore');
    const away = document.getElementById('finalAwayScore');
    const open = () => document.getElementById('finish-btn').click();
    const finish = () => form.checkValidity() ? submit({ preventDefault() {} }) : undefined;
    return { c, document, games, patches, unrelated, home, away, open, finish };
}

it.each([
    [false, 0, 2, 'Visiting Owls', 'Host Foxes'],
    [false, 1, 3, 'Visiting Owls', 'Host Foxes'],
    [false, 4, 1, 'Host Foxes', 'Visiting Owls'],
    [true, 4, 1, 'Host Foxes', 'Visiting Owls']
])('persists Finish once and fills real bracket slots (isHome=%s, %s–%s)', async (isHome, h, a, winner, loser) => {
    const { c, document, games, patches, unrelated, home, away, open, finish } = finishTracker({ isHome });
    open();
    expect([home.value, away.value]).toEqual(['0', '2']);
    expect([home.labels[0].textContent, away.labels[0].textContent]).toEqual(['Home Score', 'Away Score']);
    home.value = '5';
    document.getElementById('cancel-finish').click();
    open();
    expect([home.value, away.value]).toEqual(['0', '2']);
    for (const input of [home, away]) {
        const value = input.value;
        input.value = '';
        expect(finish()).toBeUndefined();
        input.value = value;
    }
    expect(c.runTransaction).not.toHaveBeenCalled();
    home.value = h;
    away.value = a;
    await Promise.all([finish(), finish()]);
    expect(c.runTransaction).toHaveBeenCalledTimes(1);
    const [homeScore, awayScore] = isHome ? [h, a] : [a, h];
    const saved = games.get('semi');
    expect(saved).toMatchObject({ status: 'completed', scoreOrientation: 'team-opponent', homeScore, awayScore,
        liveBaseballState: { homeScore: 0, awayScore: 2 } });
    expect(saved).not.toHaveProperty('teamScore');
    expect(saved).not.toHaveProperty('opponentScore');
    expect(reportScore(saved, getTeamScorePair)).toMatchObject({
        teamScore: homeScore, opponentScore: awayScore, isWin: homeScore > awayScore
    });
    expect(calculateSeasonRecord([saved])).toEqual({
        wins: Number(homeScore > awayScore), losses: Number(homeScore < awayScore), ties: 0
    });
    expect(patches.map(([ref]) => ref.path)).toEqual(['teams/team/games/semi', 'teams/team/games/final']);
    expect(games.get('final').tournament).toMatchObject({ bracketName: 'Fixture Cup', custom: 'keep',
        resolved: { homeTeamName: winner, awayTeamName: loser }
    });
    expect(games.get('unrelated')).toEqual(unrelated);
    expect(c.window.location.href).toContain('game.html');
});

it.each([true, false])('retains the existing Finish error boundary (changed epoch=%s)', async changedEpoch => {
    const { c, games, patches, open, finish } = finishTracker({ changedEpoch, failBatch: !changedEpoch });
    open();
    await finish();
    expect(games.get('semi').status).toBe(changedEpoch ? 'live' : 'completed');
    expect(c.getDocs).toHaveBeenCalledTimes(changedEpoch ? 0 : 1);
    expect(patches).toEqual([]);
    expect(c.window.location.href).toBeUndefined();
    expect(c.alert).toHaveBeenCalledWith(expect.stringContaining(changedEpoch ? 'reset changed' : 'Bracket unavailable'));
});

it.each([
    ['Softball', 'correct'], ['Softball', 'reversed'], ['Softball', 'batch rejected'],
    ['Baseball', 'correct'], ['Basketball', 'correct']
])('keeps %s bracket results on a separate Finish after %s advancement', async (sport, state) => {
    const first = finishTracker({ sport, failBatch: state === 'batch rejected' });
    const priorFinal = { matchupLabel: 'Host Foxes vs Visiting Owls', ready: true };
    if (state === 'batch rejected') {
        first.games.get('final').tournament.resolved = priorFinal;
        first.games.get('semi').tournament.resolved = {
            homeLabel: 'Host Foxes', awayLabel: 'Visiting Owls', homeTeamName: 'Host Foxes',
            awayTeamName: 'Visiting Owls', matchupLabel: 'Host Foxes vs Visiting Owls', ready: true
        };
    }
    first.open();
    const baseball = sport !== 'Basketball';
    first.home.value = baseball ? '1' : '3';
    first.away.value = baseball ? '3' : '1';
    await first.finish();
    expect(first.c.runTransaction).toHaveBeenCalledTimes(1);
    expect(first.c.getDocs).toHaveBeenCalledTimes(1);
    const { games } = first;
    const historical = structuredClone(games.get('semi'));
    expect(historical).toMatchObject({ status: 'completed', scoreOrientation: 'team-opponent', homeScore: 3, awayScore: 1 });
    const winner = 'Visiting Owls';
    const loser = 'Host Foxes';
    const final = games.get('final');
    if (state === 'batch rejected') {
        expect(final.tournament.resolved).toEqual(priorFinal);
        expect(first.c.window.location.href).toBeUndefined();
        expect(first.c.alert).toHaveBeenCalledWith(expect.stringContaining('Bracket unavailable'));
    } else {
        expect(final.tournament.resolved.matchupLabel).toBe(`${winner} vs ${loser}`);
    }
    if (state === 'reversed') {
        final.tournament.resolved = {
            ready: true, homeLabel: loser, awayLabel: winner,
            homeTeamName: loser, awayTeamName: winner, matchupLabel: `${loser} vs ${winner}`
        };
    }
    games.set('league', { id: 'league', isHome: true, status: 'live' });
    const later = finishTracker({ savedGames: games, gameId: 'league', sport: 'Basketball' });
    later.open();
    later.home.value = '2';
    later.away.value = '1';
    await later.finish();
    expect(later.c.runTransaction).toHaveBeenCalledTimes(1);
    expect(later.c.getDocs).toHaveBeenCalledTimes(1);
    expect(later.patches.map(([ref]) => ref.path)).toEqual(state === 'correct' ? [] : ['teams/team/games/final']);
    for (const [, patch] of later.patches) expect(Object.keys(patch)).toEqual(['tournament']);
    expect(games.get('semi')).toEqual(historical);
    expect(games.get('unrelated')).toEqual(first.unrelated);
    expect(final.tournament).toMatchObject({ custom: 'keep', slotAssignments: {
        home: { gameId: 'semi', outcome: 'winner' }, away: { gameId: 'semi', outcome: 'loser' }
    }, resolved: { homeTeamName: winner, awayTeamName: loser, matchupLabel: `${winner} vs ${loser}` } });
    expect(later.c.window.location.href).toContain('game.html');
    expect(collectTournamentAdvancementPatches([...games.values()])).toEqual([]);
});
