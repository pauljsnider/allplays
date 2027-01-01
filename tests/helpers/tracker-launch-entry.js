import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium } from 'playwright';

const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

export async function startTrackerEntryBrowser({ root = process.cwd(), project, authHost, firestoreHost, functionsPort }) {
    if (project !== 'demo-game-day-candidates' || ![authHost, firestoreHost, '127.0.0.1:' + functionsPort]
        .every(host => /^(127\.0\.0\.1|localhost):\d+$/.test(host))) throw new Error('Tracker browser requires loopback demo emulators');
    const endpoints = [authHost, firestoreHost, '127.0.0.1:' + functionsPort].map(host => 'http://' + host);
    const requests = [];
    const server = createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const path = url.pathname;
        requests.push(path + url.search);
        if (path === '/blank' || path === '/app/') return res.end('Fixture navigation destination');
        if (!/^\/(?:[\w-]+\.html|(?:js|css|img)\/[\w/.\-]+)$/.test(path) || path.includes('..')) {
            res.writeHead(404).end();
            return;
        }
        try {
            let bytes = await readFile(resolve(root, '.' + path));
            if (path === '/js/firebase.js') {
                bytes = bytes.toString().replace(
                    /import \{ initializePrimaryAppCheck \}[^\n]+\nimport \{ resolvePrimaryFirebaseConfig \}[^\n]+\n\nconst firebaseConfig = [^\n]+/,
                    `import { connectAuthEmulator } from './vendor/firebase-auth.js';
import { connectFirestoreEmulator } from './vendor/firebase-firestore.js';
import { connectFunctionsEmulator } from './vendor/firebase-functions.js';
const initializePrimaryAppCheck = () => Promise.resolve();
const firebaseConfig = { projectId: ${JSON.stringify(project)}, apiKey: 'emulator-only', storageBucket: 'demo-game-day-candidates.appspot.com' };`
                ).replace('export const db = initializeFirebaseDb(app);', `
if (!auth.emulatorConfig) {
    connectAuthEmulator(auth, ${JSON.stringify(endpoints[0])}, { disableWarnings: true });
    const credential = window.trackerFixtureCredentials;
    if (credential) await signInWithEmailAndPassword(auth, credential.email, credential.password);
}
export const db = initializeFirebaseDb(app);
if (!window.trackerFixtureFirestore) {
    connectFirestoreEmulator(db, '127.0.0.1', ${Number(firestoreHost.split(':')[1])});
    window.trackerFixtureFirestore = true;
}`).replace('export const functions = getFunctions(app);', `export const functions = getFunctions(app);
if (!window.trackerFixtureFunctions) {
    connectFunctionsEmulator(functions, '127.0.0.1', ${Number(functionsPort)});
    window.trackerFixtureFunctions = true;
}`);
            } else if (path === '/js/vendor/firebase-firestore.js' && !url.searchParams.has('fixture-sdk')) {
                bytes = `
export * from './firebase-firestore.js?fixture-sdk';
import * as sdk from './firebase-firestore.js?fixture-sdk';
const forward = (name) => async (ref) => {
    const result = await sdk[name](ref);
    const path = ref.path ?? ref._query?.path?.canonicalString?.();
    window.trackerFixtureReads ??= [];
    window.trackerFixtureReads.push({ name, path });
    return window.trackerFixtureRead ? window.trackerFixtureRead(name, path, result) : result;
};
export const getDoc = async ref => {
    const result = await sdk.getDoc(ref);
    return window.trackerFixtureRead ? window.trackerFixtureRead('getDoc', ref.path, result) : result;
};
export const getDocsFromServer = forward('getDocsFromServer');
export const getCountFromServer = forward('getCountFromServer');
export const getDocFromServer = forward('getDocFromServer');
export const runTransaction = (db, update, options) => {
    const run = () => sdk.runTransaction(db, tx => update({
        get: async ref => {
            const result = await tx.get(ref);
            return window.trackerFixtureRead ? window.trackerFixtureRead('transactionGet', ref.path, result) : result;
        },
        update: (...args) => tx.update(...args),
        set: (...args) => tx.set(...args),
        delete: (...args) => tx.delete(...args)
    }), options);
    return window.trackerFixtureTransaction ? window.trackerFixtureTransaction(run) : run();
};`;
            } else if (path === '/js/firebase-images.js') {
                bytes = 'export const imageStorage = null; export const ensureImageAuth = async () => {}; export const requireImageAuth = ensureImageAuth;';
            } else if (path.endsWith('.html')) {
                // Keep the staged document and policy; extend connect-src for the isolated test service origins only.
                bytes = bytes.toString().replace('connect-src ', 'connect-src ' + endpoints.join(' ') + ' ');
            }
            res.writeHead(200, { 'content-type': mime[extname(path)] || 'application/octet-stream' }).end(bytes);
        } catch {
            res.writeHead(404).end();
        }
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    let browser;
    try { browser = await chromium.launch({ args: ['--enable-features=BackForwardCache'], ignoreDefaultArgs: ['--disable-back-forward-cache'] }); }
    catch (error) { server.close(); throw error; }
    return {
        origin, requests,
        async open({ width = 390, credentials = null, init } = {}) {
            const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
            await context.route('**/*', route => {
                const url = new URL(route.request().url());
                return [origin, ...endpoints].includes(url.origin) ? route.continue() : route.abort();
            });
            await context.addInitScript(value => { window.trackerFixtureCredentials = value; }, credentials);
            if (init) await context.addInitScript(init);
            const page = await context.newPage();
            return { page, close: () => context.close() };
        },
        async close() {
            try { await browser.close(); }
            finally { await new Promise(resolve => server.close(resolve)); }
        }
    };
}
