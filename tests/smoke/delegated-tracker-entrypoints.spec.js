import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

const TRACKERS = [
    {
        label: 'live scorekeeper',
        path: '/track-live.html#teamId=team-1&gameId=game-1',
        ready: '#game-title',
        readyText: 'vs. Rockets'
    },
    {
        label: 'stat sheet scorekeeper',
        path: '/track-statsheet.html#teamId=team-1&gameId=game-1',
        ready: '#game-title',
        readyText: 'vs. Rockets'
    },
    {
        label: 'mobile live scorekeeper',
        path: '/live-tracker.html#teamId=team-1&gameId=game-1',
        ready: '#game-subtitle',
        readyText: 'Private Comets vs. Rockets'
    }
];

const LEGACY_ENGINE_TRACKERS = [
    {
        label: 'standard stat tracker',
        path: '/track.html#teamId=team-1&gameId=game-1',
        ready: '#game-title',
        readyText: 'vs. Rockets'
    },
    TRACKERS[0]
];

function buildDbStub({ scorekeeping, gameStatus = 'scheduled', sport = 'Basketball', trackingEngine = null,
    opponent = 'Rockets', homeScore = 0, awayScore = 0, columns = ['PTS'], scoringColumn, delayHydration = false }) {
    const config = delayHydration
        ? { id: 'config-1', columns: ['SHOTS'],
            statDefinitions: [{ id: 'effort', label: 'Effort', scope: 'player', visibility: 'private' }] }
        : { id: 'config-1', name: `${sport} standard`, baseType: sport, columns, scoringColumn };
    return `
const holdHydration = name => {
    const held = window.held ??= new Set();
    if (held.has(name)) return;
    held.add(name);
    return window.holdQueue = (window.holdQueue || Promise.resolve()).then(() => new Promise(resolve => {

    window.pendingTrackerRead = { name, release: resolve };
    }));
};
const team = {
    id: 'team-1',
    name: 'Private Comets',
    sport: ${JSON.stringify(sport)},
    isPublic: false,
    isDelegatedTeamContext: true,
    delegatedAccess: { full: false, scorekeeping: ${scorekeeping}, streaming: false },
    teamPermissions: {
        scorekeeping: { mode: 'all_confirmed', memberIds: [] }
    }
};

export async function getGameDayTeamContext() {
    window.__DELEGATED_TEAM_CONTEXT_COUNT__ = (window.__DELEGATED_TEAM_CONTEXT_COUNT__ || 0) + 1;
    return team;
}
export async function getTeams() { return []; }
export async function getTeam() {
    window.__CANONICAL_TEAM_READ_COUNT__ = (window.__CANONICAL_TEAM_READ_COUNT__ || 0) + 1;
    throw Object.assign(new Error('Canonical team read denied'), { code: 'permission-denied' });
}
export async function getGame() {
    if (window.resetGame) return window.resetGame;
    return {
        id: 'game-1',
        opponent: ${JSON.stringify(opponent)},
        homeScore: ${homeScore},
        awayScore: ${awayScore},
        date: '2026-08-10T19:00:00.000Z',
        status: '${gameStatus}',
        liveStatus: '${gameStatus}',
        trackingEngine: ${JSON.stringify(trackingEngine)},
        statTrackerConfigId: 'config-1',
        opponentStats: ${delayHydration ? '{ opp1: { name: "Riley", number: "7", shots: 4 } }' : '{}'}
    };
}
export async function getLiveEvents() { return []; }
export async function getPlayers() { return [{ id: 'player-1', name: 'Avery', number: '4' }]; }
export async function getConfigs() {
    if (${delayHydration}) await holdHydration('config');
    return [${JSON.stringify(config)}];
}
export async function getMyRsvp() { return { userId: 'helper-1', response: 'going' }; }
export async function logStatEvent() {}
export async function updatePlayerStats() {}
export async function updateGame() {}
export async function deleteDoc() {}
export async function uploadStatSheetPhoto() { return { url: 'https://example.com/sheet.jpg', paths: [] }; }
export async function deleteUploadedMediaObjects() {}
export async function broadcastLiveEvent() {}
export async function setGameLiveStatus() {}
export async function postLiveChatMessage() {}
export function subscribeLiveChat() { return () => {}; }
export function collection(_db, path) { return { path }; }
export function query(ref) { return ref; }
export async function getDocs(ref) {
    if (${delayHydration}) {
        const name = ref.path.split('/').at(-1);
        if (name === 'events') {
            window.trackerEventReads = (window.trackerEventReads || 0) + 1;
            return { size: 1 };
        }
        await holdHydration(name);
    }
    return { docs: [], size: 0, empty: true, forEach() {} };
}
`;
}

const UTILS_STUB = `
export function renderHeader() {}
export function renderFooter() {}
export function getUrlParams() {
    const raw = window.location.hash.startsWith('#')
        ? window.location.hash.slice(1)
        : window.location.search.slice(1);
    return Object.fromEntries(new URLSearchParams(raw));
}
export function escapeHtml(value) { return String(value ?? ''); }
export function formatDate(value) { return String(value ?? '').slice(0, 10); }
`;

const AUTH_STUB = `
export function checkAuth(callback) {
    callback({ uid: 'helper-1', email: 'helper@example.com' });
}
`;

const FIREBASE_STUB = `
export const db = {};
export async function getCountFromServer(query) {
    const count = query.path.endsWith('/events') && window.held && !window.resetGame ? 1 : 0;
    return { query, data: () => ({ count }) };
}
export const auth = { currentUser: { uid: 'helper-1', email: 'helper@example.com' } };
export function onAuthStateChanged(instance, callback) { callback(instance.currentUser); }
export function query(ref) { return ref; }
export function limit(count) { return count; }
export function documentId() { return "__name__"; }
export function startAfter(row) { return row; }
export function writeBatch() { return { set() {}, update() {}, delete() {}, commit: async () => {} }; }
export function doc(_db, ...parts) { return { path: parts.join('/') }; }
async function classicRead(ref) {
    if (/\\/(aggregatedStats|privatePlayerStats)\\//.test(ref.path)) {
        return { ref, id: ref.path.split('/').at(-1), exists: () => false, data: () => undefined,
            metadata: { fromCache: false, hasPendingWrites: false } };
    }
    return (await import('/js/vendor/firebase-firestore.js')).getDocFromServer(ref);
}
export async function setDoc() {}
export async function runTransaction() { throw new Error('Unexpected transaction in boot-only fixture'); }
export async function addDoc() { return { id: 'event-1' }; }
export function onSnapshot() { return () => {}; }
export function orderBy() { return {}; }
export function serverTimestamp() { return 'server-timestamp'; }
`;

test.beforeEach(async ({ page }) => {
    await page.route('https://cdn.tailwindcss.com/**', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'window.tailwind = window.tailwind || {};'
    }));
    await page.route(/\/js\/telemetry\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: ''
    }));
    await page.route(/\/js\/utils\.js(?:\?v=\d+)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: UTILS_STUB }));
    await page.route(/\/js\/auth\.js(?:\?v=\d+)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: AUTH_STUB }));
    await page.route(/\/js\/firebase\.js(?:\?v=\d+)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: FIREBASE_STUB }));
    await page.route(/\/js\/firebase-images\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'export async function ensureImageAuth() { return {}; } export function getImageAuthError() { return null; }'
    }));
    await page.route(/\/js\/team-admin-banner\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'export function renderTeamAdminBanner() {}'
    }));
    await page.route(/\/js\/vendor\/firebase-app\.js$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'export function getApp() { return {}; }'
    }));
    await page.route(/\/js\/vendor\/firebase-firestore\.js$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
            export function serverTimestamp() { return 'server-timestamp'; }
            const metadata = { fromCache: false, hasPendingWrites: false };
            function snap(ref, data) {
                return { metadata, ref, id: ref.path.split('/').at(-1), data: () => data, exists: () => !!data };
            }
            export async function getDocFromServer(ref) {
                if (window.holdClassic) {
                    window.holdClassic = false;
                    await new Promise(resolve => { window.releaseClassic = resolve; });
                }
                const db = await import('/js/db.js');
                return snap(ref, ref.path.includes('/statTrackerConfigs/') ? (await db.getConfigs())[0] : await db.getGame());
            }
            export async function getDocsFromServer(query) {
                const { size } = await (await import('/js/db.js')).getDocs(query);
                const docs = size && !window.resetGame ? [snap({ path: query.path + '/old' }, {})] : [];
                return { query, metadata, docs, size: docs.length, empty: !docs.length };
            }`
    }));
    await page.route(/\/js\/firebase-ai\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'export class GoogleAIBackend {} export const Schema = {}; export function getAI() { return {}; } export function getGenerativeModel() { return {}; }'
    }));
});

async function installScenario(page, scenario) {
    await page.route(/\/js\/db\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: buildDbStub(scenario)
    }));
}

for (const action of ['resetBtn', 'startBtn']) {
    test(`standard tracker blocks ${action} until hydration finishes`, async ({ page, baseURL }) => {
        await page.route('https://www.googletagmanager.com/**', route => route.abort());
        await installScenario(page, { scorekeeping: true, delayHydration: true });
        await page.route(/\/js\/track-finish\.js(?:\?v=\d+)?$/, route => route.fulfill({
            contentType: 'application/javascript',
            body: `
                export async function resetStandardTrackerData({ resetEventId, resetAt }) {
                    window.trackerResets = (window.trackerResets || 0) + 1;
                    return window.resetGame = { ...await (await import('/js/db.js')).getGame(), liveResetEventId: resetEventId,
                        liveResetAt: resetAt, summary: '', status: 'scheduled', homeScore: 0, awayScore: 0, opponentStats: {} };
                }
                export async function commitStandardTrackerFinishData() {
                    throw new Error('Unexpected Finish');
                }
            `
        }));
        const dialogs = [];
        page.on('dialog', async dialog => {
            dialogs.push(dialog.message());
            await dialog.accept();
        });
        await page.goto(`${baseURL}${LEGACY_ENGINE_TRACKERS[0].path}`, { waitUntil: 'domcontentloaded' });
        const tracker = page.locator('#standard-tracker');
        for (const stage of ['config', 'aggregatedStats', 'privatePlayerStats']) {
            await expect.poll(() => page.evaluate(() => window.pendingTrackerRead?.name)).toBe(stage);
            await expect(page.locator('#game-title')).toHaveText('Loading...');
            await expect(page.locator('#statsTableBody tr')).toHaveCount(0);
            // Programmatic click bypasses inert, exercising the handler guard too.
            await page.locator(`#${action}`).evaluate(button => button.click());
            expect(await page.evaluate(() => window.trackerResets || 0)).toBe(0);
            expect(await page.evaluate(() => window.trackerEventReads || 0)).toBe(0);
            expect(dialogs).toEqual([]);
            await expect(tracker).toHaveJSProperty('inert', true);
            await page.evaluate(() => window.pendingTrackerRead.release());
        }

        const count = page.locator('#stat-opp1-shots');
        await expect(count).toHaveText('4');
        await expect(tracker).toHaveJSProperty('inert', false);
        await page.locator(`#${action}`).click();
        await expect(count).toHaveText('0');
        await expect(tracker).toHaveJSProperty('inert', false);
        expect(await page.evaluate(() => window.trackerResets)).toBe(1);
        expect(dialogs).toEqual([action === 'resetBtn'
            ? expect.stringContaining('Reset timer and clear all stats')
            : expect.stringContaining('Starting fresh will clear them')]);
        const name = page.locator('#opponentTableBody').getByPlaceholder('Player name...');
        await expect(name).toHaveValue('Riley');
        await expect(name).toBeEditable();
    });
}

for (const tracker of TRACKERS) {
    test(`RSVP-confirmed member boots the ${tracker.label} through the bounded grant`, async ({ page, baseURL }) => {
        await installScenario(page, { scorekeeping: true });
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));

        await page.goto(`${baseURL}${tracker.path}`, { waitUntil: 'domcontentloaded' });

        expect(pageErrors).toEqual([]);
        await expect(page.locator(tracker.ready)).toHaveText(tracker.readyText);
        await expect.poll(() => page.evaluate(() => window.__DELEGATED_TEAM_CONTEXT_COUNT__ || 0)).toBe(tracker === TRACKERS[0] ? 3 : 1);
        await expect.poll(() => page.evaluate(() => window.__CANONICAL_TEAM_READ_COUNT__ || 0)).toBe(0);
    });

    for (const [scenarioLabel, scenario] of [
        ['missing', { scorekeeping: false }],
        ['terminal-game', { scorekeeping: false, gameStatus: 'completed' }]
    ]) {
        test(`${scenarioLabel} grant denies the ${tracker.label}`, async ({ page, baseURL }) => {
            await installScenario(page, scenario);
            const dialogs = [];
            page.on('dialog', async (dialog) => {
                dialogs.push(dialog.message());
                await dialog.accept();
            });

            await page.goto(`${baseURL}${tracker.path}`, { waitUntil: 'domcontentloaded' });

            await expect.poll(() => dialogs).toContain('You do not have scorekeeping access for this game.');
            await expect(page).toHaveURL(/\/team\.html#teamId=team-1$/);
        });
    }
}

for (const [sport, trackingEngine] of [
    ['Soccer', 'legacy'],
    ['Basketball', 'standard'],
    ['Baseball', 'legacy-v1'],
    ['Baseball', 'classic']
]) {
    for (const tracker of LEGACY_ENGINE_TRACKERS) {
        test(`${sport} ${trackingEngine} boots the ${tracker.label} as a recognized legacy workflow`, async ({ page, baseURL }) => {
            await installScenario(page, { scorekeeping: true, sport, trackingEngine });
            const pageErrors = [];
            page.on('pageerror', (error) => pageErrors.push(error.message));

            await page.goto(`${baseURL}${tracker.path}`, { waitUntil: 'domcontentloaded' });
            await page.locator(tracker.ready).waitFor({ state: 'visible' });

            expect(pageErrors).toEqual([]);
            await expect(page.locator(tracker.ready)).toHaveText(tracker.readyText);
        });
    }
}

for (const tracker of LEGACY_ENGINE_TRACKERS) {
    test(`unknown engines fail the ${tracker.label} closed before mutable state loads`, async ({ page, baseURL }) => {
        await installScenario(page, { scorekeeping: true, sport: 'Soccer', trackingEngine: 'future-engine' });
        await page.route(/\/edit-schedule\.html(?:\?.*)?$/, (route) => route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<!doctype html><title>Schedule</title>'
        }));
        const dialogs = [];
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        page.on('dialog', async (dialog) => {
            dialogs.push(dialog.message());
            await dialog.accept();
        });

        await page.goto(`${baseURL}${tracker.path}`, { waitUntil: 'domcontentloaded' });
        await expect.poll(() => dialogs).toContain('This game uses a newer scoring engine that this tracker cannot edit.');

        expect(pageErrors).toEqual([]);
        await expect(page).toHaveURL(/\/edit-schedule\.html#teamId=team-1$/);
    });
}

for (const [width, nameKind, opponent] of [
    [390, '64 unbroken characters', 'W'.repeat(64)],
    [640, '32 spaced characters', 'Northwest Regional Academy Lions'],
    [640, '32 unbroken characters', 'W'.repeat(32)],
    [768, '64 unbroken characters', 'W'.repeat(64)],
    [1024, '64 unbroken characters', 'W'.repeat(64)],
    [1280, '100 unbroken characters', 'W'.repeat(100)],
    [1440, '100 unbroken characters', 'W'.repeat(100)],
    [1920, 'a short name', 'Rockets']
]) {
    test(`standard tracker keeps scores and Finish usable at ${width}px with ${nameKind}`, async ({ page, baseURL }, testInfo) => {
        await page.route('https://www.googletagmanager.com/**', (route) => route.abort());
        await page.setViewportSize({ width, height: 800 });
        const tracker = LEGACY_ENGINE_TRACKERS[0];
        const title = page.locator(tracker.ready);
        const home = page.locator('#home-score');
        const away = page.locator('#away-score');
        const finish = page.getByRole('button', { name: 'Finish', exact: true });
        const modal = page.locator('#finish-modal');
        const cancel = modal.getByRole('button', { name: 'Cancel', exact: true });

        for (const [homeScore, awayScore] of [[0, 0], [101, 100]]) {
            await installScenario(page, { scorekeeping: true, opponent, homeScore, awayScore });
            if (homeScore === 0) {
                await page.goto(`${baseURL}${tracker.path}`, { waitUntil: 'domcontentloaded' });
            } else {
                await page.reload({ waitUntil: 'domcontentloaded' });
            }
            await expect(title).toHaveText(`vs. ${opponent}`);
            await expect(home).toHaveText(String(homeScore));
            await expect(away).toHaveText(String(awayScore));

            const layout = await title.evaluate((element) => {
                const row = element.parentElement.parentElement;
                const titleBox = element.getBoundingClientRect();
                const homeBox = row.querySelector('#home-score').getBoundingClientRect();
                const awayBox = row.querySelector('#away-score').getBoundingClientRect();
                return {
                    titleFits: element.scrollWidth <= element.clientWidth,
                    titleClearOfScore: titleBox.right < homeBox.left,
                    scoreOnOneLine: homeBox.top === awayBox.top,
                    scoreInsideRow: awayBox.right <= row.getBoundingClientRect().right,
                    noPageOverflow: document.documentElement.scrollWidth === window.innerWidth
                };
            });
            expect(layout).toEqual({
                titleFits: true,
                titleClearOfScore: true,
                scoreOnOneLine: true,
                scoreInsideRow: true,
                noPageOverflow: true
            });
            await expect(finish).toBeInViewport({ ratio: 1 });

            if ((width === 390 || width === 1024) && homeScore === 101) {
                await testInfo.attach('scoreboard', {
                    body: await finish.locator('../..').screenshot(),
                    contentType: 'image/png'
                });
            }
            for (const activate of [() => finish.click(), () => finish.press('Enter')]) {
                await activate();
                await expect(modal.getByRole('heading', { name: 'Finish Game' })).toBeVisible();
                await expect(modal.locator('#finalHomeScore')).toHaveValue(String(homeScore));
                await expect(modal.locator('#finalAwayScore')).toHaveValue(String(awayScore));
                await cancel.click();
                await expect(modal).toBeHidden();
            }
            await page.unroute(/\/js\/db\.js(?:\?v=\d+)?$/);
        }
    });
}

const renderSummary = readFileSync(new URL('../../game.html', import.meta.url), 'utf8')
    .match(/function renderReportSummary\(summaryDiv, game, team\) \{[\s\S]*?^        \}/m)[0];

for (const [tracker, finish, save, email] of [
    ['track', '#finish-btn', '#finish-form button[type=submit]', '#sendEmailCheckbox'],
    ['track-basketball', '#finish-tab', '#finish-save', '#finish-send-email'],
    ['track-live', '#finish-btn', '#finish-form button[type=submit]', '#sendEmailCheckbox']
]) {
    const cases = [[390, 'preserve'], [1280, 'clear'], [390, 'replace'], [1280, 'withdraw'],
        [1280, 'preserve missing'], [390, 'preserve blank']];
    if (tracker === 'track-live') cases.push([390, 'retry after follow-up']);
    for (const [width, action] of cases) {
        test(`${tracker} can ${action} the report summary at ${width}px`, async ({ page }) => {
            await page.setViewportSize({ width, height: 800 });
            await page.route('https://www.googletagmanager.com/**', route => route.abort());
            // Use a full-access synthetic team, not a delegated Live completion.
            const initial = { summary: 'Earlier recap', status: 'scheduled' };
            await page.addInitScript(({ game, action }) => {
                window.fixtureGame = JSON.parse(sessionStorage.getItem('review-game')) || game;
                window.finishAttempts = [];
                window.finishCase = action;
                window.ALLPLAYS_ENABLE_AI_SUMMARY = true;
            }, { game: initial, action });
            await page.route(/\/js\/firebase-ai\.js(?:\?v=\d+)?$/, route => route.fulfill({
                contentType: 'application/javascript',
                body: `export class GoogleAIBackend {}
export const getAI = () => ({});
export const getGenerativeModel = () => ({
    generateContent: async () => ({ response: { text: () => '  New recap\\nAnother line  ' } })
});`
            }));
            if (action === 'clear') await page.addInitScript(() => { window.failFinishOnce = !sessionStorage.getItem('review-game'); });
            await page.route(/\/js\/db\.js(?:\?v=\d+)?$/, route => route.fulfill({
                contentType: 'application/javascript',
                body: buildDbStub({ scorekeeping: true, homeScore: 7, awayScore: 4 })
                    .replace('isDelegatedTeamContext: true', "ownerId: 'helper-1'")
                    .replace("id: 'game-1',", "id: 'game-1', ...window.fixtureGame,")
                    .replace('function getDocs(ref) {', `function getDocs(ref) {
    if (window.finishCase === 'retry after follow-up' &&
        ref?.path === 'teams/team-1/games' && window.finishAttempts.length === 2) {
        throw new Error('Fixture follow-up failed');
    }`)
            }));
            await page.route(/\/js\/firebase\.js(?:\?v=\d+)?$/, route => route.fulfill({
                contentType: 'application/javascript',
                body: FIREBASE_STUB.replace('async function runTransaction() { throw new Error(\'Unexpected transaction in boot-only fixture\'); }', `
async function runTransaction(_db, callback) {
    for (let attempt = 0; attempt < 2; attempt++) {
        let patch;
        await callback({
            get: ${tracker === 'track-live' ? 'async () => ({ data: () => window.fixtureGame })' : 'classicRead'},
            set() {}, delete() {},
            update(_ref, data) { patch = data; }
        });
        if (patch?.status !== 'completed') continue;
        if (window.failFinishOnce) {
            window.failFinishOnce = false;
            throw Object.assign(new Error('Fixture save failed'), { code: 'permission-denied' });
        }
        window.finishAttempts.push(patch);
        if (attempt === 0) {
            if (window.finishCase === 'preserve missing') delete window.fixtureGame.summary;
            else if (window.finishCase === 'preserve blank') window.fixtureGame.summary = '';
            else if (window.finishAttempts.length === 1) window.fixtureGame.summary = '  Latest recap\\nSecond line  ';
        } else {
            Object.assign(window.fixtureGame, patch);
            sessionStorage.setItem('finish-evidence', JSON.stringify({
                game: window.fixtureGame, attempts: window.finishAttempts
            }));
        }
    }
}`)
            }));
            await page.route(/\/game\.html(?:\?|$)/, route => route.fulfill({
                contentType: 'text/html', body: `<title>Completed fixture</title><div id="summary"></div>
                    <script>
                    function escapeHtml(value) {
                        const node = document.createElement('div');
                        node.textContent = value;
                        return node.innerHTML;
                    }
                    ${renderSummary}
                    renderReportSummary(document.getElementById('summary'),
                        JSON.parse(sessionStorage.getItem('finish-evidence')).game, {});
                    </script>`
            }));
            await page.goto(`/${tracker}.html#teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
            await expect(page.locator(tracker === 'track-basketball' ? '#game-subtitle' : '#game-title')).toContainText('Rockets');
            await page.locator(finish).click();
            const choice = page.getByRole('checkbox', { name: 'Update Match Report summary' });
            const draft = page.getByRole('textbox', { name: 'Game Summary' });
            await expect(choice).not.toBeChecked();
            await expect(draft).toHaveValue('');
            await expect(choice).toHaveAccessibleDescription('Leave unchecked to keep the latest saved summary. Check with an empty box to clear it.');
            if (tracker === 'track-live' && action === 'preserve') {
                await choice.check();
                await page.locator('#cancel-finish').click();
                await page.locator('#live-note-input').fill('Draft only');
                await page.locator('#live-note-add').click();
                await expect(page.locator('#live-notes-list')).toContainText('Draft only');
                await page.locator(finish).click();
                await expect(draft).toHaveValue('Draft only');
                await expect(choice).not.toBeChecked();
            }
            if (action === 'clear') {
                await choice.focus();
                await choice.press('Space');
                await expect(choice).toBeChecked();
            }
            if (action === 'replace') {
                await page.locator(tracker === 'track-basketball' ? '#finish-ai' : '#generateAISummary').click();
                await expect(draft).toHaveValue('  New recap\nAnother line  ');
                await expect(choice).toBeChecked();
            }
            if (action === 'withdraw' || action === 'retry after follow-up') {
                await draft.fill('  New recap\nAnother line  ');
                await expect(choice).toBeChecked();
                if (action === 'withdraw') {
                    await choice.uncheck();
                    await expect(draft).toHaveValue('  New recap\nAnother line  ');
                }
            }
            await page.locator(email).uncheck();
            if (action === 'clear') {
                const failure = page.waitForEvent('dialog').then(async dialog => {
                    expect(dialog.message()).toContain('Fixture save failed');
                    await dialog.accept();
                });
                await page.locator(save).click();
                await failure;
                await expect(choice).toBeChecked();
                if (tracker !== 'track-live') {
                    await expect(page.locator('#player-stat-status')).toContainText('Check saved stats');
                    await page.evaluate(() => sessionStorage.setItem('review-game', JSON.stringify(window.fixtureGame)));
                    await page.reload();
                    await page.locator(finish).click();
                    await choice.check();
                }
            }
            if (action === 'retry after follow-up') {
                const failure = page.waitForEvent('dialog').then(async dialog => {
                    expect(dialog.message()).toContain('Fixture follow-up failed');
                    await dialog.accept();
                });
                await page.locator('#finish-form').evaluate(form => {
                    form.requestSubmit();
                    form.requestSubmit();
                });
                await failure;
                await expect(choice).not.toBeChecked();
                await page.evaluate(() => { window.fixtureGame.summary = '  Latest recap\nSecond line  '; });
            }
            if (tracker !== 'track-live') {
                // A concurrent report change must be reviewed before completing, even on an SDK retry.
                const refusal = page.waitForEvent('dialog').then(async dialog => {
                    expect(dialog.message()).toContain('Check saved stats');
                    await dialog.accept();
                });
                await page.locator(save).click();
                await refusal;
                await expect(page.locator('#player-stat-status')).toContainText('Check saved stats');
                expect(await page.evaluate(() => window.finishAttempts)).toHaveLength(1);
                await expect(choice).toBeChecked({ checked: action === 'clear' || action === 'replace' });
                await page.evaluate(() => sessionStorage.setItem('review-game', JSON.stringify(window.fixtureGame)));
                await page.reload();
                await page.locator(finish).click();
                if (action === 'clear') await choice.check();
                if (action === 'replace') await draft.fill('  New recap\nAnother line  ');
                if (action === 'withdraw') {
                    await draft.fill('  New recap\nAnother line  ');
                    await choice.uncheck();
                }
            }
            await page.locator(save).click();
            await expect(page).toHaveURL(/\/game\.html#teamId=team-1&gameId=game-1/);
            const { game, attempts } = await page.evaluate(() => JSON.parse(sessionStorage.getItem('finish-evidence')));
            const expected = action === 'clear' ? '' : action === 'replace' ? '  New recap\nAnother line  ' : undefined;
            if (action === 'retry after follow-up') {
                expect(attempts.splice(0, 2).map(patch => patch.summary)).toEqual(Array(2).fill('  New recap\nAnother line  '));
            }
            expect(attempts).toHaveLength(2);
            for (const patch of attempts) {
                if (expected === undefined) expect(patch).not.toHaveProperty('summary');
                else expect(patch.summary).toBe(expected);
                if (tracker !== 'track-live') expect(patch.completedBy).toBe('helper-1');
            }
            expect(game).toMatchObject({ status: 'completed', homeScore: 7, awayScore: 4 });
            if (action === 'preserve missing') expect(game).not.toHaveProperty('summary');
            else expect(game.summary).toBe(expected ?? (action === 'preserve blank' ? '' : '  Latest recap\nSecond line  '));
            await page.reload({ waitUntil: 'domcontentloaded' });
            const summary = page.locator('#summary');
            if (!game.summary) await expect(summary).toHaveText('No summary available.');
            else await expect(summary.locator('br')).toHaveCount(1);
        });
    }
}

// Exercise the real pages with local persistence and intercept the mail assignment
// itself: an external protocol launch is not necessarily a network request.
for (const [file, sport, title, sendEmail = false] of [
    ['track-live', 'Soccer', '#game-title'],
    ['track-live', 'Soccer', '#game-title', true],
    ['track-basketball', 'Basketball', '#game-subtitle'],
    ['live-tracker', 'Basketball', '#game-subtitle']
]) {
    for (const width of [390, 1280]) {
        test(`${file} Finish drafts are opt-in at ${width}px (${sendEmail ? 'checked' : 'unchecked'} save)`, async ({ page }) => {
            const modal = file === 'track-live';
            await page.setViewportSize({ width, height: 800 });
            await page.addInitScript(() => {
                window.finishDrafts = [];
                window.finishWrites = [];
                window.denyFinishWrite = true;
            });
            await installScenario(page, { scorekeeping: true, sport });
            await page.route(/\/js\/firebase\.js\?v=\d+$/, route => route.fulfill({
                contentType: 'application/javascript',
                body: FIREBASE_STUB.replace(
                    /export async function runTransaction[^\n]+/,
                    `export async function runTransaction(_db, callback) {
                        if (window.denyFinishWrite) {
                            throw Object.assign(new Error('Fixture write denied'), { code: 'permission-denied' });
                        }
                        return callback({
                            get: ${file === 'track-basketball' ? 'classicRead' : "async () => ({ exists: () => true, data: () => ({ status: 'scheduled' }) })"},
                            set() {}, delete() {},
                            update: (_ref, patch) => window.finishWrites.push(patch)
                        });
                    }`
                )
            }));
            const interceptDraft = modal
                ? /\/track-live\.html$/
                : file === 'track-basketball' ? /\/js\/track-basketball\.js\?v=\d+$/ : /\/js\/live-tracker-finish\.js\?v=\d+$/;
            await page.route(interceptDraft, async route => {
                const response = await route.fetch();
                const original = await response.text();
                const assignment = file === 'live-tracker' ? 'window.location.href = href;' : 'window.location.href = mailto;';
                expect(original).toContain(assignment);
                const body = original.replaceAll(assignment, file === 'live-tracker'
                    ? "if (href.startsWith('mailto:')) window.finishDrafts.push(href); else window.location.href = href;"
                    : 'window.finishDrafts.push(mailto);');
                await route.fulfill({ response, body });
            });

            const dialogs = [];
            page.on('dialog', async dialog => {
                dialogs.push(dialog.message());
                await dialog.accept();
            });
            await page.goto(`/${file}.html#teamId=team-1&gameId=game-1`, { waitUntil: 'domcontentloaded' });
            await expect(page.locator(title)).toContainText('vs. Rockets');
            const finish = page.getByRole('button', { name: 'Finish', exact: true });
            const email = page.getByRole('checkbox', {
                name: modal ? 'Send game summary email' : 'Send game summary email on save', exact: true
            });
            const leave = modal ? page.locator('#cancel-finish') : page.locator('#live-tab');
            const save = page.getByRole('button', { name: 'Save & Complete' });

            await finish.click();
            await expect(email).not.toBeChecked();
            await email.press('Space');
            await expect(email).toBeChecked();
            await leave.click();
            await finish.click();
            await expect(email).not.toBeChecked();
            await email.press('Space');
            await save.click();
            await expect.poll(() => dialogs.join(' ')).toContain('Fixture write denied');
            await expect(page).toHaveURL(new RegExp('/' + file + '\\.html#'));
            await expect(email).toBeChecked();
            expect(await page.evaluate(() => window.finishDrafts)).toEqual([]);

            await leave.click();
            await finish.click();
            await expect(email).not.toBeChecked();
            if (sendEmail) await email.check();
            await page.locator(modal ? '#finalHomeScore' : '#home-final').fill('3');
            await page.evaluate(() => { window.denyFinishWrite = false; });
            await page.route('**/game.html', route => route.fulfill({
                contentType: 'text/html',
                body: '<!doctype html><title>Saved game</title><h1>Saved game</h1>'
            }));
            await page.evaluate(() => window.addEventListener('pagehide', () => {
                // Same-origin redirect: use sessionStorage to retain the evidence.
                sessionStorage.setItem('finish-email-proof', JSON.stringify({ drafts: window.finishDrafts, writes: window.finishWrites }));
            }));
            await save.click();
            await expect(page.getByRole('heading', { name: 'Saved game' })).toBeVisible();
            await expect(page).toHaveURL(/\/game\.html#teamId=team-1&gameId=game-1$/);
            const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('finish-email-proof')));
            expect(saved.drafts).toEqual(sendEmail
                ? [expect.stringMatching(/^mailto:helper@example\.com\?subject=/)]
                : []);
            expect(saved.writes).toEqual([expect.objectContaining({ status: 'completed', homeScore: 3, awayScore: 0 })]);
        });
    }
}

for (const [width, choice, replay] of [[390, 'preserve'], [1280, 'replace'], [390, 'clear'],
    [1280, 'replace', 'manual'], [390, 'preserve', 'timer']]) {
    test(`Basketball Live report: ${choice} at ${width}px${replay ? ` with ${replay} replay` : ''}`, async ({ page, baseURL }, testInfo) => {
        await page.setViewportSize({ width, height: 850 });
        await installScenario(page, { scorekeeping: true, opponent: 'Visiting Basketball Club with a long name' });
        // Use the real Finish and epoch writer with a local transaction fixture.
        await page.route(/\/js\/firebase\.js\?v=\d+$/, route => route.fulfill({
            contentType: 'application/javascript',
            body: FIREBASE_STUB.replace("throw new Error('Unexpected transaction in boot-only fixture');", `
                return arguments[1]({
                    get: async () => ({ data: () => JSON.parse(localStorage.savedGame) }),
                    set() {}, delete() {},
                    update(_ref, patch) {
                        if (window.failFinish) throw Object.assign(new Error('offline'), { code: 'unavailable' });
                        localStorage.lastFinishPatch = JSON.stringify(patch);
                        localStorage.savedGame = JSON.stringify({ ...JSON.parse(localStorage.savedGame), ...patch });
                    }
                });
            `)
        }));
        await page.route(/\/js\/firebase-ai\.js\?v=\d+$/, route => route.fulfill({
            contentType: 'application/javascript',
            body: `export class GoogleAIBackend {}
                export function getAI() {}
                export function getGenerativeModel() {
                    return { generateContent: () => new Promise((resolve, reject) => {
                        window.releaseSummary = () => resolve({ response: { text: () => 'Late AI' } });
                        window.rejectSummary = () => reject(new Error('Late AI error'));
                    }) };
                }`
        }));
        await page.addInitScript(({ retry }) => {
            localStorage.savedGame ||= JSON.stringify({ summary: 'Previous report' });
            window.failFinish = retry;
            if (retry) Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        }, { retry: Boolean(replay) });
        // Stop navigation here to inspect the exact game update from the previous page.
        await page.route('**/game.html', route => route.fulfill({ contentType: 'text/html', body: '<title>Final</title>' }));
        await page.goto(`${baseURL}${TRACKERS[2].path}`);
        await expect(page.locator('#game-subtitle')).toContainText('Visiting Basketball Club');
        await page.getByRole('button', { name: 'Finish', exact: true }).click();
        const draft = page.getByRole('textbox', { name: 'Game Summary' });
        const publish = page.getByRole('checkbox', { name: 'Update Match Report summary' });
        const save = page.getByRole('button', { name: 'Save & Complete' });
        await expect(publish).not.toBeChecked();
        const replacement = '  First line\nSecond line  ';
        const newerReport = '  Another tab\nLatest report  ';
        await page.getByRole('button', { name: 'AI Summary', exact: true }).click();
        await expect.poll(() => page.evaluate(() => typeof window.releaseSummary)).toBe('function');
        if (choice !== 'clear') {
            await draft.fill(replacement);
            await expect(publish).toBeChecked();
        }
        if (choice === 'clear' || choice === 'preserve') {
            await publish.focus();
            await page.keyboard.press('Space');
            await expect(publish).toBeFocused();
        }
        await page.evaluate(({ report, reject }) => {
            if (reject) window.rejectSummary();
            else window.releaseSummary();
            localStorage.savedGame = JSON.stringify({ summary: report });
        }, { report: newerReport, reject: choice === 'replace' });
        await expect(draft).toHaveValue(choice === 'clear' ? '' : replacement);
        await expect(publish).toBeChecked({ checked: choice !== 'preserve' });
        await page.getByRole('button', { name: 'Live', exact: true }).click();
        await page.getByRole('button', { name: 'Finish', exact: true }).click();
        await expect(publish).toBeChecked({ checked: choice !== 'preserve' });
        if (choice === 'preserve') {
            await page.getByRole('button', { name: 'Email Recap', exact: true }).click();
            await expect(page.locator('#email-text')).toContainText(replacement.trim());
        }
        await page.screenshot({ path: testInfo.outputPath('finish-summary.png') });
        await save.click();
        if (replay) {
            const retry = page.getByRole('button', { name: 'Retry Finalization Sync' });
            await expect(retry).toBeVisible();
            const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('liveTrackerPendingFinish:team-1:game-1')));
            expect(stored.finishPlan.updateReportSummary).toBe(choice === 'replace');
            if (choice === 'preserve') expect(stored.finishPlan.gameUpdate).not.toHaveProperty('summary');
            // Accept Continue if the local tracker session finished persisting before reload.
            page.once('dialog', dialog => dialog.accept());
            await page.reload();
            await expect(page.locator('#game-subtitle')).toContainText('Visiting Basketball Club');
            await page.getByRole('button', { name: 'Finish', exact: true }).click();
            await expect(page.getByText('Retry uses the saved finish.')).toBeVisible();
            await expect(draft).toBeDisabled();
            await expect(publish).toBeDisabled();
            await expect(page.getByRole('button', { name: 'AI Summary', exact: true })).toBeDisabled();
            await expect(page.getByRole('button', { name: 'Retry Finalization Sync' })).toBeVisible();
            await page.evaluate((mode) => {
                if (mode === 'timer') {
                    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
                    window.dispatchEvent(new Event('online'));
                }
                window.failFinish = false;
            }, replay);
            if (replay === 'manual') await retry.click();
            await expect(page.getByRole('button', { name: 'Finalization Synced' })).toBeDisabled();
        } else {
            await expect(page).toHaveURL(/\/game\.html#/);
        }
        const { patch, saved } = await page.evaluate(() => ({
            patch: JSON.parse(localStorage.lastFinishPatch),
            saved: JSON.parse(localStorage.savedGame)
        }));
        expect(patch).toMatchObject({ homeScore: 0, awayScore: 0, status: 'completed', liveStatus: 'completed' });
        expect(patch).not.toHaveProperty('updateReportSummary');
        if (choice === 'preserve') expect(patch).not.toHaveProperty('summary');
        expect(saved.summary).toBe(choice === 'preserve' ? newerReport : choice === 'clear' ? '' : replacement);
    });
}

for (const boundary of ['game read', 'rejected game read', 'transaction read', 'commit response']) {
    test(`Basketball Beta retires a pending Finish at the ${boundary}`, async ({ page }) => {
        await page.route('https://www.googletagmanager.com/**', route => route.abort());
        const dbStub = buildDbStub({ scorekeeping: true }).replace(
            'export async function getGame() {',
            `export async function getGame(_teamId, gameId = new URLSearchParams(location.hash.slice(1)).get('gameId')) {
                await window.holdFinishBoundary('game read');
                if (gameId === 'game-2') return {
                    id: gameId, opponent: 'Bears', homeScore: 12, awayScore: 8,
                    status: 'scheduled', liveStatus: 'scheduled', statTrackerConfigId: 'config-1'
                };`
        );
        await page.addInitScript(boundary => {
            window.holdFinishBoundary = name => {
                if (!window.armFinishHold || boundary.replace('rejected ', '') !== name) return;
                window.armFinishHold = false;
                return new Promise((resolve, reject) => {
                    window.releaseFinish = () => boundary.startsWith('rejected')
                        ? reject(new Error('Held game read rejected')) : resolve();
                });
            };
        }, boundary);
        await page.route(/\/js\/db\.js(?:\?v=\d+)?$/, route => route.fulfill({
            contentType: 'application/javascript', body: dbStub
        }));
        await page.route(/\/js\/firebase\.js\?v=\d+$/, route => route.fulfill({
            contentType: 'application/javascript',
            body: FIREBASE_STUB
                .replace(/export async function runTransaction[^\n]+/, `export async function runTransaction(_db, callback) {
                    const writes = [];
                    await callback({
                        get: async ref => {
                            await window.holdFinishBoundary('transaction read');
                            return classicRead(ref);
                        },
                        set: (ref, patch) => writes.push({ path: ref.path, patch }),
                        delete: ref => writes.push({ path: ref.path, patch: {} }),
                        update: (ref, patch) => writes.push({ path: ref.path, patch })
                    });
                    const saved = JSON.parse(sessionStorage.getItem('beta-finish-writes') || '[]');
                    sessionStorage.setItem('beta-finish-writes', JSON.stringify([...saved, ...writes]));
                    await window.holdFinishBoundary('commit response');
                }`)
        }));
        await page.route(/\/js\/track-basketball\.js\?v=\d+$/, async route => {
            const response = await route.fetch();
            const body = (await response.text())
                .replace("els.finishSave.addEventListener('click', saveAndComplete);",
                    "els.finishSave.addEventListener('click', () => window.fixtureFinish = saveAndComplete());")
                .replaceAll(/window\.location\.href = (`game\.html#[^`]+`);/g,
                    'if (window.allowFinishNavigation) window.location.href = $1; else window.retiredNavigation = $1;');
            await route.fulfill({ response, body });
        });
        await page.route(/\/game\.html$/, route => route.fulfill({ body: 'Game report' }));
        const dialogs = [];
        page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept(); });
        const writes = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('beta-finish-writes') || '[]'));
        const openFinish = () => page.getByRole('button', { name: 'Finish', exact: true }).click();
        const save = page.locator('#finish-save');

        await page.goto('/track-basketball.html#teamId=team-1&gameId=game-1');
        await openFinish();
        await expect(save).toBeVisible();
        await page.evaluate(() => { window.armFinishHold = true; });
        await save.click();
        await page.waitForFunction(() => !!window.releaseFinish);
        try {
            await page.evaluate(() => { location.hash = 'teamId=team-1&gameId=game-2'; });
            await expect(page.locator('#game-subtitle')).toContainText('vs. Bears');
            await openFinish();
        } finally {
            await page.evaluate(async () => { window.releaseFinish(); await window.fixtureFinish; });
        }

        const retiredWrites = await writes();
        if (boundary === 'commit response') {
            expect(retiredWrites.length).toBeGreaterThan(0);
            expect(retiredWrites.every(row => /^teams\/team-1\/games\/game-1(?:\/|$)/.test(row.path))).toBe(true);
            expect(retiredWrites.every(row => row.patch.status !== 'completed')).toBe(true);
        } else {
            expect(retiredWrites).toEqual([]);
        }
        expect(dialogs).toEqual([]);
        await expect(page).toHaveURL(/\/track-basketball\.html#teamId=team-1&gameId=game-2$/);
        expect(await page.evaluate(() => window.retiredNavigation)).toBeUndefined();
        await expect(save).toBeEnabled();
        await page.evaluate(() => { window.allowFinishNavigation = true; });
        await save.click();
        await expect(page).toHaveURL(/\/game\.html#teamId=team-1&gameId=game-2$/);
        expect((await writes()).filter(row => row.patch.status === 'completed')).toEqual([
            { path: 'teams/team-1/games/game-2', patch: expect.objectContaining({ homeScore: 12, awayScore: 8 }) }
        ]);
    });
}

for (const beta of [false, true]) {
    for (const scenario of ['double Undo', 'immediate Undo', 'period', ...(beta ? ['Clear', 'swap'] : ['decrement'])]) {
        test(`Classic command order: ${scenario} beta=${beta}`, async ({ page }) => {
            await page.route('https://www.googletagmanager.com/**', route => route.abort());
            await installScenario(page, { scorekeeping: true });
            if (scenario === 'swap') {
                await page.route(/\/js\/db\.js(?:\?v=\d+)?$/, route => route.fulfill({
                    contentType: 'application/javascript',
                    body: buildDbStub({ scorekeeping: true }).replace("number: '4' }]", "number: '4' }, { id: 'p2', name: 'Sam', number: '5' }]")
                }));
            }
            await page.goto(`/track${beta ? '-basketball' : ''}.html#teamId=team-1&gameId=game-1`);
            if (beta) await page.locator('[data-bench="player-1"]').click();
            await page.locator(beta ? '#start-stop' : '#startBtn').click();
            await expect(page.locator(beta ? '#start-stop' : '#stopBtn')).toBeEnabled();
            const tap = page.locator(beta ? '[data-player="player-1"][data-stat="pts"][data-delta="1"]'
                : "[onclick=\"incrementStat('player-1', 'pts', 1, false)\"]");
            const undo = page.locator(beta ? '#undo-mini' : '#undoLastBtn');
            const score = page.locator(beta ? '#score-line' : '#home-score');
            const log = page.locator(beta ? '#log-mobile' : '#gameLog');
            const total = n => expect(score).toHaveText(beta ? n + ' — 0' : String(n));
            await tap.click();
            await total(1);
            await tap.click();
            await total(2);
            await page.evaluate(() => { window.holdClassic = true; });
            const clock = page.locator(beta ? '#clock-mobile' : '#timer');
            await clock.evaluate(node => {
                window.tapClock = node.textContent;
                document.addEventListener('click', () => { window.tapClock = node.textContent; }, { once: true, capture: true });
            });
            if (scenario === 'immediate Undo') await page.locator(beta
                ? '[data-player="player-1"][data-stat="pts"][data-delta="2"]'
                : "[onclick=\"incrementStat('player-1', 'pts', 2, false)\"]").click();
            else if (scenario === 'decrement') await clock.evaluate(node => {
                window.tapClock = node.textContent;
                window.decrementStat('player-1', 'pts', false);
            });
            else await (scenario === 'double Undo' ? undo : tap).click();
            await page.waitForFunction(() => !!window.releaseClassic);
            const time = await page.evaluate(() => window.tapClock);
            if (scenario.includes('Undo')) await undo.click();
            else if (scenario === 'swap') await page.locator('#full-line-swap').click();
            else {
                if (scenario === 'Clear') await page.locator('#clear-log-mobile').evaluate(btn => btn.click());
                await page.locator('[data-period="Q2"]').click();
                await expect(clock).not.toHaveText(time);
            }
            await page.evaluate(() => window.releaseClassic());
            if (scenario === 'double Undo') await total(0);
            else if (scenario === 'immediate Undo') {
                await tap.click();
                await total(3);
                await expect(log).toContainText(beta ? 'Undid:' : '+1 PTS');
            } else if (scenario === 'swap') {
                await total(3);
                await expect(log.locator(':scope > div').first()).toContainText('Full line swap');
                await undo.click();
                await expect(tap).toBeVisible();
                await total(3);
                await undo.click();
                await total(2);
            } else {
                await total(scenario === 'decrement' ? 1 : 3);
                const rows = log.locator(':scope > div');
                if (scenario === 'Clear') await expect(rows).toHaveCount(1);
                else {
                    await expect(rows.nth(1)).toContainText('Q1');
                    await expect(rows.nth(1)).toContainText(beta ? time : time.slice(1));
                }
                await expect(rows.first()).toContainText('Period changed');
            }
        });
    }
}

for (const { firstEntry, reload, direct, stay, reloads = 0, afterStay } of [
    { firstEntry: true },
    { firstEntry: false },
    { firstEntry: true, reload: true },
    { firstEntry: false, reload: true },
    { firstEntry: true, reload: true, direct: true },
    { firstEntry: false, reload: true, direct: true, stay: true },
    { firstEntry: true, direct: true, reloads: 1 },
    { firstEntry: true, direct: true, reloads: 3 },
    { firstEntry: false, direct: true, reloads: 1 },
    { firstEntry: false, direct: true, reloads: 1, afterStay: true }
]) {
    const outcome = reloads ? `keeps the draft after ${reloads} direct reload(s) - ${afterStay ? 'after Stay' : firstEntry ? 'first entry' : 'prior page'}`
        : direct ? (stay ? 'keeps the draft on Stay' : 'keeps the draft without a prior page')
        : firstEntry ? 'keeps the draft and Forward game' : 'exits to the prior page';
    test(`Basketball Beta second Back ${reload ? 'after idle Back and reload ' : ''}${outcome}`, async ({ page, baseURL }) => {
        await page.route('https://www.googletagmanager.com/**', route => route.abort());
        await installScenario(page, { scorekeeping: true });
        await page.route(/\/js\/db\.js(?:\?v=\d+)?$/, route => route.fulfill({
            contentType: 'application/javascript',
            body: buildDbStub({ scorekeeping: true, opponent: 'Lions' })
                .replace("id: 'game-1',", "id: new URLSearchParams(location.hash.slice(1)).get('gameId'),")
                .replace('opponent: "Lions"', 'opponent: location.hash.includes("game-2") ? "Bears" : "Lions"')
        }));
        const prompts = [];
        page.on('dialog', async dialog => {
            prompts.push(dialog.message());
            if ((stay || (afterStay && prompts.length === 1)) && dialog.message().includes('Leaving now')) await dialog.dismiss();
            else await dialog.accept();
        });
        const url = new URL('/track-basketball.html#teamId=team-1&gameId=game-1', baseURL).href;
        if (firstEntry) {
            await Promise.all([page.waitForURL(url), page.evaluate(href => location.replace(href), url)]);
        } else {
            await page.route('**/prior.html', route => route.fulfill({ contentType: 'text/html', body: '<h1>Prior page</h1>' }));
            await page.goto('/prior.html');
            await page.goto(url);
        }
        const title = page.locator('#game-subtitle');
        await expect(title).toContainText('vs. Lions');
        if (reload) {
            await page.goBack();
            await expect.poll(() => page.evaluate(() => navigation.currentEntry.index === 0)).toBe(firstEntry);
            await page.reload();
            await expect(title).toContainText('vs. Lions');
        }
        if (afterStay) {
            await page.locator('#start-stop').click();
            await expect(page.locator('#clock-mobile')).toHaveText(/:[0-5][1-9]/);
            await page.goBack();
            await expect.poll(() => prompts.length).toBe(1);
        }
        for (let n = 0; n < reloads; n++) {
            await page.reload();
            await expect(title).toContainText('vs. Lions');
        }
        if (!direct) {
            await page.evaluate(() => { location.hash = 'teamId=team-1&gameId=game-2'; });
            await expect(title).toContainText('vs. Bears');
            await page.goBack();
            await expect(title).toContainText('vs. Lions');
        }
        await page.locator('[data-bench="player-1"]').click();
        await page.locator('#start-stop').click();
        await page.locator('[data-player="player-1"][data-stat="pts"][data-delta="1"]').click();
        const score = page.locator('#score-line');
        await expect(score).toHaveText('1 — 0');
        await expect(page.locator('#clock-mobile')).toHaveText(/:[0-5][1-9]/);
        await page.goBack();
        if (firstEntry || stay || reloads) {
            const clock = page.locator('#clock-mobile');
            await expect(clock).not.toHaveText(await clock.textContent());
            await expect(title).toContainText('vs. Lions');
            await expect(score).toHaveText('1 — 0');
            await page.locator('#undo-mini').click();
            await expect(score).toHaveText('0 — 0');
            if (!direct) {
                // Back stayed at the first entry. Forward traverses the same-game guard before B.
                await page.goForward();
                await expect(title).toContainText("vs. Lions");
                await page.goForward();
                await expect(title).toContainText('vs. Bears');
            }
        } else {
            await expect(page.getByRole('heading', { name: 'Prior page' })).toBeVisible();
        }
        expect(prompts.filter(message => message.includes('Leaving now'))).toHaveLength((firstEntry && !direct) || afterStay ? 2 : 1);
    });
}

for (const beta of [false, true]) {
    for (const action of beta ? ['resume'] : ['resume', 'reset', 'cancel']) {
        for (const held of [false, true]) {
            test(`Classic pending play: ${action} beta=${beta} held=${held}`, async ({ page }) => {
                await page.route('https://www.googletagmanager.com/**', route => route.abort());
                await installScenario(page, { scorekeeping: true });
                const prompts = [];
                page.on('dialog', async dialog => {
                    prompts.push(dialog.message());
                    await dialog.dismiss();
                });
                await page.goto(`/track${beta ? '-basketball' : ''}.html#teamId=team-1&gameId=game-1`);
                if (beta) await page.locator('[data-bench="player-1"]').click();
                const start = page.locator(beta ? '#start-stop' : '#startBtn');
                const clock = page.locator(beta ? '#clock-mobile' : '#timer');
                const tap = page.locator(beta ? '[data-player="player-1"][data-stat="pts"][data-delta="1"]'
                    : "[onclick=\"incrementStat('player-1', 'pts', 1, false)\"]");
                const score = page.locator(beta ? '#score-line' : '#home-score');
                const scored = () => expect(score).toHaveText(beta ? '1 — 0' : '1');
                await start.click();
                await expect(clock).toHaveText(/:[0-5][1-9]/);
                if (action === 'resume') await page.locator(beta ? '#start-stop' : '#stopBtn').click();
                await page.evaluate(value => { window.holdClassic = value; }, held);
                await tap.click();
                if (held) await page.waitForFunction(() => !!window.releaseClassic);
                else await scored();
                if (action === 'resume') {
                    const before = await clock.textContent();
                    await start.click();
                    await expect(clock).not.toHaveText(before);
                    if (beta) {
                        const card = tap.locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
                        await expect(card).toContainText(await clock.textContent());
                    }
                } else {
                    await page.locator('#' + action + 'Btn').click();
                }
                if (held) {
                    expect(prompts).toEqual([]);
                    await page.evaluate(() => window.releaseClassic());
                }
                await scored();
                if (action === 'reset' || action === 'cancel') {
                    await expect.poll(() => prompts).toEqual([expect.stringMatching(action === 'reset' ? /Reset timer/ : /cancel this game/)]);
                } else expect(prompts).toEqual([]);
                await expect(clock).not.toHaveText(await clock.textContent());
                await scored();
                expect(await page.evaluate(() => window.resetGame)).toBeUndefined();
            });
        }
    }
}

for (const width of [390, 1280]) {
    test(`Beta public foul buttons share one count at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.route('https://www.googletagmanager.com/**', route => route.abort());
        await installScenario(page, { scorekeeping: true, columns: ['PTS', 'FOULS'], scoringColumn: 'PTS' });
        await page.goto('/track-basketball.html#teamId=team-1&gameId=game-1');
        await page.locator('[data-bench="player-1"]').click();
        await page.locator('#start-stop').click();
        const buttons = page.locator('[data-player="player-1"][data-stat="fouls"]');
        await expect(buttons).toHaveCount(2);
        await buttons.first().click();
        await buttons.last().click();
        await expect(page.getByText(/^FLS 2$/)).toBeVisible();
        await page.getByRole('button', { name: 'Finish', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Save & Complete' })).toBeEnabled();
    });
}

test('Basketball Beta freezes clock and saved playing time while opening Finish', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installScenario(page, { scorekeeping: true });
    await page.route(/\/js\/firebase\.js\?v=\d+$/, route => route.fulfill({
        contentType: 'application/javascript',
        body: FIREBASE_STUB.replace(/export async function runTransaction[^\n]+/, `export async function runTransaction(_db, callback) {
            return callback({
                get: classicRead,
                set(ref, data) {
                    if (ref.path.endsWith('/aggregatedStats/player-1')) {
                        sessionStorage.setItem('beta-playing-time', JSON.stringify(data.timeMs));
                    }
                },
                update() {}, delete() {}
            });
        }`)
    }));
    await page.route('**/game.html', route => route.fulfill({ body: '<h1>Saved game</h1>' }));
    await page.clock.install({ time: new Date('2026-08-10T19:00:00Z') });
    await page.clock.pauseAt(new Date('2026-08-10T19:01:00Z'));
    await page.goto('/track-basketball.html#teamId=team-1&gameId=game-1');
    await page.locator('[data-bench="player-1"]').click();
    const start = page.locator('#start-stop');
    const clock = page.locator('#clock-mobile');
    const save = page.locator('#finish-save');
    await start.click();
    await expect(start).toHaveText('Pause');
    await page.clock.runFor(10_000);
    await expect(clock).toHaveText('00:10');

    await page.evaluate(() => { window.holdClassic = true; });
    await page.locator('#finish-tab').click();
    await expect.poll(() => page.evaluate(() => !!window.releaseClassic)).toBe(true);
    await expect(save).toBeHidden();
    await page.clock.runFor(5_000);
    await expect(clock).toHaveText('00:10');

    await page.evaluate(() => window.releaseClassic());
    await expect(save).toBeVisible();
    await save.click();
    await expect(page.getByRole('heading', { name: 'Saved game' })).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('beta-playing-time')))).toBe(10_000);
});

test('Basketball Beta keeps a reviewed recap and clipboard feedback tied to current notes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installScenario(page, { scorekeeping: true, sport: 'Basketball' });
    await page.addInitScript(() => {
        window.copied = [];
        Object.defineProperty(navigator, 'clipboard', { value: {
            writeText(text) {
                window.copied.push({ text, active: navigator.userActivation.isActive });
                return new Promise(resolve => { window.completeCopy = resolve; });
            }
        } });
    });
    await page.goto('/track-basketball.html#teamId=team-1&gameId=game-1');
    await page.locator('#finish-tab').click();
    const notes = page.locator('#notes-final');
    await notes.fill('First revision');
    await page.evaluate(() => { window.holdClassic = true; });
    await page.locator('#finish-email').click();
    await page.waitForFunction(() => !!window.releaseClassic);
    await notes.fill('Second revision');
    await page.evaluate(() => window.releaseClassic());
    await expect(page.locator('#email-output')).toBeHidden();
    await page.locator('#copy-email').evaluate(node => node.click());
    const recap = page.locator('#email-text');
    const emailConsent = page.locator('#finish-send-email');
    const copy = page.locator('#copy-email');
    await expect(recap).toContainText('Second revision');
    const verifiedRecap = await recap.textContent();
    await emailConsent.check();
    await expect(recap).toHaveText(verifiedRecap);
    await expect(copy).toBeVisible();
    await emailConsent.uncheck();
    await expect(recap).toHaveText(verifiedRecap);
    await expect(copy).toBeVisible();
    expect(await page.evaluate(() => window.copied)).toEqual([]);
    await page.locator('#copy-email').click();
    await expect.poll(() => page.evaluate(() => window.copied)).toEqual([
        { text: expect.stringContaining('Second revision'), active: true }
    ]);
    await page.locator('#close-email').click();
    await page.evaluate(() => window.completeCopy());
    await expect(page.locator('#copy-status')).toHaveClass(/hidden/);
    await expect(page.locator('#log-mobile')).not.toContainText('Email copied');
    await expect(notes).toHaveValue('Second revision');
    await page.evaluate(() => {
        window.releaseClassic = null;
        window.holdClassic = true;
    });
    await page.locator('#finish-email').click();
    await page.waitForFunction(() => !!window.releaseClassic);
    await emailConsent.check();
    await page.evaluate(() => window.releaseClassic());
    await expect(recap).toContainText('Second revision');
    const regeneratedRecap = await recap.textContent();
    await copy.click();
    expect(await page.evaluate(() => window.copied.at(-1))).toEqual({
        text: regeneratedRecap, active: true
    });
    await page.evaluate(() => window.completeCopy());
    await expect(page.locator('#copy-status')).toBeVisible();
    await expect(page.locator('#log-mobile')).toContainText('Email copied');
    await notes.fill('Final revision');
    await expect(page.locator('#email-output')).toBeHidden();
    await expect(page.locator('#email-text')).toHaveText('');
});
