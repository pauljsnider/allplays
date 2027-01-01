import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { isLocallyEligible as server } from '../../functions/final-game-correction.cjs';
import { hasTeamAdminAccess } from '../../functions/team-admin-access-core.cjs';
import { correctionGrant, isLocallyEligible, validDraft } from '../../js/final-game-correction.js';
import { FINAL_GAME_CORRECTIONS_ENABLED } from '../../js/launch-features.js';

test('ships off', () => expect(FINAL_GAME_CORRECTIONS_ENABLED).toBe(false));

test('matches begin across raw document variants', () => {
    const game = { status: ' Final ', awayScore: 0, homeScore: Number.MAX_SAFE_INTEGER };
    const ids = { teamId: 't', gameId: 'g' };
    const fields = 'type id teamId gameId status liveStatus isCancelled deleted isDeleted homeScore awayScore badgeScoreControl trackingEngine sharedGameId sharedGamePath _sharedGamePath diamondSharedGamePath isSharedGame isPublicProjection diamondProjectionX diamondSource sharedScheduleId diamondScorebookInstanceId diamondInstanceId activationId diamondLifecycle diamondStatConfigSnapshotHash diamondPublicTeamStats diamondRevision diamondAiState diamondHighlightClipsRevision diamondHighlightClipsEffectKey trackingEngineActivatedAt trackingEngineActivatedBy trackingEngineRevision'.split(' ');
    for (const field of fields) {
        for (const value of [null, '', false, true, -1, 0, '0', 0.1, 2**53, 'game', ' Completed ', 'LIVE', 'deLeted', ' Cancelled ', 'canceled', ' diamond-v2 ']) {
            const raw = { ...game, [field]: value };
            expect(isLocallyEligible(raw, ids)).toBe(server(raw, ids));
        }
    }
    for (const gameId of ['shared_g','sharedh_g','shared::g','__x__','é'.repeat(750),'é'.repeat(751),'..','x/y']) {
        const target = { ...ids, gameId };
        expect(isLocallyEligible(game, target)).toBe(server(game, target));
    }
});

test('rejects whole malformed drafts; preserves exact safe keys', () => {
    const row = { playerId: 'p', stats: { team_touch: 0, teamtouch: 2 }, didNotPlay: false, timeMs: null };
    const data = { revision: 'opaque', expiresAt: Date.now()+60000, homeScore: 2, awayScore: 4,
        scoreOrientation: null, scoreEditable: false, teamScoreField: null, opponentScoreField: null,
        players: [row], teamStats: {} };
    expect(validDraft(data)).toBe(true);
    for (const key of Object.keys(data)) {
        const copy = { ...data };
        delete copy[key];
        expect(validDraft(copy)).toBe(false);
    }
    for (const players of [[], Array(1), [row,row], [Object.create(row)], ...[
        { timeMs: -1 }, { playerId: '/' }, { didNotPlay: true }, { stats: new Date() }, { stats: {} },
        { stats: { pts: '1' } }, { stats: { pts: 2**53 } }
    ].map(change => [{ ...row, ...change }])]) expect(validDraft({ ...data, players })).toBe(false);
    for (const change of [{ revision: ' ' }, { expiresAt: Date.now() }, { teamScoreField: 'homeScore' },
        { scoreEditable: true, teamScoreField: 'awayScore', opponentScoreField: 'awayScore' }]) {
        expect(validDraft({ ...data, ...change })).toBe(false);
    }
    const source = readFileSync('functions/final-game-correction-stats.cjs','utf8');
    const safe = Function(source.slice(0, source.indexOf('function normalize(')) + 'return safeKey')();
    for (const word of source.match(/[a-zA-Z]+/g)) {
        for (const key of [word, word.toUpperCase(), word + '.', 'Opponent ' + word, word + '_x']) {
            expect(validDraft({ ...data, teamStats: { [key]: 0 } }), key).toBe(safe(key));
        }
    }
});

test('correction grant intersects Classic and callable without a profile override', () => {
    const source = readFileSync('game.html','utf8');
    const classic = Function('return ' + source.slice(source.indexOf('function hasClassicTeamManagerGrant('),
        source.indexOf('function hasFreshCanonicalReportRead(')))();
    const email = 'manager@example.invalid';
    const user = { uid: 'manager', email, emailVerified: true, isAdmin:true };
    for (const ownerId of [undefined,null,'',user.uid,'other',' manager','/']) {
        for (const ownerEmail of [undefined, email, email.toUpperCase(), ' '+email, null, 1]) {
            for (const ownerEmailLower of [email,'other',null,'']) {
                for (const adminEmails of [null,[],[email],[' '+email+' '],['  '+email]]) {
                    const team = JSON.parse(JSON.stringify({ ownerId, ownerEmail, ownerEmailLower, adminEmails }));
                    expect(!!correctionGrant(team,user,classic)).toBe(classic(team,user) &&
                        hasTeamAdminAccess({ team, uid:user.uid, email }));
                }
            }
        }
    }
});
