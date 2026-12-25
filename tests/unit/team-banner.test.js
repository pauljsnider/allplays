// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { getTeamBannerUrl, prependTeamBanner } from '../../js/team-banner.js';

describe('team banner', () => {
    it.each([null, 42, '', 'bad URL', 'data:image/png;base64,abc', 'javascript:alert(1)', 'https://u:p@example.test/a'])(
        'ignores %s without substituting the team logo or a storage path',
        (bannerUrl) => {
            const header = document.createElement('header');
            expect(getTeamBannerUrl(bannerUrl)).toBeNull();
            prependTeamBanner(header, { bannerUrl, photoUrl: 'https://example.test/logo.png', bannerPath: 'private' });
            expect(header.childElementCount).toBe(0);
        }
    );

    it('keeps the banner separate from header content and removes both image layers on error', () => {
        const header = document.createElement('header');
        header.innerHTML = '<h1>Comets</h1>';
        const bannerUrl = 'https://example.test/img%2Fteam.jpg?alt=media&revision=2';
        prependTeamBanner(header, { name: 'Comets <FC>', bannerUrl });
        const [backdrop, photo] = header.querySelectorAll('img');
        expect(backdrop.alt).toBe('');
        expect(photo.alt).toBe('Comets <FC> team banner');
        expect(photo.src).toBe(bannerUrl);
        expect(header.querySelector('fc')).toBeNull();
        photo.dispatchEvent(new Event('error'));
        expect(header.innerHTML).toBe('<h1>Comets</h1>');
    });
});
