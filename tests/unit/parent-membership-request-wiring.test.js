import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';

function readRepoFile(relativePath) {
    return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

describe('parent membership request wiring', () => {
    it('adds self-serve request access controls to the parent dashboard', () => {
        const html = readRepoFile('parent-dashboard.html');

        expect(html).toContain('Request Team Access');
        expect(html).toContain('Cancel request');
        expect(html).toContain('request-team-select');
        expect(html).toContain('request-player-select');
        expect(html).toContain('submit-parent-access-request-btn');
        expect(html).toContain('createParentMembershipRequest');
        expect(html).toContain('listMyParentMembershipRequests');
        expect(html).toContain('Failed to load parent membership requests');
        expect(html).toContain('Unable to load your access requests right now.');
    });

    it.each(['roster', 'existing request'])('stops before writing when the account changes during the %s read', async (stage) => {
        const db = readRepoFile('js/db.js');
        const start = db.indexOf('export async function createParentMembershipRequest(');
        const end = db.indexOf('export async function listMyParentMembershipRequests(', start);
        const auth = { currentUser: { uid: 'parent-1' } };
        let active = true;
        let finishRead;
        const pendingRead = new Promise(resolve => { finishRead = resolve; });
        const players = [{ id: 'player-1' }];
        const snapshot = { exists: () => false };
        const getDoc = vi.fn(() => stage === 'existing request' ? pendingRead : snapshot);
        const setDoc = vi.fn();
        const deps = {
            auth,
            getCurrentUserIdentity: () => ({ userId: auth.currentUser.uid }),
            getTeam: () => ({ name: 'Team' }),
            getPlayers: () => stage === 'roster' ? pendingRead : players,
            getUserProfile: () => ({}),
            buildParentMembershipRequestId: () => 'parent-1__player-1',
            db: {},
            doc: () => ({}),
            getDoc,
            setDoc,
            Timestamp: { now: () => 0 }
        };
        const createRequest = new Function(...Object.keys(deps), `
            ${db.slice(start, end).replace('export ', '')}
            return createParentMembershipRequest;
        `)(...Object.values(deps));
        const request = createRequest('team-1', 'player-1', 'Parent', { active: () => active });
        if (stage === 'existing request') await vi.waitFor(() => expect(getDoc).toHaveBeenCalledOnce());
        active = false; // Same-account re-entry must also invalidate an earlier Dashboard generation.
        finishRead(stage === 'roster' ? players : snapshot);
        await expect(request).rejects.toThrow('signed-in account changed');
        expect(setDoc).not.toHaveBeenCalled();
        if (stage === 'roster') expect(getDoc).not.toHaveBeenCalled();
    });

    it('adds roster approval controls for pending parent membership requests', () => {
        const html = readRepoFile('edit-roster.html');

        expect(html).toContain('Pending Access Requests');
        expect(html).toContain('approve-parent-request-btn');
        expect(html).toContain('deny-parent-request-btn');
        expect(html).toContain('listTeamParentMembershipRequests');
        expect(html).toContain('approveParentMembershipRequest');
        expect(html).toContain('denyParentMembershipRequest');
    });

    it('protects membership request writes in firestore rules', () => {
        const rules = readRepoFile('firestore.rules');

        expect(rules).toContain('match /membershipRequests/{requestId}');
        expect(rules).toContain('match /{path=**}/membershipRequests/{requestId}');
        expect(rules).toContain("request.resource.data.status == 'pending'");
        expect(rules).toContain("request.resource.data.requesterUserId == request.auth.uid");
        expect(rules).toContain("request.resource.data.status in ['approved', 'denied']");
        expect(rules).toContain('isTeamOwnerOrAdmin(teamId)');
    });

    it('allows requesters to resubmit denied membership requests safely', () => {
        const rules = readRepoFile('firestore.rules');

        expect(rules).toContain("resource.data.status == 'denied'");
        expect(rules).toContain('resource.data.requesterUserId == request.auth.uid');
        expect(rules).toContain('requestId == request.auth.uid + "__" + request.resource.data.playerId');
        expect(rules).toContain('request.resource.data.createdAt == resource.data.createdAt');
        expect(rules).toContain('request.resource.data.decidedAt == null');
        expect(rules).toContain('request.resource.data.decisionNote == null');
    });

    it('defines the parent membership request collection-group index', () => {
        const indexes = readRepoFile('firestore.indexes.json');

        expect(indexes).toContain('"collectionGroup": "membershipRequests"');
        expect(indexes).toContain('"fieldPath": "requesterUserId"');
        expect(indexes).toContain('"queryScope": "COLLECTION_GROUP"');
    });
});
