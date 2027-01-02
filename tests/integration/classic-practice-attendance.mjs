// npx firebase emulators:exec --config firebase.game-day-emulator.json --only auth,firestore --project demo-allplays "node tests/integration/classic-practice-attendance.mjs"
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { chromium, expect } from '@playwright/test';

const projectId = 'demo-allplays';
const { FIRESTORE_EMULATOR_HOST: store, FIREBASE_AUTH_EMULATOR_HOST: authHost } = process.env;
for (const host of [store, authHost]) assert.match(host, /^127\.0\.0\.1:\d+$/);
assert.equal(process.env.GCLOUD_PROJECT, projectId);
const root = 'projects/' + projectId + '/databases/(default)/documents';
const endpoint = 'http://' + store + '/v1/' + root;
const team = 'teams/' + randomUUID();
const path = team + '/practiceSessions/right ';
const completion = path + '/packetCompletions/fixture';
const own = [];
async function raw(suffix, body) {
    const res = await fetch(endpoint + suffix, {
        headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET', body, redirect: 'error'
    });
    assert.equal(res.status, 200, suffix);
    return res.json();
}
async function create(id, fields) {
    const name = root + '/' + id;
    await raw(':commit', JSON.stringify({ writes: [{ update: { name, fields }, currentDocument: { exists: false } }] }, (k, v) => Object.is(v, -0) ? "-0" : v)
        .replaceAll('"doubleValue":"-0"', '"doubleValue":-1e-400'));
    own.push(name);
}
async function read(id = path) {
    const name = root + '/' + id;
    const [{ found }] = await raw(':batchGet', JSON.stringify({ documents: [name] }));
    assert.equal(found.name, name);
    return found.fields;
}
const str = stringValue => ({ stringValue });
const int = integerValue => ({ integerValue: String(integerValue) });
const map = fields => ({ mapValue: { fields } });
const timestamp = { timestampValue: '2026-01-01T01:00:00.123456Z' };
const extra = map({ wide: int('9007199254740993'), integral: { doubleValue: 1 }, negative: { doubleValue: '-0' }, timestamp });
const player = (id, status, attrs) => map({ playerId: str(id), displayName: str(id), note: str('keep'), status: str(status), ...attrs });
const rows = [
    player('one', 'present', { checkedInAt: int(0), playerNumber: str('0'), extra }),
    player('two', 'absent', { playerNumber: int(0), extra }),
    player('three', 'late', { checkedInAt: timestamp })
];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Tokyo' });
const origin = 'http://127.0.0.1:4177';
let commits = 0, reads = 0, drop = false, intercept, interceptRead;
const bootstrap = `
    import { initializeApp } from './vendor/firebase-app.js';
    export { onAuthStateChanged } from './vendor/firebase-auth.js';
    import { getAuth, connectAuthEmulator, signInAnonymously } from './vendor/firebase-auth.js';
    import { initializeFirestore, connectFirestoreEmulator } from './vendor/firebase-firestore.js';
    import { registerPrimaryAppCheckContext } from './firebase-app-check-rest.js?v=2';
    import * as firestore from './vendor/firebase-firestore.js';
    export * from './vendor/firebase-firestore.js';
    export async function getDocs(query) {
        for (const [suffix, gate] of [['/games', 'gamesGate'], ['/practiceSessions', 'previousGate']]) {
            const params = new URLSearchParams(location.hash.slice(1));
            if (window[gate] && (query.path ?? query._query?.path?.canonicalString())?.endsWith(suffix) &&
                (gate !== 'previousGate' || firestore.queryEqual(query, firestore.query(
                    firestore.collection(db, 'teams/' + params.get('teamId') + '/practiceSessions'), firestore.orderBy('date', 'desc')
                )))) {
                window[gate + 'Started'] = true;
                await window[gate];
            }
        }
        if (query.path?.endsWith('/players') && window.rosterGate) {
            const attempt = ++window.rosterReads;
            if (attempt === 1 && !window.delayOnlyRoster) throw new Error('Fixture: transient roster failure');
            try {
                await window.rosterGate;
                return await firestore.getDocs(query);
            } finally {
                window.rosterSettled = attempt;
            }
        }

        const params = new URLSearchParams(location.hash.slice(1));
        const eventId = params.get('eventId');
        if ((window.failLookup || window.lookupGate) && eventId && firestore.queryEqual(query, firestore.query(
            firestore.collection(db, 'teams/' + params.get('teamId') + '/practiceSessions'),
            firestore.where('eventId', '==', eventId), firestore.limit(1)
        ))) {
            if (window.failLookup) {
                window.failLookup = false;
                throw new Error('Fixture: transient event lookup failure');
            }
            window.lookupStarted = true;
            await window.lookupGate;
            const result = await firestore.getDocs(query);
            window.lookupId = result.docs[0]?.id;
            return result;
        }
        const result = firestore.getDocs(query);
        if (eventId?.startsWith('slow-new') && firestore.queryEqual(query, firestore.query(
            firestore.collection(db, 'teams/' + params.get('teamId') + '/practiceSessions'),
            firestore.where('eventId', '==', eventId), firestore.limit(1)
        ))) window.initialLookup ??= result;
        return result;
    }
    export async function getDoc(ref) {
        if (window.failExact && ref.path.includes('/practiceSessions/')) {
            window.failExact = false;
            throw new Error('Fixture: exact reopen rejected');
        }
        return firestore.getDoc(ref);
    }
    export async function updateDoc(ref, data) {
        if (data.status === 'draft' && window.draftGate) {
            window.draftStarted = true;
            await window.draftGate;
        }
        if (ref.path.includes('/practiceSessions/')) window.updates = (window.updates || 0) + 1;
        await firestore.updateDoc(ref, data);
        if ((data.status === 'draft' || data.status === 'active') && data.eventType === 'practice' && window.upsertAckGate) {
            window.upsertAckStarted = true;
            await window.upsertAckGate;
        }
    }
    export function runTransaction(db, callback, options) {
        return firestore.runTransaction(db, transaction => callback({
            get: async ref => {
                const snapshot = await transaction.get(ref);
                if (window.nextCompletionRead) {
                    const gate = window.nextCompletionRead;
                    window.nextCompletionRead = null;
                    window.completionReads = (window.completionReads || 0) + 1;
                    await gate;
                }
                if (window.completionGate && (!window.allowOtherTransactions || !window.completionRead)) {
                    window.completionRead = true;
                    await window.completionGate;
                }
                return snapshot;
            },
            update: (...args) => transaction.update(...args)
        }), options);
    }
    export async function addDoc(collection, data) {
        if (collection.path.endsWith('/practiceSessions')) window.createCalls = (window.createCalls || 0) + 1;
        if (window.failCreate && collection.path.endsWith('/practiceSessions')) {
            window.failCreate = false;
            throw new Error('Fixture: transient creation failure');
        }
        const ref = await firestore.addDoc(collection, data);
        if (window.ackGate && collection.path.endsWith('/practiceSessions')) {
            window.heldId = ref.id;
            await window.ackGate;
        }
        return ref;
    }
    const options = { projectId: 'demo-allplays', apiKey: 'demo-key' };
    const app = initializeApp(options);
    export const auth = getAuth(app), db = initializeFirestore(app, { experimentalForceLongPolling: true, experimentalLongPollingOptions: { timeoutSeconds: 5 } });
    connectAuthEmulator(auth, 'http://${authHost}', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', ${store.split(':')[1]});
    await auth.authStateReady();
    if (!auth.currentUser) await signInAnonymously(auth);
    registerPrimaryAppCheckContext({ options, tokenGetter: async () => ({ token: 'fixture' }) });
    export const storage = {}, functions = {}, httpsCallable = () => async () => ({}),
        ref = null, uploadBytes = null, getDownloadURL = null, deleteObject = null;
`;
const html = readFileSync('drills.html', 'utf8');
const dbUrl = html.match(/from '(\.\/js\/db.js\?v=\d+)'/)[1];
const firebaseUrl = html.match(/from '(\.\/js\/firebase.js\?v=\d+)'/)[1];
const stubs = {
    'firebase.js': bootstrap,
    'auth.js': `import { auth } from '/${firebaseUrl.slice(2)}'; export const requireAuth = async () => auth.currentUser;`,
    'firebase-images.js': 'export const imageStorage = {}, ensureImageAuth = null, requireImageAuth = null;',
    'team-admin-banner.js': "export const renderTeamAdminBanner = () => {}, getTeamAccessInfo = () => ({hasAccess:true,accessLevel:window.parentView ? 'parent' : 'full'});",
    'utils.js': 'export const resolveZip = null, renderHeader = () => {}, renderFooter = () => {}, escapeHtml = String, shareOrCopy = null;',
    'firebase-ai.js': 'export const getAI = null, getGenerativeModel = null, GoogleAIBackend = null;'
};
try {
    await context.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.host === authHost) return route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) });
        if (url.host === store) { try { return await route.fulfill({response: await route.fetch({ maxRedirects: 0 })}); } catch { return route.abort(); } }
        if (url.origin === 'https://firestore.googleapis.com' && url.pathname.startsWith('/v1/' + root + ':')) {
            assert.equal(req.headers()['x-firebase-appcheck'], 'fixture');
            assert.match(req.headers().authorization, /^Bearer .+/);
            const write = url.pathname.endsWith(':commit');
            if (write) commits++; else reads++;
            if (write && intercept) {
                const first = intercept;
                intercept = null;
                await first();
            }
            if (!write && interceptRead) {
                const first = interceptRead;
                interceptRead = null;
                if (!await first()) return route.abort();
            }
            const res = await fetch('http://' + store + url.pathname, {
                method: 'POST', headers: { Authorization: req.headers().authorization, 'Content-Type': 'application/json' },
                body: req.postData(), redirect: 'error'
            });
            const body = await res.text();
            if (write && drop) return route.abort();
            return route.fulfill({ status: res.status, body, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' } });
        }
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/drills.html') return route.fulfill({ contentType: 'text/html',
            body: html.replace('        init();', '        init(); window.fixture = { state, persistActiveBlockNotes, persistGameIntelligenceContext, persistAiTurn, ensureRawGameContext };') });
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html></html>' });
        if (!/^\/js\/[\w./-]+\.js$/.test(url.pathname)) return route.abort();
        const body = stubs[url.pathname.slice(4)] ?? readFileSync('.' + url.pathname, 'utf8');
        return route.fulfill({ contentType: 'text/javascript', body });
    });
    const page = await context.newPage();
    page.on('pageerror', e => console.error(e.message));
    await page.goto(origin);
    const uid = await page.evaluate(async url => (await import(url)).auth.currentUser.uid, firebaseUrl);
    await create(team, { ownerId: str(uid), name: str('Fixture') });
    await create('users/' + uid, { isAdmin: { booleanValue: false } });
    await create(path, {
        eventId: str('event'), id: str('wrong'), status: str('draft'),
        attendance: map({ rosterSize: str('12'), players: { arrayValue: { values: rows } }, extra }),
        aiContext: map({ gameIntelligence: extra, lastPractice: extra, attendanceSummary: map({ extra, checkedIn: int(2), total: int(3) }) }),
        homePacketContent: map({ extra })
    });
    await create(path.trim(), { eventId: str('neighbor') });
    await create(completion, { completedAt: timestamp });
    const initial = await read();
    const original = initial.attendance.mapValue.fields.players.arrayValue.values;
    assert.equal(original[0].mapValue.fields.extra.mapValue.fields.wide.integerValue, '9007199254740993');
    assert.ok(Object.is(Number(original[0].mapValue.fields.extra.mapValue.fields.negative.doubleValue), -0));
    const url = origin + '/drills.html#teamId=' + team.slice(6) + '&eventId=event';
    const button = (p, id, label) => p.locator('[data-player-id="' + id + '"] button').filter({ hasText: label });
    async function open(p) {
        await p.goto(url);
        await expect(button(p, 'two', 'Late')).toHaveAttribute('aria-disabled', 'false', { timeout: 20000 });
        await p.click('#btn-mode-practice');
        await expect(button(p, "two", "Late")).toHaveAttribute("aria-disabled", "false");
        await expect.poll(async () => (await read()).status.stringValue).toBe('active');
    }
    async function expectSessionId(p) {
        const currentId = () => p.evaluate(() => window.fixture?.state.sessionId);
        await expect.poll(currentId).toBeTruthy();
        return currentId();
    }
    async function verify(status, count) {
        await expect(page.locator('#attendance-count')).toHaveText(count + ' / 3 checked in');
        await expect(page.locator('#practice-attendance-summary')).toHaveText('Checked in: ' + count + '/3');
        const saved = await read(), attendance = saved.attendance.mapValue.fields;
        const [first, second, third] = attendance.players.arrayValue.values;
        assert.deepEqual([first, third], [original[0], original[2]]);
        const { checkedInAt, ...rest } = second.mapValue.fields;
        assert.deepEqual(rest, { ...original[1].mapValue.fields, status: str(status) });
        assert.deepEqual(saved.attendancePlayers, int(count));
        assert.deepEqual(attendance.checkedInCount, int(count));
        assert.deepEqual(attendance.rosterSize, str('12'));
        assert.deepEqual(attendance.extra, initial.attendance.mapValue.fields.extra);
        const ai = saved.aiContext.mapValue.fields;
        for (const key of ['gameIntelligence', 'lastPractice']) assert.deepEqual(ai[key], initial.aiContext.mapValue.fields[key]);
        assert.deepEqual(ai.attendanceSummary.mapValue.fields.extra, initial.aiContext.mapValue.fields.attendanceSummary.mapValue.fields.extra);
        assert.deepEqual(ai.presentPlayerIds.arrayValue.values, (count === 3 ? ['one', 'two', 'three'] : ['one', 'three']).map(str));
        assert.deepEqual(saved.id, str('wrong'));
        assert.deepEqual(saved.homePacketContent, initial.homePacketContent);
        assert.deepEqual(await read(completion), { completedAt: timestamp });
        assert.deepEqual(await read(path.trim()), { eventId: str('neighbor') });
        return checkedInAt;
    }
    // Failed startup must not discard local planning or require a reload.
    const recovery = await context.newPage();
    await recovery.addInitScript(() => { window.failLookup = true; });
    await recovery.goto(url);
    await expect(recovery.locator('#attendance-status')).toHaveText('Could not load attendance');
    await recovery.evaluate(() => {
        window.fixture.state.canvasBlocks = [{ drillTitle: 'Retry passing', type: 'Technical', duration: 12 }];
        document.getElementById('session-duration').value = '42';
        document.getElementById('session-duration').dispatchEvent(new Event('input'));
        document.getElementById('attendance-refresh').click();
    });
    await expect(button(recovery, 'two', 'Late')).toHaveAttribute('aria-disabled', 'false', { timeout: 8000 });
    assert.deepEqual(await read(), initial); // Refresh of an existing practice is read-only.
    await recovery.click('#btn-save-session');
    await expect(recovery.locator('#draft-status')).toHaveText('Could not load saved practice. Reload to try again.');
    assert.deepEqual(await read(), initial);
    assert.equal(await recovery.evaluate(() => window.fixture.state.canvasBlocks[0].drillTitle), 'Retry passing');
    await expect(recovery.locator('#session-duration')).toHaveValue('42');
    await recovery.close();

    for (const action of ['practice', 'draft']) {
        const race = await context.newPage();
        const event = 'lookup-' + action;
        const target = team + '/practiceSessions/' + event;
        await create(target, { ...initial, eventId: str(event) });
        const readsBefore = reads, commitsBefore = commits;
        try {
            await race.addInitScript(() => {
                window.failLookup = true;
                window.upsertAckGate = new Promise(resolve => { window.releaseUpsert = resolve; });
            });
            await race.goto(url.replace('eventId=event', 'eventId=' + event));
            const notice = race.locator('#attendance-status');
            await expect(notice).toHaveText('Could not load attendance');
            await race.evaluate(() => {
                window.fixture.state.canvasBlocks = [{ drillTitle: 'Lookup drill', duration: 5 }];
            });
            await race.click(action === 'practice' ? '#btn-mode-practice' : '#btn-save-session');
            if (action === 'draft') {
                await expect(race.locator('#draft-status')).toHaveText('Could not load saved practice. Reload to try again.');
                assert.equal(await race.evaluate(() => Boolean(window.upsertAckStarted)), false);
            } else {
                await expect.poll(() => race.evaluate(() => window.upsertAckStarted)).toBe(true);
            }
            await race.evaluate(() => {
                window.lookupGate = new Promise(resolve => { window.releaseLookup = resolve; });
            });
            await race.click('#attendance-refresh');
            await expect.poll(() => race.evaluate(() => window.lookupStarted)).toBe(true);
            interceptRead = () => race.evaluate(() => !!window.lookupId);
            await race.evaluate(() => window.releaseUpsert());
            if (action === 'practice') assert.equal(await expectSessionId(race), event);
            assert.equal(reads, readsBefore);
            await race.evaluate(() => window.releaseLookup());
            await expect.poll(() => race.evaluate(() => window.lookupId)).toBe(event);
            await expect(notice).toHaveText('');
            await expect(race.locator('#attendance-list')).toHaveAttribute('aria-busy', 'false');
            await expect(race.locator('#attendance-count')).toHaveText('2 / 3 checked in');
            await expect(race.locator('#practice-attendance-summary')).toHaveText('Checked in: 2/3');
            await expect(button(race, 'two', 'Absent')).toHaveClass(/active-absent/);
            assert.equal(reads, readsBefore + 1);
            assert.equal(commits, commitsBefore);
            assert.deepEqual((await read(target)).attendance, initial.attendance);
        } finally {
            interceptRead = null;
            await race.close();
        }
    }

    for (const ackFirst of [false, true]) {
        for (const readSucceeds of [true, false]) {
            const race = await context.newPage();
            const event = 'refresh-' + Number(ackFirst) + '-' + Number(readSucceeds);
            const target = team + '/practiceSessions/' + event + ' ';
            await create(target, { ...initial, eventId: str(event) });
            const before = await read(target);
            const commitsBefore = commits;
            const readsBefore = reads;
            let releaseRead, readStarted = false;
            const heldRead = new Promise(resolve => { releaseRead = resolve; });
            try {
                await race.addInitScript(() => {
                    window.failLookup = true;
                    window.upsertAckGate = new Promise(resolve => { window.releaseUpsert = resolve; });
                });
                await race.goto(url.replace('eventId=event', 'eventId=' + event));
                const notice = race.locator('#attendance-status');
                const busy = race.locator('#attendance-list');
                const refreshButton = race.locator('#attendance-refresh');
                await expect(notice).toHaveText('Could not load attendance');
                await race.click('#btn-mode-practice');
                await expect.poll(() => race.evaluate(() => window.upsertAckStarted)).toBe(true);
                assert.equal(await race.evaluate(() => window.fixture.state.sessionId), null);
                interceptRead = async () => { readStarted = true; return heldRead; };
                await refreshButton.click();
                await expect.poll(() => readStarted).toBe(true);

                const finishPractice = async () => {
                    await race.evaluate(() => window.releaseUpsert());
                    assert.equal(await expectSessionId(race), event + ' ');
                    await expect.poll(() => race.evaluate(() => window.updates)).toBe(2);
                };
                if (ackFirst) await finishPractice();
                releaseRead(readSucceeds);
                await expect(busy, event).toHaveAttribute('aria-busy', 'false');
                if (!readSucceeds) {
                    await expect(notice).toHaveText('Could not load attendance');
                    await expect(refreshButton).toBeVisible();
                    await refreshButton.click();
                    await expect(notice).toHaveText('');
                }
                if (!ackFirst) await finishPractice();
                await expect(button(race, 'two', 'Absent')).toHaveAttribute('aria-disabled', 'false');
                await expect(button(race, 'two', 'Absent')).toHaveClass(/active-absent/);
                await expect(race.locator('#attendance-count')).toHaveText('2 / 3 checked in');
                const saved = await read(target);
                assert.deepEqual(saved.status, str('active'));
                for (const key of ['attendance', 'aiContext', 'homePacketContent']) assert.deepEqual(saved[key], before[key]);
                assert.equal(commits, commitsBefore);
                assert.equal(reads, readsBefore + (readSucceeds ? 1 : 2));
                assert.equal(await race.evaluate(() => window.createCalls || 0), 0);
                console.log('Attendance-only recovery settled:', event);
            } finally {
                releaseRead(false);
                interceptRead = null;
                await race.evaluate(() => window.releaseUpsert?.());
                await race.close();
            }
        }
    }

    const createRecovery = await context.newPage();
    await createRecovery.addInitScript(() => { window.failCreate = true; });
    await createRecovery.goto(url.replace('eventId=event', 'eventId=retry-create'));
    await expect(createRecovery.locator('#attendance-status')).toHaveText('Could not load attendance');
    await createRecovery.evaluate(() => {
        window.fixture.state.canvasBlocks = [{ drillTitle: 'Retry creation', type: 'Technical', duration: 10 }];
    });
    await createRecovery.click('#btn-save-session');
    await expect(createRecovery.locator('#draft-status')).toHaveText('Could not load saved practice. Reload to try again.');
    assert.equal(await createRecovery.evaluate(() => window.createCalls), 1);
    await createRecovery.click('#btn-mode-practice');
    const recoveredId = await expectSessionId(createRecovery);
    const recoveredPath = team + '/practiceSessions/' + recoveredId;
    own.push(root + '/' + recoveredPath);
    await expect.poll(async () => (await read(recoveredPath)).blocks.arrayValue.values?.[0]?.mapValue.fields.drillTitle)
        .toEqual(str('Retry creation'));
    assert.deepEqual((await read(recoveredPath)).eventId, str('retry-create'));
    await createRecovery.close();

    await open(page);
    const stale = await context.newPage();
    await stale.setViewportSize({ width: 1280, height: 900 });
    await open(stale);
    await expect(button(page, 'two', 'Late')).toHaveAttribute('aria-disabled', 'false');
    await button(page, 'two', 'Late').click();
    const check = await verify('late', 3);
    assert.ok(check.timestampValue);
    if (process.env.CLASSIC_SCREENSHOT) await page.locator('#attendance-list').screenshot({ path: process.env.CLASSIC_SCREENSHOT });
    await button(stale, 'two', 'Present').click();
    await expect(stale.locator('#attendance-status')).toContainText('Review');
    assert.equal(commits, 1);
    await page.reload();
    await open(page);
    await button(page, 'two', 'Present').click();
    await expect(button(page, 'two', 'Present')).toHaveClass(/active-present/);
    assert.deepEqual(await verify('present', 3), check);
    drop = true;
    await button(page, 'two', 'Absent').click();
    await expect(page.locator('#attendance-status')).toContainText('Save not confirmed');
    await expect(button(page, 'two', 'Present')).toHaveClass(/active-present/);
    await page.click('#attendance-refresh');
    assert.deepEqual(await verify('absent', 2), { nullValue: null });
    assert.equal(commits, 3);
    drop = false;
    // Different row before read: merge, even on the stale desktop.
    await button(stale, 'one', 'Absent').click();
    await expect(stale.locator('#attendance-count')).toHaveText('1 / 3 checked in');
    await button(page, 'two', 'Late').click();
    await expect(page.locator('#attendance-count')).toHaveText('2 / 3 checked in');
    await expect(button(page, 'one', 'Absent')).toHaveClass(/active-absent/);
    // Different row after read: the version check must defeat the paused write.
    intercept = async () => {
        await button(stale, 'three', 'Absent').click();
        await expect(button(stale, 'three', 'Absent')).toHaveClass(/active-absent/);
        await expect(stale.locator('#attendance-count')).toHaveText('1 / 3 checked in');
    };
    await button(page, 'two', 'Present').dblclick();
    await expect(page.locator('#attendance-status')).toContainText('Review');
    await expect(button(page, 'two', 'Late')).toHaveClass(/active-late/);
    assert.equal(commits, 7);
    assert.deepEqual((await read()).attendance.mapValue.fields.players.arrayValue.values.map(p => p.mapValue.fields.status),
        ['absent', 'late', 'absent'].map(str));
    const changed = await read();
    async function checkNeighbors() {
        const latest = await read();
        for (const key of ['attendance', 'attendancePlayers']) assert.deepEqual(latest[key], changed[key]);
        for (const key of ['attendanceSummary', 'presentPlayerIds', 'lastPractice']) {
            assert.deepEqual(latest.aiContext.mapValue.fields[key], changed.aiContext.mapValue.fields[key]);
        }
        assert.deepEqual(await read(completion), { completedAt: timestamp });
        return latest;
    }
    await stale.evaluate(async () => {
        window.fixture.state.canvasBlocks = [{ drillTitle: 'Pass', type: 'Technical', duration: 5 }];
        await window.saveSession();
    });
    assert.deepEqual((await checkNeighbors()).status, str('draft'));
    await stale.evaluate(async () => {
        window.fixture.state.gameIntelligence = { title: 'updated' };
        await window.fixture.persistGameIntelligenceContext();
    });
    assert.deepEqual((await checkNeighbors()).aiContext.mapValue.fields.gameIntelligence, map({ title: str('updated') }));
    await page.evaluate(() => window.fixture.persistAiTurn('fixture', 'answer', { present: 1, absent: 1, late: 1 }));
    const chat = await checkNeighbors();
    assert.deepEqual(chat.aiContext.mapValue.fields.gameIntelligence, map({ title: str('updated') }));
    assert.equal(chat.aiChatHistory.arrayValue.values.length, 2);
    await stale.evaluate(async () => { window.generateHomePacket(); await window.saveHomePacket(); });
    assert.deepEqual((await checkNeighbors()).homePacketGenerated, { booleanValue: true });
    await stale.evaluate(() => window.completePractice());
    assert.deepEqual((await checkNeighbors()).status, str('completed'));
    // An empty saved map must not borrow any active roster rows.
    await create(team + '/players/new', { name: str('New') });
    await create(team + '/practiceSessions/empty', { eventId: str('empty'), attendance: map({}) });
    const empty = await context.newPage();
    await empty.goto(url.replace('eventId=event', 'eventId=empty'));
    await expect(empty.locator('#attendance-count')).toHaveText('0 / 0 checked in');
    await expect(empty.locator('.attendance-btn')).toHaveCount(0);
    await empty.close();
    await raw(':commit', JSON.stringify({ writes: [{ delete: root + '/' + path }] }));
    own.splice(own.indexOf(root + '/' + path), 1);
    await button(page, 'two', 'Present').click();
    await expect(page.locator('#attendance-status')).toHaveText('Failed to save attendance');
    await expect(button(page, 'two', 'Late')).toHaveClass(/active-late/);
    assert.equal(commits, 7);
    for (const suffix of ['', '&eventId=fresh']) {
        const fresh = await context.newPage();
        await fresh.goto(origin + '/drills.html#teamId=' + team.slice(6) + suffix);
        await expect(fresh.locator('#main-content')).not.toHaveClass(/hidden/);
        if (suffix) await expectSessionId(fresh);
        else await expect.poll(() => fresh.evaluate(() => window.fixture?.state.attendance?.players.length)).toBe(1);
        await fresh.click('#btn-mode-practice');
        await expect(button(fresh, 'new', 'Absent')).toHaveAttribute('aria-disabled', 'false', { timeout: 15000 });
        const newId = await fresh.evaluate(() => window.fixture?.state.sessionId);
        const target = team + '/practiceSessions/' + newId;
        assert.ok(newId && !own.includes(root + '/' + target));
        own.push(root + '/' + target);
        const seed = (await read(target)).attendance.mapValue.fields;
        assert.deepEqual(seed.checkedInCount, int(1));
        assert.deepEqual(seed.editedAt, { nullValue: null });
        await button(fresh, 'new', 'Absent').click();
        await expect(fresh.locator('#attendance-count')).toHaveText('0 / 1 checked in');
        assert.deepEqual((await read(target)).attendancePlayers, int(0));
        await fresh.close();
    }
    // Calendar UIDs are opaque fields, not Firestore path segments.
    const uidTarget = team + '/practiceSessions/calendar';
    await create(uidTarget, { eventId: str('calendar/item'), attendance: map({ players: { arrayValue: { values: rows } } }) });
    const calendar = await context.newPage();
    await calendar.goto(url.replace('eventId=event', 'eventId=calendar%2Fitem'));
    await expect(button(calendar, 'two', 'Late')).toHaveAttribute('aria-disabled', 'false');
    await calendar.click('#btn-mode-practice');
    await button(calendar, 'two', 'Late').click();
    await expect(button(calendar, 'two', 'Late')).toHaveClass(/active-late/);
    const linked = await read(uidTarget);
    assert.deepEqual(linked.attendancePlayers, int(3));
    await raw(':commit', JSON.stringify({ writes: [{ update: { name: root + '/' + uidTarget, fields: { eventId: str('other/item') } },
        updateMask: { fieldPaths: ['eventId'] } }] }));
    await button(calendar, 'two', 'Absent').click();
    await expect(calendar.locator('#attendance-status')).toHaveText('Failed to save attendance');
    assert.deepEqual((await read(uidTarget)).attendance, linked.attendance);
    await calendar.close();

    const savedBlocks = { arrayValue: { values: [map({ drillTitle: str('Saved drill'), duration: int(8), order: int(0) })] } };
    const savedPacket = map({ blocks: { arrayValue: { values: [map({ drillTitle: str('Saved homework'), duration: int(4) })] } }, extra });
    const titles = fields => fields.blocks.arrayValue.values.map(b => b.mapValue.fields.drillTitle.stringValue);
    const parent = await context.newPage();
    await parent.addInitScript(() => { window.parentView = true; });
    await create(team + '/practiceSessions/play', { eventId: str('play'), blocks: savedBlocks });
    await parent.goto(url.replace('eventId=event', 'eventId=play'));
    await expectSessionId(parent);
    await parent.click('#btn-mode-practice');
    await expect.poll(() => parent.evaluate(() => window.fixture.state.currentMode)).toBe('practice');
    assert.equal(await parent.evaluate(() => (window.updates || 0) + (window.createCalls || 0)), 0);
    assert.deepEqual(await read(team + '/practiceSessions/play'), { eventId: str('play'), blocks: savedBlocks });
    await parent.close();

    // Compare neighboring actions with master at the same dispatch boundaries.
    const protectedFields = { attendance: initial.attendance, aiContext: initial.aiContext, attendancePlayers: int(2) };
    function preserved(fields) {
        for (const key of Object.keys(protectedFields)) assert.deepEqual(fields[key], protectedFields[key]);
    }
    for (const action of ['practice', 'draft', 'chat', 'packet']) {
        const delayed = await context.newPage();
        const event = 'delayed-' + action;
        const target = team + '/practiceSessions/' + event;
        await create(target, { eventId: str(event), status: str('completed'), blocks: savedBlocks, homePacketContent: savedPacket, ...protectedFields });
        await delayed.addInitScript(() => { window.lookupGate = new Promise(resolve => { window.releaseLookup = resolve; }); });
        await delayed.goto(url.replace('eventId=event', 'eventId=' + event) + '&eventDate=2026-09-01');
        await expect.poll(() => delayed.evaluate(() => window.lookupStarted)).toBe(true);
        await delayed.evaluate(() => {
            window.fixture.state.canvasBlocks = [{ drillTitle: 'Local drill', type: 'Technical', duration: 5 }];
        });
        const operation = delayed.evaluate(async action => {
            window.actionStarted = true;
            if (action === 'practice') await window.setMode('practice');
            if (action === 'draft') {
                // Opening the editor is not a request to replace saved homework.
                const opening = window.generateHomePacket();
                window.closeHomePacket();
                await window.saveSession();
                await opening;
            }
            if (action === 'chat') {
                window.fixture.state.gameIntelligence = { title: 'Stale analysis' };
                await window.fixture.persistAiTurn('fixture', 'answer', { present: 1, absent: 1, late: 1 });
            }
            if (action === 'packet') {
                await window.generateHomePacket();
                if (!document.getElementById('home-packet-modal').classList.contains('hidden')) {
                    window.removeHomePacketBlock(0);
                    window.resetHomePacketFromTimeline();
                    await window.saveHomePacket();
                }
            }
        }, action);
        await expect.poll(() => delayed.evaluate(() => window.actionStarted)).toBe(true);
        await delayed.evaluate(() => { window.lookupGate = null; window.releaseLookup(); });
        await operation;
        await expectSessionId(delayed);
        if (action === 'practice') await expect.poll(async () => (await read(target)).status).toEqual(str('active'));
        const final = await read(target);
        preserved(final);
        assert.equal(await delayed.evaluate(() => window.createCalls || 0), 0);
        console.log('Delayed', action, titles(final), final.homePacketContent.mapValue.fields.blocks.arrayValue.values[0].mapValue.fields.drillTitle);
        await delayed.close();
    }
    for (const action of ['chat', 'draft', 'practice', 'packet']) {
        const page = await context.newPage();
        await page.goto(origin + '/drills.html#teamId=' + team.slice(6));
        await expect.poll(() => page.evaluate(() => Boolean(window.fixture?.state.attendance))).toBe(true);
        await expect.poll(() => page.evaluate(() => Boolean(
            window.fixture.state.contextRailEvidence && window.fixture.state.lastPracticeSeed
        ))).toBe(true);
        const save = action => page.evaluate(async action => {
            if (action === 'chat') await window.fixture.persistAiTurn('fixture', 'answer', { present: 1, absent: 1, late: 1 });
            if (action === 'draft') await window.saveSession();
            if (action === 'practice') window.setMode('practice');
            if (action === 'packet') {
                await window.generateHomePacket();
                await window.saveHomePacket();
            }
        }, action);
        await page.evaluate(() => {
            const { state } = window.fixture;
            if (state.sessionId) throw new Error('Expected a new standalone practice');
            state.canvasBlocks = [{ drillTitle: 'Standalone drill', duration: 5 }];
            state.gameIntelligence = { title: 'Loaded analysis' };
            state.lastPracticeSeed = { sessionId: 'previous', date: null, duration: 45, notes: [] };
        });
        await save(action);
        const target = team + '/practiceSessions/' + await expectSessionId(page);
        own.push(root + '/' + target);
        if (action === 'practice') await expect.poll(async () => (await read(target)).status).toEqual(str('active'));
        const first = await read(target);
        assert.deepEqual(first.aiContext, map({
            gameIntelligence: map({ title: str('Loaded analysis') }),
            lastPractice: map({
                sessionId: str('previous'), date: { nullValue: null }, duration: int(45),
                notes: { arrayValue: {} }
            })
        }), action + ' should save loaded context on creation');
        await page.evaluate(() => {
            window.fixture.state.gameIntelligence = { title: 'Stale analysis' };
            window.fixture.state.lastPracticeSeed = { sessionId: 'stale', date: null, duration: 10, notes: [] };
        });
        if (action === 'practice') await page.evaluate(() => window.completePractice());
        else if (action !== 'chat') await save(action);
        await save('chat');
        const afterChat = await read(target);
        assert.deepEqual(afterChat.aiContext, first.aiContext, action + ' should leave stored context intact');
        assert.equal(afterChat.aiChatHistory.arrayValue.values.length, action === 'chat' ? 4 : 2);
        assert.equal(await page.evaluate(() => window.createCalls), 1);
        console.log('Creation context preserved:', action);
        await page.close();
    }

    // Stub the public Diamond projection only; use actual game reads, the mounted
    // analysis path and a separate client for both saved-state reads.
    const validated = await context.newPage();
    const validatedGame = team + '/games/validated-context';
    await validated.route('**/diamond-legacy-game-context.js?*', route => route.fulfill({
        contentType: 'text/javascript',
        body: 'export { loadCompleteAthleteProfileSeasonStats, loadCompleteCertificateNarrativeStats } ' +
            'from "./diamond-legacy-game-context.js";' +
            'export async function loadCompleteAiGameContext({ eventGames }) {' +
            'if (!eventGames.some(g => g.id === "validated-context")) throw Error("Missing Diamond fixture");' +
            'return { recentGameIds: eventGames.map(g => g.id), evidence: { stats: { absenceConfirmed: true } } }; }'
    }));
    await validated.goto(origin + '/drills.html#teamId=' + team.slice(6));
    await expect.poll(() => validated.evaluate(() => Boolean(window.fixture?.state.contextRailEvidence))).toBe(true);
    await validated.evaluate(async () => {
        const { state, persistAiTurn } = window.fixture;
        state.gameIntelligence = { title: 'Creation seed' };
        await persistAiTurn('fixture', 'initial answer', { present: 1, absent: 1, late: 1 });
    });
    const validatedTarget = team + '/practiceSessions/' + await expectSessionId(validated);
    own.push(root + '/' + validatedTarget);
    const beforeValidation = await read(validatedTarget);
    assert.deepEqual(beforeValidation.aiContext.mapValue.fields.gameIntelligence, map({ title: str('Creation seed') }));
    await create(validatedGame, {
        date: timestamp, opponent: str('Validated opponent'), type: str('game'), status: str('completed'),
        trackingEngine: str('diamond-v2'), homeScore: int(3), awayScore: int(1)
    });
    const analysis = await validated.evaluate(() => window.fixture.ensureRawGameContext());
    assert.match(analysis.gameIntelligence.improved, /Record trend: 1-0-0/);
    const afterValidation = await read(validatedTarget);
    assert.deepEqual(afterValidation.aiContext.mapValue.fields.gameIntelligence.mapValue.fields.improved,
        str(analysis.gameIntelligence.improved), 'Validated intelligence must survive an independent reopen');
    const { gameIntelligence: _seed, ...otherContext } = beforeValidation.aiContext.mapValue.fields;
    const { gameIntelligence: _analysis, ...savedContext } = afterValidation.aiContext.mapValue.fields;
    assert.deepEqual(savedContext, otherContext);
    assert.deepEqual(afterValidation.attendance, beforeValidation.attendance);
    assert.deepEqual(afterValidation.aiChatHistory, beforeValidation.aiChatHistory);
    await validated.close();
    await raw(':commit', JSON.stringify({
        writes: [validatedGame, validatedTarget].map(path => ({ delete: root + '/' + path }))
    }));

    await create(team + '/games/late-context', { date: timestamp, opponent: str('Fixture opponent'),
        homeScore: int(2), awayScore: int(1) });
    await create(team + '/practiceSessions/late-context', {
        date: { timestampValue: '2099-01-01T00:00:00Z' }, duration: int(40),
        blocks: { arrayValue: { values: [map({ drillTitle: str('Previous drill'), notes: str('Previous drill note') })] } }
    });
    for (const [action, newer] of [['practice', false], ['draft', false], ['chat', false], ['packet', false], ['draft', true]]) {
        const late = await context.newPage();
        await late.addInitScript(() => {
            window.rosterReads = 0;
            window.delayOnlyRoster = true;
            for (const key of ['rosterGate', 'previousGate', 'gamesGate', 'ackGate']) {
                window[key] = new Promise(resolve => { window['release' + key] = resolve; });
            }
        });
        await late.goto(url.split('&eventId')[0]);
        await expect.poll(() => late.evaluate(() => !!(window.rosterReads && window.previousGateStarted && window.gamesGateStarted))).toBe(true);
        await late.evaluate(action => {
            window.fixture.state.canvasBlocks = [{ drillTitle: 'Late context drill', duration: 5 }];
            if (action === 'chat') document.getElementById('session-date').value = '2100-01-01';
            window.firstSave = (async () => {
                if (action === 'chat') await window.fixture.persistAiTurn('fixture', 'answer', { present: 0, absent: 0, late: 0 });
                if (action === 'draft') await window.saveSession();
                if (action === 'practice') window.setMode('practice');
                if (action === 'packet') {
                    await window.generateHomePacket();
                    await window.saveHomePacket();
                }
            })();
        }, action);
        await expect.poll(() => late.evaluate(() => window.heldId)).toBeTruthy();
        const target = team + '/practiceSessions/' + await late.evaluate(() => window.heldId);
        own.push(root + '/' + target);
        const initial = await read(target);
        assert.equal(initial.aiContext, undefined);
        if (newer) await raw(':commit', JSON.stringify({ writes: [{
            update: { name: root + '/' + target, fields: { aiContext: map({ gameIntelligence: extra }) } },
            updateMask: { fieldPaths: ['aiContext.gameIntelligence'] }
        }] }).replaceAll('"doubleValue":"-0"', '"doubleValue":-1e-400'));
        const winningBranch = (await read(target)).aiContext?.mapValue.fields.gameIntelligence;
        await late.evaluate(() => { window.releasepreviousGate(); window.releasegamesGate(); });
        await expect.poll(() => late.evaluate(() => (
            window.fixture.state.gameIntelligence ? window.fixture.state.lastPracticeSeed?.sessionId : null
        ))).toBe(action === 'chat' ? target.split('/').at(-1) : 'late-context');
        assert.equal(await late.evaluate(() => window.fixture.state.sessionId), null);
        await late.evaluate(() => { window.releaseackGate(); return window.firstSave; });
        assert.equal(await expectSessionId(late), target.split('/').at(-1));
        await expect.poll(async () => (await read(target)).aiContext?.mapValue.fields.lastPractice?.mapValue.fields.sessionId).
            toEqual(str('late-context'));
        const contextFields = (await read(target)).aiContext.mapValue.fields;
        if (newer) assert.deepEqual(contextFields.gameIntelligence, winningBranch);
        else assert.ok(contextFields.gameIntelligence.mapValue);
        await late.evaluate(() => window.releaserosterGate());
        if (action !== 'practice') {
            await expect.poll(() => late.evaluate(() => window.fixture.state.attendance?.checkedInCount)).toBe(1);
            await late.click('#btn-mode-practice');
            await expect.poll(async () => (await read(target)).attendancePlayers).toEqual(int(1));
        }
        await expect(button(late, 'new', 'Absent')).toHaveAttribute('aria-disabled', 'false');
        await button(late, 'new', 'Absent').click();
        await expect.poll(async () => (await read(target)).attendance.mapValue?.fields.players.arrayValue.values[0].mapValue.fields.status)
            .toEqual(str('absent'));
        assert.equal(await late.evaluate(() => window.createCalls), 1);
        if (action === 'chat') await raw(':commit', JSON.stringify({ writes: [{ delete: root + '/' + target }] }));
        console.log('Late roster and context preserved:', action, { newer });
        await late.close();
    }

    for (const failure of ['roster', 'exact', 'save']) {
        const recovery = await context.newPage();
        await recovery.addInitScript(failure => {
            window.failExact = failure === 'exact';
            window.failCreate = failure === 'save';
            if (failure === 'roster') {
                window.rosterReads = 0;
                window.rosterGate = Promise.resolve();
            }
        }, failure);
        await recovery.goto(failure === 'save' ? url.split('&eventId')[0] : url.replace('eventId=event', 'eventId=new-' + failure));
        if (failure === 'save') {
            await expect.poll(() => recovery.evaluate(() => !!window.fixture?.state.attendance)).toBe(true);
            await recovery.click('#btn-mode-practice');
            await expect(recovery.locator('#attendance-status')).toContainText('leave and re-enter Practice');
            await expect(recovery.locator('#attendance-refresh')).toBeHidden();
            await recovery.click('#btn-mode-plan');
            await recovery.click('#btn-mode-practice');
        } else {
            await expectSessionId(recovery);
            await recovery.click('#btn-mode-practice');
            await expect(recovery.locator('#attendance-status')).toContainText('Could not load');
            await recovery.click('#attendance-refresh');
        }
        const target = team + '/practiceSessions/' + await expectSessionId(recovery);
        own.push(root + '/' + target);
        await expect(button(recovery, 'new', 'Absent')).toHaveAttribute('aria-disabled', 'false');
        await button(recovery, 'new', 'Absent').click();
        await expect.poll(async () => (await read(target)).attendance.mapValue?.fields.players.arrayValue.values[0].mapValue.fields.status)
            .toEqual(str('absent'));
        assert.equal(await recovery.evaluate(() => window.createCalls), failure === 'save' ? 2 : 1);
        await recovery.close();
    }

    const originalDate = { timestampValue: '2026-02-04T00:00:00Z' };
    const movedDate = { timestampValue: '2026-02-09T00:00:00Z' };
    const standalone = await context.newPage();
    await standalone.goto(origin + '/drills.html#teamId=' + team.slice(6));
    await expect.poll(() => standalone.evaluate(() => Boolean(window.fixture?.state.attendance))).toBe(true);
    await standalone.evaluate(async () => {
        window.fixture.state.canvasBlocks = [{ drillTitle: 'Standalone drill', duration: 5 }];
        document.getElementById('session-date').value = '2026-02-04';
        await window.generateHomePacket();
        await window.saveHomePacket();
    });
    const standaloneTarget = team + '/practiceSessions/' + await expectSessionId(standalone);
    own.push(root + '/' + standaloneTarget);
    const published = await read(standaloneTarget);
    assert.deepEqual(published.homePacketReminderDueAt, originalDate);
    await standalone.locator('#session-date').fill('2026-02-09');
    await standalone.evaluate(() => window.saveSession());
    const moved = await read(standaloneTarget);
    assert.deepEqual(moved.date, movedDate);
    assert.deepEqual(moved.homePacketReminderDueAt, movedDate);
    assert.deepEqual(moved.homePacketContent.mapValue.fields.blocks, published.homePacketContent.mapValue.fields.blocks);
    await standalone.close();

    // A rescheduled link uses its new date, but never overrides a custom packet deadline.
    const explicitDeadline = { timestampValue: '2026-02-14T00:00:00.123456Z' };
    const reminderFunction = readFileSync('functions/index.js', 'utf8')
        .match(/function getPracticePacketReminderDueDate\([^]*?\n}/)[0];
    const deadlineFields = [...reminderFunction.matchAll(/packet\.(\w+)/g)].map(([, field]) => field);
    assert.ok(deadlineFields.includes('dueAt'));
    for (const deadlineField of [null, ...deadlineFields]) {
        const event = 'rescheduled-' + (deadlineField || 'default');
        const target = team + '/practiceSessions/' + event;
        const content = deadlineField ? map({ ...savedPacket.mapValue.fields, [deadlineField]: explicitDeadline }) : savedPacket;
        await create(target, {
            eventId: str(event), status: str('draft'), blocks: savedBlocks, date: originalDate,
            homePacketGenerated: { booleanValue: true }, homePacketContent: content,
            homePacketReminderDueAt: deadlineField ? explicitDeadline : originalDate
        });
        const before = await read(target);
        const reopened = await context.newPage();
        await reopened.goto(url.replace('eventId=event', 'eventId=' + event) + '&eventDate=2026-02-09');
        await expectSessionId(reopened);
        await expect(reopened.locator('#draft-status')).toHaveText('Practice loaded.');
        await reopened.evaluate(() => window.saveSession());
        const saved = await read(target);
        assert.deepEqual(saved.date, movedDate);
        console.log('Reminder', deadlineField, saved.homePacketReminderDueAt, 'preserved content',
            JSON.stringify(saved.homePacketContent) === JSON.stringify(before.homePacketContent));
        assert.ok(saved.homePacketReminderDueAt.timestampValue);
        await reopened.close();
    }
    for (const scenario of ['notes', 'completion', 'reorder', 'proposal', 'chat']) {
        const event = 'draft-race-' + scenario;
        const target = team + '/practiceSessions/' + event;
        await create(target, { eventId: str(event), status: str('draft'), blocks: savedBlocks, ...protectedFields });
        const racing = await context.newPage();
        await racing.goto(url.replace('eventId=event', 'eventId=' + event));
        await expect(racing.locator('#draft-status')).toHaveText('Practice loaded.');
        await racing.evaluate(() => {
            window.draftGate = new Promise(resolve => { window.releaseDraft = resolve; });
            window.pendingDraft = window.saveSession();
        });
        await expect.poll(() => racing.evaluate(() => window.draftStarted)).toBe(true);
        await racing.evaluate(async action => {
            const { state, persistActiveBlockNotes, persistAiTurn } = window.fixture;
            if (action === 'completion') return window.completePractice();
            if (action === 'notes') state.canvasBlocks[0].notes = ['New note'];
            if (action === 'reorder') state.canvasBlocks.unshift({ drillTitle: 'First', duration: 4 });
            if (action === 'proposal') {
                state.aiChatHistory = [{ role: 'assistant', turnId: 'turn', aiProposal: { status: 'pending',
                    blocks: [{ drillTitle: 'Added', duration: 5 }] } }];
                return window.acceptAiProposal('turn', 'append', 'all');
            }
            if (action === 'chat') return persistAiTurn('fixture', 'answer', { present: 1, absent: 1, late: 1 });
            await persistActiveBlockNotes();
        }, scenario);
        const newer = await read(target);
        preserved(newer);
        await racing.evaluate(() => { window.releaseDraft(); return window.pendingDraft; });
        const final = await read(target);
        preserved(final);
        console.log('Delayed draft', scenario, 'newer status/blocks retained',
            JSON.stringify([newer.status, newer.blocks]) === JSON.stringify([final.status, final.blocks]));
        assert.deepEqual(final.aiChatHistory, newer.aiChatHistory);
        await racing.close();
    }
    for (const retire of [true, false]) {
        const recovery = await context.newPage();
        const event = 'roster-' + retire;
        const target = team + '/practiceSessions/' + event;
        await create(target, { eventId: str(event), blocks: savedBlocks, homePacketContent: savedPacket });
        await recovery.addInitScript(() => {
            window.rosterReads = 0;
            window.rosterGate = new Promise(resolve => { window.releaseRoster = resolve; });
        });
        await recovery.goto(url.replace('eventId=event', 'eventId=' + event));
        await expectSessionId(recovery);
        await expect(recovery.locator('#attendance-status')).toHaveText('Could not load attendance');
        await recovery.evaluate(() => document.getElementById('attendance-refresh').click());
        await expect.poll(() => recovery.evaluate(() => window.rosterReads)).toBe(2);
        await recovery.evaluate(async retire => {
            if (retire) window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            else await Promise.all([window.saveSession(), window.setMode('practice')]);
            window.releaseRoster();
        }, retire);
        if (!retire) await expect(button(recovery, 'new', 'Absent')).toHaveAttribute('aria-disabled', 'false');
        assert.equal(await recovery.evaluate(() => window.createCalls || 0), 0);
        const final = await read(target);
        assert.equal(final.attendance, undefined);
        assert.deepEqual(titles(final), ['Saved drill']);
        assert.ok(final.homePacketContent);
        await recovery.close();
    }
    // A mark owns the same document even if startup or a first-save acknowledgement arrives late.
    for (const [order, actions] of [['startup-last', ['practice', 'draft', 'chat', 'packet']],
        ['ack-last', ['draft', 'chat', 'packet']], ['recovered', ['packet']]]) {
        for (const action of actions) {
            const race = await context.newPage();
            if (order === 'ack-last') await race.setViewportSize({ width: 1280, height: 900 });
            const event = order + '-' + action;
            const target = team + '/practiceSessions/' + event;
            await create(target, { eventId: str(event), status: str('draft'), blocks: savedBlocks, ...protectedFields });
            await race.addInitScript(order => {
                window.failLookup = order === 'recovered';
                const gates = [];
                if (order !== 'recovered') gates.push('previousGate');
                if (order !== 'startup-last') gates.push('upsertAckGate');
                for (const name of gates) {
                    window[name] = new Promise(resolve => { window['release' + name] = () => {
                        window[name] = null;
                        resolve();
                    }; });
                }
            }, order);
            let releaseCommit;
            const heldCommit = new Promise(resolve => { releaseCommit = resolve; });
            let commitStarted = false;
            try {
                await race.goto(url.replace('eventId=event', 'eventId=' + event));
                await expect(race.locator('#main-content')).toBeVisible();
                if (order === 'recovered') await expect(race.locator('#attendance-status')).toHaveText('Could not load attendance');
                else await expect.poll(() => race.evaluate(() => window.previousGateStarted)).toBe(true);
                if (order === 'ack-last' && action === 'draft') {
                    await race.evaluate(() => window.releasepreviousGate());
                    await expect(race.locator('#draft-status')).toHaveText('Practice loaded.');
                }
                await race.evaluate(action => {
                    window.fixture.state.canvasBlocks = [{ drillTitle: 'Race drill', duration: 5 }];
                    window.firstRaceSave = (async () => {
                        if (action === 'draft') await window.saveSession();
                        if (action === 'chat') await window.fixture.persistAiTurn('fixture', 'answer', { present: 1, absent: 1, late: 1 });
                        if (action === 'packet') {
                            window.fixture.state.homePacketBlocks = [{ drillTitle: 'Race packet', duration: 5 }];
                            await window.saveHomePacket();
                        }
                        if (action === 'practice') window.setMode('practice');
                    })();
                }, action);
                if (order === 'startup-last') {
                    await race.evaluate(() => window.firstRaceSave);
                    if (action === 'draft') {
                        await expect(race.locator('#draft-status')).toHaveText('Wait for the practice to load, then save again.');
                        await race.evaluate(() => window.releasepreviousGate());
                        await expect(race.locator('#draft-status')).toHaveText('Practice loaded.');
                        await race.evaluate(() => window.saveSession());
                        await race.click('#btn-mode-practice');
                    }
                } else await expect.poll(() => race.evaluate(() => window.upsertAckStarted)).toBe(true);
                if (order === 'recovered') {
                    // Refresh alone identifies the existing practice. The packet flow still owes its acknowledgement.
                    await race.evaluate(() => {
                        window.lookupGate = new Promise((_, reject) => { window.failPractice = () => reject(new Error('Offline')); });
                    });
                    await race.click('#btn-mode-practice');
                    await expect.poll(() => race.evaluate(() => window.lookupStarted)).toBe(true);
                    await race.evaluate(() => { window.lookupGate = null; });
                    await race.click('#attendance-refresh');
                    await expect(race.locator('#attendance-status')).toHaveText('');
                    await race.evaluate(() => window.failPractice());
                    assert.equal(await race.evaluate(() => window.fixture.state.sessionId), null);
                } else if (action !== 'practice') {
                    if (order === 'ack-last' && action !== 'draft') await race.evaluate(() => window.releasepreviousGate());
                    await expectSessionId(race);
                    await race.click('#btn-mode-practice');
                }
                const late = button(race, 'two', 'Late');
                await expect(late).toHaveAttribute('aria-disabled', 'false');
                await expect.poll(async () => (await read(target)).status).toEqual(str(order === 'recovered' ? 'draft' : 'active'));
                const before = commits;
                intercept = async () => { commitStarted = true; await heldCommit; };
                await late.click();
                await expect.poll(() => commitStarted).toBe(true);
                await race.evaluate(order => {
                    if (order === 'startup-last') window.releasepreviousGate?.();
                    else window.releaseupsertAckGate();
                }, order);
                if (order === 'startup-last') {
                    // The context rail runs only after the startup session hydration and refresh dispatch.
                    await expect.poll(() => race.evaluate(() => !!window.fixture.state.contextRailEvidence)).toBe(true);
                } else {
                    await race.evaluate(() => window.firstRaceSave);
                }
                const notice = race.locator('#attendance-status');
                // Read durable state before testing settlement; the outgoing mark is still held.
                assert.deepEqual((await read(target)).attendance, initial.attendance);
                assert.equal(await notice.textContent(), 'Saving attendance…', event);
                await expect(race.locator('#attendance-list')).toHaveAttribute('aria-busy', 'true');
                await expect(late).toHaveAttribute('aria-disabled', 'true');
                releaseCommit();
                const conflict = order === 'ack-last' && action === 'chat';
                await expect(notice, event).toHaveText(conflict ? /Review/ : '');
                const count = conflict ? 2 : 3;
                const mark = conflict ? 'absent' : 'late';
                await expect(button(race, 'two', conflict ? 'Absent' : 'Late')).toHaveClass(new RegExp('active-' + mark));
                await expect(race.locator('#attendance-count')).toHaveText(count + ' / 3 checked in');
                await expect(race.locator('#practice-attendance-summary')).toHaveText('Checked in: ' + count + '/3');
                await expect(late).toHaveAttribute('aria-disabled', 'false');
                const final = await read(target);
                const savedRows = final.attendance.mapValue.fields.players.arrayValue.values;
                assert.deepEqual(savedRows[1].mapValue.fields.status, str(mark));
                assert.deepEqual([savedRows[0], savedRows[2]], [original[0], original[2]]);
                assert.deepEqual(final.attendancePlayers, int(count));
                assert.equal(commits, before + 1, event);
                assert.equal(await race.evaluate(() => window.createCalls || 0), 0);
                console.log('Attendance settlement preserved:', event, mark, count);
            } finally {
                releaseCommit();
                intercept = null;
                await race.evaluate(() => {
                    window.releasepreviousGate?.();
                    window.releaseupsertAckGate?.();
                });
                await race.close();
            }
        }
    }
    for (const scenario of ['standalone-context-last-first', 'standalone-context-game-first', 'context-during-completion', 'context-before-completion', 'context-after-completion', 'plan-during-completion', 'mark-during-completion', 'automatic', 'explicit', 'saved-mark', 'retire-success', 'retire-rejection', 'standalone', 'standalone-draft']) {
        const startFirst = scenario !== 'automatic';
        const standalone = scenario.startsWith('standalone');
        const slow = await context.newPage();
        if (scenario === 'context-after-completion') await slow.setViewportSize({ width: 1280, height: 900 });
        const twoSeeds = scenario.startsWith('standalone-context-');
        await slow.addInitScript(({ holdGames, twoSeeds }) => {
            window.rosterReads = 0;
            window.delayOnlyRoster = true;
            window.rosterGate = new Promise(resolve => { window.releaseRoster = resolve; });
            if (holdGames) window.gamesGate = new Promise(resolve => { window.releasegamesGate = resolve; });
            if (twoSeeds) window.previousGate = new Promise(resolve => { window.releasepreviousGate = resolve; });
        }, { holdGames: twoSeeds || scenario.startsWith('context-') || scenario.endsWith('-during-completion'), twoSeeds });
        const event = 'slow-new-' + scenario;
        await slow.goto(standalone ? url.split('&eventId')[0] : url.replace('eventId=event', 'eventId=' + event));
        await expect.poll(() => slow.evaluate(() => window.rosterReads)).toBe(1);
        if (!standalone) {
            await expect.poll(() => slow.evaluate(() => !!window.initialLookup)).toBe(true);
            await slow.evaluate(async () => { await window.initialLookup; });
        }
        if (startFirst) {
            await slow.click('#btn-mode-practice');
            const id = await expectSessionId(slow);
            const target = team + '/practiceSessions/' + id;
            await expect.poll(async () => (await read(target)).status).toEqual(str('active'));
            assert.deepEqual((await read(target)).attendance, { nullValue: null });
        }
        await slow.evaluate(() => window.releaseRoster());
        const id = await expectSessionId(slow);
        const target = team + '/practiceSessions/' + id;
        own.push(root + '/' + target);
        const before = commits;
        if (!startFirst) await slow.click('#btn-mode-practice');
        await expect(button(slow, 'new', 'Present')).toHaveAttribute('aria-disabled', 'false');
        await expect(slow.locator('#attendance-count')).toHaveText('1 / 1 checked in');
        if (scenario === 'standalone-draft') {
            await slow.evaluate(async () => {
                window.setMode('planning');
                window.fixture.state.canvasBlocks = [{ drillTitle: 'Late roster', duration: 5 }];
                await window.saveSession();
            });
            assert.deepEqual((await read(target)).attendancePlayers, int(1));
            await slow.click('#btn-mode-practice');
            await expect(button(slow, 'new', 'Present')).toHaveAttribute('aria-disabled', 'false');
        }
        const contextRace = scenario.startsWith('context-');
        const competingEdit = ['plan-during-completion', 'mark-during-completion'].includes(scenario);
        if (contextRace || competingEdit) {
            await expect.poll(() => slow.evaluate(() => !!window.gamesGateStarted)).toBe(true);
            await expect.poll(async () => Boolean((await read(target)).aiContext?.mapValue.fields.lastPractice)).toBe(true);
        }
        if (scenario === 'context-before-completion' || competingEdit) {
            await slow.evaluate(() => window.releasegamesGate());
            await expect.poll(async () => Boolean((await read(target)).aiContext?.mapValue.fields.gameIntelligence)).toBe(true);
        }
        const lateBranches = {};
        if (twoSeeds) {
            await expect.poll(() => slow.evaluate(() => !!(window.previousGateStarted && window.gamesGateStarted))).toBe(true);
            const order = scenario.endsWith('last-first')
                ? [['lastPractice', 'previousGate'], ['gameIntelligence', 'gamesGate']]
                : [['gameIntelligence', 'gamesGate'], ['lastPractice', 'previousGate']];
            await slow.evaluate(() => {
                window.armCompletionRead = () => {
                    window.nextCompletionRead = new Promise(resolve => { window.releaseHeldRead = resolve; });
                };
                window.armCompletionRead();
            });
            await slow.getByRole('button', { name: 'Complete Practice', exact: true }).click();
            for (const [index, [branch, gate]] of order.entries()) {
                await expect.poll(() => slow.evaluate(() => window.completionReads)).toBe(index + 1);
                assert.equal((await read(target)).aiContext?.mapValue.fields[branch], undefined);
                await slow.evaluate(gate => window['release' + gate](), gate);
                const readBranch = async () => (await read(target)).aiContext?.mapValue.fields[branch];
                await expect.poll(async () => !!(await readBranch())?.mapValue).toBe(true);
                lateBranches[branch] = await readBranch();
                await slow.evaluate(armNext => {
                    const release = window.releaseHeldRead;
                    if (armNext) window.armCompletionRead();
                    release();
                }, index === 0);
            }
        }
        let overlappingContext;
        if (scenario === 'context-during-completion' || competingEdit) {
            await slow.evaluate(() => {
                window.allowOtherTransactions = true;
                window.completionGate = new Promise(resolve => { window.releaseCompletion = resolve; });
            });
            try {
                await slow.getByRole('button', { name: 'Complete Practice', exact: true }).click();
                await expect.poll(() => slow.evaluate(() => !!window.completionRead)).toBe(true);
                if (contextRace) {
                    assert.equal((await read(target)).aiContext?.mapValue.fields.gameIntelligence, undefined);
                    await slow.evaluate(() => window.releasegamesGate());
                    await expect.poll(async () => Boolean((await read(target)).aiContext?.mapValue.fields.gameIntelligence)).toBe(true);
                    overlappingContext = (await read(target)).aiContext.mapValue.fields.gameIntelligence;
                } else {
                    const fields = scenario === 'plan-during-completion'
                        ? { blocks: savedBlocks }
                        : { attendance: map({ players: { arrayValue: { values: [player('new', 'absent')] } } }) };
                    await raw(':commit', JSON.stringify({ writes: [{
                        update: { name: root + '/' + target, fields },
                        updateMask: { fieldPaths: Object.keys(fields) }
                    }] }));
                }
            } finally {
                await slow.evaluate(() => window.releaseCompletion());
            }
            if (competingEdit) {
                await expect(slow.getByText('Failed to mark completed', { exact: true })).toBeVisible();
                const latest = await read(target);
                assert.deepEqual(latest.status, str('active'));
                if (scenario === 'plan-during-completion') assert.deepEqual(latest.blocks, savedBlocks);
                else assert.deepEqual(latest.attendance.mapValue.fields.players.arrayValue.values[0], player('new', 'absent'));
                await slow.close();
                console.log('Overlapping edit not replayed:', scenario);
                continue;
            }
        }
        let marked;
        if (scenario === 'saved-mark') {
            await button(slow, 'new', 'Absent').click();
            await expect(button(slow, 'new', 'Absent')).toHaveClass(/active-absent/);
            marked = await read(target);
        }
        if (scenario.startsWith('retire-')) {
            // Keep the unrelated background seed out of the retirement-only assertions.
            await expect.poll(async () => Boolean((await read(target)).aiContext?.mapValue.fields.gameIntelligence)).toBe(true);
            const beforeRetirement = await read(target);
            await slow.evaluate(() => {
                window.completionGate = new Promise((resolve, reject) => {
                    window.releaseCompletion = fail => {
                        window.completionGate = null;
                        if (fail) reject(new Error('Fixture: completion lookup rejected'));
                        else resolve();
                    };
                });
                window.finishedCompletion = window.completePractice();
            });
            await expect.poll(() => slow.evaluate(() => window.completionRead)).toBe(true);
            await slow.evaluate(async fail => {
                dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
                window.releaseCompletion(fail);
                await window.finishedCompletion;
                dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            }, scenario === 'retire-rejection');
            assert.deepEqual(await read(target), beforeRetirement);
            await expect(button(slow, 'new', 'Present')).toHaveAttribute('aria-disabled', 'false');
        }
        if (!twoSeeds && !overlappingContext) await slow.getByRole('button', { name: 'Complete Practice', exact: true }).click();
        await expect.poll(async () => (await read(target)).status, { message: scenario }).toEqual(str('completed'));
        const saved = await read(target);
        for (const [branch, value] of Object.entries(lateBranches)) {
            assert.deepEqual(saved.aiContext.mapValue.fields[branch], value);
        }
        if (twoSeeds) console.log('Two late seeds preserved after one completion tap:', scenario);
        if (scenario === 'context-after-completion') {
            assert.equal(saved.aiContext?.mapValue.fields.gameIntelligence, undefined);
            await slow.evaluate(() => window.releasegamesGate());
            await expect.poll(async () => Boolean((await read(target)).aiContext?.mapValue.fields.gameIntelligence)).toBe(true);
            const later = await read(target);
            assert.deepEqual(later.status, saved.status);
            assert.deepEqual(later.attendance, saved.attendance);
            assert.deepEqual(later.attendancePlayers, saved.attendancePlayers);
        }
        if (overlappingContext) assert.deepEqual(saved.aiContext.mapValue.fields.gameIntelligence, overlappingContext);
        assert.equal(await slow.evaluate(() => window.createCalls), 1);
        if (marked) {
            assert.deepEqual(saved.attendance, marked.attendance);
            assert.deepEqual(saved.attendancePlayers, int(0));
            assert.equal(commits, before + 1);
            await slow.close();
            continue;
        }
        assert.deepEqual(saved.attendancePlayers, int(1), 'Completed practice must keep the all-Present seed: ' + scenario);
        const attendance = saved.attendance.mapValue.fields;
        assert.deepEqual(attendance.players.arrayValue.values.map(r => r.mapValue.fields.status), [str('present')]);
        assert.deepEqual(attendance.rosterSize, int(1));
        assert.deepEqual(attendance.editedAt, { nullValue: null });
        assert.equal(commits, before);
        if (standalone) {
            await expect(slow.locator('#btn-mode-practice')).toBeVisible();
            await slow.click('#btn-mode-practice');
            await expect(button(slow, 'new', 'Absent')).toHaveAttribute('aria-disabled', 'false');
            await button(slow, 'new', 'Absent').click();
            await expect(button(slow, 'new', 'Absent')).toHaveClass(/active-absent/);
            assert.deepEqual((await read(target)).attendancePlayers, int(0));
            assert.equal(commits, before + 1);
            await slow.close();
            console.log('Late roster, no-tap save and first subsequent mark:', scenario);
            continue;
        }
        const { session, roster } = await slow.evaluate(async ({ dbUrl, teamId, id }) => {
            const { getPracticeSession, getPlayers } = await import(dbUrl);
            return { session: await getPracticeSession(teamId, id), roster: await getPlayers(teamId) };
        }, { dbUrl, teamId: team.slice(6), id });
        const { getPracticeAttendanceSummary, buildStaffPracticeAttendance } = scheduleAttendanceSelectors();
        assert.equal(getPracticeAttendanceSummary(session.attendance), '1/1 present');
        const staff = buildStaffPracticeAttendance(session, roster, { teamId: team.slice(6), id: event, practiceSessionId: id });
        assert.deepEqual([staff.checkedInCount, staff.rosterSize, staff.players[0].status], [1, 1, 'present']);
        await slow.close();
        console.log('Slow linked roster: completed without a tap, both Schedule views show 1/1:', scenario);
    }

    // Synthetic persisted transitions exercise the handlers, not browser cache admission.
    for (const restoreFirst of [false, true]) for (const reject of [false, true]) {
        const recovery = await context.newPage();
        const event = `restore-roster-${restoreFirst}-${reject}`;
        const target = team + '/practiceSessions/' + event;
        await create(target, { eventId: str(event), attendance: { nullValue: null } });
        await recovery.addInitScript(reject => {
            window.rosterReads = 0;
            window.delayOnlyRoster = true;
            window.rosterGate = new Promise((resolve, fail) => {
                window.releaseRoster = () => {
                    window.rosterGate = Promise.resolve();
                    if (reject) fail(new Error('Fixture: roster rejected while restoring'));
                    else resolve();
                };
            });
        }, reject);
        await recovery.goto(url.replace('eventId=event', 'eventId=' + event));
        await expectSessionId(recovery);
        await expect(recovery.locator('#attendance-status')).toHaveText('Loading attendance roster…');
        const before = commits;
        const transition = type => recovery.evaluate(type => {
            window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
        }, type);
        await transition('pagehide');
        if (restoreFirst) {
            await transition('pageshow');
            await expect(recovery.locator('#attendance-status')).toHaveText('Loading attendance roster…');
            await expect(recovery.locator('#attendance-list')).toHaveAttribute('aria-busy', 'true');
            assert.equal(await recovery.evaluate(() => window.rosterReads), 1);
        }
        await recovery.evaluate(() => window.releaseRoster());
        await expect.poll(() => recovery.evaluate(() => window.rosterSettled)).toBeGreaterThanOrEqual(1);
        if (!restoreFirst) await transition('pageshow');
        await recovery.click('#btn-mode-practice');
        if (restoreFirst && reject) {
            await expect(recovery.locator('#attendance-status')).toContainText('Could not load');
            await recovery.click('#attendance-refresh');
        }
        await expect(button(recovery, 'new', 'Absent')).toHaveAttribute('aria-disabled', 'false');
        await expect(recovery.locator('#attendance-list')).toHaveAttribute('aria-busy', 'false');
        assert.equal(await recovery.evaluate(() => window.rosterReads), restoreFirst && !reject ? 1 : 2);
        assert.equal(await recovery.evaluate(() => window.createCalls || 0), 0);
        assert.equal(commits, before);
        assert.deepEqual((await read(target)).attendance, { nullValue: null });
        await button(recovery, 'new', 'Absent').click();
        await expect(button(recovery, 'new', 'Absent')).toHaveClass(/active-absent/);
        await expect(recovery.locator('#attendance-count')).toHaveText('0 / 1 checked in');
        await expect(recovery.locator('#practice-attendance-summary')).toHaveText('Checked in: 0/1');
        assert.deepEqual((await read(target)).attendance.mapValue.fields.players.arrayValue.values[0].mapValue.fields.status, str('absent'));
        assert.equal(commits, before + 1);
        await recovery.close();
        console.log('Roster restored and marked:', { restoreFirst, reject });
    }
    await verifyRoles();
    console.log('Passed: phone, desktop, stale mark, reload, lost acknowledgement, typed raw reads', { reads, commits });
} finally {
    await browser.close();
    if (own.length) await raw(':commit', JSON.stringify({ writes: own.reverse().map(name => ({ delete: name })) }));
}

// Use the real Schedule selectors without booting a second app or Firebase client.
function scheduleAttendanceSelectors() {
    const source = readFileSync('apps/app/src/lib/scheduleService.ts', 'utf8');
    const names = ['compactString', 'normalizePlayerName', 'normalizePlayerNumber', 'isActiveRosterPlayer',
        'hasRecordedAttendance', 'getPracticeAttendanceSummary', 'getPracticePacketSessionId',
        'normalizePracticeAttendanceStatus', 'buildStaffPracticeAttendance'];
    const functions = names.map(name => {
        const match = source.match(new RegExp('^(?:export )?(function ' + name + '\\([\\s\\S]*?^})', 'm'));
        assert.ok(match, 'Missing Schedule selector or dependency: ' + name);
        return match[1];
    });
    return new Function(stripTypeScriptTypes(functions.join('\n')) +
        '\nreturn { getPracticeAttendanceSummary, buildStaffPracticeAttendance };')();
}

async function verifyRoles() {
    async function account(method, payload, admin = false) {
        const res = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=demo-key', {
            method: 'POST', redirect: 'error', body: JSON.stringify(payload),
            headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: 'Bearer owner' } : {}) }
        });
        assert.ok(res.ok, method);
        return res.json();
    }
    for (const role of ['legacy', 'listed', 'global', 'parent', 'second-parent', 'player', 'scorekeeper',
        'streamer', 'volunteer', 'coach', 'other-team', 'unverified', 'new', 'visitor']) {
        const id = randomUUID(), target = 'teams/' + id;
        const credentials = { email: id + '@example.invalid', password: randomUUID(), returnSecureToken: true };
        const { localId } = await account('signUp', credentials);
        if (role !== 'unverified') await account('update', { localId, emailVerified: true }, true);
        const { idToken } = await account('signInWithPassword', credentials);
        const writable = ['legacy', 'listed', 'global'].includes(role);
        const parent = role.endsWith('parent');
        await create('users/' + localId, {
            isAdmin: { booleanValue: role === 'global' }, role: str(role),
            parentTeamIds: { arrayValue: { values: parent ? [str(id)] : [] } }
        });
        await create(target, {
            ownerId: str(role === 'legacy' ? '' : 'other'),
            ownerEmail: str(role === 'legacy' ? credentials.email : ''),
            adminEmails: { arrayValue: { values: ['unverified', 'listed'].includes(role) ? [str(credentials.email)] : [] } }
        });
        if (role === 'other-team') await create('teams/' + randomUUID(), { ownerId: str(localId) });
        const existing = target + '/practiceSessions/old';
        await create(existing, { attendancePlayers: int(0) });
        const docName = root + '/' + existing;
        async function attempt(method, payload, allowed) {
            const res = await fetch(endpoint + ':' + method, {
                method: 'POST', redirect: 'error', body: JSON.stringify(payload),
                headers: { 'Content-Type': 'application/json', ...(role === 'visitor' ? {} : { Authorization: 'Bearer ' + idToken }) }
            });
            const result = await res.json();
            if (allowed) assert.equal(res.status, 200, role + method);
            else assert.ok([401, 403].includes(res.status) || result[0]?.error?.status === 'PERMISSION_DENIED', role + method + res.status);
        }
        await attempt('batchGet', { documents: [docName] }, writable || parent);
        const [{ found }] = await raw(':batchGet', JSON.stringify({ documents: [docName] }));
        await attempt('commit', { writes: [{ update: { name: docName, fields: { attendancePlayers: int(1) } },
            updateMask: { fieldPaths: ['attendancePlayers'] }, currentDocument: { updateTime: found.updateTime } }] }, writable);
        assert.deepEqual((await read(existing)).attendancePlayers, int(writable ? 1 : 0));
        const next = root + '/' + target + '/practiceSessions/new';
        await attempt('commit', { writes: [{ update: { name: next, fields: { status: str('draft') } },
            currentDocument: { exists: false } }] }, writable);
        if (writable) own.push(next);
    }
    console.log('Passed: 14 role cases for exact read, masked update and create');
}
