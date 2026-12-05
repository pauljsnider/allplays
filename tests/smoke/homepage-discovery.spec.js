import { expect, test } from '@playwright/test';
import { assertPageBootsWithoutFatalErrors } from './helpers/boot-path.js';

async function installHomepageModuleMocks(page) {
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/js/auth.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    export function checkAuth(callback) { callback(null); }
                    export function getRedirectUrl() { return 'dashboard.html'; }
                `
            });
            return;
        }

        if (url.pathname.endsWith('/js/utils.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    function toDate(value) { return value?.toDate ? value.toDate() : new Date(value); }
                    export function renderHeader(container) { if (container) container.textContent = 'guest'; }
                    export function formatDate(value) { return toDate(value).toLocaleDateString('en-US', { timeZone: 'UTC' }); }
                    export function formatTime(value) { return toDate(value).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }); }
                `
            });
            return;
        }

        if (url.pathname.endsWith('/js/public-homepage-games.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    export async function getPublicHomepageGames() {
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

async function installAuthenticatedHomepageMocks(page, { user, redirectUrl, authDelayMs = 80, gamesDelayMs = 150 }) {
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());

        if (url.pathname.endsWith('/js/auth.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    const mockUser = ${JSON.stringify(user)};
                    export function checkAuth(callback) {
                        setTimeout(() => callback(mockUser), ${authDelayMs});
                    }
                    export function getRedirectUrl() { return ${JSON.stringify(redirectUrl)}; }
                    export async function logout() {}
                `
            });
            return;
        }

        if (url.pathname.endsWith('/js/telemetry.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: 'export {};'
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

        if (url.pathname.endsWith('/js/firebase-app-check-rest.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: 'export async function getPrimaryAppCheckHeaders() { return {}; }'
            });
            return;
        }

        if (url.pathname.endsWith('/js/public-homepage-games.js')) {
            await route.fulfill({
                contentType: 'application/javascript',
                body: `
                    export async function getPublicHomepageGames() {
                        await new Promise((resolve) => setTimeout(resolve, ${gamesDelayMs}));
                        return {
                            partial: false,
                            partialCategories: [],
                            live: [{
                                id: 'auth-live-1',
                                teamId: 'auth-team-1',
                                opponent: 'Hawks',
                                date: '2026-04-10T23:00:00.000Z',
                                homeScore: 12,
                                awayScore: 10,
                                liveViewerCount: 2,
                                liveStatus: 'live',
                                team: { id: 'auth-team-1', name: 'Hydration Tigers', photoUrl: '' }
                            }],
                            upcoming: [],
                            replays: [{
                                id: 'auth-replay-1',
                                teamId: 'auth-team-2',
                                opponent: 'Bears',
                                date: '2026-04-09T01:15:00.000Z',
                                homeScore: 30,
                                awayScore: 28,
                                liveStatus: 'completed',
                                team: { id: 'auth-team-2', name: 'Hydration Wolves', photoUrl: '' }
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

test('hydrates parent header navigation and hero CTA from guest state using real renderHeader (#5163)', async ({ page, baseURL }) => {
    await installAuthenticatedHomepageMocks(page, {
        user: {
            uid: 'parent-user-1',
            email: 'parent@example.com',
            roles: ['parent'],
            isAdmin: false,
            parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        },
        redirectUrl: 'parent-dashboard.html'
    });

    await assertPageBootsWithoutFatalErrors(page, {
        baseURL,
        path: '/',
        titlePatterns: [/ALL PLAYS/i],
        readySelectors: ['#header-container', '#hero-cta', '#live-games-list']
    });

    const heroCta = page.locator('#hero-cta');
    await expect(heroCta).toHaveAttribute('href', 'parent-dashboard.html', { timeout: 10000 });
    await expect(heroCta).toContainText('Go to Dashboard');

    await expect(page.locator('#nav-my-players-desktop')).toBeVisible();
    await expect(page.locator('#nav-my-players-desktop')).toHaveAttribute('href', 'parent-dashboard.html');
    await expect(page.locator('#nav-signin-desktop')).toBeHidden();
    await expect(page.locator('#nav-cta-desktop')).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#mobile-menu-btn').click();
    await expect(page.locator('#nav-my-players-mobile')).toBeVisible();
    await expect(page.locator('#nav-my-players-mobile')).toHaveAttribute('href', 'parent-dashboard.html');
    await expect(page.locator('#nav-signin-mobile')).toBeHidden();
    await expect(page.locator('#nav-cta-mobile')).toBeHidden();
});

test('hydrates coach/admin header navigation and dashboard CTA without reverting during game discovery (#5163)', async ({ page, baseURL }) => {
    await installAuthenticatedHomepageMocks(page, {
        user: {
            uid: 'admin-coach-1',
            email: 'coach@example.com',
            roles: ['coach', 'admin'],
            isAdmin: true,
            coachOf: ['team-1']
        },
        redirectUrl: 'dashboard.html',
        authDelayMs: 60,
        gamesDelayMs: 250
    });

    await assertPageBootsWithoutFatalErrors(page, {
        baseURL,
        path: '/',
        titlePatterns: [/ALL PLAYS/i],
        readySelectors: ['#header-container', '#hero-cta', '#live-games-list', '#past-games-list']
    });

    const heroCta = page.locator('#hero-cta');
    await expect(heroCta).toHaveAttribute('href', 'dashboard.html', { timeout: 10000 });
    await expect(heroCta).toContainText('Go to Dashboard');

    await expect(page.locator('#nav-my-teams-desktop')).toBeVisible();
    await expect(page.locator('#nav-my-teams-desktop')).toHaveAttribute('href', 'dashboard.html');
    await expect(page.locator('#nav-cta-desktop')).toBeVisible();
    await expect(page.locator('#nav-cta-desktop')).toHaveText('Admin Dashboard');
    await expect(page.locator('#nav-cta-desktop')).toHaveAttribute('href', 'admin.html');
    await expect(page.locator('#nav-signin-desktop')).toBeHidden();

    // Confirm game discovery completion does not revert hydrated auth navigation or CTA.
    await expect(page.locator('#live-games-list')).toContainText('Hydration Tigers', { timeout: 15000 });
    await expect(page.locator('#past-games-list')).toContainText('Hydration Wolves', { timeout: 15000 });
    await expect(heroCta).toHaveAttribute('href', 'dashboard.html');
    await expect(page.locator('#nav-my-teams-desktop')).toBeVisible();
    await expect(page.locator('#nav-cta-desktop')).toHaveText('Admin Dashboard');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#mobile-menu-btn').click();
    await expect(page.locator('#nav-my-teams-mobile')).toBeVisible();
    await expect(page.locator('#nav-cta-mobile')).toBeVisible();
    await expect(page.locator('#nav-cta-mobile')).toHaveText('Admin Dashboard');
    await expect(page.locator('#nav-cta-mobile')).toHaveAttribute('href', 'admin.html');
});
