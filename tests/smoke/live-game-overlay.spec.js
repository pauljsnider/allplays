import { expectBasketballModules, visitingBasketballPlays } from './classic-basketball-play-fixture.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stubReplayPlayback, expectReplayPlayback, RAW_REPLAY_AUTH_FIXTURE, stubDelayedProfileAuth, verifyRawReplayAuthIsolation, verifyReplayProjectionPolling, verifyExplicitReplayRevalidation } from './replay-playback-fixture.js';
import { expect, test } from '@playwright/test';
import { buildVerifiedFinalizedReplayAlignment } from '../../scripts/verified-finalized-replay-alignment.mjs';
import { fingerprintReplayActions } from '../../js/live-game-overlay-actions.js';
import { normalizeOverlayEvent } from '../../js/live-game-overlay-model.js';

function collectPageErrors(page) {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message || String(error)));
    return errors;
}

async function stubYouTubeEmbed(page, { responseGate, duration = null } = {}) {
    await page.route('https://i.ytimg.com/**', route => route.fulfill({
        path: 'img/ai-soccer.jpg'
    }));
    const requests = { count: 0 };
    await page.route('https://www.youtube.com/embed/**', async (route) => {
        requests.count += 1;
        if (responseGate) await responseGate;
        return route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: `<!doctype html><title>Overlay video fixture</title><body style="background:#05090d">
                <script>
                    let currentTime = 0;
                    window.__setFixturePlaybackTime = (time, playerState) => {
                        currentTime = time;
                        parent.postMessage(JSON.stringify({
                            event: 'infoDelivery',
                            info: { currentTime, duration: ${JSON.stringify(duration)}, playerState }
                        }), '*');
                    };
                    addEventListener('message', (event) => {
                        parent.postMessage({ source: 'overlay-youtube-fixture', payload: event.data }, '*');
                        try {
                            const command = JSON.parse(event.data);
                            if (command.func === 'seekTo') currentTime = Number(command.args?.[0]) || 0;
                            if (command.func === 'playVideo' || command.func === 'pauseVideo') {
                                parent.postMessage(JSON.stringify({
                                    event: 'infoDelivery',
                                    info: { currentTime, duration: ${JSON.stringify(duration)}, playerState: command.func === 'playVideo' ? 1 : 2 }
                                }), '*');
                            }
                        } catch {}
                    });
                </script>
            </body>`
        });
    });
    return requests;
}

function rectanglesOverlap(left, right) {
    return Boolean(left && right &&
        left.left < right.right && left.right > right.left &&
        left.top < right.bottom && left.bottom > right.top);
}

async function getResponsiveLayout(page) {
    return page.evaluate(() => {
        const getRectangle = (selector) => {
            const element = document.querySelector(selector);
            if (!element || element.hidden) return null;
            const style = getComputedStyle(element);
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return null;
            const rectangle = element.getBoundingClientRect();
            return {
                left: rectangle.left,
                right: rectangle.right,
                top: rectangle.top,
                bottom: rectangle.bottom,
                width: rectangle.width,
                height: rectangle.height
            };
        };
        const visible = (element) => {
            const style = getComputedStyle(element);
            const rectangle = element.getBoundingClientRect();
            return !element.hidden && style.display !== 'none' && style.visibility !== 'hidden' &&
                rectangle.width > 0 && rectangle.height > 0;
        };
        const touchTargets = [...document.querySelectorAll('button, a[href], input[type="range"]')]
            .filter(visible)
            .map((element) => {
                const rectangle = element.getBoundingClientRect();
                return {
                    label: element.getAttribute('aria-label') || element.textContent.trim(),
                    width: rectangle.width,
                    height: rectangle.height
                };
            });

        return {
            viewport: { width: window.innerWidth, height: window.innerHeight },
            documentWidth: document.documentElement.scrollWidth,
            panelLayout: document.body.dataset.panelLayout,
            panelOpen: document.body.dataset.panelOpen,
            topbar: getRectangle('.broadcast-topbar'),
            score: getRectangle('#score-bug'),
            replay: getRectangle('#replay-controls'),
            plays: getRectangle('#plays-panel'),
            insights: getRectangle('#insights-panel'),
            dock: getRectangle('.panel-dock'),
            video: getRectangle('.video-layer'),
            touchTargets,
            teamBounds: [...document.querySelectorAll('.score-team')].map((team) => {
                const teamRectangle = team.getBoundingClientRect();
                const nameRectangle = team.querySelector('.team-name').getBoundingClientRect();
                return { team: { left: teamRectangle.left, right: teamRectangle.right }, name: { left: nameRectangle.left, right: nameRectangle.right } };
            })
        };
    });
}

function expectLayoutInsideViewport(layout) {
    expect(layout.documentWidth, 'page must not overflow horizontally').toBeLessThanOrEqual(layout.viewport.width);
    for (const [name, rectangle] of Object.entries({
        topbar: layout.topbar,
        score: layout.score,
        replay: layout.replay,
        plays: layout.plays,
        insights: layout.insights,
        dock: layout.dock,
        video: layout.video
    })) {
        if (!rectangle) continue;
        expect(rectangle.left, `${name} left edge`).toBeGreaterThanOrEqual(-0.5);
        expect(rectangle.right, `${name} right edge`).toBeLessThanOrEqual(layout.viewport.width + 0.5);
        expect(rectangle.top, `${name} top edge`).toBeGreaterThanOrEqual(-0.5);
        expect(rectangle.bottom, `${name} bottom edge`).toBeLessThanOrEqual(layout.viewport.height + 0.5);
    }
    layout.touchTargets.forEach((target) => {
        expect(target.width, `${target.label} touch-target width`).toBeGreaterThanOrEqual(44);
        expect(target.height, `${target.label} touch-target height`).toBeGreaterThanOrEqual(44);
    });
    layout.teamBounds.forEach(({ team, name }) => {
        expect(name.left, 'team name left edge').toBeGreaterThanOrEqual(team.left - 0.5);
        expect(name.right, 'team name right edge').toBeLessThanOrEqual(team.right + 0.5);
    });
}

test.describe('overlay before JavaScript runs', () => {
    test.use({ javaScriptEnabled: false });

    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
        test(`shows an unloaded home team name at ${viewport.width}px`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await page.goto('/live-game-overlay.html?demo=1', { waitUntil: 'domcontentloaded' });
            await expect(page.locator('#home-team-name')).toBeVisible();
            await expect(page.locator('#home-team-name')).toHaveText('–');
            await expect(page.locator('.score-team[data-side="home"] .team-side')).toHaveText('Home');
        });
    }
});

test('interactive overlay demo keeps the video primary while live moments update the broadcast UI', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1&videoId=PK1HyC37doc`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#live-status')).toHaveText('LIVE');
    expect(pageErrors).toEqual([]);

    await expect(page.locator('#overlay-video')).toHaveAttribute('src', /https:\/\/www\.youtube\.com\/embed\/PK1HyC37doc\?.*autoplay=1.*enablejsapi=1/);
    await expect(page.locator('#home-team-name')).toHaveText('Vipers');
    await expect(page.locator('#away-team-name')).toContainText('Union KC');
    await expect(page.locator('#home-score')).toHaveText('2');
    await expect(page.locator('#event-list .event-card')).toHaveCount(4);

    await page.locator('#demo-lab-toggle').click();
    await page.locator('[data-action="home-goal"]').click();
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#event-list .event-card').first()).toContainText('Kurtz bends it inside the far post');
    await expect(page.locator('#hero-event')).toHaveAttribute('data-tone', 'home-score');

    await page.locator('#demo-lab-close').click();
    await page.locator('#focus-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-focus', 'true');
    await expect(page.locator('#score-bug')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(pageErrors).toEqual([]);
});

test('mobile overlay turns edge context into one-at-a-time bottom sheets without horizontal overflow', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#score-bug')).toBeVisible();
    expect(pageErrors).toEqual([]);

    await expect(page.locator('#plays-panel')).toBeHidden();
    await expect(page.locator('#insights-panel')).toBeHidden();
    await page.locator('[data-panel="plays"]').click();
    await expect(page.locator('#plays-panel')).toBeVisible();
    await expect(page.locator('#insights-panel')).toBeHidden();

    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#plays-panel')).toBeHidden();
    await expect(page.locator('#insights-panel')).toBeVisible();
    await expect(page.locator('#chat-view')).toBeVisible();
    await expect(page.locator('#lineup-view')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(pageErrors).toEqual([]);
});

const responsiveViewports = [
    { name: 'iPhone SE', width: 320, height: 568 },
    { name: 'iPhone 14', width: 390, height: 844 },
    { name: 'Pixel 7', width: 412, height: 915 },
    { name: 'phone landscape', width: 844, height: 390 },
    { name: 'iPad Mini', width: 768, height: 1024 },
    { name: 'iPad Pro portrait', width: 1024, height: 1366 },
    { name: 'iPad landscape', width: 1180, height: 820 },
    { name: 'laptop', width: 1280, height: 720 },
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'Full HD', width: 1920, height: 1080 },
    { name: 'ultrawide', width: 2560, height: 1080 }
];

for (const viewport of responsiveViewports) {
    test(`live and replay overlays remain usable at ${viewport.name} ${viewport.width}x${viewport.height}`, async ({ page, baseURL }) => {
        const pageErrors = collectPageErrors(page);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await stubYouTubeEmbed(page);

        for (const replay of [false, true]) {
            const suffix = replay ? '&replay=true' : '';
            await page.goto(`${baseURL}/live-game-overlay.html?demo=1&videoId=PK1HyC37doc${suffix}`, { waitUntil: 'domcontentloaded' });
            await expect(page.locator('#live-status')).toHaveText(replay ? 'REPLAY' : 'LIVE');
            expect(pageErrors).toEqual([]);

            if (replay) await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();

            const initialLayout = await getResponsiveLayout(page);
            expectLayoutInsideViewport(initialLayout);
            expect(rectanglesOverlap(initialLayout.score, initialLayout.replay), 'score must not overlap replay controls').toBe(false);

            if (initialLayout.panelLayout === 'compact') {
                await expect(page.locator('#plays-panel')).toBeHidden();
                await expect(page.locator('#insights-panel')).toBeHidden();
                await page.locator('[data-panel="chat"]').click();
                await expect(page.locator('#insights-panel')).toBeVisible();
                await expect(page.locator('body')).toHaveAttribute('data-panel-open', 'true');

                const openLayout = await getResponsiveLayout(page);
                expectLayoutInsideViewport(openLayout);
                expect(rectanglesOverlap(openLayout.insights, openLayout.score), 'open panel must not overlap score').toBe(false);
                expect(rectanglesOverlap(openLayout.insights, openLayout.replay), 'open panel must not overlap replay controls').toBe(false);
                expect(rectanglesOverlap(openLayout.insights, openLayout.dock), 'open panel must not overlap panel dock').toBe(false);

                await page.keyboard.press('Escape');
                await expect(page.locator('#insights-panel')).toBeHidden();
                await expect(page.locator('body')).toHaveAttribute('data-panel-open', 'false');
                await expect(page.locator('#score-bug')).toBeVisible();
                if (replay) await expect(page.locator('#replay-controls')).toBeVisible();
            } else {
                await expect(page.locator('#plays-panel')).toBeVisible();
                await expect(page.locator('#insights-panel')).toBeVisible();
                expect(rectanglesOverlap(initialLayout.plays, initialLayout.score), 'left panel must not overlap score').toBe(false);
                expect(rectanglesOverlap(initialLayout.insights, initialLayout.score), 'right panel must not overlap score').toBe(false);
                expect(rectanglesOverlap(initialLayout.plays, initialLayout.replay), 'left panel must not overlap replay controls').toBe(false);
                expect(rectanglesOverlap(initialLayout.insights, initialLayout.replay), 'right panel must not overlap replay controls').toBe(false);
            }
            expect(pageErrors).toEqual([]);
        }
    });
}

test('replay panel layout adapts across tablet rotation and desktop resizing', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#live-status')).toHaveText('REPLAY');
    expect(pageErrors).toEqual([]);
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-panel-layout', 'wide');
    await expect(page.locator('#plays-panel')).toBeVisible();
    await expect(page.locator('#insights-panel')).toBeVisible();

    await page.setViewportSize({ width: 1180, height: 820 });
    await expect(page.locator('body')).toHaveAttribute('data-panel-layout', 'compact');
    await expect(page.locator('#plays-panel')).toBeHidden();
    await expect(page.locator('#insights-panel')).toBeHidden();
    await page.locator('[data-panel="plays"]').click();
    await expect(page.locator('#plays-panel')).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('body')).toHaveAttribute('data-panel-layout', 'wide');
    await expect(page.locator('body')).toHaveAttribute('data-panel-open', 'false');
    await expect(page.locator('#plays-panel')).toBeVisible();
    await expect(page.locator('#insights-panel')).toBeVisible();
    expectLayoutInsideViewport(await getResponsiveLayout(page));
    expect(pageErrors).toEqual([]);
});

test('former overlay preview URL preserves query parameters on the production-ready route', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay-poc.html?demo=1&replay=true&videoId=PK1HyC37doc`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/live-game-overlay\.html\?demo=1&replay=true&videoId=PK1HyC37doc$/);
    await expect(page.locator('#live-status')).toHaveText('REPLAY');
    expect(pageErrors).toEqual([]);
});

test('malformed game identifiers fail before any data subscription module loads', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    let databaseRequests = 0;
    await page.route(/\/js\/db\.js(?:\?.*)?$/, (route) => {
        databaseRequests += 1;
        return route.abort();
    });

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=bad%2Fteam&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#video-fallback-copy')).toContainText('valid teamId and gameId');
    await expect(page.locator('#live-status')).toHaveText('UPCOMING');
    expect(databaseRequests).toBe(0);
    expect(pageErrors).toEqual([]);
});

test('overlay keeps loading scores neutral and explains a game without a stream', async ({ page, baseURL }, testInfo) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
        window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
        window.__OVERLAY_DELAY_GAME__ = true;
    });
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_RELEASE_GAME__)).toBe('function');
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#home-score')).toHaveText('–');
    await expect(page.locator('#away-score')).toHaveText('–');
    await expect(page.locator('#period')).toHaveText('–');
    await expect(page.locator('#game-clock')).toHaveText('--:--');

    await page.evaluate(() => window.__OVERLAY_RELEASE_GAME__());
    await expect(page.locator('#video-fallback-title')).toHaveText('No stream for this game yet');
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#video-fallback-copy')).toContainText('scoreboard, plays, and chat stay live');
    await expect(page.locator('#video-fallback-copy')).toContainText('check back at game time');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#period')).toHaveText('H2');
    await expect(page.locator('#overlay-video')).toBeHidden();
    const copyBounds = await page.locator('#video-fallback-copy').boundingBox();
    const playsBounds = await page.locator('#plays-panel').boundingBox();
    const insightsBounds = await page.locator('#insights-panel').boundingBox();
    expect(copyBounds.x).toBeGreaterThanOrEqual(playsBounds.x + playsBounds.width);
    expect(copyBounds.x + copyBounds.width).toBeLessThanOrEqual(insightsBounds.x);
    await page.screenshot({ path: testInfo.outputPath('no-stream.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#video-fallback-copy')).toBeVisible();
    const mobileBounds = await page.locator('#video-fallback-copy').boundingBox();
    expect(mobileBounds.x).toBeGreaterThanOrEqual(0);
    expect(mobileBounds.x + mobileBounds.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath('no-stream-mobile.png') });
});

test('local replay demo exposes the complete playback flow without Firebase', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true&videoId=PK1HyC37doc`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#live-status')).toHaveText('REPLAY');
    await expect(page.locator('#replay-controls')).toBeVisible();
    await expect(page.locator('#replay-duration')).toHaveText('0:15');
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '100';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#home-score')).toHaveText('2');
    await expect(page.locator('#away-score')).toHaveText('1');
    await expect(page.locator('#event-list')).toContainText('Persell finds the winner');
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-list')).toContainText('Great recovery shape');

    await page.getByRole('button', { name: '50×' }).click();
    await page.getByRole('button', { name: 'Restart replay' }).click();
    await expect(page.locator('#home-score')).toHaveText('2', { timeout: 1500 });
    await expect(page.locator('#replay-current')).toHaveText('0:15', { timeout: 1500 });
    expect(pageErrors).toEqual([]);
});

test('local replay fires the recorded game timeline in order without manual seeking', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true&videoId=PK1HyC37doc`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#replay-controls')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await page.getByRole('button', { name: '4×' }).click();
    await page.getByRole('button', { name: 'Restart replay' }).click();

    await expect(page.locator('#home-score')).toHaveText('1', { timeout: 2000 });
    await expect(page.locator('#away-score')).toHaveText('0');
    await expect(page.locator('#event-list')).toContainText('Kurtz opens the scoring');
    await expect(page.locator('#reactions-overlay .floating-reaction')).toContainText('👏', { timeout: 1500 });
    await expect(page.locator('#chat-list')).toContainText('What a finish!', { timeout: 1500 });

    await expect(page.locator('#away-score')).toHaveText('1', { timeout: 2500 });
    await expect(page.locator('#event-list')).toContainText('Union KC equalizes');
    await expect(page.locator('#period')).toHaveText('H2');
    await expect(page.locator('#chat-list')).toContainText('Great recovery shape in the second half.', { timeout: 2500 });

    await expect(page.locator('#home-score')).toHaveText('2', { timeout: 2500 });
    await expect(page.locator('#event-list')).toContainText('Persell finds the winner');
    await expect(page.locator('#reactions-overlay .floating-reaction')).toContainText('❤️', { timeout: 1500 });
    await expect(page.locator('#replay-current')).toHaveText('0:15', { timeout: 2500 });
    await expect(page.locator('#game-clock')).toHaveText('0:15');
    expect(pageErrors).toEqual([]);
});

async function stubRealOverlayModules(page) {
    await page.route(/\/js\/live-game-overlay-history\.js(?:\?.*)?$/, route => route.fulfill({
        contentType: 'application/javascript',
        body: `export async function getOverlayLiveEventHistory() {
            window.__HISTORY_READS__ = (window.__HISTORY_READS__ || 0) + 1;
            const rows = window.__OVERLAY_HISTORY__ || [];
            if (window.__OVERLAY_HOLD_HISTORY__) {
                await new Promise((resolve, reject) => {
                    window.__OVERLAY_SETTLE_HISTORY__ = failed => failed ? reject(new Error('fixture history failure')) : resolve();
                });
            }
            return rows;
        }
        export async function readOverlayLiveEvents(_team, _game, ids) {
            window.__POINT_READS__ = (window.__POINT_READS__ || 0) + ids.length;
            return ids.map(id => ({ id, row: window.__OVERLAY_HISTORY__?.find(row => row.id === id) || null }));
        }`
    }));
    await page.route(/\/js\/firebase\.js(?:\?.*)?$/, route => route.fulfill({
        contentType: 'application/javascript', body: RAW_REPLAY_AUTH_FIXTURE
    }));
    await page.route('https://images.example/**', (route) => route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#61e4db"/></svg>'
    }));
    await page.route('https://allplays.ai/test-assets/**', (route) => route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#61e4db"/></svg>'
    }));
    await page.route(/\/(?:js\/db|tests\/manual\/live-game-overlay-production-readonly-adapter)\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
            const team = {
                id: 'team-1',
                name: 'Current Academy',
                photoUrl: 'https://allplays.ai/test-assets/current-academy.svg',
                currentSeasonId: '2026',
                recordedReplayTeamPassRequired: window.__OVERLAY_TEAM_PASS_GATE__ === true
            };
            const game = {
                id: 'game-1', opponent: 'Sporting Blue', homeScore: 3, awayScore: 2,
                homeTeamName: 'Current Academy',
                opponentTeamPhoto: 'https://allplays.ai/test-assets/sporting-blue.svg',
                period: 'H2', liveClockMs: 720000,
                liveStatus: window.__OVERLAY_COMPLETED_LIVE_GAME__
                    ? 'completed'
                    : window.__OVERLAY_COMPLETED_GAME__ ? 'scheduled' : 'live',
                status: window.__OVERLAY_COMPLETED_LIVE_GAME__ || window.__OVERLAY_COMPLETED_GAME__
                    ? 'completed'
                    : 'live',
                trackingEngine: window.__OVERLAY_TRACKING_ENGINE__,
                recordedReplayTeamPassRequired: window.__OVERLAY_GAME_TEAM_PASS_OVERRIDE__,
                viewerCount: 4, liveViewerCount: 19,
                videoUrl: window.__OVERLAY_NO_PUBLIC_VIDEO__
                    ? null
                    : (window.__OVERLAY_PUBLIC_VIDEO_URL__ || 'https://www.youtube.com/watch?v=PK1HyC37doc'),
                isPublicProjection: true,
                ...(typeof window.__OVERLAY_REPLAY_MARKER__ === 'boolean'
                    ? { hasRecordedReplay: window.__OVERLAY_REPLAY_MARKER__ } : {}),
                liveResetAt: window.__OVERLAY_RESET_REPLAY__ ? 200000 : window.__OVERLAY_GAME_RESET_AT__,
                liveLineup: { onCourt: ['p9'], bench: ['p4'] },
                liveStats: { p9: { goals: 5 } },
                opponentStats: {
                    away8: { name: 'Jordan Vale', goals: 1 },
                    away9: { name: 'Casey Park', shots: 0 }
                }
            };
            export async function getGameDayTeamContext() {
                window.__OVERLAY_GET_TEAM_CONTEXT_CALLS__ = (window.__OVERLAY_GET_TEAM_CONTEXT_CALLS__ || 0) + 1;
                if (window.__OVERLAY_DEFER_OPTIONAL_CONTEXT__) return new Promise(() => {});
                if (window.__OVERLAY_FAIL_TEAM_CONTEXT__ ||
                    (window.__OVERLAY_FAIL_TEAM_CONTEXT_ONCE__ && window.__OVERLAY_GET_TEAM_CONTEXT_CALLS__ === 1)) {
                    throw new Error('team context unavailable');
                }
                if (window.__OVERLAY_DELAY_TEAM_CONTEXT__) {
                    await new Promise((resolve, reject) => {
                        window.__OVERLAY_RELEASE_TEAM_CONTEXT__ = failed => failed
                            ? reject(new Error('fixture team context failure')) : resolve();
                    });
                }
                return { ...team, ...window.__OVERLAY_TEAM_CONTEXT__ };
            }
            export async function getGame(_teamId, gameId) {
                if (gameId === 'fixture-private-denied') throw new Error('Fixture read denied');
                if (window.__OVERLAY_DELAY_GAME__) {
                    await new Promise((resolve) => { window.__OVERLAY_RELEASE_GAME__ = resolve; });
                }
                return { ...game, ...window.__OVERLAY_ACTION_TEST_GAME__ };
            }
            export async function getGameEvents() {
                return window.__OVERLAY_ACTION_TEST_FINALIZED__ || [];
            }
            export async function getConfigs() {
                return window.__OVERLAY_ACTION_TEST_CONFIGS__ || [];
            }
            export async function getPlayers() {
                if (window.__OVERLAY_DEFER_OPTIONAL_CONTEXT__) return new Promise(() => {});
                window.__OVERLAY_GET_PLAYERS_CALLS__ = (window.__OVERLAY_GET_PLAYERS_CALLS__ || 0) + 1;
                if (window.__OVERLAY_FAIL_PLAYERS__ ||
                    (window.__OVERLAY_FAIL_PLAYERS_ONCE__ && window.__OVERLAY_GET_PLAYERS_CALLS__ === 1)) {
                    throw new Error('roster unavailable');
                }
                if (window.__OVERLAY_DELAY_PLAYERS__) {
                    await new Promise((resolve) => { window.__OVERLAY_RELEASE_PLAYERS__ = resolve; });
                }
                if (window.__OVERLAY_EMPTY_PLAYERS__) return [];
                return [
                { id: 'p9', name: 'Avery Lane', number: '9', position: 'F' },
                { id: 'p4', name: 'Sam Gray', number: '4', position: 'D' }
                ];
            }
            export function subscribeGame(_teamId, _gameId, callback, onError, options) {
                window.__OVERLAY_LIVE_SUBSCRIPTIONS__ = (window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0) + 1;
                window.__OVERLAY_GAME_CALLBACK__ = callback;
                window.__POLL_REPLAY_GAME__ = async (changes = {}) => callback({ ...game, ...changes });
                window.__OVERLAY_GAME_ERROR__ = onError;
                window.__OVERLAY_GAME_OPTIONS__ = options;
                return () => {};
            }
            export async function getOverlayLiveEventHistory() { return window.__OVERLAY_HISTORY__ || []; }
            export function subscribeLiveEvents(_teamId, _gameId, callback, onError) {
                window.__OVERLAY_LIVE_SUBSCRIPTIONS__ = (window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0) + 1;
                window.__OVERLAY_EVENT_CALLBACK__ = callback;
                window.__OVERLAY_EVENT_ERROR__ = onError;
                callback([]);
                return () => {};
            }
            export function subscribeAggregatedStats(_teamId, _gameId, callback, onError) {
                window.__OVERLAY_STATS_CALLBACK__ = callback;
                window.__OVERLAY_STATS_ERROR__ = onError;
                callback([]);
                return () => {};
            }
            export function subscribeLiveChat(_teamId, _gameId, _options, callback, onError) {
                window.__OVERLAY_LIVE_SUBSCRIPTIONS__ = (window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0) + 1;
                window.__OVERLAY_CHAT_CALLBACK__ = callback;
                window.__OVERLAY_CHAT_ERROR__ = onError;
                callback([]);
                return () => {};
            }
            export async function postLiveChatMessage(teamId, gameId, message) {
                window.__OVERLAY_POSTED_CHAT__ = [...(window.__OVERLAY_POSTED_CHAT__ || []), { teamId, gameId, message }];
                if (window.__OVERLAY_FAIL_CHAT_SEND__) throw new Error('chat write unavailable');
                window.__OVERLAY_CHAT_CALLBACK__?.([{
                    id: 'posted-chat',
                    ...message,
                    createdAt: Date.now()
                }]);
            }
            export async function sendReaction(teamId, gameId, reaction) {
                window.__OVERLAY_SENT_REACTIONS__ = [...(window.__OVERLAY_SENT_REACTIONS__ || []), { teamId, gameId, reaction }];
                if (window.__OVERLAY_FAIL_REACTION_SEND__) throw new Error('reaction write unavailable');
                window.__OVERLAY_REACTION_CALLBACK__?.({ id: 'posted-reaction', ...reaction, createdAt: Date.now() });
            }
            export function subscribeReactions(_teamId, _gameId, callback, onError) {
                window.__OVERLAY_LIVE_SUBSCRIPTIONS__ = (window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0) + 1;
                window.__OVERLAY_REACTION_CALLBACK__ = callback;
                window.__OVERLAY_REACTION_ERROR__ = onError;
                return () => {};
            }
            export async function getLiveEvents() {
                window.__OVERLAY_GET_REPLAY_EVENTS_CALLS__ = (window.__OVERLAY_GET_REPLAY_EVENTS_CALLS__ || 0) + 1;
                if (window.__OVERLAY_FAIL_REPLAY_EVENTS__ ||
                    (window.__OVERLAY_FAIL_REPLAY_EVENTS_ONCE__ && window.__OVERLAY_GET_REPLAY_EVENTS_CALLS__ === 1)) {
                    throw new Error('saved events unavailable');
                }
                if (window.__OVERLAY_ACTION_TEST_LIVE__) return window.__OVERLAY_ACTION_TEST_LIVE__;
                if (window.__OVERLAY_EMPTY_REPLAY_EVENTS__) return [];
                if (window.__OVERLAY_RESET_REPLAY__) return [
                    { id: 'stale-before-reset', type: 'goal', description: 'Stale pre-reset goal', homeScore: 8, awayScore: 0, period: 'H1', gameClockMs: 2700000, createdAt: 100000, clientCreatedAt: 250000 },
                    { id: 'fresh-after-reset', type: 'goal', description: 'Fresh post-reset goal', homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 30000, createdAt: 230000, clientCreatedAt: 180000 }
                ];
                if (window.__OVERLAY_RESUMED_REPLAY__) return [
                    { id: 'replay-resumed', type: 'clock_sync', homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 1200000, createdAt: 1300000 }
                ];
                return [
                { id: 'replay-start', type: 'clock_sync', homeScore: 0, awayScore: 0, period: 'H1', gameClockMs: 0, createdAt: 100000 },
                { id: 'replay-lineup', type: 'lineup', onCourt: ['p4'], bench: ['p9'], period: 'H1', gameClockMs: 300000, createdAt: 400000 },
                { id: 'replay-opener', type: 'goal', description: 'Lane opens the replay scoring', playerId: 'p9', playerName: 'Avery Lane', statKey: 'goals', value: 1, homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 345000, createdAt: 445000 },
                { id: 'replay-shot', type: 'stat', description: 'Gray tests the keeper', playerId: 'p4', playerName: 'Sam Gray', statKey: 'shots', value: 1, homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 350000, createdAt: 450000 },
                { id: 'replay-clock-after-opener', type: 'clock_sync', homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 360000, createdAt: 460000 },
                { id: 'replay-goal', type: 'goal', description: 'Lane scores the replay winner', playerId: 'p9', playerName: 'Avery Lane', statKey: 'goals', value: 1, homeScore: 3, awayScore: 2, period: 'H2', gameClockMs: 690000, createdAt: 790000 }
            ]; }
            export async function getLiveChatHistory() {
                window.__OVERLAY_GET_REPLAY_CHAT_CALLS__ = (window.__OVERLAY_GET_REPLAY_CHAT_CALLS__ || 0) + 1;
                if (window.__OVERLAY_EMPTY_REPLAY_ENGAGEMENTS__) return [];
                if (window.__OVERLAY_FAIL_REPLAY_CHAT__ ||
                    (window.__OVERLAY_FAIL_REPLAY_CHAT_ONCE__ && window.__OVERLAY_GET_REPLAY_CHAT_CALLS__ === 1)) {
                    throw new Error('saved chat unavailable');
                }
                if (window.__OVERLAY_ACTION_TEST_CHAT__) return window.__OVERLAY_ACTION_TEST_CHAT__;
                if (window.__OVERLAY_RESET_REPLAY__) return [
                    { id: 'stale-reset-chat', senderName: 'Taylor', text: 'Stale chat before reset', createdAt: 150000 },
                    { id: 'fresh-reset-chat', senderName: 'Taylor', text: 'Fresh chat after reset', createdAt: 220000 }
                ];
                if (window.__OVERLAY_RESUMED_REPLAY__) return [
                    { id: 'replay-resumed-chat', senderName: 'Taylor', text: 'Twenty-one minute update', createdAt: 1360000 }
                ];
                return [
                { id: 'replay-chat', senderName: 'Taylor', senderPhotoUrl: 'https://images.example/avatar.png', text: '*Saved replay message* from @ALL PLAYS', createdAt: 445000 }
            ]; }
            export async function getLiveReactions() {
                window.__OVERLAY_GET_REPLAY_REACTIONS_CALLS__ = (window.__OVERLAY_GET_REPLAY_REACTIONS_CALLS__ || 0) + 1;
                if (window.__OVERLAY_EMPTY_REPLAY_ENGAGEMENTS__) return [];
                if (window.__OVERLAY_FAIL_REPLAY_REACTIONS__ ||
                    (window.__OVERLAY_FAIL_REPLAY_REACTIONS_ONCE__ && window.__OVERLAY_GET_REPLAY_REACTIONS_CALLS__ === 1)) {
                    throw new Error('saved reactions unavailable');
                }
                if (window.__OVERLAY_ACTION_TEST_REACTIONS__) return window.__OVERLAY_ACTION_TEST_REACTIONS__;
                if (window.__OVERLAY_RESET_REPLAY__) return [
                    { id: 'stale-reset-reaction', type: 'heart', createdAt: 190000 },
                    { id: 'fresh-reset-reaction', type: 'clap', createdAt: 225000 }
                ];
                if (window.__OVERLAY_RESUMED_REPLAY__) return [];
                return [
                { id: 'replay-reaction', type: 'heart', createdAt: 450000 }
            ]; }
        `
    }));
    await page.route(/\/js\/live-game-video\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `export function hasCompletedReplayLifecycle(game = {}) {
            const completedStatuses = new Set(['completed', 'final']);
            const status = String(game.status || '').trim().toLowerCase();
            const liveStatus = String(game.liveStatus || '').trim().toLowerCase();
            return (completedStatuses.has(status)
                    && (!liveStatus || completedStatuses.has(liveStatus) || liveStatus === 'scheduled'))
                || (!status && completedStatuses.has(liveStatus));
        }
        export function buildHighlightReelPlaylist() {
            return [];
        }
        export function resolveReplayVideoOptions({ game = {}, isReplay = false } = {}) {
            if (window.__OVERLAY_THROW_VIDEO__) throw new Error('provider refresh failed');
            if (window.__OVERLAY_NO_RESOLVED_VIDEO__) {
                return { mode: 'none', hasVideo: false, sourceUrl: null, publicUrl: null, replayState: null };
            }
            if (window.__OVERLAY_RECORDED_VIDEO__) {
                return {
                    mode: 'recorded', isRecordedReplay: true, hasVideo: true,
                    sourceUrl: '/overlay-recording-fixture.mp4',
                    publicUrl: '/overlay-recording-fixture.mp4',
                    publicLabel: 'Open replay video ↗'
                };
            }
            const status = String(game.status || '').toLowerCase();
            const liveStatus = String(game.liveStatus || '').toLowerCase();
            const isRecordedReplay = isReplay
                || ((status === 'completed' || status === 'final')
                    && (!liveStatus || liveStatus === 'scheduled' || liveStatus === 'completed' || liveStatus === 'final'));
            return {
                mode: 'embed', isRecordedReplay, hasVideo: true,
                durationMs: game.replayVideo?.durationMs,
                sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc?autoplay=1&mute=1',
                publicUrl: window.__OVERLAY_PROVIDER_PUBLIC_URL__ || 'https://www.youtube.com/watch?v=PK1HyC37doc',
                publicLabel: 'Watch on YouTube ↗'
            };
        }`
    }));
    await page.route(/\/js\/team-entitlements\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
            export const TEAM_PASS_FEATURES = { RECORDED_REPLAY: 'recorded-replay' };
            export function isRecordedReplayTeamPassGateEnabled({ team = {}, game = {} } = {}) {
                if (typeof game.recordedReplayTeamPassRequired === 'boolean') {
                    return game.recordedReplayTeamPassRequired;
                }
                return team.recordedReplayTeamPassRequired === true;
            }
            export function resolveTeamEntitlementSeasonId() { return '2026'; }
            export function canAccessPremiumFanFeature(_feature, status = {}) {
                return status?.access?.state === 'unlocked' || status?.active === true;
            }
            export async function getTeamEntitlementStatus() {
                window.__OVERLAY_ENTITLEMENT_READS__ = (window.__OVERLAY_ENTITLEMENT_READS__ || 0) + 1;
                const state = window.__OVERLAY_TEAM_PASS_STATE__ || 'locked';
                return {
                    active: state === 'unlocked',
                    reason: state,
                    access: { state, reason: state }
                };
            }
        `
    }));
    await page.route(/\/js\/auth\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `export function checkAuth(callback) {
            window.__OVERLAY_AUTH_CALLBACK__ = callback;
            const user = Object.prototype.hasOwnProperty.call(window, '__OVERLAY_AUTH_USER__')
                ? window.__OVERLAY_AUTH_USER__
                : { uid: 'viewer-1', displayName: 'Alex Viewer', photoURL: 'https://images.example/avatar.png' };
            if (!window.__OVERLAY_HOLD_AUTH__) callback(user);
            return () => {};
        }`
    }));
    await page.route(/\/js\/live-game-chat\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `export function isViewerChatEnabled(game, { isReplay = false } = {}) {
            return !isReplay && game?.liveStatus === 'live';
        }`
    }));
    await page.route(/\/js\/safe-image-url\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
            export function resolveSafeProfilePhotoUrl(value) { return String(value || '').startsWith('https://') ? value : ''; }
            export function resolveSafeProfilePhotoWriteUrl() { return ''; }
            export function createSafeImageElement({ documentRef = document, url, resolveUrl, alt = '', className = '', onLoadError } = {}) {
                const safeUrl = resolveUrl(url);
                if (!safeUrl) return null;
                const image = documentRef.createElement('img');
                image.src = safeUrl;
                image.alt = alt;
                image.className = className;
                if (onLoadError) image.addEventListener('error', () => onLoadError(image), { once: true });
                return image;
            }
        `
    }));
    await page.route(/\/js\/firebase-ai\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
            export class GoogleAIBackend {}
            export function getAI() { return {}; }
            export function getGenerativeModel() {
                return { generateContent: async (prompt) => {
                    window.__OVERLAY_AI_PROMPT__ = prompt;
                    if (window.__OVERLAY_FAIL_AI__) throw new Error('assistant unavailable');
                    return { response: { text: () => 'ALL PLAYS says the press is working.' } };
                } };
            }
        `
    }));
    await page.route(/\/js\/vendor\/firebase-app\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `export function getApp() { return {}; }`
    }));
}

test('live subscriptions start before signed-in team and roster enrichment finishes', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_DEFER_OPTIONAL_CONTEXT__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0)).toBe(6);

    await page.evaluate(() => window.__OVERLAY_EVENT_CALLBACK__([{
        id: 'early-live-goal', type: 'goal', description: 'Realtime before roster hydration',
        playerId: 'p9', playerName: 'Avery Lane', statKey: 'goals', value: 1,
        homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 725000, createdAt: 1500
    }]));
    await expect(page.locator('#home-score')).toHaveText('4');
    await expect(page.locator('#event-list')).toContainText('Realtime before roster hydration');

    await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__([{
        id: 'early-chat', senderName: 'Taylor', text: 'Chat before roster hydration', createdAt: Date.now()
    }]));
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-list')).toContainText('Chat before roster hydration');
    expect(pageErrors).toEqual([]);
});

test('event corrections rebuild from a stable baseline after a stale public projection poll', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');

    await page.evaluate(() => window.__OVERLAY_EVENT_CALLBACK__([{
        id: 'temporary-goal', type: 'goal', description: 'Temporary score',
        homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 730_000, createdAt: 1_000
    }]));
    await expect(page.locator('#home-score')).toHaveText('4');

    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', homeScore: 1, awayScore: 0, period: 'H1', liveClockMs: 300_000,
        liveStatus: 'live', liveViewerCount: 22,
        liveLineup: { onCourt: ['p9'], bench: ['p4'] }
    }));
    await expect(page.locator('#home-score')).toHaveText('4');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#viewer-count')).toHaveText('22 watching');

    // Removing/correcting the scoring event must return to the original game
    // baseline, not the older score from the intervening projection poll.
    await page.evaluate(() => {
        window.__OVERLAY_HISTORY__ = [{
            id: 'lineup-after-correction', type: 'lineup', onCourt: ['p4'], bench: ['p9'], createdAt: 2_000
        }];
        window.__OVERLAY_EVENT_CALLBACK__(window.__OVERLAY_HISTORY__);
        // A limited listener cannot prove deletion. A fresh server history read can.
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#period')).toHaveText('H2');
    await expect(page.locator('#game-clock')).toHaveText('12:00');
    await expect(page.locator('#on-field-list')).toContainText('Sam Gray');
    expect(pageErrors).toEqual([]);
});

for (const [device, viewport] of Object.entries({
    phone: { width: 390, height: 844 },
    desktop: { width: 1280, height: 720 }
})) {
    test(`signed-out live scoreboard hides an implausible clock on ${device} and recovers`, async ({ page, baseURL }) => {
        const now = Date.UTC(2026, 11, 25, 12);
        await page.setViewportSize(viewport);
        await page.clock.install({ time: now - 1000 });
        await page.clock.pauseAt(now);
        await page.addInitScript(staleAnchor => {
            window.__OVERLAY_AUTH_USER__ = null;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_ACTION_TEST_GAME__ = {
                homeScore: 1, awayScore: 1, period: 'H1',
                liveClockMs: 0, liveClockUpdatedAt: staleAnchor, liveClockRunning: true
            };
        }, now - 67 * 24 * 60 * 60 * 1000);
        await stubRealOverlayModules(page);
        const errors = collectPageErrors(page);

        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
        const gameClock = page.locator('#game-clock');
        const expectUnavailable = async () => {
            await expect(gameClock).toHaveText('--:--');
            await expect(page.locator('.clock-block')).toMatchAriaSnapshot('- text: H1 Clock unavailable');
            await expect(gameClock).not.toHaveAttribute('datetime');
        };
        const pushClock = (ms, running) => page.evaluate(({ ms, running }) => window.__OVERLAY_GAME_CALLBACK__({
            ...window.__OVERLAY_ACTION_TEST_GAME__,
            liveClockMs: ms, liveClockRunning: running, liveClockUpdatedAt: Date.now()
        }), { ms, running });

        await expect(page.locator('#home-score')).toHaveText('1');
        await expect(page.locator('#away-score')).toHaveText('1');
        await expect(page.locator('#period')).toHaveText('H1');
        await expectUnavailable();
        await page.clock.runFor(2000);
        await expectUnavailable();
        await expect(page.locator('#home-score')).toBeVisible();
        await expect(page.locator('#away-score')).toBeVisible();
        await expect(page.locator('#period')).toBeVisible();
        await expect(page.locator('#video-fallback-title')).toBeVisible();
        await expect(page.locator('#video-fallback-title')).toHaveText('No stream for this game yet');
        const layout = await getResponsiveLayout(page);
        expect(layout.documentWidth).toBeLessThanOrEqual(viewport.width);
        expect(layout.score.left).toBeGreaterThanOrEqual(0);
        expect(layout.score.right).toBeLessThanOrEqual(viewport.width);

        await pushClock(97249 * 60 * 1000, false);
        await expectUnavailable();

        // Advance one scoreboard tick so the correction has a newer save
        // timestamp even though Playwright is controlling the clock.
        await page.clock.runFor(250);
        await pushClock(12000, true);
        await expect(gameClock).toHaveText('0:12');
        await expect(gameClock).not.toHaveAttribute('aria-hidden');
        await expect(page.locator('#clock-unavailable')).toBeHidden();
        await expect(gameClock).toHaveAttribute('datetime', 'PT0M12S');
        await page.clock.runFor(1000);
        await expect(gameClock).toHaveText('0:13');
        await expect(gameClock).toHaveAttribute('datetime', 'PT0M13S');

        await pushClock(13000, false);
        await page.clock.runFor(2000);
        await expect(gameClock).toHaveText('0:13');

        await pushClock((360 * 60 - 1) * 1000, true);
        await expect(gameClock).toHaveText('359:59');
        await page.clock.runFor(1000);
        await expectUnavailable();
        expect(errors).toEqual([]);
    });
}

test('real mode follows canonical game, lineup, clock, reset, reaction, and passive video-failure behavior', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    const embedRequests = await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    expect(pageErrors).toEqual([]);
    await page.evaluate(() => {
        window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__ = rows => {
            window.__OVERLAY_HISTORY__ = rows;
            window.__OVERLAY_EVENT_CALLBACK__(rows);
            // This older fixture explicitly replaces the entire backing collection.
            // Confirm removals through the server-history path, not window absence.
            document.dispatchEvent(new Event('visibilitychange'));
        };
    });
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#viewer-count')).toHaveText('19 watching');
    await expect(page.locator('#on-field-list')).toContainText('Avery Lane');
    expect(await page.evaluate(() => window.__OVERLAY_GAME_OPTIONS__)).toEqual({ publicProjection: true });
    await expect.poll(() => embedRequests.count).toBe(1);

    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', opponent: 'Sporting Blue', homeScore: 3, awayScore: 2,
        period: 'H2', liveClockMs: 710000, liveStatus: 'live', liveViewerCount: 20,
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
        liveLineup: { onCourt: ['p9'], bench: ['p4'] }
    }));
    await expect(page.locator('#viewer-count')).toHaveText('20 watching');
    await expect.poll(() => embedRequests.count).toBe(1);

    await page.evaluate(() => {
        window.__OVERLAY_THROW_VIDEO__ = true;
        window.__OVERLAY_GAME_CALLBACK__({
            id: 'game-1', opponent: 'Sporting Blue', homeScore: 3, awayScore: 2,
            period: 'H2', liveClockMs: 705000, liveStatus: 'live', liveViewerCount: 21,
            videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
            liveLineup: { onCourt: ['p9'], bench: ['p4'] }
        });
    });
    await expect(page.locator('#viewer-count')).toHaveText('21 watching');
    await expect(page.locator('#overlay-video')).toHaveAttribute('src', /https:\/\/www\.youtube\.com\/embed\/PK1HyC37doc\?.*autoplay=1.*enablejsapi=1/);
    await expect(page.locator('#connection-message')).toContainText('Video refresh is delayed');
    await page.evaluate(() => { window.__OVERLAY_THROW_VIDEO__ = false; });

    const stateOnlySnapshot = [
        { id: 'lineup-1', type: 'lineup', onCourt: ['p4'], bench: ['p9'], createdAt: 1000 },
        { id: 'clock-1', type: 'clock_sync', homeScore: 3, awayScore: 2, period: 'H2', gameClockMs: 700000, createdAt: 1100 }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), stateOnlySnapshot);
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#game-clock')).toHaveText('11:40');
    await expect(page.locator('#on-field-list')).toContainText('Sam Gray');
    await expect(page.locator('#event-list .event-card')).toHaveCount(0);

    // The public projection refreshes on a slower cadence. A stale projection
    // must not overwrite state-only lineup/clock events from the live listener.
    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', opponent: 'Sporting Blue', homeScore: 1, awayScore: 0,
        period: 'H1', liveClockMs: 500000, liveStatus: 'live', liveViewerCount: 22,
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc',
        liveLineup: { onCourt: ['p9'], bench: ['p4'] }
    }));
    await expect(page.locator('#viewer-count')).toHaveText('22 watching');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#period')).toHaveText('H2');
    await expect(page.locator('#game-clock')).toHaveText('11:40');
    await expect(page.locator('#on-field-list')).toContainText('Sam Gray');

    const liveSnapshot = [
        ...stateOnlySnapshot,
        {
            id: 'live-goal', type: 'goal', description: 'Lane scores in transition',
            playerId: 'p9', playerName: 'Avery Lane', playerNumber: '9', statKey: 'goals', value: 1,
            homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 690000, createdAt: 1200
        }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), liveSnapshot);
    await expect(page.locator('#home-score')).toHaveText('4');
    await expect(page.locator('#game-clock')).toHaveText('11:30');
    await expect(page.locator('#on-field-list')).toContainText('Sam Gray');
    await expect(page.locator('#bench-list')).toContainText('Avery Lane');
    await expect(page.locator('#event-list .event-card')).toHaveCount(1);
    await expect(page.locator('#event-list')).toContainText('Lane scores in transition');
    await page.locator('#leaders-tab').click();
    await expect(page.locator('#leader-list')).toContainText('1 GOALS');
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), liveSnapshot);
    await expect(page.locator('#event-list .event-card')).toHaveCount(1);

    const opponentStatSnapshot = [
        ...liveSnapshot,
        {
            id: 'away-shot', type: 'stat', description: 'Vale tests the keeper',
            playerId: 'away9', opponentPlayerName: 'Casey Park', statKey: 'shots', value: 1,
            isOpponent: true, homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 690000,
            createdAt: 1210
        }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), opponentStatSnapshot);
    await page.locator('#opponent-tab').click();
    await expect(page.locator('#opponent-list')).toContainText('1 SHOTS');

    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__([
        ...events,
        {
            id: 'away-shot-undo', type: 'stat', description: 'Vale shot reversed',
            playerId: 'away9', opponentPlayerName: 'Casey Park', statKey: 'shots', value: -1,
            isOpponent: true, homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 690000,
            createdAt: 1220
        }
    ]), opponentStatSnapshot);
    await expect(page.locator('#opponent-list')).not.toContainText('1 SHOTS');
    await page.locator('#leaders-tab').click();

    // A queued offline event can arrive after newer events. Reprocessing the
    // complete ordered snapshot must keep the newest score and clock authoritative.
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__([
        { id: 'late-offline', type: 'score_update', description: 'Earlier queued score', homeScore: 2, awayScore: 1, period: 'H2', gameClockMs: 600000, clientCreatedAt: new Date(900).toISOString(), createdAt: 1250 },
        ...events
    ]), liveSnapshot);
    await expect(page.locator('#home-score')).toHaveText('4');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#game-clock')).toHaveText('11:30');
    await expect(page.locator('#event-list .event-card').first()).toContainText('Lane scores in transition');

    // Use the same clock domain as this test's synthetic event timestamps.
    await page.clock.install({ time: 1300 });
    const runningSnapshot = [
        { id: 'late-offline', type: 'score_update', description: 'Earlier queued score', homeScore: 2, awayScore: 1, period: 'H2', gameClockMs: 600000, clientCreatedAt: new Date(900).toISOString(), createdAt: 1250 },
        ...liveSnapshot,
        { id: 'clock-start', type: 'clock_start', description: 'Clock started', homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 690000, createdAt: 1300 }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), runningSnapshot);
    await expect(page.locator('#game-clock')).toHaveText('11:30');
    await page.clock.fastForward(1100);
    await expect(page.locator('#game-clock')).toHaveText('11:31');

    // Firebase remains authoritative. Each clock_sync re-anchors the passive
    // browser display so drift is corrected without writing anything back.
    await page.clock.setSystemTime(1350);
    const syncedRunningSnapshot = [
        ...runningSnapshot,
        { id: 'clock-sync-2', type: 'clock_sync', homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 691000, createdAt: 1350 }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), syncedRunningSnapshot);
    await expect(page.locator('#game-clock')).toHaveText('11:31');

    // A stale public projection must not overwrite the event-authoritative
    // clock after a newer Firebase clock sync.
    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', homeScore: 2, awayScore: 1, period: 'H1', liveClockMs: 500000,
        liveStatus: 'live', liveViewerCount: 23
    }));
    await expect(page.locator('#game-clock')).toHaveText('11:31');

    const pausedSnapshot = [
        ...syncedRunningSnapshot,
        { id: 'clock-pause', type: 'clock_pause', description: 'Clock paused', homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 692000, createdAt: 1400 }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), pausedSnapshot);
    await expect(page.locator('#game-clock')).toHaveText('11:32');
    await page.waitForTimeout(650);
    await expect(page.locator('#game-clock')).toHaveText('11:32');
    await page.clock.setSystemTime(Date.now());

    await page.evaluate(() => window.__OVERLAY_EVENT_ERROR__(new Error('events unavailable')));
    await expect(page.locator('#home-score')).toHaveText('4');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#connection-message')).toContainText('Play-by-play is temporarily unavailable');

    // A healthy game, chat, reaction, or video callback must not erase the
    // independent event-feed failure until that feed itself recovers.
    await page.evaluate(() => {
        window.__OVERLAY_GAME_CALLBACK__({
            id: 'game-1', opponent: 'Sporting Blue', homeScore: 4, awayScore: 2,
            period: 'H2', liveClockMs: 692000, liveStatus: 'live', liveViewerCount: 24,
            videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
        });
        window.__OVERLAY_CHAT_CALLBACK__([]);
        window.__OVERLAY_REACTION_CALLBACK__({ id: 'healthy-reaction', type: 'clap' });
    });
    await expect(page.locator('#connection-message')).toContainText('Play-by-play is temporarily unavailable');

    const reactionText = await page.evaluate(() => {
        window.__OVERLAY_REACTION_CALLBACK__({ id: 'reaction-1', type: 'heart' });
        return [...document.querySelectorAll('#reactions-overlay .floating-reaction')].at(-1)?.textContent;
    });
    expect(reactionText).toBe('❤️');

    await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__([
        {
            id: 'chat-2', senderName: 'ALL PLAYS', text: '@ALL PLAYS sees the press working.', ai: true,
            createdAt: 200
        },
        {
            id: 'chat-spoof', senderName: 'ALL PLAYS', text: 'Viewer-controlled display name',
            createdAt: 150
        },
        {
            id: 'chat-1', senderName: 'Taylor', senderPhotoUrl: 'https://images.example/avatar.png',
            text: '*What a finish!* https://allplays.ai <img src=x onerror=alert(1)>', createdAt: 100
        }
    ]));
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-list')).toContainText('What a finish!');
    await expect(page.locator('#chat-list .chat-row')).toHaveCount(3);
    await expect(page.locator('#chat-list .chat-row').first().locator('strong').first()).toHaveText('Taylor');
    await expect(page.locator('#chat-list .chat-row').last().locator('strong').first()).toHaveText('ALL PLAYS');
    await expect(page.locator('#chat-list .chat-row').filter({ hasText: 'Viewer-controlled display name' })).toHaveAttribute('data-ai', 'false');
    await expect(page.locator('#chat-list .chat-row').last()).toHaveAttribute('data-ai', 'false');
    await expect(page.locator('#chat-list .chat-row').first().locator('img.chat-avatar')).toBeVisible();
    await expect(page.locator('#chat-list .chat-row').first().locator('.chat-message strong')).toHaveText('What a finish!');
    await expect(page.locator('#chat-list .chat-link')).toHaveAttribute('href', 'https://allplays.ai');
    await expect(page.locator('#chat-list .chat-mention')).toHaveText('@ALL PLAYS');
    await expect(page.locator('#chat-list .chat-message img')).toHaveCount(0);
    await expect(page.locator('#chat-input')).toBeEnabled();
    await expect(page.locator('#chat-status')).toContainText('Chatting as Alex Viewer');
    await expect(page.locator('#chat-reactions')).toBeVisible();
    await page.locator('#chat-input').fill('@al');
    await expect(page.locator('#mention-menu')).toBeVisible();
    await page.locator('#mention-allplays').click();
    await expect(page.locator('#chat-input')).toHaveValue('@ALL PLAYS ');
    await page.locator('#chat-input').pressSequentially('How is the press?');
    await page.locator('#chat-form').getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('#chat-status')).toContainText('Message sent.');
    await expect(page.locator('#chat-list')).toContainText('ALL PLAYS says the press is working.');
    await expect(page.locator('#ai-thinking')).toBeHidden();
    expect(await page.evaluate(() => window.__OVERLAY_AI_PROMPT__)).toContain('Question: @ALL PLAYS How is the press?');
    expect(await page.evaluate(() => window.__OVERLAY_POSTED_CHAT__)).toEqual([{
        teamId: 'team-1',
        gameId: 'game-1',
        message: {
            text: '@ALL PLAYS How is the press?',
            senderId: 'viewer-1',
            senderName: 'Alex Viewer',
            senderPhotoUrl: null,
            isAnonymous: false
        }
    }, {
        teamId: 'team-1',
        gameId: 'game-1',
        message: {
            text: 'ALL PLAYS: ALL PLAYS says the press is working.',
            senderId: 'viewer-1',
            senderName: 'Alex Viewer',
            senderPhotoUrl: null,
            isAnonymous: false
        }
    }]);

    await page.getByRole('button', { name: 'Send clap reaction' }).click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_SENT_REACTIONS__ || [])).toEqual([{
        teamId: 'team-1',
        gameId: 'game-1',
        reaction: { type: 'clap', senderId: 'viewer-1' }
    }]);
    await expect(page.locator('#chat-list')).toContainText('👏');

    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.evaluate(() => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__([{
        id: 'reset-1', type: 'reset', description: 'Game reset', homeScore: 0, awayScore: 0,
        period: 'H1', gameClockMs: 0, onCourt: ['p9'], bench: ['p4'], createdAt: 2000
    }]));
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(page.locator('#away-score')).toHaveText('0');
    await expect(page.locator('#event-list .event-card')).toHaveCount(0);

    await page.evaluate(() => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__([{
        id: 'stale-goal', type: 'goal', description: 'Old goal must stay hidden', homeScore: 9, awayScore: 0,
        period: 'H1', gameClockMs: 1000,
        clientCreatedAt: new Date(2500).toISOString(), createdAt: 1500
    }, {
        id: 'fresh-skewed-goal', type: 'goal', description: 'Fresh goal survives tracker clock skew',
        homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 2000,
        clientCreatedAt: new Date(1000).toISOString(), createdAt: 2100
    }, {
        id: 'reset-1', type: 'reset', description: 'Game reset', homeScore: 0, awayScore: 0,
        period: 'H1', gameClockMs: 0, onCourt: ['p9'], bench: ['p4'],
        clientCreatedAt: new Date(2500).toISOString(), createdAt: 2200
    }]));
    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#event-list')).not.toContainText('Old goal must stay hidden');
    await expect(page.locator('#event-list')).toContainText('Fresh goal survives tracker clock skew');

    await page.evaluate(() => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__([{
        id: 'reset-1', type: 'reset', description: 'First game reset', homeScore: 0, awayScore: 0,
        period: 'H1', gameClockMs: 0, clientCreatedAt: new Date(2500).toISOString(), createdAt: 2200
    }, {
        id: 'between-resets', type: 'goal', description: 'Goal before the second reset',
        homeScore: 7, awayScore: 0, period: 'H1', gameClockMs: 3000,
        clientCreatedAt: new Date(3500).toISOString(), createdAt: 2700
    }, {
        id: 'reset-2', type: 'reset', description: 'Second game reset', homeScore: 0, awayScore: 0,
        period: 'H1', gameClockMs: 0, clientCreatedAt: new Date(3600).toISOString(), createdAt: 3000
    }, {
        id: 'second-reset-goal', type: 'goal', description: 'Goal after the second reset',
        homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 1000,
        clientCreatedAt: new Date(1500).toISOString(), createdAt: 3100
    }]));
    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#event-list')).not.toContainText('Goal before the second reset');
    await expect(page.locator('#event-list')).toContainText('Goal after the second reset');

    // Firebase can publish the reset event, a new play, and then the game's
    // liveResetAt update. The later game callback acknowledges the same reset;
    // it must not erase the play that already arrived after the marker.
    const markerFirstSnapshot = [{
        id: 'reset-3', type: 'reset', description: 'Third game reset', homeScore: 0, awayScore: 0,
        period: 'H1', gameClockMs: 0, createdAt: 4000
    }, {
        id: 'post-marker-goal', type: 'goal', description: 'Goal after marker before game update',
        homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 1000, createdAt: 4100
    }];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), markerFirstSnapshot);
    await expect(page.locator('#event-list')).toContainText('Goal after marker before game update');

    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', opponent: 'Sporting Blue', homeScore: 0, awayScore: 0,
        period: 'H1', liveClockMs: 0, liveStatus: 'live', liveViewerCount: 25,
        liveResetAt: 4200, liveResetEventId: 'reset-3',
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
    }));
    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#event-list')).toContainText('Goal after marker before game update');

    // A later reset can fail in the opposite direction: its marker write is
    // missing while the game document succeeds. Its reserved identity must
    // keep that new boundary from being mistaken for reset-3's acknowledgement.
    const nextMarkerSnapshot = [
        ...markerFirstSnapshot,
        {
            id: 'reset-4', type: 'reset', description: 'Fourth game reset', homeScore: 0, awayScore: 0,
            period: 'H1', gameClockMs: 0, createdAt: 5000
        }, {
            id: 'between-partial-resets', type: 'goal', description: 'Goal before markerless fifth reset',
            homeScore: 1, awayScore: 0, period: 'H1', gameClockMs: 1000, createdAt: 5100
        }
    ];
    await page.evaluate((events) => window.__OVERLAY_COMPLETE_EVENT_SNAPSHOT__(events), nextMarkerSnapshot);
    await expect(page.locator('#event-list')).toContainText('Goal before markerless fifth reset');

    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', opponent: 'Sporting Blue', homeScore: 0, awayScore: 0,
        period: 'H1', liveClockMs: 0, liveStatus: 'live', liveViewerCount: 25,
        liveResetAt: 6000, liveResetEventId: 'reset-5',
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
    }));
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(page.locator('#event-list')).not.toContainText('Goal before markerless fifth reset');
    expect(pageErrors).toEqual([]);
});

for (const width of [390, 1280]) {
    test(`manual score sides stay correct through live updates and reload at ${width}px`, async ({ page, baseURL, browser }, testInfo) => {
        const errors = collectPageErrors(page);
        await page.setViewportSize({ width, height: 800 });
        const stubViewer = async (viewer) => {
            await viewer.route('**/*', route =>
                new URL(route.request().url()).origin === baseURL ? route.fallback() : route.abort());
            await stubRealOverlayModules(viewer);
            await stubYouTubeEmbed(viewer);
        };
        const openPlays = async (viewer) => {
            const panel = viewer.locator('#plays-panel');
            if (!(await panel.isVisible())) await viewer.getByRole('button', { name: 'Plays', exact: true }).click();
            await expect(panel).toBeVisible();
        };
        await stubViewer(page);
        await page.addInitScript(() => {
            window.__OVERLAY_ACTION_TEST_GAME__ = { homeScore: 0, awayScore: 0 };
            window.__OVERLAY_HISTORY__ = JSON.parse(sessionStorage.getItem('manual-score-history') ?? '[]');
        });
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`);
        await expect(page.locator('#history-status')).toContainText('History checked');
        await openPlays(page);
        const list = page.locator('#event-list');
        const cards = list.locator('.event-card');
        await expect(cards).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_EVENT_CALLBACK__)).toBe('function');

        const edits = [[0, 1, 'Away'], [1, 1, 'Home'], [1, 0, 'Away'], [0, 0, 'Home'], [2, 1, null]];
        const events = edits.map(([homeScore, awayScore], index) => ({
            id: `app-live-adjustment-${index}`, type: 'score_update', homeScore, awayScore,
            previousHomeScore: edits[index - 1]?.[0] ?? 0, previousAwayScore: edits[index - 1]?.[1] ?? 0,
            description: `Score update: Home ${homeScore}, Away ${awayScore}.`, createdAt: 1000 + index
        }));
        const expectRow = async (index, viewer = page) => {
            const row = viewer.locator(`#event-list [data-event-id="${events[index].id}"]`);
            const side = edits[index][2];
            const tag = row.locator('.event-side-tag');
            await expect(row).toHaveCount(1);
            await expect(row).toHaveAttribute('data-tone', `${side?.toLowerCase() ?? 'neutral'}-score`);
            if (side) {
                await expect(tag).toBeVisible();
                await expect(tag).toHaveText(side);
            }
            else {
                await expect(tag).toHaveCount(0);
                await expect(row.locator('.event-label')).toHaveText('SCORE');
                expect(await row.evaluate(node => getComputedStyle(node, '::before').display)).toBe('none');
            }
            await expect(row.locator('.event-description')).toHaveText(events[index].description);
            await expect(row.locator('.event-player')).toHaveCount(0);
        };
        const deliver = (snapshot) => page.evaluate(rows => {
            sessionStorage.setItem('manual-score-history', JSON.stringify(rows));
            window.__OVERLAY_HISTORY__ = rows;
            window.__OVERLAY_EVENT_CALLBACK__(rows);
        }, snapshot);

        for (let index = 0; index < events.length; index++) {
            if (index === 2) {
                await page.evaluate(() => window.__OVERLAY_EVENT_ERROR__(new Error('Feed disconnected')));
                await expect(page.locator('#connection-message')).toContainText('Play-by-play is temporarily unavailable');
                await expectRow(0);
                await page.evaluate(() => window.dispatchEvent(new Event('online')));
            }
            await deliver(events.slice(0, index + 1));
            await expect(page.locator('#home-score')).toHaveText(String(edits[index][0]));
            await expect(page.locator('#away-score')).toHaveText(String(edits[index][1]));
            await expectRow(index);
        }

        await page.reload();
        await expect(page.locator('#history-status')).toContainText('History checked');
        await openPlays(page);
        await expect(cards).toHaveCount(events.length);
        for (let index = 0; index < events.length; index++) await expectRow(index);
        await expect(page.locator('#home-score')).toHaveText('2');
        await expect(page.locator('#away-score')).toHaveText('1');
        expect(errors).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath(`manual-score-${width}.png`) });

        const fresh = await browser.newPage({ viewport: { width, height: 800 }, timezoneId: 'Pacific/Auckland' });
        try {
            await stubViewer(fresh);
            const mixed = [
                { id: 'tracked-goal', type: 'goal', description: 'Tracked goal', playerId: 'p9',
                    playerNumber: '9', playerName: 'Player 9', statKey: 'goals', value: 1, createdAt: 1005 },
                { id: 'away-stat', type: 'stat', description: 'Away shot', statKey: 'shots', value: 1,
                    isOpponent: true, createdAt: 1006 },
                { id: 'clock-paused', type: 'clock_pause', description: 'Clock paused', createdAt: 1007 }
            ];
            await fresh.addInitScript(rows => { window.__OVERLAY_HISTORY__ = rows; }, [...events, ...mixed]);
            await fresh.goto(page.url());
            await expect(fresh.locator('#history-status')).toContainText('History checked');
            await openPlays(fresh);
            await expect(fresh.locator('#event-list .event-card')).toHaveCount(events.length + mixed.length);
            for (let index = 0; index < events.length; index++) await expectRow(index, fresh);
            const goal = fresh.locator('#event-list [data-event-id="tracked-goal"]');
            await expect(goal.locator('.event-side-tag')).toHaveText('Home');
            await expect(goal.locator('.event-label')).toHaveText('GOAL');
            await expect(goal.getByRole('link', { name: '#9 Player 9' })).toHaveAttribute('href', /player\.html/);
            await expect(fresh.locator('#event-list [data-event-id="away-stat"] .event-side-tag')).toHaveText('Away');
            const clock = fresh.locator('#event-list [data-event-id="clock-paused"]');
            await expect(clock).toHaveAttribute('data-tone', 'system');
            await expect(clock.locator('.event-side-tag')).toHaveCount(0);
            await expect(fresh.locator('#home-score')).toHaveText('2');
            await expect(fresh.locator('#away-score')).toHaveText('1');
        } finally {
            await fresh.close();
        }
    });
}

test('live event feed exposes bounded full history with explicit team context', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    await expect(page.locator('#history-status')).toContainText('History checked');

    const events = Array.from({ length: 70 }, (_, index) => ({
        id: `event-${index}`,
        type: 'note',
        description: `Event ${index}`,
        isOpponent: index % 2 === 1,
        homeScore: 3,
        awayScore: 2,
        period: 'H2',
        gameClockMs: index * 1000,
        createdAt: index + 1
    }));
    await page.evaluate((snapshot) => window.__OVERLAY_EVENT_CALLBACK__(snapshot), events);

    const cards = page.locator('#event-list .event-card');
    await expect(cards).toHaveCount(60);
    await expect(cards.first()).toContainText('Event 69');
    await expect(cards.first().locator('.event-side-tag')).toHaveText('Away');
    await expect(cards.last()).toContainText('Event 10');
    await page.getByRole('button', { name: 'Older plays', exact: true }).click();
    await expect(cards).toHaveCount(10);
    await expect(cards.last()).toContainText('Event 0');
    await page.getByRole('button', { name: 'Newer plays', exact: true }).click();

    await page.evaluate((snapshot) => window.__OVERLAY_EVENT_CALLBACK__([
        ...snapshot,
        {
            id: 'system-remove', type: 'log_remove', description: 'Removed play',
            homeScore: 3, awayScore: 2, period: 'H2', gameClockMs: 71_000, createdAt: 71
        }
    ]), events);
    await expect(cards).toHaveCount(60);
    await expect(cards.first()).toContainText('Removed play');
    await expect(cards.first()).toHaveAttribute('data-tone', 'system');
    await expect(cards.first().locator('.event-side-tag')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});

test('subscription warnings remain isolated until the matching feed recovers', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_HOLD_AUTH__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    // Initial sign-in replaces the anonymous listeners. Inject failures only
    // once the signed-in listeners have been installed.
    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_AUTH_CALLBACK__)).toBe('function');
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__({ uid: 'viewer-1' }));
    await expect(page.locator('#chat-input')).toBeEnabled();
    await page.evaluate(() => {
        window.__OVERLAY_EVENT_ERROR__(new Error('events unavailable'));
        window.__OVERLAY_CHAT_ERROR__(new Error('chat unavailable'));
    });
    await expect(page.locator('#connection-message')).toContainText('Live chat is temporarily unavailable');

    // Retired callbacks cannot clear failures. Explicit resume creates new listeners.
    await page.evaluate(() => window.__OVERLAY_EVENT_CALLBACK__([]));
    await expect(page.locator('#connection-message')).toContainText('Live chat is temporarily unavailable');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__([]));
    await expect(page.locator('#connection-message')).toBeHidden();

    await page.evaluate(() => window.__OVERLAY_REACTION_ERROR__(new Error('reactions unavailable')));
    await expect(page.locator('#connection-message')).toContainText('Live reactions are temporarily unavailable');
    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', opponent: 'Sporting Blue', homeScore: 3, awayScore: 2,
        period: 'H2', liveClockMs: 720000, liveStatus: 'live', liveViewerCount: 20,
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
    }));
    await expect(page.locator('#connection-message')).toContainText('Live reactions are temporarily unavailable');
    await page.evaluate(() => window.__OVERLAY_REACTION_CALLBACK__({ id: 'recovered', type: 'heart' }));
    await expect(page.locator('#connection-message')).toBeHidden();
    expect(pageErrors).toEqual([]);
});

test('viewer toolbar shares the canonical watch URL and controls YouTube audio and fullscreen', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_SHARED__ = [];
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async (payload) => window.__OVERLAY_SHARED__.push(payload)
        });
        window.__OVERLAY_YOUTUBE_COMMANDS__ = [];
        window.addEventListener('message', (event) => {
            if (event.data?.source !== 'overlay-youtube-fixture') return;
            try {
                window.__OVERLAY_YOUTUBE_COMMANDS__.push(JSON.parse(event.data.payload));
            } catch { /* fixture telemetry only */ }
        });
        let fullscreenElement = null;
        Object.defineProperty(document, 'fullscreenElement', {
            configurable: true,
            get: () => fullscreenElement
        });
        Element.prototype.requestFullscreen = async function requestFullscreen() {
            fullscreenElement = this;
            document.dispatchEvent(new Event('fullscreenchange'));
        };
        document.exitFullscreen = async () => {
            fullscreenElement = null;
            document.dispatchEvent(new Event('fullscreenchange'));
        };
        window.__OVERLAY_SPOKEN__ = [];
        Object.defineProperty(window, 'speechSynthesis', {
            configurable: true,
            value: {
                speak: (utterance) => window.__OVERLAY_SPOKEN__.push(utterance.text),
                cancel: () => {}
            }
        });
        Object.defineProperty(window, 'SpeechSynthesisUtterance', {
            configurable: true,
            value: class SpeechSynthesisUtterance {
                constructor(text) { this.text = text; }
            }
        });
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    expect(pageErrors).toEqual([]);

    await expect(page.locator('#open-stream')).toContainText('Watch on YouTube');
    await expect(page.locator('#open-stream')).toHaveAttribute('href', 'https://www.youtube.com/watch?v=PK1HyC37doc');
    await expect(page.locator('#open-stream')).toHaveAttribute('target', '_blank');
    await expect(page.locator('#open-stream')).toHaveAttribute('rel', /noopener/);
    await expect(page.locator('#home-team-photo')).toBeVisible();
    await expect(page.locator('#home-team-photo')).toHaveAttribute('src', 'https://allplays.ai/test-assets/current-academy.svg');
    await expect(page.locator('#away-team-photo')).toBeVisible();
    await expect(page.locator('#away-team-photo')).toHaveAttribute('src', 'https://allplays.ai/test-assets/sporting-blue.svg');
    await expect(page.locator('#overlay-video')).toHaveAttribute('src', /enablejsapi=1/);
    await page.locator('#share-game').click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_SHARED__)).toEqual([{
        title: 'Watch Live',
        text: 'Watch Current Academy vs Sporting Blue',
        url: 'https://share.allplays.ai/watch?teamId=team-1&gameId=game-1&overlay=true'
    }]);

    await page.locator('#scoreboard-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-score-hidden', 'true');
    await expect(page.locator('#score-bug')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('#scoreboard-toggle')).toHaveAttribute('aria-label', 'Show scoreboard');
    await expect(page.locator('#scoreboard-toggle')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#scoreboard-menu-toggle')).toContainText('Show scoreboard');
    await page.locator('#scoreboard-menu-toggle').click();
    await expect(page.locator('#game-actions-menu')).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-score-hidden', 'false');
    await expect(page.locator('#score-bug')).toHaveAttribute('aria-hidden', 'false');

    await page.locator('#mute-toggle').click();
    await expect(page.locator('#mute-toggle')).toHaveAttribute('aria-label', 'Mute video');
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_YOUTUBE_COMMANDS__.map((item) => item.func))).toContain('unMute');
    await page.locator('#mute-toggle').click();
    await expect(page.locator('#mute-toggle')).toHaveAttribute('aria-label', 'Unmute video');
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_YOUTUBE_COMMANDS__.map((item) => item.func))).toContain('mute');

    await page.locator('#fullscreen-toggle').click();
    await expect(page.locator('#fullscreen-toggle')).toHaveAttribute('aria-label', 'Exit fullscreen');
    await expect(page.locator('#fullscreen-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#fullscreen-toggle').click();
    await expect(page.locator('#fullscreen-toggle')).toHaveAttribute('aria-label', 'Enter fullscreen');

    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#game-actions-menu')).toBeVisible();
    await expect(page.locator('#match-report-link')).toHaveAttribute('href', 'game.html#teamId=team-1&gameId=game-1');
    await expect(page.locator('#match-report-link')).toBeHidden();
    await expect(page.locator('#game-details-link')).toHaveAttribute('href', 'game.html#teamId=team-1&gameId=game-1');
    await expect(page.locator('#classic-view-link')).toHaveCount(0);
    await expect(page.locator('#game-details-link')).toHaveAttribute('href', 'game.html#teamId=team-1&gameId=game-1');
    await expect(page.locator('#provider-menu-link')).toContainText('Watch on YouTube');
    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#game-actions-menu')).toBeHidden();

    await page.locator('#opponent-tab').click();
    await expect(page.locator('#opponent-list')).toContainText('Jordan Vale');
    await page.locator('#announcer-toggle').click();
    await page.evaluate(() => window.__OVERLAY_EVENT_CALLBACK__([{
        id: 'announced-goal', type: 'goal', description: 'Lane scores from distance',
        homeScore: 4, awayScore: 2, period: 'H2', gameClockMs: 700000, createdAt: 5000
    }]));
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_SPOKEN__)).toContain('H2. Lane scores from distance');
    expect(pageErrors).toEqual([]);
});

test('replay navigation stays in replay mode while the initial game load is pending', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_DELAY_GAME__ = true;
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });

    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_RELEASE_GAME__)).toBe('function');
    await expect(page.locator('#classic-view-link')).toHaveCount(0);
    await expect(page.locator('#game-details-link')).toHaveAttribute('href', 'game.html#teamId=team-1&gameId=game-1');
    await page.evaluate(() => window.__OVERLAY_RELEASE_GAME__());
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    expect(pageErrors).toEqual([]);
});

test('short replay menus keep every action reachable by keyboard and touch', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.setViewportSize({ width: 568, height: 320 });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');

    const menuToggle = page.locator('#game-actions-toggle');
    await expect(menuToggle).toHaveAttribute('aria-haspopup', 'menu');
    await menuToggle.focus();
    await menuToggle.press('Enter');
    await expect(page.locator('#game-actions-menu')).toBeVisible();
    await expect(page.locator('#share-game-menu')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#match-report-link')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#game-actions-menu')).toBeHidden();
    await expect(menuToggle).toBeFocused();

    await menuToggle.click();
    const menu = page.locator('#game-actions-menu');
    await expect(menu).toBeInViewport({ ratio: 1 });
    await page.locator('#provider-menu-link').scrollIntoViewIfNeeded();
    await expect(page.locator('#provider-menu-link')).toBeInViewport();
    expect(pageErrors).toEqual([]);
});

test('unsafe stored provider links stay hidden while the video and live feed remain available', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_PROVIDER_PUBLIC_URL__ = 'javascript:alert(document.domain)';
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#overlay-video')).toBeVisible();
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    await expect(page.locator('#open-stream')).toBeHidden();
    await expect(page.locator('#open-stream')).not.toHaveAttribute('href', /.+/);
    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#provider-menu-link')).toBeHidden();
    await expect(page.locator('#provider-menu-link')).not.toHaveAttribute('href', /.+/);
    expect(pageErrors).toEqual([]);
});

test('a completed live game exposes replay actions and shares the replay URL without a reload', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_SHARED__ = [];
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async (payload) => window.__OVERLAY_SHARED__.push(payload)
        });
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#watch-replay')).toBeHidden();
    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_GAME_CALLBACK__)).toBe('function');
    await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
        id: 'game-1', opponent: 'Sporting Blue', homeScore: 3, awayScore: 2,
        period: 'H2', liveClockMs: 720000, liveStatus: 'completed', status: 'final',
        videoUrl: 'https://www.youtube.com/watch?v=PK1HyC37doc'
    }));

    await expect(page.locator('#live-status')).toHaveText('FINAL');
    await expect(page.locator('#game-clock')).toHaveText('12:00');
    await page.waitForTimeout(1100);
    await expect(page.locator('#game-clock')).toHaveText('12:00');
    await expect(page.locator('#watch-replay')).toBeVisible();
    await expect(page.locator('#watch-replay')).toContainText('Watch Replay');
    await expect(page.locator('#watch-replay')).toHaveAttribute('aria-label', 'Watch Replay');
    await expect(page.locator('#watch-replay')).toHaveAttribute(
        'href',
        'live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true'
    );
    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#watch-replay-menu')).toBeVisible();
    await expect(page.locator('#watch-replay-menu')).toContainText('Watch Replay');
    await expect(page.locator('#match-report-link')).toBeVisible();
    await page.locator('#game-actions-toggle').click();

    await page.locator('#share-game').click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_SHARED__)).toEqual([{
        title: 'Watch Replay',
        text: 'Watch Current Academy vs Sporting Blue',
        url: 'https://share.allplays.ai/watch?teamId=team-1&gameId=game-1&replay=true&overlay=true'
    }]);
    expect(pageErrors).toEqual([]);
});

test('a completed live session keeps its event-timeline replay without a recorded video', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_COMPLETED_LIVE_GAME__ = true;
        window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
        window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
        window.__OVERLAY_SHARED__ = [];
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async (payload) => window.__OVERLAY_SHARED__.push(payload)
        });
    });
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#live-status')).toHaveText('FINAL');
    await expect(page.locator('#watch-replay')).toBeVisible();
    await expect(page.locator('#watch-replay')).toHaveAttribute(
        'href',
        'live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true'
    );
    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#watch-replay-menu')).toBeVisible();
    await page.locator('#game-actions-toggle').click();

    await page.locator('#share-game').click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_SHARED__)).toEqual([{
        title: 'Watch Replay',
        text: 'Watch Current Academy vs Sporting Blue',
        url: 'https://share.allplays.ai/watch?teamId=team-1&gameId=game-1&replay=true&overlay=true'
    }]);
    expect(pageErrors).toEqual([]);
});

test('a report-only statsheet completion does not advertise or share an unavailable replay', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_COMPLETED_GAME__ = true;
        window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
        window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
        window.__OVERLAY_SHARED__ = [];
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async (payload) => window.__OVERLAY_SHARED__.push(payload)
        });
    });
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#live-status')).toHaveText('FINAL');
    await expect(page.locator('#watch-replay')).toBeHidden();
    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#watch-replay-menu')).toBeHidden();
    await expect(page.locator('#match-report-link')).toBeVisible();
    await page.locator('#game-actions-toggle').click();

    await page.locator('#share-game').click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_SHARED__)).toEqual([{
        title: 'Game Center',
        text: 'Watch Current Academy vs Sporting Blue',
        url: 'https://share.allplays.ai/watch?teamId=team-1&gameId=game-1&overlay=true'
    }]);
    expect(pageErrors).toEqual([]);
});

for (const accessState of ['locked', 'unavailable', 'unlocked']) {
    test(`recorded replay access fails closed when Team Pass is ${accessState}`, async ({ page, baseURL }) => {
        const pageErrors = collectPageErrors(page);
        await page.addInitScript((state) => {
            window.__OVERLAY_RECORDED_VIDEO__ = true;
            window.__OVERLAY_TEAM_PASS_GATE__ = true;
            window.__OVERLAY_TEAM_PASS_STATE__ = state;
        }, accessState);
        await stubRealOverlayModules(page);

        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
        await expect.poll(() => page.evaluate(() => window.__OVERLAY_ENTITLEMENT_READS__ || 0)).toBe(1);
        if (accessState === 'unlocked') {
            await expect(page.locator('#replay-access-gate')).toBeHidden();
            await expect(page.locator('#overlay-recorded-video')).toBeVisible();
            await expect(page.locator('#overlay-recorded-video')).toHaveAttribute('src', '/overlay-recording-fixture.mp4');
            await page.locator('#game-actions-toggle').click();
            await expect(page.locator('#match-report-link')).toBeVisible();
        } else {
            await expect(page.locator('#replay-access-gate')).toBeVisible();
            await expect(page.locator('#replay-access-gate')).toContainText(
                accessState === 'locked' ? 'Replay access required' : 'Replay access could not be verified'
            );
            await expect(page.locator('#overlay-recorded-video')).not.toHaveAttribute('src', /.+/);
            await expect(page.locator('#open-stream')).toBeHidden();
        }
        expect(pageErrors).toEqual([]);
    });
}

test('an explicit game replay-gate override remains authoritative when team context fails', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_RECORDED_VIDEO__ = true;
        window.__OVERLAY_GAME_TEAM_PASS_OVERRIDE__ = false;
        window.__OVERLAY_FAIL_TEAM_CONTEXT__ = true;
    });
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#replay-access-gate')).toBeHidden();
    await expect(page.locator('#overlay-recorded-video')).toBeVisible();
    await expect(page.locator('#overlay-recorded-video')).toHaveAttribute('src', '/overlay-recording-fixture.mp4');
    expect(await page.evaluate(() => window.__OVERLAY_ENTITLEMENT_READS__ || 0)).toBe(0);
    expect(pageErrors).toEqual([]);
});

test('completed game gates its recorded video without requiring replay query mode', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_RECORDED_VIDEO__ = true;
        window.__OVERLAY_TEAM_PASS_GATE__ = true;
        window.__OVERLAY_TEAM_PASS_STATE__ = 'locked';
        window.__OVERLAY_COMPLETED_GAME__ = true;
    });
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_ENTITLEMENT_READS__ || 0)).toBe(1);
    await expect(page.locator('#replay-access-gate')).toBeVisible();
    await expect(page.locator('#replay-access-gate')).toContainText('Replay access required');
    await expect(page.locator('#overlay-recorded-video')).not.toHaveAttribute('src', /.+/);
    await expect(page.locator('#open-stream')).toBeHidden();
    await expect(page.locator('#watch-replay')).toBeVisible();
    await expect(page.locator('#watch-replay')).toHaveAttribute(
        'href',
        'live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true'
    );
    expect(pageErrors).toEqual([]);
});

test('signed-out overlay redirects a sanitized Diamond projection to the Diamond overlay', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_AUTH_USER__ = null;
        window.__OVERLAY_TRACKING_ENGINE__ = 'diamond-v2';
    });
    await page.route('**/live-game-diamond-v2.html?*', (route) => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>Diamond overlay fixture</title>'
    }));
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });

    await expect(page).toHaveURL(`${baseURL}/live-game-diamond-v2.html?teamId=team-1&gameId=game-1&overlay=true`);
    expect(pageErrors).toEqual([]);
});

test('signed-out viewers can read chat but cannot post from the overlay', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_AUTH_USER__ = null;
        sessionStorage.setItem('liveChatAnonName', 'Fan Riley');
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    // The one-shot fixture delivery must follow initial auth-driven resubscription.
    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_AUTH_CALLBACK__)).toBe('function');
    await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__([{
        id: 'chat-1', senderName: 'Taylor', text: 'Readable for everyone', createdAt: Date.now()
    }]));
    await page.locator('[data-panel="chat"]').click();

    await expect(page.locator('#chat-list')).toContainText('Readable for everyone');
    await expect(page.locator('#chat-input')).toBeDisabled();
    await expect(page.locator('#chat-status')).toContainText('Sign in to join');
    await expect(page.locator('#chat-sign-in')).toBeVisible();
    await expect(page.locator('#chat-sign-in')).toHaveAttribute('href', '/app/#/auth?next=%2Flive-game-overlay.html%3FteamId%3Dteam-1%26gameId%3Dgame-1');
    await expect(page.locator('#chat-anon-notice')).toContainText('Chatting as Fan Riley');
    await expect(page.locator('#anon-edit')).toBeHidden();
    expect(await page.evaluate(() => sessionStorage.getItem('liveChatAnonName'))).toBe('Fan Riley');
    await expect(page.locator('#chat-reactions')).toBeHidden();
    expect(await page.evaluate(() => window.__OVERLAY_POSTED_CHAT__ || [])).toEqual([]);
    expect(pageErrors).toEqual([]);
});

test('signed-out public replay uses the sanitized projected game video when private replay metadata is unavailable', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_AUTH_USER__ = null;
        window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true&videoId=ignored&unknown=ignored`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#overlay-video')).toHaveAttribute('src', /youtube\.com\/embed\/PK1HyC37doc/);
    await expect(page.locator('#open-stream')).toHaveAttribute('href', 'https://www.youtube.com/watch?v=PK1HyC37doc');
    await expect(page.locator('#replay-access-gate')).toBeHidden();
    await page.locator('#game-actions-toggle').click();
    await expect(page.locator('#classic-view-link')).toHaveCount(0);
    await expect(page.locator('#game-details-link')).toHaveAttribute('href', 'game.html#teamId=team-1&gameId=game-1');
    expect(await page.evaluate(() => window.__OVERLAY_ENTITLEMENT_READS__ || 0)).toBe(0);
    expect(pageErrors).toEqual([]);
});

test('signed-out public replay can use a server-approved recording without private team context', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_AUTH_USER__ = null;
        window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
        window.__OVERLAY_PUBLIC_VIDEO_URL__ = 'https://cdn.example.test/public-replay.mp4';
        window.__OVERLAY_FAIL_TEAM_CONTEXT__ = true;
    });
    await page.route('https://cdn.example.test/public-replay.mp4', (route) => route.fulfill({
        status: 200,
        contentType: 'video/mp4',
        body: ''
    }));
    await stubRealOverlayModules(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#overlay-recorded-video')).toHaveAttribute('src', 'https://cdn.example.test/public-replay.mp4');
    await expect(page.locator('#replay-access-gate')).toBeHidden();
    expect(await page.evaluate(() => window.__OVERLAY_ENTITLEMENT_READS__ || 0)).toBe(0);
    expect(pageErrors).toEqual([]);
});

test('signed-in overlay chat hides the sign-in control', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-input')).toBeEnabled();
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#chat-sign-in')).toBeHidden();
});

test('overlay chat waits for the restored session before asking the viewer to sign in', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_HOLD_AUTH__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_AUTH_CALLBACK__)).toBe('function');
    await page.locator('[data-panel="chat"]').click();
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#chat-status')).toHaveText('Checking your sign-in…');
    await expect(page.locator('#chat-sign-in')).toBeHidden();
    await expect(page.locator('#chat-input')).toBeDisabled();
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__({ uid: 'viewer-1', displayName: 'Alex Viewer' }));
    await expect(page.locator('#chat-input')).toBeEnabled();
    await expect(page.locator('#chat-sign-in')).toBeHidden();
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__(null));
    await expect(page.locator('#chat-sign-in')).toBeVisible();
    await expect(page.locator('#chat-input')).toBeDisabled();
});

for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 480 }, { width: 844, height: 390 }, { width: 1280, height: 720 }]) {
    test(`overlay chat replies stay readable at ${viewport.width}x${viewport.height}`, async ({ page, baseURL }) => {
        const pageErrors = collectPageErrors(page);
        await page.setViewportSize(viewport);
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page);
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
        await page.locator('[data-panel="chat"]').click();
        await expect(page.locator('#chat-input')).toBeEnabled();
        expect(pageErrors).toEqual([]);
        await page.locator('#chat-input').fill('@al');
        await page.locator('#mention-allplays').click();
        await page.locator('#chat-input').pressSequentially('status?');
        await page.locator('#chat-send').click();
        const reply = page.locator('#chat-list .chat-message').filter({ hasText: 'the press is working' });
        await expect(reply).toContainText('the press is working');
        await expect(reply).toBeInViewport({ ratio: 1 });
        const geometry = await page.locator('#chat-list').evaluate((list) => ({
            height: list.clientHeight,
            remaining: list.scrollHeight - list.scrollTop - list.clientHeight
        }));
        expect(geometry.height, 'the conversation needs room to show a complete reply').toBeGreaterThanOrEqual(80);
        expect(geometry.remaining, 'the newest reply must be scrolled into view').toBeLessThanOrEqual(1);
        await expect(page.locator('#chat-input')).toBeInViewport({ ratio: 1 });
        await page.locator('[data-panel="insights"]').click();
        await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__(Array.from({ length: 30 }, (_, index) => ({
            id: `incoming-${index}`, senderName: 'Taylor', text: `Incoming reply ${index}`, createdAt: Date.now() + index
        }))));
        await page.locator('[data-panel="chat"]').click();
        await expect(page.locator('#chat-list .chat-message').filter({ hasText: /^Incoming reply 29$/ })).toBeInViewport({ ratio: 1 });
        expect(pageErrors).toEqual([]);
    });
}

for (const query of ['demo=1', 'teamId=team-1&gameId=game-1&replay=true']) {
    test(`read-only overlay chat uses the full landscape panel: ${query}`, async ({ page, baseURL }) => {
        const pageErrors = collectPageErrors(page);
        await page.setViewportSize({ width: 844, height: 390 });
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page);
        await page.goto(`${baseURL}/live-game-overlay.html?${query}`, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#live-status')).not.toHaveText('Loading');
        expect(pageErrors).toEqual([]);
        await page.locator('[data-panel="chat"]').click();
        await expect(page.locator('#chat-form')).toBeHidden();
        const widths = await page.evaluate(() => ({
            panel: document.querySelector('#chat-view').clientWidth,
            list: document.querySelector('#chat-list').clientWidth
        }));
        expect(widths.list).toBeGreaterThan(widths.panel * 0.9);
    });
}

test('overlay uses the legacy account name instead of a stored chat nickname', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        sessionStorage.setItem('liveChatDisplayName:viewer-1', 'Old chat nickname');
        sessionStorage.setItem('liveChatAnonName', 'Guest nickname');
        window.__OVERLAY_AUTH_USER__ = { uid: 'viewer-1', displayName: 'Alexandra Long Account Name' };
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-panel="chat"]').click();
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#chat-status')).toHaveText('Chatting as Alexandra Long Account Name');
    await expect(page.locator('#chat-anon-notice')).toBeHidden();
    await expect(page.locator('#anon-change-btn')).toBeHidden();
    await expect(page.locator('#anon-edit')).toBeHidden();

    await page.locator('#chat-input').fill('Account name message');
    await page.locator('#chat-form').getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_POSTED_CHAT__ || [])).toEqual([{
        teamId: 'team-1',
        gameId: 'game-1',
        message: {
            text: 'Account name message',
            senderId: 'viewer-1',
            senderName: 'Alexandra Long Account Name',
            senderPhotoUrl: null,
            isAnonymous: false
        }
    }]);
    await page.getByRole('button', { name: 'Send clap reaction' }).click();
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_POSTED_CHAT__?.[1]?.message.senderName)).toBe('Alexandra Long Account Name');
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__({ uid: 'viewer-2', displayName: 'Taylor Account' }));
    await expect(page.locator('#chat-status')).toHaveText('Chatting as Taylor Account');
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__({ uid: 'viewer-3' }));
    await expect(page.locator('#chat-status')).toHaveText('Chatting as Fan');
    expect(pageErrors).toEqual([]);
});

test('overlay keeps legacy guest-name controls separate from the signed-in account', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_AUTH_USER__ = null;
        sessionStorage.setItem('liveChatAnonName', 'Guest Riley');
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    const viewerPath = '/live-game-overlay.html?teamId=team-1&gameId=game-1#chat';
    await page.goto(`${baseURL}${viewerPath}`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-panel="chat"]').click();
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#chat-sign-in')).toHaveAttribute('href', `/app/#/auth?next=${encodeURIComponent(viewerPath)}`);
    await expect(page.locator('#chat-anon-notice')).toContainText('Guest Riley');
    await page.locator('#anon-change-btn').click();
    await page.locator('#anon-input').fill('ALL PLAYS');
    await page.locator('#anon-save').click();
    await expect(page.locator('#chat-status')).toContainText('ALL PLAYS is a reserved name.');
    await page.locator('#anon-input').fill('  Guest   Taylor  ');
    await page.locator('#anon-save').click();
    await expect(page.locator('#chat-anon-notice')).toContainText('Guest Taylor');
    expect(await page.evaluate(() => sessionStorage.getItem('liveChatAnonName'))).toBe('Guest Taylor');
    await expect(page.locator('#chat-input')).toBeDisabled();
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__({ uid: 'viewer-1', displayName: 'Alex Viewer' }));
    await expect(page.locator('#chat-status')).toHaveText('Chatting as Alex Viewer');
    await expect(page.locator('#chat-anon-notice')).toBeHidden();
    await expect(page.locator('#anon-edit')).toBeHidden();
    await expect(page.locator('#chat-input')).toBeEnabled();
    await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__(null));
    await expect(page.locator('#chat-anon-notice')).toContainText('Guest Taylor');
    expect(await page.evaluate(() => window.__OVERLAY_POSTED_CHAT__ || [])).toEqual([]);
    expect(pageErrors).toEqual([]);
});

test('signed-in mobile chat keeps mentions and every reaction reachable without overflow', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    // Initial sign-in replaces the chat subscription; deliver the fixture afterward.
    await expect(page.locator('#chat-input')).toBeEnabled();
    await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__([{
        id: 'mobile-unread', senderName: 'Taylor', text: 'New mobile message', createdAt: Date.now() + 1000
    }]));
    await expect(page.locator('#chat-badge')).toHaveText('1');
    await expect(page.locator('#chat-badge')).toBeVisible();
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-badge')).toBeHidden();
    await expect(page.locator('#insights-panel')).toBeVisible();
    await expect(page.locator('#chat-input')).toBeEnabled();
    await expect(page.locator('#chat-reactions .chat-reaction-button')).toHaveCount(5);

    const layout = await getResponsiveLayout(page);
    expectLayoutInsideViewport(layout);
    const chatBounds = await page.evaluate(() => {
        const panel = document.querySelector('#insights-panel').getBoundingClientRect();
        const composer = document.querySelector('#chat-form').getBoundingClientRect();
        return {
            composerLeft: composer.left,
            composerRight: composer.right,
            composerBottom: composer.bottom,
            panelLeft: panel.left,
            panelRight: panel.right,
            panelBottom: panel.bottom
        };
    });
    expect(chatBounds.composerLeft).toBeGreaterThanOrEqual(chatBounds.panelLeft);
    expect(chatBounds.composerRight).toBeLessThanOrEqual(chatBounds.panelRight);
    expect(chatBounds.composerBottom).toBeLessThanOrEqual(chatBounds.panelBottom);
    expect(pageErrors).toEqual([]);
});

test('chat write failure restores the draft without disrupting the live overlay', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_FAIL_CHAT_SEND__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-panel="chat"]').click();
    await page.locator('#chat-input').fill('Keep this draft');
    await page.locator('#chat-form').getByRole('button', { name: 'Send', exact: true }).click();

    await expect(page.locator('#chat-input')).toHaveValue('Keep this draft');
    await expect(page.locator('#chat-status')).toContainText('Message failed to send');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#overlay-video')).toBeVisible();
    expect(pageErrors).toEqual([]);
});

test('ALL PLAYS failure posts the canonical fallback without disrupting the game', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_FAIL_AI__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    await page.locator('[data-panel="chat"]').click();
    await page.locator('#chat-input').fill('@ALL PLAYS status?');
    await page.locator('#chat-form').getByRole('button', { name: 'Send', exact: true }).click();

    await expect(page.locator('#chat-list')).toContainText('ALL PLAYS is unavailable right now.');
    await expect(page.locator('#ai-thinking')).toBeHidden();
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#overlay-video')).toBeVisible();
    expect((await page.evaluate(() => window.__OVERLAY_POSTED_CHAT__)).at(-1).message).toEqual({
        text: 'ALL PLAYS is unavailable right now.',
        senderId: 'viewer-1',
        senderName: 'Alex Viewer',
        senderPhotoUrl: null,
        isAnonymous: false
    });
    expect(pageErrors).toEqual([]);
});

test('replay mode synchronizes saved plays, score, lineup, chat, reactions, and video controls', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_YOUTUBE_COMMANDS__ = [];
        window.addEventListener('message', (event) => {
            if (event.data?.source !== 'overlay-youtube-fixture') return;
            try {
                window.__OVERLAY_YOUTUBE_COMMANDS__.push(JSON.parse(event.data.payload));
            } catch {
                // Ignore non-command player messages.
            }
        });
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#live-status')).toHaveText('REPLAY');
    expect(pageErrors).toEqual([]);
    await expect(page.locator('#replay-controls')).toBeVisible();
    await expect(page.locator('#replay-duration')).toHaveText('11:30');
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(page.locator('#event-list')).not.toContainText('Lane opens the replay scoring');

    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '50';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#replay-current')).toHaveText('5:45');
    await expect(page.locator('#game-clock')).toHaveText('5:45');
    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#event-list')).toContainText('Lane opens the replay scoring');
    await expect(page.locator('#on-field-list')).toContainText('Sam Gray');
    await page.getByRole('button', { name: '50×' }).click();
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    await expect(page.locator('#replay-play .replay-pause-glyph')).toBeVisible();
    await expect(page.locator('#replay-current')).not.toHaveText('5:45');
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'Pause replay' }).click();
    await page.locator('[data-panel="insights"]').click();
    await page.locator('#leaders-tab').click();
    await expect(page.locator('#leader-list')).toContainText('1 GOALS');
    await expect(page.locator('#leader-list')).toContainText('1 SHOTS');
    await expect(page.locator('#event-list')).toContainText('Lane opens the replay scoring');
    await expect(page.locator('#event-list')).toContainText('Gray tests the keeper');
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
    await expect(page.locator('#replay-play .replay-play-glyph')).toBeVisible();
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-list')).toContainText('Saved replay message');
    await expect(page.locator('#chat-list .chat-message strong')).toHaveText('Saved replay message');
    await expect(page.locator('#chat-list .chat-mention')).toHaveText('@ALL PLAYS');
    await expect(page.locator('#chat-list img.chat-avatar')).toBeVisible();
    await expect(page.locator('#chat-form')).toBeHidden();
    await expect(page.locator('#chat-reactions')).toBeHidden();

    await page.getByRole('button', { name: '4×' }).click();
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.locator('#reactions-overlay .floating-reaction')).toContainText('❤️', { timeout: 3000 });
    await page.getByRole('button', { name: 'Pause replay' }).click();

    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '100';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#event-list')).toContainText('Lane scores the replay winner');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#replay-current')).toHaveText('11:30');
    await expect(page.locator('#game-clock')).toHaveText('11:30');

    await page.getByRole('button', { name: 'Restart replay' }).click();
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(page.locator('#game-clock')).toHaveText('0:00');
    await expect(page.locator('#chat-list')).not.toContainText('Saved replay message');
    await page.getByRole('button', { name: 'Pause replay' }).click();
    await page.getByRole('button', { name: '1×' }).click();
    await page.getByRole('button', { name: 'Play replay' }).click();
    await page.getByRole('button', { name: 'Pause replay' }).click();
    expect(await page.evaluate(() => window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0)).toBe(0);
    await expect(page.locator('#overlay-video')).toHaveAttribute('src', /enablejsapi=1/);
    await expect.poll(async () => page.evaluate(() => (
        window.__OVERLAY_YOUTUBE_COMMANDS__ || []
    ).map((command) => command.func))).toEqual(expect.arrayContaining(['seekTo', 'playVideo', 'pauseVideo', 'setPlaybackRate']));
    expect(pageErrors).toEqual([]);
});

test('manual YouTube seeking rebuilds replay stats and the overlay offers canonical 50× catch-up', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_YOUTUBE_COMMANDS__ = [];
        window.addEventListener('message', (event) => {
            if (event.data?.source !== 'overlay-youtube-fixture') return;
            try {
                window.__OVERLAY_YOUTUBE_COMMANDS__.push(JSON.parse(event.data.payload));
            } catch {
                // Ignore non-command player messages.
            }
        });
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    expect(pageErrors).toEqual([]);
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(page.locator('#overlay-video')).toHaveAttribute('src', /https:\/\/www\.youtube\.com\/embed\//);

    await expect.poll(() => page.frames().some((frame) => frame.url().startsWith('https://www.youtube.com/embed/'))).toBe(true);
    const youtubeFrame = page.frames().find((frame) => frame.url().startsWith('https://www.youtube.com/embed/'));
    expect(youtubeFrame).toBeTruthy();
    await expect.poll(async () => page.evaluate(() => (
        window.__OVERLAY_YOUTUBE_COMMANDS__ || []
    ).map((command) => command.func))).toContain('seekTo');
    await youtubeFrame.evaluate(() => {
        parent.postMessage(JSON.stringify({
            event: 'infoDelivery',
            info: { currentTime: 690, duration: 690, playerState: 2 }
        }), '*');
    });

    await expect(page.locator('#replay-current')).toHaveText('11:30');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#period')).toHaveText('H2');
    await expect(page.locator('#event-list')).toContainText('Lane scores the replay winner');
    await page.locator('[data-panel="insights"]').click();
    await page.getByRole('tab', { name: 'Leaders' }).click();
    await expect(page.locator('#leader-list')).toContainText('Avery Lane');
    await expect(page.locator('#leader-list')).toContainText('2 GOALS');

    const fiftyTimes = page.getByRole('button', { name: '50×' });
    await expect(fiftyTimes).toBeVisible();
    await fiftyTimes.click();
    await expect(fiftyTimes).toHaveAttribute('aria-pressed', 'true');

    await page.evaluate(() => { window.__OVERLAY_YOUTUBE_COMMANDS__ = []; });
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.locator('#replay-current')).not.toHaveText('0:00');
    await expect(page.locator('#replay-scan-status')).toContainText('50× game scan');
    await expect(page.locator('#replay-scan-status')).toContainText('Video catches up when paused');
    const scanPresentation = await page.locator('#replay-scan-status').evaluate((element) => {
        const rectangle = element.getBoundingClientRect();
        const stage = document.querySelector('#broadcast-stage').getBoundingClientRect();
        const backgroundColor = getComputedStyle(element).backgroundColor;
        const alphaMatch = backgroundColor.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/);
        return {
            coversStage: Math.abs(rectangle.left - stage.left) < 1
                && Math.abs(rectangle.right - stage.right) < 1
                && Math.abs(rectangle.top - stage.top) < 1
                && Math.abs(rectangle.bottom - stage.bottom) < 1,
            hasOpaqueBackground: !alphaMatch || Number(alphaMatch[1]) === 1
        };
    });
    expect(scanPresentation).toEqual({ coversStage: true, hasOpaqueBackground: true });
    await page.waitForTimeout(700);
    const scanningCommands = await page.evaluate(() => window.__OVERLAY_YOUTUBE_COMMANDS__ || []);
    expect(scanningCommands.filter((command) => command.func === 'seekTo')).toHaveLength(1);
    expect(scanningCommands.some((command) => command.func === 'pauseVideo')).toBe(true);
    expect(scanningCommands.some((command) => command.func === 'playVideo')).toBe(false);

    await page.getByRole('button', { name: 'Pause replay' }).click();
    await expect(page.locator('#replay-scan-status')).toBeHidden();
    await expect.poll(async () => page.evaluate(() => (
        window.__OVERLAY_YOUTUBE_COMMANDS__ || []
    ).filter((command) => command.func === 'seekTo').length)).toBe(2);
    expect(pageErrors).toEqual([]);
});

test('mobile replay controls stay on screen without covering the scoreboard', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#replay-controls')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restart replay' })).toBeVisible();
    // Narrow replay layouts offer the same speeds in one list.
    const speeds = page.getByRole('combobox', { name: 'Replay speed' });
    await expect(speeds.locator('option')).toHaveText(['1×', '2×', '3×', '4×', '10×', '20×', '50×']);
    await speeds.selectOption('20');
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.locator('#replay-scan-status')).toBeVisible();
    await expect(page.locator('#replay-scan-status')).toContainText('20× game scan');
    const scanBounds = await page.locator('#replay-scan-status').evaluate((element) => {
        const rectangle = element.getBoundingClientRect();
        const stage = document.querySelector('#broadcast-stage').getBoundingClientRect();
        return {
            left: rectangle.left,
            right: rectangle.right,
            top: rectangle.top,
            bottom: rectangle.bottom,
            stageLeft: stage.left,
            stageRight: stage.right,
            stageTop: stage.top,
            stageBottom: stage.bottom
        };
    });
    expect(scanBounds.left).toBeCloseTo(scanBounds.stageLeft, 0);
    expect(scanBounds.right).toBeCloseTo(scanBounds.stageRight, 0);
    expect(scanBounds.top).toBeCloseTo(scanBounds.stageTop, 0);
    expect(scanBounds.bottom).toBeCloseTo(scanBounds.stageBottom, 0);
    await page.getByRole('button', { name: 'Pause replay' }).click();

    const layout = await page.evaluate(() => {
        const score = document.querySelector('#score-bug').getBoundingClientRect();
        const controls = document.querySelector('#replay-controls').getBoundingClientRect();
        return {
            noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
            scoreBottom: score.bottom,
            controlsTop: controls.top,
            controlsRight: controls.right,
            viewportWidth: window.innerWidth
        };
    });
    expect(layout.noHorizontalOverflow).toBe(true);
    expect(layout.scoreBottom).toBeLessThanOrEqual(layout.controlsTop);
    expect(layout.controlsRight).toBeLessThanOrEqual(layout.viewportWidth);

    await page.locator('#scoreboard-toggle').click();
    await expect(page.locator('#score-bug')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('#score-bug')).toHaveCSS('visibility', 'hidden');
    const hiddenScoreLayout = await page.evaluate(() => ({
        scoreVisibility: getComputedStyle(document.querySelector('#score-bug')).visibility,
        controlsTop: document.querySelector('#replay-controls').getBoundingClientRect().top,
        controlsRight: document.querySelector('#replay-controls').getBoundingClientRect().right,
        viewportWidth: window.innerWidth
    }));
    expect(hiddenScoreLayout.scoreVisibility).toBe('hidden');
    // Hiding the score gives its row back to the video above the bottom dock.
    expect(hiddenScoreLayout.controlsTop).toBeGreaterThan(600);
    expect(hiddenScoreLayout.controlsRight).toBeLessThanOrEqual(hiddenScoreLayout.viewportWidth);
    expect(pageErrors).toEqual([]);
});

test('recorded replay scan keeps the event timeline moving while the video is intentionally paused', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_RECORDED_VIDEO__ = true; });
    await stubRealOverlayModules(page);
    await page.route('**/overlay-recording-fixture.mp4', (route) => route.abort());

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    const playbackButton = page.locator('#replay-play');
    await expect(playbackButton).toBeVisible();
    await page.getByRole('button', { name: '50×' }).click();
    if (await playbackButton.getAttribute('data-replay-action') === 'play') {
        await playbackButton.click();
    }
    await expect(playbackButton).toHaveAttribute('data-replay-action', 'pause');
    await page.locator('#overlay-recorded-video').dispatchEvent('pause');

    await expect(page.locator('#replay-scan-status')).toBeVisible();
    await expect(page.locator('#replay-current')).not.toHaveText('0:00');
    await expect(page.getByRole('button', { name: 'Pause replay' })).toBeVisible();
    expect(pageErrors).toEqual([]);
});

test('a delayed recorded replay joins the current timeline instead of restarting out of sync', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_RECORDED_VIDEO__ = true;
        window.__OVERLAY_DELAY_TEAM_CONTEXT__ = true;
        Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
            configurable: true,
            get() { return 690; }
        });
        Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
            configurable: true,
            get() { return this.__overlayCurrentTime || 0; },
            set(value) { this.__overlayCurrentTime = Number(value) || 0; }
        });
        HTMLMediaElement.prototype.play = function play() {
            this.__overlayPlayCalls = (this.__overlayPlayCalls || 0) + 1;
            return Promise.resolve();
        };
        HTMLMediaElement.prototype.pause = function pause() {
            this.__overlayPauseCalls = (this.__overlayPauseCalls || 0) + 1;
        };
        HTMLMediaElement.prototype.load = function load() {};
    });
    await stubRealOverlayModules(page);
    await page.route('**/overlay-recording-fixture.mp4', (route) => route.abort());

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#replay-controls')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '50';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#replay-current')).toHaveText('5:45');
    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#overlay-recorded-video')).toBeHidden();

    await page.evaluate(() => window.__OVERLAY_RELEASE_TEAM_CONTEXT__());
    await expect(page.locator('#overlay-recorded-video')).toBeVisible();
    await page.locator('#overlay-recorded-video').dispatchEvent('loadedmetadata');
    await expect.poll(() => page.locator('#overlay-recorded-video').evaluate((video) => video.currentTime)).toBe(345);
    await expect(page.locator('#home-score')).toHaveText('1');
    expect(pageErrors).toEqual([]);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    test(`keeps the home team name neutral while team details load at ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.addInitScript(() => {
            window.__OVERLAY_DELAY_TEAM_CONTEXT__ = true;
            window.__OVERLAY_ACTION_TEST_GAME__ = { homeTeamName: undefined, videoUrl: null };
        });
        await stubRealOverlayModules(page);

        await page.goto('/live-game-overlay.html?teamId=team-1&gameId=game-1', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#home-score')).toHaveText('3');
        await expect(page.locator('#home-team-name')).toHaveText('–');
        await expect(page.locator('.score-team[data-side="home"] .team-side')).toHaveText('Home');

        await page.evaluate(() => window.__OVERLAY_RELEASE_TEAM_CONTEXT__());
        await expect(page.locator('#home-team-name')).toHaveText('Current Academy');
    });
}

test('optional team context retries a transient first read before applying stream settings', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_FAIL_TEAM_CONTEXT_ONCE__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_GET_TEAM_CONTEXT_CALLS__)).toBe(2);
    await expect(page.locator('#home-team-photo')).toHaveAttribute('src', /current-academy\.svg/);
    await expect(page.locator('#overlay-video')).toBeVisible();
    await expect(page.locator('#connection-message')).toBeHidden();
    expect(pageErrors).toEqual([]);
});

test('repeated team context failure stays passive to the live game feed', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_FAIL_TEAM_CONTEXT__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => window.__OVERLAY_GET_TEAM_CONTEXT_CALLS__)).toBe(2);
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#overlay-video')).toBeVisible();
    await expect(page.locator('#connection-message')).toContainText('after two attempts');
    expect(pageErrors).toEqual([]);
});

test('replay history failure leaves the saved video and final game state usable', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_FAIL_REPLAY_EVENTS__ = true;
        window.__OVERLAY_FAIL_REPLAY_CHAT__ = true;
        window.__OVERLAY_FAIL_REPLAY_REACTIONS__ = true;
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#live-status')).toHaveText('REPLAY');
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#overlay-video')).toBeVisible();
    await expect(page.locator('#connection-message')).toContainText('after two attempts');
    await expect(page.locator('#event-list')).toContainText('temporarily unavailable');
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeDisabled();
    expect(await page.evaluate(() => ({
        events: window.__OVERLAY_GET_REPLAY_EVENTS_CALLS__,
        chat: window.__OVERLAY_GET_REPLAY_CHAT_CALLS__,
        reactions: window.__OVERLAY_GET_REPLAY_REACTIONS_CALLS__
    }))).toEqual({ events: 2, chat: 2, reactions: 2 });
    expect(await page.evaluate(() => window.__OVERLAY_LIVE_SUBSCRIPTIONS__ || 0)).toBe(0);
    expect(pageErrors).toEqual([]);
});

test('replay history retries a transient first-load failure before exposing the timeline', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_FAIL_REPLAY_EVENTS_ONCE__ = true;
        window.__OVERLAY_FAIL_REPLAY_CHAT_ONCE__ = true;
        window.__OVERLAY_FAIL_REPLAY_REACTIONS_ONCE__ = true;
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeEnabled();
    await expect(page.locator('#replay-duration')).toHaveText('11:30');
    await expect(page.locator('#connection-message')).toBeHidden();
    expect(await page.evaluate(() => ({
        events: window.__OVERLAY_GET_REPLAY_EVENTS_CALLS__,
        chat: window.__OVERLAY_GET_REPLAY_CHAT_CALLS__,
        reactions: window.__OVERLAY_GET_REPLAY_REACTIONS_CALLS__
    }))).toEqual({ events: 2, chat: 2, reactions: 2 });
    expect(pageErrors).toEqual([]);
});

test('replay chat remains aligned when the first tracked event starts mid-game', async ({ page, baseURL }) => {
    // This scenario injects acknowledgements within the 1.6s stale-seek window.
    // Iframe navigation uses real time; keep Date stable so slow CI cannot
    // expire that window before the deliberately stale acknowledgement arrives.
    await page.clock.setFixedTime(new Date('2026-11-28T12:00:00Z'));
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_RESUMED_REPLAY__ = true; });
    await stubRealOverlayModules(page);
    let releaseEmbed;
    const responseGate = new Promise(resolve => { releaseEmbed = resolve; });
    await stubYouTubeEmbed(page, { responseGate });

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#replay-duration')).toHaveText('21:00');
    await page.locator('[data-panel="chat"]').click();
    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '50';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#chat-list')).not.toContainText('Twenty-one minute update');

    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '100';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#chat-list')).toContainText('Twenty-one minute update');

    // YouTube may acknowledge rapid seek commands out of order. A delayed
    // echo from the earlier 50% seek must not rewind the latest 100% state.
    releaseEmbed();
    // Replay controls can render before the embedded player's navigation commits.
    // Keep that ordering deterministic and await the frame before injecting echoes.
    await expect.poll(() => page.frames().some((frame) => frame.url().startsWith('https://www.youtube.com/embed/'))).toBe(true);
    const youtubeFrame = page.frames().find((frame) => frame.url().startsWith('https://www.youtube.com/embed/'));
    expect(youtubeFrame).toBeTruthy();
    await youtubeFrame.evaluate(() => {
        parent.postMessage(JSON.stringify({
            event: 'infoDelivery',
            info: { currentTime: 630, playerState: 2 }
        }), '*');
    });
    await page.waitForTimeout(50);
    await expect(page.locator('#chat-list')).toContainText('Twenty-one minute update');

    // A stale pause acknowledgement from an earlier seek must not pause active
    // playback after a newer seek has already been accepted by the player.
    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '80';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.value = '90';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.getByRole('button', { name: 'Pause replay' })).toBeVisible();
    await youtubeFrame.evaluate(() => {
        parent.postMessage(JSON.stringify({
            event: 'infoDelivery',
            info: { currentTime: 1008, playerState: 2 }
        }), '*');
    });
    await page.waitForTimeout(50);
    await expect(page.getByRole('button', { name: 'Pause replay' })).toBeVisible();
    await expect(page.locator('#replay-current')).not.toHaveText('16:48');
    await page.getByRole('button', { name: 'Pause replay' }).click();
    expect(pageErrors).toEqual([]);
});

test('replay excludes stale events and conversation from before the latest tracker reset', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_RESET_REPLAY__ = true;
    });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#replay-duration')).toHaveText('0:30');
    await page.locator('#replay-progress').evaluate((input) => {
        input.value = '100';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#event-list')).toContainText('Fresh post-reset goal');
    await expect(page.locator('#event-list')).not.toContainText('Stale pre-reset goal');
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-list')).toContainText('Fresh chat after reset');
    await expect(page.locator('#chat-list')).not.toContainText('Stale chat before reset');
    expect(pageErrors).toEqual([]);
});

test('a complete empty replay history remains distinct from a failed history load', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_EMPTY_REPLAY_EVENTS__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-score')).toHaveText('3');
    await expect(page.locator('#away-score')).toHaveText('2');
    await expect(page.locator('#event-list')).toContainText('Replay ready');
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeEnabled();
    await expect(page.locator('#connection-message')).toBeHidden();
    expect(await page.evaluate(() => window.__OVERLAY_GET_REPLAY_EVENTS_CALLS__)).toBe(1);
    expect(pageErrors).toEqual([]);
});

test('optional roster loading recovers once without hiding lineup positions', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_FAIL_PLAYERS_ONCE__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#on-field-list')).toContainText('Avery Lane');
    await expect(page.locator('#bench-list')).toContainText('Sam Gray');
    await expect(page.locator('#connection-message')).toBeHidden();
    expect(await page.evaluate(() => window.__OVERLAY_GET_PLAYERS_CALLS__)).toBe(2);
    expect(pageErrors).toEqual([]);
});

test('repeated roster failure preserves live lineup positions and surfaces a retryable warning', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => { window.__OVERLAY_FAIL_PLAYERS__ = true; });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#on-field-list')).toContainText('Player 1');
    await expect(page.locator('#bench-list')).toContainText('Player 1');
    await expect(page.locator('#connection-message')).toContainText('after two attempts');
    await expect(page.locator('#connection-message')).toContainText('refresh to retry');
    expect(await page.evaluate(() => window.__OVERLAY_GET_PLAYERS_CALLS__)).toBe(2);
    expect(pageErrors).toEqual([]);
});

test('recorded replay does not advance when browser playback is rejected', async ({ page, baseURL }) => {
    const pageErrors = collectPageErrors(page);
    await page.addInitScript(() => {
        window.__OVERLAY_RECORDED_VIDEO__ = true;
        Object.defineProperty(HTMLMediaElement.prototype, 'duration', {
            configurable: true,
            get() { return 690; }
        });
        HTMLMediaElement.prototype.play = function play() {
            this.__overlayPlayCalls = (this.__overlayPlayCalls || 0) + 1;
            return Promise.reject(new Error('autoplay blocked'));
        };
        HTMLMediaElement.prototype.pause = function pause() {};
        HTMLMediaElement.prototype.load = function load() {};
    });
    await stubRealOverlayModules(page);
    await page.route('**/overlay-recording-fixture.mp4', (route) => route.abort());

    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#overlay-recorded-video')).toBeVisible();
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await expect(page.locator('#replay-current')).toHaveText('0:00');
    await expect(page.locator('#connection-message')).toContainText('playback was blocked');
    expect(await page.locator('#overlay-recorded-video').evaluate((video) => video.__overlayPlayCalls)).toBe(1);
    expect(pageErrors).toEqual([]);
});

for (const outcome of ['allowed', 'denied', 'private', 'missing', 'deleted']) {
    test(`overlay public archive recorded playback ${outcome}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript((outcome) => {
            window.__OVERLAY_AUTH_USER__ = null;
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = !['denied', 'deleted'].includes(outcome);
            window.__OVERLAY_COMPLETED_GAME__ = true;
            window.__OVERLAY_REPLAY_MARKER__ = ['denied', 'deleted'].includes(outcome) ? true : undefined;
            window.__OVERLAY_FAIL_TEAM_CONTEXT__ = true;
        }, outcome);
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, outcome);
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
        await expectReplayPlayback(page, outcome, '#overlay-video', errors);
    });
}

for (const change of ['account-switch', 'sign-out', 'in-flight-sign-out']) {
    test(`overlay replay authorization refreshes after ${change}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript((change) => {
            window.__OVERLAY_AUTH_USER__ = { uid: 'first-user' };
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
            window.__OVERLAY_COMPLETED_GAME__ = true;
            window.__PLAYBACK_OUTCOME__ = 'allowed';
            window.__PLAYBACK_HOLD__ = change === 'in-flight-sign-out';
        }, change);
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, 'allowed');
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
        await expect(page.locator('#live-status')).toHaveText('REPLAY');
        await expect.poll(() => page.evaluate(() => typeof window.__FIRE_RAW_AUTH__)).toBe('function');
        if (change === 'in-flight-sign-out') {
            await expect.poll(() => page.evaluate(() => window.__PLAYBACK_PENDING__?.length || 0)).toBeGreaterThan(0);
        } else {
            await expectReplayPlayback(page, 'allowed', '#overlay-video', errors);
        }
        const reads = await page.evaluate(() => window.__PLAYBACK_READS__.length);
        await page.evaluate((change) => {
            window.__PLAYBACK_HOLD__ = false;
            window.__PLAYBACK_OUTCOME__ = change === 'account-switch' ? 'allowed' : 'denied';
            window.__FIRE_RAW_AUTH__(change === 'account-switch' ? { uid: 'second-user' } : null);
        }, change);
        if (change === 'in-flight-sign-out') {
            // Single-flight revalidation waits for the invalidated old read,
            // while media is already cleared synchronously on raw sign-out.
            expect(await page.evaluate(() => window.__PLAYBACK_READS__.length)).toBe(reads);
            await expect(page.locator('#overlay-video')).not.toHaveAttribute('src', /youtube\.com\/embed/);
            await page.evaluate(async () => {
                window.__PLAYBACK_PENDING__.forEach(resolve => resolve());
                await new Promise(resolve => setTimeout(resolve, 0));
            });
            await expect(page.locator('#overlay-video')).not.toHaveAttribute('src', /youtube\.com\/embed/);
        }
        await expect.poll(() => page.evaluate(() => window.__PLAYBACK_READS__.length)).toBeGreaterThan(reads);
        await expectReplayPlayback(page, change === 'account-switch' ? 'allowed' : 'denied', '#overlay-video', errors);
        await expect(page.locator('#live-status')).toHaveText('REPLAY');
        expect(errors).toEqual([]);
    });
}

for (const enrichment of ['team', 'roster']) {
    test(`overlay replay retains authorized video after delayed ${enrichment} enrichment`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript((enrichment) => {
            window.__OVERLAY_AUTH_USER__ = null;
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
            window.__OVERLAY_COMPLETED_GAME__ = true;
            window.__OVERLAY_DELAY_TEAM_CONTEXT__ = enrichment === 'team';
            window.__OVERLAY_DELAY_PLAYERS__ = enrichment === 'roster';
        }, enrichment);
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, 'allowed');
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
        await expect(page.locator('#live-status')).toHaveText('REPLAY');
        await expectReplayPlayback(page, 'allowed', '#overlay-video', errors);
        const reads = await page.evaluate(() => window.__PLAYBACK_READS__.length);
        await page.evaluate((enrichment) => {
            if (enrichment === 'team') window.__OVERLAY_RELEASE_TEAM_CONTEXT__();
            else window.__OVERLAY_RELEASE_PLAYERS__();
        }, enrichment);
        await expect.poll(() => page.evaluate(() => window.__PLAYBACK_READS__.length)).toBeGreaterThan(reads);
        await expectReplayPlayback(page, 'allowed', '#overlay-video', errors);
        await expect(page.locator('#live-status')).toHaveText('REPLAY');
        expect(errors).toEqual([]);
    });
}

for (const inFlight of [false, true]) for (const rejectProfile of [false, true]) {
    test(`overlay raw auth clears ${inFlight ? 'in-flight' : 'existing'} replay while profile is ${rejectProfile ? 'rejected' : 'pending'}`, async ({ page, baseURL }) => {
        const errors = await collectPageErrors(page);
        await page.addInitScript((inFlight) => {
            window.__RAW_REPLAY_USER__ = { uid: 'principal-A' };
            window.__PLAYBACK_HOLD__ = inFlight;
            window.__PLAYBACK_OUTCOME__ = 'allowed';
            window.__OVERLAY_AUTH_USER__ = { uid: 'principal-A' };
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
            window.__OVERLAY_COMPLETED_GAME__ = true;
        }, inFlight);
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, 'allowed');
        await stubDelayedProfileAuth(page);
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
        await verifyRawReplayAuthIsolation(page, { selector: '#overlay-video', inFlight, rejectProfile, errors });
    });
}

for (const scenario of ['unchanged', 'denied', 'deleted', 'error', 'changed', 'auth', 'overlap']) {
    test(`overlay completed projection polling ${scenario}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript(() => {
            window.__OVERLAY_AUTH_USER__ = null;
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
            window.__OVERLAY_COMPLETED_GAME__ = true;
        });
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, 'allowed');
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`);
        await verifyReplayProjectionPolling(page, { scenario, selector: '#overlay-video', errors });
    });
}

for (const scenario of ['allowed', 'denied', 'deleted', 'private', 'error', 'slow', 'slow-success', 'auth', 'pagehide', 'bfcache', 'visibility', 'unload', 'ordinary']) {
    test(`overlay explicit replay scheduled revalidation ${scenario}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.clock.install();
        await page.addInitScript(() => {
            window.__RAW_REPLAY_USER__ = { uid: 'same-principal' };
            window.__OVERLAY_AUTH_USER__ = { uid: 'same-principal' };
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = true;
            window.__OVERLAY_COMPLETED_GAME__ = true;
            window.__LIVE_GAME_TEAM__ = {};
            window.__LIVE_GAME_GAME__ = { status: 'completed', liveStatus: 'completed', isPublicProjection: true, videoUrl: null };
        });
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, 'allowed');
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1${scenario === 'ordinary' ? '' : '&replay=true'}`);
        await verifyExplicitReplayRevalidation(page, { scenario, selector: '#overlay-video', errors: await errors, reloadOnRestore: true });
    });
}

for (const replay of [true, false]) {
    test(`overlay explicit false replay marker skips archive probes in ${replay ? 'replay' : 'watch'}`, async ({ page, baseURL }) => {
        const errors = await collectPageErrors(page);
        await page.clock.install();
        await page.addInitScript(() => { window.__OVERLAY_AUTH_USER__ = null; window.__OVERLAY_NO_RESOLVED_VIDEO__ = true; window.__OVERLAY_NO_PUBLIC_VIDEO__ = true; window.__OVERLAY_COMPLETED_GAME__ = true; window.__OVERLAY_REPLAY_MARKER__ = false; });
        await stubRealOverlayModules(page);
        await stubReplayPlayback(page, 'allowed');
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1${replay ? '&replay=true' : ''}`);
        await expect(page.locator('#replay-controls')).toHaveCount(1);
        if (replay) await expect(page.locator('#replay-current')).toBeVisible();
        else {
            await expect.poll(() => page.evaluate(() => typeof window.__POLL_REPLAY_GAME__)).toBe('function');
            await page.evaluate(async () => { for (let i=0;i<3;i++) await window.__POLL_REPLAY_GAME__(); });
        }
        await page.clock.fastForward(60000);
        expect(await page.evaluate(() => window.__PLAYBACK_READS__?.length || 0)).toBe(0);
        await expect(page.locator('#overlay-video')).not.toHaveAttribute('src', /youtube.com\/embed/);
        expect(errors).toEqual([]);
    });
}


test('real overlay boot retains rolling player totals and reconciles pending chat on the same page', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`);
    await expect(page.locator('#chat-input')).toBeEnabled();
    await page.evaluate(() => {
        const rows = Array.from({ length: 81 }, (_, i) => ({
            id: `rolling-${i}`, type: 'stat', playerId: i < 10 ? 'p9' : 'p4',
            statKey: 'pts', value: i < 10 ? 10 : 1,
            description: `Rolling ${i}`, createdAt: 1000 + i,
            homeScore: i < 10 ? (i + 1) * 10 : 100 + i - 9, awayScore: 0
        }));
        window.__OVERLAY_HISTORY__ = rows;
        for (let n = 1; n <= rows.length; n++) window.__OVERLAY_EVENT_CALLBACK__(rows.slice(Math.max(0, n - 20), n));
        const older = Array.from({ length: 24 }, (_, i) => ({ id: `older-${i}`, text: `Older ${i}`, createdAt: i + 1 }));
        window.__CHAT_ROWS__ = [{ id: 'pending-own', text: 'My pending fixture', createdAt: null }, ...older];
        window.__OVERLAY_CHAT_CALLBACK__(window.__CHAT_ROWS__);
    });
    await expect(page.locator('#home-score')).toHaveText('171');
    await expect(page.locator('#event-list .event-card')).toHaveCount(60);
    await expect(page.locator('#play-page')).toContainText('of 81');
    await expect(page.locator('#event-list .event-card').first()).toContainText('Rolling 80');
    await expect(page.locator('#leader-list .player-row').first()).toContainText('100 PTS');
    await expect(page.locator('#chat-list')).toContainText('My pending fixture');
    await page.evaluate(() => {
        window.__CHAT_ROWS__[0].createdAt = 2000;
        window.__OVERLAY_CHAT_CALLBACK__(window.__CHAT_ROWS__);
        window.__OVERLAY_CHAT_CALLBACK__(window.__CHAT_ROWS__);
    });
    await expect(page.locator('#chat-list .chat-message').filter({ hasText: 'My pending fixture' })).toHaveCount(1);
    // A permission failure is terminal; only an actual principal change reconnects.
    await page.evaluate(() => {
        window.__OLD_CHAT_CALLBACK__ = window.__OVERLAY_CHAT_CALLBACK__;
        window.__OVERLAY_CHAT_ERROR__({ code: 'permission-denied' });
        window.__OVERLAY_AUTH_CALLBACK__({ uid: 'fixture-new-user', displayName: 'New fixture' });
        window.__OLD_CHAT_CALLBACK__([{ id: 'stale-private', text: 'STALE PRIVATE', createdAt: 5000 }]);
    });
    await expect(page.locator('#chat-list')).not.toContainText('STALE PRIVATE');
    await page.evaluate(() => window.__OVERLAY_CHAT_CALLBACK__([{ id: 'current-user', text: 'Current fixture', createdAt: 6000 }]));
    await expect(page.locator('#chat-list')).toContainText('Current fixture');
    expect(errors).toEqual([]);
});

test('cap-sized real overlay bounds DOM work and throttles visible history reads', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    await page.addInitScript(() => {
        window.__NOW__ = Date.now();
        Date.now = () => window.__NOW__;
        window.__VISIBLE__ = true;
        Object.defineProperty(document, 'visibilityState', { get: () => window.__VISIBLE__ ? 'visible' : 'hidden' });
        const interval = window.setInterval;
        window.setInterval = (fn, ms, ...args) => {
            if (ms === 10000) window.__HISTORY_TICK__ = fn;
            return interval(fn, ms, ...args);
        };
        window.__OVERLAY_HISTORY__ = Array.from({ length: 2000 }, (_, i) => ({
            id: `cap-${i}`, type: 'stat', playerId: 'p9', statKey: 'pts', value: 1,
            description: `Cap play ${i}`, createdAt: 1000 + i, homeScore: i + 1, awayScore: 0
        }));
    });
    const started = Date.now();
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`);
    await expect(page.locator('#play-page')).toContainText('of 2000');
    await expect(page.locator('#event-list .event-card')).toHaveCount(60);
    await expect(page.locator('#history-status')).toContainText('History checked');
    const coldReadyMs = Date.now() - started;
    const reads = await page.evaluate(() => window.__HISTORY_READS__);
    const updateMs = await page.evaluate(() => {
        const start = performance.now();
        window.__OVERLAY_EVENT_CALLBACK__(window.__OVERLAY_HISTORY__.slice(-20));
        return performance.now() - start;
    });
    await expect(page.locator('#event-list .event-card').first()).toContainText('Cap play 1999');
    await page.locator('#older-plays').click();
    await expect(page.locator('#event-list .event-card')).toHaveCount(60);
    await expect(page.locator('#event-list .event-card').first()).toContainText('Cap play 1939');
    await page.evaluate(() => {
        for (let i = 0; i < 29; i++) {
            window.__NOW__ += 10000;
            window.__HISTORY_TICK__();
            document.dispatchEvent(new Event('visibilitychange'));
        }
    });
    expect(await page.evaluate(() => window.__HISTORY_READS__)).toBe(reads);
    await page.evaluate(() => {
        window.__VISIBLE__ = false;
        document.dispatchEvent(new Event('visibilitychange'));
        window.__NOW__ += 900000;
        window.__HISTORY_TICK__();
    });
    await expect(page.locator('#history-status')).toContainText('paused while hidden');
    expect(await page.evaluate(() => window.__HISTORY_READS__)).toBe(reads);
    await page.evaluate(() => {
        window.__VISIBLE__ = true;
        for (let i = 0; i < 10; i++) document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => page.evaluate(() => window.__HISTORY_READS__)).toBe(reads + 1);
    await expect(page.locator('#history-status')).toContainText('History checked');
    expect(await page.evaluate(() => window.__POINT_READS__ || 0)).toBe(0);
    // Broad local regression guard, not a production/network latency claim.
    expect(updateMs).toBeLessThan(1000);
    console.log(JSON.stringify({ overlayCapMeasurement: { coldReadyMs, updateMs, rows: 2000,
        renderedRows: 60, coldScanInvocations: reads, active290sExtraScans: 0,
        hidden900sExtraScans: 0, repeatedStaleResumeExtraScans: 1 } }));
    expect(errors).toEqual([]);
});

test('playing replay reboots and advances after persisted page restoration', async ({ page, baseURL }) => {
    await stubYouTubeEmbed(page);
    await page.addInitScript(() => {
        window.__overlayBootId = Math.random().toString(36);
    });
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true&videoId=PK1HyC37doc`);
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    const bootId = await page.evaluate(() => window.__overlayBootId);
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.locator('#replay-progress')).not.toHaveValue('0');
    // Exercise the browser lifecycle handlers on the real page, without
    // assuming this headless browser chooses to place a navigation in bfcache.
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })));
    expect(await page.evaluate(() => window.__overlayBootId)).toBe(bootId);
    await Promise.all([
        page.waitForEvent('domcontentloaded'),
        page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        })
    ]);
    expect(await page.evaluate(() => window.__overlayBootId)).not.toBe(bootId);
    await expect(page.getByRole('button', { name: 'Play replay' })).toBeVisible();
    await page.getByRole('button', { name: 'Play replay' }).click();
    await expect(page.locator('#replay-progress')).not.toHaveValue('0');
});

test('canonical aggregate totals survive bounded event updates and clear on authoritative deletion', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_STATS_CALLBACK__)).toBe('function');
    await page.evaluate(() => window.__OVERLAY_STATS_CALLBACK__([{ id: 'p9', stats: { goals: 2012 }, liveStatsVersion: 1, liveStatsEpoch: '' }]));
    await expect(page.locator('#leader-list')).toContainText('2012 GOALS');
    await page.evaluate(() => window.__OVERLAY_EVENT_CALLBACK__([]));
    await expect(page.locator('#leader-list')).toContainText('2012 GOALS');
    await page.evaluate(() => window.__OVERLAY_STATS_CALLBACK__([{ id: 'p9', stats: { goals: 12 }, liveStatsVersion: 1, liveStatsEpoch: '' }]));
    await expect(page.locator('#leader-list')).toContainText('12 GOALS');
    await page.evaluate(() => window.__OVERLAY_STATS_CALLBACK__([]));
    await expect(page.locator('#leader-list')).not.toContainText('12 GOALS');
    expect(errors).toEqual([]);
});

for (const aggregateFirst of [true, false]) {
    test(`timestamp-only reset retains canonical totals with later marker (${aggregateFirst ? 'aggregate first' : 'marker first'})`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript(() => { window.__OVERLAY_GAME_RESET_AT__ = 1000; });
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page);
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
        await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_STATS_CALLBACK__)).toBe('function');
        await page.locator('#leaders-tab').click();
        await page.evaluate(aggregateFirst => {
            const rows = [
                { id: 'p9', stats: { goals: 12 }, liveStatsVersion: 1, liveStatsEpoch: 'time:1000' },
                { id: 'p4', stats: { goals: 37 }, liveStatsVersion: 1, liveStatsEpoch: 'time:1000' }
            ];
            const marker = [{ id: 'historical-marker', type: 'reset', createdAt: 2000, onCourt: ['p9', 'p4'], bench: [] }];
            if (aggregateFirst) window.__OVERLAY_STATS_CALLBACK__(rows);
            window.__OVERLAY_EVENT_CALLBACK__(marker);
            if (!aggregateFirst) window.__OVERLAY_STATS_CALLBACK__(rows);
        }, aggregateFirst);
        await expect(page.locator('#leader-list')).toContainText('12 GOALS');
        await expect(page.locator('#leader-list')).toContainText('37 GOALS');
        await expect(page.locator('#player-totals-status')).toBeHidden();
        await page.evaluate(() => window.__POLL_REPLAY_GAME__({ liveResetAt: 3000, liveResetEventId: 'new-reset' }));
        await expect(page.locator('#leader-list')).not.toContainText('37 GOALS');
        await expect(page.locator('#player-totals-status')).toBeVisible();
        expect(errors).toEqual([]);
    });
}

// Unlike the older overlap checks, these require all three regions to exist.
async function expectLandscapeCoexistence(page, replay, panel) {
    // Viewport changes resolve before the application resize handler necessarily runs.
    await expect(page.locator('body')).toHaveAttribute('data-landscape', 'true');
    await expect(page.locator('#score-bug')).toBeVisible();
    await expect(page.locator(panel)).toBeVisible();
    if (replay) {
        await expect(page.locator('#replay-play')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('#replay-progress')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('#landscape-speed')).toBeInViewport({ ratio: 1 });
    }
    const layout = await getResponsiveLayout(page);
    expectLayoutInsideViewport(layout);
    expect(layout.score).not.toBeNull();
    expect(layout.video.width).toBeGreaterThan(200);
    expect(layout.video.height).toBeGreaterThan(100);
    const opened = panel === '#plays-panel' ? layout.plays : layout.insights;
    expect(opened).not.toBeNull();
    for (const rectangle of [layout.score, opened, layout.dock, ...(replay ? [layout.replay] : [])]) {
        expect(rectangle).not.toBeNull();
        expect(rectanglesOverlap(layout.video, rectangle)).toBe(false);
    }
    expect(rectanglesOverlap(layout.score, opened)).toBe(false);
    expect(rectanglesOverlap(layout.dock, opened)).toBe(false);
    if (replay) {
        expect(rectanglesOverlap(layout.replay, opened)).toBe(false);
        expect(rectanglesOverlap(layout.replay, layout.dock)).toBe(false);
        const rows = await page.locator('#replay-controls').evaluate((controls) =>
            [...controls.children].filter((el) => getComputedStyle(el).display !== 'none')
                .map((el) => el.getBoundingClientRect().top));
        expect(Math.max(...rows) - Math.min(...rows)).toBeLessThanOrEqual(1);
    }
}

for (const viewport of [{ width: 568, height: 320 }, { width: 667, height: 375 }, { width: 844, height: 390 }, { width: 932, height: 430 }]) {
    for (const replay of [false, true]) {
        test(`landscape regions coexist through toggles and rotation ${viewport.width}x${viewport.height} replay=${replay}`, async ({ page, baseURL }) => {
            const errors = collectPageErrors(page);
            await stubYouTubeEmbed(page);
            await page.setViewportSize(viewport);
            await page.goto(`${baseURL}/live-game-overlay.html?demo=1${replay ? '&replay=true' : ''}`);
            await expect(page.locator('#live-status')).toHaveText(replay ? 'REPLAY' : 'LIVE');
            await expect(page.locator('body')).toHaveAttribute('data-landscape', 'true');
            const video = await page.locator('#overlay-video').elementHandle();
            const closed = await page.locator('.video-layer').boundingBox();
            if (replay) {
                await page.locator('#landscape-speed').selectOption('2');
                await expect(page.locator('[data-replay-speed="2"]')).toHaveAttribute('aria-pressed', 'true');
                await page.locator('#replay-progress').evaluate((input) => {
                    input.value = '40';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                });
            }
            const position = await page.locator('#replay-progress').inputValue();
            for (let cycle = 0; cycle < 2; cycle += 1) {
                for (const [button, panel] of [['plays', '#plays-panel'], ['insights', '#insights-panel'], ['chat', '#insights-panel']]) {
                    await page.locator(`[data-panel="${button}"]`).click();
                    await expectLandscapeCoexistence(page, replay, panel);
                    await page.locator(`[data-panel="${button}"]`).click();
                    await expect(page.locator(panel)).toBeHidden();
                    expect((await page.locator('.video-layer').boundingBox()).width).toBe(closed.width);
                }
            }
            await page.locator('[data-panel="chat"]').click();
            await page.setViewportSize({ width: viewport.height, height: viewport.width });
            await expect(page.locator('body')).toHaveAttribute('data-landscape', 'false');
            await expect(page.locator('#chat-view')).toBeVisible();
            await page.setViewportSize(viewport);
            await expectLandscapeCoexistence(page, replay, '#insights-panel');
            expect(await video.evaluate((node) => node === document.querySelector('#overlay-video'))).toBe(true);
            expect(await page.locator('#replay-progress').inputValue()).toBe(position);
            if (replay) await expect(page.locator('#landscape-speed')).toHaveValue('2');
            await page.keyboard.press('Escape');
            await expect(page.locator('#insights-panel')).toBeHidden();
            await page.keyboard.press('p');
            await expectLandscapeCoexistence(page, replay, '#plays-panel');
            expect(errors).toEqual([]);
        });
    }
}

test('landscape chat keeps input reachable when the visual viewport shrinks', async ({ page, baseURL }) => {
    // Model the visual viewport signal; this does not simulate an iOS keyboard.
    await page.addInitScript(() => {
        const viewport = new EventTarget();
        Object.assign(viewport, { height: 390, offsetTop: 0 });
        Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    });
    await page.setViewportSize({ width: 844, height: 390 });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page);
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1`);
    await page.locator('[data-panel="chat"]').click();
    await expect(page.locator('#chat-input')).toBeEnabled();
    await page.locator('#chat-input').fill('Draft stays through rotation');
    await page.evaluate(() => {
        window.visualViewport.height = 210;
        window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect(page.locator('body')).toHaveAttribute('data-keyboard', 'true');
    const input = await page.locator('#chat-input').boundingBox();
    expect(input.y + input.height).toBeLessThanOrEqual(210);
    await expect(page.locator('#score-bug')).toBeVisible();
    await page.evaluate(() => {
        window.visualViewport.height = 390;
        window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect(page.locator('body')).toHaveAttribute('data-keyboard', 'false');
    await expectLandscapeCoexistence(page, false, '#insights-panel');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator('#chat-input')).toHaveValue('Draft stays through rotation');
    await expect(page.locator('#chat-sign-in')).toBeHidden();
});


test('landscape rotation preserves a playing replay and its video frame', async ({ page, baseURL }) => {
    await stubYouTubeEmbed(page);
    await page.setViewportSize({ width: 932, height: 430 });
    await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true`);
    await expect(page.locator('#replay-play')).toBeEnabled();
    const frame = await page.locator('#overlay-video').elementHandle();
    await page.locator('#replay-play').click();
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    await page.locator('[data-panel="insights"]').click();
    await page.setViewportSize({ width: 430, height: 932 });
    await expect(page.locator('#lineup-view')).toBeVisible();
    await page.setViewportSize({ width: 932, height: 430 });
    await expectLandscapeCoexistence(page, true, '#insights-panel');
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    expect(await frame.evaluate((node) => node === document.querySelector('#overlay-video'))).toBe(true);
    await page.locator('#replay-play').click();
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
});


for (const viewport of [{ width: 568, height: 320 }, { width: 844, height: 390 }, { width: 932, height: 430 }]) {
    test(`landscape sign-in retains the exact game return URL at ${viewport.width}x${viewport.height}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript(() => { window.__OVERLAY_AUTH_USER__ = null; });
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page);
        await page.setViewportSize(viewport);
        const viewerPath = '/live-game-overlay.html?teamId=team-1&gameId=game-1&view=live%20game#chat';
        await page.goto(`${baseURL}${viewerPath}`, { waitUntil: 'domcontentloaded' });
        await page.locator('[data-panel="chat"]').click();
        await expectLandscapeCoexistence(page, false, '#insights-panel');
        const signIn = page.locator('#chat-sign-in');
        await signIn.scrollIntoViewIfNeeded();
        await expect(signIn).toBeInViewport({ ratio: 1 });
        await expect(signIn).toHaveAttribute('href', `/app/#/auth?next=${encodeURIComponent(viewerPath)}`);
        await page.setViewportSize({ width: viewport.height, height: viewport.width });
        await page.setViewportSize(viewport);
        await expect(signIn).toHaveAttribute('href', `/app/#/auth?next=${encodeURIComponent(viewerPath)}`);
        // Do not sign into a real account; auth completion is tested with the app's fixture suite.
        const destination = await signIn.getAttribute('href');
        expect(new URLSearchParams(destination.split('?')[1]).get('next')).toBe(viewerPath);
        await page.evaluate(() => window.__OVERLAY_AUTH_CALLBACK__({ uid: 'viewer-1', displayName: 'Alex Viewer' }));
        await expect(signIn).toBeHidden();
        await expect(page.locator('#chat-status')).toHaveText('Chatting as Alex Viewer');
        await expect(page.locator('#chat-input')).toBeEnabled();
        expect(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash).toBe(viewerPath);
        expect(errors).toEqual([]);
    });
}


for (const provider of ['recorded', 'youtube']) {
    for (const [bound, playing] of ['start', 'end'].flatMap(bound => [false, true].map(playing => [bound, playing]))) {
        test(`highlight corrects ${provider} provider seeks ${bound === 'start' ? 'before the start' : 'past the end'} while ${playing ? 'playing' : 'paused'}`, async ({ page, baseURL }) => {
            const errors = collectPageErrors(page);
            await page.clock.install();
            const mediaTime = bound === 'start' ? 0 : 7;
            const correctedTime = bound === 'start' ? 2 : 6;
            const staysPlaying = bound === 'start' && playing;
            await page.addInitScript((recorded) => {
                window.__OVERLAY_RECORDED_VIDEO__ = recorded;
                window.__OVERLAY_COMPLETED_GAME__ = true;
                window.__OVERLAY_YOUTUBE_COMMANDS__ = [];
                window.addEventListener('message', (event) => {
                    if (event.data?.source !== 'overlay-youtube-fixture') return;
                    try { window.__OVERLAY_YOUTUBE_COMMANDS__.push(JSON.parse(event.data.payload)); } catch {}
                });
            }, provider === 'recorded');
            await stubRealOverlayModules(page);
            if (provider === 'recorded') {
                const video = readFileSync(new URL('../fixtures/overlay-highlight.mp4', import.meta.url));
                await page.route('**/overlay-recording-fixture.mp4', (route) => {
                    const range = route.request().headers().range;
                    const start = Number(range?.match(/bytes=(\d+)-/)?.[1] || 0);
                    return route.fulfill({
                        status: range ? 206 : 200,
                        contentType: 'video/mp4',
                        headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${video.length - 1}/${video.length}` } : {}) },
                        body: video.subarray(start)
                    });
                });
            } else {
                await stubYouTubeEmbed(page, { duration: 8 });
            }
            await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&clipStart=2000&clipEnd=6000`);
            expect(errors).toEqual([]);
            await expect(page.locator('#replay-clip-label')).toHaveText('Highlight · 0:02–0:06');
            // Let initial seek acknowledgements settle before simulating provider controls.
            await page.clock.fastForward(2000);
            if (playing) await page.locator('#replay-play').click();
            await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', playing ? 'pause' : 'play');
            if (provider === 'recorded') {
                await page.locator('#overlay-recorded-video').evaluate((video, time) => { video.currentTime = time; }, mediaTime);
                const position = () => page.locator('#overlay-recorded-video').evaluate(video => video.currentTime);
                if (bound === 'start') await expect.poll(position).toBeGreaterThanOrEqual(correctedTime);
                else await expect.poll(position).toBe(correctedTime);
                expect(await page.locator('#overlay-recorded-video').evaluate(video => video.paused)).toBe(!staysPlaying);
            } else {
                await page.evaluate(() => { window.__OVERLAY_YOUTUBE_COMMANDS__ = []; });
                const frame = page.frames().find(frame => frame.url().startsWith('https://www.youtube.com/embed/'));
                await frame.evaluate(({ playing, mediaTime }) => parent.postMessage(JSON.stringify({
                    event: 'infoDelivery', info: { currentTime: mediaTime, duration: 8, playerState: playing ? 1 : 2 }
                }), '*'), { playing, mediaTime });
                await expect.poll(() => page.evaluate(() => window.__OVERLAY_YOUTUBE_COMMANDS__.filter(command => command.func === 'seekTo').at(-1)?.args[0])).toBe(correctedTime);
            }
            await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', staysPlaying ? 'pause' : 'play');
            expect(errors).toEqual([]);
        });
    }

    test(`highlight playback cues, stops, restarts, shares, and exits for ${provider}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript((recorded) => {
            window.__OVERLAY_RECORDED_VIDEO__ = recorded;
            window.__OVERLAY_COMPLETED_GAME__ = true;
            window.__CLIP_SHARES__ = [];
            Object.defineProperty(navigator, 'share', { value: async (data) => window.__CLIP_SHARES__.push(data) });
        }, provider === 'recorded');
        await stubRealOverlayModules(page);
        if (provider === 'recorded') {
            const video = readFileSync(new URL('../fixtures/overlay-highlight.mp4', import.meta.url));
            await page.route('**/overlay-recording-fixture.mp4', (route) => {
                const range = route.request().headers().range;
                const start = Number(range?.match(/bytes=(\d+)-/)?.[1] || 0);
                return route.fulfill({
                    status: range ? 206 : 200,
                    contentType: 'video/mp4',
                    headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${video.length - 1}/${video.length}` } : {}) },
                    body: video.subarray(start)
                });
            });
        } else {
            await stubYouTubeEmbed(page, { duration: 8 });
        }
        await page.goto(`${baseURL}/live-game-overlay.html#teamId=team-1&gameId=game-1&replay=true&clipStart=2000&clipEnd=4000`);
        expect(errors).toEqual([]);
        await expect(page.locator('#replay-clip-label')).toHaveText('Highlight · 0:02–0:04');
        await expect(page.locator('#replay-current')).toHaveText('0:02');
        await expect(page.locator('#replay-progress')).toHaveValue('0');
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
        if (provider === 'recorded') {
            await expect.poll(() => page.locator('#overlay-recorded-video').evaluate(v => v.currentTime)).toBeCloseTo(2, 1);
            expect(await page.locator('#overlay-recorded-video').evaluate(v => v.paused)).toBe(true);
        }
        await page.locator('#replay-play').click();
        await expect(page.locator('#replay-progress')).toHaveValue('100');
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
        if (provider === 'recorded') {
            expect(await page.locator('#overlay-recorded-video').evaluate(v => ({ time: v.currentTime, paused: v.paused })))
                .toEqual({ time: 4, paused: true });
        }
        await page.getByRole('button', { name: 'Replay highlight', exact: true }).click();
        await expect(page.locator('#replay-progress')).not.toHaveValue('100');
        await page.locator('#replay-play').click();
        await page.locator('#replay-progress').fill('50');
        await expect(page.locator('#replay-current')).toHaveText('0:03');
        await page.locator('#share-game').click();
        await expect.poll(() => page.evaluate(() => window.__CLIP_SHARES__.length)).toBe(1);
        const shared = new URL(await page.evaluate(() => window.__CLIP_SHARES__[0].url));
        expect(shared.searchParams.get('clipStart')).toBe('2000');
        expect(shared.searchParams.get('clipEnd')).toBe('4000');
        await page.getByRole('button', { name: 'Watch full game', exact: true }).click();
        await expect(page.locator('#replay-clip')).toBeHidden();
        expect(page.url()).not.toContain('clipStart');
        expect(page.url()).not.toContain('clipEnd');
        expect(page.url()).toContain('teamId=team-1');
        expect(page.url()).toContain('gameId=game-1');
        await page.locator('#share-game').click();
        const full = new URL(await page.evaluate(() => window.__CLIP_SHARES__[1].url));
        expect(full.searchParams.has('clipStart')).toBe(false);
        expect(full.searchParams.has('clipEnd')).toBe(false);
        expect(errors).toEqual([]);
    });
}

for (const [endMs, playerState] of [3000, 4000].flatMap(endMs => [1, 2].map(playerState => [endMs, playerState]))) {
    test(`restarting a highlight ignores a delayed YouTube acknowledgement at the old end (end=${endMs}, state=${playerState})`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page, { duration: 8 });
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&clipStart=2000&clipEnd=${endMs}`);
        expect(errors).toEqual([]);
        await expect(page.locator('#replay-clip-label')).toHaveText(`Highlight · 0:02–0:0${endMs / 1000}`);
        await page.locator('#replay-progress').fill('100');
        await page.getByRole('button', { name: 'Replay highlight', exact: true }).click();
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
        const frame = page.frames().find(frame => frame.url().startsWith('https://www.youtube.com/embed/'));
        await frame.evaluate(({ endMs, playerState }) => parent.postMessage(JSON.stringify({
            event: 'infoDelivery', info: { currentTime: endMs / 1000, duration: 8, playerState }
        }), '*'), { endMs, playerState });
        await page.waitForTimeout(50);
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
        await expect(page.locator('#replay-progress')).not.toHaveValue('100');
        expect(errors).toEqual([]);
    });
}

for (const state of ['pending', 'invalid', 'unavailable']) {
    test(`sharing a ${state} highlight preserves its range until explicit full-game exit`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.addInitScript((state) => {
            window.__OVERLAY_COMPLETED_GAME__ = true;
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = state === 'unavailable';
            window.__OVERLAY_NO_PUBLIC_VIDEO__ = state === 'unavailable';
            window.__CLIP_SHARES__ = [];
            Object.defineProperty(navigator, 'share', { value: async (data) => window.__CLIP_SHARES__.push(data) });
        }, state);
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page, { duration: state === 'pending' ? null : 8 });
        const end = state === 'invalid' ? '9000' : '4000';
        await page.goto(`${baseURL}/live-game-overlay.html#teamId=team-1&gameId=game-1&replay=true&clipStart=2000&clipEnd=${end}`);
        expect(errors).toEqual([]);
        await expect(page.locator('#replay-clip-label')).toContainText(
            state === 'pending' ? 'Loading highlight' : state === 'invalid' ? 'outside the available recording' : 'unavailable'
        );
        await page.locator('#share-game').click();
        await expect.poll(() => page.evaluate(() => window.__CLIP_SHARES__.length)).toBe(1);
        const shared = new URL(await page.evaluate(() => window.__CLIP_SHARES__[0].url));
        expect(shared.searchParams.get('clipStart')).toBe('2000');
        expect(shared.searchParams.get('clipEnd')).toBe(end);
        expect(shared.searchParams.get('teamId')).toBe('team-1');
        expect(shared.searchParams.get('gameId')).toBe('game-1');
        await page.getByRole('button', { name: 'Watch full game', exact: true }).click();
        await page.locator('#share-game').click();
        await expect.poll(() => page.evaluate(() => window.__CLIP_SHARES__.length)).toBe(2);
        const full = new URL(await page.evaluate(() => window.__CLIP_SHARES__[1].url));
        expect(full.searchParams.has('clipStart')).toBe(false);
        expect(full.searchParams.has('clipEnd')).toBe(false);
        expect(errors).toEqual([]);
    });
}

test('invalid highlight requires an intentional full-game exit', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page, { duration: 8 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&clipStart=6000&clipEnd=9000`);
    expect(errors).toEqual([]);
    await expect(page.locator('#replay-clip-label')).toContainText('outside the available recording');
    await expect(page.locator('#replay-play')).toBeDisabled();
    await page.getByRole('button', { name: 'Watch full game', exact: true }).click();
    await expect(page.locator('#replay-play')).toBeEnabled();
    expect(errors).toEqual([]);
});

test('highlight score and plays use absolute recording time', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page, { duration: 800 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true&clipStart=340000&clipEnd=360000`);
    expect(errors).toEqual([]);
    await expect(page.locator('#replay-clip-label')).toHaveText('Highlight · 5:40–6:00');
    await expect(page.locator('#home-score')).toHaveText('0');
    await page.locator('#replay-progress').fill('50');
    await expect(page.locator('#replay-current')).toHaveText('5:50');
    await expect(page.locator('#home-score')).toHaveText('1');
    await expect(page.locator('#event-list')).toContainText('Lane opens the replay scoring');
    await expect(page.locator('#event-list')).not.toContainText('Lane scores the replay winner');
    await page.locator('#replay-progress').fill('0');
    await expect(page.locator('#home-score')).toHaveText('0');
    expect(errors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
    test(`highlight controls remain usable at ${viewport.width}x${viewport.height}`, async ({ page, baseURL }, testInfo) => {
        const errors = collectPageErrors(page);
        await page.setViewportSize(viewport);
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page, { duration: 8 });
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&clipStart=2000&clipEnd=4000`);
        expect(errors).toEqual([]);
        await expect(page.locator('#replay-clip-label')).toHaveText('Highlight · 0:02–0:04');
        await expect(page.locator('#replay-full-game')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('#replay-progress')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('#hero-event')).toBeHidden();
        const layout = await getResponsiveLayout(page);
        expectLayoutInsideViewport(layout);
        expect(rectanglesOverlap(layout.score, layout.replay)).toBe(false);
        expect(rectanglesOverlap(layout.dock, layout.replay)).toBe(false);
        await page.screenshot({ path: testInfo.outputPath('highlight.png') });
        await page.locator('#replay-full-game').focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('#replay-play')).toBeFocused();
        await expect(page.locator('#replay-clip')).toBeHidden();
        expect(errors).toEqual([]);
    });
}

async function showPlaysPanel(page, scoring) {
    // The Plays button is a toggle. Decide from its rendered pressed state,
    // not from list visibility: an empty list is not visible yet during boot,
    // and clicking then would close an already-open panel.
    const toggle = page.locator('[data-panel="plays"]');
    await expect(toggle).toHaveAttribute('aria-pressed', /^(true|false)$/);
    await expect(async () => {
        if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
        await expect(scoring).toBeVisible({ timeout: 1000 });
    }).toPass();
}

async function expectReplayTapTarget(locator) {
    await locator.scrollIntoViewIfNeeded();
    await expect.poll(() => locator.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return Boolean(hit && element.contains(hit));
    })).toBe(true);
}

test('revision-bound finalized replay actions seek actual start, share a bounded clip, and reject an edited ordinal', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const videoId = 'PK1HyC37doc';
    const revision = 'b'.repeat(64);
    const events = [
        { id: 'finish-log-000001', timestamp: 100000, gameClockMs: 0, period: 'H1', type: 'clock_start', description: 'Actual start' },
        { id: 'finish-log-000002', timestamp: 130000, gameClockMs: 30000, period: 'H1', type: 'goal',
            isOpponent: true, value: 1, description: 'Opponent goal' },
        { id: 'finish-log-000003', timestamp: 150000, gameClockMs: 50000, period: 'H1', type: 'goal',
            isOpponent: false, value: 1, description: 'Tracked team equalizes' },
        { id: 'finish-log-000004', timestamp: 170000, gameClockMs: 70000, period: 'H1', type: 'stat',
            isOpponent: false, statKey: 'saves', value: 1, description: 'Tracked team save' }
    ];
    const eventListRevision = await fingerprintReplayActions(events.map(normalizeOverlayEvent));
    const evidence = {
        revision, sourceKind: 'finalized', eventListRevision,
        recording: { videoId, revision, durationSec: 600 },
        events: [90, 120, 140, 160].map((time, index) => ({
            id: events[index].id, confirmedMediaRange: [time, time],
            confirmedRevision: revision, confirmedVideoId: videoId, isGameStart: index === 0
        }))
    };
    await page.addInitScript(({ events, evidence, videoId }) => {
        window.__OVERLAY_ACTION_TEST_FINALIZED__ = events.slice().reverse();
        if (sessionStorage.getItem('edit-action-test-row')) {
            window.__OVERLAY_ACTION_TEST_FINALIZED__[1].description = 'An edited ordinal row';
        }
        window.__OVERLAY_ACTION_TEST_GAME__ = {
            isPublicProjection: false, status: 'completed', liveStatus: 'completed',
            recordedReplayTeamPassRequired: false,
            replayVideo: { provider: 'youtube', status: 'ready', videoId, durationMs: 600000 },
            replayAlignment: evidence
        };
        window.__OVERLAY_EMPTY_REPLAY_EVENTS__ = true;
        window.__ACTION_CLIP_SHARES__ = [];
        Object.defineProperty(navigator, 'share', { configurable: true,
            value: data => { window.__ACTION_CLIP_SHARES__.push(data); return Promise.resolve(); } });
    }, { events, evidence, videoId });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page, { duration: 600 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
    const scoring = page.locator('#replay-highlights-list');
    await expect(scoring).toContainText('Tracked team equalizes');
    await expect(scoring).not.toContainText('Opponent goal');
    await showPlaysPanel(page, scoring);
    await expect(scoring.getByRole('link', { name: 'Jump to action' })).toBeVisible();
    for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(size);
        // Wait for the resize handler before reading the previous desktop panel's pressed state.
        await expect(page.locator('body')).toHaveAttribute('data-panel-layout', 'compact');
        await expect(page.locator('body')).toHaveAttribute('data-landscape', String(size.width > size.height));
        await showPlaysPanel(page, scoring);
        const mobileJump = scoring.getByRole('link', { name: 'Jump to action' });
        const mobileShare = scoring.getByRole('button', { name: 'Share clip' });
        for (const action of [mobileJump, mobileShare]) {
            await expectReplayTapTarget(action);
            expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(44);
        }
        await mobileShare.click();
        expect(await page.evaluate(() => new URL(window.__ACTION_CLIP_SHARES__.at(-1).url).searchParams.get('actionMode'))).toBe('clip');
        await mobileJump.click();
        await expect(page.locator('#replay-current')).toHaveText('2:12');
        await expect(page.locator('#replay-clip')).toBeHidden();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
    await expect(scoring.getByRole('link', { name: 'Jump to action' })).toBeVisible();
    await page.getByRole('button', { name: 'Play replay', exact: true }).click();
    await expect(page.locator('#replay-current')).toHaveText('1:30');
    await scoring.getByRole('button', { name: 'Share clip' }).click();
    const clip = await page.evaluate(() => window.__ACTION_CLIP_SHARES__[0].url);
    expect(new URL(clip).searchParams.get('actionMode')).toBe('clip');
    await page.goto(clip);
    await expect(page.locator('#replay-clip-label')).toHaveText('Highlight · 2:12–2:27 · Score changes are not synchronized in this recording.');
    await expect(page.locator('#replay-highlights-list [aria-current]')).toContainText('Tracked team equalizes');
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    const frame = page.frames().find(frame => frame.url().startsWith('https://www.youtube.com/embed/'));
    await frame.evaluate(() => window.__setFixturePlaybackTime(148, 1));
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
    await expect(page.locator('#replay-current')).toHaveText('2:27');
    await showPlaysPanel(page, scoring);
    const jump = await scoring.getByRole('link', { name: 'Jump to action' }).getAttribute('href');
    await page.goto(jump);
    await expect(page.locator('#replay-current')).toHaveText('2:12');
    await expect(page.locator('#replay-clip')).toBeHidden();
    await expect(page.locator('#replay-all-actions-list')).toContainText('Tracked team save');
    await page.evaluate(() => sessionStorage.setItem('edit-action-test-row', '1'));
    await page.reload();
    const notice = page.locator('#replay-controls #replay-action-notice');
    await expect(notice).toContainText('no longer matches');
    await expect(notice).toBeVisible();
    await expect(page.locator('#replay-highlights-list [aria-current]')).toHaveCount(0);
    for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(size);
        if (await page.locator('body').getAttribute('data-panel-open') === 'true') {
            await page.locator('[data-panel="plays"]').click();
        }
        await expect(notice).toBeVisible();
        await expect(page.locator('#replay-play')).toBeInViewport();
        await expect(page.locator('#replay-progress')).toBeInViewport();
        expect(rectanglesOverlap(await notice.boundingBox().then(b => ({
            left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height
        })), await page.locator('#replay-play').boundingBox().then(b => ({
            left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height
        })))).toBe(false);
    }
});

test('verified media cursor does not apply a future basketball score at game start or action lead-in', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const videoId = 'PK1HyC37doc';
    const revision = 'c'.repeat(64);
    const events = [
        { id: 'first-start', createdAt: 100000, gameClockMs: 0, period: 'Q1', type: 'clock_start',
            description: 'Tip-off', homeScore: 0, awayScore: 0 },
        { id: 'tracked-basket', createdAt: 150000, gameClockMs: 50000, period: 'Q1', type: 'stat',
            isOpponent: false, statKey: 'Buckets', value: 2, description: 'Tracked team basket', homeScore: 2, awayScore: 0 },
        { id: 'unmapped-opponent', createdAt: 160000, gameClockMs: 60000, period: 'Q1', type: 'stat',
            isOpponent: true, statKey: 'Buckets', value: 2, description: 'Unmapped opposing basket', homeScore: 2, awayScore: 2 }
    ];
    const eventListRevision = await fingerprintReplayActions(events.map(normalizeOverlayEvent));
    const timing = (id, second, isGameStart) => ({
        id, confirmedMediaRange: [second, second], confirmedRevision: revision, confirmedVideoId: videoId, isGameStart
    });
    await page.addInitScript(({ events, eventListRevision, first, basket, revision, videoId }) => {
        window.__OVERLAY_ACTION_TEST_LIVE__ = events;
        window.__OVERLAY_ACTION_TEST_CHAT__ = [
            { id: 'future-chat', senderName: 'Fan', text: 'Spoiler for the later basket', createdAt: 155000 }
        ];
        window.__OVERLAY_ACTION_TEST_REACTIONS__ = [{ id: 'future-heart', type: 'heart', createdAt: 155000 }];
        window.__OVERLAY_ACTION_TEST_CONFIGS__ = [
            { id: 'custom-basketball', baseType: 'basketball', columns: ['Buckets'], scoringColumn: 'Buckets' },
            { id: 'other-config', baseType: 'soccer', columns: ['Goals'], scoringColumn: 'Goals' }
        ];
        window.__OVERLAY_ACTION_TEST_GAME__ = {
            isPublicProjection: false, status: 'completed', liveStatus: 'completed',
            sport: 'basketball', statTrackerConfigId: 'custom-basketball', recordedReplayTeamPassRequired: false,
            replayVideo: { provider: 'youtube', status: 'ready', videoId, durationMs: 600000 },
            replayAlignment: { revision, eventListRevision, sourceKind: 'live',
                recording: { videoId, revision, durationSec: 600 }, events: [first, basket] }
        };
    }, { events, eventListRevision, first: timing('first-start', 90, true),
        basket: timing('tracked-basket', 140, false), revision, videoId });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page, { duration: 600 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
    const scoring = page.locator('#replay-highlights-list');
    const jump = scoring.getByRole('link', { name: 'Jump to action' });
    await expect(scoring).toContainText('Tracked team basket');
    await expect(scoring).not.toContainText('Unmapped opposing basket');
    await showPlaysPanel(page, scoring);
    await expect(jump).toBeVisible();
    await expect(page.locator('#replay-action-notice')).toContainText('The replay score may be incomplete.');
    await page.getByRole('button', { name: 'Play replay', exact: true }).click();
    await expect(page.locator('#replay-current')).toHaveText('1:30');
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(page.locator('#game-clock')).toHaveText('0:00');
    await expect(page.locator('#chat-list')).toContainText('Saved chat is unavailable on this synchronized video timeline.');
    await expect(page.locator('#chat-list')).not.toContainText('Spoiler for the later basket');
    await expect(page.locator('#reactions-overlay .floating-reaction')).toHaveCount(0);
    // Open the link itself; in-place clicks have their own test below.
    await page.goto(await jump.evaluate((link) => link.href));
    await expect(page.locator('#replay-current')).toHaveText('2:12');
    await expect(page.locator('#home-score')).toHaveText('0');
    await expect(scoring.locator('[aria-current]')).toContainText('Tracked team basket');
    const frame = page.frames().find(frame => frame.url().startsWith('https://www.youtube.com/embed/'));
    await frame.evaluate(() => parent.postMessage(JSON.stringify({
        event: 'infoDelivery', info: { currentTime: 141, duration: 600, playerState: 2 }
    }), '*'));
    await expect(page.locator('#home-score')).toHaveText('2');
    await expect(page.locator('#away-score')).toHaveText('0');
    await expect(page.locator('#game-clock')).toHaveText('0:50');
    await frame.evaluate(() => parent.postMessage(JSON.stringify({
        event: 'infoDelivery', info: { currentTime: 134, duration: 600, playerState: 2 }
    }), '*'));
    await expect(page.locator('#home-score')).toHaveText('0');
});

for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    test(`unaligned replay remains playable and scrollable at ${size.width}×${size.height}`, async ({ page, baseURL }) => {
        await page.setViewportSize(size);
        await page.addInitScript(() => {
            window.__OVERLAY_EMPTY_REPLAY_EVENTS__ = true;
            window.__OVERLAY_ACTION_TEST_GAME__ = {
                isPublicProjection: false, status: 'completed', liveStatus: 'completed',
                sport: 'soccer', recordedReplayTeamPassRequired: false,
                replayVideo: { provider: 'youtube', status: 'ready', videoId: 'PK1HyC37doc', durationMs: 600000 }
            };
            window.__OVERLAY_ACTION_TEST_FINALIZED__ = Array.from({ length: 17 }, (_, i) => ({
                id: 'fixture-goal-' + i, timestamp: 100000 + i * 1000, gameClockMs: i * 1000,
                period: 'H1', type: 'goal', isOpponent: false, description: 'Tracked goal ' + i
            }));
        });
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page, { duration: 600 });
        await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
        const notice = page.locator('#replay-action-notice');
        await expect(notice).toContainText('Game-start timing could not be verified');
        const controls = page.locator('#replay-controls');
        const play = page.locator('#replay-play');
        const scrub = page.locator('#replay-progress');
        for (const target of [play, scrub, page.locator('[data-panel="plays"]')]) await expectReplayTapTarget(target);
        const holder = await controls.boundingBox();
        const playBox = await play.boundingBox();
        expect(playBox.y + playBox.height).toBeLessThanOrEqual(holder.y + holder.height + 1);
        if (size.width > size.height) {
            const video = await page.locator('.video-layer').boundingBox();
            expect(video.y + video.height).toBeLessThanOrEqual(holder.y + 1);
            await expectReplayTapTarget(page.locator('#landscape-speed'));
        }
        await play.click();
        await expect(play).toHaveAttribute('data-replay-action', 'pause');
        await play.click();
        await expect(play).toHaveAttribute('data-replay-action', 'play');
        await scrub.fill('25');
        await expect(page.locator('#replay-current')).toHaveText('2:30');
        await page.locator('#game-actions-toggle').click();
        const provider = page.locator('#provider-menu-link');
        await expect(provider).toHaveAttribute('href', /youtube\.com\/watch\?v=PK1HyC37doc/);
        await expectReplayTapTarget(provider);
        await page.locator('#game-actions-toggle').click();
        await page.locator('[data-panel="plays"]').click();
        const scoringPanel = page.locator('#replay-highlights-list');
        const endGoal = scoringPanel.locator('.event-card').last();
        await endGoal.scrollIntoViewIfNeeded();
        await expect(endGoal).toBeInViewport();
        await expect(endGoal).toContainText('Jump and clip sharing unavailable: timing not verified.');
        await expect(scoringPanel.getByRole('link', { name: 'Jump to action' })).toHaveCount(0);
        await page.locator('[data-panel="plays"]').click();
        await expectReplayTapTarget(play);
    });
}

const referenceReplayScenarios = [
    { label: 'soccer late goal', clock: '35:28', media: [3071, 3073], width: 844, height: 390 },
    { label: 'basketball first-period basket', clock: '2:36', media: [654, 654], width: 390, height: 844 },
    { label: 'basketball opening basket', clock: '0:05', media: [616, 617], width: 844, height: 390 },
    { label: 'soccer goalmouth glare', clock: '10:14', media: null, width: 390, height: 844 },
    { label: 'soccer partial uncertain footage', clock: '35:08', media: null, width: 844, height: 390 }
];

for (const { label, clock, media, width, height } of referenceReplayScenarios) {
    test(`verified evidence fixture round-trips ${label} at ${width}×${height}`, async ({ page, baseURL }) => {
        // The media bounds are given inputs from a visual reference, not a
        // prediction or a claim of frame-exact accuracy. IDs and timestamps
        // are synthetic; no original game, video, or player can be opened.
        const videoId = 'PK1HyC37doc';
        const durationSec = 4400;
        const events = [
            { id: 'finish-log-000002', timestamp: 200000, gameTime: clock, period: 'H1', type: 'goal',
                isOpponent: false, value: 1, description: 'Reference action' },
            { id: 'finish-log-000001', timestamp: 100000, gameTime: '0:01', period: 'H1', type: 'note',
                isOpponent: false, description: 'Action outside verified coverage' }
        ];
        const replayAlignment = media ? await buildVerifiedFinalizedReplayAlignment({ videoId, durationSec, events,
            marks: [{ id: events[0].id, earliestSec: media[0], latestSec: media[1], verificationRef: 'local-reference' }] }) : undefined;
        await page.setViewportSize({ width, height });
        await page.addInitScript(({ events, replayAlignment, videoId, durationSec }) => {
            window.__OVERLAY_ACTION_TEST_FINALIZED__ = events;
            window.__OVERLAY_ACTION_TEST_GAME__ = {
                isPublicProjection: false, status: 'completed', liveStatus: 'completed',
                recordedReplayTeamPassRequired: false,
                replayVideo: { provider: 'youtube', status: 'ready', videoId, durationMs: durationSec * 1000 },
                replayAlignment
            };
            window.__OVERLAY_EMPTY_REPLAY_EVENTS__ = true;
            window.__REFERENCE_SHARES__ = [];
            Object.defineProperty(navigator, 'share', { configurable: true,
                value: data => { window.__REFERENCE_SHARES__.push(data); return Promise.resolve(); } });
        }, { events, replayAlignment, videoId, durationSec });
        await stubRealOverlayModules(page);
        await stubYouTubeEmbed(page, { duration: durationSec });
        const url = `${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`;
        await page.goto(url);
        await page.locator('[data-panel="plays"]').click();
        const score = page.locator('#replay-highlights-list .event-card').filter({ hasText: 'Reference action' });
        const jump = score.getByRole('link', { name: 'Jump to action' });
        const share = score.getByRole('button', { name: 'Share clip' });
        if (!media) {
            await expect(score).toContainText('timing not verified');
            await expect(jump).toHaveCount(0);
            await expect(share).toHaveCount(0);
            return;
        }
        await expectReplayTapTarget(jump);
        await expectReplayTapTarget(share);
        await share.click();
        const clip = await page.evaluate(() => window.__REFERENCE_SHARES__.at(-1).url);
        await jump.click();
        const clockText = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
        await expect(page.locator('#replay-current')).toHaveText(clockText(media[0] - 8));
        await expect(page.locator('#replay-clip')).toBeHidden();
        await page.goto(clip);
        await expect(page.locator('#replay-clip-label')).toContainText(`${clockText(media[0] - 8)}–${clockText(media[1] + 7)}`);
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
        const frame = page.frames().find(frame => frame.url().startsWith('https://www.youtube.com/embed/'));
        await frame.evaluate(end => window.__setFixturePlaybackTime(end + 1, 1), media[1] + 7);
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
        await expect(page.locator('#replay-current')).toHaveText(clockText(media[1] + 7));
    });
}

test('stream-start timing places tracked taps in the replay with one offset (#5546)', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const videoId = 'PK1HyC37doc';
    const startedAtMs = 1797690000000;
    const at = sec => startedAtMs + sec * 1000;
    const events = [
        { id: 'finish-log-000001', timestamp: at(100), gameTime: '0:00', period: 'H1', type: 'game_log', description: 'Game started' },
        { id: 'finish-log-000002', timestamp: at(130), gameTime: '0:30', period: 'H1', type: 'goal',
            isOpponent: true, value: 1, description: 'Opponent goal' },
        { id: 'finish-log-000003', timestamp: at(150), gameTime: '0:50', period: 'H1', type: 'goal',
            isOpponent: false, value: 1, description: 'Tracked team equalizes' }
    ];
    const replayTiming = {
        videoKey: createHash('sha256').update(`youtube:${videoId}`).digest('hex'),
        revision: 'c'.repeat(64), status: 'ready', source: 'youtube_live', startedAtMs, durationSec: 600
    };
    await page.addInitScript(({ events, replayTiming, videoId }) => {
        window.__OVERLAY_ACTION_TEST_FINALIZED__ = events.slice().reverse();
        window.__OVERLAY_ACTION_TEST_GAME__ = {
            isPublicProjection: false, status: 'completed', liveStatus: 'completed',
            recordedReplayTeamPassRequired: false,
            replayVideo: { provider: 'youtube', status: 'ready', videoId, durationMs: 600000 },
            replayTiming: location.search.includes('actionMode') ? undefined : replayTiming
        };
        window.__OVERLAY_EMPTY_REPLAY_EVENTS__ = true;
        window.__ACTION_CLIP_SHARES__ = [];
        Object.defineProperty(navigator, 'share', { configurable: true,
            value: data => { window.__ACTION_CLIP_SHARES__.push(data); return Promise.resolve(); } });
    }, { events, replayTiming, videoId });
    await stubRealOverlayModules(page);
    await page.route(/\/js\/firebase\.js(?:\?.*)?$/, route => route.fulfill({
        contentType: 'application/javascript',
        body: RAW_REPLAY_AUTH_FIXTURE + `export const functions = {};
            export const httpsCallable = () => () => new Promise(resolve => {
                window.finishSync = (state = 'ready') => resolve({ data: { state, replayTiming: ${JSON.stringify(replayTiming)} } });
            });`
    }));
    await stubYouTubeEmbed(page, { duration: 600 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true`);
    const scoring = page.locator('#replay-highlights-list');
    await showPlaysPanel(page, scoring);
    await expect(scoring.getByRole('link', { name: 'Jump to action' })).toBeVisible();
    const poster = page.locator('#replay-poster');
    await expect(poster).toHaveAttribute('src', `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
    await expect(poster).toBeVisible();
    // Kickoff tap at 100s, 5s lead-in.
    await page.getByRole('button', { name: 'Play replay', exact: true }).click();
    await expect(page.locator('#replay-current')).toHaveText('1:35');
    // Goal tap at 150s: jump 25s before the tap so the play itself is shown.
    // Open the link itself: this page must fetch the timing it was not given.
    await page.goto(await scoring.getByRole('link', { name: 'Jump to action' }).evaluate((link) => link.href));
    await page.waitForFunction(() => !!window.finishSync);
    await expect(page.locator('#replay-action-notice')).toContainText('Loading');
    await page.evaluate(() => window.finishSync());
    await expect(page.locator('#replay-current')).toHaveText('2:05');
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    await expect(poster).toBeHidden();
    await scoring.getByRole('button', { name: 'Share clip' }).click();
    const clip = await page.evaluate(() => window.__ACTION_CLIP_SHARES__[0].url);
    await page.goto(clip);
    await page.waitForFunction(() => !!window.finishSync);
    await expect(page.locator('#replay-clip-label')).toContainText('Loading');
    await page.evaluate(() => window.finishSync());
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    await expect(page.locator('#replay-clip-label')).toContainText('Highlight · 2:05–2:35');

    await page.reload();
    await page.waitForFunction(() => !!window.finishSync);
    await expect(page.locator('#replay-clip-label')).toContainText('Loading');
    await page.evaluate(() => window.finishSync('unavailable'));
    await expect(page.locator('#replay-clip-label')).toContainText('unavailable');
    await expect(page.locator('#replay-play')).toBeDisabled();
});

async function openJumpableReplay(page, baseURL, { game = {}, suffix = '&replay=true' } = {}) {
    const videoId = 'PK1HyC37doc';
    const revision = 'd'.repeat(64);
    const events = [
        { id: 'log-1', timestamp: 100000, gameClockMs: 0, period: 'H1', type: 'clock_start', description: 'Actual start' },
        { id: 'log-2', timestamp: 130000, gameClockMs: 30000, period: 'H1', type: 'goal',
            isOpponent: true, value: 1, playerId: 'opponent', playerName: 'Rival Nine', description: 'Opponent goal' },
        { id: 'log-3', timestamp: 150000, gameClockMs: 50000, period: 'H1', type: 'goal',
            isOpponent: false, value: 1, playerId: 'p9', playerName: 'Avery Lane', playerNumber: '9', description: 'Tracked team equalizes' }
    ];
    const eventListRevision = await fingerprintReplayActions(events.map(normalizeOverlayEvent));
    const evidence = {
        revision, sourceKind: 'finalized', eventListRevision,
        recording: { videoId, revision, durationSec: 600 },
        events: [90, 120, 140].map((time, index) => ({
            id: events[index].id, confirmedMediaRange: [time, time],
            confirmedRevision: revision, confirmedVideoId: videoId, isGameStart: index === 0
        }))
    };
    await page.addInitScript(({ events, evidence, videoId, game }) => {
        window.__OVERLAY_ACTION_TEST_FINALIZED__ = events.slice().reverse();
        window.__OVERLAY_EMPTY_REPLAY_EVENTS__ = true;
        window.__OVERLAY_ACTION_TEST_GAME__ = {
            isPublicProjection: false, status: 'completed', liveStatus: 'completed', recordedReplayTeamPassRequired: false,
            replayVideo: { provider: 'youtube', status: 'ready', videoId, durationMs: 600000 },
            replayAlignment: evidence, ...game
        };
    }, { events, evidence, videoId, game });
    await stubRealOverlayModules(page);
    await stubYouTubeEmbed(page, { duration: 600 });
    await page.goto(`${baseURL}/live-game-overlay.html?teamId=team-1&gameId=game-1${suffix}`);
    const scoring = page.locator('#replay-highlights-list');
    await expect(scoring).toContainText('Tracked team equalizes');
    return scoring;
}

const readView = (page) => page.evaluate(() => ({
    layout: ['panelLayout', 'panelOpen', 'focus', 'scoreHidden', 'dockPosition', 'dockCollapsed']
        .map((key) => [key, document.body.dataset[key]]),
    pressed: [...document.querySelectorAll('[data-panel]')].map((button) => button.getAttribute('aria-pressed')),
    insight: document.querySelector('[role="tab"][aria-selected="true"]').id,
    speed: document.querySelector('#landscape-speed').value,
    muted: document.querySelector('#mute-toggle').dataset.muted
}));

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
    test(`jump to action keeps the open view without reloading at ${size.width}x${size.height}`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        await page.setViewportSize(size);
        const scoring = await openJumpableReplay(page, baseURL);
        const wide = size.width === 1440;
        if (wide) {
            await page.locator('[data-panel="chat"]').click();
            await page.getByRole('button', { name: '2×', exact: true }).click();
        } else {
            await page.locator('#landscape-speed').selectOption('2');
        }
        await page.keyboard.press('s');
        await page.locator('#mute-toggle').click();
        if (size.height > 500) {
            await page.locator('#game-actions-toggle').click();
            await page.getByRole('menuitem', { name: 'Move controls to top' }).click();
        }
        await showPlaysPanel(page, scoring);
        const jump = scoring.getByRole('link', { name: 'Jump to action' });
        const href = await jump.evaluate((link) => link.href);
        const before = await readView(page);
        expect(before.speed).toBe('2');
        expect(before.muted).toBe('false');
        await page.evaluate(() => { window.__sameDocument = true; });

        await jump.click();
        await expect(page.locator('#replay-current')).toHaveText('2:12');
        await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
        await expect(scoring.locator('[aria-current]')).toContainText('Tracked team equalizes');
        await expect(page.locator('#replay-clip')).toBeHidden();
        await expect(jump).toBeFocused();
        expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
        expect(page.url()).toBe(href);
        expect(await readView(page)).toEqual(before);

        // A second jump works from anywhere in the recording.
        await page.locator('#replay-progress').fill('80');
        await expect(page.locator('#replay-current')).toHaveText(/^8:0/);
        await jump.click();
        await expect(page.locator('#replay-current')).toHaveText(/^2:1[23]$/);
        expect(await page.evaluate(() => window.__sameDocument)).toBe(true);

        // Refresh opens the same action from the address bar.
        await page.reload();
        await expect(page.locator('#replay-current')).toHaveText('2:12');
        expect(errors).toEqual([]);
    });
}

test('jump to action stays in place after the periodic replay access check', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    // Production checks access every 15 seconds and gets the same recording
    // back without a length, which YouTube reports only once.
    await page.route('**/js/game-replay-playback.js*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
            export const observeReplayPlaybackAuth = async () => () => {};
            export function createReplayPlaybackRevalidator({ refresh }) {
                window.__recheckReplay = refresh;
                return { refresh, invalidateAndRefresh: refresh };
            }
            export const resolveAuthorizedReplayPlayback = async () => ({
                mode: 'embed', sourceUrl: 'https://www.youtube.com/embed/PK1HyC37doc', isRecordedReplay: true,
                isPublicProjectionVideo: true, hasVideo: true, durationMs: null
            });`
    }));
    const scoring = await openJumpableReplay(page, baseURL, {
        game: {
            isPublicProjection: true, hasRecordedReplay: true,
            replayVideo: { provider: 'youtube', status: 'ready', videoId: 'PK1HyC37doc' }
        }
    });
    await (await (await page.locator('#overlay-video').elementHandle()).contentFrame()).waitForLoadState('load');
    await page.locator('#replay-play').click();
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    await showPlaysPanel(page, scoring);
    const jump = scoring.getByRole('link', { name: 'Jump to action' });
    await jump.click();
    await expect(page.locator('#replay-current')).toHaveText('2:12');
    // Playback has started, so no further length report is on its way.
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    expect(await page.evaluate(async () => {
        window.__sameDocument = true;
        return window.__recheckReplay();
    })).toBe(true);

    await jump.click();
    await expect(page.locator('#replay-current')).toHaveText(/^2:1[23]$/);
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    expect(errors).toEqual([]);
});

test('jumping during a scan or from a clip shows the action as normal video', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const scoring = await openJumpableReplay(page, baseURL, { suffix: '&clipStart=2000&clipEnd=9000' });
    await expect(page.locator('#replay-clip-label')).toContainText('Highlight');
    const jump = scoring.getByRole('link', { name: 'Jump to action' });
    await jump.click();
    await expect(page.locator('#replay-clip')).toBeHidden();
    await expect(page.locator('#replay-current')).toHaveText('2:12');
    await page.getByRole('button', { name: '50×' }).click();
    await expect(page.locator('#replay-scan-status')).toBeVisible();
    await jump.click();
    await expect(page.locator('#replay-scan-status')).toBeHidden();
    await expect(page.locator('[data-replay-speed="1"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#replay-current')).toHaveText(/^2:1[23]$/);
});

test('jump to action stays an ordinary link for new tabs and as a fallback', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const scoring = await openJumpableReplay(page, baseURL);
    const jump = scoring.getByRole('link', { name: 'Jump to action' });
    const href = await jump.evaluate((link) => link.href);
    const start = page.url();
    const [popup] = await Promise.all([
        page.context().waitForEvent('page'),
        jump.click({ modifiers: ['ControlOrMeta'] })
    ]);
    // Read the tab itself: Playwright can still report an empty or about:blank frame URL.
    await expect.poll(() => popup.evaluate(() => location.href).catch(() => null)).toBe(href);
    await popup.close();
    expect(page.url()).toBe(start);

    await page.evaluate(() => {
        window.__sameDocument = true;
        history.replaceState = () => { throw new Error('Blocked'); };
    });
    await jump.click();
    await expect(page).toHaveURL(href);
    await expect(page.locator('#replay-current')).toHaveText('2:12');
    expect(await page.evaluate(() => window.__sameDocument)).toBeUndefined();
});

test('the saved view returns after a reload and can be reset', async ({ page, baseURL }) => {
    const errors = collectPageErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openJumpableReplay(page, baseURL);
    const initial = await readView(page);
    await page.locator('[data-panel="plays"]').click();
    await page.locator('#leaders-tab').click();
    await page.getByRole('button', { name: '2×', exact: true }).click();
    await page.keyboard.press('s');
    await page.keyboard.press('f');
    await page.getByRole('button', { name: 'Collapse controls' }).click();
    const saved = await readView(page);
    await page.reload();
    await expect(page.locator('#replay-highlights-list')).toContainText('Tracked team equalizes');
    expect(await readView(page)).toEqual(saved);
    expect(Object.keys(await page.evaluate(() => JSON.parse(localStorage.getItem('allplays.overlayView.v1')))).sort()).toEqual([
        'autoHide', 'dockCollapsed', 'dockPosition', 'focus', 'insight', 'mobilePanel', 'panels', 'scoreboardHidden', 'speed', 'v'
    ]);
    // A clip opens at 1x, and changing its panels keeps the saved 2x choice.
    const replayUrl = page.url();
    await page.goto(`${replayUrl}&clipStart=2000&clipEnd=9000`);
    await expect(page.locator('#replay-clip-label')).toContainText('Highlight');
    expect((await readView(page)).speed).toBe('1');
    await page.keyboard.press('i');
    await page.keyboard.press('i');
    await page.goto(replayUrl);
    await expect(page.locator('#replay-highlights-list')).toContainText('Tracked team equalizes');
    expect(await readView(page)).toEqual(saved);

    await page.locator('#game-actions-toggle').click();
    await page.getByRole('menuitem', { name: 'Reset view' }).click();
    await expect(page.locator('#action-toast')).toHaveText('View reset.');
    expect(await readView(page)).toEqual(initial);
    expect(await page.evaluate(() => localStorage.getItem('allplays.overlayView.v1'))).toBeNull();
    expect(errors).toEqual([]);
});

test('replay dock is one slim bar that moves, collapses and keeps every shortcut', async ({ page, baseURL }) => {
    await stubYouTubeEmbed(page);
    for (const width of [1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true`);
        await expect(page.locator('#live-status')).toHaveText('REPLAY');
        expect((await page.locator('#overlay-dock').boundingBox()).height).toBeLessThanOrEqual(64);
        await expect(page.locator('.replay-speed')).toHaveCount(7);
        for (const speed of await page.locator('.replay-speed').all()) await expect(speed).toBeInViewport({ ratio: 1 });
    }
    const dock = page.locator('#overlay-dock');
    await page.locator('#game-actions-toggle').click();
    await page.getByRole('menuitem', { name: 'Move controls to top' }).click();
    const top = await dock.boundingBox();
    expect(top.y).toBeLessThan(100);
    const layout = await getResponsiveLayout(page);
    expectLayoutInsideViewport(layout);
    expect(layout.plays.top).toBeGreaterThanOrEqual(top.y + top.height);

    await page.getByRole('button', { name: 'Collapse controls' }).click();
    const pill = page.getByRole('button', { name: 'Show replay controls' });
    await expect(pill).toBeFocused();
    await expect(pill).toContainText('0 – 0');
    await expect(page.locator('#score-bug')).toBeHidden();
    expect((await dock.boundingBox()).width).toBeLessThan(220);
    await page.getByRole('button', { name: 'Play replay' }).click();
    await page.getByRole('button', { name: 'Pause replay' }).click();
    await pill.click();
    await expect(page.locator('#replay-progress')).toBeVisible();

    const body = page.locator('body');
    await page.keyboard.press('p');
    await expect(page.locator('#plays-panel')).toBeHidden();
    await page.keyboard.press('i');
    await expect(page.locator('#insights-panel')).toBeHidden();
    await page.keyboard.press('c');
    await expect(page.locator('#chat-view')).toBeVisible();
    await page.keyboard.press('s');
    await expect(body).toHaveAttribute('data-score-hidden', 'true');
    await page.keyboard.press('f');
    await expect(body).toHaveAttribute('data-focus', 'true');
    // Demo visits never store preferences.
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
});

test('replay dock fades during quiet playback and returns on any input', async ({ page, baseURL }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openJumpableReplay(page, baseURL);
    const dock = page.locator('#overlay-dock');
    const body = page.locator('body');
    await page.locator('#replay-play').click();
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'pause');
    await expect(body).toHaveAttribute('data-dock-idle', 'true', { timeout: 7000 });
    await expect(dock).toHaveCSS('opacity', '0');
    // The middle of the screen is the cross-origin video frame.
    await page.mouse.move(700, 400);
    await expect(dock).toHaveCSS('opacity', '1');
    await expect(body).toHaveAttribute('data-dock-idle', 'true', { timeout: 7000 });
    await page.keyboard.press('Tab');
    await expect(dock).toHaveCSS('opacity', '1');
    await page.mouse.click(700, 60);
    await page.locator('#replay-play').click();
    await expect(page.locator('#replay-play')).toHaveAttribute('data-replay-action', 'play');
    await page.waitForTimeout(4500);
    await expect(dock).toHaveCSS('opacity', '1');
});

test('phone replay keeps the score, latest play, controls and panels apart', async ({ page, baseURL }) => {
    await stubYouTubeEmbed(page);
    for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
        await page.setViewportSize(size);
        await page.goto(`${baseURL}/live-game-overlay.html?demo=1&replay=true`);
        await expect(page.locator('#hero-event')).toBeVisible();
        const boxes = await Promise.all(['.broadcast-topbar', '#hero-event', '#score-bug', '#replay-controls', '.panel-dock']
            .map((selector) => page.locator(selector).boundingBox()));
        for (let index = 1; index < boxes.length; index += 1) {
            expect(boxes[index].y).toBeGreaterThanOrEqual(boxes[index - 1].y + boxes[index - 1].height);
        }
        // The picture sits in the middle; the dock stays below it.
        expect(boxes[2].y).toBeGreaterThan(size.height / 2 + size.width * 9 / 32);
        await page.locator('[data-panel="plays"]').click();
        await expect(page.locator('#hero-event')).toBeHidden();
        const plays = await page.locator('#plays-panel').boundingBox();
        const dock = await page.locator('#overlay-dock').boundingBox();
        expect(plays.y + plays.height).toBeLessThanOrEqual(dock.y);
        expect(plays.height).toBeGreaterThan(200);
    }
});

test('live overlay geometry is unchanged by the replay dock', async ({ page, baseURL }) => {
    await stubYouTubeEmbed(page);
    // [x, y, width, height] measured before the replay dock was added.
    const selectors = ['#score-bug', '.panel-dock', '#hero-event', '#plays-panel', '#insights-panel'];
    const baseline = [
        [1440, 900, [[380, 768, 680, 80], [1220, 792, 196, 44], [490, 685, 460, 61], [24, 82, 320, 668], [1096, 82, 320, 668]]],
        [1180, 820, [[310, 688, 560, 80], [960, 712, 196, 44], [0, 0, 0, 0], [24, 82, 280, 588], [876, 82, 280, 588]]],
        [900, 700, [[12, 72, 876, 66], [12, 638, 876, 44], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]],
        [390, 844, [[12, 72, 366, 70], [12, 782, 366, 44], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]],
        [844, 390, [[8, 8, 676, 44], [549, 338, 287, 44], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]]
    ];
    for (const [width, height, expected] of baseline) {
        await page.setViewportSize({ width, height });
        await page.goto(`${baseURL}/live-game-overlay.html?demo=1`);
        await expect(page.locator('#home-score')).toHaveText('2');
        const actual = await page.evaluate((list) => list.map((selector) => {
            const box = document.querySelector(selector).getBoundingClientRect();
            return [box.x, box.y, box.width, box.height].map(Math.round);
        }), selectors);
        // Fonts can move text-sized boxes slightly between machines.
        actual.forEach((box, index) => box.forEach((value, edge) => {
            expect(Math.abs(value - expected[index][edge]), `${selectors[index]} at ${width}x${height}`).toBeLessThanOrEqual(12);
        }));
        await expect(page.locator('#dock-collapse')).toBeHidden();
        await expect(page.locator('#dock-pill')).toBeHidden();
    }
});

test('names link to existing player and team pages only when they have one', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const scoring = await openJumpableReplay(page, baseURL, { game: { opponentTeamId: 'team-2' } });
    const player = scoring.getByRole('link', { name: 'Avery Lane' });
    await expect(player).toHaveAttribute('href', 'player.html#teamId=team-1&playerId=p9');
    await expect(player).toHaveAttribute('target', '_blank');
    await expect(player).toHaveAttribute('rel', 'noopener');
    await page.locator('#replay-all-actions > summary').click();
    await expect(page.locator('#replay-all-actions-list')).toContainText('Rival Nine');
    await expect(page.getByRole('link', { name: 'Rival Nine' })).toHaveCount(0);
    await page.locator('#leaders-tab').click();
    await expect(page.locator('#leader-list a[href="player.html#teamId=team-1&playerId=p4"]')).toHaveText('Sam Gray');
    const teams = await page.locator('.team-name a').evaluateAll((links) => links.map((link) => link.getAttribute('href')).sort());
    expect(teams).toEqual(['team.html#teamId=team-1', 'team.html#teamId=team-2']);

    await page.goto(`${baseURL}/live-game-overlay.html?demo=1`);
    await expect(page.locator('#home-team-name')).toHaveText('Vipers');
    await expect(page.locator('.legacy-link')).toHaveCount(0);
});

for (const projected of [true, false]) {
    test.describe(`legacy baseball final (${projected ? 'public phone' : 'signed-in desktop'})`, () => {
        test.use({ timezoneId: projected ? 'Pacific/Auckland' : 'America/Chicago',
            viewport: projected ? { width: 390, height: 844 } : { width: 1280, height: 720 } });

        test('keeps the committed pair after a late play and reconnect', async ({ page, context, baseURL }, testInfo) => {
            const pageErrors = collectPageErrors(page);
            await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin
                ? route.continue() : route.abort());
            await stubRealOverlayModules(page);
            await page.addInitScript(({ projected }) => {
                if (projected) window.__OVERLAY_AUTH_USER__ = null;
                window.__OVERLAY_ACTION_TEST_GAME__ = {
                    status: 'completed', liveStatus: 'live', isHome: false, sport: 'Baseball',
                    isPublicProjection: projected, hasRecordedReplay: false, videoUrl: null,
                    opponent: 'An Exceptionally Long Fixture Opponent Name',
                    scoreOrientation: projected ? 'venue' : 'team-opponent',
                    homeScore: projected ? 1 : 3, awayScore: projected ? 3 : 1,
                    ...(projected ? {} : { liveBaseballState: {} })
                };
            }, { projected });
            await page.goto('/live-game-overlay.html?teamId=team-1&gameId=game-1', { waitUntil: 'domcontentloaded' });
            if (projected) await page.locator('[data-panel="plays"]').click();
            await expect(page.locator('#event-list')).toContainText('Waiting');
            const opponent = 'An Exceptionally Long Fixture Opponent Name';
            const expectFinal = async () => {
                await expect(page.locator('#home-team-name')).toHaveText(projected ? opponent : 'Current Academy');
                await expect(page.locator('#away-team-name')).toHaveText(projected ? 'Current Academy' : opponent);
                await expect(page.locator('#home-score')).toHaveText(projected ? '1' : '3');
                await expect(page.locator('#away-score')).toHaveText(projected ? '3' : '1');
            };
            await expectFinal();
            await context.setOffline(true);
            await page.evaluate(() => window.__OVERLAY_GAME_ERROR__(new Error('Fixture offline')));
            await expect(page.locator('#connection-message')).toContainText('Live score refresh is delayed');
            await expectFinal();
            await context.setOffline(false);
            await page.evaluate(() => {
                window.__OVERLAY_EVENT_CALLBACK__([{
                    id: 'fixture-late-play', type: 'baseball', baseballAction: 'single',
                    description: 'Late fixture single', scoreOrientation: 'team-opponent',
                    homeScore: 2, awayScore: 0, createdAt: 1000
                }]);
                window.__OVERLAY_GAME_CALLBACK__(window.__OVERLAY_ACTION_TEST_GAME__);
            });
            await expect(page.locator('#event-list')).toContainText('Late fixture single');
            await expect(page.locator('#connection-message')).toBeHidden();
            await expectFinal();
            await testInfo.attach('final-score', { body: await page.screenshot(), contentType: 'image/png' });
            expect(pageErrors).toEqual([]);

            if (projected) {
                await page.goto('/live-game-overlay.html?teamId=team-1&gameId=fixture-private-denied');
                await expect(page.locator('#video-fallback-title')).toHaveText('Game could not be loaded');
                await expect(page.locator('#home-score')).toHaveText('–');
                expect(await page.evaluate(() => window.__OVERLAY_LIVE_SUBSCRIPTIONS__)).toBeUndefined();
            }
        });
    });
}

for (const width of [390, 1440]) {
    const orientation = width === 390 ? 'venue' : 'team-opponent';
    test(`Overlay basketball corrections refresh without another play at ${width}px`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        const rows = visitingBasketballPlays(orientation);
        await page.setViewportSize({ width, height: 850 });
        await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin
            ? route.continue() : route.abort());
        await stubRealOverlayModules(page);
        await page.addInitScript(({ orientation, rows }) => {
            window.__OVERLAY_DELAY_TEAM_CONTEXT__ = true;
            window.__OVERLAY_TEAM_CONTEXT__ = { sport: ' Basketball ' };
            window.__OVERLAY_HOLD_HISTORY__ = true;
            window.__OVERLAY_HISTORY__ = rows;
            window.__OVERLAY_ACTION_TEST_GAME__ = { isHome: false, sport: '', scoreOrientation: orientation,
                homeScore: 0, awayScore: 0, period: 'Q1', hasRecordedReplay: false, videoUrl: null };
        }, { orientation, rows });
        await page.goto('/live-game-overlay.html?teamId=team-1&gameId=game-1', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#event-list')).toContainText('Waiting');
        if (width === 390) await page.locator('[data-panel="plays"]').click();
        await expect.poll(() => page.evaluate(() =>
            [typeof window.__OVERLAY_RELEASE_TEAM_CONTEXT__, typeof window.__OVERLAY_SETTLE_HISTORY__]
        )).toEqual(['function', 'function']);
        const cards = page.locator('#event-list [data-event-id]');
        const assertCard = async (id, side, label) => {
            const card = cards.and(page.locator(`[data-event-id="${id}"]`));
            await expect(card).toHaveCount(1);
            await expect(card.locator('.event-side-tag')).toHaveText(side === 'home' ? 'Home' : 'Away');
            await expect(card).toHaveAttribute('data-tone', side + (label ? '-score' : ''));
            if (label) await expect(card.locator('.event-label')).toHaveText(label);
        };
        for (let i = 0; i < 3; i++) {
            await page.evaluate(rows => window.__OVERLAY_EVENT_CALLBACK__(rows), rows.slice(0, i + 1));
            await expect(page.locator('#home-score')).toHaveText(String(rows[i].homeScore));
            await expect(page.locator('#away-score')).toHaveText(String(rows[i].awayScore));
        }
        await assertCard('deduction', 'home', 'SCORE');
        const playerLink = cards.and(page.locator('[data-event-id="deduction"]')).locator('.event-player a');
        await playerLink.focus();
        await expect(playerLink).toBeFocused();
        await page.locator('#event-list').evaluate(list => {
            window.__addedOverlayCards = [];
            new MutationObserver(records => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (node.nodeType === Node.ELEMENT_NODE && node.matches('[data-event-id]')) {
                            window.__addedOverlayCards.push(node.dataset.eventId);
                        }
                    }
                }
            }).observe(list, { childList: true });
        });
        const announcement = await page.locator('#screen-reader-update').textContent();
        await page.evaluate(() => window.__OVERLAY_RELEASE_TEAM_CONTEXT__());
        await assertCard('opening', 'away', '+2');
        await assertCard('rebound', 'home');
        await assertCard('deduction', 'away', 'Undo -1');
        await expect(page.locator('#hero-event')).toHaveAttribute('data-tone', 'away-score');
        await expect(page.locator('#hero-event-label')).toHaveText('Undo -1');
        await expect(page.locator('#screen-reader-update')).toHaveText(announcement);
        await expect(playerLink).toBeFocused({ timeout: 2000 });
        expect(await page.evaluate(() => window.__addedOverlayCards)).toEqual([]);
        await expect(playerLink).toHaveAttribute('href', 'player.html#teamId=team-1&playerId=p9');
        await page.evaluate(({ rows, fail }) => {
            window.__OVERLAY_EVENT_CALLBACK__(rows);
            window.__OVERLAY_EVENT_CALLBACK__(rows);
            window.__OVERLAY_SETTLE_HISTORY__(fail);
        }, { rows, fail: width === 390 });
        await assertCard('next', 'away', '+3');
        await expect(cards).toHaveCount(4);
        expect(errors).toEqual([]);
    });

    test(`Overlay basketball corrections follow the replay cursor and action index at ${width}px`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        const rows = visitingBasketballPlays(orientation);
        await page.setViewportSize({ width, height: 850 });
        await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin
            ? route.continue() : route.abort());
        await stubRealOverlayModules(page);
        await page.addInitScript(({ orientation, rows, finalized }) => {
            window.__OVERLAY_DELAY_TEAM_CONTEXT__ = true;
            window.__OVERLAY_TEAM_CONTEXT__ = { sport: 'basketball' };
            window.__OVERLAY_ACTION_TEST_LIVE__ = rows;
            window.__OVERLAY_EMPTY_REPLAY_ENGAGEMENTS__ = true;
            window.__OVERLAY_NO_RESOLVED_VIDEO__ = true;
            window.__OVERLAY_ACTION_TEST_GAME__ = { isHome: false, sport: '', scoreOrientation: orientation,
                status: 'completed', liveStatus: 'completed', period: 'Q1', gameClockMs: 4000, liveClockMs: 4000,
                homeScore: rows.at(-1).homeScore, awayScore: rows.at(-1).awayScore,
                hasRecordedReplay: false, videoUrl: null };
            if (finalized) {
                window.__OVERLAY_ACTION_TEST_GAME__.replayAlignment = { sourceKind: 'finalized' };
                window.__OVERLAY_ACTION_TEST_FINALIZED__ = [...rows].reverse();
            }
        }, { orientation, rows, finalized: width === 1440 });
        const url = '/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true';
        const navigate = request => Promise.all([expectBasketballModules(page, 'live-game-overlay'), request()]);
        await navigate(() => page.goto(url, { waitUntil: 'domcontentloaded' }));
        await expect(page.locator('body')).toHaveAttribute('data-replay', 'true');
        await expect(page.locator('body')).toHaveAttribute('data-panel-layout', width === 390 ? 'compact' : 'wide');
        await expect(page.locator('#replay-actions-section')).not.toHaveAttribute('hidden', '');
        if (width === 390) await page.locator('[data-panel="plays"]').click();
        const timeline = page.locator('#event-list');
        const actionIndex = page.locator('#replay-all-actions-list');
        const highlights = page.locator('#replay-highlights-list');
        const correction = '[data-event-id="deduction"]';
        await page.locator('#replay-all-actions > summary').click();
        await expect(actionIndex.locator(correction).locator('.event-label').first()).toHaveText('SCORE');
        await expect(timeline.locator(correction)).toHaveCount(0);
        const indexedPlayer = actionIndex.locator(correction).locator('.event-player a');
        await indexedPlayer.focus();
        await expect(indexedPlayer).toBeFocused();
        await page.evaluate(() => window.__OVERLAY_RELEASE_TEAM_CONTEXT__());
        await expect(actionIndex.locator(correction).locator('.event-label').first()).toHaveText('Undo -1');
        await expect(actionIndex.locator(correction).locator('.event-side-tag')).toHaveText('Away');
        await expect(indexedPlayer).toBeFocused();
        await expect(highlights.locator(correction)).toHaveCount(0);
        await expect(highlights.locator('[data-event-id="opening"] .event-side-tag')).toHaveText('Away');
        const seek = value => page.locator('#replay-progress').evaluate((input, percent) => {
            input.value = percent;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }, value);
        for (const percent of [80, 20, 80]) {
            await seek(percent);
            if (percent === 80) {
                await expect(timeline.locator(correction)).toContainText('Undo -1');
                await expect(page.locator('#hero-event-label')).toHaveText('Undo -1');
                await expect(timeline.locator('[data-event-id="next"]')).toHaveCount(0);
            } else {
                await expect(timeline.locator(correction)).toHaveCount(0);
                await expect(actionIndex.locator(correction)).toHaveCount(1);
            }
        }
        await expect(page.locator('#replay-play')).toBeEnabled();
        await navigate(() => page.reload({ waitUntil: 'domcontentloaded' }));
        await expect.poll(() => page.evaluate(() => typeof window.__OVERLAY_RELEASE_TEAM_CONTEXT__)).toBe('function');
        await page.evaluate(() => window.__OVERLAY_RELEASE_TEAM_CONTEXT__());
        await expect(page.locator('#replay-duration')).toHaveText('0:04');
        await seek(80);
        await expect(timeline.locator(correction)).toContainText('Undo -1');
        expect(errors).toEqual([]);
    });
}

for (const fail of [false, true]) {
    test(`Overlay basketball corrections survive late context and history after reset (failure=${fail})`, async ({ page, baseURL }) => {
        const errors = collectPageErrors(page);
        const rows = visitingBasketballPlays('venue');
        await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin
            ? route.continue() : route.abort());
        await stubRealOverlayModules(page);
        await page.addInitScript(rows => {
            window.__OVERLAY_AUTH_USER__ = null;
            window.__OVERLAY_DELAY_TEAM_CONTEXT__ = true;
            window.__OVERLAY_TEAM_CONTEXT__ = { sport: 'basketball' };
            window.__OVERLAY_HOLD_HISTORY__ = true;
            window.__OVERLAY_HISTORY__ = rows;
            window.__OVERLAY_ACTION_TEST_GAME__ = { isHome: false, sport: '', scoreOrientation: 'venue',
                homeScore: 0, awayScore: 0, period: 'Q1', hasRecordedReplay: false, videoUrl: null };
        }, rows);
        await page.goto('/live-game-overlay.html?teamId=team-1&gameId=game-1', { waitUntil: 'domcontentloaded' });
        await expect.poll(() => page.evaluate(() =>
            [typeof window.__OVERLAY_RELEASE_TEAM_CONTEXT__, typeof window.__OVERLAY_SETTLE_HISTORY__]
        )).toEqual(['function', 'function']);
        const timeline = page.locator('#event-list');
        await page.evaluate(rows => window.__OVERLAY_EVENT_CALLBACK__(rows), rows.slice(0, 3));
        await expect(timeline.locator('[data-event-id="deduction"]')).toContainText('Point corrected');
        await page.evaluate(() => window.__OVERLAY_GAME_CALLBACK__({
            ...window.__OVERLAY_ACTION_TEST_GAME__, liveResetAt: 20000, liveResetEventId: 'reset', liveStatus: 'live'
        }));
        await expect(timeline.locator('[data-event-id="deduction"]')).toHaveCount(0);
        await expect(page.locator('#away-score')).toHaveText('0');
        await page.evaluate(row => {
            const current = [
                { id: 'reset', type: 'reset', createdAt: 20000, homeScore: 0, awayScore: 0 },
                { ...row, id: 'new-basket', createdAt: 21000 }
            ];
            window.__OVERLAY_HISTORY__ = current;
            window.__OVERLAY_EVENT_CALLBACK__(current);
        }, rows[0]);
        const freshCard = timeline.locator('[data-event-id="new-basket"]');
        await expect(freshCard).toHaveAttribute('data-tone', 'home-score');
        const announcement = await page.locator('#screen-reader-update').textContent();
        await page.evaluate(fail => {
            window.__OVERLAY_DELAY_TEAM_CONTEXT__ = false;
            window.__OVERLAY_FAIL_TEAM_CONTEXT__ = fail;
            window.__OVERLAY_HOLD_HISTORY__ = false;
            window.__OVERLAY_RELEASE_TEAM_CONTEXT__(fail);
            window.__OVERLAY_SETTLE_HISTORY__(fail);
        }, fail);
        if (fail) await expect(page.locator('#connection-message')).toContainText('Team stream and replay settings');
        await expect(freshCard).toHaveAttribute('data-tone', fail ? 'home-score' : 'away-score');
        await expect(timeline.locator('[data-event-id="deduction"]')).toHaveCount(0);
        await expect(freshCard).toHaveCount(1);
        await expect(page.locator('#away-score')).toHaveText('2');
        await expect(page.locator('#screen-reader-update')).toHaveText(announcement);
        expect(errors).toEqual([]);
    });
}
