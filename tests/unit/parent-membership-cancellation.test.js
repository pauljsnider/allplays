import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    cancelParentMembershipRequest, classifyParentMembershipSelection, listMyParentMembershipRequests
} from '../../js/parent-membership-cancellation.js';

const sdk = vi.hoisted(() => ({
    Timestamp: class Timestamp {
        constructor(seconds, nanoseconds) { Object.assign(this, { seconds, nanoseconds }); }
        toMillis() { return this.seconds * 1000 + this.nanoseconds / 1e6; }
    },
    auth: { currentUser: { uid: 'parent' } }, db: {},
    collectionGroup: vi.fn((_, name) => name),
    doc: vi.fn((_, path) => path),
    getDocs: vi.fn(), query: vi.fn((...args) => args), runTransaction: vi.fn(),
    where: vi.fn((...args) => args)
}));
vi.mock('../../js/firebase.js?v=4433200', () => sdk);

const path = 'teams/first/membershipRequests/parent__player';
const data = { requesterUserId: 'parent', teamId: 'first', playerId: 'player', status: 'pending', relation: 'Guardian' };
const snapshot = (override = {}, refPath = path, id = 'parent__player') => ({
    id, ref: { path: refPath }, data: () => ({ ...data, ...override }), exists: () => true
});
const confirmed = { fromCache: false, hasPendingWrites: false };
async function list(docs, metadata = confirmed) {
    sdk.getDocs.mockResolvedValueOnce({ docs, metadata });
    return listMyParentMembershipRequests('parent');
}
async function selection(override) {
    return (await list([snapshot(override)])).rows[0].selection;
}

beforeEach(() => {
    vi.resetAllMocks();
    sdk.auth.currentUser = { uid: 'parent' };
});

describe('Classic membership request identity and freshness', () => {
    it('uses the SDK path and keeps same-ID siblings and sparse history', async () => {
        const other = snapshot({ teamId: 'second', createdAt: new sdk.Timestamp(1, 0) }, path.replace('/first/', '/second/'));
        const result = await list([snapshot(), other]);
        expect(result.confirmed).toBe(true);
        expect(result.rows.map(row => row.selection.path)).toEqual([other.ref.path, path]);
        expect(sdk.getDocs).toHaveBeenCalledWith(['membershipRequests', ['requesterUserId', '==', 'parent']]);
    });

    it.each([
        [{ id: 'forged' }], [{ teamId: 'second' }], [{ playerId: 'other' }], [{ playerId: ' player' }],
        [{ playerId: '..' }], [{ status: undefined }], [{ status: 'Pending' }], [{ status: 'approved' }],
        [{ createdAt: null }], [{ updatedAt: { seconds: 2, nanoseconds: 0 } }], [{ updatedAt: { seconds: 2, nanoseconds: 1e9 } }],
        [{}, 'misc/first/membershipRequests/parent__player'],
        [{}, 'teams/../membershipRequests/parent__player'], [{}, path, 'other']
    ])('keeps malformed or nonpending owned details read-only (%j %s %s)', async (override, refPath, id) => {
        const result = await list([snapshot(override, refPath, id)]);
        expect(result.confirmed).toBe(true);
        expect(result.rows[0]).toMatchObject({ id: id || 'parent__player', selection: null });
    });

    it.each([
        [[], null], [undefined, confirmed], [[snapshot()], { ...confirmed, fromCache: true }],
        [[snapshot()], { ...confirmed, hasPendingWrites: true }],
        [[snapshot({ requesterUserId: 'other' })], confirmed],
        [[{ data() { throw Error('unreadable'); } }], confirmed]
    ])('rejects incomplete or non-authoritative list inputs', async (docs, metadata) => {
        const result = await list(docs, metadata);
        expect(result.confirmed).toBe(false);
        expect(result.rows.every(row => row.requesterUserId === 'parent')).toBe(true);
    });

    it('rejects signed-out/foreign scope and forged selections before constructing a ref', async () => {
        const selected = await selection();
        expect(await cancelParentMembershipRequest({ ...selected, path: path.replace('/first/', '/other/') }, 'parent', () => true)).toBe('changed');
        sdk.auth.currentUser = null;
        expect(await cancelParentMembershipRequest(selected, 'parent', () => true)).toBe('changed');
        expect(await listMyParentMembershipRequests('parent')).toEqual({ confirmed: false, rows: [] });
        expect(sdk.doc).not.toHaveBeenCalled();
        expect(sdk.runTransaction).not.toHaveBeenCalled();
    });

    it('deletes only the selected unchanged timestamp-less request', async () => {
        const selected = await selection();
        const transaction = { get: vi.fn(async () => snapshot()), delete: vi.fn() };
        sdk.runTransaction.mockImplementation((_, work) => work(transaction));
        expect(await cancelParentMembershipRequest(selected, 'parent', () => true)).toBe('cancelled');
        expect(sdk.doc).toHaveBeenCalledExactlyOnceWith(sdk.db, path);
        expect(transaction.get).toHaveBeenCalledExactlyOnceWith(path);
        expect(transaction.delete).toHaveBeenCalledExactlyOnceWith(path);
    });

    const versions = { createdAt: new sdk.Timestamp(3, 1), updatedAt: new sdk.Timestamp(4, 1) };
    it.each([
        [snapshot({ status: 'approved' }), 'decided'], [snapshot({ status: 'denied', decisionNote: 'Fixture denial' }), 'decided'],
        [{ exists: () => false }, 'missing'], [snapshot({ requesterUserId: 'other' }), 'changed'],
        [snapshot({ ...versions, createdAt: new sdk.Timestamp(3, 2) }), 'changed'],
        [snapshot({ ...versions, updatedAt: new sdk.Timestamp(4, 2) }), 'changed'],
        [snapshot({ ...versions, updatedAt: null }), 'changed'],
        [snapshot({ ...versions, relation: 'Parent' }), 'changed']
    ])('rereads on transaction retry and preserves the competing outcome (%s → %s)', async (later, outcome) => {
        const selected = await selection(versions);
        const first = { get: vi.fn(async () => snapshot(versions)), delete: vi.fn() };
        const retry = { get: vi.fn(async () => later), delete: vi.fn() };
        sdk.runTransaction.mockImplementation(async (_, work) => {
            expect(await work(first)).toBe('cancelled'); // First simulated commit did not win.
            return work(retry);
        });
        expect(await cancelParentMembershipRequest(selected, 'parent', () => true)).toBe(outcome);
        expect(first.delete).toHaveBeenCalledExactlyOnceWith(path);
        expect(retry.get).toHaveBeenCalledExactlyOnceWith(path);
        expect(retry.delete).not.toHaveBeenCalled();
    });

    it.each(['before get', 'during get'])('cannot act when the current operation changes %s', async when => {
        const selected = await selection();
        let active = true;
        const transaction = { get: vi.fn(async () => {
            sdk.auth.currentUser = { uid: 'parent' };
            return snapshot();
        }), delete: vi.fn() };
        sdk.runTransaction.mockImplementation((_, work) => {
            if (when === 'before get') active = false;
            return work(transaction);
        });
        expect(await cancelParentMembershipRequest(selected, 'parent', () => active)).toBe('changed');
        expect(transaction.get).toHaveBeenCalledTimes(when === 'before get' ? 0 : 1);
        expect(transaction.delete).not.toHaveBeenCalled();
    });

    it('classifies permission failures only using the current exact-path request', async () => {
        const original = await selection(versions);
        const { rows: [same, changed, decided, other] } = await list([
            snapshot(versions),
            snapshot({ ...versions, updatedAt: new sdk.Timestamp(4, 1001) }),
            snapshot({ ...versions, status: 'denied' }),
            snapshot({ ...versions, teamId: 'other' }, path.replace('/first/', '/other/'))
        ]);
        expect([same, changed, decided, other, undefined].map(row =>
            classifyParentMembershipSelection(original, row))).toEqual(['same', 'changed', 'decided', 'changed', 'missing']);
    });
});
