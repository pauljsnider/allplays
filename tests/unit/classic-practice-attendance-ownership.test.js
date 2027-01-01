import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

const html = readFileSync(new URL('../../drills.html', import.meta.url), 'utf8');
const functions = html.slice(html.indexOf('        function ownsAttendance('),
    html.indexOf('        async function refreshAttendance('));
const setup = new Function('state', 'attendanceId', 'saving', 'confirmed', 'refreshAttendance', `
    ${functions}
    return { ownsAttendance, hydrateAttendance };
`);

it.each([
    ['first read', 'same', undefined, false, undefined, false],
    ['read or mark in flight', 'same', 'same', true, undefined, true],
    ['settled mark or retained failure baseline', 'same', 'same', false, { attendance: { players: [] } }, true],
    ['uninitialized roster after read', 'same', 'same', false, { attendance: null }, false],
    ['retry located the current document', null, 'same', false, { attendance: { players: [] } }, true],
    ['different document', 'other', 'same', true, { attendance: { players: [] } }, false]
])('automatic hydration respects attendance ownership: %s', (_case, sessionId, attendanceId, saving, confirmed, owned) => {
    const read = vi.fn();
    const { ownsAttendance, hydrateAttendance } = setup({ sessionId }, attendanceId, saving, confirmed, read);
    expect(ownsAttendance(sessionId || attendanceId)).toBe(owned);
    hydrateAttendance();
    expect(read).toHaveBeenCalledTimes(owned ? 0 : 1);
});

const lifecycle = html.slice(html.indexOf('        function showAttendanceError('),
    html.indexOf('        // ==================== PRACTICE MODE ===================='));
const page = new Function('read', 'getPracticeSessionByEvent', `
    const pageUser = { uid: 'coach' }, auth = { currentUser: pageUser };
    const state = { teamId: 'team', eventId: 'event', user: pageUser, accessLevel: 'full', sessionId: null };
    const notice = {}, refresh = {};
    let busy, defaults, attendanceId, confirmed, retired = false, generation = 0, saving = false,
        ready = false, rosterFailed = false, pendingStatus = 0;
    const document = { getElementById: () => ({ setAttribute: (_, value) => { busy = value === 'true'; } }) };
    const parseHashParams = () => state;
    const renderAttendancePanel = () => {};
    const classicAttendance = async options => {
        if (!options.current()) throw new Error('Retired');
        return read(options);
    };
    ${lifecycle}
    return { state, refresh: () => refreshAttendance(null, true), hydrate: hydrateAttendance,
        result: () => ({ busy, ready, notice: notice.textContent, attendance: state.attendance }) };
`);

it('attendance-only recovery converges after reordered, missing and rejected replies', async () => {
    const expected = { players: [{ playerId: 'one', status: 'late' }] };
    const result = { snapshot: { attendance: expected } };
    const slots = ['before lookup', 'before read settles', 'after read settles', 'never'];
    // Four first-save acknowledgement slots, and every success/rejection sequence across six reads.
    for (const slot of slots) {
        for (let failures = 0; failures < 64; failures++) {
            let finishLookup, finishFirstRead, started;
            const firstRead = new Promise(resolve => { started = resolve; });
            const pending = new Promise(resolve => { finishFirstRead = resolve; });
            const lookup = new Promise(resolve => { finishLookup = resolve; });
            let attempt = 0;
            const read = vi.fn(async ({ sessionId, intent }) => {
                expect(sessionId).toBe('same ');
                expect(intent).toBeFalsy();
                const n = attempt++;
                if (n === 0) {
                    started();
                    await pending;
                }
                if (failures & (1 << n)) throw new Error('Read rejected');
                return result;
            });
            const practice = page(read, () => lookup);
            const recovery = practice.refresh();
            function acknowledge() {
                practice.state.sessionId = 'same ';
                practice.hydrate();
            }
            if (slot === 'before lookup') acknowledge();
            expect(read).not.toHaveBeenCalled();
            finishLookup({ id: 'same ' });
            await firstRead;
            if (slot === 'before read settles') acknowledge();
            finishFirstRead();
            await recovery;
            let lastAttendance;
            for (let n = 0; n < 6; n++) {
                // A late acknowledgement can bootstrap a second read after failure.
                if (n === 1 && slot === 'after read settles' && (failures & 1)) {
                    acknowledge();
                } else if (n > 0) {
                    await practice.refresh();
                }
                await vi.waitFor(() => expect(practice.result().busy).toBe(false), { interval: 1 });
                const failed = Boolean(failures & (1 << n));
                if (!failed) lastAttendance = expected;
                expect(practice.result(), slot + ', sequence ' + failures + ', read ' + n).toEqual({
                    busy: false, ready: !failed, notice: failed ? 'Could not load attendance' : '',
                    attendance: lastAttendance
                });
                expect(read).toHaveBeenCalledTimes(n + 1);
                if (n === 0 && slot === 'after read settles' && !failed) acknowledge();
            }
        }
    }
});

it.each([false, true])('a late result from a different document cannot settle the new read (reject=%s)', async reject => {
    let settleOld, settleNew;
    const old = new Promise((resolve, fail) => { settleOld = reject ? fail : resolve; });
    const replacement = new Promise(resolve => { settleNew = resolve; });
    const read = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(replacement);
    const practice = page(read, async () => ({ id: 'original' }));
    const recovery = practice.refresh();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    practice.state.sessionId = 'replacement';
    practice.hydrate();
    expect(read.mock.calls.map(([options]) => options.sessionId)).toEqual(['original', 'replacement']);
    settleOld({ snapshot: { attendance: { players: [] } } });
    await recovery;
    expect(practice.result()).toMatchObject({ busy: true, ready: false, notice: 'Loading attendance…' });
    const attendance = { players: [{ playerId: 'one', status: 'late' }] };
    settleNew({ snapshot: { attendance } });
    await vi.waitFor(() => expect(practice.result()).toEqual({ busy: false, ready: true, notice: '', attendance }));
});

it.each(['other', null, 'reject'])('an acknowledged session wins over a pending event result: %s', async id => {
    let settle;
    const lookup = new Promise((resolve, reject) => {
        settle = () => id === 'reject' ? reject(new Error('Offline')) : resolve({ id });
    });
    const read = vi.fn(async () => ({ snapshot: { attendance: { players: [] } } }));
    const practice = page(read, () => lookup);
    const recovery = practice.refresh();
    practice.state.sessionId = 'saved';
    practice.hydrate();
    practice.hydrate();
    expect(read).not.toHaveBeenCalled();
    settle();
    await recovery;
    expect(read.mock.calls.map(([options]) => options.sessionId)).toEqual(['saved']);
    expect(practice.result()).toMatchObject({ busy: false, ready: true, notice: '' });
});
