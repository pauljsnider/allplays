import { loadedGuard } from '../helpers/classic-snapshots.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { applySubstitution } from '../../js/live-tracker-integrity.js';

const source = readFileSync(new URL('../../js/track-basketball.js', import.meta.url), 'utf8');

function extractFunction(sourceText, name) {
    const start = sourceText.indexOf(`function ${name}`);
    if (start === -1) {
        throw new Error(`Function ${name} not found`);
    }

    const bodyStart = sourceText.indexOf('{', start);
    let depth = 0;

    for (let index = bodyStart; index < sourceText.length; index += 1) {
        const char = sourceText[index];
        if (char === '{') depth += 1;
        if (char === '}') depth -= 1;
        if (depth === 0) {
            return sourceText.slice(start, index + 1);
        }
    }

    throw new Error(`Function ${name} did not terminate`);
}

async function createHooks() {
    const factory = new Function('applySubstitution', 'visit', `
let trackerBusy = false;
let subSequence = 0;
let roster = [
    { id: 'p1', num: '1', name: 'Ava' },
    { id: 'p2', num: '2', name: 'Bea' },
    { id: 'p3', num: '3', name: 'Cam' },
    { id: 'p4', num: '4', name: 'Dia' },
    { id: 'p5', num: '5', name: 'Eli' },
    { id: 'p6', num: '6', name: 'Flo' },
    { id: 'p7', num: '7', name: 'Gia' }
];
let state = {
    period: 'Q1',
    clock: 65000,
    home: 0,
    away: 0,
    onCourt: ['p1', 'p2', 'p3', 'p4', 'p5'],
    bench: ['p6', 'p7'],
    stats: {
        p1: { pts: 0, time: 0 },
        p2: { pts: 0, time: 0 },
        p3: { pts: 0, time: 0 },
        p4: { pts: 0, time: 0 },
        p5: { pts: 0, time: 0 },
        p6: { pts: 0, time: 0 },
        p7: { pts: 0, time: 0 }
    },
    log: [],
    subs: [],
    opp: [],
    history: [],
    scoreLogIsComplete: true
};
const els = { log: { innerHTML: '', querySelectorAll: () => [] } };
const renderLog = () => {};
const renderAll = () => {};
const renderLineup = () => {};
const renderLive = () => {};
const alert = () => {};
const isPointsColumn = key => key === 'pts';
const renderOpponents = () => {};
const renderHeader = () => {};
const getNum = (id) => roster.find((player) => player.id === id)?.num || '';
const playerName = (id) => roster.find((player) => player.id === id)?.name || '';
${extractFunction(source, 'formatClock')}
${extractFunction(source, 'safeDecrement')}
${extractFunction(source, 'createSubEntry')}
${extractFunction(source, 'logInput')}
${extractFunction(source, 'prepareUndo')}
${extractFunction(source, 'addLog')}
${extractFunction(source, 'revertLogEntry')}
${extractFunction(source, 'removeLogEntry')}
${extractFunction(source, 'saveHistory')}
${extractFunction(source, 'undo')}
${extractFunction(source, 'addOppStat')}
${extractFunction(source, 'addStat')}
${extractFunction(source, 'applySub')}
return {
    state, guard: visit.guard, addStat, addOppStat,
    applySub,
    removeLogEntry,
    saveHistory,
    undo
};
`);

    return factory(applySubstitution, { guard: await loadedGuard({ status: "live" }) });
}

describe('track basketball substitution undo', () => {
    it('removing a substitution event restores lineup state and clears substitution history', async () => {
        const hooks = await createHooks();

        hooks.applySub('p1', 'p6');
        expect(hooks.state.onCourt).toContain('p6');
        expect(hooks.state.bench).toEqual(['p7', 'p1']);
        expect(hooks.state.subs).toHaveLength(1);
        expect(hooks.state.log[0].undoData).toMatchObject({
            type: 'sub',
            outId: 'p1',
            inId: 'p6',
            benchIndex: 0
        });

        hooks.removeLogEntry(0);

        expect(hooks.state.onCourt).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
        expect(hooks.state.bench).toEqual(['p6', 'p7']);
        expect(hooks.state.subs).toEqual([]);
        expect(hooks.state.log).toEqual([]);
    });

    it('undo restores substitution history snapshots alongside lineup state', async () => {
        const hooks = await createHooks();
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1710000000000);

        hooks.saveHistory('Sub: #1 → #6');
        hooks.applySub('p1', 'p6');
        expect(hooks.state.subs).toHaveLength(1);

        hooks.undo();
        nowSpy.mockRestore();

        expect(hooks.state.onCourt).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
        expect(hooks.state.bench).toEqual(['p6', 'p7']);
        expect(hooks.state.subs).toEqual([]);
        expect(hooks.state.log[0].text).toBe('Undid: Sub: #1 → #6');
    });
});

it('matches serial opponent edits and repeated Undo across scoring read gaps', async () => {
    async function run(seed, delayed) {
        const { state, guard, addStat, addOppStat, undo, removeLogEntry } = await createHooks();
        state.opp = ['a', 'b'].map(id => ({ id, name: id, stats: { pts: 0, reb: 0 } }));
        addOppStat('a', 'pts', 1 + seed % 3);
        addStat('p1', 'pts', 1);
        if (!delayed || seed & 1) await guard.drain();
        undo();
        if (!delayed || seed & 2) await guard.drain();
        undo();
        if (!delayed) await guard.drain();
        for (let i = 0; i <= seed % 3; i++) {
            const variant = seed >> (i * 2);
            addOppStat(variant & 4 ? 'a' : 'b', variant & 8 ? 'pts' : 'reb', 1 + (seed + i) % 3);
        }
        if (seed & 16) removeLogEntry(0);
        await guard.drain();
        const result = [];
        for (let i = 0; i < 4; i++) {
            result.push([state.home, state.away, structuredClone(state.opp),
                state.log.filter(row => row.undoData).map(row => row.text)]);
            await undo();
        }
        return result;
    }
    for (let seed = 0; seed < 320; seed++) {
        expect(await run(seed, true), 'sequence ' + seed).toEqual(await run(seed, false));
    }
});

it('reverses the score without restoring a removed opponent', async () => {
    const { state, addOppStat, undo } = await createHooks();
    state.opp.push({ id: 'a', name: 'Red', stats: { pts: 0 } });
    addOppStat('a', 'pts', 2);
    expect(state.away).toBe(2);
    state.opp.pop();
    await undo();
    expect(state.away).toBe(0);
    expect(state.opp).toEqual([]);
});

it.each([false, true])('does not replay a removed home play on Undo (pending=%s)', async pending => {
    const { state, guard, addStat, addOppStat, removeLogEntry, undo } = await createHooks();
    state.opp.push({ id: 'a', name: 'Red', stats: { pts: 0 } });
    await addStat('p1', 'pts', 2);
    const removed = state.log[0];
    const second = addStat('p2', 'pts', 3);
    if (!pending) await second;
    removeLogEntry(state.log.indexOf(removed));
    addOppStat('a', 'pts', 1);
    await guard.drain();
    expect(state.home).toBe(3);
    await undo();
    expect(state.away).toBe(0);
    expect(state.home).toBe(3);
    expect(state.log).not.toContain(removed);
    await undo();
    expect(state.home).toBe(0);
    expect(state.stats.p1.pts).toBe(0);
    expect(state.stats.p2.pts).toBe(0);
    expect(state.history).toHaveLength(0);
    expect(state.log.filter(e => e.undoData)).toEqual([]);
});

it('keeps a later independent substitution across two queued reversals', async () => {
    const { state, saveHistory, applySub, addStat, undo, guard } = await createHooks();
    saveHistory('First');
    applySub('p1', 'p6');
    addStat('p6', 'pts', 2);
    undo();
    undo();
    saveHistory('Second');
    applySub('p2', 'p7');
    await guard.drain();
    expect(state.home).toBe(0);
    expect(state.onCourt).toEqual(['p1', 'p7', 'p3', 'p4', 'p5']);
    expect(state.subs.map(s => s.in)).toEqual(['p7']);
    await undo();
    expect(state.onCourt).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(state.bench).toEqual(['p6', 'p7']);
    expect(state.subs).toEqual([]);
});

it('keeps an explicit removal retired when undoing the rest of a grouped substitution', async () => {
    const { state, saveHistory, applySub, removeLogEntry, undo } = await createHooks();
    const group = saveHistory('Two changes');
    applySub('p1', 'p6', group, true);
    applySub('p2', 'p7', group, true);
    await removeLogEntry(1);
    expect(state.onCourt.slice(0, 2)).toEqual(['p1', 'p7']);
    await undo();
    expect(state.onCourt.slice(0, 2)).toEqual(['p1', 'p2']);
    expect(state.bench).toEqual(['p6', 'p7']);
    expect(state.subs).toEqual([]);
    expect(state.log.filter(e => e.undoData)).toEqual([]);
    expect(state.history).toEqual([]);
});

it.each(['Undo', 'Remove'])('%s preserves signed player and opponent totals while flooring team scores', async action => {
    const { state, guard, addStat, addOppStat, undo, removeLogEntry } = await createHooks();
    state.stats.p1.pts = -0.25;
    state.opp = [{ id: 'a', name: 'Red', stats: { pts: -1.25 } }];
    addStat('p1', 'pts', 2);
    await guard.drain();
    addOppStat('a', 'pts', 1);
    state.home = state.away = 0;
    for (let i = 0; i < 2; i++) {
        if (action === 'Undo') await undo();
        else await removeLogEntry(0);
    }
    expect([state.stats.p1.pts, state.opp[0].stats.pts]).toEqual([-0.25, -1.25]);
    expect([state.home, state.away]).toEqual([0, 0]);
});
