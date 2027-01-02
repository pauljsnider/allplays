import { afterEach, describe, expect, it, vi } from 'vitest';
import { classicAttendance } from '../../js/classic-practice-attendance.js';
import { registerPrimaryAppCheckContext } from '../../js/firebase-app-check-rest.js?v=2';
import projection from '../../functions/parent-practice-session-projection-core.cjs';

const root = 'projects/demo-allplays/databases/(default)/documents';
const name = root + '/teams/team/practiceSessions/session ';
const version = n => '2026-12-01T00:00:00.00000' + n + 'Z';
const str = stringValue => ({ stringValue });
const map = fields => ({ mapValue: { fields } });
const row = (id, fields) => map({ playerId: str(id), ...fields });
const array = (...values) => ({ arrayValue: { values } });
const intent = { playerId: 'b', status: 'late' };
const rows = () => [row('a'), row('b', { status: str('absent'), checkedInAt: { timestampValue: version(1) } })];
const saved = () => map({ players: array(...rows()), rosterSize: str('12') });

function fixture(attendance, eventId = 'event') {
    const fields = eventId ? { eventId: str(eventId) } : {};
    if (attendance) fields.attendance = attendance;
    const doc = { name, fields, updateTime: version(2) };
    const frame = () => [{ found: structuredClone(doc), readTime: version(6) }];
    const user = { uid: 'user', getIdToken: vi.fn(async () => 'fixture') };
    const auth = { currentUser: user, app: { options: { projectId: 'demo-allplays' } } };
    const tokenGetter = vi.fn(async () => ({ token: 'test' }));
    registerPrimaryAppCheckContext({ options: auth.app.options, tokenGetter });
    const args = { auth, uid: user.uid, current: () => true, teamId: 'team', sessionId: 'session ', eventId,
        defaults: { players: [{ playerId: 'b', displayName: 'B', status: 'present', checkedInAt: new Date(0) }] } };
    const writes = [];
    const mock = { doc, frame, args, writes, user, tokenGetter, read: frame, ack: () => ({
        writeResults: [{ updateTime: version(4) }], commitTime: version(4)
    }) };
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
        const payload = JSON.parse(init.body);
        const commit = url.endsWith(':commit');
        const response = body => ({ status: 200, url, json: async () => body });
        if (!commit) return response(mock.read(payload));
        writes.push(payload);
        const [write] = payload.writes;
        Object.assign(doc.fields, write.update.fields);
        doc.updateTime = version(4);
        return response(mock.ack());
    }));
    return mock;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete globalThis.__allplaysPrimaryFirebaseOptions;
    delete globalThis.__allplaysPrimaryAppCheckTokenGetter;
});

async function edit(f, between = () => {}) {
    const { snapshot: before } = await classicAttendance(f.args);
    expect(before).toBeTruthy();
    between(f);
    return classicAttendance({ ...f.args, before, intent });
}

describe('Classic attendance intent', () => {
    it('uses the fresh row order, keeps another edit, and sends only owned paths', async () => {
        const f = fixture(saved());
        const result = await edit(f, ({ doc }) => {
            doc.fields.attendance.mapValue.fields.players.arrayValue.values[0] = row('a', { status: str('present') });
            doc.updateTime = version(3);
        });
        expect(result.snapshot.attendance.players.map(p => p.status)).toEqual(['present', 'late']);
        const [write] = f.writes[0].writes;
        expect(write.update.name).toBe(name);
        expect(write.currentDocument).toEqual({ updateTime: version(3) });
        expect(write.updateMask.fieldPaths.sort()).toEqual(['updatedAt', 'attendancePlayers', 'aiContext.presentPlayerIds',
            'attendance.players', 'attendance.checkedInCount', 'attendance.editedAt', 'attendance.updatedAt',
            'aiContext.attendanceSummary.present', 'aiContext.attendanceSummary.late', 'aiContext.attendanceSummary.absent'].sort());
        expect(write.update.fields.attendance.mapValue.fields.players.arrayValue.values[1].mapValue.fields.checkedInAt)
            .toEqual({ timestampValue: version(1) });
        expect(fetch).toHaveBeenCalledTimes(4);
        for (const [url, init] of fetch.mock.calls) {
            expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error',
                headers: { Authorization: 'Bearer fixture', 'X-Firebase-AppCheck': 'test' } });
            if (!url.endsWith(':commit')) expect(JSON.parse(init.body)).toEqual({ documents: [name] });
        }
    });

    it('does not manufacture absent on a partial row; family projection counts only actual marks', async () => {
        const f = fixture(saved());
        const { snapshot } = await edit(f);
        expect(snapshot.attendance.players[0]).toEqual({ playerId: 'a' });
        const record = projection.projectParentPracticeSession({ data: () => snapshot,
            ref: { parent: { parent: { id: 'team' } } } });
        expect(record.attendance).toMatchObject({ recordedCount: 2, presentCount: 1, lateCount: 1, absentCount: 0, legacyVisible: true });
    });

    it.each([undefined, { nullValue: null }])('seeds only confirmed uninitialized attendance: %j', async value => {
        const f = fixture(value, null);
        const { snapshot } = await edit(f);
        expect(snapshot.attendance).toMatchObject({ rosterSize: 1, players: [{ status: 'late', checkedInAt: new Date(0) }] });
    });

    it.each([map({}), map({ players: array() })])('leaves saved empty maps/arrays alone', async value => {
        const f = fixture(value);
        expect((await edit(f)).snapshot.attendance.players).toEqual([]);
        expect(f.writes).toHaveLength(0);
    });

    it('rejects a sub-millisecond selected row conflict even at the same displayed status', async () => {
        const f = fixture(saved());
        const result = await edit(f, ({ doc }) => {
            doc.fields.attendance.mapValue.fields.players.arrayValue.values[1].mapValue.fields.checkedInAt.timestampValue = version(2);
        });
        expect(result.conflict).toBe(true);
        expect(f.writes).toHaveLength(0);
    });

    it.each([
        f => { f.doc.name = name.trim(); },
        f => { f.doc.fields.eventId = str('other'); },
        f => { f.doc.updateTime = version(1); },
        f => { f.doc.updateTime = version(7); },
        f => { delete f.doc.updateTime; },
        f => { f.read = () => [...f.frame(), ...f.frame()]; },
        f => { f.read = () => [{ missing: name, readTime: version(3) }]; },
        f => { f.doc.fields.attendance = map({ players: array(row('b'), row('b')) }); },
        f => { f.doc.fields.attendance = map({ players: { arrayValue: { values: null } } }); },
        f => { f.doc.fields.attendance = map({ players: array(row('b', { detail: map({ corrupt: {} }) })) }); },
        f => { f.doc.fields.aiContext = str('bad'); },
        f => { f.args.auth.currentUser = null; },
        f => { f.read = () => { throw Error('offline'); }; }
    ])('stops before dispatch on invalid or missing evidence %#', async mutate => {
        const f = fixture(saved());
        expect((await edit(f, mutate)).failed).toBe(true);
        expect(f.writes).toHaveLength(0);
    });

    it.each(['token', 'attestation', 'read'])('retires while awaiting %s', async step => {
        const f = fixture(saved());
        const result = await edit(f, () => {
            const retire = () => { f.args.auth.currentUser = { ...f.user }; return 'fixture'; };
            if (step === 'token') f.user.getIdToken.mockImplementationOnce(retire);
            if (step === 'attestation') f.tokenGetter.mockImplementationOnce(retire);
            if (step === 'read') f.read = () => { retire(); return f.frame(); };
        });
        expect(result.failed).toBe(true);
        expect(f.writes).toHaveLength(0);
    });

    it.each(['drop', 'nonadvancing', 'duplicate', 'unreadable', 'mismatch'])('does not replay an uncertain write: %s', async kind => {
        const f = fixture(saved());
        const ack = f.ack;
        f.ack = () => {
            const result = ack();
            if (kind === 'drop') throw Error('offline');
            if (kind === 'nonadvancing') result.writeResults[0].updateTime = version(2);
            if (kind === 'duplicate') result.writeResults.push(result.writeResults[0]);
            if (kind === 'unreadable') f.read = () => [];
            if (kind === 'mismatch') f.doc.fields.attendancePlayers = str('bad');
            return result;
        };
        expect(await edit(f)).toEqual({ failed: true, uncertain: true });
        expect(f.writes).toHaveLength(1);
    });

    it('reports the authoritative newer version rather than the requested mark', async () => {
        const f = fixture(saved()), ack = f.ack;
        f.ack = () => { f.doc.updateTime = version(5); f.doc.fields.attendance = saved(); return ack(); };
        const result = await edit(f);
        expect(result.conflict).toBe(true);
        expect(result.snapshot.attendance.players[1].status).toBe('absent');
    });

    it('bounds credential waits and never dispatches after timeout', async () => {
        vi.useFakeTimers();
        const f = fixture(saved());
        const deferred = Promise.withResolvers();
        f.user.getIdToken.mockReturnValueOnce(deferred.promise);
        const pending = classicAttendance(f.args);
        await vi.advanceTimersByTimeAsync(30000);
        expect((await pending).failed).toBe(true);
        deferred.resolve('fixture');
        await vi.advanceTimersByTimeAsync(1);
        expect(fetch).not.toHaveBeenCalled();
    });
});
