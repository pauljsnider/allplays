'use strict';

const { registerHooks } = require('node:module');
const { randomUUID } = require('node:crypto');
const { JSDOM } = require('../../node_modules/jsdom');
const { projectId, host, ports, bucketNames, canonicalUrl } = require('./athlete-profile-privacy-local.cjs');

async function withShippedAthleteSdk(run) {
  const sdk = name => import('../../js/vendor/firebase-' + name + '.js');
  const [apps, authSdk, fs, fn, media] = await Promise.all(
    ['app', 'auth', 'firestore', 'functions', 'storage'].map(sdk));
  const dom = new JSDOM('', { url: 'http://' + host });
  const globals = ['XMLHttpRequest', 'Blob'];
  const previous = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const binding = Symbol.for('allplays.athlete.test.' + randomUUID());
  let app, firestore, hook;
  try {
    for (const key of globals) {
      Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
    }
    app = apps.initializeApp({ projectId, apiKey: 'local-only', appId: 'local-only' }, randomUUID());
    const auth = authSdk.initializeAuth(app, { persistence: authSdk.inMemoryPersistence });
    authSdk.connectAuthEmulator(auth, 'http://' + host + ':' + ports.auth, { disableWarnings: true });
    firestore = fs.initializeFirestore(app, { experimentalForceLongPolling: true });
    fs.connectFirestoreEmulator(firestore, host, ports.firestore);
    const functions = fn.getFunctions(app);
    fn.connectFunctionsEmulator(functions, host, ports.functions);
    const storage = media.getStorage(app, 'gs://' + bucketNames[0]);
    media.connectStorageEmulator(storage, host, ports.storage);
    const routes = [];
    let observeUpload;
    globalThis[binding] = {
      auth, db: firestore, functions, storage,
      getDownloadURL: async ref => canonicalUrl(await media.getDownloadURL(ref)),
      async uploadBytes(ref, file, metadata) {
        if (observeUpload) {
          const existing = await media.getMetadata(ref).then(() => true, error => {
            if (error.code !== 'storage/object-not-found') throw error;
            return false;
          });
          if (existing) throw new Error('Fixture media collision');
        }
        // JSDOM XHR does not send Node File bodies as browser Blobs.
        const bytes = new Uint8Array(await file.arrayBuffer());
        const snapshot = await media.uploadBytes(ref, bytes, { contentType: file.type, ...metadata });
        if (observeUpload) await observeUpload(ref.fullPath, snapshot.metadata.generation);
        return snapshot;
      },
      httpsCallable(service, name) {
        return (...args) => { routes.push(name); return fn.httpsCallable(service, name)(...args); };
      }
    };
    const root = new URL('../../js/', 'file://' + __filename);
    const bootstrap = new URL('firebase.js', root).href, images = new URL('firebase-images.js', root).href;
    const local = bootstrap + '?' + Symbol.keyFor(binding);
    hook = registerHooks({
      resolve(specifier, context, next) {
        const result = next(specifier, context);
        if (result.url.split('?')[0] !== bootstrap) return result;
        return { url: local, shortCircuit: true };
      },
      load(url, context, next) {
        if (url === local) return { shortCircuit: true, format: 'module', source: `
          export * from "${new URL('vendor/firebase-firestore.js', root)}";
          export * from "${new URL('vendor/firebase-storage.js', root)}";
          export const {auth, db, functions, storage, httpsCallable, uploadBytes, getDownloadURL} = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(binding))})];
        ` };
        if (url.split('?')[0] === images) return { shortCircuit: true, format: 'module', source: `
          export const imageStorage = null;
          export function requireImageAuth() { throw new Error('Unexpected legacy image auth'); }
          export const ensureImageAuth = requireImageAuth;
        ` };
        return next(url, context);
      }
    });
    const legacy = await import(new URL('db.js?' + Symbol.keyFor(binding), root).href);
    const { bindAthleteSdkWriters } = await import('../../tests/support/athlete-profile-sdk-writer.js');
    const writers = bindAthleteSdkWriters({
      context: { firestore: () => firestore, storage: () => storage }, legacyWriter: legacy,
      appBindings: { getLegacyOrigin: () => 'http://127.0.0.1', buildLegacyUrl: path => path }
    });
    const call = async (name, input) => (await fn.httpsCallable(functions, name, { timeout: 60000 })(input)).data;
    const read = path => fs.getDocFromServer(fs.doc(firestore, path));
    const list = path => fs.getDocsFromServer(fs.collection(firestore, path));
    return await run({ writers, routes, read, list, call,
      async observeCallableHttp(name, payload) {
        const currentFetch = globalThis.fetch;
        const endpoint = 'http://' + host + ':' + ports.functions + '/' + projectId + '/us-central1/' + name;
        let status;
        globalThis.fetch = async (url, options) => {
          const response = await currentFetch(url, options);
          if (url === endpoint && options.method === 'POST') status = response.status;
          return response;
        };
        try {
          const outcome = await call(name, payload).then(value => ({ value }), error => ({ error }));
          return { ...outcome, status };
        } finally {
          globalThis.fetch = currentFetch;
        }
      },
      async withUploadObserver(observer, action) {
        observeUpload = observer;
        try { return await action(); } finally { observeUpload = undefined; }
      },
      signIn: (email, password) => authSdk.signInWithEmailAndPassword(auth, email, password) });
  } finally {
    try {
      try { if (firestore) await fs.terminate(firestore); }
      finally { if (app) await apps.deleteApp(app); }
    } finally {
      hook?.deregister();
      delete globalThis[binding];
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
      dom.window.close();
    }
  }
}

module.exports = { withShippedAthleteSdk };
