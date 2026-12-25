// Accept only display URLs, including when a manager read returns the raw team document.
export function getTeamBannerUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
            ? url.href
            : null;
    } catch {
        return null;
    }
}

export function prependTeamBanner(header, team) {
    const src = getTeamBannerUrl(team?.bannerUrl);
    if (!src) return;

    const banner = document.createElement('div');
    banner.className = 'ap-team-banner';
    const photo = document.createElement('img');
    photo.decoding = 'async';
    photo.referrerPolicy = 'no-referrer';
    const backdrop = photo.cloneNode();
    backdrop.alt = '';
    photo.alt = team.name ? `${team.name} team banner` : 'Team banner';
    photo.addEventListener('error', () => banner.remove(), { once: true });
    banner.append(backdrop, photo);
    header.prepend(banner);
    photo.src = src;
    backdrop.src = src;
}
