import { beforeEach, describe, expect, it, vi } from 'vitest';

const legacyMocks = vi.hoisted(() => ({
    createParentMembershipRequest: vi.fn(),
    db: { kind: 'mock-db' },
    discoverPublicTeams: vi.fn(),
    doc: vi.fn((_db: unknown, path: string, id: string) => ({ path: `${path}/${id}` })),
    getTeam: vi.fn(),
    getPlayers: vi.fn(),
    listMyParentMembershipRequests: vi.fn(),
    runTransaction: vi.fn()
}));

const authServiceMocks = vi.hoisted(() => ({
    firebaseAuth: { currentUser: { uid: 'parent-1' } as { uid: string } | null }
}));

vi.mock('./adapters/legacyParentTools', () => legacyMocks);
vi.mock('./authService', () => authServiceMocks);

import { cancelParentAccessRequest, discoverParentAccessTeams, loadParentAccessTeam } from './parentToolsAccessService';

describe('parentToolsAccessService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        authServiceMocks.firebaseAuth.currentUser = { uid: 'parent-1' };
    });

    it('searches public teams with bounded cursor pagination and preserves nextCursor', async () => {
        legacyMocks.discoverPublicTeams.mockResolvedValue({
            teams: [
                { id: 'private-team', name: 'Private Wolves', isPublic: false },
                { id: 'team-1', name: 'Austin Bats', sport: 'Soccer', city: 'Austin', state: 'TX', zip: '73301', isPublic: true }
            ],
            nextCursor: { id: 'team-1' }
        });

        await expect(discoverParentAccessTeams({
            searchText: '  Austin  ',
            cursor: { id: 'previous' },
            pageSize: 12
        })).resolves.toEqual({
            teams: [
                { id: 'team-1', name: 'Austin Bats', sport: 'Soccer', city: 'Austin', state: 'TX', zip: '73301' }
            ],
            nextCursor: { id: 'team-1' }
        });

        expect(legacyMocks.discoverPublicTeams).toHaveBeenCalledWith({
            searchText: 'Austin',
            cursor: { id: 'previous' },
            pageSize: 12
        });
    });

    it('loads one public active team by id for deep-linked access requests', async () => {
        legacyMocks.getTeam.mockResolvedValue({
            id: 'team-late',
            name: 'Late Team',
            sport: 'Soccer',
            isPublic: true
        });

        await expect(loadParentAccessTeam('team-late')).resolves.toEqual({
            id: 'team-late',
            name: 'Late Team',
            sport: 'Soccer',
            city: '',
            state: '',
            zip: ''
        });

        expect(legacyMocks.getTeam).toHaveBeenCalledWith('team-late');
    });

    it('does not expose a private deep-linked team', async () => {
        legacyMocks.getTeam.mockResolvedValue({
            id: 'team-private',
            name: 'Private Team',
            isPublic: false
        });

        await expect(loadParentAccessTeam('team-private')).resolves.toBeNull();
    });

    it('cancels the signed-in parent own pending access request in a transaction (#4436)', async () => {
        const deleted: unknown[] = [];
        legacyMocks.runTransaction.mockImplementation(async (_db: unknown, callback: (tx: any) => Promise<void>) => {
            await callback({
                get: async () => ({
                    exists: () => true,
                    data: () => ({ requesterUserId: 'parent-1', status: 'pending', playerId: 'player-1' })
                }),
                delete: (ref: unknown) => deleted.push(ref)
            });
        });

        await expect(cancelParentAccessRequest('team-1', 'parent-1__player-1')).resolves.toEqual({
            success: true,
            requestId: 'parent-1__player-1'
        });
        expect(deleted).toEqual([{ path: 'teams/team-1/membershipRequests/parent-1__player-1' }]);
    });

    it('rejects cancelling another parent request or a non-pending request (#4436)', async () => {
        const deleted: unknown[] = [];
        legacyMocks.runTransaction.mockImplementationOnce(async (_db: unknown, callback: (tx: any) => Promise<void>) => {
            await callback({
                get: async () => ({
                    exists: () => true,
                    data: () => ({ requesterUserId: 'other-parent', status: 'pending', playerId: 'player-1' })
                }),
                delete: (ref: unknown) => deleted.push(ref)
            });
        });
        await expect(cancelParentAccessRequest('team-1', 'other-parent__player-1'))
            .rejects.toThrow('You can only cancel your own access requests.');

        legacyMocks.runTransaction.mockImplementationOnce(async (_db: unknown, callback: (tx: any) => Promise<void>) => {
            await callback({
                get: async () => ({
                    exists: () => true,
                    data: () => ({ requesterUserId: 'parent-1', status: 'approved', playerId: 'player-1' })
                }),
                delete: (ref: unknown) => deleted.push(ref)
            });
        });
        await expect(cancelParentAccessRequest('team-1', 'parent-1__player-1'))
            .rejects.toThrow('Only pending access requests can be cancelled.');
        expect(deleted).toEqual([]);
    });
});
