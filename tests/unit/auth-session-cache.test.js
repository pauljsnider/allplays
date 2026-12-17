import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const firebaseMocks = vi.hoisted(() => ({
    auth: { currentUser: null },
    signInWithEmailAndPassword: vi.fn(),
    createUserWithEmailAndPassword: vi.fn(),
    signOut: vi.fn(),
    onAuthStateChanged: vi.fn(),
    GoogleAuthProvider: vi.fn(),
    signInWithPopup: vi.fn(),
    signInWithRedirect: vi.fn(),
    getRedirectResult: vi.fn(),
    isSignInWithEmailLink: vi.fn(),
    signInWithEmailLink: vi.fn(),
    updatePassword: vi.fn()
}));

const dbMocks = vi.hoisted(() => ({
    validateAccessCode: vi.fn(),
    markAccessCodeAsUsed: vi.fn(),
    updateUserProfile: vi.fn(),
    redeemParentInvite: vi.fn(),
    redeemHouseholdInvite: vi.fn(),
    redeemCoParentInvite: vi.fn(),
    rollbackParentInviteRedemption: vi.fn(),
    redeemFriendInvite: vi.fn(),
    getUserProfile: vi.fn(),
    getUserTeams: vi.fn(),
    getTeam: vi.fn(),
    listMyParentMembershipRequests: vi.fn(),
    normalizeParentScopeLinks: vi.fn()
}));

const profileRestMocks = vi.hoisted(() => ({
    loadAuthProfileViaRest: vi.fn()
}));

vi.mock('../../js/firebase.js?v=4433197', () => firebaseMocks);
vi.mock('../../js/db.js?v=4433218', () => dbMocks);
vi.mock('../../js/auth-profile-rest.js?v=2', () => profileRestMocks);
vi.mock('../../js/signup-flow.js?v=16', () => ({
    executeEmailPasswordSignup: vi.fn()
}));
vi.mock('../../js/admin-invite.js?v=14', () => ({
    redeemAdminInviteAcceptance: vi.fn(),
    redeemAdminInviteAtomically: vi.fn()
}));

const {
    AUTH_SESSION_CACHE_KEY,
    AUTH_SESSION_CACHE_TTL_MS,
    applyHydratedAuthState,
    buildAuthSessionSnapshot,
    clearAuthSessionSnapshot,
    getAuthStateFingerprint,
    readAuthSessionSnapshot,
    writeAuthSessionSnapshot
} = await import('../../js/auth-session-cache.js');

const { checkAuth, clearAuthSessionCache, login, logout } = await import('../../js/auth.js');

function createMemoryStorage() {
    const store = new Map();
    return {
        getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
        setItem: vi.fn((key, value) => {
            store.set(key, String(value));
        }),
        removeItem: vi.fn((key) => {
            store.delete(key);
        }),
        clear: vi.fn(() => store.clear()),
        _store: store
    };
}

function readRepoFile(relativePath) {
    return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

describe('auth session cache helpers', () => {
    it('stores only sanitized presentation fields and rejects expired, corrupt, incomplete, or mismatched-uid snapshots', () => {
        const storage = createMemoryStorage();
        const now = 1_700_000_000_000;
        const snapshot = buildAuthSessionSnapshot({
            uid: 'user-a',
            profile: {
                email: 'a@example.com',
                isAdmin: true,
                roles: ['coach', 42],
                parentOf: [{ teamId: 't1', playerId: 'p1', playerName: 'Ava', secretObj: { nested: true } }],
                coachOf: ['t-coach'],
                playerKeys: ['t1::p1'],
                playerOf: [{ teamId: 't1', playerId: 'p1' }],
                teamMediaUploadTeamIds: ['t-media', null],
                mediaUploadTeamIds: ['t-legacy'],
                phoneNumber: '555-0100',
                accessToken: 'never-store'
            },
            coachOf: ['t-coach', 't-owned'],
            cachedAt: now
        });

        expect(snapshot.phoneNumber).toBeUndefined();
        expect(snapshot.accessToken).toBeUndefined();
        expect(snapshot.parentOf).toEqual([{ teamId: 't1', playerId: 'p1', playerName: 'Ava' }]);
        expect(snapshot.coachOf).toEqual(['t-coach', 't-owned']);
        expect(snapshot.profileCoachOf).toEqual(['t-coach']);

        expect(writeAuthSessionSnapshot(snapshot, { storage })).toBe(true);
        expect(readAuthSessionSnapshot('user-a', { now: now + 1000, storage })).toMatchObject({
            uid: 'user-a',
            isAdmin: true,
            coachOf: ['t-coach', 't-owned']
        });

        // Account switch (uid mismatch) returns null AND clears prior user's snapshot.
        expect(readAuthSessionSnapshot('user-b', { now: now + 1000, storage })).toBeNull();
        expect(storage.removeItem).toHaveBeenCalledWith(AUTH_SESSION_CACHE_KEY);
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // Expired snapshot returns null and clears storage.
        writeAuthSessionSnapshot(snapshot, { storage });
        expect(readAuthSessionSnapshot('user-a', { now: now + AUTH_SESSION_CACHE_TTL_MS, storage })).toBeNull();
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // Incomplete snapshot is never written and never accepted if tampered in storage.
        expect(writeAuthSessionSnapshot({ ...snapshot, complete: false }, { storage })).toBe(false);
        storage.setItem(AUTH_SESSION_CACHE_KEY, JSON.stringify({ ...snapshot, complete: false }));
        expect(readAuthSessionSnapshot('user-a', { now: now + 1000, storage })).toBeNull();
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // Corrupt JSON is cleared safely.
        storage.setItem(AUTH_SESSION_CACHE_KEY, '{not-json');
        expect(readAuthSessionSnapshot('user-a', { now: now + 1000, storage })).toBeNull();
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);
    });

    it('clears revoked fields on user while preserving authoritative Firebase Auth email', () => {
        const user = {
            uid: 'u1',
            email: 'current-auth@example.com',
            isAdmin: true,
            coachOf: ['team-1'],
            teamMediaUploadTeamIds: ['team-1'],
            roles: ['admin']
        };

        applyHydratedAuthState(user, {
            profileEmail: 'stale-profile@example.com',
            isAdmin: false,
            parentOf: []
        });

        expect(user.email).toBe('current-auth@example.com');
        expect(user.profileEmail).toBe('stale-profile@example.com');
        expect(user.isAdmin).toBeUndefined();
        expect(user.coachOf).toBeUndefined();
        expect(user.teamMediaUploadTeamIds).toBeUndefined();
        expect(user.roles).toBeUndefined();
        expect(user.parentOf).toEqual([]);
        expect(user._authProfileHydrated).toBe(true);
    });
});

describe('checkAuth session cache, background refresh, and security invariants', () => {
    let storage;
    const originalSessionStorage = globalThis.sessionStorage;

    beforeEach(() => {
        vi.clearAllMocks();
        storage = createMemoryStorage();
        Object.defineProperty(globalThis, 'sessionStorage', {
            configurable: true,
            writable: true,
            value: storage
        });
        firebaseMocks.auth.currentUser = null;
        firebaseMocks.signOut.mockResolvedValue(undefined);
        firebaseMocks.signInWithEmailAndPassword.mockResolvedValue({
            user: { uid: 'coach-1', email: 'coach@example.com' }
        });
        profileRestMocks.loadAuthProfileViaRest.mockResolvedValue(null);
        dbMocks.normalizeParentScopeLinks.mockResolvedValue({
            activeLinks: [],
            parentTeamIds: [],
            parentPlayerKeys: []
        });
        dbMocks.updateUserProfile.mockResolvedValue(undefined);
    });

    afterEach(() => {
        clearAuthSessionCache();
        if (originalSessionStorage === undefined) {
            delete globalThis.sessionStorage;
        } else {
            Object.defineProperty(globalThis, 'sessionStorage', {
                configurable: true,
                writable: true,
                value: originalSessionStorage
            });
        }
        vi.useRealTimers();
    });

    it('renders repeat navigations promptly with zero blocking reads and reduces repeat Firestore queries (Dashboard -> Team -> Dashboard)', async () => {
        const profile = {
            email: 'coach@example.com',
            roles: ['coach', 'parent'],
            coachOf: ['team-1'],
            parentOf: [{ teamId: 'team-2', playerId: 'player-1' }],
            parentTeamIds: ['team-2'],
            parentPlayerKeys: ['team-2::player-1'],
            playerKeys: ['team-2::player-1']
        };
        dbMocks.getUserProfile.mockResolvedValue(profile);
        dbMocks.listMyParentMembershipRequests.mockResolvedValue([]);
        dbMocks.getUserTeams.mockResolvedValue([{ id: 'team-1', name: 'Falcons' }]);
        dbMocks.normalizeParentScopeLinks.mockResolvedValue({
            activeLinks: [{ teamId: 'team-2', playerId: 'player-1' }],
            parentTeamIds: ['team-2'],
            parentPlayerKeys: ['team-2::player-1']
        });

        // Navigation 1: Cold load (dashboard.html)
        const nav1Callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-1', email: 'coach@example.com' });
            return vi.fn();
        });
        checkAuth(nav1Callback, { useSessionCache: true });
        await vi.waitFor(() => expect(nav1Callback).toHaveBeenCalledTimes(1));

        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(1);
        expect(dbMocks.listMyParentMembershipRequests).toHaveBeenCalledTimes(1);
        expect(dbMocks.getUserTeams).toHaveBeenCalledTimes(1);
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(true);

        // Navigation 2: Warm navigation (team.html) with slow profile read
        let resolveNav2Profile;
        dbMocks.getUserProfile.mockImplementationOnce(() => new Promise((resolve) => {
            resolveNav2Profile = resolve;
        }));
        const nav2Callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-1', email: 'coach@example.com' });
            return vi.fn();
        });
        checkAuth(nav2Callback, { useSessionCache: true });

        // Callback fires immediately from session cache BEFORE slow profile resolves!
        expect(nav2Callback).toHaveBeenCalledTimes(1);
        expect(nav2Callback.mock.calls[0][0]).toMatchObject({
            uid: 'coach-1',
            coachOf: ['team-1'],
            parentOf: [{ teamId: 'team-2', playerId: 'player-1' }],
            playerKeys: ['team-2::player-1'],
            _authProfileHydrated: true,
            _authFromSessionCache: true
        });

        // Background profile resolves unchanged -> MUST NOT re-invoke callback or repeat queries!
        resolveNav2Profile(profile);
        await vi.waitFor(() => expect(nav2Callback.mock.calls[0][0]._authFromSessionCache).toBe(false));
        expect(nav2Callback).toHaveBeenCalledTimes(1);

        // Navigation 3: Warm navigation back to dashboard.html
        dbMocks.getUserProfile.mockResolvedValueOnce(profile);
        const nav3Callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-1', email: 'coach@example.com' });
            return vi.fn();
        });
        checkAuth(nav3Callback, { useSessionCache: true });
        expect(nav3Callback).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(nav3Callback.mock.calls[0][0]._authFromSessionCache).toBe(false));
        expect(nav3Callback).toHaveBeenCalledTimes(1);

        // Request count totals across Dashboard -> Team -> Dashboard:
        // - getUserProfile: 3 total (1 blocking cold + 2 non-blocking background; 0 redundant team.html reads)
        // - listMyParentMembershipRequests: 1 total (was 3)
        // - getUserTeams: 1 total (was 3)
        // - normalizeParentScopeLinks: 1 total (was 3)
        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(3);
        expect(dbMocks.listMyParentMembershipRequests).toHaveBeenCalledTimes(1);
        expect(dbMocks.getUserTeams).toHaveBeenCalledTimes(1);
        expect(dbMocks.normalizeParentScopeLinks).toHaveBeenCalledTimes(1);
    });

    it('clears session cache immediately on logout and on signed-out auth state', async () => {
        writeAuthSessionSnapshot(buildAuthSessionSnapshot({
            uid: 'coach-1',
            profile: { email: 'coach@example.com', isAdmin: true },
            coachOf: ['team-1']
        }), { storage });
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(true);

        await logout();
        expect(firebaseMocks.signOut).toHaveBeenCalledTimes(1);
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // Also cleared when Firebase auth emits null externally.
        writeAuthSessionSnapshot(buildAuthSessionSnapshot({
            uid: 'coach-1',
            profile: { email: 'coach@example.com', isAdmin: true },
            coachOf: ['team-1']
        }), { storage });
        const callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler(null);
            return vi.fn();
        });
        checkAuth(callback, { useSessionCache: true });
        expect(callback).toHaveBeenCalledWith(null);
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);
    });

    it('clears and ignores prior user cache on account switch and on login', async () => {
        writeAuthSessionSnapshot(buildAuthSessionSnapshot({
            uid: 'user-a',
            profile: {
                email: 'a@example.com',
                isAdmin: true,
                roles: ['admin'],
                coachOf: ['secret-team']
            },
            coachOf: ['secret-team']
        }), { storage });

        dbMocks.getUserProfile.mockResolvedValue({
            email: 'b@example.com',
            roles: ['parent'],
            parentOf: [{ teamId: 'team-b', playerId: 'player-b' }]
        });
        dbMocks.listMyParentMembershipRequests.mockResolvedValue([]);
        dbMocks.getUserTeams.mockResolvedValue([]);

        const callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'user-b', email: 'b@example.com' });
            return vi.fn();
        });

        checkAuth(callback, { useSessionCache: true });
        // Must NOT synchronously deliver user-a's cached admin state to user-b!
        expect(callback).not.toHaveBeenCalled();

        await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
        const hydratedUserB = callback.mock.calls[0][0];
        expect(hydratedUserB.uid).toBe('user-b');
        expect(hydratedUserB.isAdmin).toBeUndefined();
        expect(hydratedUserB.coachOf).toEqual([]);
        expect(hydratedUserB.parentOf).toEqual([{ teamId: 'team-b', playerId: 'player-b' }]);

        // login() also clears cached snapshot before sign-in completes.
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(true);
        await login('coach@example.com', 'password');
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);
    });

    it('detects revoked admin access and role changes during background refresh, clears stale cache, and notifies caller', async () => {
        writeAuthSessionSnapshot(buildAuthSessionSnapshot({
            uid: 'admin-1',
            profile: {
                email: 'admin@example.com',
                isAdmin: true,
                roles: ['admin', 'coach'],
                coachOf: ['team-1'],
                teamMediaUploadTeamIds: ['team-1']
            },
            coachOf: ['team-1']
        }), { storage });

        // Server revoked isAdmin, coachOf, and media upload grant.
        dbMocks.getUserProfile.mockResolvedValue({
            email: 'admin@example.com',
            isAdmin: false,
            roles: ['member'],
            coachOf: [],
            teamMediaUploadTeamIds: []
        });
        dbMocks.listMyParentMembershipRequests.mockResolvedValue([]);
        dbMocks.getUserTeams.mockResolvedValue([]);

        const callback = vi.fn();
        const observedSnapshots = [];
        callback.mockImplementation((u) => {
            observedSnapshots.push({
                isAdmin: u.isAdmin,
                roles: u.roles ? [...u.roles] : undefined,
                coachOf: u.coachOf ? [...u.coachOf] : undefined,
                teamMediaUploadTeamIds: u.teamMediaUploadTeamIds ? [...u.teamMediaUploadTeamIds] : undefined,
                fromCache: u._authFromSessionCache
            });
        });

        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'admin-1', email: 'admin@example.com' });
            return vi.fn();
        });

        checkAuth(callback, { useSessionCache: true });
        // Immediate shell render from cache
        expect(observedSnapshots).toHaveLength(1);
        expect(observedSnapshots[0]).toMatchObject({
            isAdmin: true,
            roles: ['admin', 'coach'],
            coachOf: ['team-1'],
            fromCache: true
        });

        // Background refresh detects revocation, strips isAdmin & stale grants, notifies callback!
        await vi.waitFor(() => expect(observedSnapshots.length).toBeGreaterThanOrEqual(2));
        const finalObserved = observedSnapshots[observedSnapshots.length - 1];
        expect(finalObserved.isAdmin).toBeUndefined();
        expect(finalObserved.roles).toEqual(['member']);
        expect(finalObserved.coachOf).toEqual([]);
        expect(finalObserved.teamMediaUploadTeamIds).toEqual([]);
        expect(finalObserved.fromCache).toBe(false);

        // Session cache now holds the revoked authoritative state (never stale isAdmin: true).
        await vi.waitFor(() => {
            const cached = readAuthSessionSnapshot('admin-1', { storage });
            expect(cached?.isAdmin).toBe(false);
        });
    });

    it.each([
        ['js/live-tracker.js', 'async function init()'],
        ['edit-team.html', 'function getSelectedRolloverStaffEmails()']
    ])('initializes %s once when a warm profile gains access to another team', async (file, endMarker) => {
        const user = { uid: 'coach-1', email: 'coach@example.com' };
        writeAuthSessionSnapshot(buildAuthSessionSnapshot({
            uid: user.uid,
            profile: { roles: ['coach'], coachOf: ['team-1'] },
            coachOf: ['team-1']
        }), { storage });
        let resolveProfile;
        const delayed = new Promise((resolve) => { resolveProfile = resolve; });
        dbMocks.getUserProfile.mockReturnValueOnce(delayed);
        dbMocks.listMyParentMembershipRequests.mockResolvedValue([]);
        dbMocks.getUserTeams.mockResolvedValue([{ id: 'team-1' }]);
        let signIn;
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            signIn = handler;
            return vi.fn();
        });

        // Run the actual callback used by the page. init binds tracker listeners
        // or replaces form values, so a stale first delivery is destructive.
        const source = readRepoFile(file);
        const start = source.indexOf('checkAuth(async (user) => {');
        const end = source.indexOf(endMarker, start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        const init = vi.fn(async () => {});
        new Function('checkAuth', 'init', 'getUserProfile', 'renderHeader', 'document', `
            let currentUser, currentUserProfile, isInitPending;
            const saveBtn = {};
            ${source.slice(start, end)}
        `)(checkAuth, init, async () => ({}), vi.fn(), { getElementById: vi.fn() });

        const loading = signIn(user);
        await vi.waitFor(() => expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(1));
        const startedWithStaleProfile = init.mock.calls.length;
        resolveProfile({ roles: ['coach', 'parent'], coachOf: ['team-1'],
            parentOf: [{ teamId: 'team-2', playerId: 'player-2' }] });
        await loading;
        await vi.waitFor(() => expect(user.roles).toContain('parent'));
        expect(init).toHaveBeenCalledTimes(1);
        expect(startedWithStaleProfile).toBe(0);
        expect(user._authFromSessionCache).toBe(false);
    });

    it('bypasses session cache when useSessionCache is false (protected admin pages)', async () => {
        writeAuthSessionSnapshot(buildAuthSessionSnapshot({
            uid: 'admin-1',
            profile: { email: 'admin@example.com', isAdmin: true },
            coachOf: []
        }), { storage });

        let resolveProfile;
        dbMocks.getUserProfile.mockImplementationOnce(() => new Promise((resolve) => {
            resolveProfile = resolve;
        }));
        dbMocks.listMyParentMembershipRequests.mockResolvedValue([]);
        dbMocks.getUserTeams.mockResolvedValue([]);

        const callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'admin-1', email: 'admin@example.com' });
            return vi.fn();
        });

        checkAuth(callback, { useSessionCache: false });
        // Must NOT fire from cache; must wait for authoritative profile!
        expect(callback).not.toHaveBeenCalled();

        resolveProfile({ email: 'admin@example.com', isAdmin: false });
        await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
        expect(callback.mock.calls[0][0].isAdmin).toBeUndefined();
    });

    it('never caches partial or failed access enrichment results', async () => {
        // Case 1: ownedTeams query rejects -> must not cache
        dbMocks.getUserProfile.mockResolvedValueOnce({ email: 'coach@example.com', roles: ['coach'] });
        dbMocks.listMyParentMembershipRequests.mockResolvedValueOnce([]);
        dbMocks.getUserTeams.mockRejectedValueOnce(new Error('permission-denied'));

        const cb1 = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-partial', email: 'coach@example.com' });
            return vi.fn();
        });
        checkAuth(cb1, { useSessionCache: true });
        await vi.waitFor(() => expect(cb1).toHaveBeenCalledTimes(1));
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // Case 2: parent membership requests query rejects -> must not cache
        dbMocks.getUserProfile.mockResolvedValueOnce({ email: 'coach@example.com', roles: ['coach'] });
        dbMocks.listMyParentMembershipRequests.mockRejectedValueOnce(new Error('unavailable'));
        dbMocks.getUserTeams.mockResolvedValueOnce([{ id: 'team-1' }]);

        const cb2 = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-partial', email: 'coach@example.com' });
            return vi.fn();
        });
        checkAuth(cb2, { useSessionCache: true });
        await vi.waitFor(() => expect(cb2).toHaveBeenCalledTimes(1));
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // Case 3: enrichment stalls past 1500ms -> not cached at deadline, only cached once complete!
        vi.useFakeTimers();
        let resolveLateOwnedTeams;
        dbMocks.getUserProfile.mockResolvedValueOnce({ email: 'coach@example.com', roles: ['coach'] });
        dbMocks.listMyParentMembershipRequests.mockResolvedValueOnce([]);
        dbMocks.getUserTeams.mockImplementationOnce(() => new Promise((resolve) => {
            resolveLateOwnedTeams = resolve;
        }));

        const cb3 = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-late', email: 'coach@example.com' });
            return vi.fn();
        });
        checkAuth(cb3, { useSessionCache: true });
        await vi.advanceTimersByTimeAsync(1500);
        expect(cb3).toHaveBeenCalledTimes(1);
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(false);

        // When late enrichment completes with unchanged empty ownedTeams, cache is written
        // and callback is NOT restarted a second time!
        resolveLateOwnedTeams([]);
        await vi.advanceTimersByTimeAsync(0);
        expect(storage._store.has(AUTH_SESSION_CACHE_KEY)).toBe(true);
        expect(cb3).toHaveBeenCalledTimes(1);
    });

    it('does not corrupt or clear a valid cache when a background refresh fails transiently', async () => {
        const snapshot = buildAuthSessionSnapshot({
            uid: 'coach-1',
            profile: { email: 'coach@example.com', roles: ['coach'], coachOf: ['team-1'] },
            coachOf: ['team-1'],
            cachedAt: Date.now()
        });
        writeAuthSessionSnapshot(snapshot, { storage });

        dbMocks.getUserProfile.mockRejectedValueOnce(new Error('offline'));
        profileRestMocks.loadAuthProfileViaRest.mockRejectedValueOnce(new Error('offline'));

        const callback = vi.fn();
        firebaseMocks.onAuthStateChanged.mockImplementationOnce((_auth, handler) => {
            void handler({ uid: 'coach-1', email: 'coach@example.com' });
            return vi.fn();
        });

        checkAuth(callback, { useSessionCache: true });
        expect(callback).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(profileRestMocks.loadAuthProfileViaRest).toHaveBeenCalledTimes(1));
        await Promise.resolve();

        // Callback not re-invoked with broken state; original cachedAt not extended.
        expect(callback).toHaveBeenCalledTimes(1);
        const storedAfter = readAuthSessionSnapshot('coach-1', { storage });
        expect(storedAfter?.cachedAt).toBe(snapshot.cachedAt);
    });

    it('coalesces concurrent within-page loadAuthProfile reads for the same user object', async () => {
        let resolveProfile;
        dbMocks.getUserProfile.mockImplementation(() => new Promise((resolve) => {
            resolveProfile = resolve;
        }));
        dbMocks.listMyParentMembershipRequests.mockResolvedValue([]);
        dbMocks.getUserTeams.mockResolvedValue([]);

        const sharedUser = { uid: 'coach-shared', email: 'coach@example.com' };
        const handlers = [];
        firebaseMocks.onAuthStateChanged.mockImplementation((_auth, handler) => {
            handlers.push(handler);
            return vi.fn();
        });

        const cb1 = vi.fn();
        const cb2 = vi.fn();
        checkAuth(cb1, { useSessionCache: true });
        checkAuth(cb2, { useSessionCache: true });
        const p1 = handlers[0](sharedUser);
        const p2 = handlers[1](sharedUser);

        await vi.waitFor(() => expect(resolveProfile).toBeTypeOf('function'));
        resolveProfile({ email: 'coach@example.com', roles: ['coach'] });
        await Promise.all([p1, p2]);

        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(1);
        expect(cb1).toHaveBeenCalledTimes(1);
        expect(cb2).toHaveBeenCalledTimes(1);
    });
});

describe('dashboard.html and team.html repeat-auth and profile-read guards', () => {
    it('dashboard.html reloads on admin privilege changes and ignores unchanged late auth callbacks', async () => {
        const html = readRepoFile('dashboard.html');
        const match = html.match(/function requireSyncedAuth\(\) \{[\s\S]*?\n        \}\n\n        async function init/);
        expect(match).toBeTruthy();
        const fnSource = match[0].replace(/\n\n        async function init$/, '');

        const listeners = new Map();
        const windowObject = {
            location: { href: '' },
            CustomEvent: class TestCustomEvent {
                constructor(type) {
                    this.type = type;
                }
            },
            addEventListener: vi.fn((type, listener) => listeners.set(type, listener)),
            removeEventListener: vi.fn((type, listener) => {
                if (listeners.get(type) === listener) listeners.delete(type);
            }),
            dispatchEvent: vi.fn()
        };

        let publish;
        const unsubscribe = vi.fn();
        const mockCheckAuth = vi.fn((cb) => {
            publish = cb;
            cb({ uid: 'u1', isAdmin: true, parentOf: [] });
            return unsubscribe;
        });

        const user = await new Function('checkAuth', 'window', `${fnSource}; return requireSyncedAuth();`)(mockCheckAuth, windowObject);
        expect(mockCheckAuth).toHaveBeenCalledWith(expect.any(Function), { useSessionCache: true });
        expect(user.isAdmin).toBe(true);

        // Unchanged late auth emission does NOT reload dashboard.
        publish({ uid: 'u1', isAdmin: true, parentOf: [] });
        expect(windowObject.dispatchEvent).not.toHaveBeenCalled();

        // Admin revocation DOES trigger dashboard reload!
        publish({ uid: 'u1', isAdmin: false, parentOf: [] });
        expect(windowObject.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
            type: 'allplays-dashboard-parent-access-enriched'
        }));
    });

    it('team.html skips redundant getUserProfile when checkAuth hydrated profile and ignores unchanged late callbacks', () => {
        const html = readRepoFile('team.html');
        expect(html).toContain('if (currentUser._authProfileHydrated !== true)');
        expect(html).toContain('if (hasLoadedTeamAuth && nextTeamAuthFingerprint === lastTeamAuthFingerprint)');

        // Execute the extracted team auth callback logic directly to verify unchanged vs changed behavior.
        const start = html.indexOf('let hasLoadedTeamAuth = false;');
        const end = html.indexOf('\n        async function loadTeam', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        const snippet = html.slice(start, end);

        let publish;
        const resetTeamAuthBoundState = vi.fn();
        const renderHeader = vi.fn();
        const loadTeam = vi.fn();
        const mockCheckAuth = vi.fn((cb) => {
            publish = cb;
        });

        new Function(
            'checkAuth',
            'resetTeamAuthBoundState',
            'renderHeader',
            'loadTeam',
            'document',
            `let teamLoadGeneration = 0; let currentUser = null; ${snippet}`
        )(mockCheckAuth, resetTeamAuthBoundState, renderHeader, loadTeam, { getElementById: () => ({}) });

        expect(mockCheckAuth).toHaveBeenCalledWith(expect.any(Function), { useSessionCache: true });
        // First auth delivery loads team once.
        publish({ uid: 'coach-1', email: 'coach@example.com', coachOf: ['team-1'], parentOf: [] });
        expect(loadTeam).toHaveBeenCalledTimes(1);
        expect(resetTeamAuthBoundState).toHaveBeenCalledTimes(1);

        // Unchanged late callback MUST NOT reset state or restart loadTeam!
        publish({ uid: 'coach-1', email: 'coach@example.com', coachOf: ['team-1'], parentOf: [] });
        expect(loadTeam).toHaveBeenCalledTimes(1);
        expect(resetTeamAuthBoundState).toHaveBeenCalledTimes(1);

        // Role/privilege revocation MUST reset state and reload team!
        publish({ uid: 'coach-1', email: 'coach@example.com', isAdmin: false, coachOf: [], parentOf: [] });
        expect(loadTeam).toHaveBeenCalledTimes(2);
        expect(resetTeamAuthBoundState).toHaveBeenCalledTimes(2);

        // Logout MUST reset state and reload as unauthenticated!
        publish(null);
        expect(loadTeam).toHaveBeenCalledTimes(3);
        expect(resetTeamAuthBoundState).toHaveBeenCalledTimes(3);
    });

    it('admin.js and check-admin-status.html opt out of session cache for authoritative admin checks', () => {
        expect(readRepoFile('js/admin.js')).toContain('{ useSessionCache: false }');
        expect(readRepoFile('check-admin-status.html')).toContain('{ useSessionCache: false }');
    });
});
