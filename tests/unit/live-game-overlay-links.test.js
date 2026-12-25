import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
    legacyPlayerHref, legacyTeamHref, rosterPlayerHref, scoreboardTeamHrefs, setLinkedText
} from '../../js/live-game-overlay-links.js';

describe('overlay links to legacy pages', () => {
    it('builds encoded links and rejects unusable ids', () => {
        expect(legacyTeamHref('team 1&x')).toBe('team.html#teamId=team%201%26x');
        expect(legacyPlayerHref('team-1', 'p#1')).toBe('player.html#teamId=team-1&playerId=p%231');
        for (const id of ['', '  ', '.', '..', 'a/b', null, undefined, 7]) {
            expect(legacyTeamHref(id)).toBeNull();
            expect(legacyPlayerHref('team-1', id)).toBeNull();
            expect(legacyPlayerHref(id, 'p1')).toBeNull();
        }
    });

    it('links only players on the tracked roster', () => {
        const roster = new Map([['p1', {}], ['player-0', {}]]);
        expect(rosterPlayerHref('team-1', 'p1', roster)).toBe('player.html#teamId=team-1&playerId=p1');
        expect(rosterPlayerHref('team-1', 'opponent', roster)).toBeNull();
        expect(rosterPlayerHref('team-1', 'player-0', roster)).toBeNull();
        expect(rosterPlayerHref('', 'p1', roster)).toBeNull();
        expect(rosterPlayerHref('team-1', 'p1', undefined)).toBeNull();
    });

    it('puts each team link on the side where its name appears', () => {
        const tracked = 'team.html#teamId=team-1';
        const opponent = 'team.html#teamId=team-2';
        expect(scoreboardTeamHrefs('team-1', { isHome: true, opponentTeamId: 'team-2' })).toEqual({ home: tracked, away: opponent });
        expect(scoreboardTeamHrefs('team-1', { isHome: true })).toEqual({ home: tracked, away: null });
        expect(scoreboardTeamHrefs('team-1', { isHome: false, scoreOrientation: 'venue', opponentTeamId: 'team-2' }))
            .toEqual({ home: opponent, away: tracked });
        expect(scoreboardTeamHrefs('', { opponentTeamId: 'team-2' })).toEqual({ home: null, away: null });
    });

    it('renders text safely and keeps an unchanged link node', () => {
        const { document } = new JSDOM('<div id="name">Home</div>').window;
        const name = document.querySelector('#name');
        setLinkedText(name, '<b>Vipers</b>', 'team.html#teamId=team-1', document);
        const link = name.querySelector('a');
        expect(link.textContent).toBe('<b>Vipers</b>');
        expect(name.querySelector('b')).toBeNull();
        expect([link.target, link.rel]).toEqual(['_blank', 'noopener']);
        setLinkedText(name, '<b>Vipers</b>', 'team.html#teamId=team-1', document);
        expect(name.querySelector('a')).toBe(link);
        setLinkedText(name, 'Vipers', null, document);
        expect(name.innerHTML).toBe('Vipers');
    });
});
