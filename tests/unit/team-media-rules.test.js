import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const privilegedTeamMediaGrantFields = ['teamMediaUploadTeamIds', 'mediaUploadTeamIds'];
const projectId = process.env.FIRESTORE_EMULATOR_PROJECT_ID || `allplays-team-media-rules-${Date.now()}`;

function teamMediaUploadCreateRule() {
    const start = rules.indexOf('function isTeamMediaUploadCreate(teamId, data) {');
    const end = rules.indexOf('function isTeamMediaUploadCounterUpdate(teamId) {', start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    return rules.slice(start, end);
}

function canReadTeamDocumentRule() {
    const start = rules.indexOf('function canReadTeamDocument(teamId, data) {');
    const end = rules.indexOf('function isTeamOwnerOrGlobalAdmin(teamId) {', start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    return rules.slice(start, end);
}

function canReadManagedTeamDocumentRule() {
    const start = rules.indexOf('function canReadManagedTeamDocument(data) {');
    const end = rules.indexOf('function canListManagedTeamDocument(data) {', start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    return rules.slice(start, end);
}

function canListManagedTeamDocumentRule() {
    const start = rules.indexOf('function canListManagedTeamDocument(data) {');
    const end = rules.indexOf('function canReadTeamDocument(teamId, data) {', start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    return rules.slice(start, end);
}

function ownerProfileCreateWouldBeAllowed(data) {
    return data.isAdmin !== true &&
        data.isPlatformAdmin !== true &&
        !['parentOf', 'parentTeamIds', 'parentPlayerKeys', 'playerKeys'].some((field) => Object.hasOwn(data, field)) &&
        !privilegedTeamMediaGrantFields.some((field) => Object.hasOwn(data, field));
}

function ownerProfileUpdateWouldBeAllowed(before, after) {
    const affectedKeys = new Set([
        ...Object.keys(before).filter((key) => before[key] !== after[key]),
        ...Object.keys(after).filter((key) => before[key] !== after[key])
    ]);

    return !affectedKeys.has('isAdmin') &&
        !affectedKeys.has('isPlatformAdmin') &&
        !['parentOf', 'parentTeamIds', 'parentPlayerKeys', 'playerKeys'].some((field) => affectedKeys.has(field)) &&
        !privilegedTeamMediaGrantFields.some((field) => affectedKeys.has(field));
}

function hasTeamMediaUploadGrant(profile, teamId) {
    return (profile.teamMediaUploadTeamIds ?? []).includes(teamId) ||
        (profile.mediaUploadTeamIds ?? []).includes(teamId);
}

describe('team media Firestore rules', () => {
    it('defines team media folders and items under teams', () => {
        expect(rules).toContain('match /mediaFolders/{folderId}');
        expect(rules).toContain('match /mediaItems/{itemId}');
    });

    it('blocks owners from self-writing team media upload grant fields on profiles', () => {
        expect(rules).toContain("function teamMediaUploadGrantFields() {");
        expect(rules).toContain("return ['teamMediaUploadTeamIds', 'mediaUploadTeamIds'];");
        expect(rules).toContain('!data.keys().hasAny(teamMediaUploadGrantFields())');
        expect(rules).toContain('let data = request.resource.data;\n      let keys = data.diff(resource.data).affectedKeys();');
        expect(rules).toContain('!keys.hasAny(teamMediaUploadGrantFields())');
        expect(rules).toContain("data.get('isPlatformAdmin', false) != true");
        expect(rules).toContain("keys.hasAny(['isAdmin', 'isPlatformAdmin'])");

        expect(ownerProfileCreateWouldBeAllowed({ displayName: 'Parent User' })).toBe(true);
        expect(ownerProfileCreateWouldBeAllowed({ displayName: 'Parent User', isPlatformAdmin: true })).toBe(false);
        expect(ownerProfileCreateWouldBeAllowed({ displayName: 'Parent User', teamMediaUploadTeamIds: ['team-a'] })).toBe(false);
        expect(ownerProfileCreateWouldBeAllowed({ displayName: 'Parent User', mediaUploadTeamIds: ['team-a'] })).toBe(false);
        expect(ownerProfileUpdateWouldBeAllowed({ displayName: 'Old' }, { displayName: 'New' })).toBe(true);
        expect(ownerProfileUpdateWouldBeAllowed({ displayName: 'Old' }, { displayName: 'Old', isPlatformAdmin: true })).toBe(false);
        expect(ownerProfileUpdateWouldBeAllowed({ displayName: 'Old' }, { displayName: 'Old', teamMediaUploadTeamIds: ['team-a'] })).toBe(false);
        expect(ownerProfileUpdateWouldBeAllowed({ displayName: 'Old' }, { displayName: 'Old', mediaUploadTeamIds: ['team-a'] })).toBe(false);
        expect(ownerProfileUpdateWouldBeAllowed({ displayName: 'Old', teamMediaUploadTeamIds: ['team-a'] }, { displayName: 'Old' })).toBe(false);
    });

    it('denies selected team media managers canonical team documents without changing media controls', () => {
        const readRule = canReadTeamDocumentRule();
        const managedReadRule = canReadManagedTeamDocumentRule();
        const listRule = canListManagedTeamDocumentRule();

        expect(rules).not.toContain('function canReadTeamMediaManagerTeamDocument(data) {');
        expect(readRule).not.toContain('canReadTeamMediaManagerTeamDocument(data)');
        expect(readRule).not.toContain('canReadScopedTeamHelperDocument(data)');
        expect(managedReadRule).toContain('hasTeamOwnerOrAdminAccess(data)');
        expect(listRule).not.toContain('currentAuthEmailMatchesTeamOwner(data)');
        expect(rules).toContain("team.get('ownerId', '') == ''");
        expect(rules).toContain("ownerEmail.lower() == ownerEmailLower.lower()");
        expect(rules).toContain("ownerEmail.lower() == request.auth.token.email.lower()");
        expect(rules).toContain("ownerEmailLower.lower() == request.auth.token.email.lower()");
        expect(rules).toContain('allow get: if canReadTeamDocument(teamId, resource.data);');
        expect(rules).toContain('canListManagedTeamDocument(resource.data);');

        expect(readRule).toContain('canReadManagedTeamDocument(data)');
        expect(readRule).toContain('isParentForTeam(teamId)');
    });

    it('models denied self-grants as unable to unlock team media creates', () => {
        const nonMemberProfile = { uid: 'non-member' };
        const selfGrantedProfile = { uid: 'non-member', teamMediaUploadTeamIds: ['team-a'], mediaUploadTeamIds: ['team-a'] };

        expect(ownerProfileUpdateWouldBeAllowed(nonMemberProfile, selfGrantedProfile)).toBe(false);
        expect(hasTeamMediaUploadGrant(nonMemberProfile, 'team-a')).toBe(false);
        expect(hasTeamMediaUploadGrant({ uid: 'contributor', teamMediaUploadTeamIds: ['team-a'] }, 'team-a')).toBe(true);
        expect(hasTeamMediaUploadGrant({ uid: 'legacy-contributor', mediaUploadTeamIds: ['team-a'] }, 'team-a')).toBe(true);
    });

    it('limits reads to visible albums while preserving approved member uploads', () => {
        const mediaRulesStart = rules.indexOf('match /mediaFolders/{folderId}');
        const mediaRulesEnd = rules.indexOf('// Chat messages subcollection', mediaRulesStart);
        const mediaRules = rules.slice(mediaRulesStart, mediaRulesEnd);
        const uploadCreateRule = teamMediaUploadCreateRule();

        expect(mediaRules).toContain('allow read: if canReadTeamMediaFolder(teamId, resource.data);');
        expect(mediaRules).toContain('allow create, delete: if canManageTeamMedia(teamId);');
        expect(mediaRules).toContain('allow update: if canManageTeamMedia(teamId) || isTeamMediaUploadCounterUpdate(teamId);');
        expect(mediaRules).toContain('allow read: if canReadTeamMediaItem(teamId, resource.data);');
        expect(mediaRules).toContain('allow create: if canManageTeamMedia(teamId) || isTeamMediaUploadCreate(teamId, request.resource.data);');
        expect(mediaRules).toContain('allow update: if canManageTeamMedia(teamId) || isOwnTeamMediaUploadSoftDelete(teamId) || isTeamMediaTitleUpdate(teamId);');
        expect(rules).toContain('function canManageTeamMedia(teamId) {');
        expect(rules).toContain("teamPermission(teamId, 'teamMediaManagement').get('mode', '') == 'selected'");
        expect(rules).toContain("request.auth.uid in teamPermission(teamId, 'teamMediaManagement').get('memberIds', [])");
        expect(rules).toContain("teamId in get(userPath).data.get('teamMediaUploadTeamIds', [])");
        expect(rules).toContain("teamId in get(userPath).data.get('mediaUploadTeamIds', [])");
        expect(rules).toContain('function isTeamMediaUploadCounterUpdate(teamId) {');
        expect(rules).toContain("request.resource.data.diff(resource.data).affectedKeys().hasOnly(['nextMediaOrder', 'updatedAt'])");
        expect(rules).toContain("resource.data.get('nextMediaOrder', 0) is int");
        expect(rules).toContain("request.resource.data.get('nextMediaOrder', 0) is int");
        expect(rules).toContain('orderIncrease >= 1');
        expect(rules).toContain('orderIncrease <= 20');
        expect(uploadCreateRule).toContain('return hasTeamMediaUploadGrant(teamId) &&');
        expect(uploadCreateRule).toContain('canUploadTeamMediaFolder(teamId, data.folderId)');
        expect(uploadCreateRule).toContain("data.type in ['photo', 'file']");
        expect(uploadCreateRule).toContain('isAllowedTeamMediaUploadType(data.mimeType)');
        expect(mediaRules).toContain('allow delete: if canManageTeamMedia(teamId);');
    });

    it('allows delegated storage-backed uploads without persisted download URLs', () => {
        const uploadCreateRule = teamMediaUploadCreateRule();

        expect(uploadCreateRule).toContain("'folderId', 'title', 'type', 'storagePath', 'uploadedBy'");
        expect(uploadCreateRule).toContain("'folderId', 'title', 'fileName', 'type', 'storagePath', 'uploadedBy'");
        expect(uploadCreateRule).toContain("data.storagePath.matches('team-media/' + teamId + '/' + data.folderId + '/' + request.auth.uid + '/.*')");
        expect(uploadCreateRule).not.toContain("'folderId', 'title', 'type', 'url', 'storagePath', 'uploadedBy'");
        expect(uploadCreateRule).not.toContain("'folderId', 'title', 'fileName', 'type', 'url', 'storagePath', 'uploadedBy'");
        expect(uploadCreateRule).not.toContain('data.url is string');
    });

    describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('delegated counter rules engine coverage', () => {
        let testEnv;

        beforeAll(async () => {
            testEnv = await initializeTestEnvironment({ projectId, firestore: { rules } });
        }, 30000);

        beforeEach(async () => {
            await testEnv.clearFirestore();
            await testEnv.withSecurityRulesDisabled(async (context) => {
                const firestore = context.firestore();
                await setDoc(doc(firestore, 'teams', 'team-1'), {
                    ownerId: 'owner-1',
                    adminEmails: []
                });
                await setDoc(doc(firestore, 'users', 'uploader-1'), {
                    teamMediaUploadTeamIds: ['team-1']
                });
                await setDoc(doc(firestore, 'users', 'unapproved-1'), {});
                await setDoc(doc(firestore, 'teams', 'team-1', 'mediaFolders', 'visible-folder'), {
                    name: 'Team album',
                    visibility: 'team',
                    nextMediaOrder: 10
                });
                await setDoc(doc(firestore, 'teams', 'team-1', 'mediaFolders', 'private-folder'), {
                    name: 'Private album',
                    visibility: 'private',
                    nextMediaOrder: 10
                });
            });
        }, 30000);

        afterAll(async () => {
            await testEnv?.cleanup();
        }, 30000);

        it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
            'allows a delegated integer counter increase of %i',
            async (increase) => {
                const firestore = testEnv.authenticatedContext('uploader-1').firestore();
                await assertSucceeds(updateDoc(
                    doc(firestore, 'teams', 'team-1', 'mediaFolders', 'visible-folder'),
                    { nextMediaOrder: 10 + increase, updatedAt: serverTimestamp() }
                ));
            }
        );

        it.each([0, -1, 1.5, 20.5, 21])(
            'rejects a delegated counter increase of %s',
            async (increase) => {
                const firestore = testEnv.authenticatedContext('uploader-1').firestore();
                await assertFails(updateDoc(
                    doc(firestore, 'teams', 'team-1', 'mediaFolders', 'visible-folder'),
                    { nextMediaOrder: 10 + increase, updatedAt: serverTimestamp() }
                ));
            }
        );

        it('rejects delegated reservations for private folders', async () => {
            const firestore = testEnv.authenticatedContext('uploader-1').firestore();
            await assertFails(updateDoc(
                doc(firestore, 'teams', 'team-1', 'mediaFolders', 'private-folder'),
                { nextMediaOrder: 11, updatedAt: serverTimestamp() }
            ));
        });

        it('rejects delegated reservations that update unrelated fields', async () => {
            const firestore = testEnv.authenticatedContext('uploader-1').firestore();
            await assertFails(updateDoc(
                doc(firestore, 'teams', 'team-1', 'mediaFolders', 'visible-folder'),
                { name: 'Changed', nextMediaOrder: 11, updatedAt: serverTimestamp() }
            ));
        });

        it('rejects counter reservations from users without an upload grant', async () => {
            const firestore = testEnv.authenticatedContext('unapproved-1').firestore();
            await assertFails(updateDoc(
                doc(firestore, 'teams', 'team-1', 'mediaFolders', 'visible-folder'),
                { nextMediaOrder: 11, updatedAt: serverTimestamp() }
            ));
        });
    });
});
