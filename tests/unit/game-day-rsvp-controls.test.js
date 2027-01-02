import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createGameDayRsvpController } from '../../js/game-day-rsvp-controls.js';

class MockElement {
    innerHTML = '';
    textContent = '';
}

function createDocumentRef() {
    const elements = new Map(['rsvp-panel', 'coach-rsvp-status'].map(id => [id, new MockElement()]));
    return { getElementById: id => elements.get(id) || null };
}

describe('game day RSVP controls', () => {
    it('moves a player between sections, updates counts, and shows Saved on the current status element', async () => {
        const documentRef = createDocumentRef();
        const state = {
            teamId: 'team-1',
            gameId: 'game-1',
            user: { uid: 'coach-1', displayName: 'Coach One' },
            rsvpBreakdown: {
                going: [],
                maybe: [],
                not_going: [],
                not_responded: [
                    { playerId: 'p1', playerName: 'Avery', playerNumber: '7', response: 'not_responded' }
                ]
            }
        };
        const submitRsvpForPlayer = vi.fn(async (_teamId, _gameId, _userId, payload) => payload);
        const loadRsvps = vi.fn(async (isCurrent) => {
            expect(isCurrent()).toBe(true);
            const latestResponse = submitRsvpForPlayer.mock.calls.at(-1)?.[3]?.response;
            state.rsvpBreakdown = {
                going: latestResponse === 'going'
                    ? [{ playerId: 'p1', playerName: 'Avery', playerNumber: '7', response: 'going' }]
                    : [],
                maybe: latestResponse === 'maybe'
                    ? [{ playerId: 'p1', playerName: 'Avery', playerNumber: '7', response: 'maybe' }]
                    : [],
                not_going: latestResponse === 'not_going'
                    ? [{ playerId: 'p1', playerName: 'Avery', playerNumber: '7', response: 'not_going' }]
                    : [],
                not_responded: latestResponse
                    ? []
                    : [{ playerId: 'p1', playerName: 'Avery', playerNumber: '7', response: 'not_responded' }]
            };
            controller.renderRsvpPanel();
            return true;
        });
        const controller = createGameDayRsvpController({
            state,
            documentRef,
            escapeHtml: (value) => String(value ?? ''),
            submitRsvpForPlayer,
            loadRsvps,
            setTimeoutFn: vi.fn()
        });

        controller.renderRsvpPanel();
        expect(documentRef.getElementById('rsvp-panel').innerHTML).toContain('No Response (1)');

        await controller.setCoachPlayerRsvp('p1', 'going');
        expect(documentRef.getElementById('rsvp-panel').innerHTML).toContain('Going (1)');
        expect(documentRef.getElementById('coach-rsvp-status').textContent).toBe('Saved');

        await controller.setCoachPlayerRsvp('p1', 'maybe');
        expect(documentRef.getElementById('rsvp-panel').innerHTML).toContain('Maybe (1)');
        expect(documentRef.getElementById('coach-rsvp-status').textContent).toBe('Saved');

        await controller.setCoachPlayerRsvp('p1', 'not_going');
        expect(documentRef.getElementById('rsvp-panel').innerHTML).toContain('Not Going (1)');
        expect(documentRef.getElementById('coach-rsvp-status').textContent).toBe('Saved');

        expect(submitRsvpForPlayer).toHaveBeenNthCalledWith(1, 'team-1', 'game-1', 'coach-1', {
            displayName: 'Coach One',
            playerId: 'p1',
            response: 'going'
        });
        expect(submitRsvpForPlayer).toHaveBeenNthCalledWith(2, 'team-1', 'game-1', 'coach-1', {
            displayName: 'Coach One',
            playerId: 'p1',
            response: 'maybe'
        });
        expect(submitRsvpForPlayer).toHaveBeenNthCalledWith(3, 'team-1', 'game-1', 'coach-1', {
            displayName: 'Coach One',
            playerId: 'p1',
            response: 'not_going'
        });
    });

    it('keeps Saving visible when the previous Saved timeout is delivered during reload', async () => {
        const documentRef = createDocumentRef();
        const status = documentRef.getElementById('coach-rsvp-status');
        const { promise, resolve: finishReload } = Promise.withResolvers();
        const loadRsvps = vi.fn().mockResolvedValueOnce(true).mockReturnValueOnce(promise);
        const setTimeoutFn = vi.fn(() => Symbol());
        const clearTimeoutFn = vi.fn();
        const controller = createGameDayRsvpController({
            state: {}, documentRef, loadRsvps, setTimeoutFn, clearTimeoutFn,
            submitRsvpForPlayer: vi.fn()
        });
        const text = () => status.textContent;
        await controller.setCoachPlayerRsvp('p1', 'going');
        const [oldCallback] = setTimeoutFn.mock.calls[0];
        const pending = controller.setCoachPlayerRsvp('p1', 'maybe');
        await Promise.resolve();
        expect(loadRsvps).toHaveBeenCalledTimes(2);
        expect(clearTimeoutFn).toHaveBeenCalledWith(setTimeoutFn.mock.results[0].value);
        oldCallback();
        expect(text()).toBe('Saving availability...');
        finishReload(true);
        await pending;
        oldCallback();
        expect(text()).toBe('Saved');
        expect(setTimeoutFn.mock.calls[1][1]).toBe(1800);
        setTimeoutFn.mock.calls[1][0]();
        expect(text()).toBe('');

    });

    it('renders escaped identities for responses that are not linked to roster players', () => {
        const documentRef = createDocumentRef();
        const controller = createGameDayRsvpController({
            state: {
                rsvpBreakdown: {
                    going: [],
                    maybe: [],
                    not_going: [],
                    not_responded: [],
                    unmatchedResponders: [{
                        responderUserId: 'parent-1',
                        responderName: '<Parent One>',
                        response: 'maybe'
                    }]
                }
            },
            documentRef,
            escapeHtml: (value) => String(value ?? '').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
            submitRsvpForPlayer: vi.fn(),
            loadRsvps: vi.fn()
        });

        controller.renderRsvpPanel();

        const html = documentRef.getElementById('rsvp-panel').innerHTML;
        expect(html).toContain('Unmatched parent responses (1)');
        expect(html).toContain('&lt;Parent One&gt; — Maybe');
        expect(html).not.toContain('<Parent One>');
    });
});

describe('game day RSVP wiring', () => {
    it('imports the RSVP controller helper and exports the click handler from that controller', () => {
        const source = readFileSync(resolve(process.cwd(), 'game-day.html'), 'utf8');

        expect(source).toContain("import { createGameDayRsvpController } from './js/game-day-rsvp-controls.js?v=7';");
        expect(source).toContain('const gameDayRsvpController = createGameDayRsvpController({');
        expect(source).toContain('window.setCoachPlayerRsvp = gameDayRsvpController.setCoachPlayerRsvp;');
        expect(source).toContain('gameDayRsvpController.renderRsvpPanel();');
        expect(source).toContain('unmatchedResponders: Array.isArray(breakdown.unmatchedResponders)');
    });

    it('loads RSVP context for all-confirmed streaming team permissions', () => {
        const source = readFileSync(resolve(process.cwd(), 'game-day.html'), 'utf8');

        expect(source).toContain("String(team.teamPermissions?.streaming?.mode || '').toLowerCase() === 'all_confirmed'");
    });
});

it.each([false, new Error('loader rejected')])('reports current reload failure (%s) and ignores older work', async (failure) => {
    const documentRef = createDocumentRef();
    const status = documentRef.getElementById('coach-rsvp-status');
    const older = Promise.withResolvers();
    const submit = vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(older.promise);
    const load = vi.fn().mockResolvedValueOnce(true);
    if (failure instanceof Error) load.mockRejectedValueOnce(failure);
    else load.mockResolvedValueOnce(failure);
    const timer = vi.fn(() => 1);
    const clear = vi.fn();
    const error = vi.fn();
    const { setCoachPlayerRsvp: save } = createGameDayRsvpController({
        state: {}, documentRef, submitRsvpForPlayer: submit, loadRsvps: load,
        setTimeoutFn: timer, clearTimeoutFn: clear, consoleRef: { error }
    });
    await save('p1', 'going');
    const staleSave = save('p1', 'maybe');
    await save('p2', 'not_going');
    older.resolve(null);
    await staleSave;
    timer.mock.calls[0][0]();
    expect(status.textContent).toBe('Save failed');
    expect(load).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
    expect(timer).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith(1);
});

it('supersedes an in-flight failure reconciliation when another older write acknowledges', async () => {
    const documentRef = createDocumentRef();
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const oldRead = Promise.withResolvers();
    const latest = Promise.withResolvers();
    const submit = vi.fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
        .mockReturnValueOnce(latest.promise);
    const accept = vi.fn();
    const load = vi.fn(async isCurrent => {
        const read = load.mock.calls.length;
        if (read === 1) await oldRead.promise;
        if (!isCurrent()) return;
        accept(read);
        return true;
    });
    const error = vi.fn();
    const timer = vi.fn();
    const { setCoachPlayerRsvp: save } = createGameDayRsvpController({
        state: {}, documentRef, submitRsvpForPlayer: submit, loadRsvps: load,
        consoleRef: { error }, setTimeoutFn: timer
    });

    const firstSave = save('p1', 'going');
    const secondSave = save('p2', 'going');
    const denied = save('p3', 'maybe');
    first.resolve(null);
    await firstSave;
    expect(load).not.toHaveBeenCalled();
    latest.reject(new Error('Write denied'));
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    second.resolve(null);
    await secondSave;
    oldRead.reject(new Error('Obsolete reconciliation error'));
    await denied;
    expect(load).toHaveBeenCalledTimes(2);
    expect(accept.mock.calls).toEqual([[2]]);
    expect(submit).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledTimes(1);
    expect(timer).not.toHaveBeenCalled();
    expect(documentRef.getElementById('coach-rsvp-status').textContent).toBe('Save failed');
});

it('expires current feedback after exactly 1800 ms', async () => {
    vi.useFakeTimers();
    try {
        const documentRef = createDocumentRef();
        const { setCoachPlayerRsvp: save } = createGameDayRsvpController({
            state: {}, documentRef, submitRsvpForPlayer: vi.fn(), loadRsvps: async () => true
        });
        await save('p1', 'going');
        const status = documentRef.getElementById('coach-rsvp-status');
        vi.advanceTimersByTime(1799);
        expect(status.textContent).toBe('Saved');
        vi.advanceTimersByTime(1);
        expect(status.textContent).toBe('');
    } finally {
        vi.useRealTimers();
    }
});

describe('Game Day page read ownership', () => {
    const flat = { going: [], maybe: [], not_going: [], not_responded: [] };
    const source = readFileSync('game-day.html', 'utf8');
    const loader = source.slice(source.indexOf('async function loadRsvps('), source.indexOf('function renderScoutingNotes('));
    it.each([flat, { grouped: flat }, null, false, { grouped: null }, { grouped: { going: [] } }, new Error('offline')])
    ('validates and accepts only current complete snapshots: %j', async (value) => {
        const pending = Promise.withResolvers();
        const get = vi.fn().mockReturnValueOnce(pending.promise);
        if (value instanceof Error) get.mockRejectedValue(value);
        else get.mockResolvedValue(value);
        const state = { rsvpBreakdown: { previous: true } };
        const markDirty = vi.fn();
        const render = vi.fn();
        const error = vi.fn();
        const document = createDocumentRef();
        const load = new Function('getRsvpBreakdownByPlayer', 'state', 'markAiChatContextDirty',
            'gameDayRsvpController', 'console', 'document', loader + '; return loadRsvps;')(
            get, state, markDirty, { renderRsvpPanel: render }, { error }, document
        );
        let current = true;
        const staleRead = load(() => current);
        current = false;
        const valid = value === flat || value?.grouped === flat;
        expect(await load(() => true)).toBe(valid);
        if (value instanceof Error) pending.reject(value);
        else pending.resolve(valid ? null : flat);
        expect(await staleRead).toBeUndefined();
        expect(error).toHaveBeenCalledTimes(valid ? 0 : 1);
        expect(render).toHaveBeenCalledTimes(valid ? 1 : 0);
        expect(markDirty).toHaveBeenCalledTimes(valid ? 1 : 0);
        expect(state.rsvpBreakdown).toMatchObject(valid ? flat : { previous: true });
        expect(document.getElementById('rsvp-panel').innerHTML).toContain(valid ? '' : 'Failed to load RSVPs');
    });
});

it.each(['submit','reload','timer'])('retires the %s continuation without touching detached feedback', async (phase) => {
    let release, tick;
    const held = new Promise(resolve => { release = resolve; });
    const documentRef = createDocumentRef();
    const status = documentRef.getElementById('coach-rsvp-status');
    const loadRsvps = vi.fn(() => phase === 'reload' ? held : true);
    const controller = createGameDayRsvpController({
        state: { teamId:'t', gameId:'g', user:{uid:'u'} }, documentRef,
        submitRsvpForPlayer: vi.fn(() => phase === 'submit' ? held : undefined),
        loadRsvps, setTimeoutFn: fn => { tick = fn; return 1; }, clearTimeoutFn: vi.fn()
    });
    const work = controller.setCoachPlayerRsvp('p','maybe');
    await Promise.resolve();
    if (phase === 'timer') await work;
    controller.dispose();
    controller.dispose();
    status.textContent = 'retired';
    release(true);
    await work;
    tick?.();
    await controller.refreshRsvps();
    expect(loadRsvps).toHaveBeenCalledTimes(phase === 'submit' ? 0 : 1);
    expect(status.textContent).toBe('retired');
});
