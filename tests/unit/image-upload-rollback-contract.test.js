import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function read(relativePath) {
    return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

describe('legacy image upload rollback contracts', () => {
    it('removes own authenticated profile uploads without deleting team-owned photos during account deletion', () => {
        const source = read('functions/index.js');

        expect(source).toContain('primaryBucket.deleteFiles({ prefix: `profile-photos/users/${uid}/`, force: true })');
        expect(source).toContain('primaryBucket.deleteFiles({ prefix: `profile-photos/team-drafts/${uid}/`, force: true })');
        expect(source).not.toContain('primaryBucket.deleteFiles({ prefix: `profile-photos/teams/${uid}/`');
    });

    it('creates a team before uploading its photo and persists the final team-owned path', () => {
        const source = read('edit-team.html');
        const submitIndex = source.indexOf("document.getElementById('team-form').addEventListener('submit'");
        const validationIndex = source.indexOf('validateProfilePhotoFile(pendingTeamPhotoFile, { maxBytes: 5 * 1024 * 1024 })', submitIndex);
        const createIndex = source.indexOf('const newTeamId = await createTeam(teamData);');
        const newTeamUploadIndex = source.indexOf('teamId: newTeamId', createIndex);

        expect(source).toContain('const uploadedPhoto = await uploadTeamPhoto(pendingTeamPhotoFile, {');
        expect(source).toContain('const uploadedBanner = await uploadTeamPhoto(pendingTeamBannerFile, {');
        const bannerValidationIndex = source.indexOf('validateProfilePhotoFile(pendingTeamBannerFile, { maxBytes: 5 * 1024 * 1024 })', submitIndex);
        expect(validationIndex).toBeGreaterThan(submitIndex);
        expect(bannerValidationIndex).toBeGreaterThan(submitIndex);
        expect(createIndex).toBeGreaterThan(0);
        expect(createIndex).toBeGreaterThan(validationIndex);
        expect(createIndex).toBeGreaterThan(bannerValidationIndex);
        expect(newTeamUploadIndex).toBeGreaterThan(createIndex);
        expect(source).not.toContain("teamId: currentTeamId || ''");
        expect(source).toContain('photoPath: uploadedPhoto.path');
        expect(source).toContain('bannerPath: uploadedBanner.path');
        expect(source).toContain('teamPhotoPersisted = true;');
        expect(source).toContain('teamBannerPersisted = true;');
        expect(source).toContain('if (newlyUploadedTeamPhotoPath && !teamPhotoPersisted && definitiveNonCommit)');
        expect(source).toContain('await deleteLegacyImageUpload(newlyUploadedTeamPhotoPath).catch(() => undefined);');
        expect(source).toContain('if (newlyUploadedTeamBannerPath && !teamBannerPersisted && definitiveBannerNonCommit)');
        expect(source).toContain('await deleteLegacyImageUpload(newlyUploadedTeamBannerPath).catch(() => undefined);');
        expect(source).toContain('The team save may have completed, so the uploaded photo was preserved.');
    });

    it('validates and creates a legacy roster owner before final-path upload, then reconciles the photo write', () => {
        const source = read('edit-roster.html');
        const submitIndex = source.indexOf("document.getElementById('add-player-form').addEventListener('submit'");
        const emptyFileValidationIndex = source.indexOf('selectedPhotoFile.size <= 0', submitIndex);
        const ownerBoundaryIndex = source.indexOf('if (!editingPlayerId && selectedPhotoFile)', submitIndex);
        const ownerWriteIndex = source.indexOf("type: 'add'", ownerBoundaryIndex);
        const uploadIndex = source.indexOf('const uploadedPhoto = await uploadPlayerPhoto(selectedPhotoFile, {', ownerBoundaryIndex);
        const photoWriteIndex = source.indexOf("type: 'update'", uploadIndex);

        expect(emptyFileValidationIndex).toBeGreaterThan(submitIndex);
        expect(ownerBoundaryIndex).toBeGreaterThan(emptyFileValidationIndex);
        expect(ownerWriteIndex).toBeGreaterThan(ownerBoundaryIndex);
        expect(uploadIndex).toBeGreaterThan(ownerWriteIndex);
        expect(photoWriteIndex).toBeGreaterThan(uploadIndex);
        expect(source).toContain('payload: { ...playerData, photoUrl: null, photoPath: null }');
        expect(source).toContain('await getRosterPlayerOwnerState(reservedPlayerId)');
        expect(source).toContain('if (ownerState !== \'committed\') throw ownerError;');
        expect(source).toContain('playerId: reservedPlayerId');
        expect(source.indexOf("let newlyUploadedPlayerPhotoPath = '';", submitIndex)).toBeGreaterThan(submitIndex);
        expect(source).toContain("type: 'add',");
        expect(source).toContain('playerId: reservedPlayerId,');
        expect(source).toContain('payload: playerData,');
        expect(source).toContain('playerData.photoPath = nextPhotoPath || null;');
        expect(source).toContain('if ((selectedPhotoFile || removePhoto) && !photoOwnershipLoaded)');
        expect(source).toContain('if (photoOwnershipLoaded) {');
        expect(source).toContain("getPlayerPhotoPersistenceState(reservedPlayerId, nextPhotoPath)");
        expect(source).toContain("(selectedPhotoFile || removePhoto) && playerPhotoWriteAttempted");
        expect(source).toContain("removePhoto && !previousPhotoPath");
        expect(source).not.toContain('const savedPlayerId = await addPlayer(currentTeamId, playerData);');
        expect(source).toContain('if (newlyUploadedPlayerPhotoPath && !playerPhotoPersisted)');
        expect(source).toContain('Player was added, but the photo could not be saved. Edit the player to try the photo again.');
    });

    it('distinguishes legacy roster photo upload failures from rejected writes after reconciliation', () => {
        const source = read('edit-roster.html');
        const submitStart = source.indexOf("document.getElementById('add-player-form').addEventListener('submit'");
        const submitEnd = source.indexOf('// ===== BULK AI UPDATE FUNCTIONALITY =====', submitStart);
        const submit = source.slice(submitStart, submitEnd);

        expect(submit).toContain('const editingPlayerPhoto = Boolean(editingPlayerId && (selectedPhotoFile || removePhoto));');
        expect(submit).toMatch(/let playerPhotoUploadInProgress = false;/);
        expect(submit).toMatch(/playerPhotoUploadInProgress = true;\s+const uploadedPhoto = await uploadPlayerPhoto\(selectedPhotoFile, \{[^}]+\}\);\s+playerPhotoUploadInProgress = false;/);
        expect(submit).toMatch(/if \(editingPlayerPhoto && playerPhotoUploadInProgress\) \{\s+alert\('Photo upload failed\. The player was not saved\.'\);\s+\} else if \(editingPlayerPhoto && playerPhotoWriteAttempted && !playerPhotoPersisted\) \{\s+alert\('Roster save failed\. The photo was not changed\.'\);\s+\} else \{\s+alert\('Error saving player\.'\);/);

        const unknown = submit.indexOf("if (persistenceState === 'unknown')");
        const fallback = submit.indexOf('if (editingPlayerPhoto && playerPhotoUploadInProgress)');
        expect(unknown).toBeGreaterThan(-1);
        expect(fallback).toBeGreaterThan(unknown);
        expect(submit.slice(unknown, fallback)).toMatch(/The player may have saved\.[^']*refresh the roster before retrying\.'\);\s+\}\s+return;/);
    });

    it('validates player edits before uploading and keeps an already referenced photo on private-save failure', () => {
        const source = read('player.html');
        const validationIndex = source.indexOf('const validationErrors = validateRosterProfileValues');
        const uploadIndex = source.indexOf('uploadPlayerPhoto(photoFile, {', validationIndex);
        const privateLoadSnapshotIndex = source.indexOf('const profileLoadFailed = privateProfileLoadFailed;');
        const privateLoadGuardIndex = source.indexOf('if (photoFile && profileLoadFailed)', privateLoadSnapshotIndex);

        expect(validationIndex).toBeGreaterThan(0);
        expect(uploadIndex).toBeGreaterThan(validationIndex);
        expect(source).toContain('photoPath = newlyUploadedPlayerPhotoPath || null;');
        expect(privateLoadSnapshotIndex).toBeGreaterThan(0);
        expect(privateLoadGuardIndex).toBeGreaterThan(privateLoadSnapshotIndex);
        expect(privateLoadGuardIndex).toBeLessThan(uploadIndex);
        expect(source).toContain('Refresh before replacing the photo.');
        expect(source).toContain('await getPlayerPhotoPersistenceState(newlyUploadedPlayerPhotoPath, context)');
        expect(source).toContain("if (persistenceState === 'unknown')");
        expect(source).toContain('if (newlyUploadedPlayerPhotoPath && !playerPhotoPersisted)');
    });

    it('rolls back direct game statsheet uploads when the game update fails', () => {
        const source = read('game.html');

        expect(source).toContain("uploadStatSheetPhoto(teamId, gameId, file, { returnUpload: true })");
        expect(source).toContain('{ path: upload.path, storage: upload.storage }');
        expect(source).toContain('if (newlyUploadedStatSheet && !statSheetPersisted)');
        expect(source).toContain('await deleteUploadedMediaObjects([newlyUploadedStatSheet]).catch(() => undefined);');
    });

    it('waits for replacement confirmation before uploading a tracked statsheet and preserves uncertain commits', () => {
        const source = read('track-statsheet.html');
        const dbSource = read('js/db.js');
        const confirmIndex = source.indexOf("confirm('This game already has tracked data. Replace it with the stat sheet results?')");
        const uploadIndex = source.indexOf("uploadStatSheetPhoto(currentTeamId, currentGameId, statSheetFile, { returnUpload: true })");

        expect(uploadIndex).toBeGreaterThan(confirmIndex);
        expect(dbSource).toContain('export async function uploadStatSheetPhoto(teamId, gameId, file, options = {})');
        expect(dbSource).toContain('buildGameScopedStatSheetFallbackPath(teamId, gameId, userId, file.name, ts, nonce)');
        expect(dbSource).not.toContain('buildStatSheetFallbackPath(teamId, userId, file.name, ts, nonce)');
        expect(source).toContain('{ commitStateUnknown: true }');
        expect(source).toContain("error?.commitStateUnknown !== true");
        expect(source).toContain("storage: lateUpload.storage");
        expect(source).toContain('{ path: upload.path, storage: upload.storage }');
        expect(source).toContain('if (newlyUploadedStatSheet && !statSheetPersisted');
        expect(source).toContain('await deleteUploadedMediaObjects([newlyUploadedStatSheet])');
    });

    it('preserves the drill diagram storage target through rollback', () => {
        const source = read('drills.html');

        expect(source).toContain("uploadDrillDiagram(state.teamId, drillId, file, { returnUpload: true })");
        expect(source).toContain('{ path: upload.path, storage: upload.storage }');
        expect(source).toContain('await deleteUploadedMediaObjects(newlyUploadedDiagrams)');
    });
});
