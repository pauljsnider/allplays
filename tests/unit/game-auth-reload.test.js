import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

function readGameHtml() {
    return readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
}

describe('game auth reload', () => {
    it('forces one authenticated reload after the public auth timeout fallback loads the report', () => {
        const source = readGameHtml();

        expect(source).toContain('let gameLoadedForAuthenticatedUser = false;');
        expect(source).toContain('const shouldRefreshPermissions = identityChanged || (gameLoaded && !gameLoadedForAuthenticatedUser && !!user);');
        expect(source).toContain('loadGame({ forceAuthenticatedReload: shouldRefreshPermissions, generation: gameLoadGeneration, expectedUid: nextUid });');
        expect(source).toContain('clearManagerGameReportOnAuthChange();');
    });

    it('keeps the normal single-load guard after authenticated state has rendered', () => {
        const source = readGameHtml();

        expect(source).toContain("async function loadGame({ forceAuthenticatedReload = false, generation = gameLoadGeneration, expectedUid = currentUser?.uid || '' } = {})");
        expect(source).toContain('let gameLoadPromise = null;');
        expect(source).toContain('if (gameLoadPromise) {');
        expect(source).toContain('await gameLoadPromise;');
        expect(source).toContain('if (gameLoaded && (!forceAuthenticatedReload || gameLoadedForAuthenticatedUser)) return;');
        expect(source).toContain('gameLoadedForAuthenticatedUser = !!currentUser;');
        expect(source).toContain('if (gameLoadPromise === pendingLoad) gameLoadPromise = null;');
    });

    it('resets opponent stat headers before an authenticated reload re-renders the report', () => {
        const source = readGameHtml();
        const opponentStatsStart = source.indexOf('if (game.opponentStats && Object.keys(game.opponentStats).length > 0)');
        const opponentHeaderReset = source.indexOf('opponentHeaderRow.innerHTML = `', opponentStatsStart);
        const opponentHeaderAppend = source.indexOf('oppKeys.forEach(key => {', opponentStatsStart);

        expect(opponentStatsStart).toBeGreaterThan(-1);
        expect(opponentHeaderReset).toBeGreaterThan(opponentStatsStart);
        expect(opponentHeaderReset).toBeLessThan(opponentHeaderAppend);
    });

    it('keeps public game reports loading when legacy player docs are denied', () => {
        const source = readGameHtml();

        expect(source).toContain("const playersPromise = getPlayers(teamId, { includeInactive: true }).catch((error) => {");
        expect(source).toContain("if (error?.code === 'permission-denied') {");
        expect(source).toContain("console.warn('Failed to load public roster for game report viewer:', error);");
        expect(source).toContain('return [];');
        expect(source).toContain('playersPromise');
    });

    it('keeps shareable game reports rendering when the parent team doc is private', () => {
        const source = readGameHtml();

        expect(source).toMatch(/const teamPromise = getTeam\(teamId, \{\s+includeInactive: true, preferPublicProjection, onCanonicalRead:.*\n\s+\}\).catch\(\(error\) => \{/);
        expect(source).toContain("console.warn('Failed to load team document for public game report viewer:', error);");
        expect(source).toContain('return null;');
        expect(source).toContain('let resolvedTeam = team || {');
        expect(source).toContain("name: game.teamName || game.homeTeamName || 'Team'");
        expect(source).toContain("photoUrl: game.teamPhotoUrl || game.homeTeamPhoto || ''");
        expect(source).toContain("sport: game.sport || 'Basketball'");
        expect(source).toContain('if (currentUser) {');
        expect(source).toContain('await getDelegatedTeamContext(teamId, gameId, { includeInactive: true })');
        expect(source).toContain('setupSummaryControls(teamId, gameId, game, resolvedTeam, reportPlayers, diamondGame ? publicCompleteStatsMap : statsMap, statKeys, statLabels);');
    });
});

it('matches the callable manager grant on generated team and Auth records', async () => {
    const { default: delegated } = await import('../../functions/delegated-team-context-core.cjs');
    const html = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
    const body = html.slice(html.indexOf('function hasClassicTeamManagerGrant('), html.indexOf('function hasFreshCanonicalReportRead('));
    const pageGrant = new Function(body + '; return hasClassicTeamManagerGrant;')();
    const emails = ['MiXeD@example.invalid', 'mixed@example.invalid', '', null, 5];
    const values = ['', undefined, null, 9, 'MiXeD@example.invalid', 'mixed@example.invalid', 'other@example.invalid', ' mixed@example.invalid '];
    const adminLists = [[], ['MiXeD@example.invalid'], [' mixed@example.invalid '], ['  mixed@example.invalid'],
        ['mixed@example.invalid\t'], 'mixed@example.invalid', null, [null, 4, 'MiXeD@example.invalid']];
    for (const ownerId of [undefined, '', null, 'uid', 'another']) {
        for (const ownerEmail of values) for (const ownerEmailLower of values) {
            for (const adminEmails of adminLists) {
                const team = { ownerId, ownerEmail, ownerEmailLower, adminEmails };
                for (const email of emails) for (const emailVerified of [false, true, 'true', undefined]) {
                    const wanted = delegated.hasRulesManagerGrant(team, 'uid', {}, { email, email_verified: emailVerified });
                    const actual = pageGrant(team, { uid: 'uid', email, emailVerified });
                    if (actual !== wanted) expect({ team, email, emailVerified, actual }).toEqual({ team, email, emailVerified, actual: wanted });
                }
            }
        }
    }
    expect(pageGrant({ ownerId: 'uid' }, null)).toBe(false);
});
