const Module = require('node:module');

// Load the exported HTTP handler with its actual origin policy and flight cache.
// Only replace the Functions runtime, unrelated services and outbound IO.
module.exports = function calendarHandler(upstream, allowedOrigins) {
    const path = require.resolve('../../index.js');
    const previous = new Map(Object.entries(require.cache));
    const load = Module._load;
    const chain = {
        HttpsError: Error,
        config: () => ({ calendar: { allowed_origins: allowedOrigins } }),
        logger: { info() {}, warn() {}, error() {} }
    };
    for (const key of ['auth', 'firestore', 'https', 'pubsub']) chain[key] = chain;
    for (const key of ['runWith', 'document', 'schedule', 'timeZone', 'user']) chain[key] = () => chain;
    for (const key of ['onCall', 'onRequest', 'onCreate', 'onUpdate', 'onDelete', 'onWrite', 'onRun']) {
        chain[key] = handler => handler;
    }
    const stubs = {
        'firebase-functions': chain,
        'firebase-admin/firestore': {},
        'firebase-admin': {
            apps: [true],
            firestore: Object.assign(() => ({ doc() {}, collection() {}, runTransaction() {} }), {
                FieldValue: { serverTimestamp() {}, delete() {}, increment() {}, arrayUnion() {} },
                FieldPath: { documentId() {} },
                Timestamp: class { static fromMillis() {} }
            }),
            auth: () => ({}), messaging: () => ({})
        },
        stripe: class {},
        './utils/security-utils': {
            normalizeTargetUrl: async url => ({ url, hostname: new URL(url).hostname, publicIps: ['203.0.113.10'] }),
            fetchWithTimeout: async url => ({ ok: true, text: () => upstream(url) })
        }
    };
    let handle;
    try {
        delete require.cache[path];
        Module._load = function (request, ...rest) {
            return Object.hasOwn(stubs, request) ? stubs[request] : load.call(this, request, ...rest);
        };
        handle = require(path).fetchCalendarIcs;
    } finally {
        Module._load = load;
        for (const key of Object.keys(require.cache)) {
            if (!previous.has(key)) delete require.cache[key];
        }
        if (previous.has(path)) require.cache[path] = previous.get(path);
    }

    return async (origin, url, { method = 'GET', headers }) => {
        const req = {
            method, ip: '203.0.113.80', headers: { ...headers, origin },
            query: Object.fromEntries(new URL(url).searchParams)
        };
        const res = {
            headers: {},
            set(key, value) { this.headers[key] = value; },
            status(code) { this.code = code; return this; },
            json(body) { this.body = body; this.set('Content-Type', 'application/json'); },
            send() {}
        };
        await handle(req, res);
        return res;
    };
};
