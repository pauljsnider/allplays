// After app:build and stage:pages -- <directory>:
// npx firebase emulators:exec --config firebase.game-day-emulator.json --only auth,firestore --project demo-classic-review "node tests/integration/classic-review.mjs <directory>"
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createFinalGameCorrection } from '../../functions/final-game-correction.cjs';
import { createVerifiedEmailSensitiveActionGuard } from '../../functions/verified-email-policy.cjs';

const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const admin = require('firebase-admin');
const { https } = require('firebase-functions/v1');
const express = require('express');
const projectId = 'demo-classic-review';
const { FIRESTORE_EMULATOR_HOST: store, FIREBASE_AUTH_EMULATOR_HOST: authHost } = process.env;
for (const address of [store, authHost]) assert.match(address, /^127\.0\.0\.1:\d+$/);
const root = process.argv[2];
assert(root);
const read = path => readFileSync(root + path, 'utf8');
const instance = admin.initializeApp({ projectId });
const firestore = admin.firestore();
const getAuth = () => admin.auth();
const HttpsError = https.HttpsError;
const service = createFinalGameCorrection({
    enabled: true, getSigningKey: () => randomKey, getAuth, firestore, HttpsError,
    assertSensitiveEmailVerified: createVerifiedEmailSensitiveActionGuard({ firestore, HttpsError, configuredMode: 'enforce' })
});
const randomKey = randomUUID();
const teamId = randomUUID(), gameId = randomUUID();
const email = randomUUID() + '@example.invalid', password = randomUUID();
const app = express();
const calls = [], assets = [];
// Keep the staged CSP intact. Proxy emulator traffic on this origin.
app.use((req, res, next) => {
    const target = /^\/(identitytoolkit|securetoken)\.googleapis\.com\//.test(req.path) ? authHost :
        /^\/(google.firestore.v1.Firestore|v1\/projects)/.test(req.path) ? store : null;
    if (!target) return next();
    const proxy = request('http://' + target + req.url, { method:req.method, headers:{ ...req.headers, host:target } }, response => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
    });
    proxy.on('error', () => res.destroy());
    res.on('close', () => proxy.destroy());
    req.pipe(proxy);
});
app.use(express.json());
app.post('/' + projectId + '/us-central1/beginFinalGameCorrection', https.onCall((data, context) => {
    calls.push(data);
    return service.begin(data, context);
}));
let phase = 'previous';
const previous = path => execFileSync('git', ['show', '4d3faaf9e:' + path], { encoding: 'utf8' });
const oldPage = previous('game.html');
const candidate = read('/game.html');
const flag = candidate.match(/launch-features.js\?v=\d+/)[0];
const prior = previous('js/launch-features.js');
// Prime the historical module without caching it under the candidate's URL.
const priorFlag = '/js/launch-features.js?v=3';
assert.notEqual(priorFlag, '/js/' + flag);
const bootstrap = candidate.match(/firebase.js\?v=\d+/)[0];
app.use((req, res, next) => {
    res.set('Content-Security-Policy', "default-src 'self' 'unsafe-inline' data:; connect-src 'self' http://" + store + ' http://' + authHost);
    res.set('Cache-Control', req.query.v ? 'public,max-age=3600,immutable' : 'no-store');
    assets.push(req.url);
    if (req.path === '/game.html') return res.type('html').send(phase === 'previous' ? oldPage :
        phase === 'enabled' ? candidate.replace(flag, 'launch-features.js?v=99999999') : candidate);
    if (req.path === '/away') return res.type('html').send('<h1>Schedule</h1>');
    if (!req.path.endsWith('.js')) return next();
    res.type('js');
    switch (req.path) {
        case '/js/launch-features.js':
            return res.send(phase === 'previous' ? prior : phase === 'enabled'
                ? read(req.path).replace('CORRECTIONS_ENABLED = false', 'CORRECTIONS_ENABLED = true') : read(req.path));
        case '/js/auth.js':
            return res.send("import {auth,onAuthStateChanged} from './" + bootstrap +
                "'; export function checkAuth(callback){onAuthStateChanged(auth,callback)}");
        case '/js/firebase-images.js':
            return res.send('export const imageStorage = {}, ensureImageAuth = () => {}, requireImageAuth = ensureImageAuth;');
        case '/js/telemetry.js': return res.send('');
        case '/js/firebase.js':
            return res.send(read(req.path)
                .replace('await resolvePrimaryFirebaseConfig()', JSON.stringify({ projectId, apiKey:'demo', storageBucket: projectId+'.appspot.com' }))
                .replace('initializePrimaryAppCheck(app)', 'Promise.resolve()') + `
                import { connectFirestoreEmulator } from './vendor/firebase-firestore.js';
                import { connectFunctionsEmulator } from './vendor/firebase-functions.js';
                import { connectAuthEmulator, inMemoryPersistence } from './vendor/firebase-auth.js';
                connectAuthEmulator(auth, location.origin, {disableWarnings:true});
                connectFirestoreEmulator(db, '127.0.0.1', Number(location.port));
                connectFunctionsEmulator(functions, '127.0.0.1', Number(location.port));
                await auth.setPersistence(inMemoryPersistence);
                await signInWithEmailAndPassword(auth, '${email}', '${password}');
            `);
        default: next();
    }
});
app.use(express.static(root, { cacheControl: false }));
const server = app.listen(0, '127.0.0.1');
const created = [];
let browser, user;
try {
    user = await getAuth().createUser({ email, password, emailVerified: true });
    const team = 'teams/' + teamId, game = team + '/games/' + gameId;
    for (const [path, data] of [
        [team, { name: 'Comets', ownerId: user.uid, sport: 'Basketball', active: true }],
        [game, { opponent: 'Rockets', status:'completed', statTrackerConfigId:'cfg', date: new Date(), homeScore: 38, awayScore: 42, isHome: false, scoreOrientation:'venue' }],
        [team + '/players/p1', { name:'Player One', number:'3', active:true }],
        [team + '/statTrackerConfigs/cfg', { name:'Basketball', columns:['PTS'], statDefinitions:[
            {id:'pts',label:'PTS',scope:'player',visibility:'public'},
            {id:'effort',label:'EFFORT',scope:'player',visibility:'private'},
            {id:'turnovers',label:'TURNOVERS',scope:'team',visibility:'public'}
        ] }],
        [game + '/aggregatedStats/p1', { stats: { pts: 9, retired_count: 11 } }],
        [game + '/privatePlayerStats/p1', { stats: { effort: 7 } }],
        [game + '/teamStats/team', { stats: { turnovers: 4 } }]
    ]) {
        const ref = firestore.doc(path);
        await ref.create(data);
        created.push(ref);
    }
    const versions = async () => (await firestore.getAll(...created)).map(doc => doc.updateTime);
    const before = await versions();
    browser = await chromium.launch({ ignoreDefaultArgs: ['--disable-back-forward-cache'] });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const url = origin + '/game.html#teamId=' + teamId + '&gameId=' + gameId;
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', () => errors.push('page error'));
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = { FINAL_GAME_CORRECTIONS_ENABLED:true };
        window.addEventListener('pageshow', e => window.persisted = e.persisted);
    });
    const trigger = page.getByText('Reopen for correction', {exact:true});
    const dialog = page.locator('dialog[open]');
    const load = async target => {
        await target.goto(url);
        await expect(target.locator('#report-freshness')).toContainText('Final', {timeout:15000});
    };
    await load(page);
    await page.evaluate(path => import(path), priorFlag);
    await page.reload();
    await expect(page.locator("#report-freshness")).toContainText("Final", {timeout:10000});
    await page.evaluate(path => import(path), priorFlag);
    assert.equal(assets.filter(path => path === priorFlag).length, 1);
    phase = 'enabled';
    await page.reload();
    await expect(page.locator("#report-freshness")).toContainText("Final", {timeout:10000});
    assert(assets.includes('/js/launch-features.js?v=99999999'));
    assert(assets.includes('/js/' + candidate.match(/final-game-correction.js\?v=\d+/)[0]));
    await trigger.click({timeout:10000});
    await expect(dialog.getByText('Cancel')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    assert.deepEqual(calls, []);
    assert.deepEqual(await versions(), before);
    await trigger.click();
    await dialog.getByText('Reopen',{exact:true}).click();
    await expect(dialog).toContainText('Team: 42');
    await expect(dialog).toContainText('Opponent: 38');
    await expect(dialog).toContainText('pts: 9');
    await dialog.getByText('Discard').click();
    assert.deepEqual(calls, [{teamId,gameId}]);
    assert.deepEqual(await versions(), before);
    const checkEditors = async value => {
        for (const [prefix, key, count] of [['stats','pts',value],['team-stats','turnovers',value+1]]) {
            await page.locator('#edit-' + prefix + '-btn').click({timeout:6000});
            await page.locator('[data-' + (prefix === 'stats' ? '' : 'team-') + 'stat-field="' + key + '"]').fill(String(count));
            await page.locator('#' + prefix + '-save-btn').click();
            await expect(page.locator('#' + prefix + '-editor-panel')).toBeHidden();
        }
        await page.reload();
        for (const [prefix, key, count] of [['stats','pts',value],['team-stats','turnovers',value+1]]) {
            await page.locator('#edit-' + prefix + '-btn').click({timeout:6000});
            await expect(page.locator('[data-' + (prefix === 'stats' ? '' : 'team-') + 'stat-field="' + key + '"]')).toHaveValue(String(count));
            await page.locator('#' + prefix + '-cancel-btn').click();
        }
        const stats = async path => (await firestore.doc(game + path).get()).data().stats;
        assert.equal((await stats('/aggregatedStats/p1')).pts, value);
        assert.equal((await stats('/aggregatedStats/p1')).retired_count, 11);
        assert.equal((await stats('/privatePlayerStats/p1')).effort, 7);
        assert.equal((await stats('/teamStats/team')).turnovers, value+1);
    };
    await checkEditors(17);
    const edited = await versions();
    await trigger.click();
    await dialog.getByText('Reopen',{exact:true}).click();
    await expect(dialog).toContainText('effort: 7');
    await expect(dialog).toContainText('pts: 17');
    await expect(dialog).toContainText('turnovers: 18');
    await expect(dialog).not.toContainText('retired_count');
    await page.evaluate(() => {
        const now = Date.now;
        Date.now = () => now()+901000;
        document.dispatchEvent(new Event('visibilitychange'));
        Date.now = now;
    });
    await expect(dialog).toContainText('Review expired');
    await expect(dialog).not.toContainText('effort: 7');
    await dialog.getByText('Discard').click();
    assert.deepEqual(await versions(), edited);
    await page.evaluate(async bootstrap => {
        const {db} = await import('/js/'+bootstrap);
        const {disableNetwork} = await import('/js/vendor/firebase-firestore.js');
        await disableNetwork(db);
    }, bootstrap);
    await expect(trigger).toHaveCount(0);
    await page.reload();
    await expect(trigger).toBeVisible();
    await firestore.doc(team).update({ownerId:'other'});
    await expect(trigger).toHaveCount(0);
    await firestore.doc(team).update({ownerId:user.uid});
    const offBefore = await versions();
    phase = 'off';
    assets.length = 0;
    await page.reload();
    await expect(page.locator("#report-freshness")).toContainText("Final", {timeout:10000});
    await expect(page.locator('#report-freshness')).toContainText('Final');
    await expect(trigger).toHaveCount(0);
    const cold = await browser.newPage();
    await load(cold);
    await expect(cold.locator('#correction-entry')).toHaveCount(0);
    assert.equal(assets.filter(path => path.endsWith(flag)).length, 2);
    assert(!assets.some(path => path.includes('final-game-correction')));
    assert.equal(calls.length, 2);
    assert.deepEqual(await versions(), offBefore);
    await checkEditors(21);
    assert.deepEqual(errors, []);
    await cold.close();

    // Compare real rules and callable decisions, including a trimmed alias
    // accepted by the service but intentionally not by the Classic action.
    const checkAccess = async () => page.evaluate(async ({ bootstrap, teamId, gameId }) => {
        const {db, doc, functions, httpsCallable} = await import('/js/'+bootstrap);
        const {getDocFromServer} = await import('/js/vendor/firebase-firestore.js');
        const allowed = task => task.then(() => true, error => {
            if (!error.code.endsWith('permission-denied')) throw error;
            return false;
        });
        return [
            await allowed(getDocFromServer(doc(db,'teams',teamId,'games',gameId,'privatePlayerStats','p1'))),
            await allowed(httpsCallable(functions,'beginFinalGameCorrection')({teamId,gameId}))
        ];
    }, {bootstrap,teamId,gameId});
    for (const [grant, rules, begin] of [
        [{ownerId:'other',adminEmails:[' '+email+' ']},true,true],
        [{ownerId:'',ownerEmail:email},true,true],
        [{ownerId:'',ownerEmail:' '+email+' '},false,true],
        [{ownerId:null,ownerEmail:email},false,false],
        [{ownerId:'other',ownerEmail:email},false,false],
        [{ownerId:'other'},false,false],
    ]) {
        await firestore.doc(team).set({name:'Comets',sport:'Basketball',active:true,...grant});
        const priorVersions = await versions();
        assert.deepEqual(await checkAccess(), [rules,begin]);
        assert.deepEqual(await versions(), priorVersions);
    }
    console.log('Classic review: enabled, warm and cold off passed');
} finally {
    await browser?.close();
    server.close();
    for (const ref of created.reverse()) await ref.delete();
    if (user) await getAuth().deleteUser(user.uid);
    await instance.delete();
}
