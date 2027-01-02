// @vitest-environment jsdom
import { loadedGuard } from '../helpers/classic-snapshots.js';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLiveStatsEpoch } from '../../js/live-aggregate-stats.js';
import { resolveSummaryRecipient } from '../../js/live-tracker-email.js';
import { executeFinishNavigationPlan } from '../../js/live-tracker-finish.js';
import { resolveFinalScoreForCompletion } from '../../js/live-tracker-integrity.js';
import { commitFinishPlan, isTransientFinalizationFailure, runSaveAndCompleteWorkflow } from '../../js/live-tracker-save-complete.js';
import { createFinishSummaryDraft } from '../../js/track-finish-summary.js';

const guard = await loadedGuard({ status: 'scheduled' });
const gameUrl = 'game.html#teamId=team-test&gameId=game-test';
const summary = 'Late rally & strong defense!';
const teamName = 'Home Club (Blue & Gold)';
const opponent = 'Away Club + Juniors';
const loginAddress = 'fixture-login@example.invalid';
const teamAddress = 'fixture-team@example.invalid';
const noop = () => {};
const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

function section(text, start, end) {
    const from = text.indexOf(start);
    const to = text.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error('Could not locate ' + start);
    return text.slice(from, to);
}

function makeHarness(page) {
    const modal = page === 'track-live';
    const live = page === 'live-tracker';
    const markup = source(page + '.html');
    document.body.innerHTML = new DOMParser().parseFromString(markup, 'text/html').body.innerHTML;
    const script = modal ? markup : source('js/' + page + '.js');
    const get = id => document.getElementById(id);
    const email = get(modal ? 'sendEmailCheckbox' : 'finish-send-email');
    const notes = get(modal ? 'gameSummary' : 'notes-final');
    const score = get(modal ? 'finalHomeScore' : 'home-final');
    const write = vi.fn(async () => {});
    const advance = vi.fn(async () => {});
    const firstNavigation = Promise.withResolvers();
    const navigate = vi.fn(() => firstNavigation.resolve());
    const schedule = vi.fn(setTimeout);
    const alert = vi.fn();
    const liveState = {};
    const preview = get(modal ? 'emailPreview' : 'email-text');
    const bindings = {
        ...(modal && { guard: { ...guard, write: fn => fn(), isPrivate: () => false } }),
        visit: { ready: true, guard, teamId: 'team-test', gameId: 'game-test', uid: 'fixture' }, owns: scope => scope.guard === guard,
        document, window: { location: { set href(url) { navigate(url); } } }, setTimeout: schedule,
        arrivalBoot: undefined, markedSnapshotRetry: null, markedPlayable: () => true, runTrackerTransaction: noop,
        alert, console: { log: noop, warn: noop, error: noop },
        currentTeamId: 'team-test', currentGameId: 'game-test',
        currentTeam: { name: teamName, notificationEmail: teamAddress },
        currentGame: { opponent, isHome: true }, currentUser: { uid: 'fixture', email: loginAddress },
        currentConfig: { columns: [] }, roster: [], db: {}, runTransaction: noop, serverTimestamp: noop,
        doc: (_db, ...parts) => parts.join('/'), collection: noop, query: noop,
        getLiveStatsEpoch, resolveFinalScoreForCompletion, resolveSummaryRecipient,
        formatClock: () => '00:00', getGameTime: () => '00:00', resolveOpponentDisplayName: game => game.opponent,
        resolveFinalScore: value => Number(value), liveState,
        state: { home: 3, away: 1, clock: 0, period: 'Q4', log: [], subs: [], opp: [], stats: {}, onCourt: [] },
        homeScore: 3, awayScore: 1, players: [], opponentPlayers: [],
        gameState: { gameLog: [], playerStats: {}, opponentStats: {} },
        isFootballTrackingConfig: () => false, generateAIMatchReport: noop,
        stopActiveVoiceRecognition: noop, pauseTimer: noop, addLog: noop,
        getGame: async () => ({}), finishSubmissionLock: { active: false },
        finishSummaryDraft: createFinishSummaryDraft(notes, get(live ? 'finish-update-report-summary' : 'update-report-summary')),
        writeBatch: () => ({ update: noop, commit: advance }),
        persistLiveEpochWrites: ({ writes }) => write(writes[0].ref, writes[0].data),
        getDocs: async () => ({ docs: [] }),
        collectTournamentAdvancementPatches: () => [{ gameId: 'next', tournament: {} }],
        setGameLiveStatus: async () => {}, endLiveBroadcast: async () => {},
        drainPendingLiveEventQueue: async () => {}, renderLog: noop, persistFinishStats: noop,
        commitStandardTrackerFinishData: ({ teamId, gameId, finalHome, finalAway, summary }) =>
            write('teams/' + teamId + '/games/' + gameId, { homeScore: finalHome, awayScore: finalAway, summary, status: 'completed' }),
        runSaveAndCompleteWorkflow: options => runSaveAndCompleteWorkflow({
            ...options, alertFn: alert,
            executeFinishNavigationPlan: (steps, options) => executeFinishNavigationPlan(steps, { ...options, navigate, schedule })
        }),
        commitFinishPlan, isTransientFinalizationFailure,
        queuePendingFinalization: finishPlan => { liveState.pendingFinish = { finishPlan }; },
        clearPendingFinalization: () => { delete liveState.pendingFinish; }, clearLocalTrackerState: noop
    };

    const trackerCode = modal
        ? section(script, 'function usesAwayBaseballScoreOrder(', 'function scheduleScoreSync(')
            + section(script, 'function privateEntry(', '        function emailSummary(')
            + section(script, 'const modal = document.getElementById(\'finish-modal\');', "        document.getElementById('startBtn').addEventListener")
        : section(script, 'const els = {', '\n};') + '\n};\n'
            + section(script, 'function setTab(', 'function renderHeader(')
            + (live ? section(script, 'function renderFinishSummaryControls(', 'function resetFinishSummary(') : '')
            + section(script, 'function renderFinish(', 'async function generateAISummary(')
            + section(script, live ? 'function generateEmailBody(' : 'const currentDraft =', 'async function saveAndComplete(')
            + section(script, 'async function saveAndComplete(', 'function copyEmailToClipboard(')
            + (live
                ? section(script, 'async function syncPendingFinalizationNow(', 'async function retryPendingFinalizationNow(')
                : section(script, 'function isCancelledGame(', 'function statDefaults(')
                    + section(script, 'async function openFinish(', 'function attachEvents('))
            + (live ? script.match(/  els\.preTab\.addEventListener[\s\S]*?  els\.finTab\.addEventListener[^\n]*/)[0]
                : section(script, '  els.preTab.addEventListener', '  els.startStop.addEventListener'));

    const submitButton = modal ? get('finish-form').querySelector('[type=submit]') : get('finish-save');
    const hooks = new Function(...Object.keys(bindings), `
        let pendingFinishSubmission;
        let isFinishing = false, trackerBusy = false, trackerNeedsReload = false;
        const q = selector => document.querySelector(selector);
        const setTrackerBusy = active => { trackerBusy = active; };
        ${trackerCode}
        return {
            ${modal ? 'redraw: updateEmailPreview' : 'redraw: renderFinish, recap: generateEmailRecap, submit: saveAndComplete'},
            ${live ? 'sync: syncPendingFinalizationNow' : ''}
        };
    `)(...Object.values(bindings));

    return {
        email, notes, score, preview, write, advance, navigate, schedule, alert, liveState, firstNavigation: firstNavigation.promise, ...hooks,
        async open() {
            get(modal ? 'finish-btn' : 'finish-tab').click();
            if (!modal && !live) await vi.waitFor(() => expect(get('panel-finish').classList.contains('hidden')).toBe(false));
            if (!modal && !live && !submitButton.disabled) await vi.waitFor(() => expect(email.checked).toBe(false));
        },
        leave: () => get(modal ? 'cancel-finish' : 'live-tab').click(),
        submit: modal ? () => get('finish-form').dispatchEvent(new Event('submit', { cancelable: true })) : hooks.submit,
        busy: () => submitButton.disabled,
        edit(text) {
            notes.value = text;
            notes.dispatchEvent(new Event('input'));
        }
    };
}

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

function assertDraft(h, recipient) {
    expect(h.navigate).toHaveBeenCalledOnce();
    const mail = new URL(h.navigate.mock.calls[0][0]);
    expect(mail.protocol).toBe('mailto:');
    expect(mail.pathname).toBe(recipient);
    expect(mail.searchParams.get('subject')).toBe(teamName + ' vs ' + opponent + ' - Game Summary');
    expect(mail.searchParams.get('body')).toContain('Final Score: 4 - 1');
    expect(mail.searchParams.get('body')).toContain(summary);
    expect(h.schedule).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 500);
    vi.advanceTimersByTime(499);
    expect(h.navigate).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(h.navigate.mock.calls[1]).toEqual([gameUrl]);
    expect(h.navigate).toHaveBeenCalledTimes(2);
}

describe.each(['track-live', 'track-basketball', 'live-tracker'])('%s Finish email', page => {
    const modal = page === 'track-live';
    const live = page === 'live-tracker';

    it('T1–T2: resets stale consent on entry, not during edits or recap rendering', async () => {
        const h = makeHarness(page);
        const defaultChecked = h.email.defaultChecked;
        h.email.checked = true;
        await h.open();
        expect(h.email.checked).toBe(false);
        expect(defaultChecked).toBe(false);
        for (const checked of [true, false]) {
            h.email.checked = checked;
            h.edit(summary);
            h.score.value = '4';
            h.redraw();
            await h.recap?.();
            expect(h.preview.textContent).toContain(summary);
            expect(h.email.checked).toBe(checked);
        }
        h.email.checked = true;
        h.leave();
        await h.open();
        expect(h.email.checked).toBe(false);
        h.email.checked = true;
        await h.open();
        expect(h.email.checked).toBe(false);
        expect(h.write).not.toHaveBeenCalled();
        expect(h.navigate).not.toHaveBeenCalled();
        expect(h.schedule).not.toHaveBeenCalled();
    });

    it('T3: an untouched Finish opens the game directly', async () => {
        const h = makeHarness(page);
        await h.open();
        await h.submit();
        await vi.waitFor(() => expect(h.navigate.mock.calls).toEqual([[gameUrl]]));
        expect(h.schedule).not.toHaveBeenCalled();
    });

    it.each(['untouched', 'cleared', 'selected'])('T3–T5: %s choice is captured once and used only after saving', async choice => {
        vi.useFakeTimers();
        const h = makeHarness(page);
        const gate = Promise.withResolvers();
        h.write.mockReturnValueOnce(gate.promise);
        await h.open();
        if (choice !== 'untouched') {
            h.email.checked = false;
            h.email.click();
            h.edit(summary);
            if (choice === 'cleared') h.email.click();
        }
        h.score.value = '4';
        const submitted = h.submit();
        await h.submit();
        await vi.waitFor(() => expect(h.write).toHaveBeenCalledOnce());
        expect(h.navigate).not.toHaveBeenCalled();
        expect(h.schedule).not.toHaveBeenCalled();
        await h.open();
        expect(h.email.checked).toBe(!live && choice === 'selected');
        h.email.checked = choice !== 'selected';
        gate.resolve();
        await submitted;
        await h.firstNavigation;
        expect(h.write).toHaveBeenCalledExactlyOnceWith('teams/team-test/games/game-test', expect.objectContaining({
            homeScore: 4, awayScore: 1, status: 'completed'
        }));
        expect(h.write.mock.calls[0][1].summary).toBe(choice === 'untouched' ? undefined : summary);
        if (choice === 'selected') {
            assertDraft(h, modal ? loginAddress : teamAddress);
        } else {
            expect(h.navigate.mock.calls).toEqual([[gameUrl]]);
            expect(h.schedule).not.toHaveBeenCalled();
        }
    });

    const rejectedSaves = (modal ? ['write', 'advance'] : ['write'])
        .flatMap(stage => [[stage, 'in place'], [stage, 'after reopening']]);
    it.each(rejectedSaves)('T6/T8: rejected %s requests no draft before retrying %s', async (stage, retry) => {
        vi.useFakeTimers();
        const h = makeHarness(page);
        const gate = Promise.withResolvers();
        h[stage].mockReturnValueOnce(gate.promise);
        await h.open();
        h.email.checked = true;
        const submitted = h.submit();
        await h.submit();
        await vi.waitFor(() => expect(h[stage]).toHaveBeenCalledOnce());
        if (stage === 'advance') expect(h.write).toHaveBeenCalledOnce();
        expect(h.navigate).not.toHaveBeenCalled();
        gate.reject(Object.assign(new Error('Fixture write refused'), { code: 'permission-denied' }));
        await submitted;
        await vi.waitFor(() => expect(h.alert).toHaveBeenCalledOnce());
        expect(h.busy()).toBe(false);
        expect(h.navigate).not.toHaveBeenCalled();
        expect(h.schedule).not.toHaveBeenCalled();
        expect(h.email.checked).toBe(true);
        if (retry === 'after reopening') {
            h.leave();
            await h.open();
            expect(h.email.checked).toBe(false);
        }
        h.score.value = '4';
        h.edit(summary);
        await h.submit();
        await h.firstNavigation;
        if (retry === 'in place') {
            assertDraft(h, modal ? loginAddress : teamAddress);
        } else {
            expect(h.navigate.mock.calls).toEqual([[gameUrl]]);
            expect(h.schedule).not.toHaveBeenCalled();
        }
    });
});

it('T7: Live offline completion syncs the game later without replaying draft or navigation', async () => {
    const h = makeHarness('live-tracker');
    const offline = Object.assign(new Error('offline'), { code: 'unavailable' });
    h.write.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    h.open();
    h.email.checked = true;
    h.edit(summary);
    expect(await h.submit()).toMatchObject({ pending: true });
    expect(h.liveState.pendingFinish).toBeDefined();
    await expect(h.sync()).rejects.toThrow('offline');
    expect(h.navigate).not.toHaveBeenCalled();
    h.open();
    expect(h.email.checked).toBe(false);
    expect(await h.sync()).toMatchObject({ skipped: false });
    expect(h.write).toHaveBeenLastCalledWith('teams/team-test/games/game-test', expect.objectContaining({
        homeScore: 3, awayScore: 1, summary, status: 'completed'
    }));
    expect(h.liveState.pendingFinish).toBeUndefined();
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
});
