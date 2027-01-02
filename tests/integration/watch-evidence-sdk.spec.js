import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDocFromServer, runTransaction, Timestamp, writeBatch } from 'firebase/firestore';

const projectId = 'demo-allplays-watch-evidence';
const origin = 'http://127.0.0.1:4179';
const port = key => Number(/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(process.env[key])?.[1]);
const firestore = port('FIRESTORE_EMULATOR_HOST');
const auth = port('FIREBASE_AUTH_EMULATOR_HOST');
const hub = port('FIREBASE_EMULATOR_HUB');
let env;

test.beforeAll(async () => {
    expect(process.env.GCLOUD_PROJECT).toBe(projectId);
    expect(JSON.parse(process.env.FIREBASE_CONFIG).projectId).toBe(projectId);
    for (const value of [firestore, auth, hub]) expect(value).toBeGreaterThan(0);
    const listing = await (await fetch(`http://127.0.0.1:${hub}/emulators`)).json();
    expect(listing.firestore).toMatchObject({ host: '127.0.0.1', port: firestore });
    expect(listing.auth).toMatchObject({ host: '127.0.0.1', port: auth });
    env = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: firestore } });
});
test.afterAll(async () => { await env?.cleanup(); });

const fixtures = test.extend({
    fixture: async ({}, use) => {
        const team = 'watch-' + randomUUID();
        const owner = team + '-owner';
        const game = 'fixture';
        const path = `teams/${team}/games/${game}`;
        const events = path + '/liveEvents';
        const entries = [];
        const admin = async fn => {
            let result;
            await env.withSecurityRulesDisabled(async context => { result = await fn(context.firestore()); });
            return result;
        };
        const seed = async (records) => {
            await admin(db => runTransaction(db, async tx => {
                const refs = records.map(([key]) => doc(db, key));
                const prior = await Promise.all(refs.map(ref => tx.get(ref)));
                expect(prior.every(snapshot => !snapshot.exists())).toBe(true);
                records.forEach(([, data], i) => tx.set(refs[i], data));
            }));
            entries.push(...records.map(([key]) => key));
        };
        const event = (id, nanos, data = {}) => [events + '/' + id, {
            createdAt: new Timestamp(123, nanos), type: 'stat', score: 0, running: false, ...data
        }];
        await seed([
            [`teams/${team}`, { ownerId: owner, isPublic: true, active: true }],
            [path, { type: 'game', status: 'live', id: 'payload-game' }],
            [path + '-private', { type: 'game', status: 'live', visibility: 'private' }],
            event('a', 1000, { id: 'alias', timestamp: 999999 }),
            event('b', 2000, { id: 'alias' }),
            event('actual', 0),
            [events + '/legacy', { timestamp: 123000 }]
        ]);
        try { await use({ team, owner, game, path, events, seed, event, admin }); }
        finally {
            await admin(async db => {
                for (let offset = 0; offset < entries.length; offset += 300) {
                    const batch = writeBatch(db);
                    for (const key of entries.slice(offset, offset + 300)) batch.delete(doc(db, key));
                    await batch.commit();
                }
            });
        }
    }
});

async function boot(page, fixture, uid = null) {
    page.on('console', msg => { if (msg.type() === 'error' || msg.type() === 'warning') console.error(msg.text()); });
    await page.context().routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/js/firebase-images.js') return route.fulfill({
            contentType: 'text/javascript',
            body: 'export const imageStorage = null, ensureImageAuth = () => {}, requireImageAuth = () => {};'
        });
        if (url.pathname !== '/js/firebase.js') return route.continue();
        return route.fulfill({ contentType: 'text/javascript', body: `
            import { initializeApp, deleteApp } from '/js/vendor/firebase-app.js';
            import * as sdk from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-storage.js';
            const app = initializeApp({ projectId: ${JSON.stringify(projectId)}, apiKey: 'demo-only', appId: 'demo-only' });
            export const db = sdk.initializeFirestore(app, { localCache: sdk.memoryLocalCache(), experimentalForceLongPolling: true });
            sdk.connectFirestoreEmulator(db, '127.0.0.1', 4179,
                ${JSON.stringify(uid ? { mockUserToken: { sub: uid, email_verified: false } } : {})});
            export const auth = { currentUser: ${JSON.stringify(uid ? { uid } : null)} }, storage = null, functions = {};
            const state = window.transport = { calls: [], listeners: 0, hold: null, finish: null };
            const capture = async (kind, ref, op) => {
                state.calls.push([kind, ref.path ?? ref._query.path.canonicalString()]);
                const gate = state.hold === kind;
                if (gate) state.hold = null;
                const result = await op(ref);
                if (gate) await new Promise((resolve, reject) => { state.finish = { resolve, reject, result }; });
                return result;
            };
            export const getDocs = ref => capture('list', ref, sdk.getDocs);
            export const getDoc = ref => capture('get', ref, sdk.getDoc);
            export const onSnapshot = (...args) => {
                const stop = sdk.onSnapshot(...args);
                state.listeners++;
                return () => { state.listeners--; stop(); };
            };
            export const httpsCallable = () => async data => {
                state.calls.push(['projection', data.gameId]);
                if (state.hold === 'projection') {
                    state.hold = null;
                    return new Promise((resolve, reject) => { state.finish = { resolve, reject }; });
                }
                return { data: { item: { id: data.gameId, liveResetAt: '2026-10-01T12:00:00Z' } } };
            };
            window.endSdk = async () => { await sdk.terminate(db); await deleteApp(app); };
        ` });
    });
    await page.goto(origin + '/harness');
    await page.evaluate(async ({ team, game, path, events }) => {
        const db = await import('/js/db.js?v=4433256');
        const history = await import('/js/live-game-overlay-history.js?v=8');
        const { createOverlayFeedController } = await import('/js/live-game-overlay-feed.js?v=5');
        const sdk = await import('/js/firebase.js?v=4433200');
        const { Timestamp, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteDoc } =
            await import('/js/vendor/firebase-firestore.js');
        const state = window.h = {
            team, game, path, events, db, sdk, Timestamp, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteDoc,
            trace: [], errors: [], retained: new Map(), history, timers: new Map(), nextTimer: 0, cleanup: []
        };
        state.consume = batch => {
            state.trace.push(['evidence', batch]);
            if (batch.source === 'invalidated') state.retained.clear();
            for (const row of batch.rows ?? []) {
                if (!row.confirmed) continue;
                if (row.exists) state.retained.set(row.id, {
                    id: row.id, path: row.path, version: batch.revision,
                    ordered: batch.source === 'window' || batch.source === 'scan'
                });
                else state.retained.delete(row.id);
            }
        };
        state.make = ({ readOnlyEvidence = true, target = game } = {}) => {
            const targetPath = `teams/${team}/games/${target}/liveEvents`;
            const controller = createOverlayFeedController({
                evidence: { teamId: team, gameId: target, path: targetPath, readOnlyEvidence,
                    onEvidence: state.consume, retained: () => state.retained.values() },
                subscribeEvents: (next, error, options) => db.subscribeLiveEvents(team, target, next, error, options),
                loadHistory: (cancelled, evidence) => history.getOverlayLiveEventHistory(team, target, cancelled, evidence),
                readEvents: (ids, cancelled, evidence) => history.readOverlayLiveEvents(team, target, ids, cancelled, evidence),
                subscribeChat: () => () => {},
                onEvents: rows => state.trace.push(['plays', rows.map(row => row.id)]),
                onError: (kind, error) => state.errors.push([kind, error.code || error.message]),
                onReady: kind => state.trace.push(['ready', kind]),
                onInvalidate: () => state.retained.clear(),
                schedule: fn => { state.timers.set(++state.nextTimer, fn); return state.nextTimer; },
                unschedule: id => state.timers.delete(id)
            });
            state.cleanup.push(controller.stop);
            return controller;
        };
    }, { team: fixture.team, game: fixture.game, path: fixture.path, events: fixture.events });
}
async function finish(page) {
    await page.evaluate(async () => {
        for (const stop of h.cleanup) stop();
        await window.endSdk();
    });
}
const evidences = (page, source) => page.evaluate(source =>
    h.trace.filter(([kind, batch]) => kind === 'evidence' && batch.source === source).map(([, batch]) => batch), source);

fixtures('read-only real SDK separates IDs and retires only unchanged ordered membership', async ({ page, fixture }) => {
    await boot(page, fixture);
    try {
        await page.evaluate(() => {
            h.feed = h.make();
            h.feed.start();
        });
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.rows.some(r => r.id === 'a' && r.confirmed))).toBe(true);
        const [window] = (await evidences(page, 'window')).filter(b => b.rows.some(r => r.id === 'a' && r.confirmed));
        expect(window).toMatchObject({ teamId: fixture.team, gameId: fixture.game, path: fixture.events, rows: [
            { id: 'b', data: { id: 'alias', score: 0, running: false }, stamp: { seconds: 123, nanoseconds: 2000 } },
            { id: 'a', data: { id: 'alias', timestamp: 999999 }, stamp: { seconds: 123, nanoseconds: 1000 } },
            { id: 'actual' }
        ] });
        expect(await page.evaluate(() => h.trace.find(([kind]) => kind === 'plays')[1])).toEqual(['actual', 'alias']);
        await expect.poll(async () => (await evidences(page, 'scan')).some(b => b.completeOrderedMembership)).toBe(true);
        const checked = await page.evaluate(async () => {
            const points = [];
            await h.history.readOverlayLiveEvents(h.team, h.game, ['legacy', 'alias'], undefined, {
                readOnlyEvidence: true, onEvidence: batch => points.push(...batch.rows)
            });
            const legacy = points[0];
            h.retained.set('legacy', { id: legacy.id, path: legacy.path, version: -1, ordered: false });
            return points;
        });
        expect(checked).toMatchObject([
            { id: 'legacy', exists: true, stamp: null, confirmed: true },
            { id: 'alias', exists: false, confirmed: true }
        ]);
        // Delete directly as the fixture owner, not through the viewer SDK.
        await fixture.admin(db => deleteDoc(doc(db, fixture.events + '/a')));
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.departedIds?.includes('a'))).toBe(true);
        await page.evaluate(() => h.feed.refresh());
        expect((await evidences(page, 'scan')).at(-1).rows).toContainEqual(expect.objectContaining({
            id: 'a', path: fixture.events + '/a', exists: false, expectedVersion: expect.any(Number)
        }));
        expect(await page.evaluate(() => [...h.retained.keys()])).toContain('legacy');
        await page.evaluate(() => h.feed.stop());
        expect(await page.evaluate(() => [transport.listeners, h.timers.size, h.errors])).toEqual([0, 0, []]);
    } finally { await finish(page); }
});

fixtures('writable SDK pending acknowledgement is evidence-only and cannot authorize absence', async ({ page, fixture }) => {
    await boot(page, fixture, fixture.owner);
    try {
        await page.evaluate(() => {
            h.cleanup.push(h.db.subscribeLiveEvents(h.team, h.game, rows => h.trace.push(['plays', rows.map(r => r.id)]),
                error => h.errors.push(error.code), { onEvidence: h.consume }));
        });
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.rows.some(r => r.id === 'a' && r.confirmed))).toBe(true);
        await page.evaluate(async () => {
            await h.sdk.disableNetwork(h.sdk.db);
            h.pending = h.setDoc(h.sdk.doc(h.sdk.db, h.events, 'pending'), {
                createdAt: new h.Timestamp(124, 1000), type: 'stat'
            });
            h.pending.catch(() => {});
        });
        await expect.poll(async () => (await evidences(page, 'window')).at(-1).rows.find(r => r.id === 'pending')).toMatchObject({
            exists: true, hasPendingWrites: true, confirmed: false
        });
        const plays = await page.evaluate(() => h.trace.filter(([kind]) => kind === 'plays').length);
        await page.evaluate(async () => { await h.sdk.enableNetwork(h.sdk.db); await h.pending; });
        await expect.poll(async () => (await evidences(page, 'window')).at(-1).rows.find(r => r.id === 'pending')).toMatchObject({
            fromCache: false, hasPendingWrites: false, confirmed: true
        });
        expect(await page.evaluate(() => h.trace.filter(([kind]) => kind === 'plays').length)).toBe(plays);
        const observed = await fixture.admin(db => getDocFromServer(doc(db, fixture.events + '/pending')));
        expect(observed.data().type).toBe('stat');
        const negatives = await page.evaluate(async () => {
            const batches = [];
            const options = { onEvidence: batch => batches.push(batch) };
            await h.history.getOverlayLiveEventHistory(h.team, h.game, undefined, options);
            await h.history.readOverlayLiveEvents(h.team, h.game, ['missing'], undefined, options);
            return batches;
        });
        expect(negatives[0]).toMatchObject({ completeOrderedMembership: false });
        expect(negatives[1].rows[0]).toMatchObject({ exists: false, confirmed: false });
    } finally {
        await page.evaluate(async () => { await h.sdk.enableNetwork(h.sdk.db); await h.pending?.catch(() => {}); });
        await finish(page);
        await fixture.admin(db => deleteDoc(doc(db, fixture.events + '/pending')));
    }
});

fixtures('real SDK refusals persist and raw permission denial continues to projection', async ({ page, fixture }) => {
    await boot(page, fixture);
    try {
        const result = await page.evaluate(async () => {
            const evidence = [];
            const value = await h.db.getGame(h.team, h.game, { onEvidence: batch => evidence.push(batch), readOnlyEvidence: true });
            const attempt = async operation => {
                try { await operation(); return 'allowed'; } catch (error) { return error.code; }
            };
            const list = (path, n) => h.getDocsFromServer(h.sdk.query(h.sdk.collection(h.sdk.db, path),
                h.sdk.orderBy('createdAt'), h.sdk.limit(n)));
            return {
                evidence, value,
                rights: await Promise.all([
                    list(h.events, 20), list(h.events, 21), list(h.path + '-private/liveEvents', 20),
                    h.getDocFromServer(h.sdk.doc(h.sdk.db, h.events, 'a')),
                    h.getDocFromServer(h.sdk.doc(h.sdk.db, h.path + '-private/liveEvents', 'a')),
                    h.setDoc(h.sdk.doc(h.sdk.db, h.events, 'forbidden'), { createdAt: 100 }),
                    h.updateDoc(h.sdk.doc(h.sdk.db, h.events, 'a'), { score: 5 }),
                    h.deleteDoc(h.sdk.doc(h.sdk.db, h.events, 'b'))
                ].map(promise => attempt(() => promise)))
            };
        });
        expect(result.evidence).toMatchObject([
            { source: 'raw', state: 'permission-transition' },
            { source: 'projection', state: 'projected', data: { liveResetAt: new Date('2026-10-01T12:00:00Z') } }
        ]);
        expect(result.evidence[1]).not.toHaveProperty('confirmed');
        expect(result.value.id).toBe(fixture.game);
        expect(result.rights).toEqual(['allowed', 'permission-denied', 'permission-denied', 'allowed',
            'permission-denied', 'permission-denied', 'permission-denied', 'permission-denied']);
        await page.evaluate(() => {
            h.bad = h.make({ target: h.game + '-private' });
            h.bad.start();
        });
        await expect.poll(() => page.evaluate(() => h.errors)).toContainEqual(['events', 'permission-denied']);
        await page.evaluate(() => { h.bad.stop(); h.feed = h.make(); h.feed.start(); });
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.rows.some(r => r.confirmed))).toBe(true);
        await page.evaluate(() => h.feed.stop());
        expect(await page.evaluate(() => [transport.listeners, h.timers.size])).toEqual([0, 0]);
    } finally { await finish(page); }
});

fixtures('real eviction point checks fence held results, ignore aliases, and deliver exact misses before Plays', async ({ page, fixture }) => {
    const newest = Array.from({ length: 17 }, (_, i) => fixture.event('new-' + i, (i + 3) * 1000));
    await fixture.seed(newest);
    await boot(page, fixture);
    try {
        await page.evaluate(() => { h.feed = h.make(); h.feed.start(); });
        await expect.poll(async () => (await evidences(page, 'scan')).some(b => b.completeOrderedMembership)).toBe(true);
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.rows.length === 20 && b.rows[0].confirmed)).toBe(true);
        await page.evaluate(() => { transport.hold = 'get'; });
        await fixture.admin(db => deleteDoc(doc(db, fixture.events + '/actual')));
        await expect.poll(() => page.evaluate(() => transport.finish?.result?.exists())).toBe(false);
        const expected = await page.evaluate(() => h.retained.get('actual').version);
        await page.evaluate(() => transport.finish.resolve());
        await expect.poll(async () => (await evidences(page, 'point')).flatMap(batch => batch.rows)).toContainEqual(
            expect.objectContaining({ id: 'actual', exists: false, expectedVersion: expected }));
        expect(await page.evaluate(() => {
            const index = h.trace.findIndex(([kind, batch]) => kind === 'evidence' && batch.source === 'point');
            return h.trace[index + 1][0];
        })).toBe('plays');
        // The two colliding documents have only one ordinary Plays ID. Removing
        // both from the window dispatches the alias, not either physical ID.
        await page.evaluate(() => { transport.hold = 'get'; });
        await fixture.admin(async db => {
            const changes = writeBatch(db);
            changes.delete(doc(db, fixture.events + '/a'));
            changes.delete(doc(db, fixture.events + '/b'));
            await changes.commit();
        });
        await expect.poll(() => page.evaluate(() => transport.finish?.result?.id)).toBe('alias');
        expect(await page.evaluate(() => transport.finish.result.exists())).toBe(false);
        await page.evaluate(() => transport.finish.resolve());
        await expect.poll(() => page.evaluate(() => h.trace.filter(([kind, name]) => kind === 'ready' && name === 'verification').length)).toBeGreaterThan(2);
        expect((await evidences(page, 'point')).flatMap(batch => batch.rows).map(row => row.id)).toEqual(['actual']);
        expect(await page.evaluate(() => [...h.retained.keys()])).toEqual(expect.arrayContaining(['a', 'b']));
    } finally { await finish(page); }
});

fixtures('held SDK scan cannot overwrite newer delivery or block immediate replacement work', async ({ page, fixture }) => {
    await boot(page, fixture);
    try {
        await page.evaluate(() => { transport.hold = 'list'; h.feed = h.make(); h.feed.authChanged('first'); });
        await expect.poll(() => page.evaluate(() => !!transport.finish)).toBe(true);
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.rows.find(r => r.id === 'b' && r.confirmed))).toBe(true);
        await fixture.admin(async db => {
            await deleteDoc(doc(db, fixture.events + '/b'));
        });
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.departedIds.includes('b'))).toBe(true);
        await page.evaluate(() => {
            h.old = transport.finish;
            h.feed.authChanged('replacement');
        });
        await expect.poll(async () => (await evidences(page, 'scan')).some(b => b.completeOrderedMembership && b.generation > 2)).toBe(true);
        await page.evaluate(async () => {
            h.old.reject(Object.assign(new Error('retired'), { code: 'permission-denied' }));
            await new Promise(resolve => setTimeout(resolve));
        });
        expect(await page.evaluate(() => [transport.listeners, h.timers.size, h.errors])).toEqual([1, 1, []]);
        expect((await evidences(page, 'scan')).flatMap(batch => batch.rows).map(row => row.id)).not.toContain('b');
        await fixture.seed([fixture.event('current', 999000)]);
        await expect.poll(async () => (await evidences(page, 'window')).some(b => b.rows.some(r => r.id === 'current' && r.confirmed))).toBe(true);
    } finally { await finish(page); }
});

fixtures('raw metadata is sidecar-only and independent of track and report freshness', async ({ page, fixture }) => {
    await boot(page, fixture, fixture.owner);
    try {
        const entry = await page.evaluate(async () => {
            const report = [];
            const raw = [];
            const read = await h.db.getGame(h.team, h.game, {
                onEvidence: batch => raw.push(batch), evidenceGeneration: 12, reportFreshness: true,
                onReportEvidence: state => report.push(state), reportIsCurrent: () => true
            });
            const missing = await h.db.getGame(h.team, h.game + '-absent', {
                onEvidence: batch => raw.push(batch), readOnlyEvidence: true
            });
            h.rawValues = [];
            h.reportValues = [];
            h.rawEvidence = [];
            h.cleanup.push(h.db.subscribeGame(h.team, h.game, game => h.rawValues.push(game), undefined, {
                onEvidence: batch => h.rawEvidence.push(batch)
            }));
            h.cleanup.push(h.db.subscribeGame(h.team, h.game, game => h.reportValues.push(game), undefined, {
                reportFreshness: true, onUnverified: () => h.reportValues.push('unverified')
            }));
            return { read, report, raw, missing };
        });
        expect(entry.read.id).toBe(fixture.game);
        expect(entry.report).toEqual(['server']);
        expect(entry.missing).toBeNull();
        expect(entry.raw).toMatchObject([
            { id: fixture.game, data: { id: 'payload-game' }, path: fixture.path,
                confirmed: true, generation: 12, state: 'present' },
            { exists: false, data: null, confirmed: true, state: 'missing' }
        ]);
        await expect.poll(() => page.evaluate(() => h.rawEvidence.at(-1)?.confirmed)).toBe(true);
        expect(await page.evaluate(() => h.rawValues.map(row => row.id))).toEqual(['payload-game']);
        await page.evaluate(() => h.sdk.disableNetwork(h.sdk.db));
        await expect.poll(() => page.evaluate(() => h.rawEvidence.at(-1)?.fromCache)).toBe(true);
        expect(await page.evaluate(() => h.rawValues.length)).toBe(1);
        await page.evaluate(() => h.sdk.enableNetwork(h.sdk.db));
        await expect.poll(() => page.evaluate(() => h.rawEvidence.at(-1)?.confirmed)).toBe(true);
        expect(await page.evaluate(() => h.rawValues.length)).toBe(1);
        expect(await page.evaluate(() => h.reportValues.some(value => value === 'unverified'))).toBe(true);
    } finally { await finish(page); }
});

fixtures('real scan uses 100 pages and a single probe for exactly 2000 and rejects 2001', async ({ page, fixture }) => {
    test.setTimeout(90000);
    const remaining = Array.from({ length: 1997 }, (_, i) => fixture.event('cap-' + String(i).padStart(4, '0'), 3000,
        { id: 'shared-payload', score: i }));
    for (let offset = 0; offset < remaining.length; offset += 150) await fixture.seed(remaining.slice(offset, offset + 150));
    await boot(page, fixture);
    try {
        const scan = () => page.evaluate(async () => {
            const pages = [];
            transport.calls.length = 0;
            let error;
            let count;
            try {
                const result = await h.history.getOverlayLiveEventHistory(h.team, h.game, undefined, {
                    readOnlyEvidence: true, onEvidence: b => pages.push(b)
                });
                count = result.length;
            } catch (reason) { error = reason.message; }
            return { count, error, last: pages.at(-1), pageSizes: pages.map(batch => batch.rows.length),
                calls: transport.calls.length };
        });
        const capped = await scan();
        expect(capped).toMatchObject({ count: 2000, calls: 101, last: { completeOrderedMembership: true, rows: [] } });
        expect(capped.pageSizes).toEqual([...Array(100).fill(20), 0]);
        await fixture.seed([fixture.event('overflow', 4000)]);
        const overflow = await scan();
        expect(overflow).toMatchObject({ error: 'overlay/history-limit', calls: 101,
            last: { completeOrderedMembership: false, rows: [{ id: 'overflow', confirmed: true }] } });
        expect(overflow.pageSizes).toEqual([...Array(100).fill(20), 1]);
    } finally { await finish(page); }
});

fixtures('a hidden local mutation is not complete ordered membership even with a server-backed list', async ({ page, fixture }) => {
    await boot(page, fixture, fixture.owner);
    let open;
    let held;
    const waiting = new Promise(resolve => { held = resolve; });
    const release = new Promise(resolve => { open = resolve; });
    await page.route('**/google.firestore.v1.Firestore/Write/channel?**', async route => {
        if (route.request().method() === 'POST' && route.request().postData()?.includes(encodeURIComponent(fixture.events + '/a'))) {
            held();
            await release;
        }
        await route.continue();
    });
    try {
        await page.evaluate(() => {
            h.defaultRows = [];
            h.cleanup.push(h.db.subscribeLiveEvents(h.team, h.game, rows => h.defaultRows.push(rows)));
        });
        await expect.poll(() => page.evaluate(() => h.defaultRows.at(-1)?.length)).toBe(3);
        await page.evaluate(() => {
            h.pendingRemoval = h.deleteDoc(h.sdk.doc(h.sdk.db, h.events, 'a')).then(() => 'allowed', error => error.code);
        });
        await Promise.race([waiting, new Promise((_, reject) => {
            const timeout = setTimeout(() => reject(new Error('Local write did not reach the test gate')), 8000);
            void waiting.then(() => clearTimeout(timeout));
        })]);
        expect(await fixture.admin(async db => (await getDocFromServer(doc(db, fixture.events + '/a'))).exists())).toBe(true);
        const scan = await page.evaluate(async () => {
            const scans = [];
            await h.history.getOverlayLiveEventHistory(h.team, h.game, undefined, { onEvidence: batch => scans.push(batch) });
            return scans[0];
        });
        expect(scan).toMatchObject({ fromCache: false, completeOrderedMembership: false });
        expect(scan.rows.map(row => row.id)).not.toContain('a');
        open();
        expect(await page.evaluate(() => h.pendingRemoval)).toBe('permission-denied');
        await expect.poll(() => page.evaluate(() => h.defaultRows.at(-1)?.length)).toBe(3);
    } finally {
        open();
        await page.evaluate(() => h.pendingRemoval);
        await finish(page);
    }
});
