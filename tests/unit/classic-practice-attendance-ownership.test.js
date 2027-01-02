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

const dbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
const rosterSaveSource = dbSource.slice(dbSource.indexOf('function sameClassicSaveValue('),
    dbSource.indexOf('// Only the caller that created this exact Classic document'));
const makeRosterSave = new Function('runTransaction', 'Timestamp', `
    const db = {}, doc = () => ({});
    ${rosterSaveSource.replace('export async', 'async')}
    return saveClassicPracticeWithRoster;
`);

it('roster saves converge across both context additions in any order, but not newer edits', async () => {
    const leaf = value => ({ stringValue: value });
    const addSeed = key => fields => {
        const context = (fields.aiContext ??= { mapValue: { fields: {} } }).mapValue.fields;
        context[key] ??= leaf(key);
    };
    const mutations = [
        () => {},
        addSeed('gameIntelligence'),
        addSeed('lastPractice'),
        fields => { fields.blocks = { arrayValue: { values: [{ doubleValue: 1 }] } }; },
        fields => { fields.attendance = { mapValue: { fields: { checkedInCount: { integerValue: '0' } } } }; },
        fields => { fields.aiContext.mapValue.fields.presentPlayerIds = { arrayValue: { values: [leaf('new')] } }; },
        fields => { fields.aiContext.mapValue.fields.gameIntelligence = leaf('replacement'); }
    ];
    const initial = {
        eventId: leaf('event'), status: leaf('active'),
        attendance: { nullValue: 'NULL_VALUE' }, attendancePlayers: { integerValue: '0' },
        blocks: { arrayValue: { values: [{ integerValue: '1' }] } }
    };
    const roster = { checkedInCount: 1 };
    const sameWire = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const radix = mutations.length;
    for (let order = 0; order < radix ** 4; order++) {
        const indices = Array.from({ length: 4 }, (_, i) => Math.floor(order / radix ** i) % radix);
        for (const retire of [false, true]) {
            let current = true, applied;
            const latest = structuredClone(initial);
            // Also exercise a pre-existing branch, which creation is not allowed to replace.
            if (indices.some(index => index >= 5)) addSeed('gameIntelligence')(latest);
            const pending = indices.filter(Boolean);
            const run = async (_db, attempt, options) => {
                for (let i = 0; i < options.maxAttempts; i++) {
                    const fields = structuredClone(latest);
                    let patch;
                    await attempt({
                        get: async () => ({
                            exists: () => true,
                            get: key => key === 'eventId' ? 'event' : key === 'attendancePlayers' ? 0 :
                                fields.attendance.mapValue ?? null,
                            _document: { data: { value: { mapValue: { fields } } } }
                        }),
                        update: (_ref, data) => { patch = data; }
                    });
                    while (pending.length && sameWire(fields, latest)) mutations[pending.shift()](latest);
                    if (sameWire(fields, latest)) {
                        applied = patch;
                        return;
                    }
                    if (retire) current = false;
                }
                throw new Error('Commit conflicted');
            };
            const save = makeRosterSave(run, { now: () => 'saved time' });
            const result = save('team', 'event', 'session', { status: 'completed' }, roster, () => current);
            const safe = indices.every(index => index === 0) || (!retire && indices.every(index => index < 3));
            if (safe) {
                await result;
                expect(applied).toEqual({ status: 'completed', attendance: roster, attendancePlayers: 1, updatedAt: 'saved time' });
            } else {
                await expect(result).rejects.toThrow('Practice changed before saving');
                expect(applied).toBeUndefined();
            }
        }
    }
});
