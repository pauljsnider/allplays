import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

test('packet reader measures delivered bytes across origins and rejects a cut stream', async ({ page }) => {
    const text = JSON.stringify({ value: '球'.repeat(500) });
    const gzip = gzipSync(text);
    const modules = new Map(['utils.js', 'firebase-app-check-rest.js'].map(file =>
        ['/' + file, readFileSync('js/' + file)]));
    const client = createServer((req, res) => {
        const script = modules.get(req.url.split('?')[0]);
        res.setHeader('Content-Type', script ? 'application/javascript' : 'text/html');
        res.end(script || '<!doctype html>');
    });
    const server = createServer((req, res) => {
        const compressed = req.url !== '/identity';
        const bytes = compressed ? gzip : Buffer.from(text);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Content-Length', bytes.length);
        res.setHeader('Connection', 'close');
        if (compressed) res.setHeader('Content-Encoding', 'gzip');
        res.end(req.url === '/cut' ? bytes.subarray(0, -4) : bytes);
    });
    async function origin(server) {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        return 'http://127.0.0.1:' + server.address().port;
    }
    try {
        await page.goto(await origin(client));
        const results = await page.evaluate(async base => {
            const { readPacketCalendarResponse } = await import('/utils.js');
            const op = { check() {}, step: start => start(), signal: new AbortController().signal };
            return Promise.all(['/identity', '/gzip', '/cut'].map(async path => {
                const res = await fetch(base + path);
                const body = await readPacketCalendarResponse(res, op).catch(() => null);
                return [res.type, res.headers.get('Content-Encoding'), Number(res.headers.get('Content-Length')), body];
            }));
        }, await origin(server));
        expect(results).toEqual([
            ['cors', null, Buffer.byteLength(text), text],
            ['cors', null, gzip.length, text],
            ['cors', null, gzip.length, null]
        ]);
    } finally {
        for (const host of [client, server]) {
            host.close();
            host.closeAllConnections();
        }
    }
});
