// @vitest-environment jsdom
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
    Capacitor: {
        isNativePlatform: () => false
    }
}), { virtual: true });

vi.mock('@capacitor-firebase/authentication', () => ({
    FirebaseAuthentication: {}
}), { virtual: true });

vi.mock('../../js/db.js', () => ({
    addPlayer: vi.fn(),
    applyRosterCsvImportOperations: vi.fn(),
    getAggregatedStatsForGames: vi.fn(),
    getAdSpaceSponsors: vi.fn(),
    getConfigs: vi.fn(),
    getGames: vi.fn(),
    inviteParent: vi.fn(),
    getLocalAttractionSponsors: vi.fn(),
    getPlayers: vi.fn(),
    getPlayersWithPrivateRosterContacts: vi.fn(),
    getPlayerTrackingStatuses: vi.fn(),
    getPublicTrackingItems: vi.fn(),
    getRosterFieldDefinitions: vi.fn(),
    getTeam: vi.fn(),
    getAllUsers: vi.fn(),
    updateTeam: vi.fn(),
    getEvents: vi.fn(),
    updateEvent: vi.fn(),
    updateGame: vi.fn(),
    grantScorekeeperAccess: vi.fn(),
    grantTeamMediaManagerAccess: vi.fn(),
    grantVideographerAccess: vi.fn(),
    inviteAdmin: vi.fn(),
    addTeamAdminEmail: vi.fn(),
    revokeScorekeeperAccess: vi.fn(),
    revokeTeamMediaManagerAccess: vi.fn(),
    revokeVideographerAccess: vi.fn(),
    deactivatePlayer: vi.fn(),
    deleteLegacyImageUpload: vi.fn(),
    reactivatePlayer: vi.fn(),
    setPlayerPrivateRosterProfileFields: vi.fn(),
    uploadPlayerPhoto: vi.fn(),
    uploadTeamPhoto: vi.fn()
}));

vi.mock('../../apps/app/src/lib/adapters/parentAccessDb', () => ({
    readParentTeam: (id) => getTeam(id, { includeInactive: true }),
    readParentRoster: (id) => getPlayers(id, { includeInactive: true })
}));

vi.mock('../../js/firebase.js', () => ({
    collection: vi.fn((db, name) => ({ db, name })),
    db: {},
    doc: vi.fn((db, ...segments) => ({ db, path: segments.join('/'), id: segments.at(-1) })),
    functions: { name: 'functions' },
    getDoc: vi.fn(),
    getDocs: vi.fn(),
    httpsCallable: vi.fn(() => vi.fn().mockResolvedValue({ data: { success: true } })),
    query: vi.fn((...parts) => parts),
    where: vi.fn((field, op, value) => ({ field, op, value }))
}));

vi.mock('../../js/auth.js', () => ({
    sendInviteEmail: vi.fn()
}));

vi.mock('../../js/invite-email.js', () => ({
    queueInviteEmail: vi.fn()
}));

vi.mock('../../js/stat-leaderboards.js', async () => {
    const actual = await vi.importActual('../../js/stat-leaderboards.js');
    return {
        ...actual,
        buildPlayerLeaderboardSnapshot: vi.fn(actual.buildPlayerLeaderboardSnapshot),
        selectAnalyticsConfig: vi.fn(actual.selectAnalyticsConfig)
    };
});

vi.mock('../../js/player-tracking-summary.js', async () => {
    const actual = await vi.importActual('../../js/player-tracking-summary.js');
    return {
        ...actual,
        getVisiblePlayerTrackingSummary: vi.fn(actual.getVisiblePlayerTrackingSummary)
    };
});

vi.mock('../../apps/app/src/lib/authService.ts', () => ({
    firebaseAuth: { app: { options: { projectId: 'demo-allplays' } } },
    getNativeAuthIdToken: vi.fn()
}));
vi.mock('../../apps/app/src/lib/profileService.ts', () => ({
    loadProfileDocument: vi.fn(async () => ({}))
}));

import { __resetTeamDetailBaseSnapshotCacheForTests, addRosterPlayerForApp, applyRosterImportPlanForApp, buildAdminAcceptInviteUrl, buildPublicTeamGamesIcsUrl, buildRosterParentInviteSummaries, buildTeamDetailModel, canExposePublicFanFeed, createRosterParentInviteForApp, deactivateRosterPlayerForApp, grantScorekeeperAccessForApp, grantTeamMediaManagerAccessForApp, grantVideographerAccessForApp, inviteTeamAdminForApp, loadParentTeamDetail, loadParentTeamDetailBootstrap, loadRosterFieldDefinitionsForApp, loadTeamDetailInsights, loadTeamDetailSponsors, loadTeamRosterParentInvites, loadTeamStaffPermissions, reactivateRosterPlayerForApp, retryRosterParentInviteEmailForApp, revokeScorekeeperAccessForApp, revokeTeamAdminAccessForApp, revokeTeamMediaManagerAccessForApp, revokeVideographerAccessForApp, saveTeamScheduleNotificationsForApp, updateTeamSettingsForApp } from '../../apps/app/src/lib/teamDetailService.ts';
import { collection, doc, functions, getDoc, getDocs, httpsCallable, query, where } from '../../js/firebase.js';
import { addPlayer, applyRosterCsvImportOperations, deleteLegacyImageUpload, getAggregatedStatsForGames, getAdSpaceSponsors, getAllUsers, getConfigs, getEvents, getGames, getLocalAttractionSponsors, getPlayerTrackingStatuses, getPlayers, getPlayersWithPrivateRosterContacts, getPublicTrackingItems, getRosterFieldDefinitions, getTeam, grantScorekeeperAccess, grantTeamMediaManagerAccess, grantVideographerAccess, inviteAdmin, inviteParent, addTeamAdminEmail, revokeScorekeeperAccess, revokeTeamMediaManagerAccess, revokeVideographerAccess, deactivatePlayer, reactivatePlayer, setPlayerPrivateRosterProfileFields, updateEvent, updateGame, updateTeam, uploadPlayerPhoto, uploadTeamPhoto } from '../../js/db.js';
import { sendInviteEmail } from '../../js/auth.js';
import { queueInviteEmail } from '../../js/invite-email.js';
import { buildPlayerLeaderboardSnapshot } from '../../js/stat-leaderboards.js';
import { getVisiblePlayerTrackingSummary } from '../../js/player-tracking-summary.js';
import { loadProfileDocument } from '../../apps/app/src/lib/profileService.ts';

beforeEach(() => {
    __resetTeamDetailBaseSnapshotCacheForTests();
    vi.clearAllMocks();
    loadProfileDocument.mockResolvedValue({});
    getPlayersWithPrivateRosterContacts.mockImplementation((teamId, options = {}) => (
        Array.isArray(options.players) ? options.players : getPlayers(teamId, options)
    ));
    getDoc.mockResolvedValue({
        id: '',
        exists: () => false,
        data: () => ({})
    });
});

describe('React app team detail model', () => {

    it('uses the non-cache-busted firebase module path so the app build can resolve it', async () => {
        const source = await import('node:fs/promises').then(async ({ readFile }) => {
            const { resolve, dirname } = await import('node:path');
            const testFilePath = fileURLToPath(import.meta.url);
            return readFile(resolve(dirname(testFilePath), '../../apps/app/src/lib/teamDetailService.ts'), 'utf8');
        });

        const adapterSource = await import('node:fs/promises').then(async ({ readFile }) => {
            const { resolve, dirname } = await import('node:path');
            const testFilePath = fileURLToPath(import.meta.url);
            return readFile(resolve(dirname(testFilePath), '../../apps/app/src/lib/adapters/legacyTeamDetail.ts'), 'utf8');
        });

        expect(source).toContain("from './adapters/legacyTeamDetail';");
        expect(source).toContain("from './adapters/legacyHedgedRead';");
        const readFallbackSource = source.slice(
            source.indexOf('async function readWithNativeFallback'),
            source.indexOf('async function writeWithNativeFallback')
        );
        expect(readFallbackSource).toContain('raceFirstSuccessfulRead({');
        expect(readFallbackSource).not.toContain('if (!isNativeRuntime()) throw error;');
        const nativeListSource = source.slice(
            source.indexOf('async function nativeListCollection'),
            source.indexOf('function encodeFirestoreValue')
        );
        expect(nativeListSource).toContain('listNativeFirestoreCollectionPages(');
        expect(nativeListSource).not.toContain('payload.documents');
        const nativeRequestSource = source.slice(
            source.indexOf('async function nativeFirestoreRequest'),
            source.indexOf('function decodeFirestoreValue')
        );
        expect(nativeRequestSource).toContain("const isReadOnly = method === 'GET' || path.includes(':runQuery');");
        expect(nativeRequestSource).toContain('if (response.status === 401)');
        const privateRosterFallbackSource = source.slice(
            source.indexOf('async function loadPrivateTeamPlayersViaRest'),
            source.indexOf('async function loadTeamGames')
        );
        expect(privateRosterFallbackSource).toContain('/private/profile`');
        expect(privateRosterFallbackSource).toContain('photoOwnershipLoaded: true');
        expect(privateRosterFallbackSource).toContain('() => loadPrivateTeamPlayersViaRest(normalizedTeamId, publicPlayers)');
        expect(privateRosterFallbackSource).not.toContain('() => Promise.resolve(publicPlayers)');
        const configFallbackSource = source.slice(
            source.indexOf('async function loadTeamConfigs'),
            source.indexOf('async function loadTeamTrackingItems')
        );
        expect(configFallbackSource).not.toContain('.catch(() => [])');
        expect(adapterSource).toContain("from '@legacy/firebase.js';");
        expect(source).not.toContain("firebase.js?v=");
        expect(adapterSource).not.toContain("firebase.js?v=");
    });

    it('creates one normalized admin invite for the app and builds fallback links', async () => {
        inviteAdmin.mockResolvedValue({ code: ' CODE 1 ', teamName: 'Bears', existingUser: false });
        addTeamAdminEmail.mockResolvedValue(undefined);
        sendInviteEmail.mockResolvedValue({ success: true });

        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);

        const result = await inviteTeamAdminForApp(' team-1 ', ' Coach@Example.com ', { uid: 'owner-1', email: 'owner@example.com', roles: ['coach'] });

        expect(inviteAdmin).toHaveBeenCalledWith('team-1', 'coach@example.com');
        expect(addTeamAdminEmail).not.toHaveBeenCalled();
        expect(sendInviteEmail).toHaveBeenCalledWith('coach@example.com', 'CODE 1', 'admin', { teamName: 'Bears' });
        expect(result).toMatchObject({
            email: 'coach@example.com',
            status: 'sent',
            code: 'CODE 1',
            teamName: 'Bears',
            acceptInviteUrl: 'https://allplays.ai/app/#/accept-invite?code=CODE+1&type=admin'
        });
        expect(buildAdminAcceptInviteUrl('A&B', 'https://allplays.ai')).toBe('https://allplays.ai/app/#/accept-invite?code=A%26B&type=admin');
    });

    it('returns fallback invite code details when app email delivery fails', async () => {
        inviteAdmin.mockResolvedValue({ code: 'FALLBACK1', teamName: 'Bears', existingUser: false });
        addTeamAdminEmail.mockResolvedValue(undefined);
        sendInviteEmail.mockRejectedValue(new Error('SMTP offline'));

        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);

        const result = await inviteTeamAdminForApp('team-1', 'coach@example.com', { uid: 'owner-1', email: 'owner@example.com', roles: ['coach'] });

        expect(result.status).toBe('fallback_code');
        expect(result.code).toBe('FALLBACK1');
        expect(result.acceptInviteUrl).toBe('https://allplays.ai/app/#/accept-invite?code=FALLBACK1&type=admin');
    });

    it('rejects missing team id or email before creating app admin invites', async () => {
        inviteAdmin.mockClear();
        await expect(inviteTeamAdminForApp('', 'coach@example.com')).rejects.toThrow('Team ID is required.');
        await expect(inviteTeamAdminForApp('team-1', '   ')).rejects.toThrow('Admin email is required.');
        expect(inviteAdmin).not.toHaveBeenCalled();
    });

    it('requires owner, adminEmails membership, or platform admin access before creating or revoking team admin access', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', ownerEmail: 'owner@example.com', adminEmails: [' coach@example.com ', 'COACH@example.com '] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteAdmin.mockResolvedValue({ code: 'CODE1', teamName: 'Bears', existingUser: false });
        addTeamAdminEmail.mockResolvedValue(undefined);
        sendInviteEmail.mockResolvedValue({ success: true });

        // A user with no relationship to the team at all (not owner, not in
        // adminEmails, not platform admin) must still be rejected.
        await expect(inviteTeamAdminForApp('team-1', 'newcoach@example.com', { uid: 'stranger-1', email: 'stranger@example.com', roles: [] })).rejects.toThrow('You do not have permission to manage admins for this team.');
        await expect(revokeTeamAdminAccessForApp('team-1', 'coach@example.com', { uid: 'stranger-1', email: 'stranger@example.com', roles: [] })).rejects.toThrow('You do not have permission to manage admins for this team.');

        // A user listed in team.adminEmails (but not owner/platformAdmin) has full team
        // access on the legacy site (js/team-access.js hasFullTeamAccess, gating
        // edit-team.html's admin management UI), so the app must allow it too instead
        // of drifting into a narrower, owner/platform-admin-only check.
        await expect(inviteTeamAdminForApp('team-1', 'newcoach@example.com', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] })).resolves.toMatchObject({ email: 'newcoach@example.com' });
        await revokeTeamAdminAccessForApp('team-1', 'coach@example.com', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] });
        expect(httpsCallable).toHaveBeenCalledWith(functions, 'revokeTeamAdminAccess');
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'coach@example.com' });
        expect(updateTeam).not.toHaveBeenCalled();

        httpsCallable.mockClear();
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', ownerEmail: 'owner@example.com', adminEmails: [' coach@example.com ', 'COACH@example.com '] });
        await revokeTeamAdminAccessForApp('team-1', ' Coach@Example.com ', { uid: 'owner-1', email: 'owner@example.com', roles: ['coach'] });
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'coach@example.com' });

        httpsCallable.mockClear();
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', ownerEmail: 'owner@example.com', adminEmails: ['coach@example.com'] });
        await revokeTeamAdminAccessForApp('team-1', 'coach@example.com', { uid: 'admin-1', email: 'admin@example.com', isPlatformAdmin: true, roles: [] });
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'coach@example.com' });

        httpsCallable.mockClear();
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', ownerEmail: 'owner@example.com', adminEmails: ['coach@example.com'] });
        await revokeTeamAdminAccessForApp('team-1', 'coach@example.com', { uid: 'admin-2', email: 'platform@example.com', roles: ['platformAdmin'] });
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'coach@example.com' });

        httpsCallable.mockClear();
        await revokeTeamAdminAccessForApp('team-1', 'owner@example.com', { uid: 'owner-1', email: 'owner@example.com', roles: ['coach'] });
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'owner@example.com' });

        getTeam.mockResolvedValue({ id: 'team-1', ownerEmail: 'legacy-owner@example.com', adminEmails: ['legacy-owner@example.com'] });
        await expect(revokeTeamAdminAccessForApp('team-1', 'legacy-owner@example.com', { uid: 'legacy-owner', email: 'legacy-owner@example.com', roles: ['coach'] })).rejects.toThrow('The team owner cannot be removed from staff access.');

        __resetTeamDetailBaseSnapshotCacheForTests();
        httpsCallable.mockClear();
        getTeam.mockResolvedValue({
            id: 'team-1',
            ownerEmail: 'current-owner@example.com',
            ownerEmailLower: 'former-owner@example.com',
            adminEmails: ['former-owner@example.com']
        });
        await revokeTeamAdminAccessForApp('team-1', 'former-owner@example.com', { uid: 'platform-admin', email: 'platform@example.com', roles: ['platformAdmin'] });
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'former-owner@example.com' });

        __resetTeamDetailBaseSnapshotCacheForTests();
        httpsCallable.mockClear();
        getTeam.mockResolvedValue({
            id: 'team-1',
            ownerId: 'owner-1',
            ownerEmail: 'owner@example.com',
            ownerEmailLower: 'former@example.com',
            adminEmails: ['former@example.com']
        });
        await revokeTeamAdminAccessForApp('team-1', 'former@example.com', { uid: 'owner-1', email: 'owner@example.com', roles: ['coach'] });
        expect(httpsCallable.mock.results.at(-1).value).toHaveBeenCalledWith({ teamId: 'team-1', email: 'former@example.com' });
    });

    it('requires full team access before creating parent invites in the app helper', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({ code: 'ABCD1234', autoLinked: false, existingUser: false, teamName: 'Bears', playerName: 'Pat Star' });

        await expect(createRosterParentInviteForApp('team-1', { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'] }, { id: 'player-1', number: '9' })).rejects.toThrow('You do not have permission to invite parents for this team.');
        expect(inviteParent).not.toHaveBeenCalled();

        const result = await createRosterParentInviteForApp('team-1', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] }, { id: 'player-1', number: '9' });
        expect(inviteParent).toHaveBeenCalledWith('team-1', 'player-1', '9', '', 'Parent');
        expect(result).toMatchObject({
            code: 'ABCD1234',
            inviteUrl: 'https://allplays.ai/app/#/accept-invite?code=ABCD1234&type=parent',
            status: 'pending',
            email: null,
            emailQueued: false,
            emailError: null,
            emailSent: false
        });
    });

    it('confirms parent email delivery when the on-create trigger is delayed', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({ code: 'ABCD1234', autoLinked: false, existingUser: false, teamName: 'Bears', playerName: 'Pat Star' });
        queueInviteEmail.mockResolvedValue({ queued: true });

        const result = await createRosterParentInviteForApp(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { id: 'player-1', number: '9' },
            { email: ' Parent@Example.com ', relation: 'Guardian' }
        );

        expect(inviteParent).toHaveBeenCalledWith('team-1', 'player-1', '9', 'parent@example.com', 'Guardian');
        expect(queueInviteEmail).toHaveBeenCalledWith('ABCD1234');
        expect(result).toMatchObject({
            email: 'parent@example.com',
            emailQueued: true,
            emailDeduplicated: false,
            emailSent: true,
            emailError: null
        });
    });

    it('confirms delivery already queued by the on-create trigger', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({ code: 'ABCD1234', autoLinked: false, existingUser: false, teamName: 'Bears', playerName: 'Pat Star' });
        queueInviteEmail.mockResolvedValue({ queued: true, deduplicated: true });

        const result = await createRosterParentInviteForApp(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { id: 'player-1', number: '9' },
            { email: 'parent@example.com', relation: 'Guardian' }
        );

        expect(queueInviteEmail).toHaveBeenCalledWith('ABCD1234');
        expect(result).toMatchObject({
            emailQueued: true,
            emailDeduplicated: true,
            emailSent: true,
            emailError: null
        });
    });

    it('preserves a retryable state when trigger and explicit queue confirmation fail', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({ code: 'ABCD1234', autoLinked: false, existingUser: false, teamName: 'Bears', playerName: 'Pat Star' });
        queueInviteEmail.mockRejectedValue(new Error('mail unavailable'));

        const result = await createRosterParentInviteForApp(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { id: 'player-1', number: '9' },
            { email: 'parent@example.com', relation: 'Guardian' }
        );

        expect(queueInviteEmail).toHaveBeenCalledWith('ABCD1234');
        expect(result).toMatchObject({
            code: 'ABCD1234',
            email: 'parent@example.com',
            emailQueued: false,
            emailSent: false,
            emailError: 'mail unavailable',
            status: 'pending'
        });
    });

    it('uses the idempotent queue coordinate to confirm delivery for a reused invite', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({
            code: 'ABCD1234',
            created: false,
            reused: true,
            autoLinked: false,
            existingUser: false,
            teamName: 'Bears',
            playerName: 'Pat Star'
        });
        queueInviteEmail.mockResolvedValue({ queued: true, deduplicated: true });

        const result = await createRosterParentInviteForApp(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { id: 'player-1', number: '9' },
            { email: 'parent@example.com', relation: 'Guardian' }
        );

        expect(queueInviteEmail).toHaveBeenCalledWith('ABCD1234');
        expect(result).toMatchObject({
            code: 'ABCD1234',
            created: false,
            reused: true,
            emailQueued: true,
            emailDeduplicated: true,
            emailSent: true,
            emailError: null
        });
    });

    it('reports callable throttling without claiming an email was sent', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        const throttled = Object.assign(new Error('Too many parent invites.'), {
            code: 'functions/resource-exhausted'
        });
        inviteParent.mockRejectedValue(throttled);

        await expect(createRosterParentInviteForApp(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { id: 'player-1', number: '9' },
            { email: 'parent@example.com', relation: 'Guardian' }
        )).rejects.toThrow('Too many parent invites. Please wait and try again. No email was sent.');
        expect(queueInviteEmail).not.toHaveBeenCalled();
    });

    it('reports an auto-linked invite as retryable when email queue confirmation fails', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({
            code: 'AUTOLINK',
            autoLinked: true,
            existingUser: true,
            teamName: 'Bears',
            playerName: 'Pat Star'
        });
        queueInviteEmail.mockRejectedValue(new Error('mail unavailable'));

        const result = await createRosterParentInviteForApp(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { id: 'player-1', number: '9' },
            { email: 'parent@example.com', relation: 'Parent' }
        );

        expect(result).toMatchObject({
            code: 'AUTOLINK',
            status: 'accepted',
            autoLinked: true,
            emailQueued: false,
            emailSent: false,
            emailError: 'mail unavailable'
        });
    });

    it('keeps saved roster changes when one sibling invite email fails and scopes each invite to its player', async () => {
        const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] };
        const submittedOperations = [
            {
                type: 'add',
                payload: { name: 'Sibling One', number: '21' },
                inviteRequests: [{ email: 'parent@allplays.ai', relation: 'Parent' }],
                errors: []
            },
            {
                type: 'add',
                payload: { name: 'Sibling Two', number: '22' },
                inviteRequests: [{ email: 'parent@allplays.ai', relation: 'Guardian' }],
                errors: []
            }
        ];
        const savedOperations = [
            { ...submittedOperations[0], playerId: 'player-1' },
            { ...submittedOperations[1], playerId: 'player-2' }
        ];
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        applyRosterCsvImportOperations.mockResolvedValue(savedOperations);
        inviteParent
            .mockResolvedValueOnce({
                code: 'SIBLING1',
                autoLinked: false,
                existingUser: false,
                teamName: 'Bears',
                playerName: 'Sibling One'
            })
            .mockResolvedValueOnce({
                code: 'SIBLING2',
                autoLinked: true,
                existingUser: true,
                teamName: 'Bears',
                playerName: 'Sibling Two'
            });
        queueInviteEmail
            .mockResolvedValueOnce({ queued: true })
            .mockRejectedValueOnce(new Error('mail unavailable'));

        const result = await applyRosterImportPlanForApp('team-1', coachUser, submittedOperations);

        expect(applyRosterCsvImportOperations).toHaveBeenCalledWith('team-1', submittedOperations);
        expect(inviteParent).toHaveBeenNthCalledWith(
            1,
            'team-1',
            'player-1',
            '21',
            'parent@allplays.ai',
            'Parent'
        );
        expect(inviteParent).toHaveBeenNthCalledWith(
            2,
            'team-1',
            'player-2',
            '22',
            'parent@allplays.ai',
            'Guardian'
        );
        expect(queueInviteEmail).toHaveBeenNthCalledWith(1, 'SIBLING1');
        expect(queueInviteEmail).toHaveBeenNthCalledWith(2, 'SIBLING2');
        expect(result.savedOperations).toEqual(savedOperations);
        expect(result.inviteResults).toEqual([
            {
                playerId: 'player-1',
                email: 'parent@allplays.ai',
                status: 'emailed',
                emailStatus: 'emailed',
                code: 'SIBLING1'
            },
            {
                playerId: 'player-2',
                email: 'parent@allplays.ai',
                status: 'linked',
                emailStatus: 'retryable',
                error: 'mail unavailable',
                code: 'SIBLING2'
            }
        ]);
        expect(result.invitationSummary).toEqual({
            linked: 1,
            emailed: 1,
            retryable: 1,
            failed: 0,
            retryableRecipients: ['parent@allplays.ai'],
            failedRecipients: []
        });
    });

    it('resumes AI roster invitations without repeating an already committed roster batch', async () => {
        const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] };
        const operation = {
            type: 'add',
            payload: { name: 'Retry Player', number: '14' },
            inviteRequests: [{ email: 'family@allplays.ai', relation: 'Parent' }],
            errors: []
        };
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        applyRosterCsvImportOperations.mockImplementation(async (teamId, operations) => operations);
        inviteParent.mockResolvedValue({
            code: 'RETRY123',
            autoLinked: false,
            existingUser: false,
            teamName: 'Bears',
            playerName: 'Retry Player'
        });
        queueInviteEmail.mockResolvedValue({ queued: true });

        await applyRosterImportPlanForApp('team-1', coachUser, [operation], {
            pendingActionId: 'ai_retry1'
        });
        await applyRosterImportPlanForApp('team-1', coachUser, [operation], {
            pendingActionId: 'ai_retry1',
            rosterAlreadyApplied: true
        });

        expect(applyRosterCsvImportOperations).toHaveBeenCalledTimes(1);
        expect(applyRosterCsvImportOperations).toHaveBeenCalledWith(
            'team-1',
            [expect.objectContaining({
                type: 'add',
                playerId: 'ai_retry1_player_1'
            })],
            {
                pendingActionId: 'ai_retry1',
                userId: 'coach-1'
            }
        );
        expect(inviteParent).toHaveBeenCalledTimes(2);
        expect(inviteParent).toHaveBeenNthCalledWith(
            2,
            'team-1',
            'ai_retry1_player_1',
            '14',
            'family@allplays.ai',
            'Parent',
            { idempotencyKey: 'ai_retry1:invite:ai_retry1_player_1:family@allplays.ai' }
        );
    });

    it('lets another current manager retry an accepted auto-linked invite without creating a second invite', async () => {
        const coachUser = { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] };
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1' });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getDocs.mockResolvedValue({
            docs: [{
                id: 'invite-doc-1',
                data: () => ({
                    type: 'parent_invite',
                    code: 'ABCD1234',
                    teamId: 'team-1',
                    teamName: 'Bears',
                    playerId: 'player-1',
                    playerName: 'Pat Star',
                    email: 'parent@example.com',
                    generatedBy: 'another-manager',
                    used: true,
                    status: 'accepted',
                    createdAt: { toMillis: () => 200 }
                })
            }]
        });
        queueInviteEmail.mockResolvedValue({ queued: true, deduplicated: false });

        const result = await retryRosterParentInviteEmailForApp(
            'team-1',
            coachUser,
            { id: 'player-1', name: 'Pat Star' },
            ' Parent@Example.com '
        );

        expect(queueInviteEmail).toHaveBeenCalledWith('ABCD1234', { forceNewDelivery: true });
        expect(inviteParent).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            code: 'ABCD1234',
            email: 'parent@example.com',
            emailQueued: true,
            emailDeduplicated: false,
            teamName: 'Bears',
            playerName: 'Pat Star'
        });
    });

    it('loads normalized roster field definitions only for full team staff', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getRosterFieldDefinitions.mockResolvedValue([
            {
                key: 'grad_year',
                label: 'Grad Year',
                type: 'menu',
                options: [{ value: '2028', label: '2028' }],
                required: true,
                active: true,
                sortOrder: 1
            }
        ]);

        await expect(loadRosterFieldDefinitionsForApp('team-1', { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'] })).rejects.toThrow('You do not have permission to manage roster players for this team.');

        const fields = await loadRosterFieldDefinitionsForApp('team-1', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] });
        expect(getRosterFieldDefinitions).toHaveBeenCalledWith('team-1', expect.objectContaining({ id: 'team-1' }));
        expect(fields).toEqual(expect.arrayContaining([
            expect.objectContaining({
                key: 'position',
                label: 'Position'
            }),
            expect.objectContaining({
                key: 'grad_year',
                label: 'Grad Year',
                type: 'menu',
                options: [{ value: '2028', label: '2028' }],
                required: true
            })
        ]));
    });

    it('splits private roster fields out of the public player doc when creating roster players', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getRosterFieldDefinitions.mockResolvedValue([
            {
                key: 'grad_year',
                label: 'Grad Year',
                type: 'menu',
                visibility: 'public',
                options: [{ value: '2028', label: '2028' }],
                required: true,
                active: true,
                sortOrder: 1
            },
            {
                key: 'captain',
                label: 'Captain',
                type: 'checkbox',
                visibility: 'public',
                options: [],
                required: false,
                active: true,
                sortOrder: 2
            },
            {
                key: 'medical_notes',
                label: 'Medical Notes',
                type: 'text',
                visibility: 'admins',
                options: [],
                required: false,
                active: true,
                sortOrder: 3
            }
        ]);
        uploadPlayerPhoto.mockResolvedValue({
            url: 'https://img.example.test/player-1.png',
            path: 'profile-photos/teams/team-1/players/player-1/player.png'
        });
        applyRosterCsvImportOperations.mockImplementation(async (_teamId, operations) => operations);

        const photoFile = new File(['abc'], 'player.png', { type: 'image/png' });
        const result = await addRosterPlayerForApp(' team-1 ', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] }, {
            name: ' Pat Star ',
            number: ' 9 ',
            photoFile,
            rosterFieldValues: {
                position: 'Forward',
                grad_year: '2028',
                captain: true,
                medical_notes: 'Peanut allergy'
            }
        });

        const reservedPlayerId = uploadPlayerPhoto.mock.calls[0][1].playerId;
        expect(reservedPlayerId).toEqual(expect.any(String));
        expect(uploadPlayerPhoto).toHaveBeenCalledWith(photoFile, {
            returnUpload: true,
            teamId: 'team-1',
            playerId: reservedPlayerId
        });
        expect(applyRosterCsvImportOperations).toHaveBeenNthCalledWith(1, 'team-1', [{
            type: 'add',
            playerId: reservedPlayerId,
            payload: {
                name: 'Pat Star',
                number: '9',
                photoUrl: null,
                photoPath: null,
                position: 'Forward',
                profile: {
                    customFields: {
                        position: 'Forward',
                        grad_year: '2028',
                        captain: true
                    }
                }
            },
            privateRosterFields: { medical_notes: 'Peanut allergy' }
        }]);
        expect(applyRosterCsvImportOperations).toHaveBeenNthCalledWith(2, 'team-1', [{
            type: 'update',
            playerId: reservedPlayerId,
            payload: {
                photoUrl: 'https://img.example.test/player-1.png',
                photoPath: 'profile-photos/teams/team-1/players/player-1/player.png'
            }
        }]);
        expect(result).toEqual({
            playerId: reservedPlayerId,
            player: {
                name: 'Pat Star',
                number: '9',
                photoUrl: 'https://img.example.test/player-1.png',
                photoPath: 'profile-photos/teams/team-1/players/player-1/player.png',
                position: 'Forward',
                profile: {
                    customFields: {
                        position: 'Forward',
                        grad_year: '2028',
                        captain: true
                    }
                }
            }
        });
    });

    it('creates the browser owner before upload and rolls back a photo when final persistence fails', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getRosterFieldDefinitions.mockResolvedValue([]);
        uploadPlayerPhoto.mockResolvedValue({
            url: 'https://img.example.test/new-player.png',
            path: 'profile-photos/teams/team-1/players/new-player/new-player.png'
        });
        applyRosterCsvImportOperations
            .mockImplementationOnce(async (_teamId, operations) => operations)
            .mockRejectedValueOnce(Object.assign(
                new Error('player photo save denied'),
                { code: 'permission-denied' }
            ));

        await expect(addRosterPlayerForApp('team-1', { uid: 'coach-1', email: 'coach@example.com' }, {
            name: 'Pat Star',
            photoFile: new File(['abc'], 'player.png', { type: 'image/png' }),
            rosterFieldValues: {}
        })).resolves.toMatchObject({
            player: { photoUrl: null },
            photoWarning: expect.stringContaining('player photo save denied')
        });

        expect(applyRosterCsvImportOperations.mock.invocationCallOrder[0]).toBeLessThan(uploadPlayerPhoto.mock.invocationCallOrder[0]);
        expect(deleteLegacyImageUpload).toHaveBeenCalledWith(
            'profile-photos/teams/team-1/players/new-player/new-player.png'
        );
    });

    it('validates required roster fields before creating a roster player', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getRosterFieldDefinitions.mockResolvedValue([
            {
                key: 'grad_year',
                label: 'Grad Year',
                type: 'menu',
                options: [{ value: '2028', label: '2028' }],
                required: true,
                active: true,
                sortOrder: 1
            }
        ]);

        await expect(addRosterPlayerForApp('team-1', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] }, {
            name: 'Pat Star',
            rosterFieldValues: {}
        })).rejects.toThrow('Grad Year is required.');

        expect(addPlayer).not.toHaveBeenCalled();
        expect(uploadPlayerPhoto).not.toHaveBeenCalled();
    });

    it('treats accepted roster invites as linked when legacy parent scope is stored in parentPlayerKeys', () => {
        const summaries = buildRosterParentInviteSummaries({
            teamId: 'team-1',
            players: [
                { id: 'player-1', name: 'Pat Star' },
                { id: 'player-2', name: 'Sam Wing' }
            ],
            pendingParentInvites: [
                { playerId: 'player-1', code: 'PENDING1', type: 'parent_invite', used: false }
            ],
            confirmedTeamMembers: [
                {
                    id: 'parent-1',
                    parentPlayerKeys: ['team-1::player-1']
                },
                {
                    id: 'parent-2',
                    parentOf: [{ teamId: 'team-1', playerId: 'player-2' }],
                    parentTeamIds: ['team-1'],
                    parentPlayerKeys: ['team-1::player-2']
                }
            ]
        });

        expect(summaries).toEqual([
            {
                playerId: 'player-1',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 1,
                latestPendingCode: 'PENDING1'
            },
            {
                playerId: 'player-2',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 0,
                latestPendingCode: ''
            }
        ]);
    });

    it('counts accepted roster parents from player private contact data without requiring users queries', () => {
        const summaries = buildRosterParentInviteSummaries({
            teamId: 'team-1',
            players: [
                {
                    id: 'player-1',
                    name: 'Pat Star',
                    privateProfileParents: [{ userId: 'parent-1', name: 'Pat Parent', email: 'pat@example.com', relation: 'Dad' }]
                },
                {
                    id: 'player-2',
                    name: 'Sam Wing',
                    privateProfileParents: [{ name: 'Robin Import', email: 'robin@example.com', relation: 'Guardian', source: 'roster-csv' }]
                }
            ],
            pendingParentInvites: []
        });

        expect(summaries).toEqual([
            {
                playerId: 'player-1',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 0,
                latestPendingCode: ''
            },
            {
                playerId: 'player-2',
                status: 'none',
                acceptedParentCount: 0,
                pendingInviteCount: 0,
                latestPendingCode: ''
            }
        ]);
    });

    it('adds confirmed parent links that are not already represented by roster contacts', () => {
        const summaries = buildRosterParentInviteSummaries({
            teamId: 'team-1',
            players: [
                {
                    id: 'player-1',
                    name: 'Pat Star',
                    parents: [{ userId: 'parent-1', email: 'parent1@example.com' }]
                }
            ],
            pendingParentInvites: [],
            confirmedTeamMembers: [
                { id: 'parent-1', email: 'parent1@example.com', parentPlayerKeys: ['team-1::player-1'] },
                { id: 'parent-2', email: 'parent2@example.com', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }
            ]
        });

        expect(summaries[0]).toMatchObject({
            playerId: 'player-1',
            status: 'accepted',
            acceptedParentCount: 2
        });
    });

    it('loads roster parent invites from targeted linked users instead of scanning all users', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            ownerId: 'coach-1',
            adminEmails: []
        });
        getPlayers.mockResolvedValue([
            {
                id: 'player-1',
                name: 'Pat Star',
                parents: [{ userId: 'parent-1', email: 'parent1@example.com' }]
            },
            {
                id: 'player-2',
                name: 'Sam Wing'
            }
        ]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            if (ref.path === 'users/parent-1') {
                return { id: 'parent-1', exists: () => true, data: () => ({ email: 'parent1@example.com', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                return {
                    docs: [
                        { id: 'invite-1', data: () => ({ email: 'pending@example.com', playerId: 'player-1', teamId: 'team-1', code: 'PENDING1', type: 'parent_invite', used: false, expiresAt: { toMillis: () => future } }) }
                    ]
                };
            }
            if (filter.field === 'email') {
                return { docs: [] };
            }
            if (filter.field === 'parentTeamIds') {
                return { docs: [] };
            }
            if (filter.field === 'parentPlayerKeys' && filter.value === 'team-1::player-2') {
                return {
                    docs: [
                        { id: 'parent-2', data: () => ({ email: 'parent2@example.com', parentPlayerKeys: ['team-1::player-2'] }) }
                    ]
                };
            }
            return { docs: [] };
        });

        const summaries = await loadTeamRosterParentInvites('team-1', { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] });

        expect(summaries).toEqual([
            {
                playerId: 'player-1',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 1,
                latestPendingCode: 'PENDING1'
            },
            {
                playerId: 'player-2',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 0,
                latestPendingCode: ''
            }
        ]);
        expect(getAllUsers).not.toHaveBeenCalled();
        expect(doc).toHaveBeenCalledWith({}, 'users', 'coach-1');
        expect(doc).toHaveBeenCalledWith({}, 'users', 'parent-1');
        expect(doc).not.toHaveBeenCalledWith({}, 'users', 'parent-2');
        expect(where).toHaveBeenCalledWith('parentPlayerKeys', 'array-contains', 'team-1::player-2');
    });

    it('wraps scorekeeper and roster active-state mutations with app validation', async () => {
        grantScorekeeperAccess.mockResolvedValue(undefined);
        revokeScorekeeperAccess.mockResolvedValue(undefined);
        grantTeamMediaManagerAccess.mockResolvedValue(undefined);
        revokeTeamMediaManagerAccess.mockResolvedValue(undefined);
        grantVideographerAccess.mockResolvedValue(undefined);
        revokeVideographerAccess.mockResolvedValue(undefined);
        deactivatePlayer.mockResolvedValue(undefined);
        reactivatePlayer.mockResolvedValue(undefined);

        await grantScorekeeperAccessForApp(' team-1 ', ' member-1 ');
        await revokeScorekeeperAccessForApp('team-1', 'member-1');
        await grantTeamMediaManagerAccessForApp(' team-1 ', ' member-media ');
        await revokeTeamMediaManagerAccessForApp('team-1', 'member-media');
        await grantVideographerAccessForApp(' team-1 ', ' member-2 ');
        await revokeVideographerAccessForApp('team-1', 'member-2');
        await deactivateRosterPlayerForApp(' team-1 ', ' player-1 ');
        await reactivateRosterPlayerForApp('team-1', 'player-1');

        expect(grantScorekeeperAccess).toHaveBeenCalledWith('team-1', 'member-1');
        expect(revokeScorekeeperAccess).toHaveBeenCalledWith('team-1', 'member-1');
        expect(grantTeamMediaManagerAccess).toHaveBeenCalledWith('team-1', 'member-media');
        expect(revokeTeamMediaManagerAccess).toHaveBeenCalledWith('team-1', 'member-media');
        expect(grantVideographerAccess).toHaveBeenCalledWith('team-1', 'member-2');
        expect(revokeVideographerAccess).toHaveBeenCalledWith('team-1', 'member-2');
        expect(deactivatePlayer).toHaveBeenCalledWith('team-1', 'player-1');
        expect(reactivatePlayer).toHaveBeenCalledWith('team-1', 'player-1');

        grantScorekeeperAccess.mockClear();
        grantTeamMediaManagerAccess.mockClear();
        grantVideographerAccess.mockClear();
        deactivatePlayer.mockClear();
        reactivatePlayer.mockClear();
        await expect(grantScorekeeperAccessForApp('', 'member-1')).rejects.toThrow('Team ID is required.');
        await expect(grantScorekeeperAccessForApp('team-1', '')).rejects.toThrow('Team member user ID is required.');
        await expect(grantTeamMediaManagerAccessForApp('', 'member-1')).rejects.toThrow('Team ID is required.');
        await expect(grantTeamMediaManagerAccessForApp('team-1', '')).rejects.toThrow('Team member user ID is required.');
        await expect(grantVideographerAccessForApp('', 'member-1')).rejects.toThrow('Team ID is required.');
        await expect(grantVideographerAccessForApp('team-1', '')).rejects.toThrow('Team member user ID is required.');
        await expect(deactivateRosterPlayerForApp('', 'player-1')).rejects.toThrow('Team ID is required.');
        await expect(reactivateRosterPlayerForApp('team-1', '')).rejects.toThrow('Player ID is required.');
        expect(grantScorekeeperAccess).not.toHaveBeenCalled();
        expect(grantTeamMediaManagerAccess).not.toHaveBeenCalled();
        expect(grantVideographerAccess).not.toHaveBeenCalled();
        expect(deactivatePlayer).not.toHaveBeenCalled();
        expect(reactivatePlayer).not.toHaveBeenCalled();
    });

    it('invalidates cached team detail snapshots after scorekeeper mutations so refreshed permissions reflect the write', async () => {
        getTeam
            .mockResolvedValueOnce({
                id: 'team-1',
                name: 'Bears',
                ownerId: 'owner-1',
                adminEmails: ['coach@example.com'],
                teamPermissions: { scorekeeping: { mode: 'selected', memberIds: [] } }
            })
            .mockResolvedValueOnce({
                id: 'team-1',
                name: 'Bears',
                ownerId: 'owner-1',
                adminEmails: ['coach@example.com'],
                teamPermissions: { scorekeeping: { mode: 'selected', memberIds: ['parent-1'] } }
            });
        getPlayers.mockResolvedValue([
            {
                id: 'player-1',
                name: 'Pat Star',
                parents: [{ userId: 'parent-1', name: 'Parent One', email: 'parent@example.com' }]
            }
        ]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getAllUsers.mockResolvedValue([]);
        getDocs.mockResolvedValue({ docs: [] });
        grantScorekeeperAccess.mockResolvedValue(undefined);

        const managerUser = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] };

        const beforeGrant = await loadTeamStaffPermissions('team-1', managerUser);
        expect(beforeGrant.scorekeeperGrantTargets).toEqual([
            { userId: 'parent-1', name: 'Parent One', email: 'parent@example.com', playerNames: ['Pat Star'], isGranted: false }
        ]);

        await grantScorekeeperAccessForApp('team-1', 'parent-1');

        const afterGrant = await loadTeamStaffPermissions('team-1', managerUser);
        expect(afterGrant.scorekeeperGrantTargets).toEqual([
            { userId: 'parent-1', name: 'Parent One', email: 'parent@example.com', playerNames: ['Pat Star'], isGranted: true }
        ]);
        expect(getTeam).toHaveBeenCalledTimes(2);
    });

    it('normalizes and saves team schedule reminder defaults without rewriting existing events', async () => {
        updateTeam.mockResolvedValue(undefined);
        getEvents.mockResolvedValue([
            { id: 'game-1', type: 'game', date: new Date('2000-06-01T18:00:00Z'), status: 'completed' },
            { id: 'practice-1', type: 'practice', date: new Date('2100-06-02T18:00:00Z'), status: 'cancelled' }
        ]);
        updateGame.mockResolvedValue(undefined);
        updateEvent.mockResolvedValue(undefined);

        const saved = await saveTeamScheduleNotificationsForApp(' team-1 ', { enabled: false, reminderHours: 99, delivery: 'email' });

        expect(updateTeam).toHaveBeenCalledWith('team-1', {
            scheduleNotifications: {
                enabled: false,
                reminderHours: 24,
                delivery: 'team_chat'
            }
        });
        expect(getEvents).not.toHaveBeenCalled();
        expect(updateGame).not.toHaveBeenCalled();
        expect(updateEvent).not.toHaveBeenCalled();
        expect(saved).toMatchObject({
            enabled: false,
            reminderHours: 24,
            delivery: 'team_chat',
            hasExplicitReminderHours: false,
            summary: 'Fallback reminder window: 24 hours before event start. No team default is set yet.'
        });
    });

    it('builds public fan feed URLs and gates them to public or shareable games', () => {
        window.__ALLPLAYS_CONFIG__ = {
            publicTeamGamesIcsFunctionUrl: 'https://calendar.example.test/publicTeamGamesIcs',
            calendarFetchFunctionUrl: 'https://calendar.example.test/fetchCalendarIcs'
        };

        expect(buildPublicTeamGamesIcsUrl('team 1.blue:varsity')).toBe('https://calendar.example.test/publicTeamGamesIcs?teamId=team%201.blue%3Avarsity');
        expect(buildPublicTeamGamesIcsUrl('team/1')).toBe('');
        expect(buildPublicTeamGamesIcsUrl('x'.repeat(129))).toBe('');
        expect(buildPublicTeamGamesIcsUrl('')).toBe('');
        expect(canExposePublicFanFeed(
            { isPublic: false, active: true },
            [
                { id: 'shareable-game', type: 'game', shareable: true, isPrivate: false, visibility: '', status: 'scheduled', liveStatus: '' },
                { id: 'practice-1', type: 'practice', isPublic: true, status: 'scheduled', liveStatus: '' }
            ]
        )).toBe(true);
        expect(canExposePublicFanFeed(
            { active: true },
            [
                { id: 'legacy-private-game', type: 'game', visibility: '', isPrivate: false, shareable: false, publicCalendar: false, status: 'scheduled', liveStatus: '' }
            ]
        )).toBe(false);
        expect(canExposePublicFanFeed(
            { isPublic: false, active: true },
            [
                { id: 'private-game', type: 'game', visibility: 'private', isPrivate: true, shareable: false, status: 'scheduled', liveStatus: '' },
                { id: 'deleted-game', type: 'game', isPublic: true, status: 'deleted', liveStatus: '' },
                { id: 'practice-2', type: 'practice', isPublic: true, status: 'scheduled', liveStatus: '' }
            ]
        )).toBe(false);
        expect(canExposePublicFanFeed(
            { isPublic: true, active: true },
            [
                { id: 'public-team-game', type: 'game', visibility: '', isPrivate: false, status: 'scheduled', liveStatus: '' }
            ]
        )).toBe(true);

        delete window.__ALLPLAYS_CONFIG__;
        expect(buildPublicTeamGamesIcsUrl('team-1_blue')).toBe('https://us-central1-game-flow-c6311.cloudfunctions.net/publicTeamGamesIcs?teamId=team-1_blue');
    });

    it('projects team.html parent features into the native team model', () => {
        // The completed game belongs to the viewer's current season; the
        // later fixtures must stay upcoming regardless of the runner's date.
        vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
        onTestFinished(() => { vi.useRealTimers(); });
        const model = buildTeamDetailModel({
            teamId: 'team-1',
            team: {
                name: 'Bears',
                sport: 'Basketball',
                photoUrl: 'https://img.example.test/team.png',
                leagueUrl: 'https://league.example.test',
                bracketUrl: 'https://bracket.example.test/path',
                standingsConfig: { enabled: true },
                registrationSource: { provider: 'Sports Connect', externalTeamId: 'EXT-1' },
                privateCalendarFeedUrl: 'https://calendar.example.test/private.ics?token=must-not-project',
                calendarSubscriptionToken: 'must-not-project'
            },
            players: [
                { id: 'player-1', name: 'Pat Star', number: '9', photoUrl: 'https://img.example.test/player.png' },
                { id: 'player-2', name: 'Sam Wing', number: '12' },
                { id: 'player-3', name: 'Taylor Bench', number: '22', active: false }
            ],
            games: [
                { id: 'game-1', opponent: 'Falcons', date: new Date('2100-06-01T18:00:00Z'), status: 'scheduled', homeScore: null, awayScore: null, shareable: true },
                { id: 'game-2', opponent: 'Wolves', date: new Date('2026-05-01T18:00:00Z'), status: 'completed', homeScore: 42, awayScore: 35, isHome: true },
                { id: 'practice-1', type: 'practice', title: 'Practice', date: new Date('2100-06-02T18:00:00Z') }
            ],
            configs: [{
                id: 'basketball',
                name: 'Basketball',
                columns: ['pts'],
                statDefinitions: [{ id: 'pts', label: 'Points', acronym: 'PTS', topStat: true, visibility: 'public', scope: 'player' }]
            }],
            user: { uid: 'user-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent'], parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] },
            seasonStatsByPlayerId: {
                'player-1': { pts: 88 },
                'player-2': { pts: 31 }
            },
            trackingItems: [{ id: 'item-1', title: 'Bring ball', public: true }],
            trackingStatuses: [{ itemId: 'item-1', playerId: 'player-1', status: 'complete', public: true }],
            sponsors: [{ id: 'sponsor-1', name: 'Pizza Place', description: 'After game', imageUrl: 'https://img.example.test/pizza.png', websiteUrl: 'https://pizza.example.test' }]
        });

        expect(model.team.photoUrl).toBe('https://img.example.test/team.png');
        expect(model.team.bracketUrl).toBe('https://bracket.example.test/path');
        expect(model.team.isPublic).toBe(true);
        expect(model.team.isExplicitlyPublic).toBe(false);
        expect(model.team.active).toBe(true);
        expect(model.team.scheduleNotifications).toMatchObject({
            enabled: true,
            reminderHours: 24,
            delivery: 'team_chat',
            hasExplicitReminderHours: false,
            summary: 'Fallback reminder window: 24 hours before event start. No team default is set yet.'
        });
        expect(model.team.registrationProvider.map((row) => row.value)).toContain('Sports Connect');
        expect(model.team).not.toHaveProperty('privateCalendarFeedUrl');
        expect(model.team).not.toHaveProperty('calendarSubscriptionToken');
        expect(model.players.find((player) => player.id === 'player-1').photoUrl).toBe('https://img.example.test/player.png');
        expect(model.players.map((player) => player.id)).toEqual(['player-1', 'player-2']);
        expect(model.inactivePlayers).toEqual([
            expect.objectContaining({ id: 'player-3', active: false, name: 'Taylor Bench' })
        ]);
        expect(model.linkedPlayers.map((player) => player.id)).toEqual(['player-1']);
        expect(model.record).toMatchObject({ wins: 1, losses: 0, ties: 0, gamesPlayed: 1 });
        expect(model.upcomingEvents.map((event) => event.id)).toEqual(['game-1', 'practice-1']);
        expect(model.upcomingEvents[0]).toMatchObject({ shareable: true, isPrivate: false, publicCalendar: false, liveStatus: '', statTrackerConfigLabel: 'No config assigned', statTrackerConfigExists: false });
        expect(model.standings.currentRow.record).toBe('1-0');
        expect(model.leaderboards[0].leaders[0]).toMatchObject({ playerId: 'player-1', formattedValue: '88' });
        expect(model.trackingSummaries[0].items[0]).toMatchObject({ title: 'Bring ball', isComplete: true });
        expect(model.sponsors[0].imageUrl).toBe('https://img.example.test/pizza.png');
        expect(model.statTrackerConfigs).toEqual([
            expect.objectContaining({
                id: 'basketball',
                name: 'Basketball',
                baseType: 'Custom',
                isBasketball: false,
                columnCount: 1,
                columnNames: ['pts'],
                assignedUpcomingGames: []
            })
        ]);
        expect(model.canManageTeam).toBe(false);
    });

    it('marks linked players from childId and parentPlayerKeys parent scopes', () => {
        const childIdModel = buildTeamDetailModel({
            teamId: 'team-1',
            team: { name: 'Bears', sport: 'Basketball' },
            players: [
                { id: 'player-1', name: 'Pat Star' },
                { id: 'player-2', name: 'Sam Wing' }
            ],
            user: {
                uid: 'parent-1',
                email: 'parent@example.com',
                roles: ['parent'],
                parentOf: [{ teamId: 'team-1', childId: 'player-2' }]
            }
        });
        const keyOnlyModel = buildTeamDetailModel({
            teamId: 'team-1',
            team: { name: 'Bears', sport: 'Basketball' },
            players: [
                { id: 'player-1', name: 'Pat Star' },
                { id: 'player-2', name: 'Sam Wing' }
            ],
            user: {
                uid: 'parent-1',
                email: 'parent@example.com',
                roles: ['parent'],
                parentOf: [],
                parentPlayerKeys: ['team-1::player-1']
            }
        });

        expect(childIdModel.linkedPlayers.map((player) => player.id)).toEqual(['player-2']);
        expect(keyOnlyModel.linkedPlayers.map((player) => player.id)).toEqual(['player-1']);
    });

    it('hydrates stale parent access from the profile before building the team detail model', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', sport: 'Basketball' });
        getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star' },
            { id: 'player-2', name: 'Sam Wing' }
        ]);
        getPlayersWithPrivateRosterContacts.mockImplementation((_teamId, options = {}) => options.players);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        loadProfileDocument.mockResolvedValue({
            parentOf: [{ teamId: 'team-1', childId: 'player-2' }],
            parentPlayerKeys: ['team-1::player-2']
        });

        const model = await loadParentTeamDetailBootstrap('team-1', {
            uid: 'parent-1',
            email: 'parent@example.com',
            roles: ['parent'],
            parentOf: [],
            parentPlayerKeys: []
        });

        expect(loadProfileDocument).toHaveBeenCalledWith('parent-1', { verifyParentAccess: true });
        expect(model.linkedPlayers.map((player) => player.id)).toEqual(['player-2']);
    });

    it('normalizes edge cases for linked players, events, streams, registration, and sponsors', () => {
        const model = buildTeamDetailModel({
            teamId: 'team/with slash',
            team: {
                name: 'Edge Bears',
                sport: 'Soccer',
                logoUrl: 'https://img.example.test/logo.png',
                twitchChannel: 'allplayslive',
                scheduleNotifications: { enabled: false, reminderHours: '48', delivery: 'email' },
                registrationProvider: {
                    providerName: 'League Apps',
                    teamId: 'remote-team-1',
                    syncStatus: 'ok'
                }
            },
            players: [
                { id: 'player-10', name: 'Zed Runner', number: '10', userId: 'user-1', photoUrl: 'https://img.example.test/zed.png' },
                { id: 'player-2', name: 'Amy Wing', number: '2', active: true },
                { id: 'player-99', name: 'Inactive Player', number: '1', active: false }
            ],
            games: [
                { id: 'cancelled-game', opponent: 'Cancelled', date: new Date('2100-06-04T18:00:00Z'), status: 'cancelled' },
                { id: 'future-practice', type: 'practice', title: 'Practice', date: new Date('2100-06-03T18:00:00Z') },
                { id: 'future-game', opponent: 'Falcons', date: new Date('2100-06-02T18:00:00Z'), status: 'scheduled' },
                { id: 'scored-past', opponent: 'Wolves', date: new Date('2020-06-01T18:00:00Z'), status: 'scheduled', homeScore: 3, awayScore: 2, isHome: true },
                { id: 'final-game', opponent: 'Lions', date: new Date('2020-05-01T18:00:00Z'), status: 'final', homeScore: 1, awayScore: 1, isHome: false }
            ],
            configs: [],
            user: {
                uid: 'user-1',
                email: 'parent@example.com',
                roles: ['parent'],
                playerKeys: ['team/with slash::player-2']
            },
            sponsors: [
                { id: 's1', name: 'Sponsor 1', description: '', imageUrl: null, websiteUrl: 'https://one.example.test' },
                { id: 's2', name: 'Sponsor 2', description: '', imageUrl: null, websiteUrl: 'https://two.example.test' },
                { id: 's3', name: 'Sponsor 3', description: '', imageUrl: null, websiteUrl: 'https://three.example.test' },
                { id: 's4', name: 'Sponsor 4', description: '', imageUrl: null, websiteUrl: 'https://four.example.test' },
                { id: 's5', name: 'Sponsor 5', description: '', imageUrl: null, websiteUrl: 'https://five.example.test' }
            ]
        });

        expect(model.team.photoUrl).toBe('https://img.example.test/logo.png');
        expect(model.team.streamUrl).toBe('https://twitch.tv/allplayslive');
        expect(model.team.scheduleNotifications).toMatchObject({
            enabled: false,
            reminderHours: 48,
            delivery: 'team_chat',
            hasExplicitReminderHours: true,
            summary: 'Team default reminder window: 48 hours before event start.'
        });
        expect(model.team.websiteUrl).toBe('https://allplays.ai/team.html#teamId=team%2Fwith+slash');
        expect(model.team.editTeamUrl).toBe('https://allplays.ai/edit-team.html#teamId=team%2Fwith+slash');
        expect(model.team.mediaUrl).toBe('https://allplays.ai/team-media.html#teamId=team%2Fwith+slash');
        expect(model.team.registrationProvider).toEqual([
            { label: 'Provider', value: 'League Apps' },
            { label: 'Provider team ID', value: 'remote-team-1', copyable: true },
            { label: 'Last sync', value: 'Ok' }
        ]);
        expect(model.players.map((player) => player.id)).toEqual(['player-2', 'player-10']);
        expect(model.linkedPlayers.map((player) => player.id)).toEqual(['player-2', 'player-10']);
        expect(model.upcomingEvents.map((event) => event.id)).toEqual(['future-game', 'future-practice']);
        expect(model.upcomingEvents.map((event) => event.id)).not.toContain('cancelled-game');
        expect(model.recentResults.map((event) => event.id)).toEqual(['scored-past', 'final-game']);
        expect(model.counts).toMatchObject({ games: 4, practices: 1, completedGames: 1 });
        expect(model.sponsors.map((sponsor) => sponsor.id)).toEqual(['s1', 's2', 's3', 's4']);
    });

    it('builds read-only stat tracker config summaries for migrated and legacy shapes', () => {
        const now = new Date('2026-06-12T18:00:00Z').getTime();
        const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);

        const model = buildTeamDetailModel({
            teamId: 'team-1',
            team: {
                name: 'Bears',
                sport: 'Basketball',
                ownerId: 'coach-1',
                adminEmails: ['coach@example.com']
            },
            games: [
                { id: 'game-1', opponent: 'Falcons', date: new Date('2100-06-01T18:00:00Z'), status: 'scheduled', statTrackerConfigId: 'cfg-basketball' },
                { id: 'game-2', opponent: 'Tigers', date: new Date('2100-06-02T18:00:00Z'), status: 'scheduled', statTrackerConfigId: 'cfg-legacy' },
                { id: 'game-3', opponent: 'Orphans', date: new Date('2100-06-03T18:00:00Z'), status: 'scheduled', statTrackerConfigId: 'cfg-missing' },
                { id: 'live-game', opponent: 'Long Match', date: new Date(now - 2 * 60 * 60 * 1000), status: 'scheduled', liveStatus: 'live', statTrackerConfigId: 'cfg-legacy' },
                { id: 'stale-active-game', opponent: 'Old Active', date: new Date('2026-01-11T18:00:00Z'), status: 'active', statTrackerConfigId: 'cfg-legacy' },
                { id: 'stale-live-game', opponent: 'Old Live', date: new Date('2026-01-20T18:00:00Z'), status: 'scheduled', liveStatus: 'live', statTrackerConfigId: 'cfg-legacy' },
                { id: 'stale-game', opponent: 'Past Tigers', date: new Date('2020-06-02T18:00:00Z'), status: 'scheduled', statTrackerConfigId: 'cfg-legacy' }
            ],
            configs: [
                {
                    id: 'cfg-basketball',
                    name: 'Varsity Basketball',
                    baseType: 'Basketball',
                    columns: ['PTS', 'REB', 'AST']
                },
                {
                    id: 'cfg-legacy',
                    name: 'Legacy Soccer',
                    baseType: 'Soccer',
                    columns: [
                        { label: 'Goals', acronym: 'GOALS' },
                        { name: 'Shots', key: 'SHOTS' }
                    ],
                    statDefinitions: [
                        { id: 'goals', label: 'Goals', acronym: 'GOALS' },
                        { id: 'shots', label: 'Shots', acronym: 'SHOTS' },
                        { id: 'shotpct', label: 'Shot%', acronym: 'Shot%', formula: '(GOALS/SHOTS)*100' }
                    ]
                }
            ],
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] }
        });
        dateNowSpy.mockRestore();

        expect(model.statTrackerConfigs).toEqual([
            expect.objectContaining({
                id: 'cfg-legacy',
                name: 'Legacy Soccer',
                baseType: 'Soccer',
                isBasketball: false,
                columnCount: 2,
                columnNames: ['GOALS', 'SHOTS'],
                assignedUpcomingGames: [
                    expect.objectContaining({ gameId: 'live-game', title: 'vs. Long Match' }),
                    expect.objectContaining({ gameId: 'game-2', title: 'vs. Tigers' })
                ]
            }),
            expect.objectContaining({
                id: 'cfg-basketball',
                name: 'Varsity Basketball',
                baseType: 'Basketball',
                isBasketball: true,
                columnCount: 3,
                columnNames: ['PTS', 'REB', 'AST'],
                assignedUpcomingGames: [
                    expect.objectContaining({ gameId: 'game-1', title: 'vs. Falcons' })
                ]
            })
        ]);
        expect(model.statTrackerConfigs.find((config) => config.id === 'cfg-legacy').assignedUpcomingGames)
            .toEqual([
                expect.objectContaining({ gameId: 'live-game', title: 'vs. Long Match' }),
                expect.objectContaining({ gameId: 'game-2', title: 'vs. Tigers' })
            ]);
        const assignedLegacyGameIds = model.statTrackerConfigs.find((config) => config.id === 'cfg-legacy').assignedUpcomingGames.map((game) => game.gameId);
        expect(assignedLegacyGameIds).not.toContain('stale-active-game');
        expect(assignedLegacyGameIds).not.toContain('stale-live-game');
        expect(assignedLegacyGameIds).not.toContain('stale-game');
        expect(model.upcomingEvents.find((event) => event.id === 'game-1')).toMatchObject({
            statTrackerConfigId: 'cfg-basketball',
            statTrackerConfigLabel: 'Varsity Basketball',
            statTrackerConfigExists: true,
            statTrackerConfigIsBasketball: true
        });
        expect(model.upcomingEvents.find((event) => event.id === 'game-3')).toMatchObject({
            statTrackerConfigId: 'cfg-missing',
            statTrackerConfigLabel: 'Missing config (cfg-missing)',
            statTrackerConfigExists: false,
            statTrackerConfigIsBasketball: false
        });
    });

    it('adds staff permissions only for users with full team access', () => {
        const team = {
            ownerId: 'owner-1',
            ownerEmail: 'Owner@Example.com',
            adminEmails: [' Coach@Example.com ', 'coach@example.com'],
            teamPermissions: {
                scorekeeping: { mode: 'selected', memberIds: ['scorekeeper-1', 'scorekeeper-1'] },
                streaming: { mode: 'selected', memberIds: ['scorekeeper-1', 'video-1'] },
                videography: { mode: 'selected', memberIds: ['video-1', 'video-1'] },
                volunteer: { mode: 'selected', memberIds: ['snacks-1'] }
            },
            streamVolunteerEmails: ['video@example.com']
        };

        const adminModel = buildTeamDetailModel({
            teamId: 'team-1',
            team,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] },
            pendingAdminInvites: [
                { email: 'pending@example.com', type: 'admin_invite', used: false },
                { email: 'used@example.com', type: 'admin_invite', used: true }
            ]
        });

        expect(adminModel.canManageTeam).toBe(true);
        expect(adminModel.staffPermissions.staff).toEqual([
            { label: 'owner@example.com', role: 'Owner' },
            { label: 'coach@example.com', role: 'Admin' }
        ]);
        expect(adminModel.staffPermissions.pendingInvites).toEqual(['pending@example.com']);
        expect(adminModel.staffPermissions.scorekeepingMode).toBe('selected');
        expect(adminModel.staffPermissions.helperPermissions).toEqual([
            expect.objectContaining({ key: 'scorekeeper', grants: ['scorekeeper-1'] }),
            expect.objectContaining({ key: 'stream-score', grants: ['scorekeeper-1'] }),
            expect.objectContaining({ key: 'videographer', grants: ['video-1', 'video@example.com'] }),
            expect.objectContaining({ key: 'volunteer', grants: ['snacks-1'] })
        ]);

        const targetedModel = buildTeamDetailModel({
            teamId: 'team-1',
            team,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] },
            players: [
                { id: 'player-1', name: 'Pat Star', userId: 'scorekeeper-1' },
                { id: 'player-2', name: 'Sam Wing', parents: [{ userId: 'parent-1', name: 'Parent One', email: 'parent@example.com' }] },
                { id: 'inactive', name: 'Inactive', userId: 'inactive-1', active: false }
            ]
        });
        expect(targetedModel.staffPermissions.scorekeeperGrantTargets).toEqual([
            { userId: 'parent-1', name: 'Parent One', email: 'parent@example.com', playerNames: ['Sam Wing'], isGranted: false },
            { userId: 'scorekeeper-1', name: 'Pat Star', email: '', playerNames: ['Pat Star'], isGranted: true }
        ]);
        expect(targetedModel.staffPermissions.videographerGrantTargets).toEqual([
            { userId: 'parent-1', name: 'Parent One', email: 'parent@example.com', playerNames: ['Sam Wing'], isGranted: false },
            { userId: 'scorekeeper-1', name: 'Pat Star', email: '', playerNames: ['Pat Star'], isGranted: false }
        ]);

        const legacyLinkedModel = buildTeamDetailModel({
            teamId: 'team-1',
            team,
            user: { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] },
            players: [
                { id: 'player-2', name: 'Sam Wing' }
            ],
            confirmedTeamMembers: [
                {
                    id: 'video-1',
                    fullName: 'Video Parent',
                    email: 'video@example.com',
                    parentOf: [{ teamId: 'team-1', playerId: 'player-2' }]
                }
            ]
        });
        expect(legacyLinkedModel.staffPermissions.videographerGrantTargets).toEqual([
            { userId: 'video-1', name: 'Video Parent', email: 'video@example.com', playerNames: ['Sam Wing'], isGranted: true }
        ]);

        const parentModel = buildTeamDetailModel({
            teamId: 'team-1',
            team,
            user: { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent'] }
        });
        expect(parentModel.canManageTeam).toBe(false);
        expect(parentModel.staffPermissions).toBeNull();
    });

    it('does not load staff permissions during the initial team detail fetch', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star' }]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getAggregatedStatsForGames.mockResolvedValue({});
        getAdSpaceSponsors.mockResolvedValue([]);
        getLocalAttractionSponsors.mockResolvedValue([]);
        const future = Date.now() + 60_000;
        const past = Date.now() - 60_000;
        getDocs.mockResolvedValue({
            docs: [
                { id: 'invite-1', data: () => ({ email: 'pending@example.com', teamId: 'team-1', type: 'admin_invite', used: false, expiresAt: { toMillis: () => future } }) },
                { id: 'invite-2', data: () => ({ email: 'expired@example.com', teamId: 'team-1', type: 'admin_invite', used: false, expiresAt: { toMillis: () => past } }) },
                { id: 'invite-3', data: () => ({ email: 'revoked@example.com', teamId: 'team-1', type: 'admin_invite', used: false, revoked: true, expiresAt: { toMillis: () => future } }) },
                { id: 'invite-4', data: () => ({ email: 'inactive@example.com', teamId: 'team-1', type: 'admin_invite', used: false, active: false, expiresAt: { toMillis: () => future } }) },
                { id: 'invite-5', data: () => ({ email: 'cancelled@example.com', teamId: 'team-1', type: 'admin_invite', used: false, status: 'cancelled', expiresAt: { toMillis: () => future } }) },
                { id: 'invite-6', data: () => ({ email: 'used@example.com', teamId: 'team-1', type: 'admin_invite', used: true, expiresAt: { toMillis: () => future } }) },
                { id: 'invite-7', data: () => ({ email: 'standard@example.com', teamId: 'team-1', type: 'standard', used: false, expiresAt: { toMillis: () => future } }) }
            ]
        });

        const adminModel = await loadParentTeamDetail('team-1', { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] }, { includeDeferredData: false });
        expect(adminModel.canManageTeam).toBe(true);
        expect(adminModel.staffPermissions).toBeNull();
        expect(adminModel.leaderboards).toEqual([]);
        expect(adminModel.trackingSummaries).toEqual([]);
        expect(adminModel.sponsors).toEqual([]);
        expect(getAllUsers).not.toHaveBeenCalled();
        expect(getDocs).not.toHaveBeenCalled();
        expect(getAggregatedStatsForGames).not.toHaveBeenCalled();
        expect(getPublicTrackingItems).not.toHaveBeenCalled();
        expect(getPlayerTrackingStatuses).not.toHaveBeenCalled();
        expect(getLocalAttractionSponsors).not.toHaveBeenCalled();
        expect(getAdSpaceSponsors).not.toHaveBeenCalled();
        expect(buildPlayerLeaderboardSnapshot).not.toHaveBeenCalled();
        expect(getVisiblePlayerTrackingSummary).not.toHaveBeenCalled();

        getDocs.mockClear();
        getAllUsers.mockClear();
        const parentModel = await loadParentTeamDetail('team-1', { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent'] }, { includeDeferredData: false });
        expect(parentModel.staffPermissions).toBeNull();
        expect(getDocs).not.toHaveBeenCalled();
        expect(getAllUsers).not.toHaveBeenCalled();
        expect(buildPlayerLeaderboardSnapshot).not.toHaveBeenCalled();
        expect(getVisiblePlayerTrackingSummary).not.toHaveBeenCalled();
    });

    it('keeps private roster contacts behind manager access across shared base-cache reuse', async () => {
        const publicPlayers = [{ id: 'player-1', name: 'Pat Star', active: true }];
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', ownerId: 'coach-1', adminEmails: [] });
        getPlayers.mockResolvedValue(publicPlayers);
        getPlayersWithPrivateRosterContacts.mockResolvedValue([{
            ...publicPlayers[0],
            privateProfileParents: [{ userId: 'parent-1', email: 'private@example.com', relation: 'Parent' }]
        }]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);

        const firstParentModel = await loadParentTeamDetail(
            'team-1',
            { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'] },
            { includeDeferredData: false }
        );
        expect(getPlayersWithPrivateRosterContacts).not.toHaveBeenCalled();
        expect(firstParentModel.players[0]).not.toHaveProperty('parentContacts');

        const managerModel = await loadParentTeamDetail(
            'team-1',
            { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] },
            { includeDeferredData: false }
        );
        const laterParentModel = await loadParentTeamDetail(
            'team-1',
            { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'] },
            { includeDeferredData: false }
        );

        expect(getPlayersWithPrivateRosterContacts).toHaveBeenCalledTimes(1);
        expect(getPlayersWithPrivateRosterContacts).toHaveBeenCalledWith('team-1', {
            includeInactive: true,
            players: publicPlayers
        });
        expect(managerModel.players[0].parentContacts).toEqual([
            expect.objectContaining({ userId: 'parent-1', email: 'private@example.com', relation: 'Parent' })
        ]);
        expect(laterParentModel.players[0]).not.toHaveProperty('parentContacts');
        expect(getTeam).toHaveBeenCalledTimes(1);
        expect(getPlayers).toHaveBeenCalledTimes(1);
    });

    it('refreshes manager stat heads once before deferred insights and reuses that snapshot for staff permissions', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            sport: 'Basketball',
            ownerId: 'coach-1',
            adminEmails: [],
            teamPermissions: { videography: { mode: 'selected', memberIds: ['video-1'] } }
        });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star', photoUrl: 'https://img.example.test/player.png' }]);
        getGames.mockResolvedValue([
            { id: 'game-1', opponent: 'Falcons', date: new Date('2026-05-01T18:00:00Z'), status: 'completed', homeScore: 42, awayScore: 35, isHome: true }
        ]);
        getConfigs.mockResolvedValue([{
            id: 'basketball',
            name: 'Basketball',
            columns: ['pts'],
            statDefinitions: [{ id: 'pts', label: 'Points', acronym: 'PTS', topStat: true, visibility: 'public', scope: 'player' }]
        }]);
        getAggregatedStatsForGames.mockResolvedValue({ 'player-1': { pts: 88 } });
        getPublicTrackingItems.mockResolvedValue([{ id: 'item-1', title: 'Bring ball', public: true }]);
        getPlayerTrackingStatuses.mockResolvedValue([{ itemId: 'item-1', playerId: 'player-1', status: 'complete', public: true }]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            if (ref.path === 'users/video-1') {
                return { id: 'video-1', exists: () => true, data: () => ({ fullName: 'Video Parent', email: 'video@example.com', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        getDocs.mockResolvedValue({
            docs: [
                { id: 'invite-1', data: () => ({ email: 'pending@example.com', teamId: 'team-1', type: 'admin_invite', used: false, expiresAt: { toMillis: () => future } }) }
            ]
        });

        const user = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'], parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] };
        loadProfileDocument.mockResolvedValue({ parentOf: user.parentOf });
        await loadParentTeamDetail('team-1', user, { includeDeferredData: false });
        const insights = await loadTeamDetailInsights('team-1', user);
        const staffPermissions = await loadTeamStaffPermissions('team-1', user);
        const sponsors = await loadTeamDetailSponsors('team-1');

        expect(getTeam).toHaveBeenCalledTimes(2);
        expect(getPlayers).toHaveBeenCalledTimes(2);
        expect(getGames).toHaveBeenCalledTimes(2);
        expect(getConfigs).toHaveBeenCalledTimes(2);
        expect(getAggregatedStatsForGames).toHaveBeenCalledWith('team-1', ['game-1']);
        expect(getPublicTrackingItems).toHaveBeenCalledWith('team-1');
        expect(getPlayerTrackingStatuses).toHaveBeenCalledWith('team-1', ['player-1']);
        expect(insights.leaderboards[0].leaders[0]).toMatchObject({ playerId: 'player-1', formattedValue: '88' });
        expect(buildPlayerLeaderboardSnapshot).toHaveBeenCalledTimes(1);
        expect(getVisiblePlayerTrackingSummary).toHaveBeenCalledTimes(1);
        expect(staffPermissions.pendingInvites).toEqual(['pending@example.com']);
        expect(staffPermissions.videographerGrantTargets).toEqual([
            { userId: 'video-1', name: 'Video Parent', email: 'video@example.com', playerNames: ['Pat Star'], isGranted: true }
        ]);
        expect(getLocalAttractionSponsors).toHaveBeenCalledWith('team-1');
        expect(getAdSpaceSponsors).toHaveBeenCalledWith('team-1');
        expect(sponsors.sponsors).toEqual([]);
    });

    it('reuses the same relevant member hydration across roster and more tabs for one team', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            ownerId: 'coach-1',
            adminEmails: [],
            teamPermissions: {
                videography: { mode: 'selected', memberIds: ['video-1'] }
            }
        });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star' }]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            if (ref.path === 'users/video-1') {
                return { id: 'video-1', exists: () => true, data: () => ({ email: 'video@example.com', fullName: 'Video Parent', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                return { docs: [{ id: 'invite-1', data: () => ({ teamId: 'team-1', type: 'admin_invite', email: 'pending@example.com', used: false, expiresAt: { toMillis: () => future } }) }] };
            }
            return { docs: [] };
        });

        const coachUser = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] };

        const rosterSummaries = await loadTeamRosterParentInvites('team-1', coachUser);
        const staffPermissions = await loadTeamStaffPermissions('team-1', coachUser);

        expect(rosterSummaries).toEqual([
            {
                playerId: 'player-1',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 0,
                latestPendingCode: ''
            }
        ]);
        expect(staffPermissions.videographerGrantTargets).toEqual([
            { userId: 'video-1', name: 'Video Parent', email: 'video@example.com', playerNames: ['Pat Star'], isGranted: true }
        ]);
        expect(getTeam).toHaveBeenCalledTimes(1);
        expect(getPlayers).toHaveBeenCalledTimes(1);
        expect(getGames).toHaveBeenCalledTimes(1);
        expect(getConfigs).toHaveBeenCalledTimes(1);
        expect(getDoc).toHaveBeenCalledTimes(2);

        const parentTeamIdQueries = getDocs.mock.calls.filter(
            (args) => Array.isArray(args[0]) && args[0].some((part) => part?.field === 'parentTeamIds' && part?.value === 'team-1')
        );
        const parentPlayerKeyQueries = getDocs.mock.calls.filter(
            (args) => Array.isArray(args[0]) && args[0].some((part) => part?.field === 'parentPlayerKeys' && part?.value === 'team-1::player-1')
        );

        expect(parentTeamIdQueries).toHaveLength(1);
        expect(parentPlayerKeyQueries).toHaveLength(1);
    });

    it('preserves base member hydration when only admin invites change between team manager views', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            ownerId: 'coach-1',
            adminEmails: [],
            teamPermissions: {
                videography: { mode: 'selected', memberIds: ['video-1'] }
            }
        });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star' }]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            if (ref.path === 'users/video-1') {
                return { id: 'video-1', exists: () => true, data: () => ({ email: 'video@example.com', fullName: 'Video Parent', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        let teamIdQueryCount = 0;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                teamIdQueryCount += 1;
                return {
                    docs: [
                        {
                            id: `invite-${teamIdQueryCount}`,
                            data: () => ({
                                teamId: 'team-1',
                                type: 'admin_invite',
                                email: `pending${teamIdQueryCount}@example.com`,
                                used: false,
                                expiresAt: { toMillis: () => future }
                            })
                        }
                    ]
                };
            }
            return { docs: [] };
        });

        const coachUser = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] };

        const firstPermissions = await loadTeamStaffPermissions('team-1', coachUser);
        const secondPermissions = await loadTeamStaffPermissions('team-1', coachUser);

        expect(firstPermissions.pendingInvites).toEqual(['pending1@example.com']);
        expect(secondPermissions.pendingInvites).toEqual(['pending2@example.com']);
        expect(secondPermissions.videographerGrantTargets).toEqual([
            { userId: 'video-1', name: 'Video Parent', email: 'video@example.com', playerNames: ['Pat Star'], isGranted: true }
        ]);

        const parentTeamIdQueries = getDocs.mock.calls.filter(
            (args) => Array.isArray(args[0]) && args[0].some((part) => part?.field === 'parentTeamIds' && part?.value === 'team-1')
        );
        const parentPlayerKeyQueries = getDocs.mock.calls.filter(
            (args) => Array.isArray(args[0]) && args[0].some((part) => part?.field === 'parentPlayerKeys' && part?.value === 'team-1::player-1')
        );

        expect(parentTeamIdQueries).toHaveLength(1);
        expect(parentPlayerKeyQueries).toHaveLength(1);
    });

    it('loads deferred insights and sponsors only when requested', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', name: 'Bears', sport: 'Basketball' });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star', photoUrl: 'https://img.example.test/player.png' }]);
        getGames.mockResolvedValue([
            { id: 'game-1', opponent: 'Falcons', date: new Date('2026-05-01T18:00:00Z'), status: 'completed', homeScore: 42, awayScore: 35, isHome: true }
        ]);
        getConfigs.mockResolvedValue([{
            id: 'basketball',
            name: 'Basketball',
            columns: ['pts'],
            statDefinitions: [{ id: 'pts', label: 'Points', acronym: 'PTS', topStat: true, visibility: 'public', scope: 'player' }]
        }]);
        getAggregatedStatsForGames.mockResolvedValue({ 'player-1': { pts: 88 } });
        getPublicTrackingItems.mockResolvedValue([{ id: 'item-1', title: 'Bring ball', public: true }]);
        getPlayerTrackingStatuses.mockResolvedValue([{ itemId: 'item-1', playerId: 'player-1', status: 'complete', public: true }]);
        getLocalAttractionSponsors.mockResolvedValue([{ id: 'local-1', name: 'Museum', description: 'Visit downtown', imageUrl: null, websiteUrl: 'https://museum.example.test' }]);
        getAdSpaceSponsors.mockResolvedValue([{ id: 'ad-1', name: 'Pizza Place', description: 'After game', imageUrl: null, websiteUrl: 'https://pizza.example.test' }]);

        const insightUser = { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent'], parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] };
        loadProfileDocument.mockResolvedValue({ parentOf: insightUser.parentOf });
        const [insights, cachedInsights] = await Promise.all([
            loadTeamDetailInsights('team-1', insightUser),
            loadTeamDetailInsights('team-1', insightUser)
        ]);
        const sponsors = await loadTeamDetailSponsors('team-1');

        expect(getAggregatedStatsForGames).toHaveBeenCalledWith('team-1', ['game-1']);
        expect(getPublicTrackingItems).toHaveBeenCalledWith('team-1');
        expect(getPlayerTrackingStatuses).toHaveBeenCalledWith('team-1', ['player-1']);
        expect(getAggregatedStatsForGames).toHaveBeenCalledTimes(1);
        expect(cachedInsights).toBe(insights);
        expect(insights.leaderboards[0].leaders[0]).toMatchObject({ playerId: 'player-1', formattedValue: '88' });
        expect(insights.trackingSummaries[0].items[0]).toMatchObject({ title: 'Bring ball', isComplete: true });
        expect(getLocalAttractionSponsors).toHaveBeenCalledWith('team-1');
        expect(getAdSpaceSponsors).toHaveBeenCalledWith('team-1');
        expect(sponsors.sponsors.map((sponsor) => sponsor.id)).toEqual(['ad-1', 'local-1']);
    });

    it('skips leaderboards and trackingSummaries when includeInsights is false', () => {
        const teamBase = {
            teamId: 'team-1',
            team: { name: 'Bears', sport: 'Basketball' },
            players: [
                { id: 'player-1', name: 'Pat Star', number: '9' },
                { id: 'player-2', name: 'Sam Wing', number: '12' }
            ],
            configs: [{
                id: 'basketball',
                name: 'Basketball',
                columns: ['pts'],
                statDefinitions: [{ id: 'pts', label: 'Points', acronym: 'PTS', topStat: true, visibility: 'public', scope: 'player' }]
            }],
            seasonStatsByPlayerId: {
                'player-1': { pts: 88 },
                'player-2': { pts: 31 }
            },
            trackingItems: [{ id: 'item-1', title: 'Bring ball', public: true }],
            trackingStatuses: [{ itemId: 'item-1', playerId: 'player-1', status: 'complete', public: true }],
            user: { uid: 'user-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent'], parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }
        };

        const deferredModel = buildTeamDetailModel({ ...teamBase, includeInsights: false });
        expect(deferredModel.leaderboards).toEqual([]);
        expect(deferredModel.trackingSummaries).toEqual([]);

        const fullModel = buildTeamDetailModel({ ...teamBase, includeInsights: true });
        expect(fullModel.leaderboards.length).toBeGreaterThan(0);
        expect(fullModel.leaderboards[0].leaders[0]).toMatchObject({ playerId: 'player-1', formattedValue: '88' });
        expect(fullModel.trackingSummaries[0].items[0]).toMatchObject({ title: 'Bring ball', isComplete: true });

        const defaultModel = buildTeamDetailModel({ ...teamBase });
        expect(defaultModel.leaderboards.length).toBeGreaterThan(0);
        expect(defaultModel.trackingSummaries.length).toBeGreaterThan(0);
    });

    it('loads deferred staff permissions only when requested for a team manager', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            ownerId: 'coach-1',
            adminEmails: [],
            teamPermissions: { videography: { mode: 'selected', memberIds: ['video-1'] } }
        });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star' }]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            if (ref.path === 'users/video-1') {
                return { id: 'video-1', exists: () => true, data: () => ({ fullName: 'Video Parent', email: 'video@example.com', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        getDocs.mockResolvedValue({
            docs: [
                { id: 'invite-1', data: () => ({ email: 'pending@example.com', teamId: 'team-1', type: 'admin_invite', used: false, expiresAt: { toMillis: () => future } }) }
            ]
        });

        const staffPermissions = await loadTeamStaffPermissions('team-1', { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] });

        expect(staffPermissions.pendingInvites).toEqual(['pending@example.com']);
        expect(staffPermissions.videographerGrantTargets).toEqual([
            { userId: 'video-1', name: 'Video Parent', email: 'video@example.com', playerNames: ['Pat Star'], isGranted: true }
        ]);
        expect(getAllUsers).not.toHaveBeenCalled();
        expect(doc).toHaveBeenCalledWith({}, 'users', 'coach-1');
        expect(doc).toHaveBeenCalledWith({}, 'users', 'video-1');
        expect(collection).toHaveBeenCalledWith({}, 'accessCodes');
        expect(collection).toHaveBeenCalledWith({}, 'users');
        expect(where).toHaveBeenCalledWith('teamId', '==', 'team-1');
        expect(where).toHaveBeenCalledWith('parentTeamIds', 'array-contains', 'team-1');
        expect(where).toHaveBeenCalledWith('parentPlayerKeys', 'array-contains', 'team-1::player-1');
        expect(query).toHaveBeenCalledWith({ db: {}, name: 'accessCodes' }, { field: 'teamId', op: '==', value: 'team-1' });
        expect(query).toHaveBeenCalledWith({ db: {}, name: 'users' }, { field: 'parentTeamIds', op: 'array-contains', value: 'team-1' });
        expect(query).toHaveBeenCalledWith({ db: {}, name: 'users' }, { field: 'parentPlayerKeys', op: 'array-contains', value: 'team-1::player-1' });

        getDocs.mockClear();
        getDoc.mockClear();
        getAllUsers.mockClear();
        const parentStaffPermissions = await loadTeamStaffPermissions('team-1', { uid: 'parent-1', email: 'parent@example.com', displayName: 'Parent', roles: ['parent'] });
        expect(parentStaffPermissions).toBeNull();
        expect(getDocs).not.toHaveBeenCalled();
        expect(getDoc).not.toHaveBeenCalled();
        expect(getAllUsers).not.toHaveBeenCalled();
    });

    it('invalidates cached team detail snapshots after creating a parent invite so follow-up roster reads refresh membership state', async () => {
        getTeam
            .mockResolvedValueOnce({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] })
            .mockResolvedValueOnce({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'] });
        getPlayers.mockResolvedValue([{ id: 'player-1', name: 'Pat Star' }]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteParent.mockResolvedValue({ code: 'ABCD1234', autoLinked: false, existingUser: false, teamName: 'Bears', playerName: 'Pat Star' });
        const future = Date.now() + 60_000;
        let teamIdQueryCount = 0;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                teamIdQueryCount += 1;
                return {
                    docs: teamIdQueryCount === 1
                        ? []
                        : [{ id: 'invite-1', data: () => ({ teamId: 'team-1', playerId: 'player-1', code: 'ABCD1234', type: 'parent_invite', used: false, expiresAt: { toMillis: () => future } }) }]
                };
            }
            return { docs: [] };
        });

        const coachUser = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] };

        const beforeInvite = await loadTeamRosterParentInvites('team-1', coachUser);
        await createRosterParentInviteForApp('team-1', coachUser, { id: 'player-1', number: '9' });
        const afterInvite = await loadTeamRosterParentInvites('team-1', coachUser);

        expect(beforeInvite[0]).toMatchObject({ status: 'none', pendingInviteCount: 0 });
        expect(afterInvite[0]).toMatchObject({ status: 'pending', pendingInviteCount: 1, latestPendingCode: 'ABCD1234' });
        expect(getTeam).toHaveBeenCalledTimes(2);
    });

    it('invalidates cached team detail snapshots after creating an admin invite so follow-up staff reads refresh membership state', async () => {
        getTeam
            .mockResolvedValueOnce({ id: 'team-1', ownerId: 'owner-1', adminEmails: [], teamPermissions: {} })
            .mockResolvedValueOnce({ id: 'team-1', ownerId: 'owner-1', adminEmails: [], teamPermissions: {} });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        inviteAdmin.mockResolvedValue({ code: 'CODE123', teamName: 'Bears', existingUser: false });
        addTeamAdminEmail.mockResolvedValue(undefined);
        sendInviteEmail.mockResolvedValue({ success: true });
        const future = Date.now() + 60_000;
        let teamIdQueryCount = 0;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                teamIdQueryCount += 1;
                return {
                    docs: teamIdQueryCount === 1
                        ? []
                        : [{ id: 'invite-1', data: () => ({ teamId: 'team-1', email: 'newcoach@example.com', type: 'admin_invite', used: false, expiresAt: { toMillis: () => future } }) }]
                };
            }
            return { docs: [] };
        });

        const ownerUser = { uid: 'owner-1', email: 'owner@example.com', displayName: 'Owner', roles: ['coach'] };

        const beforeInvite = await loadTeamStaffPermissions('team-1', ownerUser);
        await inviteTeamAdminForApp('team-1', 'newcoach@example.com', ownerUser);
        const afterInvite = await loadTeamStaffPermissions('team-1', ownerUser);

        expect(beforeInvite.pendingInvites).toEqual([]);
        expect(afterInvite.pendingInvites).toEqual(['newcoach@example.com']);
        expect(getTeam).toHaveBeenCalledTimes(2);
    });

    it('updates the managed app team settings fields, including clearing unset links', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            ownerId: 'owner-1',
            name: 'Bears',
            sport: 'Basketball',
            zip: '66210',
            photoUrl: 'https://img.example.test/existing.png',
            isPublic: true,
            adminEmails: ['coach@example.com'],
            leagueUrl: 'https://league.example.test',
            colors: { primary: '#111111' }
        });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        updateTeam.mockResolvedValue(undefined);
        uploadTeamPhoto.mockResolvedValue({
            url: 'https://img.example.test/updated.png',
            path: 'profile-photos/teams/team-1/team/team.png'
        });

        const photoFile = new File(['abc'], 'team.png', { type: 'image/png' });
        await updateTeamSettingsForApp(' team-1 ', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] }, {
            name: '  Lady Bears  ',
            sport: ' Soccer ',
            zip: '66210-1234',
            isPublic: false,
            photoFile
        });

        expect(uploadTeamPhoto).toHaveBeenCalledWith(photoFile, { returnUpload: true, teamId: 'team-1' });
        expect(updateTeam).toHaveBeenCalledWith('team-1', {
            name: 'Lady Bears',
            sport: 'Soccer',
            zip: '662101234',
            isPublic: false,
            photoUrl: 'https://img.example.test/updated.png',
            photoPath: 'profile-photos/teams/team-1/team/team.png',
            leagueUrl: null,
            twitchChannel: null,
            streamEmbedUrl: null,
            youtubeEmbedUrl: null,
            updatedAt: expect.any(Date)
        });
    });

    it('rolls back a browser team photo when the team document save fails', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            ownerId: 'owner-1',
            name: 'Bears',
            adminEmails: ['coach@example.com']
        });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        uploadTeamPhoto.mockResolvedValue({
            url: 'https://img.example.test/updated.png',
            path: 'profile-photos/teams/team-1/team/team.png'
        });
        updateTeam.mockRejectedValueOnce(Object.assign(new Error('team save denied'), { code: 'permission-denied' }));

        await expect(updateTeamSettingsForApp('team-1', { uid: 'coach-1', email: 'coach@example.com' }, {
            name: 'Bears',
            sport: 'Basketball',
            zip: '66210',
            isPublic: true,
            photoFile: new File(['abc'], 'team.png', { type: 'image/png' })
        })).rejects.toThrow('team save denied');

        expect(deleteLegacyImageUpload).toHaveBeenCalledWith('profile-photos/teams/team-1/team/team.png');
    });

    it('rejects empty team names and non-staff team setting edits', async () => {
        getTeam.mockResolvedValue({ id: 'team-1', ownerId: 'owner-1', adminEmails: ['coach@example.com'], photoUrl: 'https://img.example.test/existing.png' });
        getPlayers.mockResolvedValue([]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);

        await expect(updateTeamSettingsForApp('team-1', { uid: 'coach-1', email: 'coach@example.com', roles: ['coach'] }, {
            name: '   ',
            sport: 'Soccer',
            zip: '12345',
            isPublic: true
        })).rejects.toThrow('Team name is required.');
        expect(updateTeam).not.toHaveBeenCalled();

        await expect(updateTeamSettingsForApp('team-1', { uid: 'parent-1', email: 'parent@example.com', roles: ['parent'] }, {
            name: 'Bears',
            sport: 'Soccer',
            zip: '12345',
            isPublic: true
        })).rejects.toThrow('You do not have permission to edit this team.');
    });

    it('reloads member hydration when roster parent invites add new email inputs after staff permissions were cached', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            ownerId: 'coach-1',
            adminEmails: []
        });
        getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star' }
        ]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        let teamIdQueryCount = 0;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                teamIdQueryCount += 1;
                if (teamIdQueryCount === 1) {
                    return {
                        docs: [
                            { id: 'invite-1', data: () => ({ email: 'admin@example.com', teamId: 'team-1', type: 'admin_invite', used: false, expiresAt: { toMillis: () => future } }) }
                        ]
                    };
                }
                return {
                    docs: [
                        { id: 'invite-2', data: () => ({ email: 'parentinvite@example.com', playerId: 'player-1', teamId: 'team-1', code: 'PARENT1', type: 'parent_invite', used: false, expiresAt: { toMillis: () => future } }) }
                    ]
                };
            }
            if (filter.field === 'email' && filter.value === 'parentinvite@example.com') {
                return {
                    docs: [
                        { id: 'parent-1', data: () => ({ email: 'parentinvite@example.com', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] }) }
                    ]
                };
            }
            return { docs: [] };
        });

        const coachUser = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] };

        await loadTeamStaffPermissions('team-1', coachUser);
        getDocs.mockClear();

        const summaries = await loadTeamRosterParentInvites('team-1', coachUser);

        expect(summaries).toEqual([
            {
                playerId: 'player-1',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 1,
                latestPendingCode: 'PARENT1'
            }
        ]);
        expect(where).toHaveBeenCalledWith('email', '==', 'parentinvite@example.com');
        expect(getDocs.mock.calls.some(
            (args) => Array.isArray(args[0]) && args[0].some((part) => part?.field === 'email' && part?.value === 'parentinvite@example.com')
        )).toBe(true);
    });

    it('rebuilds cached member hydration when a pending parent invite becomes accepted', async () => {
        getTeam.mockResolvedValue({
            id: 'team-1',
            name: 'Bears',
            ownerId: 'coach-1',
            adminEmails: []
        });
        getPlayers.mockResolvedValue([
            { id: 'player-1', name: 'Pat Star' }
        ]);
        getGames.mockResolvedValue([]);
        getConfigs.mockResolvedValue([]);
        getDoc.mockImplementation(async (ref) => {
            if (ref.path === 'users/coach-1') {
                return { id: 'coach-1', exists: () => true, data: () => ({ email: 'coach@example.com', fullName: 'Coach Owner' }) };
            }
            return { id: ref.id, exists: () => false, data: () => ({}) };
        });
        const future = Date.now() + 60_000;
        let teamIdQueryCount = 0;
        let parentTeamLookupCount = 0;
        let parentPlayerKeyLookupCount = 0;
        getDocs.mockImplementation(async (queryParts) => {
            const filters = Array.isArray(queryParts) ? queryParts.slice(1) : [];
            const filter = filters[0] || {};
            if (filter.field === 'teamId') {
                teamIdQueryCount += 1;
                if (teamIdQueryCount === 1) {
                    return {
                        docs: [
                            { id: 'invite-1', data: () => ({ email: 'parent@example.com', playerId: 'player-1', teamId: 'team-1', code: 'PARENT1', type: 'parent_invite', used: false, expiresAt: { toMillis: () => future } }) }
                        ]
                    };
                }
                return { docs: [] };
            }
            if (filter.field === 'email' && filter.value === 'parent@example.com') {
                return {
                    docs: [
                        { id: 'parent-1', data: () => ({ email: 'parent@example.com' }) }
                    ]
                };
            }
            if (filter.field === 'parentTeamIds') {
                parentTeamLookupCount += 1;
                return {
                    docs: parentTeamLookupCount === 1
                        ? []
                        : [{ id: 'parent-1', data: () => ({ email: 'parent@example.com', parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }) }]
                };
            }
            if (filter.field === 'parentPlayerKeys') {
                parentPlayerKeyLookupCount += 1;
                return {
                    docs: parentPlayerKeyLookupCount === 1
                        ? []
                        : [{ id: 'parent-1', data: () => ({ email: 'parent@example.com', parentTeamIds: ['team-1'], parentPlayerKeys: ['team-1::player-1'] }) }]
                };
            }
            return { docs: [] };
        });

        const coachUser = { uid: 'coach-1', email: 'coach@example.com', displayName: 'Coach', roles: ['coach'] };

        const beforeAcceptance = await loadTeamRosterParentInvites('team-1', coachUser);
        const afterAcceptance = await loadTeamRosterParentInvites('team-1', coachUser);

        expect(beforeAcceptance).toEqual([
            {
                playerId: 'player-1',
                status: 'pending',
                acceptedParentCount: 0,
                pendingInviteCount: 1,
                latestPendingCode: 'PARENT1'
            }
        ]);
        expect(afterAcceptance).toEqual([
            {
                playerId: 'player-1',
                status: 'accepted',
                acceptedParentCount: 1,
                pendingInviteCount: 0,
                latestPendingCode: ''
            }
        ]);
        expect(parentTeamLookupCount).toBe(2);
        expect(parentPlayerKeyLookupCount).toBe(2);
    });
});
