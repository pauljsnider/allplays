import { expect, test } from '@playwright/test';
import { assertPageBootsWithoutFatalErrors, buildUrl } from './helpers/boot-path.js';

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
    await page.goto(buildUrl(baseURL, '/unsubscribe.html') + '#' + token);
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
