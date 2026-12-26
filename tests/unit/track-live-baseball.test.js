import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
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
    runInNewContext(source.slice(start, end), context);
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
