import { releaseVersion } from '../helpers/browser-release.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const drillsHtml = readFileSync(path.resolve(process.cwd(), 'drills.html'), 'utf8');

const updateDoc = vi.fn();
const doc = vi.fn((database, ...segments) => ({ database, path: segments.join('/') }));

vi.mock('../../js/firebase.js?v=4433200', () => ({
    db: { name: 'mock-db' },
    auth: {},
    storage: {},
    collection: vi.fn(),
    getDocs: vi.fn(),
    getDoc: vi.fn(),
    doc,
    addDoc: vi.fn(),
    updateDoc,
    deleteDoc: vi.fn(),
    setDoc: vi.fn(),
    query: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    Timestamp: {
        now: vi.fn(() => 'mock-timestamp'),
        fromDate: vi.fn((value) => value)
    },
    increment: vi.fn(),
    arrayUnion: vi.fn(),
    arrayRemove: vi.fn(),
    deleteField: vi.fn(),
    limit: vi.fn(),
    startAfter: vi.fn(),
    getCountFromServer: vi.fn(),
    onSnapshot: vi.fn(),
    serverTimestamp: vi.fn(),
    collectionGroup: vi.fn(),
    documentId: vi.fn(),
    writeBatch: vi.fn(),
    runTransaction: vi.fn(),
    functions: {},
    httpsCallable: vi.fn(),
    ref: vi.fn(),
    uploadBytes: vi.fn(),
    getDownloadURL: vi.fn(),
    deleteObject: vi.fn()
}));


vi.mock('../../js/firebase-images.js?v=18', () => ({
    imageStorage: {},
    ensureImageAuth: vi.fn(),
    requireImageAuth: vi.fn()
}));

vi.mock('../../js/vendor/firebase-storage.js', () => ({
    uploadBytesResumable: vi.fn()
}));

const { updatePracticeAttendance } = await import('../../js/db.js');

describe('updatePracticeAttendance roster size', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('preserves the full roster denominator when only marked players are submitted', async () => {
        await updatePracticeAttendance('team-1', 'session-1', {
            rosterSize: 12,
            players: [{ playerId: 'p1', displayName: 'Avery', status: 'present' }]
        });

        expect(updateDoc).toHaveBeenCalledWith(
            { database: { name: 'mock-db' }, path: 'teams/team-1/practiceSessions/session-1' },
            expect.objectContaining({
                attendance: expect.objectContaining({
                    rosterSize: 12,
                    checkedInCount: 1,
                    players: [expect.objectContaining({ playerId: 'p1', status: 'present' })]
                })
            })
        );
    });

    it('loads the roster-size fix through a fresh drills page cache key', () => {
        expect(drillsHtml).toContain(`from './js/db.js?v=${releaseVersion('js/db.js')}';`);
        expect(drillsHtml).not.toContain("from './js/db.js?v=94';");
    });
});

it('Classic existing-match upsert keeps the real document id and omits creation-only fields', async () => {
    const { getDocs } = await import('../../js/firebase.js?v=4433200');
    const { upsertPracticeSessionForEvent } = await import('../../js/db.js');
    getDocs.mockResolvedValue({ empty: false, docs: [{ id: 'real ', data: () => ({ id: 'other' }) }] });
    const seed = { attendance: {}, attendancePlayers: 0, aiContext: {}, blocks: [] };
    const id = await upsertPracticeSessionForEvent('team', 'event', seed, { classic: true });
    expect(id).toBe('real ');
    expect(updateDoc).toHaveBeenLastCalledWith(expect.objectContaining({ path: 'teams/team/practiceSessions/real ' }),
        { blocks: [], eventType: 'practice', eventId: 'event', updatedAt: 'mock-timestamp' });
});

it('does not create a Classic practice from an offline cache miss', async () => {
    const { getDocs, addDoc } = await import('../../js/firebase.js?v=4433200');
    const { upsertPracticeSessionForEvent } = await import('../../js/db.js');
    getDocs.mockResolvedValue({ empty: true, metadata: { fromCache: true } });
    await expect(upsertPracticeSessionForEvent('team', 'event', {}, { classic: true }))
        .rejects.toThrow('Practice lookup unavailable');
    expect(addDoc).not.toHaveBeenCalled();
});

it('does not dispatch the upsert if its page retired during the lookup', async () => {
    const { getDocs, addDoc } = await import('../../js/firebase.js?v=4433200');
    const { upsertPracticeSessionForEvent } = await import('../../js/db.js');
    let active = true;
    getDocs.mockImplementationOnce(async () => {
        active = false;
        return { empty: true, metadata: { fromCache: false } };
    });
    await expect(upsertPracticeSessionForEvent('team', 'event', {}, { classic: true, current: () => active }))
        .rejects.toThrow('Practice unavailable');
    expect(addDoc).not.toHaveBeenCalled();
});

it('reopens a match found during Classic creation without writing any seed fields', async () => {
    updateDoc.mockClear();
    const { getDocs, addDoc } = await import('../../js/firebase.js?v=4433200');
    const { upsertPracticeSessionForEvent } = await import('../../js/db.js');
    getDocs.mockResolvedValue({ empty: false, docs: [{ id: 'real ', data: () => ({ id: 'other' }) }] });
    await expect(upsertPracticeSessionForEvent('team', 'event', { blocks: [], duration: 60 },
        { classic: true, reuseExisting: true })).resolves.toBe('real ');
    expect(updateDoc).not.toHaveBeenCalled();
    expect(addDoc).not.toHaveBeenCalled();
});
