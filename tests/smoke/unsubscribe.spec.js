import { expect, test } from '@playwright/test';
import { assertPageBootsWithoutFatalErrors } from './helpers/boot-path.js';

test('unsubscribe requires a deliberate choice, retries and clears the link on success', async ({ page, baseURL }) => {
    const token = 'a'.repeat(43);
    const requests = [];
    await page.route('**/unsubscribeParentMarketing', async route => {
        requests.push(route.request().postData());
        await route.fulfill({ status: requests.length === 1 ? 503 : 204, headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    await assertPageBootsWithoutFatalErrors(page, {
        baseURL, path: '/unsubscribe.html', titlePatterns: [/Email preferences/], readySelectors: ['#status']
    });
    const button = page.getByRole('button');
    await expect(button).toBeHidden();
    await page.setViewportSize({ width: 375, height: 700 });
    await page.evaluate(token => { location.hash = token; }, token);
    await expect(button).toHaveText('Unsubscribe');
    expect(requests).toEqual([]);
    await button.click();
    await expect(button).toHaveText('Try again');
    await button.click();
    await expect(page.getByRole('heading')).toHaveText('You’re unsubscribed');
    expect(requests).toEqual(['confirm=' + token, 'confirm=' + token]);
    expect(page.url()).not.toContain(token);
    await expect(button).toBeHidden();
});

for (const firstStatus of [503, 204]) {
    test(`a second link needs its own confirmation after a ${firstStatus} response`, async ({ page, baseURL }) => {
        const url = new URL('/unsubscribe.html', baseURL).href;
        const first = 'a'.repeat(43);
        const second = 'b'.repeat(43);
        const requests = [];
        await page.route('**/unsubscribeParentMarketing', async route => {
            requests.push(route.request().postData());
            await route.fulfill({ status: requests.length === 1 ? firstStatus : 204, headers: { 'Access-Control-Allow-Origin': '*' } });
        });
        await page.goto(url + '#' + first);
        await page.getByRole('button', { name: 'Unsubscribe' }).click();
        if (firstStatus === 503) {
            await expect(page.getByRole('button')).toHaveText('Try again');
        } else {
            await expect(page.getByRole('heading')).toHaveText('You’re unsubscribed');
        }
        await page.evaluate(token => {
            location.hash = token;
            // An activation before hashchange is delivered must not use the old link.
            document.querySelector('button').click();
        }, second);
        await expect(page.getByRole('heading')).toHaveText('Stop marketing emails?');
        await expect(page.getByRole('button')).toHaveText('Unsubscribe');
        expect(requests).toEqual(['confirm=' + first]);
        await page.getByRole('button', { name: 'Unsubscribe' }).click();
        await expect(page.getByRole('heading')).toHaveText('You’re unsubscribed');
        expect(requests).toEqual(['confirm=' + first, 'confirm=' + second]);
        await expect(page).toHaveURL(url);
    });
}

for (const lateStatus of [204, 503]) {
    test(`a late ${lateStatus} response cannot replace the current link or its pending confirmation`, async ({ page, baseURL }) => {
        const url = new URL('/unsubscribe.html', baseURL).href;
        const first = 'a'.repeat(43);
        const second = 'b'.repeat(43);
        await page.addInitScript(() => {
            window.confirmations = [];
            window.fetch = (url, { body }) => new Promise(resolve => {
                window.confirmations.push({
                    body: body.toString(),
                    finish: status => resolve(new Response(null, { status }))
                });
            });
        });
        await page.goto(url + '#' + first);
        await page.getByRole('button', { name: 'Unsubscribe' }).click();
        await expect(page.getByRole('button')).toBeDisabled();
        await page.evaluate(token => { location.hash = token; }, second);
        await expect(page.getByRole('button', { name: 'Unsubscribe' })).toBeEnabled();
        expect(await page.evaluate(() => window.confirmations.map(request => request.body))).toEqual(['confirm=' + first]);
        await page.getByRole('button', { name: 'Unsubscribe' }).click();
        await page.evaluate(async status => {
            window.confirmations[0].finish(status);
            // Let the page process the completed fetch before checking its UI.
            await Promise.resolve();
        }, lateStatus);
        await expect(page).toHaveURL(url + '#' + second);
        await expect(page.getByRole('heading')).toHaveText('Stop marketing emails?');
        await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
        expect(await page.evaluate(() => window.confirmations.map(request => request.body))).toEqual(['confirm=' + first, 'confirm=' + second]);
        await page.evaluate(() => window.confirmations[1].finish(204));
        await expect(page.getByRole('heading')).toHaveText('You’re unsubscribed');
        await expect(page).toHaveURL(url);
    });
}
