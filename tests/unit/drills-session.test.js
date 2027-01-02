import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { createLinkedDraftScope, snapshotLinkedDraft, rememberDraftNumbers, draftNumberPatch } from '../../js/drills-session.js';
const page = readFileSync('drills.html', 'utf8');
const saveSource = page.slice(page.indexOf('        async function saveSession()'), page.indexOf('        async function sharePracticePlan()'));

it('does not dispatch a Draft during linked startup even if the canvas already has edits', async () => {
    const upsert = vi.fn();
    const saveLinked = vi.fn();
    const save = new Function('state', 'document', 'requireFullPlanningAccess', 'upsertPracticeSessionForEvent',
        'getCheckedInCount', 'showToast', 'parseHashParams', 'draftScope', 'saveLinkedDraft',
        saveSource + '\nreturn saveSession;')(
        { teamId: 'team', eventId: 'event', draftInitialized: true, canvasBlocks: [{ type: 'text' }], homePacketBlocks: [] },
        { getElementById: () => ({ value: '60' }) },
        () => true, upsert, () => 0, vi.fn(), () => ({ eventId: 'event' }), {}, saveLinked
    );
    await save();
    expect(upsert).not.toHaveBeenCalled();
    expect(saveLinked).toHaveBeenCalledOnce();
});

describe('linked Draft scope', () => {
    it('only gives an applied session one flight and gives a persisted return a different flight', () => {
        const scope = createLinkedDraftScope({ uid: 'a', teamId: 'team', eventId: 'event' });
        expect(scope.begin('real')).toBeNull();
        scope.appliedId = 'real';
        expect(scope.begin('shadow')).toBeNull();
        const old = scope.begin('real');
        expect(typeof old).toBe('symbol');
        expect(scope.begin('real')).toBeNull();
        scope.pause();
        expect(scope.matches('a', 'team', 'event')).toBe(false);
        scope.suspended = false;
        expect(scope.matches('b', 'team', 'event')).toBe(false);
        expect(scope.matches('a', 'team', 'other')).toBe(false);
        expect(scope.begin('real')).not.toBe(old);
        scope.retired = true;
        expect(scope.begin('real')).toBeNull();
        expect(scope.matches('a', 'team', 'event')).toBe(false);
    });

    it('does not revive unresolved hydration on return', () => {
        const scope = createLinkedDraftScope({ uid: 'a', teamId: 'team', eventId: 'event' });
        scope.pause();
        scope.suspended = false;
        expect(scope.matches('a', 'team', 'event')).toBe(false);
    });
});

it('copies nested timeline values without packet or attendance fields or flattening SDK values', () => {
    class Timestamp {}
    const timestamp = new Timestamp();
    const nested = { notes: ['before'], timestamp };
    const result = snapshotLinkedDraft({
        date: '2027-02-20', duration: '83', eventId: 'event',
        blocks: [{ _editing: true, order: 12, nested }, { order: 9, title: 'Second' }],
        attendancePlayers: 0, homePacketContent: { blocks: ['preview'] }
    });
    nested.notes[0] = 'after';
    expect(result).toEqual({
        date: new Date('2027-02-20'), duration: 83, eventId: 'event', eventType: 'practice',
        sourcePage: 'drills', status: 'draft',
        blocks: [{ order: 0, nested: { notes: ['before'], timestamp } }, { order: 1, title: 'Second' }]
    });
    expect(result.blocks[0].nested.timestamp).toBe(timestamp);
    expect(Object.isFrozen(result.blocks[0].nested.notes)).toBe(true);
});

it.each(['shadow', '', undefined])('opts into the real lookup ID without changing the default (%s)', async embeddedId => {
    const dbSource = readFileSync('js/db.js', 'utf8');
    const source = dbSource.match(/export (async function getPracticeSessionByEvent\([\s\S]+?\n\})/)[1];
    const data = embeddedId === undefined ? { eventId: 'event' } : { eventId: 'event', id: embeddedId };
    const sdkSnapshot = { empty: false, docs: [{ id: 'real', data: () => data }] };
    const lookup = new Function('db', 'query', 'collection', 'where', 'limitQuery', 'getDocs',
        source + '\nreturn getPracticeSessionByEvent;')({}, vi.fn(), vi.fn(), vi.fn(), vi.fn(), async () => sdkSnapshot);
    expect(await lookup('team', 'event')).toEqual({ id: 'real', ...data });
    expect(await lookup('team', 'event', { useDocumentId: true })).toEqual({ ...data, id: 'real' });
});

it.each(['pending', 'zero', 'wrong-id', 'wrong-event', 'matching'])(
    'requires matching hydrated data after the startup create acknowledgement (%s)', async mode => {
        const source = page.slice(page.indexOf('        async function loadOrCreateEventSession('),
            page.indexOf('        function applySessionData('));
        const scope = { teamId: 'team', eventId: 'event', appliedId: null };
        const state = { accessLevel: 'full' };
        const reread = Promise.withResolvers();
        const lookup = vi.fn().mockResolvedValue(null);
        const exact = vi.fn().mockReturnValue(reread.promise);
        const upsert = vi.fn(async () => { state.sessionId = 'real'; return 'real'; });
        const apply = vi.fn(session => { state.sessionId = session.id; });
        const load = new Function('state', 'document', 'isCurrentDraft', 'getPracticeSessionByEvent',
            'createClassicSession', 'getPracticeSession', 'currentPracticePage', 'applySessionData', 'setDraftStatus', source + '\nreturn loadOrCreateEventSession;')(
            state, { getElementById: () => ({ value: '' }) }, () => mode !== 'pending' || !scope.retired,
            lookup, upsert, exact, () => true, apply, vi.fn()
        );
        const completion = load(scope);
        await vi.waitFor(() => expect(exact).toHaveBeenCalledOnce());
        expect(state.sessionId).toBe('real');
        expect(scope.appliedId).toBeNull();
        expect(apply).not.toHaveBeenCalled();
        expect(lookup).toHaveBeenCalledExactlyOnceWith('team', 'event', { classic: true, useDocumentId: true });
        expect(exact).toHaveBeenCalledExactlyOnceWith('team', 'real', { useDocumentId: true });
        scope.retired = mode === 'pending';
        reread.resolve(mode === 'zero' ? null : {
            id: mode === 'wrong-id' ? 'another' : 'real', eventId: mode === 'wrong-event' ? 'another' : 'event'
        });
        if (['zero', 'wrong-id', 'wrong-event'].includes(mode)) await expect(completion).rejects.toThrow();
        else await completion;
        expect(scope.appliedId).toBe(mode === 'matching' ? 'real' : null);
        expect(apply).toHaveBeenCalledTimes(mode === 'matching' ? 1 : 0);
        expect(upsert).toHaveBeenCalledOnce();
    }
);

it.each(['target', 'session', 'page-flight'])('does not announce a settled write after replacement (%s)', async replacement => {
    const source = page.slice(page.indexOf('        async function saveLinkedDraft('),
        page.indexOf('        async function saveSession()'));
    const scope = createLinkedDraftScope({ uid: 'user', teamId: 'team', eventId: 'event' });
    scope.appliedId = 'real';
    const state = { accessLevel: 'full', sessionId: 'real', canvasBlocks: [{ title: 'First' }] };
    let current = true;
    const pending = Promise.withResolvers();
    const update = vi.fn(() => pending.promise);
    const status = vi.fn();
    const draft = new Function('document', 'state', 'isCurrentDraft', 'snapshotLinkedDraft',
        'updatePracticeSession', 'setDraftStatus', source + '\nreturn saveLinkedDraft;')(
        { getElementById: () => ({ value: '2027-02-20' }) }, state, () => current, snapshotLinkedDraft, update, status
    );
    const result = draft(scope);
    expect(update).toHaveBeenCalledExactlyOnceWith('team', 'real', expect.objectContaining({ eventId: 'event' }));
    if (replacement === 'target') current = false;
    if (replacement === 'session') state.sessionId = 'another';
    if (replacement === 'page-flight') {
        scope.pause();
        scope.suspended = false;
        scope.begin('real');
    }
    const flight = scope.flight;
    pending.resolve();
    await result;
    expect(status.mock.calls).toEqual([['Saving draft…', true]]);
    if (replacement === 'page-flight') expect(scope.flight).toBe(flight);
});

it('keeps the original numeric encoding with the moved block, not with its position or a later edit', () => {
    const wide = '9007199254740993';
    const blocks = [{ extra: Number(wide), duration: 12 }, { extra: 1 }];
    const map = fields => ({ mapValue: { fields } });
    const document = (...values) => ({ data: { value: map({ blocks: { arrayValue: { values } } }) } });
    rememberDraftNumbers(blocks, { _document: document(
        map({ extra: { integerValue: wide }, duration: { doubleValue: 12 } }),
        map({ extra: { integerValue: '1' } })
    ) });
    blocks.reverse();
    blocks[1].duration = 17;
    const saved = snapshotLinkedDraft({ blocks, date: '2027-02-20' });
    blocks[1].extra = 42;
    const first = { extra: { integerValue: '1' } };
    const second = { extra: { doubleValue: Number(wide) }, duration: { integerValue: '17' } };
    draftNumberPatch(saved.blocks)({ _mutations: [document(map(first), map(second))] });
    expect(first.extra).toEqual({ integerValue: '1' });
    expect(second).toEqual({ extra: { integerValue: wide }, duration: { integerValue: '17' } });
    expect(draftNumberPatch(snapshotLinkedDraft({ blocks, date: '2027-02-20' }).blocks)).toBeUndefined();
});
