import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { createLinkedDraftScope, snapshotLinkedDraft } from '../../js/drills-session.js';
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
