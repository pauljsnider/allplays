import { releaseVersion } from '../helpers/browser-release.js';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import {
    buildCompletedGamePlayerStatsPayload,
    buildCompletedGameTeamStatsPayload,
    getPostGameEditorNextIndex,
    canEditTeamCounts, verifiedPlayerSplit,
    resolvePostGameEditorDidNotPlay,
    resolvePostGameStatFields,
    resolvePostGameTeamStatFields
} from '../../js/post-game-stat-editor.js';
import { resolveLiveStatConfig } from '../../js/live-game-state.js';
import { hasPlayerProfileParticipation } from '../../js/player-profile-stats.js';

describe('post-game stat editor helpers', () => {
    it('resolves configured fields and keeps fouls editable for completed-game corrections', () => {
        expect(resolvePostGameStatFields({
            resolvedConfig: {
                columns: ['PTS', 'REB', 'AST']
            },
            statsMap: {
                p1: { pts: 12, reb: 4, ast: 3 }
            }
        })).toEqual([
            { fieldName: 'pts', label: 'PTS' },
            { fieldName: 'reb', label: 'REB' },
            { fieldName: 'ast', label: 'AST' },
            { fieldName: 'fouls', label: 'FOULS' }
        ]);
    });

    it('uses canonical default box-score fields when a completed game has no config or saved stats', () => {
        const statFields = resolvePostGameStatFields({
            resolvedConfig: null,
            statsMap: {}
        });

        expect(statFields).toEqual([
            { fieldName: 'pts', label: 'PTS' },
            { fieldName: 'reb', label: 'REB' },
            { fieldName: 'ast', label: 'AST' },
            { fieldName: 'fouls', label: 'FOULS' }
        ]);
        expect(buildCompletedGamePlayerStatsPayload({
            player: { name: 'Ava Cole', number: '3' },
            statFields,
            values: { pts: '10', reb: '6', ast: '2', fouls: '1' }
        }).stats).toEqual({
            pts: 10,
            reb: 6,
            ast: 2,
            fouls: 1
        });
    });

    it('adds private player stat definitions to the manager editor fields', () => {
        expect(resolvePostGameStatFields({
            resolvedConfig: {
                columns: ['PTS'],
                statDefinitions: [
                    { label: 'Coach Effort', acronym: 'EFFORT', id: 'effort', visibility: 'private', scope: 'player' },
                    { label: 'Team Deflections', acronym: 'DEFL', id: 'deflections', visibility: 'private', scope: 'team' }
                ]
            },
            statsMap: { p1: { pts: 10, effort: 4 } }
        })).toEqual([
            { fieldName: 'pts', label: 'PTS' },
            { fieldName: 'effort', label: 'Coach Effort' },
            { fieldName: 'fouls', label: 'FOULS' }
        ]);
    });

    it('keeps manager-only team and player definitions from an assigned columns-free config', () => {
        const gameHtml = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
        const resolvedConfig = resolveLiveStatConfig({
            configs: [{
                id: 'cfg-manager-only',
                baseType: 'Basketball',
                columns: [],
                statDefinitions: [
                    { id: 'deflections', label: 'Deflections', visibility: 'private', scope: 'team', type: 'base' },
                    { id: 'coachEffort', label: 'Coach Effort', visibility: 'private', scope: 'player', type: 'base' }
                ]
            }],
            game: { statTrackerConfigId: 'cfg-manager-only' },
            team: { sport: 'Basketball' }
        });

        expect(resolvePostGameTeamStatFields({ resolvedConfig, teamStats: {} })).toEqual([
            { fieldName: 'deflections', label: 'Deflections' }
        ]);
        expect(resolvePostGameStatFields({ resolvedConfig, statsMap: {} })).toEqual(expect.arrayContaining([
            { fieldName: 'coacheffort', label: 'Coach Effort' },
            { fieldName: 'fouls', label: 'FOULS' }
        ]));
        const reportModule = readFileSync(new URL('../../js/game-report-stats.js', import.meta.url), 'utf8');
        expect(gameHtml).toMatch(/selectClassicReportCatalog, discoverRecordedReportTeamFields } from '.\/js\/game-report-stats\.js\?v=\d+';/);
        expect(gameHtml).toContain('selectClassicReportCatalog(snapshot.docs, game, resolvedTeam)');
        expect(reportModule).toContain(`import { resolveLiveStatConfig } from './live-game-state.js?v=${releaseVersion('js/live-game-state.js')}';`);
    });

    it('builds an absolute stat payload and zeroes the row when a player did not play', () => {
        expect(buildCompletedGamePlayerStatsPayload({
            player: { name: 'Ava Cole', number: '3' },
            statFields: [
                { fieldName: 'pts', label: 'PTS' },
                { fieldName: 'reb', label: 'REB' },
                { fieldName: 'fouls', label: 'FOULS' }
            ],
            values: { pts: '11', reb: ' 4 ', fouls: '2' },
            didNotPlay: true,
            existingTimeMs: 900000
        })).toEqual({
            playerName: 'Ava Cole',
            playerNumber: '3',
            stats: {
                pts: 0,
                reb: 0,
                fouls: 0
            },
            didNotPlay: true,
            timeMs: 0,
            participated: false,
            participationStatus: 'did-not-appear',
            participationSource: ''
        });
    });

    it('marks zero-stat completed-game editor saves as player history appearances', () => {
        const payload = buildCompletedGamePlayerStatsPayload({
            player: { name: 'Ava Cole', number: '3' },
            statFields: [
                { fieldName: 'pts', label: 'PTS' },
                { fieldName: 'reb', label: 'REB' },
                { fieldName: 'fouls', label: 'FOULS' }
            ],
            values: { pts: '0', reb: '0', fouls: '0' },
            didNotPlay: false,
            existingTimeMs: 0
        });

        expect(payload).toMatchObject({
            didNotPlay: false,
            timeMs: 0,
            stats: { pts: 0, reb: 0, fouls: 0 },
            participated: true,
            participationStatus: 'appeared',
            participationSource: 'post-game-stat-editor'
        });
        expect(hasPlayerProfileParticipation(payload)).toBe(true);
    });

    it('keeps DNP-to-appeared zero-stat completed-game editor saves visible in player history', () => {
        const payload = buildCompletedGamePlayerStatsPayload({
            player: { name: 'Ava Cole', number: '3' },
            statFields: [{ fieldName: 'pts', label: 'PTS' }],
            values: { pts: '0' },
            didNotPlay: false,
            existingTimeMs: 0
        });

        expect(hasPlayerProfileParticipation({
            didNotPlay: true,
            participated: false,
            participationStatus: 'did-not-appear',
            timeMs: 0,
            stats: { pts: 0 }
        })).toBe(false);
        expect(hasPlayerProfileParticipation(payload)).toBe(true);
    });

    it('normalizes configured custom stat keys so editor inputs and payloads stay aligned', () => {
        // Regression for issue #2196: configured columns like "3-Pt" rendered raw data-stat-field keys
        // while completed-game saves normalized to "3pt", dropping edited values on submit.
        const statFields = resolvePostGameStatFields({
            resolvedConfig: {
                columns: ['3-Pt', 'FG%', 'Reb.']
            },
            statsMap: {
                p1: { '3pt': 8, fg: 5, reb: 4 }
            }
        });

        expect(statFields).toEqual([
            { fieldName: '3pt', label: '3-Pt' },
            { fieldName: 'fg', label: 'FG%' },
            { fieldName: 'reb', label: 'Reb.' },
            { fieldName: 'fouls', label: 'FOULS' }
        ]);

        expect(buildCompletedGamePlayerStatsPayload({
            player: { name: 'Ava Cole', number: '3' },
            statFields,
            values: { '3pt': '8', fg: '5', reb: '4', fouls: '1' }
        }).stats).toEqual({
            '3pt': 8,
            fg: 5,
            reb: 4,
            fouls: 1
        });
    });

    it('resolves and builds manager-only team stat payloads from team-scoped definitions', () => {
        const statFields = resolvePostGameTeamStatFields({
            resolvedConfig: {
                statDefinitions: [
                    { id: 'turnovers', label: 'Turnovers', scope: 'team', visibility: 'private', type: 'base' },
                    { id: 'possessionwins', label: 'Possession Wins', scope: 'team', visibility: 'private', type: 'base' },
                    { id: 'pts', label: 'PTS', scope: 'player', visibility: 'public', type: 'base' }
                ]
            },
            teamStats: { deflections: 4 }
        });

        expect(statFields).toEqual([
            { fieldName: 'turnovers', label: 'Turnovers' },
            { fieldName: 'possessionwins', label: 'Possession Wins' },
            { fieldName: 'deflections', label: 'DEFLECTIONS' }
        ]);
        expect(buildCompletedGameTeamStatsPayload({
            statFields,
            values: { turnovers: '8', possessionwins: ' 11 ', deflections: '-2' }
        })).toEqual({
            stats: {
                turnovers: 8,
                possessionwins: 11,
                deflections: 0
            }
        });
    });

    it('keeps an unsaved DNP checkbox change ahead of the persisted row value', () => {
        expect(resolvePostGameEditorDidNotPlay({
            playerId: 'p1',
            didNotPlayMap: { p1: true },
            pendingDidNotPlayMap: { p1: false }
        })).toBe(false);

        expect(resolvePostGameEditorDidNotPlay({
            playerId: 'p2',
            didNotPlayMap: { p2: false },
            pendingDidNotPlayMap: { p2: true }
        })).toBe(true);
    });

    it('steps through the roster for save and next or previous actions', () => {
        expect(getPostGameEditorNextIndex(0, 'previous', 4)).toBe(0);
        expect(getPostGameEditorNextIndex(0, 'next', 4)).toBe(1);
        expect(getPostGameEditorNextIndex(2, 'previous', 4)).toBe(1);
        expect(getPostGameEditorNextIndex(3, 'next', 4)).toBe(3);
    });

    it('wires completed-game edit controls into the match report page', () => {
        const pageSource = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
        const dbSource = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');

        expect(pageSource).toContain('id="edit-stats-btn"');
        expect(pageSource).toContain('id="stats-save-next-btn"');
        expect(pageSource).toContain('resolvePostGameEditorDidNotPlay');
        expect(pageSource).toContain('setCompletedGamePlayerStats');
        expect(pageSource).toContain(`from './js/db.js?v=${releaseVersion('js/db.js')}'`);
        expect(dbSource).toContain('participated: !didNotPlay');
        expect(dbSource).toContain("participationStatus: didNotPlay ? 'did-not-appear' : (statsPayload.participationStatus || 'appeared')");
        expect(dbSource).toContain('transaction.delete(privateDocRef);');
        expect(pageSource).toContain('id="team-stats-section"');
        expect(pageSource).toContain('setCompletedGameTeamStats');
        expect(pageSource).toContain('getTeamStatsForGame');
    });

    it('keeps completed-game player save updates scoped to injected stat maps', () => {
        const pageSource = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
        const setupStart = pageSource.indexOf('function setupPostGameStatEditor({');
        const setupEnd = pageSource.indexOf('function setupStatSheetControls', setupStart);
        const setupSource = pageSource.slice(setupStart, setupEnd);

        expect(setupSource).toContain('...baseline.source(id), statFields, proposed');
        expect(setupSource).toContain('hydrate(result);');
        expect(setupSource).toContain('applyClassicPublicStats(result.publicSnapshot, roster)');
        expect(setupSource).toContain('baseline = result;');
        expect(setupSource).toContain('sameEvidence(result.pair(id).map(row => row.data), expected)');
        expect(setupSource).not.toContain('editorStatsMap[player.id]');
        expect(pageSource).toContain('statsMap, baseline, refresh, hydrate');
    });

    it('renders missing configured stats as blank cells instead of forced zeros', () => {
        const pageSource = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');

        expect(pageSource).toContain("function hasRecordedStatValue(stats, key)");
        expect(pageSource).toContain("return hasRecordedStatValue(stats, key) ? escapeHtml(String(stats[key])) : (legacyMissingAsZero ? '0' : '&mdash;');");
        expect(pageSource).toContain('renderCoverageAwareStat({ presentation: statPresentationMap[p.id], stats: pStats, key');
        expect(pageSource).toContain('renderCoverageAwareStat({ presentation: p.statPresentation, stats: p.stats, key');
    });

    it('uses normalizeStatKey for form input keys so custom stat names round-trip correctly', () => {
        // Regression for issue #2196: form inputs were rendered with raw fieldName (e.g. "3-pt")
        // but buildCompletedGamePlayerStatsPayload reads back using normalizeStatKey (e.g. "3pt"),
        // causing a key mismatch that wiped custom stat values on save.
        const pageSource = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');

        // The team stat editor comes first in the file, then the player stat editor
        const teamEditorStart = pageSource.indexOf('function setupPostGameTeamStatEditor({');
        const playerEditorStart = pageSource.indexOf('function setupPostGameStatEditor({');

        // The team stat editor renderEditor function must normalize field keys before use
        const teamEditorEnd = playerEditorStart;
        const teamEditorSource = pageSource.slice(teamEditorStart, teamEditorEnd);
        expect(teamEditorSource).toContain('normalizeStatKey(field.fieldName)');
        expect(teamEditorSource).toContain('data-team-stat-field=');

        // The player stat editor renderEditor function must also normalize field keys
        const playerEditorSource = pageSource.slice(playerEditorStart);
        expect(playerEditorSource).toContain('normalizeStatKey(field.fieldName)');
        expect(playerEditorSource).toContain('data-stat-field=');
    });
});

it('preserves distinct classic keys, first resolved label and noneditable counts through DNP', () => {
    const savedStats = { pts: 12, qa_touch: 4, qa__touch: 7, qatouch: 0, retired_count: 17 };
    const resolvedConfig = { columns: ['PTS', 'Points', 'QA_TOUCH', 'QA__TOUCH', 'QATOUCH'] };
    const statFields = resolvePostGameStatFields({ resolvedConfig, statsMap: { p: savedStats } });
    expect(statFields.map(f => f.fieldName)).toEqual(['pts', 'qa_touch', 'qa__touch', 'qatouch', 'fouls']);
    expect(buildCompletedGamePlayerStatsPayload({ savedStats, statFields, didNotPlay: true }).stats)
        .toEqual({ pts: 0, qa_touch: 0, qa__touch: 0, qatouch: 0, retired_count: 17, fouls: 0 });
});

describe('Classic source proof', () => {
    const privateDef = { id: 'qa_touch', visibility: 'private', scope: 'player' };
    function verify(publicRow, privateRow, rawDefinitions, proposed) {
        const resolvedConfig = { columns: ['PTS', 'QA_TOUCH'], statDefinitions: rawDefinitions };
        const statFields = resolvePostGameStatFields({ resolvedConfig, statsMap: { p: publicRow } });
        return verifiedPlayerSplit({ publicRow, privateRow, rawDefinitions, resolvedConfig, statFields, proposed });
    }
    it('accepts one explicit private base alongside a column but rejects masked conflicts before creation', () => {
        expect(verify({ pts: 4 }, {}, [privateDef], { pts: 5, qa_touch: 9, fouls: 0 }))
            .toEqual({ publicStats: { pts: 5, fouls: 0 }, privateStats: { qa_touch: 9 } });
        for (const conflict of [privateDef, { id: 'QA_-TOUCH' }, { ...privateDef, scope: 'team' },
            { ...privateDef, formula: 'pts + pts' }, { ...privateDef, visibility: 'public' }]) {
            for (const defs of [[privateDef, conflict], [conflict, privateDef]]) {
                expect(verify({ pts: 4 }, {}, defs)).toBeNull();
                expect(verify({ pts: 4 }, { qa_touch: 7 }, defs)).toBeNull();
            }
        }
    });
    it('refuses unknown, overlapping, reclassified, lost or changed carry keys', () => {
        expect(verify({}, { unknown: 1 }, [privateDef])).toBeNull();
        expect(verify({ qa_touch: 4 }, { qa_touch: 7 }, [privateDef])).toBeNull();
        expect(verify({ qa_touch: 4 }, {}, [privateDef])).toBeNull();
        expect(verify({}, { qa_touch: 7 }, [])).toBeNull();
        for (const proposed of [{}, { other: 17 }, { retired: 0 }]) {
            expect(verify({ retired: 17 }, {}, [], { ...proposed, pts: 5, qa_touch: 1, fouls: 0 })).toBeNull();
        }
    });
    it('refuses invalid count identities in either panel', () => {
        for (const stats of [{ '': 1 }, { 'x-y': 1 }, { __reserved__: 4 }, { ['a'.repeat(1501)]: 2 },
            { x: Number.MAX_SAFE_INTEGER + 1 }, { X: 2, x: 3 }]) {
            expect(verify(stats, {}, [])).toBeNull();
            expect(canEditTeamCounts(stats, resolvePostGameTeamStatFields({ teamStats: stats }))).toBe(false);
        }
    });
    it('discovers exact keys and keeps first team labels', () => {
        const stats = { x: 0, x_y: 3, x__y: 4, xy: 1 };
        for (const columns of [undefined, [], ['X', 'XY', 'X_Y', 'X__Y']]) {
            const fields = resolvePostGameStatFields({ resolvedConfig: { columns }, statsMap: { p: stats } });
            expect(fields.map(f => f.fieldName).sort()).toEqual(['fouls', 'x', 'x__y', 'x_y', 'xy']);
        }
        const resolvedConfig = { statDefinitions: ['First', 'Second'].map(label => ({ id: 'xy', label, scope: 'team' })) };
        expect(resolvePostGameTeamStatFields({ resolvedConfig, teamStats: stats })[0]).toEqual({ fieldName: 'xy', label: 'First' });
    });
});
