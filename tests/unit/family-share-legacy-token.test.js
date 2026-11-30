import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function readRepoFile(path) {
    return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
}

describe('family share projection-only legacy page wiring', () => {
    it('loads the family page exclusively through getFamilyShareView without raw token or direct Firestore fallbacks', () => {
        const familyPage = readRepoFile('family.html');

        expect(familyPage).toContain("import { getFamilyShareView } from './js/db.js?v=4433217';");
        expect(familyPage).toContain('viewProjection = await getFamilyShareView(tokenId)');
        expect(familyPage).toContain('if (Number(viewProjection?.projectionVersion) !== 2)');
        expect(familyPage).toContain('function normalizeFamilyPageChildren(children = [])');
        expect(familyPage).toContain('const children = normalizeFamilyPageChildren(viewProjection.children);');
        expect(familyPage).not.toContain('getFamilyShareToken');
        expect(familyPage).not.toContain('resolveFamilyShareTokenChildren');
        expect(familyPage).not.toContain('getTeam(');
        expect(familyPage).not.toContain('getGames(');
        expect(familyPage).not.toContain('getTrackedCalendarEventUids');
        expect(familyPage).not.toContain('fetchAndParseCalendar');
    });

    it('registers a backend resolver that validates the bearer token before reading owner scope', () => {
        const functionsSource = readRepoFile('functions/index.js');

        expect(functionsSource).toContain('exports.resolveFamilyShareTokenChildren = functions.https.onCall');
        expect(functionsSource).toContain('isFamilyShareTokenReadable(token)');
        expect(functionsSource).toContain('firestore.doc(`users/${ownerUserId}`).get()');
        expect(functionsSource).toContain('resolveFamilyShareChildrenFromOwnerProfile(ownerSnap.data() || {},');
        expect(functionsSource).toContain('firestore.doc(`teams/${teamId}/players/${playerId}`).get()');
    });
});

describe('family page normalizeFamilyPageChildren and fail-closed error handling', () => {
    it('filters children without both teamId and playerId', () => {
        const familyPage = readRepoFile('family.html');

        expect(familyPage).toContain('filter(child => child.teamId && child.playerId)');
    });

    it('preserves authoritative projection errors and fails closed on generic errors', () => {
        const familyPage = readRepoFile('family.html');

        expect(familyPage).toContain('const authoritativeReason = getAuthoritativeFamilyShareProjectionErrorReason(err)');
        expect(familyPage).toContain("return ['invalid', 'revoked', 'expired'].includes(reason) ? reason : '';");
        expect(familyPage).toContain("showError('Unable to load family page'");
        expect(familyPage).toContain('if (isFamilyShareTokenExpired(token))');
    });

    it('creates tokens with a 30-day expiry window', () => {
        const dbSource = readRepoFile('js/db.js');

        expect(dbSource).toContain('FAMILY_SHARE_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000');
    });

    it('includes ownerUserId in created token documents for owner-only list queries', () => {
        const dbSource = readRepoFile('js/db.js');

        expect(dbSource).toContain('ownerUserId');
        expect(dbSource).toContain("where('ownerUserId', '==', ownerUserId)");
    });
});
