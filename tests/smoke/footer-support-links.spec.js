import { test, expect } from '@playwright/test';
import { buildUrl } from './helpers/boot-path.js';

async function getFooterSupportLinks(page) {
    const footer = page.locator('footer').last();
    await expect(footer).toBeVisible();

    const helpLink = footer.getByRole('link', { name: 'Help Center' });
    const contactLink = footer.getByRole('link', { name: 'Contact' });

    await expect(helpLink).toBeVisible();
    await expect(contactLink).toBeVisible();

    return {
        helpLink,
        contactLink,
        helpHref: await helpLink.getAttribute('href'),
        contactHref: await contactLink.getAttribute('href')
    };
}

function expectLiveSupportHref(href, expectedValue) {
    expect(href).toBe(expectedValue);
    expect(href).not.toBe('#');
    expect(href).not.toBe('');
    expect(href?.startsWith('#')).toBeFalsy();
}

test('buildUrl preserves base path prefixes for absolute smoke routes', async () => {
    const builtUrl = new URL(buildUrl('https://example.com/app', '/login.html'));

    expect(builtUrl.origin).toBe('https://example.com');
    expect(builtUrl.pathname).toBe('/app/login.html');
    expect(builtUrl.searchParams.get('cb')).toBeTruthy();
});

test('homepage footer support links navigate to live support destinations', async ({ page, baseURL }) => {
    await page.goto(buildUrl(baseURL, '/'), { waitUntil: 'domcontentloaded' });

    const { helpLink, helpHref, contactHref } = await getFooterSupportLinks(page);

    expectLiveSupportHref(helpHref, 'help.html');
    expectLiveSupportHref(contactHref, 'mailto:paul@paulsnider.net?subject=ALL%20PLAYS%20Support');

    const navigationPromise = page.waitForNavigation({ url: '**/help.html' });
    await helpLink.click();
    const response = await navigationPromise;

    expect(response).not.toBeNull();
    expect(response.ok()).toBeTruthy();
    expect(new URL(page.url()).pathname).toBe('/help.html');
    await expect(page.getByRole('heading', { name: 'ALL PLAYS Help Center' })).toBeVisible();
});

test('canonical auth entry keeps legal destinations wired', async ({ page }) => {
    const appBaseUrl = process.env.SMOKE_APP_BASE_URL || process.env.SMOKE_APP_BOOT_URL || '';
    test.skip(!appBaseUrl, 'SMOKE_APP_BASE_URL or SMOKE_APP_BOOT_URL is required');
    const authUrl = new URL(appBaseUrl);
    authUrl.hash = '/auth';
    await page.goto(authUrl.toString(), { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://allplays.ai/terms.html');
    await expect(page.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://allplays.ai/privacy.html');
});

test('support email stays inside its card at narrow viewport and enlarged text', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(buildUrl(baseURL, '/support.html'), { waitUntil: 'domcontentloaded' });

    const supportEmail = page.getByRole('link', { name: 'support@allplays.ai', exact: true });
    await expect(supportEmail).toHaveAttribute('href', 'mailto:support@allplays.ai');

    for (const rootTextSize of ['100%', '200%']) {
        await page.evaluate((fontSize) => {
            document.documentElement.style.fontSize = fontSize;
        }, rootTextSize);

        const layout = await page.locator('.card').evaluate((card, email) => {
            const cardBounds = card.getBoundingClientRect();
            const emailBounds = email.getBoundingClientRect();
            return {
                cardLeft: cardBounds.left,
                cardRight: cardBounds.right,
                emailLeft: emailBounds.left,
                emailRight: emailBounds.right,
                pageClientWidth: document.documentElement.clientWidth,
                pageScrollWidth: document.documentElement.scrollWidth
            };
        }, await supportEmail.elementHandle());

        expect(layout.emailLeft, `${rootTextSize} email left edge`).toBeGreaterThanOrEqual(layout.cardLeft);
        expect(layout.emailRight, `${rootTextSize} email right edge`).toBeLessThanOrEqual(layout.cardRight);
        expect(layout.pageScrollWidth, `${rootTextSize} page width`).toBeLessThanOrEqual(layout.pageClientWidth);
    }
});

test('terms email and headings stay inside the card at narrow viewport and enlarged text', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(buildUrl(baseURL, '/terms.html'), { waitUntil: 'domcontentloaded' });

    const card = page.locator('main article');
    const supportEmail = page.getByRole('link', { name: 'support@allplays.ai', exact: true });
    await expect(supportEmail).toHaveAttribute('href', 'mailto:support@allplays.ai');

    for (const rootTextSize of ['100%', '200%']) {
        await page.evaluate((fontSize) => {
            document.documentElement.style.fontSize = fontSize;
        }, rootTextSize);

        const layout = await card.evaluate((article, email) => {
            const cardBounds = article.getBoundingClientRect();
            const emailStyle = getComputedStyle(email);
            const headingLayouts = Array.from(article.querySelectorAll('h1, h2')).map((heading) => ({
                text: heading.textContent,
                clientWidth: heading.clientWidth,
                scrollWidth: heading.scrollWidth
            }));
            const emailLineBounds = Array.from(email.getClientRects()).map((bounds) => ({
                left: bounds.left,
                right: bounds.right
            }));

            return {
                cardLeft: cardBounds.left,
                cardRight: cardBounds.right,
                cardClientWidth: article.clientWidth,
                cardScrollWidth: article.scrollWidth,
                emailFontSize: emailStyle.fontSize,
                emailOverflow: emailStyle.overflow,
                emailLineBounds,
                headingLayouts,
                rootFontSize: getComputedStyle(document.documentElement).fontSize,
                pageClientWidth: document.documentElement.clientWidth,
                pageScrollWidth: document.documentElement.scrollWidth
            };
        }, await supportEmail.elementHandle());

        expect(layout.emailLineBounds.length, `${rootTextSize} wrapped email lines`).toBeGreaterThan(0);
        for (const line of layout.emailLineBounds) {
            expect(line.left, `${rootTextSize} email line left edge`).toBeGreaterThanOrEqual(layout.cardLeft);
            expect(line.right, `${rootTextSize} email line right edge`).toBeLessThanOrEqual(layout.cardRight);
        }
        expect(layout.emailFontSize, `${rootTextSize} email text size`).toBe(layout.rootFontSize);
        expect(layout.emailOverflow, `${rootTextSize} email clipping`).toBe('visible');
        expect(layout.cardScrollWidth, `${rootTextSize} card width`).toBeLessThanOrEqual(layout.cardClientWidth);
        for (const heading of layout.headingLayouts) {
            expect(heading.scrollWidth, `${rootTextSize} heading "${heading.text}" width`).toBeLessThanOrEqual(heading.clientWidth);
        }
        expect(layout.pageScrollWidth, `${rootTextSize} page width`).toBeLessThanOrEqual(layout.pageClientWidth);
    }
});

test('privacy email and headings stay inside the card at narrow viewport and enlarged text', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(buildUrl(baseURL, '/privacy.html'), { waitUntil: 'domcontentloaded' });

    const card = page.locator('main article');
    const supportEmail = page.getByRole('link', { name: 'support@allplays.ai', exact: true });
    await expect(supportEmail).toHaveAttribute('href', 'mailto:support@allplays.ai');

    for (const rootTextSize of ['100%', '200%']) {
        await page.evaluate((fontSize) => {
            document.documentElement.style.fontSize = fontSize;
        }, rootTextSize);

        const layout = await card.evaluate((article, email) => {
            const cardBounds = article.getBoundingClientRect();
            const emailStyle = getComputedStyle(email);
            const headingLayouts = Array.from(article.querySelectorAll('h1, h2')).map((heading) => ({
                text: heading.textContent,
                clientWidth: heading.clientWidth,
                scrollWidth: heading.scrollWidth
            }));
            const emailLineBounds = Array.from(email.getClientRects()).map((bounds) => ({
                left: bounds.left,
                right: bounds.right
            }));

            return {
                cardLeft: cardBounds.left,
                cardRight: cardBounds.right,
                cardClientWidth: article.clientWidth,
                cardScrollWidth: article.scrollWidth,
                emailFontSize: emailStyle.fontSize,
                emailOverflow: emailStyle.overflow,
                emailLineBounds,
                headingLayouts,
                rootFontSize: getComputedStyle(document.documentElement).fontSize,
                pageClientWidth: document.documentElement.clientWidth,
                pageScrollWidth: document.documentElement.scrollWidth
            };
        }, await supportEmail.elementHandle());

        expect(layout.emailLineBounds.length, `${rootTextSize} wrapped email lines`).toBeGreaterThan(0);
        for (const line of layout.emailLineBounds) {
            expect(line.left, `${rootTextSize} email line left edge`).toBeGreaterThanOrEqual(layout.cardLeft);
            expect(line.right, `${rootTextSize} email line right edge`).toBeLessThanOrEqual(layout.cardRight);
        }
        expect(layout.emailFontSize, `${rootTextSize} email text size`).toBe(layout.rootFontSize);
        expect(layout.emailOverflow, `${rootTextSize} email clipping`).toBe('visible');
        expect(layout.cardScrollWidth, `${rootTextSize} card width`).toBeLessThanOrEqual(layout.cardClientWidth);
        for (const heading of layout.headingLayouts) {
            expect(heading.scrollWidth, `${rootTextSize} heading "${heading.text}" width`).toBeLessThanOrEqual(heading.clientWidth);
        }
        expect(layout.pageScrollWidth, `${rootTextSize} page width`).toBeLessThanOrEqual(layout.pageClientWidth);
    }
});
