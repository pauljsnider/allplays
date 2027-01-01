import { test as base } from '@playwright/test';
import { configuredHeadersFor } from '../../scripts/smoke-candidate-host.mjs';

const analyticsTest = base.extend({
    channel: ['chromium', { scope: 'worker' }],
    launchOptions: [{
        ignoreDefaultArgs: ['--disable-back-forward-cache'],
        args: ['--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=<-loopback>']
    }, { scope: 'worker' }]
});
analyticsTest.use({ serviceWorkers: 'block' });

const primary = 'https://allplays.ai';
const framePath = '/js/analytics-frame.html';
const property = 'G-3J13LHWFT3';
const sdkUrl = 'https://www.googletagmanager.com/gtag/js?id=' + property;
const rev = 'allplays.analytics.revision';
const pref = 'allplays.telemetry.optOut';
const tag = `window.gtag = (...args) => parent.commands.push(args);
    addEventListener('pagehide', () => {
        parent.teardownAttempts++;
        navigator.sendBeacon('https://www.google-analytics.com/g/collect?en=teardown', 'synthetic');
    });`;

async function fixture(context, baseURL, options = {}) {
    const local = new URL(baseURL);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(local.hostname)) {
        throw Error('Analytics harness requires a local staged artifact');
    }
    const attempts = [], vendor = [], collects = [], assets = [], firstParty = [];
    const origins = new Set([primary, 'https://www.allplays.ai', 'https://preview.example.test',
        'https://allplays.ai.evil.example.test', 'http://allplays.ai', 'https://allplays.ai:444', local.origin]);
    const csp = Object.fromEntries(configuredHeadersFor(framePath));
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    await context.addInitScript(({ override, state }) => {
        if (window === window.top) {
            window.commands = [];
            window.restores = 0;
            window.ALLPLAYS_TELEMETRY_ENDPOINT = '/collections';
            addEventListener('pageshow', e => { if (e.persisted) window.restores++; });
        }
        if (override) Object.defineProperty(navigator, 'webdriver', { get: () => false });
        if (window !== window.top || !document.location.pathname.endsWith('.html') || !state) return;
        Object.assign(window, state.config);
        if (state.preference !== undefined) localStorage.setItem('allplays.telemetry.optOut', state.preference);
        if (state.fault) {
            const method = state.fault.method;
            const original = Storage.prototype[method];
            Storage.prototype[method] = function (key, ...args) {
                if (this === localStorage && state.fault.keys.includes(key)) throw Error('synthetic storage fault');
                return original.call(this, key, ...args);
            };
        }
    }, { override: options.webdriver !== true, state: options.state });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (options.beforeRequest) await options.beforeRequest(request.url());
        if (!origins.has(url.origin)) {
            attempts.push({ url: request.url(), body: request.postData() || '', headers: await request.allHeaders() });
        }
        if (url.origin === 'https://www.googletagmanager.com') {
            vendor.push(request.url());
            if (request.url() !== sdkUrl) return route.abort();
            const response = options.sdkResponse ? await options.sdkResponse() : tag;
            return response === null ? route.abort() : route.fulfill({ contentType: 'application/javascript', body: response });
        }
        if (/\/(?:g\/)?collect$/.test(url.pathname) && url.hostname.endsWith('google-analytics.com')) {
            collects.push({ url: request.url(), body: request.postData() || '', headers: await request.allHeaders() });
            return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
        }
        if (!origins.has(url.origin)) return route.abort();
        if (url.pathname === '/collections') {
            firstParty.push(JSON.parse(request.postData() || '{}'));
            return route.fulfill({ status: 204 });
        }
        if (url.pathname === '/away.html') return route.fulfill({ contentType: 'text/html', body: '<h1>Destination</h1>' });
        if (url.pathname === '/nested.html') return route.fulfill({ contentType: 'text/html', body: '<iframe src="/game.html"></iframe>' });
        if (url.pathname === '/held.png' && options.holdLoad) {
            await (typeof options.holdLoad === 'function' ? options.holdLoad(url) : options.holdLoad);
            return route.abort().catch(() => {});
        }
        if (url.pathname === framePath && options.frameResponse) {
            const response = await options.frameResponse();
            if (response !== undefined) return response === null ? route.abort() :
                route.fulfill({ contentType: 'text/html', headers: csp, body: response });
        }
        if (request.isNavigationRequest() && url.pathname !== framePath && !options.product) {
            return route.fulfill({
                contentType: 'text/html',
                body: `<!doctype html><title>Untrusted title</title><style>body{margin:0;height:${options.fit ? '100%' : '10000px'}}
                    ${options.fit ? 'header{height:60px;overflow:hidden}' : ''}</style>
                    <header></header><button onclick="this.textContent='Clicked'">Ready</button>
                    ${options.holdLoad ? '<img src="/held.png?hold=' + (url.searchParams.get('hold') === 'peer' ? 'peer' : 'first') + '" alt="">' : ''}
                    <script>
                        window.teardownAttempts = 0;
                        window.identity = Math.random();
                    </script>`
            });
        }
        if (url.pathname === '/js/telemetry.js' && url.search === '?v=old') {
            return route.fulfill({ contentType: 'application/javascript',
                body: 'window.AllPlaysTelemetry = {}; window.__allplaysTelemetry = { started: true };' });
        }
        const staged = new URL(local);
        staged.pathname = url.pathname;
        staged.search = url.search;
        const response = await fetch(staged, { redirect: 'manual' });
        if (!response.ok) return route.abort();
        const body = Buffer.from(await response.arrayBuffer());
        assets.push({ path: url.pathname, query: url.search, type: response.headers.get('content-type'), body });
        return route.fulfill({ status: 200, contentType: response.headers.get('content-type') ||
            (url.pathname.endsWith('.js') ? 'application/javascript' : 'application/octet-stream'),
            headers: url.pathname === framePath && options.pagesFrame ? {} :
                Object.fromEntries(configuredHeadersFor(url.pathname)), body });
    });
    return { attempts, vendor, collects, assets, firstParty };
}

export { analyticsTest, fixture, primary, framePath, property, sdkUrl, rev, pref, tag };
