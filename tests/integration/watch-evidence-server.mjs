// Serve the fixture and emulator streams on one loopback origin. Keep Listen
// and Write streaming; buffering proxied responses stalls SDK acknowledgements.
import { createReadStream, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream';
import { resolve, sep } from 'node:path';

const host = '127.0.0.1';
const address = process.env.FIRESTORE_EMULATOR_HOST ?? '';
const port = Number(/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(address)?.[1]);
if (!port || port > 65535 || process.env.GCLOUD_PROJECT !== 'demo-allplays-watch-evidence') {
    throw new Error('Expected the loopback Watch evidence emulator');
}
const root = resolve(import.meta.dirname, '../..');
createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1:4179');
    if (/^\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel$/.test(url.pathname)) {
        const upstream = request({ host, port, path: req.url, method: req.method,
            headers: { ...req.headers, host: address } }, response => {
            res.writeHead(response.statusCode, response.headers);
            pipeline(response, res, () => {});
        });
        upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
        res.on('close', () => upstream.destroy());
        req.pipe(upstream);
        return;
    }
    if (url.pathname === '/' || url.pathname === '/harness') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!doctype html>');
        return;
    }
    const file = resolve(root, '.' + url.pathname);
    if (!file.startsWith(resolve(root, 'js') + sep) || !file.endsWith('.js') ||
        !statSync(file, { throwIfNoEntry: false })?.isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    pipeline(createReadStream(file), res, () => {});
}).listen(4179, host);
