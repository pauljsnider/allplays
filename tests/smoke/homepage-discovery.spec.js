import { expect, test } from '@playwright/test';
import { assertPageBootsWithoutFatalErrors } from './helpers/boot-path.js';

async function installHomepageModuleMocks(page, { authenticatedUser = null, holdAuthenticatedUser = false, holdDiscovery = false } = {}) {
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === 'cdn.tailwindcss.com') {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    window.tailwind = { config: {} };
                    document.head.insertAdjacentHTML('beforeend', '<style>.hidden{display:none!important}@media(min-width:768px){.md\\\\:flex{display:flex!important}.md\\\\:hidden{display:none!important}}@media(max-width:767px){.md\\\\:flex{display:none!important}}</style>');
                `
            });
            return;
        }

        if (url.pathname.endsWith('/js/auth.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    export function checkAuth(callback) {
                        const user = ${JSON.stringify(authenticatedUser)};
                        if (${holdAuthenticatedUser}) {
                            window.__releaseHomepageAuth = () => setTimeout(() => callback(user), 0);
                            return;
                        }
                        callback(user);
                    }
                    export function getRedirectUrl(user) {
                        return user?.parentOf?.length ? 'parent-dashboard.html' : 'dashboard.html';
                    }
                `
            });
            return;
        }

        if (url.pathname.endsWith('/js/telemetry.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: 'export function trackEvent() {}'
            });
            return;
        }

        if (url.pathname.endsWith('/js/global-search.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: 'export function setupHeaderSearch() {}'
            });
            return;
        }

        if (url.pathname.endsWith('/js/public-homepage-games.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    export async function getPublicHomepageGames() {
                        if (${holdDiscovery}) {
                            await new Promise((resolve) => {
                                window.__releaseHomepageDiscovery = resolve;
                            });
                        }
                        return {
                          partial: true,
                          partialCategories: ['live', 'replays'],
                          live: [{
                            id: 'smoke-live-1',
                            teamId: 'smoke-team-live',
                            opponent: 'Falcons',
                            date: '2026-04-10T23:00:00.000Z',
                            homeScore: 21,
                            awayScore: 17,
                            liveViewerCount: 3,
                            liveStatus: 'live',
                            team: { id: 'smoke-team-live', name: 'Smoke Tigers', photoUrl: '' }
                          }],
                          upcoming: [{
                            id: 'smoke-upcoming-1',
                            teamId: 'smoke-team-upcoming',
                            opponent: 'Owls',
                            date: '2026-04-11T20:30:00.000Z',
                            status: 'scheduled',
                            liveStatus: 'scheduled',
                            team: { id: 'smoke-team-upcoming', name: 'Smoke Panthers', photoUrl: '' }
                          }],
                          replays: [{
                            id: 'smoke-replay-1',
                            teamId: 'smoke-team-replay',
                            opponent: 'Bears',
                            date: '2026-04-09T01:15:00.000Z',
                            homeScore: 44,
                            awayScore: 41,
                            liveStatus: 'completed',
                            team: { id: 'smoke-team-replay', name: 'Smoke Wolves', photoUrl: '' }
                          }]
                        };
                    }
                `
            });
            return;
        }

        await route.continue();
    });
}

async function assertResolvedDiscoverySection(page, selector, { emptyText, linkPattern, ctaPattern }) {
    const section = page.locator(selector);
    await expect(section).not.toContainText(/Loading (games|replays)\.\.\./, { timeout: 15000 });
    await expect(section).not.toContainText(/Unable to load/i);

    const cards = section.locator('a[href^="live-game-overlay.html?teamId="]');
    if (await cards.count()) {
        const firstCard = cards.first();
        await expect(firstCard).toHaveAttribute('href', linkPattern);
        await expect(firstCard).toContainText(ctaPattern);
        return;
    }

    await expect(section).toHaveText(emptyText);
}

test('homepage resolves live/upcoming and replay discovery cards', async ({ page, baseURL }) => {
    await installHomepageModuleMocks(page);

    await assertPageBootsWithoutFatalErrors(page, {
        baseURL,
        path: '/',
        titlePatterns: [/ALL PLAYS/i],
        readySelectors: ['#live-games-list', '#past-games-list']
    });

    await assertResolvedDiscoverySection(page, '#live-games-list', {
        emptyText: 'No upcoming live games scheduled',
        linkPattern: /^live-game-overlay\.html\?teamId=[^&]+&gameId=[^&]+$/,
        ctaPattern: /Watch Now|View Details/
    });
    await expect(page.locator('#live-games-list')).toContainText('Smoke Tigers');
    await expect(page.locator('#live-games-list')).toContainText('Smoke Panthers');
    await expect(page.locator('#live-games-list')).toContainText('Some live or upcoming games may be missing.');
    await expect(page.locator('#live-games-list a[href="live-game-overlay.html?teamId=smoke-team-live&gameId=smoke-live-1"]')).toHaveCount(1);
    await expect(page.locator('#live-games-list a[href="live-game-overlay.html?teamId=smoke-team-upcoming&gameId=smoke-upcoming-1"]')).toHaveCount(1);

    await assertResolvedDiscoverySection(page, '#past-games-list', {
        emptyText: 'No recent replays available',
        linkPattern: /^live-game-overlay\.html\?teamId=[^&]+&gameId=[^&]+&replay=true$/,
        ctaPattern: /Watch Replay/
    });
    await expect(page.locator('#past-games-list')).toContainText('Smoke Wolves');
    await expect(page.locator('#past-games-list')).toContainText('Some recent replays may be missing.');
    await expect(page.locator('#past-games-list a[href="live-game-overlay.html?teamId=smoke-team-replay&gameId=smoke-replay-1&replay=true"]')).toHaveCount(1);
});


test('homepage hydrates parent header and hero CTA after asynchronous auth', async ({ page, baseURL }) => {
    await installHomepageModuleMocks(page, {
        authenticatedUser: {
            uid: 'parent-smoke',
            parentOf: [{ teamId: 'smoke-team-live', playerId: 'smoke-player-1' }]
        },
        holdAuthenticatedUser: true
    });

    await page.goto(new URL('/', baseURL).toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.__releaseHomepageAuth === 'function');

    await expect(page.locator('#nav-signin-desktop')).toBeVisible();
    await expect(page.locator('#nav-cta-desktop')).toHaveText('Get Started');
    await expect(page.locator('#hero-cta')).toHaveText('Request Access');

    await page.evaluate(() => window.__releaseHomepageAuth());

    await expect(page.locator('#hero-cta')).toHaveText('Go to Dashboard');
    await expect(page.locator('#hero-cta')).toHaveAttribute('href', 'parent-dashboard.html');
    await expect(page.locator('#nav-my-players-desktop')).toBeVisible();
    await expect(page.locator('#nav-my-players-mobile')).not.toHaveClass(/\bhidden\b/);
    await expect(page.locator('#nav-signin-desktop')).toBeHidden();
    await expect(page.locator('#nav-signin-mobile')).toBeHidden();
    await expect(page.locator('#nav-cta-desktop')).toBeHidden();
    await expect(page.locator('#nav-cta-mobile')).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#mobile-menu-btn').click();
    await expect(page.locator('#nav-my-players-mobile')).toBeVisible();
    await expect(page.locator('#nav-signin-mobile')).toBeHidden();
    await expect(page.locator('#nav-cta-mobile')).toBeHidden();
});

async function assertMobileRoleDestinations(page, { adminHref }) {
    await expect(page.locator('#mobile-menu')).toBeVisible();
    await expect(page.locator('#nav-my-teams-mobile')).toBeVisible();
    await expect(page.locator('#nav-my-teams-mobile')).toHaveAttribute('href', 'dashboard.html');
    await expect(page.locator('#nav-signin-mobile')).toBeHidden();

    if (adminHref) {
        await expect(page.locator('#nav-cta-mobile')).toBeVisible();
        await expect(page.locator('#nav-cta-mobile')).toHaveText('Admin Dashboard');
        await expect(page.locator('#nav-cta-mobile')).toHaveAttribute('href', adminHref);
    } else {
        await expect(page.locator('#nav-cta-mobile')).toBeHidden();
    }
}

for (const role of [
    { name: 'coach', user: { uid: 'coach-smoke', coachOf: ['smoke-team-live'] }, adminHref: null },
    { name: 'admin', user: { uid: 'admin-smoke', isAdmin: true }, adminHref: 'admin.html' }
]) {
    test(`homepage keeps ${role.name} destinations after discovery loading`, async ({ page, baseURL }) => {
        await installHomepageModuleMocks(page, {
            authenticatedUser: role.user,
            holdAuthenticatedUser: true,
            holdDiscovery: true
        });

        await page.goto(new URL('/', baseURL).toString(), { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof window.__releaseHomepageAuth === 'function');
        await page.waitForFunction(() => typeof window.__releaseHomepageDiscovery === 'function');

        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('#mobile-menu-btn').click();
        await expect(page.locator('#nav-signin-mobile')).toBeVisible();
        await expect(page.locator('#nav-my-teams-mobile')).toBeHidden();
        await expect(page.locator('#nav-cta-mobile')).toBeVisible();
        await expect(page.locator('#nav-cta-mobile')).toHaveText('Get Started');

        await page.evaluate(() => window.__releaseHomepageAuth());

        await expect(page.locator('#hero-cta')).toHaveAttribute('href', 'dashboard.html');
        await expect(page.locator('#live-games-list')).toContainText('Loading games...');
        await page.locator('#mobile-menu-btn').click();
        await assertMobileRoleDestinations(page, role);

        await page.setViewportSize({ width: 1280, height: 720 });
        await expect(page.locator('#nav-my-teams-desktop')).toBeVisible();
        if (role.adminHref) {
            await expect(page.locator('#nav-cta-desktop')).toHaveText('Admin Dashboard');
            await expect(page.locator('#nav-cta-desktop')).toHaveAttribute('href', role.adminHref);
        }

        await page.evaluate(() => window.__releaseHomepageDiscovery());
        await expect(page.locator('#live-games-list')).not.toContainText('Loading games...', { timeout: 15000 });
        await expect(page.locator('#hero-cta')).toHaveAttribute('href', 'dashboard.html');
        await expect(page.locator('#nav-my-teams-desktop')).toBeVisible();
        await expect(page.locator('#nav-signin-desktop')).toBeHidden();
        if (role.adminHref) {
            await expect(page.locator('#nav-cta-desktop')).toBeVisible();
            await expect(page.locator('#nav-cta-desktop')).toHaveText('Admin Dashboard');
            await expect(page.locator('#nav-cta-desktop')).toHaveAttribute('href', role.adminHref);
        } else {
            await expect(page.locator('#nav-cta-desktop')).toBeHidden();
        }

        await page.setViewportSize({ width: 390, height: 844 });
        await assertMobileRoleDestinations(page, role);
    });
}
