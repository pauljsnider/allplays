// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
    createAccessCode: vi.fn(),
    createAccountMergeRequest: vi.fn(),
    generateAccessCode: vi.fn(() => 'CODE1234'),
    getNotificationPreferencesForTeam: vi.fn(),
    getParentTeams: vi.fn(),
    getUserAccessCodes: vi.fn(),
    getUserAccessCodesPage: vi.fn(),
    getUserProfile: vi.fn(),
    getUserTeamsWithAccess: vi.fn(),
    saveNotificationPreferencesForTeam: vi.fn(),
    updateUserProfile: vi.fn(),
    upsertNotificationDeviceToken: vi.fn(),
    uploadUserPhoto: vi.fn()
}));
const telemetryMocks = vi.hoisted(() => {
    const timerEnd = vi.fn();
    return {
        timerEnd,
        captureHandledAppError: vi.fn(),
        createAppTimer: vi.fn(() => ({ end: timerEnd }))
    };
});
const capacitorHttpMocks = vi.hoisted(() => ({
    post: vi.fn()
}));

const playerReads = vi.hoisted(() => vi.fn());
const profileReads = vi.hoisted(() => vi.fn());
const teamReads = vi.hoisted(() => vi.fn());
vi.mock('../../../../js/firebase.js', () => ({
    db: {},
    doc: (_db: unknown, ...segments: string[]) => segments.join('/'),
    getDoc: (path: string) => {
        if (path.startsWith('users/')) return profileReads(path.split('/')[1]);
        if (path.includes('/players/')) return playerReads(path);
        return teamReads(path.split('/')[1]);
    }
}));
vi.mock('../../../../js/db.js', () => dbMocks);
vi.mock('../../../../js/notification-preferences.js', () => ({
    normalizeTeamNotificationPreferences: vi.fn((preferences) => ({
        liveChat: Boolean(preferences?.liveChat),
        liveScore: Boolean(preferences?.liveScore),
        schedule: Boolean(preferences?.schedule)
    }))
}));
vi.mock('../../../../js/firebase-runtime-config.js', () => ({
    resolveImageFirebaseConfig: vi.fn(() => ({ apiKey: 'key', storageBucket: 'bucket' }))
}));
vi.mock('@capacitor/camera', () => ({
    Camera: {},
    CameraResultType: {},
    CameraSource: {}
}));
vi.mock('@capacitor/core', () => ({
    Capacitor: {
        isNativePlatform: vi.fn(() => false)
    },
    CapacitorHttp: {
        post: capacitorHttpMocks.post
    }
}));
vi.mock('./authService', () => ({
    firebaseAuth: { app: { options: { projectId: 'demo-project' } } },
    getNativeAuthIdToken: vi.fn()
}));
vi.mock('./telemetry', () => telemetryMocks);
vi.mock('../../../../js/team-visibility.js', () => ({
    isTeamActive: vi.fn((team) => team?.isActive !== false)
}));

const addPendingFamilyMember = vi.hoisted(() => vi.fn());
vi.mock('./adapters/legacyParentTools', async () => ({
    ...await import('@legacy/parent-dashboard-fees.js'),
    db: {},
    doc: (_db: unknown, ...segments: string[]) => segments.join('/'),
    getDoc: (path: string) => playerReads(path),
    readFamilyMembers: async () => [],
    addPendingFamilyMember
}));
vi.mock('./adapters/legacyPlayerDb', () => ({ getPlayerPrivateProfile: async () => null }));
vi.mock('./adapters/legacyHomeFees', () => ({ listParentTeamFeeRecipients: vi.fn() }));

import { createParentHouseholdMemberInvite, loadParentHouseholdInviteModel } from './parentHouseholdService';
import { Capacitor } from '@capacitor/core';
import { loadParentFeesForApp } from './parentFeesService';
import { normalizeProfilePhoto } from './profilePhotoService';
import { getNativeAuthIdToken } from './authService';
import { createProfileAccessCode, hydrateParentAccessUser, loadManagedTeamsFromNativeCallable, loadNotificationTeams, loadParentTeams, loadProfileAccessCodesPage, loadProfileDocument, requestAccountMerge, saveProfileDocument } from './profileService';

describe('saveProfileDocument', () => {
    beforeEach(() => vi.clearAllMocks());

    it('rejects an unusable upload before either the SDK or REST can save a path without a photo', async () => {
        await expect(saveProfileDocument('user-1', {
            photoUrl: 'http://127.0.0.1:9199/v0/b/demo-allplays.appspot.com/o/avatar.png',
            photoPath: 'profile-photos/users/user-1/avatar.png'
        })).rejects.toThrow('Profile photo URL');
        expect(dbMocks.updateUserProfile).not.toHaveBeenCalled();
        expect(getNativeAuthIdToken).not.toHaveBeenCalled();
    });

    it('keeps the signed photo and path together and allows an explicit clear', async () => {
        const photoPath = 'profile-photos/users/user-1/avatar.png';
        const photoUrl = `https://firebasestorage.googleapis.com/v0/b/game-flow-c6311.firebasestorage.app/o/${encodeURIComponent(photoPath)}?alt=media&token=fixture`;
        await saveProfileDocument('user-1', { photoPath, photoUrl });
        expect(dbMocks.updateUserProfile).toHaveBeenCalledWith('user-1', { photoPath, photoUrl });
        await saveProfileDocument('user-1', { photoPath: null, photoUrl: null });
        expect(dbMocks.updateUserProfile).toHaveBeenLastCalledWith('user-1', { photoPath: null, photoUrl: null });
    });
});

describe('createProfileAccessCode', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('returns the collision-safe code actually persisted by the shared generator', async () => {
        dbMocks.generateAccessCode.mockReturnValue('FIRST123');
        dbMocks.createAccessCode.mockResolvedValue({ id: 'SECOND45', code: 'SECOND45' });

        await expect(createProfileAccessCode('user-1', 'friend@example.com', '')).resolves.toBe('SECOND45');
        expect(dbMocks.createAccessCode).toHaveBeenCalledWith('user-1', 'friend@example.com', '', 'FIRST123', {
            type: 'friend_invite'
        });
    });

    it('rejects untargeted friend invites before creating an unreadable access code', async () => {
        await expect(createProfileAccessCode('user-1', '  ', '')).rejects.toThrow('Enter an email or phone number for the invite.');

        expect(dbMocks.generateAccessCode).not.toHaveBeenCalled();
        expect(dbMocks.createAccessCode).not.toHaveBeenCalled();
    });

    it('rejects phone-only friend invites before code generation or persistence', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        await expect(createProfileAccessCode('user-1', '  ', '555-0100')).rejects.toThrow(
            "Phone-only invites aren't available because sign-in can't verify phone ownership. Enter the recipient's email instead."
        );

        expect(dbMocks.generateAccessCode).not.toHaveBeenCalled();
        expect(dbMocks.createAccessCode).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('uses the code as the Firestore document id in the native REST fallback', async () => {
        dbMocks.generateAccessCode.mockReturnValue('FIRST123');
        dbMocks.createAccessCode.mockRejectedValue(new Error('SDK unavailable'));
        vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);

            if (init?.method === 'PATCH') {
                return { ok: true, status: 200, json: async () => ({}) };
            }

            if (url.endsWith('/documents/users/user-1')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        name: 'projects/demo-project/databases/(default)/documents/users/user-1',
                        fields: {
                            displayName: { stringValue: 'Pat Parent' },
                            photoUrl: { stringValue: 'https://allplays.ai/pat.jpg' },
                            parentTeamIds: {
                                arrayValue: {
                                    values: [
                                        { stringValue: 'team-1' },
                                        { stringValue: 'team-2' }
                                    ]
                                }
                            }
                        }
                    })
                };
            }

            return { ok: false, status: 404, json: async () => ({ error: { message: 'not found' } }) };
        });
        vi.stubGlobal('fetch', fetchMock);

        await expect(createProfileAccessCode('user-1', 'friend@example.com', '555-0100')).resolves.toBe('FIRST123');

        const patchCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH');
        const patchBody = JSON.parse(String(patchCall?.[1]?.body || '{}'));
        const fields = patchBody.fields || {};
        const inviterProfileFields = fields.inviterProfile?.mapValue?.fields || {};

        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining('/accessCodes/FIRST123?currentDocument.exists=false'),
            expect.objectContaining({
                method: 'PATCH',
                body: expect.stringContaining('"friend_invite"')
            })
        );
        expect(inviterProfileFields.displayName).toEqual({ stringValue: 'Pat Parent' });
        expect(inviterProfileFields.fullName).toEqual({ stringValue: 'Pat Parent' });
        expect(inviterProfileFields.photoUrl).toEqual({ stringValue: 'https://allplays.ai/pat.jpg' });
        expect(inviterProfileFields.discoveryTeamIds?.arrayValue?.values).toEqual([
            { stringValue: 'team-1' },
            { stringValue: 'team-2' }
        ]);
        expect(Number.isNaN(Date.parse(String(fields.expiresAt?.timestampValue || '')))).toBe(false);
        expect(new Date(String(fields.expiresAt.timestampValue)).getTime()).toBeGreaterThan(Date.now());
    });
});

it('routes handled profile-service failures through the shared logger helper', () => {
    const profileServiceSource = readFileSync('src/lib/profileService.ts', 'utf8');

    expect(profileServiceSource).toContain("from './logger'");
    expect(profileServiceSource).toContain("from './telemetry'");
    expect(profileServiceSource).toContain("createLogger('profile-service')");
    expect(profileServiceSource).toContain("createAppTimer('profile document service load'");
    expect(profileServiceSource).toContain("captureHandledAppError(`profile ${operation}`");
    expect(profileServiceSource).not.toContain('console.');
});

it('routes native notification team discovery through the server-filtered callable', () => {
    const profileServiceSource = readFileSync('src/lib/profileService.ts', 'utf8');
    const nativeNotificationSource = profileServiceSource.slice(
        profileServiceSource.indexOf('async function nativeLoadNotificationTeams'),
        profileServiceSource.indexOf('async function nativeLoadParentTeams')
    );

    expect(nativeNotificationSource).toContain('loadManagedTeamsFromNativeCallable()');
    expect(nativeNotificationSource).not.toContain("nativeRunQuery('teams', 'ownerEmail'");
});

describe('loadProfileDocument telemetry', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('records profile load timing when the SDK path succeeds', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ fullName: 'Pat Parent' });

        await expect(loadProfileDocument('user-1')).resolves.toEqual({ fullName: 'Pat Parent' });

        expect(telemetryMocks.createAppTimer).toHaveBeenCalledWith('profile document service load', {
            category: 'service_load',
            service: 'profile',
            operation: 'profile-load'
        });
        expect(telemetryMocks.timerEnd).toHaveBeenCalledWith({
            path: 'sdk',
            userIdPresent: true
        });
        expect(telemetryMocks.captureHandledAppError).not.toHaveBeenCalled();
    });

    it('emits handled telemetry for SDK profile load fallback without raw user IDs', async () => {
        const sdkError = new TypeError('Failed to fetch with Authorization Bearer secret-token');
        dbMocks.getUserProfile.mockRejectedValue(sdkError);
        vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                name: 'projects/demo/databases/(default)/documents/users/user-1',
                fields: {
                    fullName: { stringValue: 'Native Pat' }
                }
            })
        }));

        await expect(loadProfileDocument('user-1')).resolves.toEqual({
            id: 'user-1',
            fullName: 'Native Pat'
        });

        expect(telemetryMocks.captureHandledAppError).toHaveBeenCalledWith(
            'profile profile-load',
            sdkError,
            expect.objectContaining({
                service: 'profile',
                operation: 'profile-load',
                fallback: 'rest',
                userIdPresent: true
            })
        );
        expect(JSON.stringify(telemetryMocks.captureHandledAppError.mock.calls[0][2])).not.toContain('user-1');
        expect(telemetryMocks.timerEnd).toHaveBeenCalledWith({
            path: 'rest_fallback',
            fallback: true,
            userIdPresent: true
        });
    });

    it('starts the authenticated REST hedge before a stalled SDK read reaches its timeout', async () => {
        vi.useFakeTimers();
        dbMocks.getUserProfile.mockImplementation(() => new Promise(() => {}));
        vi.mocked(getNativeAuthIdToken).mockResolvedValue('web-token');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                name: 'projects/demo/databases/(default)/documents/users/user-1',
                fields: {
                    fullName: { stringValue: 'REST Pat' }
                }
            })
        });
        vi.stubGlobal('fetch', fetchMock);

        const profile = loadProfileDocument('user-1');
        await vi.advanceTimersByTimeAsync(749);
        expect(fetchMock).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        await expect(profile).resolves.toEqual({ id: 'user-1', fullName: 'REST Pat' });
        expect(telemetryMocks.timerEnd).toHaveBeenCalledWith({
            path: 'rest_fallback',
            fallback: true,
            userIdPresent: true
        });
    });
});

describe('native parent-team fallback hydration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function mockNativeProfileFallbackFetch({ managedIsPartial = false } = {}) {
        capacitorHttpMocks.post.mockResolvedValue({
            status: 200,
            data: {
                result: {
                    items: [{ id: 'legacy-team', name: 'Legacy Lions', ownerEmail: 'parent@example.com' }],
                    isPartial: managedIsPartial
                }
            }
        });
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);

            if (url.endsWith('/documents/users/user-1')) {
                return {
                    ok: true,
                    json: async () => ({
                        name: 'projects/demo-project/databases/(default)/documents/users/user-1',
                        fields: {
                            parentOf: {
                                arrayValue: {
                                    values: [
                                        { mapValue: { fields: { teamId: { stringValue: 'team-3' } } } },
                                        { mapValue: { fields: { teamId: { stringValue: 'team-1' } } } },
                                        { mapValue: { fields: { teamId: { stringValue: 'team-2' } } } },
                                        { mapValue: { fields: { teamId: { stringValue: 'team-1' } } } }
                                    ]
                                }
                            }
                        }
                    })
                };
            }

            if (url.endsWith(':runQuery')) {
                const body = JSON.parse(String(init?.body || '{}'));
                const fieldPath = body?.structuredQuery?.where?.fieldFilter?.field?.fieldPath;

                if (fieldPath === 'ownerId' || fieldPath === 'adminEmails') {
                    return {
                        ok: true,
                        json: async () => ([])
                    };
                }
            }

            if (url.endsWith('/documents/teams/team-1')) {
                return {
                    ok: true,
                    json: async () => ({
                        name: 'projects/demo-project/databases/(default)/documents/teams/team-1',
                        fields: {
                            name: { stringValue: 'Bears' },
                            isActive: { booleanValue: true }
                        }
                    })
                };
            }

            if (url.endsWith('/documents/teams/team-2')) {
                return {
                    ok: true,
                    json: async () => ({
                        name: 'projects/demo-project/databases/(default)/documents/teams/team-2',
                        fields: {
                            name: { stringValue: 'Archived Team' },
                            isActive: { booleanValue: false }
                        }
                    })
                };
            }

            if (url.endsWith('/documents/teams/team-3')) {
                return {
                    ok: true,
                    json: async () => ({
                        name: 'projects/demo-project/databases/(default)/documents/teams/team-3',
                        fields: {
                            name: { stringValue: 'Cougars' },
                            isActive: { booleanValue: true }
                        }
                    })
                };
            }

            throw new Error(`Unexpected fetch: ${url}`);
        });

        vi.stubGlobal('fetch', fetchMock);
        return fetchMock;
    }

    it('requests bounded chat metadata only for chat callers', async () => {
        mockNativeProfileFallbackFetch();

        await loadManagedTeamsFromNativeCallable({ includeChatMetadata: true });

        expect(capacitorHttpMocks.post).toHaveBeenCalledWith(expect.objectContaining({
            data: { data: { includeChatMetadata: true } },
            connectTimeout: 8000,
            readTimeout: 8000
        }));
        expect(getNativeAuthIdToken).toHaveBeenCalledWith(false);
    });

    it('refreshes a managed-team read once after a 401 response', async () => {
        vi.mocked(getNativeAuthIdToken)
            .mockResolvedValueOnce('cached-token')
            .mockResolvedValueOnce('refreshed-token');
        capacitorHttpMocks.post
            .mockResolvedValueOnce({ status: 401, data: { error: { message: 'Unauthenticated.' } } })
            .mockResolvedValueOnce({ status: 200, data: { result: { items: [], isPartial: false } } });

        await expect(loadManagedTeamsFromNativeCallable()).resolves.toEqual({ teams: [], isPartial: false });

        expect(getNativeAuthIdToken).toHaveBeenNthCalledWith(1, false);
        expect(getNativeAuthIdToken).toHaveBeenNthCalledWith(2, true);
        expect(capacitorHttpMocks.post).toHaveBeenCalledTimes(2);
    });

    it('does not refresh a managed-team read after a 403 response', async () => {
        capacitorHttpMocks.post.mockResolvedValue({
            status: 403,
            data: { error: { message: 'Missing or insufficient permissions.' } }
        });

        await expect(loadManagedTeamsFromNativeCallable()).rejects.toThrow('Missing or insufficient permissions.');

        expect(getNativeAuthIdToken).toHaveBeenCalledTimes(1);
        expect(getNativeAuthIdToken).toHaveBeenCalledWith(false);
        expect(capacitorHttpMocks.post).toHaveBeenCalledTimes(1);
    });

    it('honors a caller-specific timeout for cold managed-team discovery', async () => {
        mockNativeProfileFallbackFetch();

        await loadManagedTeamsFromNativeCallable({ timeoutMs: 15000 });

        expect(capacitorHttpMocks.post).toHaveBeenCalledWith(expect.objectContaining({
            data: { data: {} },
            connectTimeout: 15000,
            readTimeout: 15000
        }));
    });

    it('uses per-document team reads for notification teams so parent hydration stays rule-compatible', async () => {
        dbMocks.getUserTeamsWithAccess.mockRejectedValue(new Error('sdk failed'));
        dbMocks.getParentTeams.mockRejectedValue(new Error('sdk failed'));
        const fetchMock = mockNativeProfileFallbackFetch();

        await expect(loadNotificationTeams('user-1', 'parent@example.com')).resolves.toEqual([
            { id: 'team-1', name: 'Bears' },
            { id: 'team-3', name: 'Cougars' },
            { id: 'legacy-team', name: 'Legacy Lions' }
        ]);

        expect(capacitorHttpMocks.post).toHaveBeenCalledWith(expect.objectContaining({
            url: 'https://us-central1-demo-project.cloudfunctions.net/listManagedTeams',
            data: { data: {} }
        }));
        expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('.cloudfunctions.net/listManagedTeams'))).toBe(false);
        expect(fetchMock.mock.calls.some(([, init]) => String(init?.body || '').includes('"fieldPath":"__name__"'))).toBe(false);
        expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/documents/teams/team-1'))).toBe(true);
        expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/documents/teams/team-2'))).toBe(true);
        expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/documents/teams/team-3'))).toBe(true);
    });

    it('rejects partial native managed-team discovery instead of hiding notification teams', async () => {
        dbMocks.getUserTeamsWithAccess.mockRejectedValue(new Error('sdk failed'));
        dbMocks.getParentTeams.mockRejectedValue(new Error('sdk failed'));
        mockNativeProfileFallbackFetch({ managedIsPartial: true });

        await expect(loadNotificationTeams('user-1', 'parent@example.com'))
            .rejects.toThrow('Managed team discovery returned partial results.');
    });

    it('reuses the per-document fallback loader for parent teams', async () => {
        dbMocks.getParentTeams.mockRejectedValue(new Error('sdk failed'));
        const fetchMock = mockNativeProfileFallbackFetch();

        await expect(loadParentTeams('user-1')).resolves.toEqual([
            { id: 'team-1', name: 'Bears' },
            { id: 'team-3', name: 'Cougars' }
        ]);

        const batchQueryCalls = fetchMock.mock.calls.filter(([, init]) => String(init?.body || '').includes('"fieldPath":"__name__"'));
        expect(batchQueryCalls).toHaveLength(0);
        expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/documents/teams/team-1'))).toBe(true);
    });
});

describe('normalizeProfilePhoto', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('resizes oversized profile photos before upload', async () => {
        const sourceFile = new File([new Uint8Array(900000)], 'profile.png', { type: 'image/png' });
        const bitmap = {
            width: 2400,
            height: 1800,
            close: vi.fn()
        };
        const drawImage = vi.fn();
        const toBlob = vi.fn((callback: (blob: Blob | null) => void) => callback(new Blob([new Uint8Array(120000)], { type: 'image/png' })));
        const originalCreateElement = document.createElement.bind(document);
        const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
            if (tagName === 'canvas') {
                return {
                    width: 0,
                    height: 0,
                    getContext: vi.fn(() => ({ drawImage })),
                    toBlob
                } as unknown as HTMLCanvasElement;
            }
            return originalCreateElement(tagName);
        });

        vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));

        const normalizedFile = await normalizeProfilePhoto(sourceFile);

        expect(normalizedFile).not.toBe(sourceFile);
        expect(normalizedFile.size).toBeLessThan(sourceFile.size);
        expect(normalizedFile.type).toBe('image/png');
        expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1024, 768);
        expect(toBlob).toHaveBeenCalled();
        expect(bitmap.close).toHaveBeenCalled();

        createElementSpy.mockRestore();
    });
});

describe('requestAccountMerge', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('normalizes emails and calls createAccountMergeRequest', async () => {
        dbMocks.createAccountMergeRequest.mockResolvedValue('merge-1');

        await expect(requestAccountMerge('user-1', ' Parent@Example.com ', ' Child@Example.com ')).resolves.toBe('merge-1');

        expect(dbMocks.createAccountMergeRequest).toHaveBeenCalledWith('user-1', {
            primaryEmail: 'parent@example.com',
            secondaryEmail: 'child@example.com'
        });
    });
});

describe('loadProfileAccessCodesPage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('uses the bounded access-code page helper with cursor and page size', async () => {
        const cursor = { id: 'cursor' };
        dbMocks.getUserAccessCodesPage.mockResolvedValue({
            codes: [{ id: 'code-1', code: 'ACTIVE123' }],
            nextCursor: null
        });

        await expect(loadProfileAccessCodesPage('user-1', { cursor, pageSize: 3 })).resolves.toEqual({
            codes: [{ id: 'code-1', code: 'ACTIVE123' }],
            nextCursor: null
        });

        expect(dbMocks.getUserAccessCodesPage).toHaveBeenCalledWith('user-1', { cursor, pageSize: 3 });
    });

    it('falls back to a safe empty result when the access-code page helper returns no page payload', async () => {
        dbMocks.getUserAccessCodesPage.mockResolvedValue(undefined);

        await expect(loadProfileAccessCodesPage('user-1')).resolves.toEqual({
            codes: [],
            nextCursor: null
        });
    });
});

describe('hydrateParentAccessUser', () => {
    const user = { uid: 'parent-1', roles: [], email: '', displayName: '' };
    const link = { teamId: 'team-1', playerId: 'player-1' };
    const key = 'team-1::player-1';
    const canonical = { parentTeamIds: ['team-1'], parentPlayerKeys: [key] };
    const snapshot = (data: Record<string, unknown> | null) => ({
        exists: () => data !== null,
        data: () => data
    });

    beforeEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        dbMocks.getParentTeams.mockImplementation(async (_uid, { parentOf }) =>
            parentOf.map(({ teamId }: { teamId: string }) => ({ id: teamId })));
        profileReads.mockReset().mockImplementation(async (uid) => snapshot(await dbMocks.getUserProfile(uid)));
        teamReads.mockReset().mockImplementation(async (teamId) => {
            const [team] = await dbMocks.getParentTeams(user.uid, { parentOf: [{ teamId }] });
            return snapshot(team ?? null);
        });
        playerReads.mockReset().mockResolvedValue(snapshot({ parents: [{ userId: user.uid }] }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    describe('native verification when the Firestore SDK is unavailable', () => {
        const teamPath = 'teams/team-1';
        const playerPath = teamPath + '/players/player-1';
        const document = (path: string, fields: Record<string, unknown>) => ({
            ok: true, status: 200,
            json: async () => ({ name: 'projects/demo-project/databases/(default)/documents/' + path, fields })
        });
        const denied = { ok: false, status: 403, json: async () => ({ error: { status: 'PERMISSION_DENIED' } }) };
        const responses = new Map<string, unknown>();

        beforeEach(() => {
            vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
            vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
            for (const read of [profileReads, teamReads, playerReads]) read.mockRejectedValue(new Error('SDK offline'));
            responses.clear();
            responses.set('users/parent-1', document('users/parent-1', {
                parentTeamIds: { arrayValue: { values: [{ stringValue: link.teamId }] } },
                parentPlayerKeys: { arrayValue: { values: [{ stringValue: key }] } }
            }));
            responses.set(teamPath, document(teamPath, { name: { stringValue: 'Bears' } }));
            responses.set(playerPath, document(playerPath, { name: { stringValue: 'Pat' } }));
            vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
                expect(init.headers).toMatchObject({ Authorization: 'Bearer native-token' });
                return responses.get(url.split('/documents/')[1]);
            }));
        });

        afterEach(() => { vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false); });

        it('verifies the profile, team and player over authenticated HTTP', async () => {
            await expect(hydrateParentAccessUser(user)).resolves.toMatchObject({
                parentOf: [{ ...link, teamName: 'Bears', playerName: 'Pat' }]
            });
            expect(fetch).toHaveBeenCalledTimes(3);
            expect(playerReads).toHaveBeenCalledWith(playerPath);
        });

        it('loads server-authorized native fees without attempting roster verification', async () => {
            responses.set(playerPath, denied);
            capacitorHttpMocks.post.mockResolvedValueOnce({
                status: 200, data: { result: { items: [{ teamId: link.teamId, recipientId: 'fee-1' }] } }
            });
            await expect(loadParentFeesForApp(user)).resolves.toMatchObject([{ recipientId: 'fee-1' }]);
            expect(fetch).not.toHaveBeenCalled();
            expect(playerReads).not.toHaveBeenCalled();
            expect(capacitorHttpMocks.post).toHaveBeenCalledWith(expect.objectContaining({
                url: expect.stringContaining('/listParentTeamFeeRecipients')
            }));
        });

        it('keeps only the verified sibling when REST denies a revoked snapshot link', async () => {
            responses.set(teamPath + '/players/revoked', denied);
            const result = await hydrateParentAccessUser({ ...user, parentOf: [{ ...link, playerId: 'revoked' }] });
            expect(result?.parentOf).toEqual([{ ...link, teamName: 'Bears', playerName: 'Pat' }]);
        });

        it('does not treat an unrelated HTTP 403 as proof of revocation', async () => {
            responses.set(teamPath + '/players/unknown', { ok: false, status: 403, json: async () => ({}) });
            await expect(hydrateParentAccessUser({ ...user, parentOf: [{ ...link, playerId: 'unknown' }] })).rejects.toThrow(/retry/i);
        });

        it('does not restore a snapshot-only child from a readable public document', async () => {
            const path = teamPath + '/players/public';
            responses.set(path, document(path, { active: { booleanValue: true } }));
            const result = await hydrateParentAccessUser({ ...user, parentOf: [{ ...link, playerId: 'public' }] });
            expect(result?.parentOf).toEqual([{ ...link, teamName: 'Bears', playerName: 'Pat' }]);
        });

        it.each([denied, document('teams/other/players/player-1', { active: { booleanValue: true } })])(
            'rejects denied or mismatched evidence for a profile-backed child (%#)', async (response) => {
                responses.set(playerPath, response);
                await expect(hydrateParentAccessUser(user)).rejects.toThrow(/retry/i);
                expect(playerReads).toHaveBeenCalledTimes(2);
                expect(capacitorHttpMocks.post).not.toHaveBeenCalled();
            }
        );
    });

    it.each([{ fromCache: true }, { hasPendingWrites: true }])('rejects unconfirmed profile access %o', async (metadata) => {
        dbMocks.getUserProfile.mockResolvedValue(canonical);
        profileReads.mockResolvedValue({ ...snapshot(canonical), metadata });
        vi.mocked(getNativeAuthIdToken).mockRejectedValue(new Error('offline'));
        await expect(hydrateParentAccessUser(user)).rejects.toThrow(/retry/i);
        expect(profileReads).toHaveBeenCalledTimes(2);
        expect(playerReads).not.toHaveBeenCalled();
    });

    it('rejects a cached team even if a linked player is active', async () => {
        dbMocks.getUserProfile.mockResolvedValue(canonical);
        teamReads.mockResolvedValue({ ...snapshot({ active: true }), metadata: { fromCache: true } });
        await expect(hydrateParentAccessUser(user)).rejects.toThrow(/retry/i);
        expect(teamReads).toHaveBeenCalledTimes(2);
        expect(playerReads).not.toHaveBeenCalled();
    });

    it('merges a profile parent link created after sign-in into the auth user (#5246)', async () => {
        dbMocks.getUserProfile.mockResolvedValue({
            parentOf: [{ teamId: 'team-2', teamName: 'Hawks', playerId: 'player-2', playerName: 'Will Player' }],
            parentTeamIds: ['team-2'],
            parentPlayerKeys: ['team-2::player-2']
        });

        const hydrated = await hydrateParentAccessUser({
            uid: 'parent-1',
            parentOf: [{ teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Madison Player' }],
            parentTeamIds: ['team-1'],
            parentPlayerKeys: ['team-1::player-1']
        } as any);

        expect(dbMocks.getUserProfile).toHaveBeenCalledWith('parent-1');
        expect(hydrated?.parentOf).toEqual([
            { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Madison Player' },
            { teamId: 'team-2', teamName: 'Hawks', playerId: 'player-2', playerName: 'Will Player' }
        ]);
        expect(hydrated?.parentTeamIds).toEqual(['team-1', 'team-2']);
        expect(hydrated?.parentPlayerKeys).toEqual(['team-1::player-1', 'team-2::player-2']);
    });

    it('drops a revoked snapshot link while retaining another live child on the same team (#5252)', async () => {
        dbMocks.getUserProfile.mockResolvedValue({
            parentOf: [{ teamId: 'team-1', playerId: 'player-2', playerName: 'Still Linked' }],
            parentTeamIds: ['team-1'],
            parentPlayerKeys: ['team-1::player-2']
        });
        playerReads.mockResolvedValueOnce(snapshot({ parents: [{ userId: 'other-parent' }] }));

        const hydrated = await hydrateParentAccessUser({
            uid: 'parent-1',
            parentOf: [
                { teamId: 'team-1', playerId: 'player-1', playerName: 'Revoked' },
                { teamId: 'team-1', playerId: 'player-2', playerName: 'Still Linked' }
            ],
            parentTeamIds: ['team-1'],
            parentPlayerKeys: ['team-1::player-1', 'team-1::player-2']
        } as any);

        expect(playerReads).toHaveBeenCalledWith('teams/team-1/players/player-1');
        expect(playerReads).toHaveBeenCalledWith('teams/team-1/players/player-2');
        expect(hydrated?.parentOf).toEqual([
            { teamId: 'team-1', playerId: 'player-2', playerName: 'Still Linked' }
        ]);
        expect(hydrated?.parentPlayerKeys).toEqual(['team-1::player-2']);
        expect(hydrated?.parentTeamIds).toEqual(['team-1']);
    });

    it.each(['permission-denied', 'firestore/permission-denied'])('keeps the private sibling when a revoked player read returns %s', async (code) => {
        const sibling = { teamId: link.teamId, playerId: 'player-2' };
        const current = { parentOf: [sibling], parentTeamIds: [link.teamId], parentPlayerKeys: ['team-1::player-2'] };
        dbMocks.getUserProfile.mockResolvedValue(current);
        playerReads.mockImplementation(async (path: string) => {
            if (path.endsWith('/player-1')) throw Object.assign(new Error('Access denied'), { code });
            return snapshot({ active: true });
        });

        const result = await hydrateParentAccessUser({
            ...user, parentOf: [link, sibling], parentPlayerKeys: [key, 'team-1::player-2']
        });

        expect(result).toMatchObject(current);
        expect(profileReads).toHaveBeenCalledTimes(1);
        expect(playerReads).toHaveBeenCalledTimes(2);
    });

    it('lets Household invite the canonical sibling but not the denied legacy link', async () => {
        const sibling = { teamId: link.teamId, playerId: 'player-2' };
        dbMocks.getUserProfile.mockResolvedValue({
            parentOf: [link, sibling],
            parentTeamIds: [link.teamId],
            parentPlayerKeys: ['team-1::player-2']
        });
        teamReads.mockResolvedValue(snapshot({ name: 'Bears', isPublic: true }));
        playerReads.mockImplementation(async (path: string) => {
            if (path.endsWith('/player-1')) throw Object.assign(new Error('Access denied'), { code: 'permission-denied' });
            return snapshot({ name: 'Sam', active: true });
        });
        addPendingFamilyMember.mockResolvedValue({ code: 'HOUSE123' });

        const model = await loadParentHouseholdInviteModel(user);
        expect(model.linkedPlayers).toMatchObject([{ ...sibling, playerName: 'Sam' }]);
        expect(profileReads).toHaveBeenCalledTimes(1);

        const invite = { email: 'caregiver@example.com', relation: 'Caregiver' };
        await expect(createParentHouseholdMemberInvite(user, { ...invite, playerKey: key }))
            .rejects.toThrow('Choose a linked player to share.');
        expect(addPendingFamilyMember).not.toHaveBeenCalled();
        await expect(createParentHouseholdMemberInvite(user, { ...invite, playerKey: 'team-1::player-2' }))
            .resolves.toMatchObject({ code: 'HOUSE123' });
        expect(addPendingFamilyMember).toHaveBeenCalledExactlyOnceWith(
            user.uid, expect.objectContaining(sibling), { existingMembers: [] }
        );
    });

    it.each([
        { profileBacked: true, code: 'permission-denied' },
        { profileBacked: false, code: 'unavailable' }
    ])('retries an unconfirmed player read: %o', async ({ profileBacked, code }) => {
        dbMocks.getUserProfile.mockResolvedValue(profileBacked ? canonical : { parentOf: [] });
        playerReads.mockRejectedValueOnce({ code });
        expect((await hydrateParentAccessUser({ ...user, parentOf: [link] }))?.parentOf).toEqual([link]);
        expect(profileReads).toHaveBeenCalledTimes(2);
        expect(playerReads).toHaveBeenCalledTimes(2);
    });

    it('hydrates a team + key without parentOf from the exact active document', async () => {
        dbMocks.getUserProfile.mockResolvedValue(canonical);
        dbMocks.getParentTeams.mockResolvedValue([{ id: 'team-1', name: 'Rockets' }]);
        playerReads.mockResolvedValue(snapshot({ name: 'Player A', number: 0 }));
        expect((await hydrateParentAccessUser(user))?.parentOf).toEqual([
            { ...link, teamName: 'Rockets', playerName: 'Player A', playerNumber: '0' }
        ]);
        expect(playerReads).toHaveBeenCalledTimes(1);
    });

    it('keeps a valid legacy parentOf, but does not trust a stale snapshot on an empty profile', async () => {
        playerReads.mockResolvedValue(snapshot({ name: 'Player A' }));
        dbMocks.getUserProfile.mockResolvedValue({ parentOf: [link] });
        expect((await hydrateParentAccessUser(user))?.parentOf).toMatchObject([link]);
        dbMocks.getUserProfile.mockResolvedValue({});
        expect((await hydrateParentAccessUser({ ...user, parentOf: [link] }))?.parentOf).toEqual([]);
    });

    it('preserves distinct team-only and player-only rights without inventing a child', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ parentPlayerKeys: [key], parentTeamIds: ['team-2'] });
        const result = await hydrateParentAccessUser({ ...user, parentOf: [link] });
        expect(result).toMatchObject({ parentPlayerKeys: [key], parentTeamIds: ['team-2'], parentOf: [] });
        expect(playerReads).not.toHaveBeenCalled();
    });

    it('drops confirmed missing teams before looking up players', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ ...canonical, parentOf: [link] });
        dbMocks.getParentTeams.mockResolvedValue([]);
        expect(await hydrateParentAccessUser(user)).toMatchObject({ parentOf: [], parentTeamIds: [], parentPlayerKeys: [] });
        expect(playerReads).not.toHaveBeenCalled();
    });

    it('rejects unverified path segments before reading a roster or team', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ parentOf: [{ ...link, playerId: 'id/sub/other' }] });
        await expect(hydrateParentAccessUser(user)).rejects.toThrow(/retry/i);
        expect(dbMocks.getParentTeams).not.toHaveBeenCalled();
        expect(playerReads).not.toHaveBeenCalled();
    });

    it('does not resolve an unreadable team as absence', async () => {
        dbMocks.getUserProfile.mockResolvedValue(canonical);
        dbMocks.getParentTeams.mockRejectedValue(new Error('permission denied'));
        await expect(hydrateParentAccessUser(user)).rejects.toMatchObject({ name: 'AppServiceError', type: 'unknown' });
        expect(dbMocks.getParentTeams).toHaveBeenCalledTimes(2);
        expect(playerReads).not.toHaveBeenCalled();
    });

    it('drops confirmed missing players without retrying', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ ...canonical, parentOf: [link] });
        playerReads.mockResolvedValue(snapshot(null));
        expect(await hydrateParentAccessUser(user)).toMatchObject({ parentOf: [], parentTeamIds: [], parentPlayerKeys: [] });
        expect(playerReads).toHaveBeenCalledTimes(1);
    });

    it('retains only the canonical player right for an inactive child', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ ...canonical, parentOf: [link] });
        playerReads.mockResolvedValue(snapshot({ active: false, parents: [{ userId: user.uid }] }));
        expect(await hydrateParentAccessUser(user)).toMatchObject({ parentOf: [], parentTeamIds: [], parentPlayerKeys: [key] });
        dbMocks.getUserProfile.mockResolvedValue({ parentOf: [] });
        expect(await hydrateParentAccessUser({ ...user, parentOf: [link] })).toMatchObject({ parentOf: [], parentTeamIds: [] });
    });

    it('retries the complete load and respects intervening revocation after a transient failure', async () => {
        dbMocks.getUserProfile.mockResolvedValueOnce(canonical).mockResolvedValue({ parentOf: [] });
        playerReads.mockRejectedValueOnce(new Error('offline'));
        expect(await hydrateParentAccessUser(user)).toMatchObject({ parentOf: [], parentTeamIds: [] });
        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(2);
        expect(playerReads).toHaveBeenCalledTimes(1);
    });

    it('recovers the complete link after the first team read fails', async () => {
        dbMocks.getUserProfile.mockResolvedValue(canonical);
        dbMocks.getParentTeams.mockRejectedValueOnce(new Error('offline'));
        expect((await hydrateParentAccessUser(user))?.parentOf).toMatchObject([link]);
        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(2);
    });

    it('rejects a repeated partial result even if another child is known, then expands without force', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ ...canonical, parentPlayerKeys: [key, 'team-1::player-2'] });
        playerReads.mockImplementation(async (path: string) => {
            if (path.endsWith('/player-2')) throw new Error('unavailable');
            return snapshot({ name: 'A' });
        });
        await expect(hydrateParentAccessUser(user)).rejects.toThrow(/retry/i);
        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(2);
        playerReads.mockResolvedValue(snapshot({ name: 'B' }));
        expect((await hydrateParentAccessUser(user))?.parentOf).toHaveLength(2);
    });

    it('distinguishes an unreadable snapshot from a verified revocation or confirmed absence', async () => {
        dbMocks.getUserProfile.mockResolvedValue({ parentOf: [], parentTeamIds: [], parentPlayerKeys: [] });
        playerReads.mockRejectedValue(new Error('permission denied'));
        await expect(hydrateParentAccessUser({ ...user, parentOf: [link] })).rejects.toThrow(/retry/i);
        expect(playerReads).toHaveBeenCalledTimes(2);
    });

    it('rejects cached evidence instead of treating it as live absence', async () => {
        dbMocks.getUserProfile.mockResolvedValue(canonical);
        playerReads.mockResolvedValue({ ...snapshot(null), metadata: { fromCache: true } });
        await expect(hydrateParentAccessUser(user)).rejects.toThrow(/retry/i);
    });

    it('does not return stale sign-in claims after repeated profile failures', async () => {
        dbMocks.getUserProfile.mockRejectedValue(new Error('profile read failed'));
        vi.mocked(getNativeAuthIdToken).mockResolvedValue('native-token');
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
        await expect(hydrateParentAccessUser({ ...user, parentOf: [link] })).rejects.toThrow(/retry/i);
        expect(dbMocks.getUserProfile).toHaveBeenCalledTimes(2);
    });

    it('returns null users unchanged without reading a profile', async () => {
        await expect(hydrateParentAccessUser(null)).resolves.toBeNull();
        expect(dbMocks.getUserProfile).not.toHaveBeenCalled();
    });
});
