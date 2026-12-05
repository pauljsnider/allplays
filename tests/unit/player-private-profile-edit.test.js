import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { splitProtectedRosterProfileValues } from '../../js/roster-profile-fields.js';

function readPlayerPage() {
    return readFileSync(new URL('../../player.html', import.meta.url), 'utf8');
}

function readDbSource() {
    return readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
}

function readEditRosterPage() {
    return readFileSync(new URL('../../edit-roster.html', import.meta.url), 'utf8');
}

function readFunctionsSource() {
    return readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
}

function readParentInviteRedemptionSource() {
    return readFileSync(new URL('../../functions/parent-invite-redemption-core.cjs', import.meta.url), 'utf8');
}

function extractExportBlock(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    expect(start, `Expected export marker to exist: ${startMarker}`).toBeGreaterThanOrEqual(0);

    const end = source.indexOf(endMarker, start + startMarker.length);
    expect(end, `Expected export marker to exist: ${endMarker}`).toBeGreaterThanOrEqual(0);

    return source.slice(start, end);
}

function extractFunction(source, signature) {
    const start = source.indexOf(signature);
    expect(start, `Expected function signature to exist: ${signature}`).toBeGreaterThanOrEqual(0);

    const parenStart = source.indexOf('(', start);
    expect(parenStart, `Expected opening paren for: ${signature}`).toBeGreaterThanOrEqual(0);

    let parenDepth = 1;
    let parenEnd = -1;
    for (let i = parenStart + 1; i < source.length; i += 1) {
        const ch = source[i];
        if (ch === '(') parenDepth += 1;
        if (ch === ')') parenDepth -= 1;
        if (parenDepth === 0) {
            parenEnd = i;
            break;
        }
    }

    expect(parenEnd, `Expected closing paren for: ${signature}`).toBeGreaterThanOrEqual(0);

    const braceStart = source.indexOf('{', parenEnd);
    expect(braceStart, `Expected opening brace for: ${signature}`).toBeGreaterThanOrEqual(0);

    let depth = 1;
    for (let i = braceStart + 1; i < source.length; i += 1) {
        const ch = source[i];
        if (ch === '{') depth += 1;
        if (ch === '}') depth -= 1;
        if (depth === 0) {
            return source.slice(start, i + 1);
        }
    }

    throw new Error(`Could not extract function for signature: ${signature}`);
}

function buildPlayerProfileUpdatePayload(overrides = {}) {
    const source = readPlayerPage();
    const fnSource = extractFunction(source, 'function buildPlayerProfileUpdatePayload(');
    const factory = new Function(`${fnSource}; return buildPlayerProfileUpdatePayload;`);
    const buildPayload = factory();

    return buildPayload({
        emergencyContactName: '',
        emergencyContactPhone: '',
        medicalInfo: '',
        privateProfileLoadFailed: false,
        privateFieldsDirty: {
            emergencyContact: false,
            medicalInfo: false
        },
        ...overrides
    });
}

function buildDbProfileUpdateHelpers() {
    const source = readDbSource();
    const assertFnSource = extractFunction(source, 'function assertNoSensitivePlayerFields(');
    const publicFnSource = extractFunction(source, 'export async function updatePlayerProfile(')
        .replace('export async function updatePlayerProfile', 'async function updatePlayerProfile');
    const privateFnSource = extractFunction(source, 'export async function updatePlayerPrivateProfile(')
        .replace('export async function updatePlayerPrivateProfile', 'async function updatePlayerPrivateProfile');

    const factory = new Function('deps', `
        const { Timestamp, updateDoc, doc, db, setDoc, writeBatch, deleteField } = deps;
        ${assertFnSource}
        ${publicFnSource}
        ${privateFnSource}
        return { updatePlayerProfile, updatePlayerPrivateProfile };
    `);

    const deps = {
        Timestamp: {
            now: vi.fn(() => 'ts-now')
        },
        updateDoc: vi.fn(() => Promise.resolve()),
        setDoc: vi.fn(() => Promise.resolve()),
        doc: vi.fn((database, path, maybeId) => maybeId ? `${path}/${maybeId}` : path),
        db: {},
        deleteField: vi.fn(() => 'delete-field'),
        writeBatch: vi.fn(() => ({
            update: vi.fn((...args) => deps.updateDoc(...args)),
            set: vi.fn((...args) => deps.setDoc(...args)),
            commit: vi.fn(() => Promise.resolve())
        }))
    };

    return {
        deps,
        ...factory(deps)
    };
}

function buildPrivateParentMergeHelpers() {
    const source = readDbSource();
    const hasContactsSource = extractFunction(source, 'function playerHasRosterContactFields(');
    const hasParentUserIdsSource = extractFunction(source, 'function playerHasRosterParentUserIds(');
    const mergeSource = extractFunction(source, 'async function mergePlayerPrivateProfileParents(')
        .replace('async function mergePlayerPrivateProfileParents', 'async function mergePlayerPrivateProfileParents');

    const factory = new Function('deps', `
        const { getPlayerPrivateProfile } = deps;
        ${hasContactsSource}
        ${hasParentUserIdsSource}
        ${mergeSource}
        return { playerHasRosterContactFields, mergePlayerPrivateProfileParents };
    `);

    const deps = {
        getPlayerPrivateProfile: vi.fn()
    };

    return {
        deps,
        ...factory(deps)
    };
}

describe('player private-profile edit payload', () => {
    it('omits untouched private fields when a photo-only save follows a private-profile load failure', () => {
        const payload = buildPlayerProfileUpdatePayload({
            privateProfileLoadFailed: true,
            photoUrl: 'https://img.example/player.jpg'
        });

        expect(payload).toEqual({
            photoUrl: 'https://img.example/player.jpg'
        });
        expect(payload).not.toHaveProperty('emergencyContact');
        expect(payload).not.toHaveProperty('medicalInfo');
    });

    it('includes private fields during normal profile saves when the private-profile load succeeded', () => {
        const payload = buildPlayerProfileUpdatePayload({
            emergencyContactName: 'Pat Parent',
            emergencyContactPhone: '555-0100',
            medicalInfo: 'Asthma inhaler'
        });

        expect(payload).toEqual({
            emergencyContact: {
                name: 'Pat Parent',
                phone: '555-0100'
            },
            medicalInfo: 'Asthma inhaler'
        });
    });

    it('includes only explicitly edited private fields after a private-profile load failure', () => {
        const payload = buildPlayerProfileUpdatePayload({
            emergencyContactName: 'New Contact',
            emergencyContactPhone: '555-0111',
            privateProfileLoadFailed: true,
            privateFieldsDirty: {
                emergencyContact: true,
                medicalInfo: false
            }
        });

        expect(payload).toEqual({
            emergencyContact: {
                name: 'New Contact',
                phone: '555-0111'
            }
        });
        expect(payload).not.toHaveProperty('medicalInfo');
    });
});

describe('player profile private doc writes', () => {
    it('migrates legacy protected profile keys before the edit form saves the public player', () => {
        expect(splitProtectedRosterProfileValues({
            preferredName: 'Rocket',
            birthDate: '2014-02-03',
            address: { city: 'Kansas City' },
            customFields: { grade: '6', favoriteColor: 'blue' }
        })).toEqual({
            publicProfile: {
                preferredName: 'Rocket',
                customFields: { favoriteColor: 'blue' }
            },
            privateValues: {
                birthDate: '2014-02-03',
                address: { city: 'Kansas City' },
                grade: '6'
            }
        });

        const page = readEditRosterPage();
        expect(page).toContain('splitProtectedRosterProfileValues(editingPlayerProfile || {})');
        expect(page).toContain('splitProtectedRosterProfileValues({');
        expect(page).toContain('customFields: publicValues');
        expect(page).toContain('{ ...legacyProtectedValues, ...currentProtectedValues }');
        expect(page).toContain("await applyRosterCsvImportOperations(currentTeamId, [{\n                        type: 'update'");
        expect(page).toContain('privateRosterFields: { ...protectedProfileValues, ...privateValues }');
        expect(page).not.toContain('await updatePlayer(currentTeamId, editingPlayerId, playerData);');
    });

    it('keeps standard sensitive roster fields out of the public player document helper', () => {
        const source = readDbSource();
        const fnSource = extractFunction(source, 'function assertNoSensitivePlayerFields(');
        const factory = new Function(`${fnSource}; return assertNoSensitivePlayerFields;`);
        const assertNoSensitivePlayerFields = factory();

        expect(() => assertNoSensitivePlayerFields({
            rosterFieldValues: {
                medicalInfo: 'Allergy',
                emergencyContactPhone: '555-0100'
            }
        })).toThrow('Do not write sensitive fields to public player doc');
    });

    it('rejects parent, guardian, and household contact fields on the public player helper', () => {
        const source = readDbSource();
        const fnSource = extractFunction(source, 'function assertNoSensitivePlayerFields(');
        const factory = new Function(`${fnSource}; return assertNoSensitivePlayerFields;`);
        const assertNoSensitivePlayerFields = factory();

        expect(() => assertNoSensitivePlayerFields({
            parents: [{ email: 'pat@example.com', relation: 'Mother' }],
            guardianEmail: 'guardian@example.com',
            householdContacts: [{ email: 'house@example.com' }]
        })).toThrow('Do not write sensitive fields to public player doc');
    });

    it('rejects protected built-in fields at the top level and under profile maps', () => {
        const source = readDbSource();
        const fnSource = extractFunction(source, 'function assertNoSensitivePlayerFields(');
        const factory = new Function(`${fnSource}; return assertNoSensitivePlayerFields;`);
        const assertNoSensitivePlayerFields = factory();

        expect(() => assertNoSensitivePlayerFields({ address: { city: 'Kansas City' } }))
            .toThrow('Do not write sensitive fields to public player doc: address');
        expect(() => assertNoSensitivePlayerFields({
            profile: {
                birthDate: '2014-02-03',
                address: { street: '123 Main' },
                customFields: { memberId: 'AAU-42' }
            }
        })).toThrow('profile.birthDate, profile.address, profile.customFields.memberId');

        expect(() => assertNoSensitivePlayerFields({
            name: 'Avery Lee',
            number: '4',
            position: 'Forward',
            profile: { preferredName: 'Rocket', position: 'Forward', alternateNumber: '14' }
        })).not.toThrow();

        expect(() => assertNoSensitivePlayerFields({
            name: 'Avery Lee',
            dateOfBirth: '2014-02-03',
            dob: '2014-02-03',
            allergyProtocol: 'EpiPen',
            profile: { customFields: { privateCustomId: 'secret' } }
        })).toThrow('dateOfBirth, dob, allergyProtocol, profile.customFields.privateCustomId');
    });

    it('rejects sensitive fields passed to the public player document helper', async () => {
        const { updatePlayerProfile } = buildDbProfileUpdateHelpers();

        await expect(updatePlayerProfile('team-1', 'player-1', {
            emergencyContact: { name: 'Pat Parent', phone: '555-0100' },
            medicalInfo: 'Asthma inhaler'
        })).rejects.toThrow('Do not write sensitive fields to public player doc');
    });

    it('skips the private profile document when only photoUrl is present', async () => {
        const { deps, updatePlayerProfile } = buildDbProfileUpdateHelpers();

        await updatePlayerProfile('team-1', 'player-1', {
            photoUrl: 'https://img.example/player.jpg'
        });

        expect(deps.updateDoc).toHaveBeenCalledTimes(1);
        expect(deps.setDoc).not.toHaveBeenCalled();
    });

    it('persists the player photo cleanup path with the public URL', async () => {
        const { deps, updatePlayerProfile } = buildDbProfileUpdateHelpers();
        const photoPath = 'profile-photos/teams/team-1/players/player-1/photo.jpg';

        await updatePlayerProfile('team-1', 'player-1', {
            photoUrl: 'https://img.example/player.jpg',
            photoPath
        });

        expect(deps.updateDoc).toHaveBeenCalledWith('teams/team-1/players/player-1', {
            photoUrl: 'https://img.example/player.jpg',
            photoPath: 'delete-field',
            updatedAt: 'ts-now'
        });
        expect(deps.setDoc).toHaveBeenCalledWith(
            'teams/team-1/players/player-1/private/profile',
            { photoPath, updatedAt: 'ts-now' },
            { merge: true }
        );
        expect(deps.writeBatch).toHaveBeenCalledTimes(1);
    });

    it('writes emergency contact and medical info through the private profile helper', async () => {
        const { deps, updatePlayerPrivateProfile } = buildDbProfileUpdateHelpers();

        await updatePlayerPrivateProfile('team-1', 'player-1', {
            emergencyContact: { name: 'Pat Parent', phone: '555-0100' },
            medicalInfo: 'Asthma inhaler'
        });

        expect(deps.updateDoc).not.toHaveBeenCalled();
        expect(deps.setDoc).toHaveBeenCalledWith(
            'teams/team-1/players/player-1/private/profile',
            {
                emergencyContact: { name: 'Pat Parent', phone: '555-0100' },
                medicalInfo: 'Asthma inhaler',
                updatedAt: 'ts-now'
            },
            { merge: true }
        );
    });

    it('wires the edit form to split public and private profile saves', () => {
        const source = readPlayerPage();

        expect(source).toContain('updatePlayerPrivateProfile');
        expect(source).toContain('const { emergencyContact, medicalInfo, ...publicData } = data;');
        expect(source).toContain('await updatePlayerProfile(context.teamId, context.playerId, publicData);');
        expect(source).toContain('await updatePlayerPrivateProfile(context.teamId, context.playerId, privateData);');
    });

    it('revokes and clears player-private state synchronously before an auth replacement loads', () => {
        const source = readPlayerPage();
        const clearSource = extractFunction(source, 'function clearPlayerAuthScopedState(');
        const authCallbackStart = source.indexOf('checkAuth((user) => {');
        const clearCall = source.indexOf('clearPlayerAuthScopedState();', authCallbackStart);
        const userAssignment = source.indexOf('currentUser = user;', authCallbackStart);

        expect(clearCall).toBeGreaterThan(authCallbackStart);
        expect(clearCall).toBeLessThan(userAssignment);
        for (const reset of [
            'currentPlayer = null;',
            'currentPrivateProfile = null;',
            'currentTeamId = null;',
            'currentTeam = null;',
            'rosterFieldDefinitions = [];',
            'currentCanEditRosterProfile = false;',
            'currentCanEditPlayerProfile = false;'
        ]) expect(clearSource).toContain(reset);
        const containerListStart = source.indexOf('const PLAYER_AUTH_SCOPED_CONTAINER_IDS = [');
        const containerListSource = source.slice(containerListStart, source.indexOf('];', containerListStart));
        expect(containerListStart).toBeGreaterThan(-1);
        for (const id of [
            'team-nav-banner',
            'player-header',
            'season-overview',
            'advanced-stats',
            'game-stats',
            'season-stats',
            'player-events',
            'content-clips',
            'player-game-insights-body'
        ]) expect(containerListSource).toContain(`'${id}'`);
        expect(clearSource).toContain('PLAYER_AUTH_SCOPED_CONTAINER_IDS.forEach((id) => {');
        expect(clearSource).toContain("container.innerHTML = playerAuthScopedInitialMarkup.get(id) ?? '';");
        expect(clearSource).toContain("exportButton.onclick = null;");
        expect(clearSource).toContain("editButton.onclick = null;");
        expect(clearSource).toContain("closePlayerEditModal({ invalidateRequest: false });");
    });

    it('rejects stale profile and unread failures before rendering the team banner', () => {
        const source = readPlayerPage();

        expect(source).toContain("} catch (e) {\n                        if (!isCurrentLoad()) return;\n                        console.error('Error loading user profile for banner:', e);");
        expect(source).toContain("} catch (e) {\n                            if (!isCurrentLoad()) return;\n                            console.error('Error fetching unread counts:', e);");
        expect(source).toContain("if (!isCurrentLoad()) return;\n                        renderTeamAdminBanner(");
    });

    it('guards delayed private reads, previews, and profile mutations by immutable auth context', () => {
        const source = readPlayerPage();
        const openSource = extractFunction(source, 'async function openEditModal(');
        const persistenceSource = extractFunction(source, 'async function getPlayerPhotoPersistenceState(');

        expect(source).toContain('let playerEditModalGeneration = 0;');
        expect(openSource).toContain('const context = capturePlayerAuthContext({ modalGeneration });');
        expect(openSource).toContain('await getPlayerPrivateProfile(context.teamId, context.playerId);');
        expect(openSource.match(/isPlayerAuthContextCurrent\(context/g)).toHaveLength(4);
        expect(persistenceSource).toContain("return 'stale';");
        expect(source).toContain('reader.onload = (event) => {\n                if (!isPlayerAuthContextCurrent(context, { requireModal: true, requireEdit: true })) return;');
        expect(source).toContain('await uploadPlayerPhoto(photoFile, {');
        expect(source).toContain('teamId: context.teamId');
        expect(source).toContain('playerId: context.playerId');
        expect(source).toContain("newlyUploadedPlayerPhotoPath = String(uploadedPhoto?.path || '').trim();");
        expect(source).toContain('if (newlyUploadedPlayerPhotoPath) {\n                            await deleteLegacyImageUpload(newlyUploadedPlayerPhotoPath).catch(() => undefined);');
        expect(source).toContain('await updatePlayerProfile(context.teamId, context.playerId, publicData);');
        expect(source).toContain('if (newlyUploadedPlayerPhotoPath && isDefinitiveFirestoreWriteFailure(error)) {\n                            await deleteLegacyImageUpload(newlyUploadedPlayerPhotoPath).catch(() => undefined);');
        expect(source).toContain('await updatePlayerPrivateProfile(context.teamId, context.playerId, privateData);');
    });

    it('keeps each Diamond game row on its validated public recorded identity', () => {
        const source = readPlayerPage();

        expect(source).toContain('buildDiamondReportPlayers({\n                                    documents: [{ id, data: statData }]');
        expect(source).toContain('recordedIdentity: result.publicRecordedIdentity');
        expect(source).toContain("playerId: entry.recordedIdentity?.canOpenProfile ? entry.recordedIdentity.playerId : ''");
        expect(source).toContain("playerName: entry.recordedIdentity?.playerName || 'Recorded player'");
        expect(source).toContain("playerNumber: entry.recordedIdentity?.playerNumber || '-'");
        const gameRowsStart = source.indexOf("recordType: 'game_player'");
        const seasonRowsStart = source.indexOf("recordType: 'season_player'", gameRowsStart);
        const gameRowsSource = source.slice(gameRowsStart, seasonRowsStart);
        expect(gameRowsSource).not.toContain('playerName: player.name');
        expect(gameRowsSource).not.toContain('playerNumber: player.number');
    });

    it('keeps validated parent invite contact writes in server-authoritative transactions', () => {
        const dbSource = readDbSource();
        const functionsSource = readFunctionsSource();
        const parentInviteCallableSource = readParentInviteRedemptionSource();
        const parentInviteClientSource = extractFunction(dbSource, 'export async function redeemParentInvite(');
        const householdInviteCallableSource = extractExportBlock(functionsSource, 'exports.redeemHouseholdInvite', 'exports.redeemCoParentInvite');
        const coParentInviteCallableSource = extractExportBlock(functionsSource, 'exports.redeemCoParentInvite', 'exports.redeemAdminInvite');

        expect(parentInviteClientSource).toContain("httpsCallable(functions, 'redeemParentInvite')");
        expect(parentInviteClientSource).not.toContain('await updateDoc(playerRef, {\n                parents: arrayUnion({');

        expect(parentInviteCallableSource).toContain('const privateProfileRef = firestore.doc(`teams/${teamId}/players/${playerId}/private/profile`);');
        expect(parentInviteCallableSource).toContain('firestore.runTransaction(async (transaction) =>');
        expect(parentInviteCallableSource).toContain('transaction.set(privateProfileRef, {');
        expect(parentInviteCallableSource).toContain('parents: arrayUnion({');
        expect(parentInviteCallableSource).toContain('email: codeData.email || signedInEmail ||');

        expect(householdInviteCallableSource).toContain('const privateProfileRef = firestore.doc(`teams/${teamId}/players/${playerId}/private/profile`);');
        expect(householdInviteCallableSource).toContain('firestore.runTransaction(async (transaction) =>');
        expect(householdInviteCallableSource).toContain('transaction.set(privateProfileRef, {');
        expect(householdInviteCallableSource).toContain('parents: admin.firestore.FieldValue.arrayUnion({');
        expect(householdInviteCallableSource).toContain("status: 'accepted'");

        expect(coParentInviteCallableSource).toContain('const privateProfileRef = firestore.doc(`teams/${teamId}/players/${playerId}/private/profile`);');
        expect(coParentInviteCallableSource).toContain('firestore.runTransaction(async (transaction) =>');
        expect(coParentInviteCallableSource).toContain('transaction.set(privateProfileRef, {');
        expect(coParentInviteCallableSource).toContain('parents: admin.firestore.FieldValue.arrayUnion({');
        expect(coParentInviteCallableSource).toContain("status: 'accepted'");
    });

    it('keeps resolved parent invite team and player in scope for the success return', () => {
        const dbSource = readDbSource();
        const parentInviteClientSource = extractFunction(dbSource, 'export async function redeemParentInvite(');
        const parentInviteCallableSource = readParentInviteRedemptionSource();

        expect(parentInviteCallableSource).toContain('const team = { id: teamSnap.id, ...(teamSnap.data() || {}) };');
        expect(parentInviteCallableSource).toContain('const player = { id: playerSnap.id, ...(playerSnap.data() || {}) };');
        expect(parentInviteCallableSource).toContain('teamName: parentLink.teamName');
        expect(parentInviteCallableSource).toContain('playerName: parentLink.playerName');

        expect(parentInviteClientSource).toContain('teamName: payload.teamName || null');
        expect(parentInviteClientSource).toContain('playerName: payload.playerName || null');
    });

    it('hydrates RSVP roster players with private-profile parent contacts when public docs are redacted', async () => {
        const { deps, mergePlayerPrivateProfileParents } = buildPrivateParentMergeHelpers();
        deps.getPlayerPrivateProfile.mockImplementation(async (_teamId, playerId) => {
            if (playerId === 'player-private') {
                return {
                    parents: [{ userId: 'parent-1', email: 'private@example.com' }]
                };
            }
            return null;
        });

        const players = await mergePlayerPrivateProfileParents('team-1', [
            { id: 'player-private', name: 'Private Contact' },
            { id: 'player-public', name: 'Public Contact', parents: [{ userId: 'parent-2', email: 'public@example.com' }] }
        ]);

        expect(players).toEqual([
            {
                id: 'player-private',
                name: 'Private Contact',
                privateProfileParents: [{ userId: 'parent-1', email: 'private@example.com' }]
            },
            {
                id: 'player-public',
                name: 'Public Contact',
                parents: [{ userId: 'parent-2', email: 'public@example.com' }]
            }
        ]);
        expect(deps.getPlayerPrivateProfile).toHaveBeenCalledTimes(1);
        expect(deps.getPlayerPrivateProfile).toHaveBeenCalledWith('team-1', 'player-private');
    });

    it('hydrates a mixed public parent list when one contact is missing its user attribution', async () => {
        const { deps, mergePlayerPrivateProfileParents } = buildPrivateParentMergeHelpers();
        deps.getPlayerPrivateProfile.mockResolvedValue({
            parents: [
                { userId: 'parent-1', email: 'one@example.com' },
                { userId: 'parent-2', email: 'two@example.com' }
            ]
        });

        const [player] = await mergePlayerPrivateProfileParents('team-1', [{
            id: 'player-mixed',
            parents: [
                { userId: 'parent-1', email: 'one@example.com' },
                { email: 'two@example.com' }
            ]
        }]);

        expect(deps.getPlayerPrivateProfile).toHaveBeenCalledWith('team-1', 'player-mixed');
        expect(player.privateProfileParents).toEqual([
            { userId: 'parent-1', email: 'one@example.com' },
            { userId: 'parent-2', email: 'two@example.com' }
        ]);
    });
});
