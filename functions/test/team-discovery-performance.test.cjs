const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

const repoIndexPath = require.resolve('../index.js');
const originalModuleLoad = Module._load;

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
}

function projectFields(doc, fields) {
  if (!doc || !Array.isArray(fields) || fields.length === 0) return clone(doc);
  const projected = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(doc, field)) {
      projected[field] = clone(doc[field]);
    }
  }
  return projected;
}

function makeFirestore(seed = {}, { onDocGet = null, onQueryGet = null } = {}) {
  const state = new Map(Object.entries(seed).map(([path, value]) => [path, clone(value)]));
  const queryLog = [];
  const docReadLog = [];

  function makeSnapshot(path, selectedFields = null) {
    const value = state.get(path);
    return {
      id: path.split('/').pop(),
      ref: { path },
      exists: value !== undefined,
      data: () => (value === undefined ? undefined : projectFields(value, selectedFields))
    };
  }

  function doc(path) {
    return {
      path,
      id: path.split('/').pop(),
      async get() {
        docReadLog.push(path);
        if (typeof onDocGet === 'function') await onDocGet(path);
        return makeSnapshot(path);
      },
      collection: (name) => collection(`${path}/${name}`)
    };
  }

  function makeQuery(path, filters = [], orders = [], selectedFields = null, limitCount = null, cursor = null) {
    return {
      path,
      where(field, operator, value) {
        return makeQuery(path, [...filters, { field, operator, value }], orders, selectedFields, limitCount, cursor);
      },
      orderBy(field, direction = 'asc') {
        return makeQuery(path, filters, [...orders, { field, direction }], selectedFields, limitCount, cursor);
      },
      select(...fields) {
        return makeQuery(path, filters, orders, fields, limitCount, cursor);
      },
      limit(count) {
        return makeQuery(path, filters, orders, selectedFields, Number(count), cursor);
      },
      startAfter(...values) {
        return makeQuery(path, filters, orders, selectedFields, limitCount, { values });
      },
      async get() {
        queryLog.push({
          path,
          filters: clone(filters),
          orders: clone(orders),
          selectedFields: selectedFields ? [...selectedFields] : null,
          limitCount
        });
        if (typeof onQueryGet === 'function') await onQueryGet(path, filters, selectedFields);
        const depth = path.split('/').length + 1;
        let snapshots = [...state.keys()]
          .filter((entryPath) => entryPath.startsWith(`${path}/`) && entryPath.split('/').length === depth)
          .map((entryPath) => ({
            entryPath,
            raw: state.get(entryPath),
            snap: makeSnapshot(entryPath, selectedFields)
          }));

        snapshots = snapshots.filter(({ raw, snap }) => filters.every(({ field, operator, value }) => {
          const actual = field === '__name__' ? snap.id : raw?.[field];
          if (operator === '==') return actual === value;
          if (operator === '>=') return String(actual ?? '') >= String(value);
          if (operator === '<=') return String(actual ?? '') <= String(value);
          if (operator === 'array-contains') return Array.isArray(actual) && actual.includes(value);
          if (operator === 'in') return Array.isArray(value) && value.includes(actual);
          throw new Error(`Unsupported query operator: ${operator}`);
        }));

        snapshots = snapshots.filter(({ raw }) => orders.every(({ field }) => (
          field === '__name__' || raw?.[field] !== undefined
        )));

        function compareToValues(entry, values) {
          for (let index = 0; index < orders.length; index += 1) {
            const { field, direction } = orders[index];
            const left = field === '__name__' ? entry.snap.id : entry.raw?.[field];
            const right = values[index];
            if (left === right) continue;
            const comparison = left < right ? -1 : 1;
            return direction === 'desc' ? -comparison : comparison;
          }
          return 0;
        }

        snapshots.sort((left, right) => {
          const rightValues = orders.map(({ field }) => (
            field === '__name__' ? right.snap.id : right.raw?.[field]
          ));
          return compareToValues(left, rightValues);
        });

        if (cursor?.values) {
          snapshots = snapshots.filter((entry) => compareToValues(entry, cursor.values) > 0);
        }

        const docs = (limitCount == null ? snapshots : snapshots.slice(0, limitCount)).map((entry) => entry.snap);
        return { docs, size: docs.length, empty: docs.length === 0 };
      }
    };
  }

  function collection(path) {
    return makeQuery(path);
  }

  return {
    _state: state,
    _queryLog: queryLog,
    _docReadLog: docReadLog,
    doc,
    collection,
    collectionGroup: (name) => makeQuery(`**/${name}`),
    runTransaction: async (callback) => callback({
      get: (ref) => ref.get(),
      create: async () => {},
      set: async () => {},
      update: async () => {},
      delete: async () => {}
    }),
    batch: () => ({
      create: () => {},
      set: () => {},
      update: () => {},
      delete: () => {},
      commit: async () => {}
    })
  };
}

class HttpsError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function makeFunctionsStub() {
  const httpsStub = {
    HttpsError,
    onCall: (handler) => handler,
    onRequest: (handler) => handler
  };
  const triggerChain = {
    https: httpsStub,
    firestore: {
      document: () => ({
        onWrite: (handler) => handler,
        onCreate: (handler) => handler,
        onUpdate: (handler) => handler,
        onDelete: (handler) => handler
      })
    },
    pubsub: {
      schedule: () => ({
        timeZone() { return this; },
        onRun: (handler) => handler
      })
    },
    user() {
      return this;
    },
    onCreate: (handler) => handler,
    onDelete: (handler) => handler
  };
  triggerChain.auth = triggerChain;
  return {
    https: httpsStub,
    firestore: triggerChain.firestore,
    pubsub: triggerChain.pubsub,
    auth: triggerChain,
    runWith: () => triggerChain,
    config: () => ({}),
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {}
    }
  };
}

function withLoadedIndex({ seed = {}, env = {}, firestoreOptions = {}, stripeStub = null, resendStub = null }, fn) {
  const loadedRequests = [];
  const firestore = makeFirestore(seed, firestoreOptions);
  const functionsStub = makeFunctionsStub();
  const adminStub = {
    apps: [{}],
    initializeApp: () => {},
    firestore: Object.assign(() => firestore, {
      FieldPath: { documentId: () => '__name__' },
      FieldValue: {
        serverTimestamp: () => ({ __op: 'serverTimestamp' }),
        increment: (amount) => ({ __op: 'increment', amount }),
        delete: () => ({ __op: 'delete' }),
        arrayUnion: (...items) => ({ __op: 'arrayUnion', items }),
        arrayRemove: (...items) => ({ __op: 'arrayRemove', items })
      },
      Timestamp: {
        now: () => ({ toMillis: () => Date.now() }),
        fromDate: (d) => ({ toMillis: () => d.getTime() }),
        fromMillis: (ms) => ({ toMillis: () => ms })
      }
    }),
    auth: () => ({
      getUser: async () => null,
      getUsers: async () => ({ users: [] }),
      getUserByEmail: async () => null,
      verifyIdToken: async () => null,
      createCustomToken: async () => 'custom-token'
    }),
    messaging: () => ({ sendEachForMulticast: async () => ({ responses: [] }) }),
    storage: () => ({ bucket: () => ({ file: () => ({}) }) })
  };

  const savedEnv = {};
  for (const key of ['FUNCTION_TARGET', 'FUNCTION_NAME', 'FUNCTIONS_CONTROL_API', 'FUNCTIONS_EMULATOR', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET']) {
    savedEnv[key] = process.env[key];
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    } else {
      delete process.env[key];
    }
  }

  delete require.cache[repoIndexPath];
  Module._load = function patchedModuleLoad(request, parent, isMain) {
    loadedRequests.push(request);
    if (request === 'firebase-admin') return adminStub;
    if (request === 'firebase-admin/firestore') return adminStub.firestore;
    if (request === 'firebase-functions') return functionsStub;
    if (request === 'firebase-functions/v1/https') return functionsStub.https;
    if (request === 'stripe') {
      if (stripeStub) return stripeStub;
      throw new Error('Unexpected eager require("stripe")');
    }
    if (request === 'resend') {
      if (resendStub) return resendStub;
      throw new Error('Unexpected eager require("resend")');
    }
    return originalModuleLoad(request, parent, isMain);
  };

  const cleanup = () => {
    Module._load = originalModuleLoad;
    delete require.cache[repoIndexPath];
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  try {
    const mod = require('../index.js');
    const result = fn({ mod, firestore, loadedRequests });
    if (result && typeof result.then === 'function') {
      return result.finally(cleanup);
    }
    cleanup();
    return result;
  } catch (error) {
    cleanup();
    throw error;
  }
}

test('full functions/index.js load defers stripe and resend SDKs until their handlers run', async () => {
  let stripeConstructed = false;
  let resendConstructed = false;
  class StripeStub {
    constructor(secretKey) {
      stripeConstructed = secretKey === 'sk_test_lazy';
      this.webhooks = {
        constructEvent: () => {
          throw new Error('bad signature');
        }
      };
    }
  }
  const resendStub = {
    Resend: class ResendStub {
      constructor(apiKey) {
        resendConstructed = apiKey === 're_test_lazy';
      }
    }
  };

  await withLoadedIndex({
    seed: {
      'teams/team-1': {
        isPublic: true,
        active: true,
        name: 'Austin Falcons',
        sport: 'Soccer',
        city: 'Austin',
        state: 'TX',
        zip: '78701',
        externalScheduleEvents: [{ summary: 'huge blob' }]
      },
      'users/owner-1': { email: 'owner@example.com' }
    },
    env: {
      STRIPE_SECRET_KEY: 'sk_test_lazy',
      STRIPE_WEBHOOK_SECRET: 'whsec_test_stripe',
      RESEND_API_KEY: 're_test_lazy',
      RESEND_WEBHOOK_SECRET: 'whsec_test'
    },
    stripeStub: StripeStub,
    resendStub
  }, async ({ mod, loadedRequests }) => {
    assert.equal(loadedRequests.includes('stripe'), false, 'stripe must not load on module import');
    assert.equal(loadedRequests.includes('resend'), false, 'resend must not load on module import');
    assert.equal(typeof mod.listPublicTeams, 'function');
    assert.equal(typeof mod.listManagedTeams, 'function');

    const pub = await mod.listPublicTeams({ pageSize: 10 }, { rawRequest: { ip: '198.51.100.10' } });
    assert.deepEqual(pub.items.map((item) => item.id), ['team-1']);
    assert.equal(loadedRequests.includes('stripe'), false);
    assert.equal(loadedRequests.includes('resend'), false);

    // Invoking Stripe webhook lazily loads Stripe
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      send() { return this; },
      json() { return this; }
    };
    await mod.stripeTeamPassWebhook({ method: 'POST', headers: { 'stripe-signature': 'sig' }, rawBody: Buffer.from('{}') }, res);
    assert.equal(loadedRequests.includes('stripe'), true);
    assert.equal(stripeConstructed, true);
    assert.equal(loadedRequests.includes('resend'), false);

    // Invoking Resend webhook lazily loads Resend
    await mod.resendEmailWebhook({ method: 'POST', headers: {}, rawBody: Buffer.from('{}') }, res);
    assert.equal(loadedRequests.includes('resend'), true);
    assert.equal(resendConstructed, true);
  });
});

test('FUNCTION_TARGET=listPublicTeams uses lightweight fast path, projects fields, and preserves pagination and rate limits', async () => {
  await withLoadedIndex({
    env: { FUNCTION_TARGET: 'listPublicTeams' },
    seed: {
      'teams/team-a': {
        isPublic: true,
        active: true,
        name: 'Austin Falcons',
        publicSearchName: 'austin falcons',
        sport: 'Soccer',
        city: 'Austin',
        publicSearchCity: 'austin',
        state: 'TX',
        publicSearchState: 'TX',
        zip: '78701',
        publicSearchZip: '78701',
        description: 'Youth soccer',
        appAccess: true,
        webAccess: true,
        adminEmails: ['secret@example.com'],
        externalScheduleEvents: Array.from({ length: 50 }, (_, i) => ({ id: i }))
      },
      'teams/team-b': {
        isPublic: true,
        active: true,
        name: 'Dallas Stars',
        publicSearchName: 'dallas stars',
        sport: 'Basketball',
        city: 'Dallas',
        publicSearchCity: 'dallas',
        state: 'TX',
        publicSearchState: 'TX',
        zip: '75201',
        publicSearchZip: '75201'
      },
      'teams/team-private': {
        isPublic: false,
        active: true,
        name: 'Hidden Team'
      }
    }
  }, async ({ mod, firestore, loadedRequests }) => {
    assert.deepEqual(Object.keys(mod), ['listPublicTeams']);
    assert.equal(loadedRequests.includes('firebase-functions/v1/https'), true);
    assert.equal(loadedRequests.includes('firebase-functions'), false);
    assert.equal(loadedRequests.includes('stripe'), false);
    assert.equal(loadedRequests.includes('resend'), false);
    assert.equal(loadedRequests.includes('./diamond-scorebook-handlers.cjs'), false);
    assert.equal(loadedRequests.includes('./account-deletion-core.cjs'), false);

    const ctx = { rawRequest: { ip: '198.51.100.20' } };
    const page1 = await mod.listPublicTeams({ pageSize: 1 }, ctx);
    assert.equal(page1.items.length, 1);
    assert.equal(page1.items[0].id, 'team-a');
    assert.equal(page1.items[0].name, 'Austin Falcons');
    assert.equal(page1.items[0].appAccess, true);
    assert.equal(Object.prototype.hasOwnProperty.call(page1.items[0], 'adminEmails'), false);
    assert.ok(page1.nextCursor);

    const browseQuery = firestore._queryLog[0];
    assert.ok(Array.isArray(browseQuery.selectedFields), 'browse query must apply .select() projection');
    assert.equal(browseQuery.selectedFields.includes('name'), true);
    assert.equal(browseQuery.selectedFields.includes('externalScheduleEvents'), false);
    assert.equal(browseQuery.selectedFields.includes('adminEmails'), false);

    const page2 = await mod.listPublicTeams({ pageSize: 1, cursor: page1.nextCursor }, ctx);
    assert.deepEqual(page2.items.map((item) => item.id), ['team-b']);
    assert.equal(page2.nextCursor, null);

    const searchPage = await mod.listPublicTeams({ searchText: 'Austin, TX', pageSize: 10 }, ctx);
    assert.deepEqual(searchPage.items.map((item) => item.id), ['team-a']);
    const searchQueries = firestore._queryLog.slice(2);
    assert.ok(searchQueries.length > 0);
    for (const q of searchQueries) {
      assert.ok(Array.isArray(q.selectedFields), 'search query must apply .select() projection');
      assert.equal(q.selectedFields.includes('publicSearchName'), true);
      assert.equal(q.selectedFields.includes('publicSearchCity'), true);
      assert.equal(q.selectedFields.includes('externalScheduleEvents'), false);
    }
  });
});

test('public browse consumes one lookahead per query and resumes after the last consumed ID', async () => {
  for (const [pageSize, extra] of [[12, 2], [24, 2], [12, 0]]) {
    const ids = Array.from({ length: pageSize + extra }, (_, i) => `team-${String(i).padStart(2, '0')}`);
    await withLoadedIndex({
      env: { FUNCTION_TARGET: 'listPublicTeams' },
      seed: {
        'teams/archived': { isPublic: true, archived: true },
        'teams/private': { isPublic: false },
        ...Object.fromEntries(ids.map((id) => [`teams/${id}`, {
          name: id, isPublic: true, ownerId: 'synthetic-owner', players: ['synthetic-player']
        }]))
      }
    }, async ({ mod, firestore }) => {
      const first = await mod.listPublicTeams({ pageSize }, {});
      assert.deepEqual(first.items.map(({ id }) => id), ids.slice(0, pageSize));
      assert.deepEqual(firestore._queryLog.map(({ limitCount }) => limitCount), [pageSize + 1, 2]);
      assert.ok(first.items.every((item) => !('ownerId' in item) && !('players' in item)));
      if (!extra) {
        assert.equal(first.nextCursor, null);
        return;
      }
      assert.ok(first.nextCursor);
      const second = await mod.listPublicTeams({ pageSize, cursor: first.nextCursor }, { auth: { uid: 'synthetic-viewer' } });
      assert.deepEqual(second.items.map(({ id }) => id), ids.slice(pageSize));
      assert.equal(second.nextCursor, null);
    });
  }
});

test('public search advances through filtered tied rows and deduplicates overlapping strategies', async () => {
  const record = { name: 'Harbor', publicSearchName: 'harbor', city: 'Harbor', publicSearchCity: 'harbor', isPublic: true };
  await withLoadedIndex({
    env: { FUNCTION_TARGET: 'listPublicTeams' },
    seed: {
      'teams/01': { ...record, archived: true },
      'teams/02': { ...record, active: false },
      'teams/03': { ...record, status: 'inactive' },
      'teams/04': { ...record, isPublic: false },
      'teams/05': { ...record, ownerId: 'synthetic-owner' }
    }
  }, async ({ mod, firestore }) => {
    const searchText = 'Harbor';
    const first = await mod.listPublicTeams({ searchText, pageSize: 12 });
    assert.deepEqual(first.items, []);
    assert.ok(first.nextCursor);
    assert.deepEqual(firestore._queryLog.map(({ limitCount }) => limitCount), [4, 4, 4, 4]);

    const next = await mod.listPublicTeams({ searchText, pageSize: 12, cursor: first.nextCursor });
    assert.deepEqual(next.items.map(({ id }) => id), ['05']);
    assert.equal('ownerId' in next.items[0], false);
    assert.equal(next.nextCursor, null);

    const browse = await mod.listPublicTeams({ pageSize: 1 });
    assert.deepEqual(browse.items.map(({ id }) => id), ['05']);
    assert.equal(browse.nextCursor, null);
  });
});

test('FUNCTION_TARGET=listManagedTeams runs user and team queries in parallel, projects dashboard fields, and preserves access checks', async () => {
  let resolveUserDoc;
  const userDocGate = new Promise((resolve) => { resolveUserDoc = resolve; });
  let teamQueryStartedBeforeUserResolved = false;
  let userResolved = false;

  await withLoadedIndex({
    env: { FUNCTION_TARGET: 'listManagedTeams' },
    seed: {
      'users/owner-1': {
        email: 'owner@example.com',
        parentTeamIds: ['team-parent']
      },
      'teams/team-owned': {
        name: 'Owned Tigers',
        sport: 'Baseball',
        ownerId: 'owner-1',
        active: true,
        isPublic: true,
        externalScheduleEvents: [{ large: true }],
        calendarSubscriptionToken: 'secret-token'
      },
      'teams/team-parent': {
        name: 'Parent Lions',
        sport: 'Soccer',
        ownerId: 'someone-else',
        active: true,
        isPublic: false
      }
    },
    firestoreOptions: {
      onDocGet: async (path) => {
        if (path === 'users/owner-1') {
          await userDocGate;
          userResolved = true;
        }
      },
      onQueryGet: async (path) => {
        if (path === 'teams' && !userResolved) {
          teamQueryStartedBeforeUserResolved = true;
          resolveUserDoc();
        }
      }
    }
  }, async ({ mod, firestore, loadedRequests }) => {
    assert.deepEqual(Object.keys(mod), ['listManagedTeams']);
    assert.equal(loadedRequests.includes('firebase-functions/v1/https'), true);
    assert.equal(loadedRequests.includes('firebase-functions'), false);
    assert.equal(loadedRequests.includes('stripe'), false);
    assert.equal(loadedRequests.includes('resend'), false);
    assert.equal(loadedRequests.includes('./diamond-scorebook-handlers.cjs'), false);

    // Unauthenticated call must fail before any Firestore read
    await assert.rejects(
      mod.listManagedTeams({ includeParentTeams: true }, {}),
      (err) => err?.code === 'unauthenticated'
    );
    assert.equal(firestore._docReadLog.length, 0);
    assert.equal(firestore._queryLog.length, 0);

    const authCtx = {
      auth: {
        uid: 'owner-1',
        token: { email: 'owner@example.com', email_verified: true }
      }
    };
    const dashboard = await mod.listManagedTeams({ includeParentTeams: true }, authCtx);
    assert.equal(teamQueryStartedBeforeUserResolved, true, 'team queries must launch in parallel with users/{uid} read');
    assert.deepEqual(dashboard.items.map((t) => t.id), ['team-owned']);
    assert.deepEqual(dashboard.parentItems.map((t) => t.id), ['team-parent']);
    assert.equal(dashboard.dashboardTeamLoadVersion, 1);
    assert.equal(dashboard.isPartial, false);

    // Dashboard queries must apply narrow field projection
    const dashboardTeamQueries = firestore._queryLog.filter((q) => q.path === 'teams');
    assert.ok(dashboardTeamQueries.length >= 1);
    for (const q of dashboardTeamQueries) {
      assert.ok(Array.isArray(q.selectedFields), 'dashboard managed-team query must apply .select() projection');
      assert.equal(q.selectedFields.includes('ownerId'), true);
      assert.equal(q.selectedFields.includes('externalScheduleEvents'), false);
    }

    // Non-dashboard recovery call must NOT strip MANAGED_TEAM_DOCUMENT_FIELDS
    firestore._queryLog.length = 0;
    const recovery = await mod.listManagedTeams({}, authCtx);
    assert.deepEqual(recovery.items.map((t) => t.id), ['team-owned']);
    assert.equal(recovery.items[0].calendarSubscriptionToken, 'secret-token');
    assert.equal(firestore._queryLog.every((q) => q.selectedFields === null), true);
  });
});

test('FUNCTION_TARGET=listManagedTeams preserves platform-admin pagination and chat metadata projection', async () => {
  await withLoadedIndex({
    env: { FUNCTION_TARGET: 'listManagedTeams' },
    seed: {
      'users/admin-1': { isAdmin: true, email: 'admin@example.com' },
      'teams/team-1': { name: 'Alpha', sport: 'Soccer', ownerId: 'admin-1', active: true },
      'teams/team-2': { name: 'Beta', sport: 'Baseball', ownerId: 'other', active: true },
      'teams/team-1/chatConversations/team': {
        type: 'team',
        updatedAt: 1700000000000,
        lastMessageAt: 1700000000000
      }
    }
  }, async ({ mod }) => {
    const adminCtx = {
      auth: { uid: 'admin-1', token: { email: 'admin@example.com', email_verified: true } }
    };
    const page1 = await mod.listManagedTeams(
      { includeAllTeams: true, dashboardTeamPageVersion: 1, pageSize: 1 },
      adminCtx
    );
    assert.deepEqual(page1.items.map((t) => t.id), ['team-1']);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextCursor, 'team-1');

    const page2 = await mod.listManagedTeams(
      { includeAllTeams: true, dashboardTeamPageVersion: 1, pageSize: 1, cursor: page1.nextCursor },
      adminCtx
    );
    assert.deepEqual(page2.items.map((t) => t.id), ['team-2']);
    assert.equal(page2.hasMore, false);
    assert.equal(page2.nextCursor, null);

    const chatResult = await mod.listManagedTeams({ includeChatMetadata: true }, adminCtx);
    assert.equal(chatResult.items[0].chatAccessVerified, true);
    assert.deepEqual(chatResult.items[0].chatConversations.map((c) => c.id), ['team']);
  });
});

test('deploy discovery (FUNCTIONS_CONTROL_API=true) and emulator bypass fast path and export all functions', () => {
  for (const env of [
    { FUNCTIONS_CONTROL_API: 'true', FUNCTION_TARGET: 'listPublicTeams' },
    { FUNCTIONS_EMULATOR: 'true', FUNCTION_TARGET: 'listManagedTeams' }
  ]) {
    withLoadedIndex({ env }, ({ mod, loadedRequests }) => {
      assert.equal(loadedRequests.includes('firebase-functions'), true);
      assert.equal(typeof mod.listPublicTeams, 'function');
      assert.equal(typeof mod.listManagedTeams, 'function');
      assert.equal(typeof mod.createStripeTeamFeeCheckout, 'function');
      assert.ok(Object.keys(mod).length > 100);
    });
  }
});
