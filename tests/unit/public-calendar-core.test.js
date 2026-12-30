import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
    buildPublicGamesIcs,
    canExposeEmptyPublicFeed,
    isPublicFanGame,
    normalizePublicCalendarTeamId,
    stablePublicGameUid
} = require('../../functions/public-calendar-core.cjs');

describe('public games calendar feed helpers', () => {
    it('accepts canonical slash-free team IDs with supported punctuation', () => {
        expect(normalizePublicCalendarTeamId(' team 1.blue:varsity ')).toBe('team 1.blue:varsity');
        expect(normalizePublicCalendarTeamId('team/1')).toBe('');
        expect(normalizePublicCalendarTeamId('x'.repeat(129))).toBe('');
        expect(normalizePublicCalendarTeamId({ toString: () => 'team-1' })).toBe('');
    });

    it('includes only public games and excludes practices, private events, and member-only fields', () => {
        const team = { name: 'Wildcats', isPublic: true };
        const ics = buildPublicGamesIcs({
            teamId: 'team-1',
            team,
            now: new Date('2026-05-09T01:18:00Z'),
            games: [
                {
                    id: 'game-1',
                    type: 'game',
                    date: '2026-06-01T18:00:00Z',
                    opponent: 'Tigers',
                    location: 'Main Gym, Court 1',
                    notes: 'Member-only scouting note',
                    assignments: [{ role: 'Book', value: 'Sam' }],
                    rsvpSummary: { going: 8 }
                },
                {
                    id: 'practice-1',
                    type: 'practice',
                    date: '2026-06-02T18:00:00Z',
                    opponent: 'Practice Squad'
                },
                {
                    id: 'private-1',
                    type: 'game',
                    visibility: 'private',
                    date: '2026-06-03T18:00:00Z',
                    opponent: 'Secret Opponent'
                }
            ]
        });

        expect(ics).toContain('BEGIN:VCALENDAR');
        expect(ics).toContain('BEGIN:VEVENT');
        expect(ics).toContain('UID:game-1-team-1@allplays-public-games');
        expect(ics).toContain('SUMMARY:Wildcats vs Tigers');
        expect(ics).toContain('LOCATION:Main Gym\\, Court 1');
        expect(ics).not.toContain('Practice Squad');
        expect(ics).not.toContain('Secret Opponent');
        expect(ics).not.toContain('Member-only scouting note');
        expect(ics).not.toContain('Book');
        expect(ics).not.toContain('rsvp');
    });

    it('allows explicitly shareable games for private teams without allowing private games', () => {
        const privateTeam = { name: 'Wildcats', isPublic: false };

        expect(isPublicFanGame(privateTeam, {
            id: 'game-1',
            type: 'game',
            visibility: 'public',
            date: '2026-06-01T18:00:00Z'
        })).toBe(true);

        expect(isPublicFanGame(privateTeam, {
            id: 'game-2',
            type: 'game',
            date: '2026-06-01T18:00:00Z'
        })).toBe(false);
    });

    it('keeps active public teams subscribable before games are added', () => {
        const ics = buildPublicGamesIcs({
            teamId: 'team-1',
            team: { name: 'Wildcats', isPublic: true, active: true },
            now: new Date('2026-05-09T01:18:00Z'),
            games: []
        });

        expect(canExposeEmptyPublicFeed({ isPublic: true, active: true })).toBe(true);
        expect(canExposeEmptyPublicFeed({ active: true })).toBe(false);
        expect(canExposeEmptyPublicFeed({ isPublic: true, active: false })).toBe(false);
        expect(canExposeEmptyPublicFeed({ isPublic: false, active: true })).toBe(false);
        expect(ics).toContain('BEGIN:VCALENDAR');
        expect(ics).toContain('END:VCALENDAR');
        expect(ics).not.toContain('BEGIN:VEVENT');
    });

    it('runs the public feed function with the configured calendar runtime', () => {
        const source = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
        const handlerSource = readFileSync(new URL('../../functions/public-calendar-feed-handler.cjs', import.meta.url), 'utf8');
        const feedStart = source.indexOf('exports.publicTeamGamesIcs = functions');
        const feedEnd = source.indexOf('async function getCalendarTokenSnapshot', feedStart);
        const publicFeedSource = source.slice(feedStart, feedEnd);

        expect(source).toContain('exports.publicTeamGamesIcs = functions\n  .runWith(fetchCalendarRuntime)');
        expect(publicFeedSource).toContain('createPublicCalendarFeedHandler({');
        expect(publicFeedSource).toContain('checkRateLimit: checkPublicCalendarFeedRateLimit');
        expect(publicFeedSource).toContain('getGamesSnapshot: (teamId) => getCalendarFeedGamesQuery(teamId).get()');
        expect(handlerSource).toContain('normalizePublicCalendarTeamId(req.query?.teamId)');
        expect(handlerSource).toContain("res.set('Content-Disposition', 'inline; filename=\"allplays-public-games.ics\"')");
        expect(handlerSource).not.toContain('filename="${teamId}');
        expect(handlerSource).toContain('games.filter((game) => isPublicFanGame(team, game))');
        expect(handlerSource).toContain('buildPublicGamesIcs({ teamId, team, games: publicGames })');
        expect(handlerSource).toContain('!canExposeEmptyPublicFeed(team)');
        expect(publicFeedSource).not.toContain("firestore.collection(`teams/${teamId}/games`).get()");
    });

    it('uses stable public game UIDs', () => {
        const game = { id: 'game-123', date: '2026-06-01T18:00:00Z', opponent: 'Tigers' };

        expect(stablePublicGameUid('team-1', game)).toBe(stablePublicGameUid('team-1', game));
        expect(stablePublicGameUid('team-1', game)).toBe('game-123-team-1@allplays-public-games');
    });
});

it.each([
    ['   ', '  Linked, Inc; A\\B  ', 'Linked\\, Inc\\; A\\\\B'],
    ['  Explicit ', 'Linked', 'Explicit'],
    [undefined, ' Linked ', 'Linked'],
    ['\u2003', '\u202f', 'TBD']
])('changes only the matchup summary in both feeds (%j, %j)', (opponent, opponentTeamName, escaped) => {
    const { buildTeamCalendarIcs } = require('../../functions/team-calendar-feed-core.cjs');
    const team = { name: 'Managed', isPublic: true };
    const now = new Date('2026-07-01T12:00:00Z');
    const raw = { type: 'game', id: 'same-game', date: now, opponent, opponentTeamName };
    const rawWithoutId = { ...raw, id: undefined, date: new Date('2026-07-02T12:00:00Z') };
    const inputs = [
        raw, rawWithoutId, { ...raw, id: 'named', title: 'Named Event' },
        { ...raw, id: 'practice', type: 'practice', title: 'Practice Label' },
        { ...raw, id: 'private', visibility: 'private', opponent: 'Private Label' },
        { ...raw, id: 'deleted', deleted: true }
    ];
    const publicIcs = games => buildPublicGamesIcs({ teamId: 'team-1', team, games, now });
    const teamIcs = events => buildTeamCalendarIcs({ teamId: 'team-1', team, events, now });
    const comparison = inputs.map((game, index) => index < 3 ? { ...game, opponent: 'Placeholder' } : game);
    for (const build of [publicIcs, teamIcs]) {
        const ics = build(inputs);
        // Replacing only the changed summary leaves dates, identifiers (including ID-less
        // fallback), status, and all visibility controls identical.
        const comparisonIcs = build(comparison).replaceAll('SUMMARY:Managed vs Placeholder', `SUMMARY:Managed vs ${escaped}`);
        expect(ics).toBe(build === publicIcs
            ? comparisonIcs.replace(stablePublicGameUid('team-1', comparison[1]), stablePublicGameUid('team-1', rawWithoutId))
            : comparisonIcs);
        expect(ics).toContain(`SUMMARY:Managed vs ${escaped}`);
    }
    expect(publicIcs(inputs)).not.toMatch(/Private Label|Practice Label/);
    expect(teamIcs(inputs)).toContain('SUMMARY:Named Event');
    expect(teamIcs(inputs)).toContain('SUMMARY:Practice Label');
});
