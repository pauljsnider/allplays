import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { browserSpecifier } from '../helpers/browser-release.js';
import { analyticsTest as test, fixture, primary, framePath, property, sdkUrl, rev, pref, tag } from '../helpers/analytics-browser.js';

async function start(page, { order = 'direct', after, duplicate, controller = true } = {}) {
    await page.evaluate(async ({ order, after, duplicate, controller, utilsUrl }) => {
        const fallback = async () => {
            const { renderHeader } = await import(utilsUrl);
            renderHeader(document.querySelector('header'), null);
        };
        const direct = () => import('/js/telemetry.js?v=9');
        if (order === 'fallback') {
            await fallback();
            // The shared header starts a dynamic import without awaiting it.
            await new Promise((resolve, reject) => {
                const deadline = performance.now() + 2500;
                function loaded() {
                    if (window.AllPlaysTelemetry) resolve();
                    else if (performance.now() > deadline) reject(Error('fallback did not start'));
                    else requestAnimationFrame(loaded);
                }
                loaded();
            });
        }
        if (order === 'stale') await import('/js/telemetry.js?v=old');
        if (order !== 'missing') await direct();
        window.firstApi = window.AllPlaysTelemetry;
        if (order === 'direct' || order === 'fallback') await fallback();
        if (after === 'replace') window.AllPlaysTelemetry = { ...window.AllPlaysTelemetry };
        if (after === 'accessor') Object.defineProperty(window.AllPlaysTelemetry, 'optOut', { get() { throw Error('getter'); } });
        if (after === 'nonwritable') Object.defineProperty(window.AllPlaysTelemetry, 'optOut', { writable: false });
        if (after === 'stop') {
            const { optOut, optIn } = window.AllPlaysTelemetry;
            optOut();
            optIn();
        }
        if (after === 'navigation') history.pushState({}, '', '?telemetry=1&telemetry=0');
        const analytics = await import('/js/analytics.js');
        if (controller) analytics.initializeAnalytics();
        if (duplicate) (await import('/js/analytics.js?duplicate=1')).initializeAnalytics();
    }, { order, after, duplicate, controller, utilsUrl: browserSpecifier('js/utils.js', '/') });
}

const frame = (page) => page.locator(`iframe[src$="${framePath}"]`);
const commands = (page) => page.evaluate(() => window.commands);
const names = async (page) => (await commands(page)).filter(([type]) => type === 'event').map(([, name]) => name);
const ready = async (page) => expect.poll(() => names(page)).toContain('page_view');
const back = async (page, identity, count) => {
    await page.goto(primary + '/away.html');
    await expect(page.getByRole('heading', { name: 'Destination' })).toBeVisible();
    await page.goBack({ waitUntil: 'commit' });
    await expect.poll(() => page.evaluate(() => [window.identity, window.restores])).toEqual([identity, count]);
};
const threshold = async (page, offset = 0) => page.evaluate((offset) => {
    const { scrollHeight, clientHeight } = document.scrollingElement;
    scrollTo(0, Math.ceil(scrollHeight * 0.9) - clientHeight + offset);
}, offset);

function hold() {
    let release;
    const value = new Promise((resolve) => { release = resolve; });
    return { value, release };
}

test('standalone staged frame and controller import have no vendor effects', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL);
    await page.goto(primary + framePath);
    await expect(page.locator('meta[name="referrer"]')).toHaveCount(1);
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
    expect(await page.evaluate(() => [window.dataLayer.length, typeof window.gtag])).toEqual([0, 'function']);
    await page.goto(primary + '/game.html');
    await start(page, { controller: false });
    expect(await page.evaluate((key) => [typeof window.AllPlaysAnalytics, localStorage.getItem(key)], rev)).toEqual(['undefined', null]);
    expect(traffic.vendor).toEqual([]);
});

for (const pagesFrame of [false, true]) {
    test(`analytics frame blocks sampled SDK diagnostics (Pages only=${pagesFrame})`, async ({ page, context, baseURL }) => {
        // Exercise the checked-in Hosting header and the staged Pages meta independently.
        const traffic = await fixture(context, baseURL, {
            product: true, pagesFrame,
            frameResponse: pagesFrame ? undefined : () => readFile(new URL('../../js/analytics-frame.html', import.meta.url)),
        });
        await page.goto(primary + '/about.html');
        await ready(page);
        const analytics = page.frame({ url: primary + framePath });
        const result = await analytics.evaluate(async () => {
            const vendor = 'https://www.googletagmanager.com';
            const image = new Promise(resolve => {
                const pixel = new Image();
                pixel.onload = pixel.onerror = resolve;
                pixel.src = vendor + '/td';
            });
            // Exercise both diagnostic transports without depending on vendor sampling.
            await Promise.all([image, fetch(vendor + '/a', {
                method: 'POST', keepalive: true, mode: 'no-cors', body: 'synthetic'
            }).catch(() => {})]);
            return (await fetch('https://www.google-analytics.com/g/collect?en=synthetic',
                { mode: 'cors' })).status;
        });
        expect(result).toBe(204);
        expect(traffic.vendor).toEqual([sdkUrl]);
        expect(traffic.collects).toHaveLength(1);
    });
}

for (const [origin, path, order] of [
    [primary, '/game.html?utm_source=newsletter&teamId=synthetic', 'direct'],
    ['https://www.allplays.ai', '/beta/track-basketball-mock.html', 'fallback']
]) {
    test(`compatible ${order} singleton produces one explicit view on ${path}`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL);
        await page.goto(origin + path);
        await start(page, { order, duplicate: true });
        await ready(page);
        await expect(frame(page)).toHaveCount(1);
        await expect(frame(page)).toHaveAttribute('referrerpolicy', 'no-referrer');
        const list = await commands(page);
        expect(list.map(([type]) => type)).toEqual(['js', 'config', 'event']);
        expect(list[1]).toEqual(['config', property, {
            send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
            page_location: origin + path.replace('&teamId=synthetic', ''), page_referrer: '',
            page_title: order === 'direct' ? 'Match Report - ALL PLAYS' : 'Track Basketball (Mock) - ALL PLAYS'
        }]);
        expect(list[2]).toEqual(['event', 'page_view', {
            page_location: list[1][2].page_location, page_referrer: '', page_title: list[1][2].page_title, send_to: property
        }]);
        expect(traffic.vendor).toEqual([sdkUrl]);
        const scripts = traffic.assets.filter(({ path }) => path === '/js/telemetry.js');
        expect(scripts.map(({ query }) => query)).toEqual(['?v=9']);
        expect(scripts[0].type).toMatch(/javascript/);
        expect(scripts[0].body).toEqual(await readFile('js/telemetry.js'));
        expect(await page.evaluate(() => window.firstApi === window.AllPlaysTelemetry)).toBe(true);
    });
}

for (const [label, options, startOptions, path = primary + '/game.html'] of [
    ['webdriver', { webdriver: true }],
    ['preview', {}, {}, 'https://preview.example.test/game.html'],
    ['lookalike', {}, {}, 'https://allplays.ai.evil.example.test/game.html'],
    ['non-HTTPS', {}, {}, 'http://allplays.ai/game.html'],
    ['wrong port', {}, {}, 'https://allplays.ai:444/game.html'],
    ['initial exclusion', {}, {}, primary + '/game.html?telemetry=1&telemetry=0'],
    ['current exclusion', {}, { after: 'navigation' }],
    ['config disabled', { state: { config: { __ALLPLAYS_CONFIG__: { enabled: false } } } }],
    ['telemetry disabled', { state: { config: { __ALLPLAYS_CONFIG__: { telemetryEnabled: false } } } }],
    ['global disabled', { state: { config: { ALLPLAYS_TELEMETRY_ENABLED: false } } }],
    ['opted out', { state: { preference: '1' } }, {}, primary + '/game.html?telemetry=1'],
    ['malformed preference', { state: { preference: 'yes' } }, {}, primary + '/game.html?telemetry=1'],
    ['unreadable storage', { state: { fault: { method: 'getItem', keys: [rev] } } }],
    ['availability failure', { state: { fault: { method: 'setItem', keys: ['__allplays_storage_test__', '__allplays_analytics_storage_test__'] } } }],
    ['stale singleton', {}, { order: 'stale' }],
    ['missing singleton', {}, { order: 'missing' }],
    ['replaced API', {}, { after: 'replace' }],
    ['accessor', {}, { after: 'accessor' }],
    ['nonwritable', {}, { after: 'nonwritable' }],
    ['prior opt-out then opt-in', {}, { after: 'stop' }]
]) {
    test(`staged entry respects ${label}`, async ({ page, context, baseURL }) => {
        const gate = hold();
        const traffic = await fixture(context, baseURL, { product: true, ...options });
        if (startOptions?.order) {
            await page.route('**/js/telemetry.js?v=9', route => route.fulfill({
                contentType: 'application/javascript',
                body: startOptions.order === 'missing' ? '' : 'window.AllPlaysTelemetry = {}; window.__allplaysTelemetry = { started: true };'
            }));
        }
        if (startOptions?.after) {
            await page.route('**/js/analytics-entry.js?v=1', async route => {
                await gate.value;
                await route.fallback();
            });
        }
        await page.goto(path.replace('game.html', 'about.html'), { waitUntil: 'domcontentloaded' });
        if (startOptions?.after) {
            await start(page, { ...startOptions, controller: false });
            gate.release();
        }
        await page.waitForLoadState('load');
        await page.evaluate(() => import('/js/analytics-entry.js?v=1'));
        expect(traffic.assets.some(asset => asset.path === framePath)).toBe(false);
        await expect(frame(page)).toHaveCount(0);
        expect(traffic.vendor).toEqual([]);
    });

    test(`no Analytics resource when ${label}`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL, options);
        await page.goto(path);
        await start(page, startOptions);
        await expect(frame(page)).toHaveCount(0);
        expect(traffic.vendor).toEqual([]);
        await page.getByRole('button', { name: 'Ready' }).click();
        await expect(page.getByRole('button', { name: 'Clicked' })).toBeVisible();
    });
}

test('nested documents cannot initialize Analytics', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL);
    await page.goto(primary + '/nested.html');
    await page.frameLocator('iframe').getByRole('button', { name: 'Ready' }).waitFor();
    await page.frames()[1].evaluate(async () => {
        await import('/js/telemetry.js?v=9');
        (await import('/js/analytics.js')).initializeAnalytics();
    });
    expect(traffic.vendor).toEqual([]);
});

for (const frameResponse of [null, '<html><body>Fallback HTML</body></html>']) {
    test(`frame failure (${frameResponse ? 'rewrite' : 'blocked'}) is terminal`, async ({ page, context, baseURL }) => {
        let reached = false;
        const traffic = await fixture(context, baseURL, { frameResponse: () => { reached = true; return frameResponse; } });
        await page.goto(primary + '/game.html');
        await start(page);
        await expect.poll(() => reached).toBe(true);
        await expect(frame(page)).toHaveCount(0);
        expect(traffic.vendor).toEqual([]);
    });
}

test('SDK failure disposes frame without retrying', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL, { sdkResponse: () => null });
    await page.goto(primary + '/game.html');
    await start(page);
    await expect.poll(() => traffic.vendor).toEqual([sdkUrl]);
    await expect(frame(page)).toHaveCount(0);
    expect(await commands(page)).toEqual([]);
});

test('uncaught SDK initialization error stops before handoff and stays stopped on Back', async ({ page, context, baseURL }) => {
    let attempts = 0;
    const traffic = await fixture(context, baseURL, {
        sdkResponse: () => ++attempts === 1 ? 'throw Error("synthetic SDK initialization failure")' : tag
    });
    await page.goto(primary + '/game.html');
    const identity = await page.evaluate(() => window.identity);
    await start(page);
    await expect.poll(() => traffic.vendor).toEqual([sdkUrl]);
    await expect(frame(page)).toHaveCount(0);
    expect(await commands(page)).toEqual([]);
    await back(page, identity, 1);
    await page.evaluate(() => window.AllPlaysAnalytics.track('login'));
    await expect(frame(page)).toHaveCount(0);
    expect(await commands(page)).toEqual([]);
    expect(traffic.vendor).toEqual([sdkUrl]);
    await page.reload();
    await start(page);
    await ready(page);
    expect(traffic.vendor).toEqual([sdkUrl, sdkUrl]);
});

test('held SDK drains only 20 valid copies and a real crossing in observed order', async ({ page, context, baseURL }) => {
    const gate = hold();
    const traffic = await fixture(context, baseURL, { sdkResponse: () => gate.value });
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(primary + '/game.html');
    await start(page);
    await expect.poll(() => traffic.vendor).toEqual([sdkUrl]);
    await page.evaluate(() => {
        window.getterCalls = 0;
        const { track } = window.AllPlaysAnalytics;
        track('login', { get role() { window.getterCalls++; return 'coach'; } });
        track('scroll');
        track('login', { page_title: 'unsafe' });
        const details = { tracker: 'standard' };
        track('tracking_started', details);
        details.tracker = 'basketball';
        for (let i = 0; i < 22; i++) track('login');
        history.pushState({}, '', '/players/synthetic');
        document.title = 'Changed title';
    });
    await page.setViewportSize({ width: 390, height: 680 });
    await threshold(page, -1);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await threshold(page);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await threshold(page, -100);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await threshold(page);
    gate.release(tag);
    await ready(page);
    await expect.poll(() => names(page)).toEqual(['page_view', 'tracking_started', ...Array(19).fill('login'), 'scroll']);
    expect(await page.evaluate(() => window.getterCalls)).toBe(0);
    const list = await commands(page);
    expect(list.find(([, name]) => name === 'tracking_started')[2]).toMatchObject({
        tracker: 'standard', page_title: 'Match Report - ALL PLAYS', page_location: primary + '/game.html'
    });
    expect(list.at(-1)[2].percent_scrolled).toBe(90);
    await page.evaluate(() => window.AllPlaysAnalytics.track('ai_used', { ai_feature: 'answer' }));
    expect((await names(page)).at(-1)).toBe('ai_used');
});

test('terminal opt-out while the SDK is held fences delayed callbacks', async ({ page, context, baseURL }) => {
    const gate = hold();
    const traffic = await fixture(context, baseURL, { sdkResponse: () => gate.value });
    await page.goto(primary + '/game.html');
    await start(page);
    await expect.poll(() => traffic.vendor).toEqual([sdkUrl]);
    await page.evaluate(() => {
        window.AllPlaysAnalytics.track('login');
        const { optOut, optIn } = window.AllPlaysTelemetry;
        optOut();
        optIn();
    });
    await expect(frame(page)).toHaveCount(0);
    gate.release(tag);
    const identity = await page.evaluate(() => window.identity);
    await back(page, identity, 1);
    expect(await names(page)).toEqual([]);
    expect(traffic.vendor).toEqual([sdkUrl]);
    expect(traffic.collects).toEqual([]);
});

test('real Back twice preserves only pending work and allows a first crossing after restore', async ({ page, context, baseURL }) => {
    const gate = hold();
    let requests = 0;
    const traffic = await fixture(context, baseURL, { sdkResponse: () => ++requests === 1 ? gate.value : tag });
    await page.goto(primary + '/game.html');
    await start(page);
    await expect.poll(() => requests).toBe(1);
    const identity = await page.evaluate(() => {
        window.AllPlaysAnalytics.track('login');
        return window.identity;
    });
    await back(page, identity, 1);
    gate.release(tag);
    await ready(page);
    expect(await names(page)).toEqual(['page_view', 'login']);
    await back(page, identity, 2);
    await expect.poll(() => commands(page).then((list) => list.filter(([type]) => type === 'config').length)).toBe(2);
    expect(traffic.vendor).toHaveLength(3);
    await page.evaluate(() => window.AllPlaysAnalytics.track('ai_used', { ai_feature: 'answer' }));
    await threshold(page);
    await expect.poll(() => names(page)).toEqual(['page_view', 'login', 'ai_used', 'scroll']);
    expect(traffic.collects).toEqual([]);
});

test('a frozen peer stops before reattaching after an opt-out/opt-in round trip', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL);
    await page.goto(primary + '/game.html');
    await start(page);
    await ready(page);
    const identity = await page.evaluate(() => window.identity);
    await page.goto(primary + '/away.html');
    await expect(page.getByRole('heading', { name: 'Destination' })).toBeVisible();
    const peer = await context.newPage();
    await peer.goto(primary + '/game.html');
    await start(peer, { controller: false });
    await peer.evaluate(() => {
        const { optOut, optIn } = window.AllPlaysTelemetry;
        optOut();
        optIn();
    });
    await page.goBack({ waitUntil: 'commit' });
    await expect.poll(() => page.evaluate(() => [window.identity, window.restores])).toEqual([identity, 1]);
    await expect(frame(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), pref)).toBe('0');
    expect(traffic.vendor).toEqual([sdkUrl]);
    expect(traffic.collects).toEqual([]);
    await page.reload();
    await start(page);
    await ready(page);
    expect(traffic.vendor).toEqual([sdkUrl, sdkUrl]);
});

test('the recording SDK attempts teardown, but it cannot dispatch after stop', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL);
    await page.goto(primary + '/game.html');
    await start(page);
    await ready(page);
    await page.evaluate(() => window.AllPlaysTelemetry.optOut());
    expect(await page.evaluate(() => window.teardownAttempts)).toBe(1);
    await page.goto(primary + '/away.html');
    expect(traffic.collects).toEqual([]);
});

test('only tagged staged Classic entries activate the controller and frame', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL, { product: true });
    for (const [path, tagged] of [
        ['/', true], ['/index.html', true], ['/about.html', true], ['/beta/cheer/track-cheer-mobile.html', true],
        ['/beta/sub-tracker-prototype.html', true], ['/workflow-game-day.html', false], ['/family.html', false], ['/app/', false]
    ]) {
        await page.setViewportSize({ width: tagged ? 390 : 1280, height: 720 });
        const previous = traffic.vendor.length;
        const before = traffic.assets.length;
        const response = await page.goto(primary + path);
        expect(response.ok()).toBe(true);
        if (tagged) await ready(page);
        const assets = traffic.assets.slice(before);
        const expected = new Map();
        if (path !== '/app/') expected.set('/js/telemetry.js', '?v=9');
        if (tagged) {
            expected.set('/js/analytics-entry.js', '?v=1');
            expected.set('/js/analytics.js', '?v=1');
            expected.set(framePath, '');
        }
        for (const [file, query] of expected) {
            const matches = assets.filter(asset => asset.path === file);
            expect(matches.map(asset => asset.query), file).toEqual([query]);
            expect(matches[0].type).toMatch(file === framePath ? /text\/html/ : /javascript/);
            if (file === framePath) expect(matches[0].body.toString()).toContain('name="allplays-analytics-frame" content="1"');
            else expect(matches[0].body).toEqual(await readFile(file.slice(1)));
        }
        expect(assets.filter(asset => asset.path.startsWith('/js/analytics'))).toHaveLength(tagged ? 3 : 0);
        expect(traffic.vendor.length - previous).toBe(Number(tagged));
        expect((await commands(page)).filter(row => row[1] === 'page_view')).toHaveLength(Number(tagged));
        await expect(frame(page)).toHaveCount(Number(tagged));
        if (!tagged) expect(await page.evaluate(() => typeof window.AllPlaysAnalytics)).toBe('undefined');
    }
});

test('a main-load hold cannot resurrect a stopped controller', async ({ page, context, baseURL }) => {
    const gate = hold();
    const traffic = await fixture(context, baseURL, { holdLoad: gate.value });
    await page.goto(primary + '/game.html', { waitUntil: 'domcontentloaded' });
    await start(page);
    expect(await page.evaluate(() => document.readyState)).toBe('interactive');
    await page.evaluate(() => {
        const { optOut, optIn } = window.AllPlaysTelemetry;
        optOut();
        optIn();
    });
    gate.release();
    await page.waitForLoadState('load');
    await expect(frame(page)).toHaveCount(0);
    expect(traffic.vendor).toEqual([]);
});

test('seeding an absent revision invalidates a held tab with an older absence snapshot', async ({ page, context, baseURL }) => {
    const gate = hold();
    const peerGate = hold();
    const traffic = await fixture(context, baseURL, { holdLoad: (url) =>
        url.searchParams.get('hold') === 'peer' ? peerGate.value : gate.value });
    await page.goto(primary + '/game.html', { waitUntil: 'domcontentloaded' });
    await start(page);
    const peer = await context.newPage();
    await peer.goto(primary + '/game.html?hold=peer', { waitUntil: 'domcontentloaded' });
    await start(peer);
    expect(await page.evaluate((key) => localStorage.getItem(key), rev)).toBeNull();
    expect(await peer.evaluate(() => document.readyState)).toBe('interactive');
    gate.release();
    await page.waitForLoadState('load');
    await ready(page);
    const revision = await page.evaluate((key) => localStorage.getItem(key), rev);
    expect(revision).toMatch(/^[a-f0-9-]{36}$/);
    peerGate.release();
    await peer.waitForLoadState('load');
    await expect(frame(peer)).toHaveCount(0);
    expect(await peer.evaluate((key) => localStorage.getItem(key), rev)).toBe(revision);
    expect(traffic.vendor).toEqual([sdkUrl]);
});

for (const missing of ['revision', 'preference']) {
    test(`cross-tab revocation still works when the ${missing} write alone fails`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL, { state: { preference: '0' } });
        await page.goto(primary + '/game.html');
        await start(page);
        await ready(page);
        const peer = await context.newPage();
        await peer.goto(primary + '/game.html');
        await start(peer, { controller: false });
        const prior = await page.evaluate((key) => localStorage.getItem(key), rev);
        const thrown = await peer.evaluate(({ missing, rev, pref }) => {
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (this === localStorage && (missing === 'revision' ? key === rev : key === pref && value === '1')) {
                    throw Error('synthetic write fault');
                }
                return original.call(this, key, value);
            };
            const { optOut, optIn } = window.AllPlaysTelemetry;
            let thrown = false;
            try { optOut(); } catch { thrown = true; }
            optIn();
            Storage.prototype.setItem = original;
            return thrown;
        }, { missing, rev, pref });
        expect(thrown).toBe(missing === 'preference');
        await expect(frame(page)).toHaveCount(0);
        expect(await page.evaluate((key) => localStorage.getItem(key), pref)).toBe('0');
        expect((await page.evaluate((key) => localStorage.getItem(key), rev)) !== prior).toBe(missing === 'preference');
        expect(traffic.vendor).toEqual([sdkUrl]);
        expect(traffic.collects).toEqual([]);
    });
}

for (const [free, cached] of [[70, true], [87, false], [100, false], [130, false]]) {
    test(`opt-out preserves the legacy preference and queue with ${free} quota units left (cached probe: ${cached})`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL);
        await page.goto(primary + '/family.html' + (cached ? '' : '?telemetry=1'));
        await start(page, { controller: false });
        const observed = await page.evaluate(async ({ free, pref, rev }) => {
            const api = window.AllPlaysTelemetry;
            await api.flush();
            localStorage.setItem('x', 'x'.repeat(5 * 1024 * 1024 - free - 1));
            api.capture('workflow_before');
            let result;
            try { result = String(api.optOut()); } catch (error) { result = error.name; }
            const stored = localStorage.getItem(pref);
            const revision = localStorage.getItem(rev);
            localStorage.removeItem('x');
            api.optIn();
            api.capture('workflow_after');
            await api.flush();
            return { result, stored, revision, reserve: localStorage.getItem('allplays.analytics.reserve') };
        }, { free, pref, rev });
        expect(observed).toEqual({ result: 'undefined', stored: '1', revision: free < 130 ? null :
            expect.stringMatching(/^[0-9a-f-]{36}$/), reserve: null });
        expect(traffic.firstParty.flatMap(({ events }) => events.map(({ name }) => name))
            .filter((name) => name.startsWith('workflow_'))).toEqual(['workflow_after']);
    });
}

for (const [free, preference, force] of [[100, null, true], [70, '0', false], [130, null, false]]) {
    test(`opt-out reload matches no-revision control at ${free} free units`, async ({ context, baseURL }) => {
        const traffic = await fixture(context, baseURL);
        const outcomes = [];
        for (const control of [true, false]) {
            const page = await context.newPage();
            await page.goto(primary + '/family.html' + (force ? '?telemetry=1' : ''));
            await page.evaluate((preference) => {
                localStorage.clear();
                if (preference !== null) localStorage.setItem('allplays.telemetry.optOut', preference);
            }, preference);
            await start(page, { controller: false });
            const observed = await page.evaluate(async ({ free, pref, rev, control }) => {
                const api = window.AllPlaysTelemetry;
                await api.flush();
                localStorage.setItem('x', 'x'.repeat(5 * 1024 * 1024 - free - 1 - (localStorage.getItem(pref) === null ? 0 : pref.length + 1)));
                const original = Storage.prototype.setItem;
                if (control) Storage.prototype.setItem = function (key, value) {
                    if (this === localStorage && key === rev) throw Error('no revision control');
                    return original.call(this, key, value);
                };
                api.capture('workflow_before_opt_out');
                let result;
                try { result = String(api.optOut()); } catch (error) { result = error.name; }
                finally { Storage.prototype.setItem = original; }
                await api.flush();
                return { result, stored: localStorage.getItem(pref), revision: localStorage.getItem(rev) };
            }, { free, pref, rev, control });
            // Same origin and retained filler, but a fresh document without the telemetry override.
            await page.goto(primary + '/family.html');
            await start(page, { controller: false });
            expect(await page.evaluate(() => localStorage.getItem('x') !== null)).toBe(true);
            await page.evaluate(async () => {
                window.AllPlaysTelemetry.capture('workflow_after_reload');
                await window.AllPlaysTelemetry.flush();
            });
            const events = traffic.firstParty.splice(0).flatMap(({ events }) => events.map(({ name }) => name))
                .filter((name) => name.startsWith('workflow_'));
            outcomes.push({ ...observed, events });
            await page.close();
        }
        expect(outcomes[0]).toEqual({ result: 'undefined', stored: '1', events: [], revision: null });
        expect(outcomes[1]).toEqual({ ...outcomes[0],
            revision: free === 130 ? expect.stringMatching(/^[0-9a-f-]{36}$/) : null });
        expect(traffic.vendor).toEqual([]);
    });
}

for (const free of [70, 130]) {
    test(`controller seeding protects opt-out through reload with ${free} free units`, async ({ page, context, baseURL }) => {
        const gate = hold();
        const traffic = await fixture(context, baseURL, { sdkResponse: () => gate.value });
        await page.goto(primary + '/family.html');
        await start(page, { controller: false });
        await page.evaluate(async (free) => {
            await window.AllPlaysTelemetry.flush();
            localStorage.setItem('x', 'x'.repeat(5 * 1024 * 1024 - free - 1));
            (await import('/js/analytics.js')).initializeAnalytics();
        }, free);
        try {
            if (free === 130) await expect.poll(() => traffic.vendor).toEqual([sdkUrl]);
            else await expect(frame(page)).toHaveCount(0);
            const observed = await page.evaluate(async ({ pref, rev }) => {
                window.AllPlaysAnalytics.track('login');
                window.AllPlaysTelemetry.capture('workflow_before_opt_out');
                const seeded = localStorage.getItem(rev);
                const result = String(window.AllPlaysTelemetry.optOut());
                await window.AllPlaysTelemetry.flush();
                return { seeded, result, stored: localStorage.getItem(pref) };
            }, { pref, rev });
            expect(observed).toEqual({ seeded: free === 130 ? expect.stringMatching(/^[0-9a-f-]{36}$/) : null,
                result: 'undefined', stored: '1' });
            await expect(frame(page)).toHaveCount(0);
        } finally { gate.release(tag); }
        expect(await commands(page)).toEqual([]);
        await page.reload();
        await start(page);
        await page.evaluate(async () => {
            window.AllPlaysTelemetry.capture('workflow_after_reload');
            await window.AllPlaysTelemetry.flush();
        });
        expect(traffic.firstParty.flatMap(({ events }) => events.map(({ name }) => name))
            .filter((name) => name.startsWith('workflow_'))).toEqual([]);
        expect(traffic.vendor).toEqual(free === 130 ? [sdkUrl] : []);
    });
}

for (const fault of ['quota', 'getter', 'deferred-quota', 'none']) {
    test(`only successful first-party startup can authorize Analytics (${fault})`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL);
        await page.goto(primary + '/game.html');
        const result = await page.evaluate(async (fault) => {
            const deferred = fault === 'deferred-quota';
            if (deferred) Object.defineProperty(document, 'readyState', { configurable: true, value: 'loading' });
            if (fault === 'quota' || deferred) {
                sessionStorage.setItem('x', 'x'.repeat(5 * 1024 * 1024 - 45));
            } else if (fault === 'getter') {
                Object.defineProperty(window, 'sessionStorage', { get() { throw Error('session getter'); } });
            }
            let result = 'loaded';
            try { await import('/js/telemetry.js?v=9'); } catch (error) { result = error.name; }
            if (deferred) {
                delete document.readyState;
                window.addEventListener('error', (event) => { result = event.error.name; event.preventDefault(); }, { once: true });
                document.dispatchEvent(new Event('DOMContentLoaded'));
            }
            (await import('/js/analytics.js')).initializeAnalytics();
            return result;
        }, fault);
        expect(result).toBe(fault.includes('quota') ? 'QuotaExceededError' : fault === 'getter' ? 'Error' : 'loaded');
        if (fault === 'none') {
            await ready(page);
            expect(traffic.vendor).toEqual([sdkUrl]);
        } else {
            await expect(frame(page)).toHaveCount(0);
            expect(traffic.vendor).toEqual([]);
        }
    });
}

for (const when of ['before', 'after']) {
    test(`first-party probe failure ${when} attachment stops Analytics independently`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL);
        await page.goto(primary + '/game.html?telemetry=1');
        await start(page, { controller: when === 'after' });
        if (when === 'after') await ready(page);
        await page.evaluate(() => {
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (this === localStorage && key === '__allplays_storage_test__') throw Error('first-party probe only');
                return original.call(this, key, value);
            };
            window.AllPlaysTelemetry.optIn();
        });
        if (when === 'before') await page.evaluate(async () => (await import('/js/analytics.js')).initializeAnalytics());
        await expect(frame(page)).toHaveCount(0);
        expect(traffic.vendor).toEqual(when === 'after' ? [sdkUrl] : []);
    });
}

for (const source of ['startup', 'same document', 'child document', 'restore']) {
    test(`removing an observed opt-in stops the synchronous handoff (${source})`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL, source === 'startup' ? { state: { preference: '0' } } : {});
        await page.goto(primary + '/game.html');
        if (source === 'startup') {
            await page.evaluate(async (pref) => {
                await import('/js/telemetry.js?v=9');
                localStorage.removeItem(pref);
            }, pref);
        }
        await start(page);
        if (source === 'startup') {
            await expect(frame(page)).toHaveCount(0);
            expect(traffic.vendor).toEqual([]);
            return;
        }
        await ready(page);
        const result = await page.evaluate(({ source, pref, rev }) => {
            window.AllPlaysTelemetry.optIn();
            window.AllPlaysAnalytics.track('login', { role: 'coach' });
            const revision = localStorage.getItem(rev);
            const child = document.createElement('iframe');
            document.body.append(child);
            const writer = source === 'child document' ? child.contentWindow : window;
            if (source === 'restore') dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            writer.eval(`localStorage.removeItem(${JSON.stringify(pref)})`);
            if (source === 'restore') dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            window.AllPlaysAnalytics.track('login', { role: 'coach' });
            return [revision === localStorage.getItem(rev), window.commands.filter((entry) => entry[1] === 'login').length];
        }, { source, pref, rev });
        expect(result).toEqual([true, 1]);
        await expect(frame(page)).toHaveCount(0);
        expect(traffic.vendor).toEqual([sdkUrl]);
    });
}

test('an unrelated local key or session preference does not stop a fitting page, but a clear does', async ({ page, context, baseURL }) => {
    const traffic = await fixture(context, baseURL, { fit: true });
    await page.goto(primary + '/game.html');
    await start(page);
    await ready(page);
    const peer = await context.newPage();
    await peer.goto(primary + '/game.html');
    await peer.evaluate((key) => {
        localStorage.setItem('synthetic', '1');
        sessionStorage.setItem(key, '1');
    }, pref);
    await page.setViewportSize({ width: 800, height: 700 });
    const geometry = await page.evaluate(async () => {
        const { scrollHeight, clientHeight } = document.scrollingElement;
        scrollTo(0, scrollHeight);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { scrollHeight, clientHeight, scrollTop: document.scrollingElement.scrollTop };
    });
    expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight);
    expect(geometry.scrollTop).toBe(0);
    await page.evaluate(() => window.AllPlaysAnalytics.track('share_link_copied', { share_kind: 'replay' }));
    expect(await names(page)).toEqual(['page_view', 'share_link_copied']);
    await peer.evaluate(() => localStorage.clear());
    await expect(frame(page)).toHaveCount(0);
    expect(traffic.vendor).toEqual([sdkUrl]);
});

for (const fault of [false, true]) {
    test(`untagged Classic preserves first-party queue and writer parity (failed write: ${fault})`, async ({ page, context, baseURL }) => {
        const traffic = await fixture(context, baseURL);
        await page.goto(primary + '/family.html');
        await start(page, { controller: false });
        await page.evaluate(() => window.AllPlaysTelemetry.flush());
        traffic.firstParty.length = 0;
        const observation = await page.evaluate(async ({ fault, rev, pref }) => {
            const { capture, flush, optOut, optIn } = window.AllPlaysTelemetry;
            const original = Storage.prototype.setItem;
            const atWrite = [];
            Storage.prototype.setItem = function (key, value) {
                if (this === localStorage && key === pref) {
                    atWrite.push([value, localStorage.getItem(rev), window.__allplaysTelemetry.analytics.stopped]);
                    if (fault && value === '1') throw Error('synthetic original write failure');
                }
                return original.call(this, key, value);
            };
            capture('workflow_before');
            const initial = localStorage.getItem(rev);
            const results = [];
            for (let i = 0; i < 2; i++) {
                try { results.push(String(optOut())); } catch (error) { results.push(error.message); }
            }
            const afterOptOut = localStorage.getItem(pref);
            results.push(String(optIn()));
            capture('workflow_after');
            await flush();
            Storage.prototype.setItem = original;
            return { initial, results, atWrite, afterOptOut, stored: localStorage.getItem(pref) };
        }, { fault, rev, pref });
        expect(observation.initial).toBeNull();
        const optOutResult = fault ? 'synthetic original write failure' : 'undefined';
        expect(observation.results).toEqual([optOutResult, optOutResult, 'undefined']);
        expect(observation.afterOptOut).toBe(fault ? null : '1');
        expect(observation.stored).toBe('0');
        const [[, first, firstStopped], [, second, secondStopped], [, third, thirdStopped]] = observation.atWrite;
        expect(firstStopped && secondStopped && thirdStopped).toBe(true);
        expect(first).toMatch(/^[0-9a-f-]{36}$/);
        expect(second).toMatch(/^[0-9a-f-]{36}$/);
        expect(first).not.toBe(second);
        expect(second).toBe(third);
        const names = traffic.firstParty.flatMap(({ events = [] }) => events.map(({ name }) => name))
            .filter((name) => name.startsWith('workflow_'));
        expect(names).toEqual(fault ? ['workflow_before', 'workflow_after'] : ['workflow_after']);
        expect(JSON.stringify(traffic.firstParty)).not.toContain(second);
        expect(traffic.vendor).toEqual([]);
    });
}

test('opt-out while the staged frame response is held prevents SDK insertion', async ({ page, context, baseURL }) => {
    const gate = hold();
    let reached = false;
    const traffic = await fixture(context, baseURL, {
        frameResponse: () => { reached = true; return gate.value; }
    });
    await page.goto(primary + '/game.html');
    await start(page);
    await expect.poll(() => reached).toBe(true);
    await page.evaluate(() => {
        window.AllPlaysTelemetry.optOut();
        window.AllPlaysTelemetry.optIn();
    });
    await expect(frame(page)).toHaveCount(0);
    gate.release(undefined);
    await page.evaluate(() => window.AllPlaysAnalytics.track('login'));
    expect(traffic.vendor).toEqual([]);
});

test('real SDK sends a positive delayed batch but no collection after a synchronous opt-out', async ({ browser, baseURL }) => {
    test.skip(process.env.ALLPLAYS_REAL_GTAG !== '1', 'Run separately with public SDK bytes and all browser traffic intercepted');
    const response = await fetch(sdkUrl, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    expect(response.ok).toBe(true);
    const sdk = await response.text();
    expect(sdk.length).toBeGreaterThan(10000);
    const runs = [];
    for (const stop of [false, true]) {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        try {
            const traffic = await fixture(context, baseURL, { sdkResponse: () => sdk });
            const page = await context.newPage();
            await page.goto(primary + '/game.html');
            await start(page);
            const events = () => traffic.collects.flatMap(({ url, body }) => {
                const search = new URL(url).searchParams;
                const payload = body.split('\n').flatMap((row) => new URLSearchParams(row).getAll('en'));
                return payload.length ? payload : search.getAll('en');
            });
            await expect.poll(events, { timeout: 10000 }).toEqual(['page_view']);
            await page.evaluate((stop) => {
                // Scroll the real page; dispatch on this turn to keep both calls in the same SDK batch.
                scrollTo(0, document.scrollingElement.scrollHeight);
                dispatchEvent(new Event('scroll'));
                window.AllPlaysAnalytics.track('login', { role: 'coach' });
                if (stop) window.AllPlaysTelemetry.optOut();
            }, stop);
            if (stop) await expect(frame(page)).toHaveCount(0);
            if (!stop) await expect.poll(events, { timeout: 10000 }).toEqual(['page_view', 'scroll', 'login']);
            await page.waitForTimeout(2500); // Observe the same SDK timer window before navigating.
            await page.goto(primary + '/away.html');
            await expect(page.getByRole('heading', { name: 'Destination' })).toBeVisible();
            const observed = events();
            expect(observed).toEqual(stop ? ['page_view'] : ['page_view', 'scroll', 'login']);
            expect(traffic.collects.every(({ headers }) => !headers.referer)).toBe(true);
            runs.push(observed.length);
        } finally {
            await context.close();
        }
    }
    console.log('Intercepted real SDK events (eligible, revoked):', runs);
});

test('staged www accepts explicit opt-in and preserves sampled first-party milestones', async ({ context, page, baseURL }) => {
    const traffic = await fixture(context, baseURL, { product: true, state: { preference: '0' } });
    // This synthetic session falls in the first-party scroll_depth sample.
    await page.addInitScript(() => sessionStorage.setItem('allplays.telemetry.session',
        JSON.stringify({ id: 'session_14', lastSeen: Date.now() })));
    await page.goto('https://www.allplays.ai/about.html?telemetry=1');
    await ready(page);
    await page.evaluate(() => { document.body.style.minHeight = '10000px'; });
    for (const depth of [25, 50, 75, 90, 100]) {
        await page.waitForTimeout(550);
        await page.evaluate(async depth => {
            const root = document.scrollingElement;
            scrollTo({ top: (root.scrollHeight - root.clientHeight) * depth / 100, behavior: 'instant' });
            dispatchEvent(new Event('scroll'));
            await window.AllPlaysTelemetry.flush();
        }, depth);
    }
    expect(await names(page)).toEqual(['page_view', 'scroll']);
    expect(traffic.firstParty.flatMap(batch => batch.events)
        .filter(event => event.name === 'scroll_depth').map(event => event.properties.depthPercent))
        .toEqual([25, 50, 75, 90, 100]);
});

for (const phase of ['entry', 'frame', 'sdk']) {
    test(`staged ${phase} cannot resume after a peer opts out and in`, async ({ page, context, baseURL }) => {
        const gate = hold();
        const heldUrl = phase === 'entry' ? primary + '/js/analytics-entry.js?v=1'
            : phase === 'frame' ? primary + framePath : sdkUrl;
        const traffic = await fixture(context, baseURL, {
            product: true, beforeRequest: url => url === heldUrl ? gate.value : undefined
        });
        const request = page.waitForRequest(heldUrl);
        await page.goto(primary + '/about.html', { waitUntil: 'domcontentloaded' });
        await request;
        const peer = await context.newPage();
        await peer.goto(primary + '/workflow-game-day.html');
        await peer.evaluate(() => {
            window.AllPlaysTelemetry.optOut();
            window.AllPlaysTelemetry.optIn();
        });
        await expect(frame(page)).toHaveCount(0);
        gate.release();
        await page.waitForLoadState('load');
        await page.evaluate(() => window.AllPlaysAnalytics?.track('login'));
        expect(await commands(page)).toEqual([]);
        expect(traffic.vendor.length).toBeLessThanOrEqual(Number(phase === 'sdk'));
        await page.reload();
        await ready(page);
        expect(await names(page)).toEqual(['page_view']);
    });
}
