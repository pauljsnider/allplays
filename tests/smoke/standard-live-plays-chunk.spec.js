import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';

const origin = 'http://127.0.0.1';
const mount = '/app/';
let chunks;
let entry;

test.beforeAll(async () => {
    // Compile the real hook and panel. Stub only the reader binding, not the
    // import or response, so Chromium really caches the failed module URL.
    const { build } = await import('../../apps/app/node_modules/vite/dist/node/index.js');
    const root = resolve('apps/app');
    const input = resolve(root, 'src/standard-live-plays-chunk-test.js');
    const result = await build({
        configFile: false,
        root,
        base: './',
        publicDir: false,
        logLevel: 'error',
        plugins: [{
            name: 'standard-live-plays-chunk-fixture',
            resolveId(id) {
                if (id === input) return input;
            },
            load(id) {
                if (id.endsWith('/adapters/legacyLivePlaysHost.ts')) return `
                    export function openStandardLivePlays({ scope, emit }) {
                        emit({ kind: 'evidence', scope, revision: 1, evidence: { expiresAt: Infinity } });
                        return { close() {}, reload() {} };
                    }
                `;
                if (id === input) return `
                    import { createElement as h } from 'react';
                    import { createRoot } from 'react-dom/client';
                    import { HashRouter } from 'react-router-dom';
                    import { useStandardLivePlays } from './lib/useStandardLivePlays';
                    import { setLivePlaysAppUid } from './lib/livePlaysScope';
                    import { LivePlaysPanel } from './components/LivePlaysPanel';
                    const scope = { uid: 'manager', teamId: 'team', gameId: 'game', configId: 'config' };
                    setLivePlaysAppUid(scope.uid);
                    function Tracker() {
                        const live = useStandardLivePlays();
                        return live.showing ? h(LivePlaysPanel, {
                            view: live.state?.kind === 'evidence' ?
                                { home: 0, away: 0, set: 'Set 1', serve: 'Home', plays: [] } : null,
                            unavailable: live.state?.kind === 'unavailable',
                            lost: live.lost, back: live.back, reload: live.reload
                        }) : h('button', { onClick: () => live.open(scope) }, 'Live plays');
                    }
                    createRoot(document.querySelector('#root')).render(h(HashRouter, null, h(Tracker)));
                `;
            }
        }],
        oxc: { jsx: { runtime: 'automatic' } },
        build: { write: false, rollupOptions: { input, output: { entryFileNames: 'assets/[name]-[hash].js' } } }
    });
    chunks = new Map(result.output.filter(asset => asset.type === 'chunk').map(chunk => [chunk.fileName, chunk.code]));
    entry = result.output.find(asset => asset.type === 'chunk' && asset.isEntry).fileName;
});

for (const { width, fault, failures } of [
    { width: 320, fault: 'abort', failures: 1 },
    { width: 1280, fault: 'HTTP 503', failures: 2 },
    { width: 320, fault: 'abort after timeout', failures: 1 }
]) {
    test(`Standard Live plays retries a built chunk after ${fault}`, async ({ page }) => {
        const urls = [];
        const timed = fault === 'abort after timeout';
        let release = () => {};
        const held = new Promise(resolve => { release = resolve; });
        if (timed) await page.clock.install();
        await page.setViewportSize({ width, height: 844 });
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin || !url.pathname.startsWith(mount)) return route.abort();
            const file = url.pathname.slice(mount.length);
            if (!file) return route.fulfill({ contentType: 'text/html', body: `<div id="root"></div><script type="module" src="./${entry}"></script>` });
            if (!chunks.has(file)) return route.abort();
            if (/^assets\/legacyLivePlaysHost-[^/]+\.js$/.test(file)) {
                urls.push(url.href);
                if (urls.length <= failures) {
                    if (fault === 'HTTP 503') return route.fulfill({ status: 503 });
                    if (timed) await held;
                    return route.abort();
                }
            }
            return route.fulfill({ contentType: 'text/javascript', body: chunks.get(file) });
        });
        try {
            await page.goto(`${origin}${mount}#/schedule/team/game/track`);
            const launch = page.getByRole('button', { name: 'Live plays', exact: true });
            const unavailable = page.getByText('Live situation unavailable.', { exact: true });
            const empty = page.getByText('No plays yet.', { exact: true });
            const reload = page.getByRole('button', { name: 'Reload', exact: true });
            await launch.click();
            await expect.poll(() => urls.length).toBe(1);
            if (timed) await page.clock.fastForward(10_000);
            for (let i = 0; i < failures; i++) {
                await expect(unavailable).toBeVisible();
                await reload.evaluate(button => { button.click(); button.click(); });
                release();
                await expect.poll(() => urls.length).toBe(i + 2);
            }
            await expect(empty).toBeVisible();
            expect(new Set(urls).size).toBe(failures + 1);
            expect(urls.every(url => new URL(url).pathname === new URL(urls[0]).pathname)).toBe(true);
            await page.getByRole('button', { name: 'Back to stats' }).click();
            await launch.click();
            await expect(empty).toBeVisible();
            expect(urls).toHaveLength(failures + 1);
        } finally {
            release();
        }
    });
}
