import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAnalyticsContext, sanitizeAnalyticsEvent } from '../../js/analytics.js';

describe('Classic Analytics context', () => {
    it('uses literal titles, fixed templates and separately sanitized campaigns', () => {
        expect(buildAnalyticsContext(
            'https://allplays.ai/about.html?utm_source=newsletter&utm_campaign=spring-2026&gclid=abc',
            'https://www.allplays.ai/app/teams/home/games/settings?utm_medium=email'
        )).toEqual({
            page_location: 'https://allplays.ai/about.html?utm_source=newsletter&utm_campaign=spring-2026',
            page_referrer: 'https://www.allplays.ai/app/teams/:teamId/games/:gameId?utm_medium=email',
            page_title: 'ALL PLAYS — About & Leadership'
        });
    });

    it('drops duplicate and encoded campaigns, includes only exact whole routes', () => {
        expect(buildAnalyticsContext(
            'https://www.allplays.ai/teams/home/games/settings/more?utm_source=email&%75tm_source=email&utm_medium=%65mail',
            'https://share.allplays.ai/watch?utm_source=email'
        )).toMatchObject({
            page_location: 'https://www.allplays.ai/:unknown',
            page_referrer: 'https://share.allplays.ai/watch'
        });
    });

    it('drops copied campaign values in either direction', () => {
        expect(buildAnalyticsContext(
            'https://allplays.ai/?utm_medium=email&private=%53UMMER',
            'https://www.allplays.ai/players/%65mail?utm_campaign=summer&other=email'
        )).toMatchObject({
            page_location: 'https://allplays.ai/',
            page_referrer: 'https://www.allplays.ai/players/:playerId'
        });
    });
});

describe('Classic Analytics event copies', () => {
    it('copies valid data only and does not invoke getters', () => {
        const source = { sport: 'soccer' };
        const result = sanitizeAnalyticsEvent('game_finished', source);
        source.sport = 'basketball';
        expect(result).toEqual({ sport: 'soccer' });
        let invoked = false;
        const getter = { get role() { invoked = true; return 'coach'; } };
        expect(sanitizeAnalyticsEvent('login', getter)).toBeNull();
        expect(invoked).toBe(false);
        for (const details of [
            { role: 'owner' }, { page_location: '/' }, { [Symbol()]: 'coach' },
            Object.create({ role: 'coach' }), new Proxy({}, { ownKeys() { throw Error(); } })
        ]) expect(sanitizeAnalyticsEvent('login', details)).toBeNull();
        expect(sanitizeAnalyticsEvent('scroll', {})).toBeNull();
        expect(sanitizeAnalyticsEvent('login', {})).toEqual({});
    });
});

describe('Analytics allowlists', () => {
    it.each([
        ['http://allplays.ai/watch', ''],
        ['https://outside.example.test/player-card', ''],
        ['https://user:password@allplays.ai/team.html', ''],
        ['https://@allplays.ai/team.html', ''],
        ['https:allplays.ai/watch', ''],
        ['', ''],
        ['https://share.allplays.ai/report?utm_medium=email', 'https://share.allplays.ai/report'],
        ['https://www.allplays.ai/anything-here', 'https://www.allplays.ai/:unknown'],
        ['https://allplays.ai/app/schedule/home/%2Ffoo', 'https://allplays.ai/app/schedule/:teamId/:eventId']
    ])('sanitizes referrer %s', (referrer, safe) => {
        expect(buildAnalyticsContext('https://allplays.ai/', referrer).page_referrer).toBe(safe);
    });

    it('accepts exactly 64 literal ASCII characters, and drops isolated click IDs and copied external query values', () => {
        const boundary = 'test-'.repeat(12) + 'test';
        expect(boundary).toHaveLength(64);
        expect(buildAnalyticsContext(
            'https://allplays.ai/?utm_campaign=' + boundary + '&utm_term=' + boundary + 's&utm_medium=email' +
            '&utm_content=2026&utm_source=%XX&gclid=synthetic#utm_term=soccer',
            'http://outside.example.test/watch?private=%45mail'
        ).page_location).toBe('https://allplays.ai/?utm_campaign=' + boundary);
    });

    it('covers all names and every value in each explicit enum', () => {
        for (const name of [
            'sign_up', 'login', 'invite_accepted', 'team_created', 'game_scheduled', 'rsvp_sent', 'tracking_started',
            'game_finished', 'live_game_watched', 'replay_watched', 'ai_used', 'share_link_copied'
        ]) expect(sanitizeAnalyticsEvent(name, {})).toEqual({});
        for (const [field, values] of Object.entries({
            sport: ['basketball', 'soccer'], role: ['coach', 'parent', 'fan'], tracker: ['standard', 'basketball'],
            ai_feature: ['answer', 'import'], share_kind: ['game', 'team', 'replay']
        })) for (const value of values) {
            expect(sanitizeAnalyticsEvent('login', { [field]: value })).toEqual({ [field]: value });
            expect(sanitizeAnalyticsEvent('login', { [field]: value.toUpperCase() })).toBeNull();
        }
    });
});


it('retains the fixed titles for all 31 unchanged legacy tag sites', () => {
    const pages = [
        ...readdirSync('.').filter((path) => path.endsWith('.html')),
        ...readdirSync('beta', { recursive: true }).filter((path) => path.endsWith('.html')).map((path) => 'beta/' + path)
    ];
    const tagged = pages.map((path) => [path, readFileSync(path, 'utf8')])
        .filter(([, html]) => html.includes('G-3J13LHWFT3'));
    expect(tagged).toHaveLength(31);
    for (const [path, html] of tagged) {
        const title = html.match(/<title>(.*?)<\/title>/i)[1].replaceAll('&amp;', '&');
        expect(html.match(/G-3J13LHWFT3/g)).toHaveLength(2);
        expect(buildAnalyticsContext('https://allplays.ai/' + path, '').page_title).toBe(title);
    }
});
