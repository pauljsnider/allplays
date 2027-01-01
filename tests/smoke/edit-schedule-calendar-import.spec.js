import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const siteRoot = process.env.SMOKE_STAGED_SITE_ROOT || path.resolve(__dirname, '../..');

let server;
let serverOrigin;

const moduleSources = {
    '/js/calendar-game-materialization.js': `
const state = () => window.__editScheduleTestState || {};

export async function materializeCalendarGame({ teamId, calendarEventId, startsAt, gameData }) {
    const testState = state();
    testState.materializeCalendarGameCalls = testState.materializeCalendarGameCalls || [];
    testState.materializeCalendarGameCalls.push({ teamId, calendarEventId, startsAt, gameData });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const key = teamId + ':' + calendarEventId + ':' + new Date(startsAt).toISOString();
    testState.materializedCalendarGames = testState.materializedCalendarGames || {};
    testState.createdCalendarGameIds = testState.createdCalendarGameIds || [];
    if (!testState.materializedCalendarGames[key]) {
        testState.materializedCalendarGames[key] = 'calendar-created';
        testState.createdCalendarGameIds.push('calendar-created');
    }
    return testState.materializedCalendarGames[key];
}
`,
    '/js/db.js': `
const state = () => window.__editScheduleTestState || {};

export async function getTeam() {
    return state().team || null;
}

export async function getTeams() {
    return state().teams || [];
}

export async function getGames() {
    return state().games || state().dbEvents || [];
}

export async function getEvents() {
    const saved = state().persistPracticeUpdates ? localStorage.getItem('fixture-practice-location') : null;
    return (state().dbEvents || state().games || []).map(event =>
        saved !== null && event.id === 'saved-practice'
            ? { ...event, location: saved } : event);
}

export async function addGame(teamId, gameData) {
    const testState = state();
    testState.addGameCalls = testState.addGameCalls || [];
    testState.addGameCalls.push({ teamId, gameData });
    return 'game-created';
}

export async function updateGame(teamId, gameId, gameData) {
    const testState = state();
    testState.updateGameCalls = testState.updateGameCalls || [];
    testState.updateGameCalls.push({ teamId, gameId, gameData });
}
export async function updateTeam() {}
export async function deleteGame() {}
export async function addPractice(teamId, practiceData) {
    const testState = state();
    testState.addPracticeCalls = testState.addPracticeCalls || [];
    testState.addPracticeCalls.push({ teamId, practiceData });
    if (testState.persistPracticeCreates) {
        if (testState.practiceSaveError) throw new Error(testState.practiceSaveError);
        testState.dbEvents.push({ ...practiceData, id: 'practice-created' });
    }
    return 'practice-created';
}
export async function updateEvent(teamId, eventId, updates) {
    if (!state().persistPracticeUpdates) return;
    if (teamId !== 'team-1' || eventId !== 'saved-practice') throw new Error('Wrong fixture event');
    if (state().practiceSaveError) throw new Error(state().practiceSaveError);
    localStorage.setItem('fixture-practice-location', updates.location);
}
export async function deleteEvent() {}
export async function getConfigs() { return state().configs || []; }
export async function addCalendarToTeam() {}
export async function removeCalendarFromTeam() {}
export async function getTrackedCalendarEventUids() { return state().trackedUids || []; }
export async function cancelOccurrence(teamId, masterId, isoDate) {
    const master = state().dbEvents.find(event => event.id === masterId);
    (master.exDates ||= []).push(isoDate);
}
export async function updateOccurrence(teamId, masterId, isoDate, override) {
    const master = state().dbEvents.find(event => event.id === masterId);
    (master.overrides ||= {})[isoDate] = override;
}
export async function restoreOccurrence() {}
export async function clearOccurrenceOverride() {}
export async function updateSeries() {}
export async function deleteSeries() {}
export async function getUnreadChatCount() { return 0; }
export async function getPracticeSessions() { return state().practiceSessions || []; }
export async function cancelGame() {}
export async function getLatestGameAssignments() { return []; }
export async function postChatMessage() {}
export async function applyTournamentAdvancementPatches() {}
export async function getRsvpBreakdownByPlayer() {
    return {
        grouped: { going: [], maybe: [], not_going: [], not_responded: [] },
        counts: { going: 0, maybe: 0, notGoing: 0, notResponded: 0 }
    };
}
export async function getPlayers() { return []; }
export async function getRsvps() { return []; }
export async function saveTournamentPoolOverride() {}
export async function clearTournamentPoolOverride() {}
export async function getOfficials() { return []; }
export async function addOfficial() { return 'official-created'; }
export async function updateOfficial() {}
export async function deleteOfficial() {}
export async function createOfficiatingAssignmentNotificationRecords() { return []; }
`,
    '/js/utils.js': `
const state = () => window.__editScheduleTestState || {};

function normalizeDate(value) {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function format(value, options) {
    const date = normalizeDate(value);
    if (!date) return '';
    return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(date);
}

export function renderHeader(container) {
    if (container) container.innerHTML = '<div>Header</div>';
}

export function renderFooter(container) {
    if (container) container.innerHTML = '<div>Footer</div>';
}

export function getUrlParams() {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    return Object.fromEntries(new URLSearchParams(hash).entries());
}

export function formatDate(value) {
    return format(value, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatShortDate(value) {
    return formatDate(value);
}

export function formatTime(value) {
    return format(value, { hour: 'numeric', minute: '2-digit' });
}

export function formatTimeRange(start, end) {
    const normalizedStart = normalizeDate(start);
    const normalizedEnd = normalizeDate(end);
    if (!normalizedStart || !normalizedEnd) return '';
    return \`\${formatTime(normalizedStart)} - \${formatTime(normalizedEnd)}\`;
}

export function getDefaultEndTime() {
    return '';
}

export async function fetchAndParseCalendar(url) {
    return (state().calendarEventsByUrl || {})[url] || [];
}

export function extractOpponent(summary, teamName) {
    const cleanSummary = String(summary || '');
    const prefix = \`\${teamName || ''} vs \`;
    return cleanSummary.startsWith(prefix) ? cleanSummary.slice(prefix.length) : cleanSummary;
}

export function isPracticeEvent(summary) {
    return /practice|training/i.test(String(summary || ''));
}

export function getCalendarEventStatus(event) {
    if (String(event?.status || '').toLowerCase() === 'cancelled') return 'cancelled';
    if (/\\[(?:canceled|cancelled)\\]/i.test(String(event?.summary || ''))) return 'cancelled';
    return 'confirmed';
}

export function getCalendarEventTrackingId(event) {
    return event?.uid || event?.id || '';
}

export function isTrackedCalendarEvent(event, trackedIds = []) {
    return trackedIds.includes(getCalendarEventTrackingId(event));
}

export function generateSeriesId() {
    return 'series-1';
}

export { expandRecurrence } from '/js/utils.js?recurrence-fixture';

export function formatRecurrence() {
    return '';
}

export async function shareOrCopy() {
    return true;
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
`,
    '/js/auth.js': `
export function checkAuth(callback) {
    Promise.resolve().then(() => callback({
        uid: 'coach-1',
        email: 'coach@example.com',
        displayName: 'Coach Example'
    }));
}
`,
    '/js/team-admin-banner.js': `
export function renderTeamAdminBanner(container) {
    if (container) container.innerHTML = '<div>Banner</div>';
}
`,
    '/js/team-access.js': `
export function getTeamAccessInfo() {
    return { hasAccess: true, accessLevel: 'full' };
}
`,
    '/js/live-game-state.js': `
export function resolvePreferredStatConfigId() {
    return null;
}
`,
    '/js/edit-schedule-cancel-game.js': `
export async function cancelScheduledGame() {
    return { cancelled: false, error: 'not implemented in test' };
}
`,
    '/js/edit-schedule-practice-payload.js': `
export function applyPracticeRecurrenceFields() {}
`,
    '/js/edit-schedule-practice-submit.js': `
export async function savePracticeForm() {
    return { savedPracticeId: 'practice-created' };
}
`,
    '/js/firebase.js': `
export const Timestamp = {
    fromDate(date) {
        return {
            toDate() {
                return date;
            }
        };
    }
};

export const auth = {
    currentUser: { getIdToken: async () => 'id-token' },
    app: { options: { projectId: 'demo-project' } }
};

export function deleteField() {
    return '__delete_field__';
}
`,
    '/js/vendor/firebase-app.js': `
export function getApp() {
    return {};
}
`,
    '/js/firebase-ai.js': `
const state = () => window.__editScheduleTestState || {};

export function getAI() {
    return {};
}

export function getGenerativeModel() {
    return {
        async generateContent(promptParts) {
            state().aiPromptParts = promptParts;
            return {
                response: {
                    text: () => JSON.stringify({ operations: state().aiOperations || [] })
                }
            };
        }
    };
}

export class GoogleAIBackend {}
export const Schema = {
    array: (value) => value,
    boolean: () => ({}),
    number: () => ({}),
    object: (value) => value,
    string: () => ({})
};
`,
    '/js/tournament-brackets.js': `
export function buildPoolStandingsIndex() {
    return new Map();
}

export function collectTournamentAdvancementPatches() {
    return [];
}

export function collectTournamentPoolSeeds() {
    return [];
}

export function describeTournamentSource() {
    return '';
}

export function planTournamentPoolAdvancement() {
    return { patches: [], warnings: [] };
}
`,
    '/js/tournament-standings.js': `
export function buildTournamentPoolStandings() {
    return {};
}

export function buildTournamentPoolOverrideKey(poolName = '') {
    return String(poolName || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'pool';
}

export function buildTournamentGroupOverrideKey(groupKey = '') {
    const normalized = String(groupKey || '').trim();
    return normalized ? 'group-' + normalized : null;
}
`,
    '/js/schedule-notifications.js': `
export function normalizeScheduleNotificationSettings() {
    return { enabled: false, reminderHours: 24 };
}

export function buildScheduleNotificationMetadata() {
    return {};
}

export function buildScheduleChangeMessage() {
    return '';
}

export function buildScheduleNotificationTargets() {
    return [];
}

export async function postScheduleNotificationTargets() {
    return { sent: false, sentCount: 0, failedCount: 0, failures: [], errorMessage: '' };
}

export function buildRsvpReminderMessage() {
    return '';
}

export async function sendPublicRsvpReminderEmails() {
    return { sent: false, sentCount: 0, failedCount: 0, failures: [], errorMessage: '' };
}

export function describeScheduleReminderWindow() {
    return 'Team default reminder window: 24 hours before event start.';
}

export function buildAvailabilityReminderRecipients() {
    return [];
}

export function buildAvailabilityReminderEmailPreview() {
    return { recipients: [], subject: '', body: '' };
}
`,
    '/js/schedule-csv-import.js': `
export const SCHEDULE_CSV_IMPORT_FIELDS = [];
export function buildScheduleImportPreview() { return []; }
export function inferScheduleCsvMapping() { return {}; }
export function normalizeScheduleImportDraft() { return {}; }
export function parseCsvText() { return []; }
`
};

function contentTypeFor(filePath) {
    if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
    if (filePath.endsWith('.js')) return 'application/javascript; charset=utf-8';
    if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
    if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
    if (filePath.endsWith('.png')) return 'image/png';
    return 'text/plain; charset=utf-8';
}

async function startStaticServer() {
    server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://127.0.0.1');
            let pathname = decodeURIComponent(url.pathname);
            if (pathname === '/') pathname = '/index.html';
            const filePath = path.join(siteRoot, pathname);
            const body = await readFile(filePath);
            res.writeHead(200, { 'content-type': contentTypeFor(filePath) });
            res.end(body);
        } catch (error) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            res.end(String(error));
        }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    serverOrigin = `http://127.0.0.1:${address.port}`;
}

async function stopStaticServer() {
    if (!server) return;
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    server = null;
    serverOrigin = null;
}

async function registerRoutes(page, { realPracticeSubmit = false } = {}) {
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://www.googletagmanager.com') {
            return route.fulfill({ contentType: 'application/javascript', body: '' });
        }
        if (url.origin === 'https://cdn.tailwindcss.com') {
            return route.fulfill({
                contentType: 'application/javascript',
                // Preserve hidden-state semantics without fetching the remote styling runtime.
                body: `window.tailwind = { config: {} };
                    const style = document.createElement('style');
                    style.textContent = '.hidden { display: none !important; }';
                    document.head.appendChild(style);`
            });
        }
        if (url.origin !== serverOrigin) return route.abort();

        if (url.search === '?recurrence-fixture') return route.continue();
        if (url.pathname === '/js/firebase-app-check-rest.js') {
            return route.fulfill({ contentType: 'application/javascript', body: 'export const getPrimaryAppCheckHeaders = () => ({});' });
        }
        if (realPracticeSubmit && ['/js/edit-schedule-practice-submit.js', '/js/edit-schedule-practice-payload.js'].includes(url.pathname)) {
            return route.continue();
        }
        const source = moduleSources[url.pathname];
        if (!source) return route.continue();
        return route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: source
        });
    });
}

function buildState(overrides = {}) {
    return {
        team: {
            id: 'team-1',
            name: 'Wildcats',
            sport: 'soccer',
            calendarUrls: ['https://calendar.test/team.ics']
        },
        teams: [],
        dbEvents: [],
        trackedUids: [],
        practiceSessions: [],
        calendarEventsByUrl: {},
        ...overrides
    };
}

function hashParamsFromHref(href) {
    const url = new URL(href, serverOrigin);
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    return new URLSearchParams(hash);
}

test.beforeAll(async () => {
    await startStaticServer();
});

test.afterAll(async () => {
    await stopStaticServer();
});

test.describe('edit schedule imported calendar rows', () => {
    test.beforeEach(async ({ page }) => {
        await registerRoutes(page);
    });

    test('renders imported practice rows with practice planning context', async ({ page }) => {
        const eventStart = '2030-04-04T19:00:00.000Z';
        const eventEnd = '2030-04-04T20:30:00.000Z';

        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            calendarEventsByUrl: {
                'https://calendar.test/team.ics': [
                    {
                        uid: 'practice-uid-1',
                        dtstart: eventStart,
                        dtend: eventEnd,
                        summary: 'Evening Practice',
                        location: 'Training Field'
                    }
                ]
            }
        }));

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Upcoming Practices' }).click();

        const scheduleList = page.locator('#schedule-list');
        await expect(scheduleList).toContainText('Calendar');
        await expect(scheduleList).toContainText('Practice');
        await expect(scheduleList).toContainText('Evening Practice');
        await expect(scheduleList).toContainText('Training Field');
        await expect(scheduleList).toContainText('Plan Practice');
        await expect(scheduleList).not.toContainText('Track');

        const importedPracticeRow = scheduleList.locator('div').filter({ hasText: 'Evening Practice' }).first();
        await expect(importedPracticeRow).toContainText('Training Field');

        const planLink = scheduleList.getByRole('link', { name: 'Plan Practice' });
        await expect(planLink).toHaveAttribute('href', /drills\.html#/);

        const params = hashParamsFromHref(await planLink.getAttribute('href'));
        expect(params.get('teamId')).toBe('team-1');
        expect(params.get('eventId')).toBe('practice-uid-1');
        expect(params.get('eventDate')).toBe('2030-04-04');
        expect(params.get('eventDuration')).toBe('90');
        expect(params.get('eventLocation')).toBe('Training Field');
        expect(params.get('eventTitle')).toBe('Evening Practice');
    });

    for (const width of [390, 1280]) {
        test(`keeps Maps decisions current after saving free text in Edit Schedule at ${width}px`, async ({ page }, testInfo) => {
            // Each fixture goes through a complete save and cold reload.
            test.setTimeout(60_000);
            await page.setViewportSize({ width, height: 844 });
            await registerRoutes(page, { realPracticeSubmit: true });
            await page.clock.setFixedTime(new Date('2029-12-01T12:00:00Z'));
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.addInitScript((state) => { window.__editScheduleTestState = state; }, buildState({
                persistPracticeUpdates: true,
                dbEvents: [
                    { id: 'saved-practice', type: 'practice', title: 'Saved Practice',
                        date: '2030-04-04T19:00:00Z', end: '2030-04-04T20:00:00Z', location: 'Legacy East' },
                    { id: 'saved-game', type: 'game', opponent: 'Saved Game',
                        date: '2030-04-06T19:00:00Z', location: 'TBD Gym' }
                ],
                calendarEventsByUrl: {
                    'https://calendar.test/team.ics': [
                        { uid: 'external-practice', dtstart: '2030-04-05T19:00:00Z',
                            summary: 'Imported Practice', location: "Dad's & <Annex>" },
                        { uid: 'external-game', dtstart: '2030-04-07T19:00:00Z',
                            summary: 'vs Imported Game', location: 'Blue Valley Rec' }
                    ]
                }
            }));
            const url = `${serverOrigin}/edit-schedule.html#teamId=team-1`;
            const list = page.locator('#schedule-list');
            const filter = name => page.getByRole('button', { name, exact: true }).click();
            const row = name => list.locator(':scope > div').filter({ hasText: name });
            const maps = name => row(name).locator('a[href^="https://www.google.com/maps/"]');
            const linked = async (name, location) => {
                await expect(maps(name)).toHaveAccessibleName(location);
                expect(new URL(await maps(name).getAttribute('href')).searchParams.get('query')).toBe(location);
            };
            const plain = async (name, location) => {
                await expect(row(name).getByText(location, { exact: true })).toBeVisible();
                await expect(maps(name)).toHaveCount(0);
            };

            await page.goto(url);
            await filter('Upcoming Games');
            await plain('Saved Game', 'TBD Gym');
            await linked('Imported Game', 'Blue Valley Rec');
            await filter('Upcoming Practices');
            await plain('Imported Practice', "Dad's & <Annex>");
            await linked('Saved Practice', 'Legacy East');
            await page.screenshot({ path: testInfo.outputPath('edit-practices.png') });

            const household = width === 390 ? "Parents' — knock first" : "Coach Taylor's house at the end of the road";
            await row('Saved Practice').getByRole('button', { name: 'Edit', exact: true }).click();
            await expect(page.locator('#practiceLocation')).toHaveValue('Legacy East');
            await page.locator('#practiceLocation').fill(household);
            await page.locator('#practice-notify-team').uncheck();
            await page.evaluate(() => { window.__editScheduleTestState.practiceSaveError = 'Offline fixture'; });
            const failure = page.waitForEvent('dialog');
            const submit = page.locator('#submit-practice-btn').click();
            const dialog = await failure;
            expect(dialog.message()).toContain('Offline fixture');
            await dialog.dismiss();
            await submit;
            expect(await page.evaluate(() => localStorage.getItem('fixture-practice-location'))).toBeNull();
            await page.reload();
            await filter('Upcoming Practices');
            await linked('Saved Practice', 'Legacy East');

            let previous = 'Legacy East';
            const arrivalNote = width === 390 ? 'Parents’ home walk around back' : 'Parents’ home once you get there knock';
            const pathNote = width === 390 ? 'Coach Taylor’s house take the gravel driveway all the way to the end' : 'Parents’ home walk to the back door first';
            const householdLabels = [
                household, arrivalNote, pathNote,
                'Coach Taylor’s house Go Around Back',
                'Parents’ home Through Back Gate',
                'Miller’s House at Riverbend', 'Miller’s House Take Five', 'Miller’s Place Walk of Fame',
                'Coach Taylor’s house walk to the back door closest to the garage',
                'Parents’ home walk about ten feet down the driveway',
                'Taylor’s house walk up the stairs one at a time'
            ];
            const namedVenue = width === 390 ? 'Riverside Minerals #8 North' : 'Legacy East';
            for (const location of [...householdLabels, namedVenue, 'Miller’s #7 North']) {
                await row('Saved Practice').getByRole('button', { name: 'Edit', exact: true }).click();
                await expect(page.locator('#practiceLocation')).toHaveValue(previous);
                await page.locator('#practiceLocation').fill(location);
                await page.locator('#practice-notify-team').uncheck();
                await page.locator('#submit-practice-btn').click();
                await expect.poll(() => page.evaluate(() => localStorage.getItem('fixture-practice-location'))).toBe(location);
                await filter('Upcoming Practices');
                if (householdLabels.includes(location)) await plain('Saved Practice', location);
                else await linked('Saved Practice', location);

                previous = location;
                await page.reload();
                await filter('Upcoming Practices');
                await expect(row('Saved Practice')).toHaveCount(1);
                if (householdLabels.includes(location)) await plain('Saved Practice', location);
                else await linked('Saved Practice', location);
            }
            expect(errors).toEqual([]);
        });
    }

    test('coalesces double taps and reuses the materialized game after cancelling the chooser', async ({ page }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            calendarEventsByUrl: {
                'https://calendar.test/team.ics': [
                    {
                        uid: 'calendar-game-uid-1',
                        dtstart: '2030-04-05T18:00:00.000Z',
                        dtend: '2030-04-05T20:00:00.000Z',
                        summary: 'Wildcats vs Tigers',
                        location: 'Field 1'
                    }
                ]
            }
        }));

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof window.trackCalendarEvent === 'function');
        expect(pageErrors).toEqual([]);

        const trackButton = page.locator('#schedule-list').getByRole('button', { name: 'Track' });
        await trackButton.evaluate((button) => {
            button.click();
            button.click();
        });
        await expect(page.locator('#basketball-tracker-modal')).toBeVisible();
        await page.waitForFunction(() => window.__editScheduleTestState?.materializeCalendarGameCalls?.length === 1);
        expect(await page.evaluate(() => window.__editScheduleTestState.createdCalendarGameIds)).toEqual(['calendar-created']);

        await page.locator('#basketball-tracker-cancel').click();
        await trackButton.click();
        await page.waitForFunction(() => window.__editScheduleTestState?.materializeCalendarGameCalls?.length === 2);
        await expect(page.locator('#basketball-tracker-modal')).toBeVisible();
        expect(await page.evaluate(() => window.__editScheduleTestState.createdCalendarGameIds)).toEqual(['calendar-created']);
    });

    test('suppresses tracked, conflicting, and cancelled imports from upcoming schedule filters', async ({ page }) => {
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            dbEvents: [
                {
                    id: 'db-existing-game',
                    type: 'game',
                    date: '2030-04-06T18:00:00.000Z',
                    opponent: 'Existing Opponent',
                    location: 'Main Field'
                }
            ],
            trackedUids: ['tracked-uid'],
            calendarEventsByUrl: {
                'https://calendar.test/team.ics': [
                    {
                        uid: 'tracked-uid',
                        dtstart: '2030-04-05T18:00:00.000Z',
                        dtend: '2030-04-05T20:00:00.000Z',
                        summary: 'Wildcats vs Tigers',
                        location: 'Field 1'
                    },
                    {
                        uid: 'conflict-uid',
                        dtstart: '2030-04-06T18:00:30.000Z',
                        dtend: '2030-04-06T20:00:30.000Z',
                        summary: 'Wildcats vs Bears',
                        location: 'Field 2'
                    },
                    {
                        uid: 'cancelled-uid',
                        dtstart: '2030-04-07T18:00:00.000Z',
                        dtend: '2030-04-07T20:00:00.000Z',
                        summary: '[CANCELED] Wildcats vs Storm',
                        location: 'Field 3',
                        status: 'CANCELLED'
                    }
                ]
            }
        }));

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });

        const scheduleList = page.locator('#schedule-list');
        await expect(scheduleList).toContainText('Existing Opponent');
        await expect(scheduleList).not.toContainText('Storm');
        await expect(scheduleList).not.toContainText('Cancelled');
        await expect(scheduleList).not.toContainText('Tigers');
        await expect(scheduleList).not.toContainText('Bears');
    });
});

test.describe('edit schedule Bulk AI image input', () => {
    test.beforeEach(async ({ page }) => {
        await registerRoutes(page);
    });

    test('accepts pasted schedule screenshots without blocking plain text paste', async ({ page }) => {
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState());

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await page.locator('#tab-bulk-ai').click();

        const plainTextPrevented = await page.locator('#bulk-text-input').evaluate((textarea) => {
            const dataTransfer = new DataTransfer();
            dataTransfer.setData('text/plain', 'only home games');
            const event = new ClipboardEvent('paste', {
                bubbles: true,
                cancelable: true,
                clipboardData: dataTransfer
            });
            textarea.dispatchEvent(event);
            return event.defaultPrevented;
        });
        expect(plainTextPrevented).toBe(false);

        const imagePastePrevented = await page.locator('#bulk-text-input').evaluate((textarea) => {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File(['schedule image'], 'schedule.png', { type: 'image/png' }));
            const event = new ClipboardEvent('paste', {
                bubbles: true,
                cancelable: true,
                clipboardData: dataTransfer
            });
            textarea.dispatchEvent(event);
            return event.defaultPrevented;
        });

        expect(imagePastePrevented).toBe(true);
        await expect(page.locator('#schedule-image-preview')).toBeVisible();
        await expect(page.locator('#schedule-image-preview-img')).toHaveAttribute('src', /^data:image\/png;base64,/);
    });

    test('keeps manual scheduling usable when optional AI fails and recovers after reload', async ({ page }) => {
        let blockAi = true;
        let aiRequests = 0;
        const errors = [];
        const dialogs = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', async dialog => {
            dialogs.push(dialog.message());
            await dialog.accept();
        });
        await page.route('**/js/firebase-ai.js*', route => {
            aiRequests += 1;
            return blockAi ? route.abort() : route.fallback();
        });
        await page.addInitScript(state => {
            window.__editScheduleTestState = state;
        }, buildState());
        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`);
        await expect(page.locator('#team-name-display')).toHaveText('Wildcats');
        await page.locator('#opponent').fill('Manual opponent');
        expect(aiRequests).toBe(0);
        await page.locator('#tab-bulk-ai').click();
        await page.locator('#bulk-text-input').fill('Practice next Monday');
        await page.locator('#process-ai-btn').click();
        await expect.poll(() => dialogs.some(text => text.startsWith('Error processing schedule with AI:'))).toBe(true);
        await expect(page.locator('#process-ai-btn')).toBeEnabled();
        await expect(page.locator('#ai-loading')).toBeHidden();
        await page.locator('#tab-add-game').click();
        await expect(page.locator('#opponent')).toHaveValue('Manual opponent');
        expect(errors).toEqual([]);

        // A failed dynamic import is cached by the browser; a reload allows a fresh request.
        blockAi = false;
        await page.reload();
        await expect(page.locator('#team-name-display')).toHaveText('Wildcats');
        await page.locator('#tab-bulk-ai').click();
        await page.locator('#bulk-text-input').fill('Practice next Monday');
        await page.locator('#process-ai-btn').click();
        await expect.poll(() => page.evaluate(() => window.__editScheduleTestState.aiPromptParts?.length || 0)).toBeGreaterThan(0);
        await expect(page.locator('#process-ai-btn')).toBeEnabled();
        expect(errors).toEqual([]);
    });

    test('previews and applies a recognized practice through the practice persistence path', async ({ page }) => {
        const aiRequests = [];
        const pageErrors = [];
        page.on('request', request => {
            if (/\/js\/firebase-ai\.js(?:\?|$)/.test(request.url())) aiRequests.push(request.url());
        });
        page.on('pageerror', error => pageErrors.push(error.message));
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            aiOperations: [{
                action: 'add',
                game: {
                    eventType: 'practice',
                    date: '2030-05-13T18:00:00',
                    endTime: '2030-05-13T19:30:00',
                    title: 'Practice',
                    location: 'Overland Trail Elementary',
                    assignments: [{ role: 'Snack', value: 'Taylor family' }]
                }
            }]
        }));
        page.on('dialog', (dialog) => dialog.accept());

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#team-name-display')).toHaveText('Wildcats');
        expect(pageErrors).toEqual([]);
        expect(aiRequests).toHaveLength(0);
        await page.locator('#tab-bulk-ai').click();
        await page.locator('#bulk-text-input').fill('Mon 13\n- Practice\n- At Overland Trail Elementary\n- 6:00 PM');
        await page.locator('#process-ai-btn').click();

        await expect.poll(() => aiRequests.length).toBe(1);
        expect(pageErrors).toEqual([]);
        const proposedChange = page.locator('#proposed-changes-list');
        await expect(proposedChange).toContainText('Add Practice');
        await expect(proposedChange.locator('input[placeholder="Location"]')).toHaveValue('Overland Trail Elementary');
        await expect(proposedChange.locator('input[placeholder^="Assignments"]')).toHaveValue('Snack:Taylor family');

        const promptText = await page.evaluate(() => window.__editScheduleTestState.aiPromptParts[0]);
        expect(promptText).toContain('extract game and practice information');
        expect(promptText).toContain('eventType="practice"');

        await page.locator('#apply-changes-btn').click();
        const practiceCall = await page.waitForFunction(() => window.__editScheduleTestState?.addPracticeCalls?.[0])
            .then((handle) => handle.jsonValue());
        expect(practiceCall.teamId).toBe('team-1');
        expect(practiceCall.practiceData).toMatchObject({
            title: 'Practice',
            location: 'Overland Trail Elementary',
            assignments: [{ role: 'Snack', value: 'Taylor family' }],
            source: 'bulk_ai'
        });
    });
});

test.describe('edit schedule season record fields', () => {
    test.beforeEach(async ({ page }) => {
        await registerRoutes(page);
    });

    test('hydrates saved season record fields and persists them on edit', async ({ page }) => {
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            dbEvents: [
                {
                    id: 'game-tournament-1',
                    type: 'game',
                    date: '2030-04-08T18:00:00.000Z',
                    opponent: 'Tigers',
                    location: 'Tournament Field',
                    status: 'completed',
                    homeScore: 2,
                    awayScore: 1,
                    seasonLabel: '2026 Spring',
                    competitionType: 'tournament',
                    countsTowardSeasonRecord: false
                }
            ]
        }));

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#schedule-list')).toContainText('No events scheduled.');
        await page.getByRole('button', { name: 'Past Events', exact: true }).click();
        await expect(page.locator('#schedule-list')).toContainText('Tigers');

        await expect(page.getByRole('link', { name: 'Recording', exact: true })).toHaveAttribute('href', 'game.html?editReplay=1#teamId=team-1&gameId=game-tournament-1');
        await page.getByRole('button', { name: 'Edit' }).click();
        await expect(page.getByRole('link', { name: 'Edit recording link' })).toHaveAttribute('href', 'game.html?editReplay=1#teamId=team-1&gameId=game-tournament-1');
        await expect(page.locator('#submit-game-btn')).toHaveText('Update Game');
        await expect(page.locator('#seasonLabel')).toHaveValue('2026 Spring');
        await expect(page.locator('#competitionType')).toHaveValue('tournament');
        await expect(page.locator('#countsTowardSeasonRecord')).not.toBeChecked();

        await page.locator('#submit-game-btn').click();

        const updateCall = await page.waitForFunction(() => window.__editScheduleTestState?.updateGameCalls?.[0]).then((handle) => handle.jsonValue());
        expect(updateCall.teamId).toBe('team-1');
        expect(updateCall.gameId).toBe('game-tournament-1');
        expect(updateCall.gameData.seasonLabel).toBe('2026 Spring');
        expect(updateCall.gameData.competitionType).toBe('tournament');
        expect(updateCall.gameData.countsTowardSeasonRecord).toBe(false);
        await expect(page.locator('#game-recording-edit')).toBeHidden();
        await expect(page.locator('#game-recording-edit-link')).not.toHaveAttribute('href');
    });

    test('infers a new league game season label and persists record opt-in', async ({ page }) => {
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState());

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await page.locator('#gameDate').fill('2030-05-02T19:30');
        await page.locator('#opponent').fill('Bears');
        await page.locator('#location').fill('Main Field');
        await page.locator('#seasonLabel').fill('');
        await page.locator('#competitionType').selectOption('league');
        await page.locator('#countsTowardSeasonRecord').check();
        await page.locator('#game-notify-team').uncheck();

        await page.locator('#submit-game-btn').click();

        const addCall = await page.waitForFunction(() => window.__editScheduleTestState?.addGameCalls?.[0]).then((handle) => handle.jsonValue());
        expect(addCall.teamId).toBe('team-1');
        expect(addCall.gameData.opponent).toBe('Bears');
        expect(addCall.gameData.seasonLabel).toBe('2030');
        expect(addCall.gameData.competitionType).toBe('league');
        expect(addCall.gameData.countsTowardSeasonRecord).toBe(true);
    });
});

test.describe('edit schedule Diamond pinned fields', () => {
    test.beforeEach(async ({ page }) => {
        await registerRoutes(page);
    });

    test('locks Diamond fields after auth and reload while omitting them from unrelated updates', async ({ page }) => {
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            configs: [
                { id: 'cfg-diamond', name: 'Diamond Baseball' },
                { id: 'cfg-other', name: 'Other config' }
            ],
            dbEvents: [{
                id: 'game-diamond-1',
                type: 'game',
                date: '2030-04-08T18:00:00.000Z',
                opponent: 'Tigers',
                location: 'Original Field',
                status: 'scheduled',
                trackingEngine: 'diamond-v2',
                isHome: true,
                statTrackerConfigId: 'cfg-diamond'
            }]
        }));

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Edit' }).click();

        await expect(page.locator('#homeAwayHome')).toBeDisabled();
        await expect(page.locator('#homeAwayAway')).toBeDisabled();
        await expect(page.locator('#homeAwayClear')).toBeDisabled();
        await expect(page.locator('#statConfig')).toBeDisabled();
        await expect(page.locator('#diamond-pinned-game-fields-note')).toBeVisible();

        await page.locator('#location').fill('Diamond Field');
        await page.evaluate(() => {
            document.getElementById('isHome').value = 'away';
            document.getElementById('statConfig').value = 'cfg-other';
        });
        await page.locator('#game-notify-team').uncheck();
        await page.locator('#submit-game-btn').click();

        const updateCall = await page.waitForFunction(() => window.__editScheduleTestState?.updateGameCalls?.[0])
            .then((handle) => handle.jsonValue());
        expect(updateCall.gameData.location).toBe('Diamond Field');
        expect(updateCall.gameData).not.toHaveProperty('isHome');
        expect(updateCall.gameData).not.toHaveProperty('statTrackerConfigId');
        expect(updateCall.gameData).not.toHaveProperty('opponentTeamId');

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Edit' }).click();
        await expect(page.locator('#homeAwayHome')).toBeDisabled();
        await expect(page.locator('#statConfig')).toBeDisabled();
    });

    test('keeps classic Home/Away and tracker controls editable and persists their values', async ({ page }) => {
        await page.addInitScript((state) => {
            window.__editScheduleTestState = state;
            window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
        }, buildState({
            configs: [
                { id: 'cfg-classic', name: 'Classic config' },
                { id: 'cfg-other', name: 'Other config' }
            ],
            dbEvents: [{
                id: 'game-classic-1',
                type: 'game',
                date: '2030-04-08T18:00:00.000Z',
                opponent: 'Tigers',
                location: 'Original Field',
                status: 'scheduled',
                isHome: true,
                statTrackerConfigId: 'cfg-classic'
            }]
        }));

        await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Edit' }).click();

        await expect(page.locator('#homeAwayAway')).toBeEnabled();
        await expect(page.locator('#statConfig')).toBeEnabled();
        await page.locator('#homeAwayAway').click();
        await page.locator('#statConfig').selectOption('cfg-other');
        await page.locator('#game-notify-team').uncheck();
        await page.locator('#submit-game-btn').click();

        const updateCall = await page.waitForFunction(() => window.__editScheduleTestState?.updateGameCalls?.[0])
            .then((handle) => handle.jsonValue());
        expect(updateCall.gameData.isHome).toBe(false);
        expect(updateCall.gameData.statTrackerConfigId).toBe('cfg-other');
    });
});

test.describe('legacy weekly practice defaults and occurrence dates', () => {
    for (const [timezoneId, width, clock] of [
        ['America/Chicago', 390, '2026-12-24T23:59'],
        ['America/Chicago', 1280, '2026-12-25T00:01'],
        ['America/Los_Angeles', 1280, '2026-12-25T00:01']
    ]) {
        test.describe(`${timezoneId}, ${width}px at ${clock}`, () => {
            test.use({ timezoneId, viewport: { width, height: 844 } });

            test('shows the card date in Manage, edit, and cancel without changing the occurrence key', async ({ page }) => {
                await registerRoutes(page);
                await page.clock.setFixedTime(new Date(clock + (timezoneId === 'America/Chicago' ? '-06:00' : '-08:00')));
                await page.addInitScript((state) => { window.__editScheduleTestState = state; }, buildState({
                    dbEvents: [{
                        id: 'overnight-series', type: 'practice', title: 'Overnight practice',
                        date: '2026-12-24T23:55', end: '2026-12-25T00:25',
                        startTime: '23:55', endTime: '00:25', endDayOffset: 1,
                        seriesId: 'series-1', isSeriesMaster: true,
                        recurrence: { freq: 'weekly', byDays: ['TH'], count: 3 }
                    }]
                }));
                await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`);
                await page.getByRole('button', { name: 'Upcoming Practices' }).click();
                const manage = (key) => page.locator(`button[onclick="editOccurrence('overnight-series', '${key}')"]`);
                for (const [key, label] of [
                    ['2026-12-24', '12/24/2026'], ['2026-12-31', '12/31/2026'], ['2027-01-07', '1/7/2027']
                ]) {
                    await manage(key).click();
                    await expect.soft(page.locator('#occurrence-choice-date')).toHaveText(label);
                    const dialogPromise = page.waitForEvent('dialog');
                    const click = page.locator('#cancel-this-occurrence-btn').click();
                    const dialog = await dialogPromise;
                    expect.soft(dialog.message()).toContain(label);
                    await dialog.dismiss();
                    await click;
                    await page.locator('#edit-this-occurrence-btn').click();
                    await expect.soft(page.locator('#occurrence-date-display')).toHaveText(label);
                    await expect(page.locator('#occurrence-iso-date')).toHaveValue(key);
                    await expect(page.locator('#occurrence-start-time')).toHaveValue('23:55');
                    await expect(page.locator('#occurrence-end-time')).toHaveValue('00:25');
                    await page.locator('#cancel-occurrence-edit-btn').click();
                }

                await manage('2026-12-31').click();
                await page.locator('#edit-this-occurrence-btn').click();
                await page.locator('#occurrence-start-time').fill('23:15');
                await page.locator('#occurrence-end-time').fill('23:45');
                await page.locator('#edit-occurrence-form button[type=submit]').click();
                await manage('2026-12-31').click();
                await page.locator('#edit-this-occurrence-btn').click();
                await expect(page.locator('#occurrence-end-time')).toHaveValue('23:45');
                await page.locator('#cancel-occurrence-edit-btn').click();

                await manage('2026-12-31').click();
                page.once('dialog', (dialog) => dialog.accept());
                await page.locator('#cancel-this-occurrence-btn').click();
                await expect(manage('2026-12-31')).toHaveCount(0);
                await expect(manage('2026-12-24')).toBeVisible();
                await expect(manage('2027-01-07')).toBeVisible();
                const [master] = await page.evaluate(() => window.__editScheduleTestState.dbEvents);
                expect(master).toMatchObject({
                    date: '2026-12-24T23:55', end: '2026-12-25T00:25',
                    exDates: ['2026-12-31'], overrides: { '2026-12-31': { startTime: '23:15', endTime: '23:45' } }
                });
            });
        });
    }

    test.describe('create in Chicago', () => {
        test.use({ timezoneId: 'America/Chicago' });
        test('tracks the start until a weekday is deliberately changed, including across a failed save', async ({ page }) => {
            await registerRoutes(page, { realPracticeSubmit: true });
            await page.clock.setFixedTime(new Date('2026-12-20T12:00-06:00'));
            await page.addInitScript((state) => { window.__editScheduleTestState = state; }, buildState({
                persistPracticeCreates: true, practiceSaveError: 'Offline'
            }));
            await page.goto(`${serverOrigin}/edit-schedule.html#teamId=team-1`);
            await page.locator('#tab-add-practice').click();
            const starts = page.locator('#practiceStart');
            const repeat = page.locator('#practiceRecurring');
            const day = (code) => page.locator(`.day-checkbox[value="${code}"]`);
            const selection = () => page.locator('.day-checkbox:checked').evaluateAll((boxes) => boxes.map((box) => box.value));
            await starts.fill('2026-12-24T23:55');
            await repeat.check();
            expect.soft(await selection()).toEqual(['TH']);
            await repeat.uncheck();
            await starts.fill('');
            await repeat.check();
            expect(await selection()).toEqual([]);
            for (const key of ['2026-12-24', '2026-12-31', '2027-01-07']) {
                await starts.fill(key + 'T23:55');
                expect.soft(await selection()).toEqual(['TH']);
            }
            await starts.fill('2027-01-08T23:55');
            expect.soft(await selection()).toEqual(['FR']);
            await day('FR').focus();
            await day('FR').press('Space');
            await expect(day('FR')).toBeFocused();
            await starts.fill('2026-12-24T23:55');
            await page.locator('#recurrenceFreq').selectOption('daily');
            await page.locator('#recurrenceFreq').selectOption('weekly');
            expect(await selection()).toEqual([]);
            await day('TU').check();
            await day('SA').check();
            await repeat.uncheck();
            await repeat.check();
            expect(await selection()).toEqual(['TU', 'SA']);
            await page.locator('#practiceEnd').fill('2026-12-25T00:25');
            await page.locator('#practice-notify-team').uncheck();
            const failure = page.waitForEvent('dialog');
            const submit = page.locator('#submit-practice-btn').click();
            const dialog = await failure;
            expect(dialog.message()).toContain('Offline');
            await dialog.dismiss();
            await submit;
            expect(await selection()).toEqual(['TU', 'SA']);
            await page.evaluate(() => { window.__editScheduleTestState.practiceSaveError = null; });
            await page.locator('#submit-practice-btn').click();
            await expect(starts).toHaveValue('');
            await starts.fill('2026-12-31T23:55');
            await repeat.check();
            expect.soft(await selection()).toEqual(['TH']);
        });
    });
});
