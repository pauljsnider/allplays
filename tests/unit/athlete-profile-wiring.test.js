import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

function readFile(relPath) {
    return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

describe('athlete profile wiring', () => {
    it('links parent dashboard player cards to the athlete profile builder', () => {
        const source = readFile('parent-dashboard.html');

        expect(source).toContain('athlete-profile-builder.html?teamId=${child.teamId}&playerId=${child.playerId}');
        expect(source).toContain('Athlete Profile');
    });

    it('includes builder fields for native media uploads, curation, sharing privacy, and blob preview cleanup', () => {
        const source = readFile('athlete-profile-builder.html');

        expect(source).toContain('Upload Headshot');
        expect(source).toContain('Upload Clip');
        expect(source).toContain('Add External Link');
        expect(source).toContain('Move Up');
        expect(source).toContain('Share on the web');
        expect(source).toContain('URL.revokeObjectURL');
        expect(source).toContain('releaseProfilePhotoPreview();');
        expect(source).toContain("summary.playingTimeComplete === false ? 'Unavailable'");
    });

    it('prefills new builder profiles from the linked athlete selected in the URL', () => {
        const source = readFile('athlete-profile-builder.html');

        expect(source).toContain("const defaultKey = params.teamId && params.playerId ? `${params.teamId}::${params.playerId}` : '';");
        expect(source).toContain('availableLinks.find((link) => `${link.teamId}::${link.playerId}` === defaultKey)');
        expect(source).toContain("currentProfile?.athlete?.name || defaultLink?.playerName || availableLinks[0]?.playerName || ''");
    });

    it('includes a public athlete profile page with inline media rendering and share action', () => {
        const source = readFile('athlete-profile.html');

        expect(source).toContain('Career Stats');
        expect(source).toContain('Highlight Clips');
        expect(source).toContain('Share Profile');
        expect(source).toContain('renderClipMedia');
        expect(source).toContain('normalizeAthleteProfileClipUrl');
        expect(source).toContain('const url = normalizeAthleteProfileClipUrl(clip?.url);');
        expect(source).toContain('const safeUrl = normalizeAthleteProfileClipUrl(clip?.url);');
        expect(source).toContain('data-athlete-clip-card');
        expect(source).toMatch(/import \{ createAthleteProfileAuthLoader \} from '\.\/js\/athlete-profile-auth\.js\?v=\d+';/);
        expect(source).toContain('handleProfileAuthChange(user);');
        expect(source).toContain('async function loadProfile(_user, isCurrentLoad = () => true)');
        expect(source).toContain('if (!isCurrentLoad()) return;');
        expect(source).toContain("summary.playingTimeComplete === false ? 'Unavailable'");
        expect(source).toContain("season.playingTimeComplete === false ? 'Minutes unavailable'");
    });

    it('adds dedicated athlete profile security rules', () => {
        const source = readFile('firestore.rules');

        expect(source).toContain('match /athleteProfiles/{profileId}');
        expect(source).toContain("resource.data.privacy == 'public'");
        expect(source).toContain('resource.data.parentUserId == request.auth.uid');
        expect(source).toContain('hasValidAthleteClips(request.resource.data)');
    });

    it('guards private athlete profile reads and adds athlete media upload helpers', () => {
        const source = readFile('js/db.js');

        expect(source).toContain("if (profile.privacy !== 'public' && !isOwner)");
        expect(source).toContain('const seasonLink = allowedSeasons.get(seasonKey);');
        expect(source).toContain('Season key ${seasonKey} not found in allowed seasons, skipping');
        expect(source).toContain('getTeam(link.teamId, { includeInactive: true })');
        expect(source).toContain('uploadAthleteProfileMedia');
        expect(source).toContain('deleteAthleteProfileMediaByPath');
        expect(source).toContain('reserveAthleteProfileMediaOwnership');
        expect(source).toContain('mediaUploadReservation: true');
        expect(source).toContain('mediaUploadReservation: deleteField()');
        expect(source).toContain('collectAthleteProfileMediaCleanupPaths');
        expect(source).toContain('loadCompleteAthleteProfileSeasonStats({');
        expect(source).toContain('playingTimeComplete');
        expect(source).toContain('statEvidence');
    });

    it('uses primary authenticated storage and a create-safe reservation for new profile media', () => {
        const source = readFile('js/db.js');
        const newReservationStart = source.indexOf('if (options.isNewProfile === true)');
        const newReservationEnd = source.indexOf('return runTransaction(db, async (transaction) => {', newReservationStart);
        const newReservationSource = source.slice(newReservationStart, newReservationEnd);
        const releaseStart = source.indexOf('export async function releaseAthleteProfileMediaReservation');
        const releaseEnd = source.indexOf('export async function uploadAthleteProfileMedia', releaseStart);
        const releaseSource = source.slice(releaseStart, releaseEnd);

        expect(source).toContain("const PRIMARY_ATHLETE_PROFILE_MEDIA_PREFIX = 'primary://';");
        expect(source).toContain("if (!auth.currentUser || auth.currentUser.uid !== userId)");
        expect(source).toContain('const storageRef = ref(storage, storagePath);');
        expect(source).toContain('storagePath: buildPrimaryAthleteProfileMediaPath(storagePath)');
        expect(newReservationSource).toContain('}, { merge: true });');
        expect(newReservationSource).not.toContain("privacy: 'private'");
        expect(newReservationSource).not.toContain('createdAt: serverTimestamp()');
        expect(releaseSource).toContain("const hasSavedProfileData = Object.prototype.hasOwnProperty.call(profile, 'athlete')");
        expect(releaseSource).toContain('transaction.update(profileRef, {');
        expect(releaseSource).toContain('mediaUploadReservation: deleteField()');
        expect(source).toContain("options.profileId && options.isNewProfile !== true ? await getDoc(profileRef) : null");
        expect(source).toContain('const resolved = resolveAthleteProfileMediaStorage(storagePath);');
    });
});
