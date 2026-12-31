import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, runTransaction, Timestamp, updateDoc } from 'firebase/firestore';

const children = [
    { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9' },
    { teamId: 'team-2', teamName: 'Hawks', playerId: 'player-2', playerName: 'Sam Wing', playerNumber: '12' }
];

const dbStub = `
const children = ${JSON.stringify(children)};

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

export async function getParentDashboardData() {
    window.__registrationWorkflow.bootstrapCalls += 1;
    return { children: clone(window.roster || children), dashboardState: null, registrationApplications: [] };
}
export async function listParentRegistrationApplicationsPage(user, options = {}) {
    const cursor = options.cursor || null;
    window.__registrationWorkflow.pageCalls.push(cursor);
    if (window.registrationPage) return window.registrationPage(user.uid, cursor);
    const result = window.__registrationWorkflow.results.shift();
    if (result instanceof Error) throw result;
    return clone(result || { applications: [], errors: [], nextCursor: null, retryCursor: null });
}
export async function redeemParentInvite() {}
export async function getTeam(teamId) { return { id: teamId, name: teamId }; }
export async function getTeams() { return window.requestTeams?.() || []; }
export async function getPlayers(teamId) { return window.requestRoster?.(teamId) || []; }
export async function getGames(teamId) {
    return clone((window.__PARENT_GAMES__ || []).filter((game) => !game.teamId || game.teamId === teamId));
}
export async function getTrackedCalendarEventUids() { return []; }
export async function getUnreadChatCounts() { return {}; }
export async function getPracticeSessions(team) { return window.sessions?.(team) || []; }
export async function getPracticePacketCompletions() { window.reads.push("list"); }
export async function upsertPracticePacketCompletion(...args) { return window.save(...args); }
export async function updateUserProfile() {}
export async function getUserProfile() { await window.repair?.(); return { parentOf: clone(window.roster || children) }; }
export async function submitRsvp() {}
export async function submitRsvpForPlayer() {}
export async function getMyRsvps() { return []; }
export async function getRsvpSummaries() { return new Map(); }
export async function createRideOffer() {}
export async function listRideOffersForEvent(team, game, opts) { return window.readRides?.(opts.requesterUserId) || []; }
export async function requestRideSpot() {}
export async function updateRideRequestStatus() {}
export async function closeRideOffer() {}
export async function cancelRideRequest() {}
export async function getAggregatedStatsForPlayer() { return {}; }
export async function createParentMembershipRequest(...args) { return window.submitAccess?.(...args); }
export async function listParentTeamFeeRecipients() { return []; }
export async function listCertificatesForPlayer() { return []; }
export async function claimAssignmentSlot() {}
export async function releaseAssignmentClaim() {}
export async function getAssignmentClaims() { return {}; }
export async function inviteCoParentToAthlete() { return { code: 'COPARENT1' }; }
export async function createFamilyShareToken(ownerUserId, tokenChildren, label, extraCalendarUrls) {
    window.__familyShareWorkflow.creates.push({
        ownerUserId,
        children: clone(tokenChildren),
        label,
        extraCalendarUrls: clone(extraCalendarUrls)
    });
    if (window.createShareToken) return window.createShareToken(ownerUserId);
    window.__familyShareWorkflow.createdToken = {
        id: 'token-created',
        label,
        children: clone(tokenChildren),
        extraCalendarUrls: clone(extraCalendarUrls),
        createdAt: new Date('2026-07-05T12:00:00Z')
    };
    return 'token-created';
}
export async function listFamilyShareTokens(ownerUserId) {
    window.__familyShareWorkflow.listCalls.push(ownerUserId);
    if (window.listShareTokens) return window.listShareTokens(ownerUserId);
    return window.__familyShareWorkflow.createdToken ? [clone(window.__familyShareWorkflow.createdToken)] : [];
}
export async function revokeFamilyShareToken() {}
export async function updateFamilyShareTokenCalendars() {}
`;

const utilsStub = `
export function renderHeader() {}
export function renderFooter() {}
export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
export async function fetchAndParseCalendar() { return []; }
export function extractOpponent(event) { return event?.opponent || ''; }
export function isPracticeEvent(event) { return event?.type === 'practice'; }
export function expandRecurrence(events = []) { return events; }
export function getCalendarEventTrackingId(event) { return event?.id || ''; }
export function isTrackedCalendarEvent() { return false; }
`;

const authStub = `
export async function requireAuth() {
    return window.viewer.currentUser;
}
export function checkAuth(callback) {
    if (window.holdHeaderAuth) window.finishHeaderAuth = () => callback(window.viewer.currentUser);
    else callback(window.viewer.currentUser);
}
`;

const viewerStub = `
export const auth = window.viewer = { currentUser: { uid: 'parent-1' } };
export function onAuthStateChanged(_, callback) {
    window.switchViewer = uid => callback(auth.currentUser = uid ? { uid } : null);
    callback(auth.currentUser);
}
export const doc = (_, ...parts) => parts.join('/');
`;

const parentIncentivesStub = `
export async function getIncentiveRules(userId) { return window.readIncentives?.(userId) || []; }
export async function saveIncentiveRule() {}
export async function toggleIncentiveRule() {}
export async function retireIncentiveRule() {}
export async function markGamePaid() {}
export async function unmarkGamePaid() {}
export async function getPaidGames() { return []; }
export function calculateEarnings(rules) { return { totalCents: rules[0]?.amountCents || 0, rows: [] }; }
export function formatCents(cents = 0) { return '$' + (cents / 100).toFixed(2); }
export function getApplicableRulesForGame(rules) { return rules; }
export async function getStatOptionsForTeam() { return []; }
export function renderIncentivesPanel() { return '<div id="incentive-rule-builder" class="hidden"></div>'; }
export function renderRuleBuilder() { return '<input id="incentive-stat-key" value="hits">'; }
export function getCapSetting() { return null; }
export async function saveCapSetting() {}
`;

async function mockParentDashboardModules(page, { useFamilyPlan = false } = {}) {
    await page.addInitScript(() => {
        window.__familyShareWorkflow = { creates: [], listCalls: [], alerts: [], copied: [], createdToken: null };
        window.__registrationWorkflow = { bootstrapCalls: 0, pageCalls: [], results: [] };
        window.alert = (message) => window.__familyShareWorkflow.alerts.push(String(message));
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: async (value) => window.__familyShareWorkflow.copied.push(String(value))
            }
        });
    });

    await page.route(/https:\/\/www\.googletagmanager\.com\/.*/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
    await page.route(/https:\/\/cdn\.tailwindcss\.com\/.*/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'window.tailwind = window.tailwind || { config: {} };'
    }));
    await page.route(/\/js\/telemetry\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
    await page.route(/\/js\/db\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: dbStub }));
    await page.route(/\/js\/parent-membership-cancellation\.js(\?.*)?$/, route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            export async function listMyParentMembershipRequests(uid) {
                const data = await window.listAccess?.(uid);
                return Array.isArray(data) || !data ? { rows: data || [], confirmed: true } : data;
            }
            export async function cancelParentMembershipRequest(...args) { return window.cancelAccess(...args); }
            export function classifyParentMembershipSelection(selection, row) {
                if (!row) return 'missing';
                if (['approved', 'denied'].includes(row.status)) return 'decided';
                return selection.stamp === row.selection?.stamp ? 'same' : 'changed';
            }
        `
    }));
    await page.route('**/vendor/firebase-firestore.js', route => route.fulfill({
        contentType: 'application/javascript',
        body: `export async function getDocFromServer(path) {
            if (!path.startsWith('users/')) return window.read(path);
            await window.repair?.();
            return {
                id: path.split('/').pop(),
                metadata: { hasPendingWrites: false, fromCache: false },
                exists: () => true,
                data: () => ({ parentOf: window.packetProfile || window.roster || ${JSON.stringify(children)} })
            };
        }`
    }));
    await page.route(/\/js\/utils\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: utilsStub }));
    await page.route(/\/js\/auth\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: authStub }));
    await page.route(/\/js\/firebase\.js(\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: viewerStub + 'export const db = {}; export const functions = {}; export function httpsCallable() { return async (args) => window.sendInvite?.(args) || ({ data: {} }); }'
    }));
    await page.route(/\/js\/parent-incentives\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: parentIncentivesStub }));
    await page.route(/\/js\/schedule-watch-cta\.js(\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
export function hasReplayVideoEvidence(game = {}) {
    return Boolean(game.replayVideo?.publicUrl || game.recordedVideo?.url || game.replayVideoUrl);
}
export function resolveScheduleWatchCta(game = {}) {
    const hasStatsheetReplay = game.status === 'completed' && game.liveStatus === 'scheduled' && game.hasReplayVideo === true;
    const hasTimelineReplay = !game.status && game.liveStatus === 'completed';
    if (hasStatsheetReplay || hasTimelineReplay) {
        return {
            kind: 'replay',
            label: 'Watch Replay',
            href: 'live-game-overlay.html?teamId=' + game.teamId + '&gameId=' + game.id + '&replay=true'
        };
    }
    return null;
}`
    }));
    await page.route(/\/js\/parent-dashboard-rsvp\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function resolveRsvpPlayerIdsForSubmission() { return []; } export function resolveMyRsvpByChildForGame() { return {}; }' }));
    await page.route(/\/js\/parent-dashboard-rsvp-controls\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function createParentDashboardRsvpController() { return {}; }' }));
    await page.route(/\/js\/rideshare-helpers\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function getEventRideshareSummary() { return { seatsLeft: 0, requests: 0, isFull: false }; } export function getOfferSeatInfo() { return { seatCountConfirmed: 0, seatCapacity: 0, seatsLeft: 0 }; }' }));
    await page.route(/\/js\/snack-helpers\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function mergeAssignmentsWithClaims(assignments = []) { return assignments; }' }));
    await page.route(/\/js\/parent-dashboard-rideshare-controls\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function resolveSelectedRideChildId({ defaultChildId }) { return defaultChildId || ""; } export function getRideOfferUiState() { return { myRequest: null, canRequest: false, statusText: "" }; } export function createRideRequestHandlers() { return {}; }' }));
    await page.route(/\/js\/rsvp-hydration\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function applyRsvpHydration() {}' }));
    await page.route(/\/js\/parent-dashboard-fees\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function handleParentTeamFeeCheckoutClick() {} export function renderParentTeamFees() { return ""; }' }));
    await page.route(/\/js\/stripe-service\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export async function initiateTeamFeeCheckout() { return {}; }' }));
    if (!useFamilyPlan) await page.route(/\/js\/family-plan\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export async function renderFamilyPlanSection(el) { if (el) el.innerHTML = ""; }' }));
    await page.route(/\/js\/availability-preferences\.js(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: 'export function buildAvailabilityNoteRows() { return []; } export function formatAvailabilityCutoff() { return ""; } export function isAvailabilityLocked() { return false; } export function normalizeAvailabilityPreferences(value = {}) { return value; }' }));
}

test('parent dashboard appends and retries registration pages without rerunning bootstrap', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mockParentDashboardModules(page);
    await page.addInitScript(() => {
        window.__registrationWorkflow.results = [
            {
                applications: [
                    { id: 'newest', registrationKey: 'registrations/newest', playerName: 'Newest Player', programName: 'Fall', teamName: 'Bears', status: 'pending', statusLabel: 'Pending Review', submittedAt: '2026-07-03T00:00:00Z' },
                    { id: 'duplicate', registrationKey: 'registrations/duplicate', playerName: 'Duplicate Player', programName: 'Fall', teamName: 'Bears', status: 'pending', statusLabel: 'Pending Review', submittedAt: '2026-07-02T00:00:00Z' }
                ],
                errors: [],
                nextCursor: { guardianEmail: 'page-1' },
                retryCursor: null
            },
            {
                applications: [
                    { id: 'duplicate', registrationKey: 'registrations/duplicate', playerName: 'Duplicate Player', programName: 'Fall', teamName: 'Bears', status: 'pending', statusLabel: 'Pending Review', submittedAt: '2026-07-02T00:00:00Z' }
                ],
                errors: [{ message: 'Some registration applications could not be loaded.' }],
                nextCursor: { guardianEmail: 'page-1' },
                retryCursor: { guardianEmail: 'page-1' }
            },
            {
                applications: [
                    { id: 'oldest', registrationKey: 'registrations/oldest', playerName: 'Oldest Player', programName: 'Spring', teamName: 'Hawks', status: 'enrolled', statusLabel: 'Enrolled', submittedAt: '2026-07-01T00:00:00Z' }
                ],
                errors: [],
                nextCursor: null,
                retryCursor: null
            }
        ];
    });

    await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => pageErrors).toEqual([]);
    await expect(page.locator('#registration-load-more-btn')).toBeVisible();
    await page.locator('#registration-load-more-btn').click();

    await expect(page.locator('#registration-retry-btn')).toBeVisible();
    await expect(page.locator('#registration-applications-list')).toContainText('Newest Player');
    await expect(page.locator('#registration-applications-list').getByText('Duplicate Player')).toHaveCount(1);
    await page.locator('#registration-retry-btn').click();

    await expect(page.locator('#registration-applications-list')).toContainText('Oldest Player');
    await expect(page.locator('#registration-load-more-btn')).toHaveCount(0);
    await expect(page.locator('#registration-applications-list > div .font-semibold').filter({ hasText: /Player/ })).toHaveText([
        'Newest Player',
        'Duplicate Player',
        'Oldest Player'
    ]);
    await expect.poll(() => page.evaluate(() => ({
        bootstrapCalls: window.__registrationWorkflow.bootstrapCalls,
        pageCalls: window.__registrationWorkflow.pageCalls
    }))).toEqual({
        bootstrapCalls: 1,
        pageCalls: [null, { guardianEmail: 'page-1' }, { guardianEmail: 'page-1' }]
    });
});

for (const outcome of ['success', 'error']) {
    test(`registration stays scoped to the active account after a delayed ${outcome}`, async ({ page }) => {
        await mockParentDashboardModules(page);
        await page.addInitScript(() => {
            window.registrationRequests = [];
            window.registrationPage = (uid, cursor) => new Promise((resolve, reject) => {
                window.registrationRequests.push({ uid, cursor, resolve, reject });
            });
        });
        await page.goto('/parent-dashboard.html');

        const list = page.locator('#registration-applications-list');
        const requestedPages = () => page.evaluate(() =>
            window.registrationRequests.map(({ uid, cursor }) => ({ uid, cursor })));
        await expect.poll(requestedPages).toEqual([{ uid: 'parent-1', cursor: null }]);
        await page.evaluate(() => window.switchViewer('parent-2'));
        await expect.poll(requestedPages).toEqual([
            { uid: 'parent-1', cursor: null },
            { uid: 'parent-2', cursor: null }
        ]);
        await page.evaluate((outcome) => {
            const request = window.registrationRequests[0];
            if (outcome === 'error') request.reject(new Error('temporary failure'));
            else request.resolve({ applications: [], errors: [], nextCursor: null });
        }, outcome);
        await expect(list).toHaveText('Loading applications...');
        await page.evaluate(() => window.registrationRequests[1].resolve({
            applications: [{ id: 'current', playerName: 'Current Player', statusLabel: 'Pending' }],
            errors: [],
            nextCursor: { submittedByUserId: 'current-page' }
        }));
        await expect(list).toContainText('Current Player');
        await expect(list.getByRole('button', { name: 'Retry' })).toHaveCount(0);
        await list.getByRole('button', { name: 'Load more' }).click();
        await expect.poll(requestedPages).toHaveLength(3);
        expect((await requestedPages())[2]).toEqual({
            uid: 'parent-2', cursor: { submittedByUserId: 'current-page' }
        });
    });
}

test('parent dashboard creates family share links with hydrated children and extra calendars', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mockParentDashboardModules(page);

    await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => pageErrors).toEqual([]);
    await expect(page.locator('#new-share-link-btn')).toBeEnabled();
    await expect(page.locator('#share-links-list')).toContainText('No active share links yet');

    await page.locator('#new-share-link-btn').click();
    await expect(page.locator('#share-link-form')).not.toHaveClass(/hidden/);
    await expect(page.locator('#share-link-player-summary')).toContainText('2 linked players');

    await page.locator('#share-link-label').fill('Grandparents');
    await page.locator('#share-form-calendar-input').fill('webcal://league.example.test/calendar.ics');
    await page.locator('#share-form-calendar-add-btn').click();
    await expect.poll(() => page.evaluate(() => window.__familyShareWorkflow.alerts)).toEqual([
        'Please enter a valid URL starting with http:// or https://'
    ]);
    await expect.poll(() => page.evaluate(() => window.__familyShareWorkflow.creates.length)).toBe(0);

    const extraCalendarUrl = 'https://league.example.test/calendar.ics';
    await page.locator('#share-form-calendar-input').fill(extraCalendarUrl);
    await page.locator('#share-form-calendar-add-btn').click();
    await page.locator('#share-form-calendar-input').fill(extraCalendarUrl);
    await page.locator('#share-form-calendar-add-btn').click();
    await expect(page.locator('#share-form-calendar-list').getByText(extraCalendarUrl)).toHaveCount(1);

    await page.locator('#create-share-link-btn').click();

    await expect.poll(() => page.evaluate(() => window.__familyShareWorkflow.creates)).toEqual([{
        ownerUserId: 'parent-1',
        children,
        label: 'Grandparents',
        extraCalendarUrls: [extraCalendarUrl]
    }]);
    await expect(page.locator('#share-link-form')).toHaveClass(/hidden/);
    await expect(page.locator('#share-form-calendar-list').getByText(extraCalendarUrl)).toHaveCount(0);
    await expect(page.locator('#share-link-label')).toHaveValue('');
    await expect(page.locator('#share-link-workflow-status')).toContainText('Link created and copied to clipboard.');
    await expect(page.locator('#share-links-list')).toContainText('Grandparents');
    await expect(page.locator('#share-links-list')).toContainText('Extra Calendars (1)');
    await expect(page.locator('#share-links-list a', { hasText: 'Open' })).toHaveAttribute('href', `${baseURL}/app/#/family/token-created`);
    await expect.poll(() => page.evaluate(() => window.__familyShareWorkflow.copied)).toEqual([
        `${baseURL}/app/#/family/token-created`
    ]);
    await expect.poll(() => page.evaluate(() => window.__familyShareWorkflow.listCalls.length)).toBeGreaterThanOrEqual(2);
});

test('Family Share resets the draft and keeps only the current account list', async ({ page, baseURL }) => {
    await mockParentDashboardModules(page);
    await page.addInitScript(() => {
        window.listShareTokens = (uid) => uid === 'parent-1'
            ? new Promise(resolve => { window.releaseOldShareList = resolve; })
            : [{ id: 'current-link', label: 'Current family link', createdAt: '2026-07-05' }];
    });
    await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
    const list = page.locator('#share-links-list');
    const form = page.locator('#share-link-form');
    const newButton = page.locator('#new-share-link-btn');
    const label = page.locator('#share-link-label');
    const calendar = page.locator('#share-form-calendar-input');
    await expect(list).toContainText('Loading share links...');
    await newButton.click();
    await label.fill('First account draft');
    await calendar.fill('https://example.test/added.ics');
    await page.locator('#share-form-calendar-add-btn').click();
    await calendar.fill('https://example.test/unsubmitted.ics');
    await expect(page.locator('#share-form-calendar-list')).toContainText('added.ics');

    const duringSwitch = await page.evaluate(() => {
        window.switchViewer('parent-2');
        return document.getElementById('share-links-list').textContent;
    });
    await expect(form).toHaveClass(/hidden/);
    expect(duringSwitch).toBe('');
    await expect(newButton).toHaveAttribute('aria-expanded', 'false');
    await expect(list).toContainText('Current family link');

    await page.evaluate(async () => {
        window.releaseOldShareList([{ id: 'old-link', label: 'Previous family link', createdAt: '2026-07-05' }]);
        await new Promise(resolve => setTimeout(resolve, 0));
    });
    await expect(list).toContainText('Current family link');
    await expect(list).not.toContainText('Previous family link');
    await newButton.click();
    await expect(label).toHaveValue('');
    await expect(calendar).toHaveValue('');
    await expect(page.locator('#share-form-calendar-list')).toBeEmpty();
});

for (const delayedStep of ['create', 'refresh']) {
    test(`Family Share ignores an earlier account's delayed ${delayedStep}`, async ({ page, baseURL }) => {
        await mockParentDashboardModules(page);
        await page.addInitScript((step) => {
            let initial = true;
            window.createShareToken = () => step === 'create'
                ? new Promise(resolve => { window.releaseShareWork = () => resolve('old-link'); })
                : 'old-link';
            window.listShareTokens = (uid) => {
                if (uid !== 'parent-1') return [{ id: 'current-link', label: 'Current family link', createdAt: '2026-07-05' }];
                if (initial) {
                    initial = false;
                    return [];
                }
                return new Promise(resolve => { window.releaseShareWork = () => resolve([]); });
            };
        }, delayedStep);
        await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
        const list = page.locator('#share-links-list');
        const createButton = page.locator('#create-share-link-btn');
        await expect(list).toContainText('No active share links yet');
        await page.locator('#new-share-link-btn').click();
        await createButton.click();
        await expect.poll(() => page.evaluate(() => typeof window.releaseShareWork)).toBe('function');
        await expect(createButton).toBeDisabled();

        await page.evaluate(() => window.switchViewer('parent-2'));
        await expect(list).toContainText('Current family link');
        await page.locator('#new-share-link-btn').click();
        await page.locator('#share-link-label').fill('Current draft');
        await expect(createButton).toHaveText('Create Link');
        await expect(createButton).toBeEnabled();
        await page.evaluate(async () => {
            window.releaseShareWork();
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        await expect(list).toContainText('Current family link');
        await expect(page.locator('#share-link-label')).toHaveValue('Current draft');
        await expect(createButton).toBeVisible();
        await expect(createButton).toBeEnabled();
        await expect(page.locator('#share-link-workflow-status')).toBeEmpty();
        expect(await page.evaluate(() => window.__familyShareWorkflow.copied)).toEqual([]);
    });
}

test('parent dashboard preserves linked replay evidence while mapping a statsheet-completed game', async ({ page, baseURL }) => {
    await page.clock.setFixedTime(new Date('2030-09-10T17:00:00Z'));
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mockParentDashboardModules(page);
    await page.addInitScript(() => {
        window.__PARENT_GAMES__ = [
            {
                id: 'game-replay-1',
                teamId: 'team-1',
                date: '2030-09-10T19:00:00Z',
                opponent: 'Tigers',
                status: 'completed',
                liveStatus: 'scheduled',
                replayVideo: { publicUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }
            },
            {
                id: 'game-timeline-1',
                teamId: 'team-1',
                date: '2030-09-11T19:00:00Z',
                opponent: 'Bears',
                liveStatus: 'completed'
            },
            {
                id: 'next-game',
                teamId: 'team-1',
                date: '2030-09-12T19:00:00Z',
                opponent: 'Next fixture',
                status: 'scheduled'
            }
        ];
    });

    await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => pageErrors).toEqual([]);
    const list = page.locator('#schedule-list');
    await expect(list).toContainText('Next fixture');
    await expect(list.getByRole('link', { name: 'Watch Replay' })).toHaveCount(0);
    await page.locator('#schedule-filter-past-all').press('Enter');
    const replayLinks = list.getByRole('link', { name: 'Watch Replay' });
    await expect(replayLinks).toHaveCount(2);
    for (const gameId of ['game-replay-1', 'game-timeline-1']) {
        const href = `live-game-overlay.html?teamId=team-1&gameId=${gameId}&replay=true`;
        await expect(replayLinks.and(list.locator(`a[href="${href}"]`))).toBeVisible();
    }
});

for (const state of ['locked', 'allowed', 'server denied', 'account switch']) {
    test(`legacy dashboard household issuance: ${state}`, async ({ page, baseURL }) => {
        await mockParentDashboardModules(page, { useFamilyPlan: true });
        await page.addInitScript(() => { window.__issuedInvites = []; });
        await page.route(/\/js\/premium-entitlements\.js(\?.*)?$/, (route) => route.fulfill({
            contentType: 'application/javascript',
            body: `export async function readAccountPremiumEntitlement({ feature } = {}) {
                if (${state === 'account switch'} && feature && window.viewer.currentUser.uid === 'parent-1') {
                    await new Promise(resolve => { window.releaseInviteEntitlement = resolve; });
                }
                return { state: '${state === 'locked' ? 'locked' : 'unlocked'}' };
            }`
        }));
        await page.route(/\/js\/firebase\.js(\?.*)?$/, (route) => route.fulfill({
            contentType: 'application/javascript',
            body: `
                ${viewerStub}
                export const db = {};
                export const functions = {};
                export const collection = (_db, path) => path;
                export async function getDocs(path) {
                    const members = path.endsWith('/familyMemberships') ? window.__issuedInvites : [];
                    return { docs: members.map((member) => ({ id: 'member-1', data: () => member })) };
                }
                export function httpsCallable(_functions, name) {
                    if (name !== 'createHouseholdInvite') throw new Error('Unexpected callable');
                    return async (member) => {
                        if (${state === 'server denied'}) throw new Error('Premium access is required to issue this invite.');
                        const code = 'SAFE2345';
                        const inviteUrl = 'https://allplays.ai/app/#/accept-invite?code=SAFE2345&type=household';
                        window.__issuedInvites.push({ ...member, status: 'pending', accessCode: code, inviteUrl });
                        return { data: { code, inviteUrl } };
                    };
                }`
        }));
        await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
        const card = page.locator('#family-plan-card');
        const email = card.locator('#family-plan-member-email');
        if (state === 'locked') {
            await expect(card).toContainText('Premium');
            await expect(email).toBeDisabled();
            expect(await page.evaluate(() => window.__issuedInvites)).toEqual([]);
            return;
        }
        await card.locator('#family-plan-player-link').selectOption('team-1::player-1');
        await email.fill('invitee@example.test');
        await card.locator('#family-plan-add-member-btn').click();
        if (state === 'account switch') {
            await expect.poll(() => page.evaluate(() => typeof window.releaseInviteEntitlement)).toBe('function');
            await page.evaluate(() => switchViewer('parent-2'));
            await expect(email).toHaveValue('');
            await card.locator('#family-plan-player-link').selectOption('team-1::player-1');
            await email.fill('current@example.test');
            await card.locator('#family-plan-add-member-btn').click();
            await expect(card).toContainText('SAFE2345');
            const dispatched = await page.evaluate(async () => {
                window.releaseInviteEntitlement();
                await new Promise(resolve => setTimeout(resolve, 0));
                return window.__issuedInvites.map(member => member.email);
            });
            expect(dispatched).toEqual(['current@example.test']);
            return;
        }
        if (state === 'server denied') {
            await expect(card.locator('#family-plan-validation')).toHaveText('Premium access is required to issue this invite.');
            await expect(card.getByText('SAFE2345', { exact: true })).toHaveCount(0);
            expect(await page.evaluate(() => window.__issuedInvites)).toEqual([]);
        } else {
            await expect(card).toContainText('SAFE2345');
            await expect(card.getByText('https://allplays.ai/app/#/accept-invite?code=SAFE2345&type=household', { exact: true })).toBeVisible();
        }
    });
}

async function packetDashboard(page, { profile } = {}) {
    await mockParentDashboardModules(page);
    if (profile) await page.addInitScript(links => { window.packetProfile = links; }, profile);
    await page.addInitScript(() => {
        const linked = (teamId, playerId) => ({ teamId, teamName: teamId, playerId, playerName: playerId });
        window.roster = [linked('a','one'), linked('a','two'), linked('a','two'), linked('b','three')];
        window.sessions = team => {
            const packet = { id: 'shared', title: team, date: new Date(), homePacketGenerated: true,
                homePacketContent: { blocks: [{ title: 'Drill ' + team }] } };
            return [packet, packet, { ...packet, id: 'invalid', date: null },
                { ...packet, id: 'empty', homePacketContent: { blocks: [] } },
                { ...packet, id: 'attendance', homePacketGenerated: false, attendance: { players: [{ status: 'late' }] } }];
        };
        window.reads = [];
        window.writes = [];
        window.read = async path => {
            window.reads.push(path);
            const id = path.split('/').pop();
            const [parentUserId, childId] = id.split('__');
            if (childId === 'two' && !window.saved) throw new Error('denied');
            return { id, metadata: { hasPendingWrites: false, fromCache: false },
                exists: () => childId !== 'three', data: () => ({ parentUserId, childId, status: 'completed' }) };
        };
        window.save = (...args) => new Promise(resolve => {
            window.writes.push(args);
            window.confirmSave = () => { window.saved = true; resolve(); };
        });
    });
    await page.goto('/parent-dashboard.html');
    const cards = page.locator('#practice-packets-list');
    await expect(cards).toContainText('Drill a');
    return cards;
}

test('packet status stays scoped across sibling retries, preview, filters and team calendar', async ({ page }) => {
    const cards = await packetDashboard(page);
    const preview = page.locator('#packet-preview-content');
    const path = (team, child) => `teams/${team}/practiceSessions/shared/packetCompletions/parent-1__${child}`;
    expect(await page.evaluate(() => reads.sort())).toEqual([path('a','one'), path('a','two'), path('b','three')]);
    await expect(cards).toContainText('Packet Completed: 1/2');
    await expect(cards.getByRole('status')).toHaveText('Completion status unavailable');
    await cards.getByText('Open Packet').first().click();
    await expect(preview.getByRole('status')).toBeVisible();
    expect(await page.evaluate(() => reads.slice(3))).toEqual([path('a','two')]);
    const mark = preview.getByText('Mark Complete: two');
    await mark.press('Enter');
    await cards.getByText('Mark Complete: two').evaluate(el => el.click());
    await expect(mark).toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => page.evaluate(() => writes)).toEqual([['a','shared', expect.objectContaining({ parentUserId: 'parent-1', childId: 'two' })]]);
    await page.evaluate(() => confirmSave());
    await expect(preview.getByText('Completed: two')).toBeFocused();
    await expect(cards).toContainText('Packet Completed: 2/2');
    await expect(cards.getByRole('status')).toHaveCount(0);
    await page.locator("#packet-preview-modal button[onclick]").click();
    await page.locator('#packet-filter-past').click();
    await expect(cards.getByRole('button')).toHaveCount(0);
    await expect(preview.getByRole('button')).toHaveCount(0);
    await page.selectOption('#player-filter', 'three');
    await page.click('#schedule-view-calendar');
    await page.locator('#schedule-calendar-grid [onclick*="openScheduleDayModal"]').first().click();
    await page.locator('#schedule-day-modal-content').getByText('Open Packet').first().click();
    await expect(preview).toContainText('Drill b');
    await preview.getByText('Mark Complete: three').click();
    await expect.poll(() => page.evaluate(() => writes[1]?.slice(0,2))).toEqual(['b','shared']);
});

test('Dashboard packet card and preview use the confirmed roster', async ({ page }) => {
    const cards = await packetDashboard(page, { profile: [
        { teamId: 'a', playerId: 'one' }, { teamId: 'b', playerId: 'three' }
    ] });
    const preview = page.locator('#packet-preview-content');
    await expect(cards).toContainText('Packet Completed: 1/1');
    await cards.getByText('Open Packet').first().click();
    await expect(preview.getByRole('button')).toHaveText(['Completed: one']);
    expect(await page.evaluate(() => reads.sort())).toEqual([
        'teams/a/practiceSessions/shared/packetCompletions/parent-1__one',
        'teams/b/practiceSessions/shared/packetCompletions/parent-1__three'
    ]);
});

for (const surface of ['card', 'preview']) {
    test(`Dashboard packet ${surface} saves an eligible child and refreshes both surfaces`, async ({ page }) => {
        const cards = await packetDashboard(page);
        const preview = page.locator('#packet-preview-content');
        await cards.getByText('Open Packet').first().click();
        await expect(preview.getByText('Completed: one')).toBeVisible();
        await page.evaluate(() => {
            window.packetProfile = [{ teamId: 'a', playerId: 'two' }, { teamId: 'b', playerId: 'three' }];
        });
        const mark = (surface === 'preview' ? preview : cards).getByText('Mark Complete: two');
        if (surface === 'preview') await mark.click();
        else {
            await page.locator('#packet-preview-modal button[onclick]').click();
            await mark.click();
        }
        await expect.poll(() => page.evaluate(() => writes.map(([team, session, payload]) =>
            [team, session, payload.parentUserId, payload.childId]))).toEqual([['a', 'shared', 'parent-1', 'two']]);
        await page.evaluate(() => confirmSave());
        await expect(cards).toContainText('Packet Completed: 1/1');
        if (surface === 'card') await cards.getByText('Open Packet').first().click();
        await expect(preview.getByRole('button')).toHaveText(['Completed: two']);
        await page.locator('#packet-preview-modal button[onclick]').click();
        await page.click('#schedule-view-calendar');
        await page.locator('#schedule-calendar-grid [onclick*="openScheduleDayModal"]').first().click();
        await page.locator('#schedule-day-modal-content').getByText('Open Packet').first().click();
        await expect(preview.getByRole('button')).toHaveText(['Completed: two']);
    });
}

test('pending packet access cannot carry over to a fresh login', async ({ page }) => {
    const cards = await packetDashboard(page);
    await page.evaluate(() => { window.repair = () => new Promise(resolve => { window.release = resolve; }); });
    await cards.getByText('Mark Complete: two').click();
    await expect.poll(() => page.evaluate(() => typeof window.release)).toBe('function');
    await page.evaluate(() => {
        window.repair = null;
        switchViewer(null);
        roster = roster.slice(-1);
        switchViewer('parent-1');
        release();
    });
    await expect(cards).not.toContainText('Drill a');
    await expect(cards).toContainText('Drill b');
    expect(await page.evaluate(() => writes)).toEqual([]);
    expect(await page.evaluate(() => reads.slice(3))).toEqual(['teams/b/practiceSessions/shared/packetCompletions/parent-1__three']);
});

test('Dashboard resets co-parent invitation controls and ignores a settled previous send', async ({ page }) => {
    await mockParentDashboardModules(page);
    await page.goto('/parent-dashboard.html');
    const invite = page.locator('#my-players-list').getByRole('button', { name: /invite co-parent/i }).first();
    const modal = page.locator('#invite-co-parent-modal');
    const email = modal.locator('#co-parent-email-input');
    const send = modal.locator('#send-co-parent-invite-btn');

    await invite.click();
    await email.fill('first@example.test');
    await page.evaluate(() => switchViewer('parent-2'));
    await expect(modal).toHaveClass(/\bhidden\b/);
    await expect(email).toHaveValue('');
    await expect(modal.locator('#invite-co-parent-modal-player-info')).toBeEmpty();

    await invite.click();
    await page.evaluate(() => {
        window.sendInvite = () => new Promise(resolve => { window.finishInvite = resolve; });
    });
    await email.fill('second@example.test');
    await send.click();
    await expect(send).toBeDisabled();
    await page.evaluate(() => switchViewer('parent-3'));
    await invite.click();
    await email.fill('third@example.test');
    await page.evaluate(() => finishInvite({ data: { code: 'TESTCODE' } }));
    await expect(email).toHaveValue('third@example.test');
    await expect(modal.locator('#co-parent-invite-status')).toBeEmpty();
    await expect(send).toBeEnabled();
});

test('Dashboard scopes incentive controls and earnings to the active sign-in', async ({ page }) => {
    await mockParentDashboardModules(page);
    await page.route(/\/js\/diamond-legacy-game-context\.js(\?.*)?$/, route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            export function assertCompletePlayerStatEvidence() {}
            export async function loadCompletePlayerStatsForGames({ games }) {
                return games.map(game => ({ game, stats: {} }));
            }
        `
    }));
    await page.addInitScript(() => {
        window.__PARENT_GAMES__ = [{
            id: 'shared-game', teamId: 'team-1', opponent: 'Shared Opponent',
            date: new Date(Date.now() - 86400000).toISOString()
        }, {
            id: 'upcoming-practice', teamId: 'team-1', type: 'practice', title: 'Upcoming Practice',
            date: new Date(Date.now() + 86400000).toISOString()
        }];
        window.readIncentives = uid => uid === 'parent-1' ? [{ amountCents: 500 }] : [];
    });
    await page.goto('/parent-dashboard.html');
    const panel = page.locator('#incentives-panel');
    const builder = panel.locator('#incentive-rule-builder');
    const schedule = page.locator('#schedule-list');
    await expect(schedule).toContainText('Upcoming Practice');
    await page.evaluate(() => openIncentivesPanel('player-1', 'Pat Star', 'team-1'));
    await page.evaluate(() => openIncentiveRuleBuilder('team-1', 'player-1'));
    await expect(builder.locator('#incentive-stat-key')).toHaveValue('hits');
    await page.evaluate(() => setScheduleFilter('past-all'));
    await expect(schedule).toContainText('$5.00 earned');

    await page.evaluate(() => switchViewer('parent-2'));
    await expect(panel).toHaveClass(/\bhidden\b/);
    await expect(builder).toHaveCount(0);
    await expect(schedule).toContainText('Upcoming Practice');
    await page.evaluate(() => setScheduleFilter('past-all'));
    await expect(schedule).toContainText('Shared Opponent');
    await expect(schedule).not.toContainText('$5.00 earned');

    await page.evaluate(() => {
        window.readIncentives = () => new Promise(resolve => { window.finishIncentiveRead = resolve; });
        window.pendingIncentives = openIncentivesPanel('player-1', 'Pat Star', 'team-1');
        switchViewer('parent-3');
    });
    await expect(schedule).toContainText('Upcoming Practice');
    await page.evaluate(() => setScheduleFilter('past-all'));
    await expect(schedule).toContainText('Shared Opponent');
    await page.evaluate(async () => {
        finishIncentiveRead([{ amountCents: 900 }]);
        await pendingIncentives;
        setScheduleFilter('past-all');
    });
    await expect(panel.locator('#incentives-panel-content')).toBeEmpty();
    await expect(schedule).not.toContainText('$9.00 earned');
});

test('Dashboard keeps current rideshare offers when an earlier refresh settles', async ({ page }) => {
    await mockParentDashboardModules(page);
    await page.addInitScript(() => {
        window.__PARENT_GAMES__ = [{
            id: 'shared-ride', teamId: 'team-1', opponent: 'Shared Opponent',
            date: new Date(Date.now() + 86400000).toISOString()
        }];
        const offer = driverName => [{ id: 'offer', direction: 'to', driverName }];
        window.readRides = uid => {
            if (uid === 'parent-1' && window.deferRide) {
                return new Promise(resolve => { window.finishRide = () => resolve(offer('Previous refresh')); });
            }
            return offer(uid === 'parent-1' ? 'Initial driver' : 'Current driver');
        };
    });
    await page.goto('/parent-dashboard.html');
    const schedule = page.locator('#schedule-list');
    await expect(schedule).toContainText('Initial driver');
    await page.evaluate(() => {
        window.deferRide = true;
        window.pendingRide = toggleRideOfferClosed('team-1', 'shared-ride', '', 'shared-ride', 'offer', 'open');
    });
    await page.waitForFunction(() => typeof window.finishRide === 'function');
    await page.evaluate(() => switchViewer('parent-2'));
    await expect(schedule).toContainText('Current driver');
    await page.evaluate(async () => { finishRide(); await pendingRide; });
    await expect(schedule).toContainText('Current driver');
    await expect(schedule).not.toContainText('Previous refresh');
});

for (const reenter of [false, true]) {
    test(`Dashboard resets access controls on ${reenter ? 'same-account re-entry' : 'account switch'}`, async ({ page }) => {
        await mockParentDashboardModules(page);
        await page.addInitScript(() => {
            window.requestTeams = () => [{ id: 'shared', name: 'Shared Team', isPublic: true }, { id: 'other', name: 'Other Team', isPublic: true }];
            window.requestRoster = teamId => teamId === 'other'
                ? new Promise(resolve => { window.finishOldRoster = resolve; })
                : [{ id: 'player', name: window.rosterName || 'First Player' }];
            window.requestWrites = [];
            window.submitAccess = (team, player, relation) => {
                window.requestWrites.push([team, player, relation, viewer.currentUser.uid]);
                return new Promise((resolve, reject) => { window.settleRequest = { resolve, reject }; });
            };
            window.requestReads = [];
            window.listAccess = uid => {
                window.requestReads.push(uid);
                return [{ teamName: window.rosterName || 'First Player' }];
            };
        });
        await page.goto('/parent-dashboard.html');
        const code = page.locator('#redeem-code-input');
        const team = page.locator('#request-team-select');
        const player = page.locator('#request-player-select');
        const relation = page.locator('#request-relation-select');
        const submit = page.locator('#submit-parent-access-request-btn');
        const status = page.locator('#parent-membership-request-status');
        const requests = page.locator('#parent-membership-request-list');

        await team.selectOption('other');
        await page.waitForFunction(() => typeof window.finishOldRoster === 'function');
        await team.selectOption('shared');
        await player.selectOption('player');
        await relation.selectOption('Guardian');
        await code.fill('FIXTURE1');
        await submit.click();
        await expect(submit).toHaveText('Submitting...');
        await page.evaluate(reenter => {
            window.oldRequest = window.settleRequest;
            window.rosterName = 'Current Player';
            if (reenter) switchViewer(null);
            switchViewer(reenter ? 'parent-1' : 'parent-2');
            window.resetValues = ['redeem-code-input', 'request-team-select', 'request-player-select', 'request-relation-select']
                .map(id => document.getElementById(id).value);
        }, reenter);
        expect(await page.evaluate(() => window.resetValues)).toEqual(['', '', '', 'Parent']);
        await expect(player).toBeDisabled();
        await expect(status).toBeEmpty();
        await expect(requests).toContainText('Current Player');
        await team.selectOption('shared');
        await expect(player).toContainText('Current Player');
        await player.selectOption('player');
        await submit.click();
        await expect(submit).toHaveText('Submitting...');
        await page.evaluate(reenter => {
            finishOldRoster([{ id: 'stale', name: 'Previous Roster' }]);
            if (reenter) oldRequest.reject(new Error('Previous request failed'));
            else oldRequest.resolve();
        }, reenter);
        await expect(submit).toBeDisabled();
        await expect(submit).toHaveText('Submitting...');
        await expect(status).toBeEmpty();
        await expect(player).toHaveValue('player');
        await expect(player).not.toContainText('Previous Roster');
        expect(await page.evaluate(() => window.requestReads)).toEqual(['parent-1', reenter ? 'parent-1' : 'parent-2']);

        await page.evaluate(() => settleRequest.resolve());
        await expect(status).toContainText('Access request submitted');
        await expect(submit).toBeEnabled();
        expect(await page.evaluate(() => window.requestWrites)).toEqual([
            ['shared', 'player', 'Guardian', 'parent-1'],
            ['shared', 'player', 'Parent', reenter ? 'parent-1' : 'parent-2']
        ]);
    });
}

test('Dashboard keeps current team options and request history when earlier loads settle', async ({ page }) => {
    await mockParentDashboardModules(page);
    await page.addInitScript(() => {
        window.requestTeams = () => {
            const uid = viewer.currentUser.uid;
            if (uid === 'parent-2') return new Promise(resolve => { window.finishTeams = resolve; });
            return [{ id: uid, name: uid, isPublic: true }];
        };
        window.requestRoster = () => [{ id: 'player', name: 'Fixture Player' }];
        let firstAccountReads = 0;
        window.listAccess = uid => {
            if (uid === 'parent-1' && ++firstAccountReads === 2) {
                return new Promise((resolve, reject) => { window.rejectRefresh = reject; });
            }
            return [{ teamName: uid }];
        };
    });
    await page.goto('/parent-dashboard.html');
    const team = page.locator('#request-team-select');
    const player = page.locator('#request-player-select');
    const submit = page.locator('#submit-parent-access-request-btn');
    const history = page.locator('#parent-membership-request-list');
    await team.selectOption('parent-1');
    await player.selectOption('player');
    await submit.click();
    await page.waitForFunction(() => typeof window.rejectRefresh === 'function');
    await page.evaluate(() => switchViewer('parent-2'));
    await page.waitForFunction(() => typeof window.finishTeams === 'function');
    await expect(team).toBeDisabled();
    await page.evaluate(() => switchViewer('parent-3'));
    await expect(team.locator('option[value=parent-3]')).toHaveCount(1);
    await expect(history).toContainText('parent-3');
    await page.evaluate(async () => {
        finishTeams([{ id: 'previous', isPublic: true }]);
        rejectRefresh(new Error('Earlier refresh failed'));
        await new Promise(resolve => setTimeout(resolve, 0));
    });
    await expect(history).toContainText('parent-3');
    await expect(team.locator('option[value=parent-3]')).toHaveCount(1);
    await expect(team.locator('option[value=previous]')).toHaveCount(0);
});

test('parent calendar keeps a posted final out of upcoming day details', async ({ page, baseURL }) => {
    await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
    await mockParentDashboardModules(page);
    await page.addInitScript(() => {
        window.__PARENT_GAMES__ = [
            { id: 'early', type: 'game', opponent: 'Final fixture', date: '2026-12-15T14:00:00Z',
                status: 'completed', liveStatus: 'completed', homeScore: 0, awayScore: 2 },
            { id: 'next', type: 'game', opponent: 'Next fixture', date: '2026-12-15T15:00:00Z', status: 'scheduled' }
        ];
    });
    await page.goto(`${baseURL}/parent-dashboard.html`, { waitUntil: 'domcontentloaded' });
    const list = page.locator('#schedule-list');
    await expect(list).toContainText('Next fixture');
    await expect(list).not.toContainText('Final fixture');
    await page.locator('#schedule-filter-past-all').press('Enter');
    await expect(list).toContainText('Final fixture');
    await page.locator('#schedule-view-calendar').click();
    await page.locator('#schedule-calendar-grid [onclick]').filter({ hasText: 'Final fixture' }).click();
    const detail = page.locator('#schedule-day-modal-content');
    await expect(detail).toContainText('Final fixture');
    await page.evaluate(() => window.setScheduleFilter('upcoming-games'));
    await expect(detail).toContainText('Next fixture');
    await expect(detail).not.toContainText('Final fixture');
});

for (const width of [390, 1280]) {
    test(`Classic cancellation preserves confirmed history and retries only the read at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await mockParentDashboardModules(page);
        const title = 'Fixture <Team> & ' + 'LongLabel'.repeat(16);
        await page.addInitScript(({ title }) => {
            const make = (team, teamName, status) => {
                const path = `teams/${team}/membershipRequests/parent-1__fixture`;
                const id = 'parent-1__fixture';
                return { id, path, teamName, status, playerName: 'Player <1>', selection: status === 'pending' ? { path, id, stamp: team } : null };
            };
            window.rows = [make('a', title, 'pending'), make('b', 'Second team', 'pending'),
                make('c', 'Decided team', 'denied'), make('d', 'Legacy team', undefined)];
            window.requestTeams = () => new Promise(resolve => { window.finishOptions = resolve; });
            window.listAccess = () => {
                if (window.failRead) return { rows: [], confirmed: false };
                return window.rows;
            };
            window.cancelCalls = [];
            window.cancelAccess = selected => {
                window.cancelCalls.push(selected.path);
                return new Promise(resolve => { window.finishCancel = resolve; });
            };
        }, { title });
        await page.goto('/parent-dashboard.html');
        const list = page.locator('#parent-membership-request-list');
        const action = list.locator('[data-cancel-request="0"]');
        const submit = page.getByRole('button', { name: 'Request Access', exact: true });
        const status = page.locator('#parent-membership-cancel-status');
        await expect(list.getByRole('button', { name: 'Cancel request' })).toHaveCount(2);
        await expect(list).toContainText('Unknown');
        await expect(action).toHaveAccessibleDescription(`${title} · Player <1>`);
        expect(await action.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        expect(await list.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await list.evaluate(el => el.clientWidth));
        await action.focus();
        await expect(action).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(list.getByText('Cancelling…')).toBeDisabled();
        await page.evaluate(() => {
            document.querySelector('[data-cancel-request="1"]').click();
            document.querySelector('#submit-parent-access-request-btn').click();
            finishOptions([]);
        });
        await expect(submit).toBeDisabled();
        await page.evaluate(() => {
            rows.shift();
            window.failRead = true;
            finishCancel('cancelled');
        });
        await expect(status).toHaveText('Access request cancelled.');
        await expect(status).toBeFocused();
        await expect(list).not.toContainText(title);
        await expect(list).toContainText('Unable to load your access requests right now.');
        await expect(list).toContainText('Second team');
        await expect(list).toContainText('Not updated');
        await expect(list).not.toContainText('No access requests yet.');
        await expect(submit).toBeEnabled();
        await page.evaluate(() => { window.failRead = false; });
        await list.getByRole('button', { name: 'Retry' }).press('Enter');
        await expect(list.getByRole('button', { name: 'Cancel request' })).toHaveCount(1);
        await expect(status).toHaveText('Access request cancelled.');
        expect(await page.evaluate(() => cancelCalls)).toEqual(['teams/a/membershipRequests/parent-1__fixture']);
    });
}

for (const failure of ['permission-denied', 'unavailable']) {
    test(`Retry classifies only the original permission result: ${failure}`, async ({ page }) => {
        await mockParentDashboardModules(page);
        await page.addInitScript(code => {
            window.holdHeaderAuth = true;
            const path = 'teams/a/membershipRequests/parent-1__fixture';
            const id = 'parent-1__fixture';
            const row = { path, id, status: 'pending', teamName: 'Fixture Team', selection: { path, id, stamp: 'original' } };
            window.listAccess = () => window.readMode === 'fail' ? Promise.reject(new Error('fixture offline'))
                : window.readMode === 'empty' ? [] : [row];
            window.cancelCalls = 0;
            window.cancelAccess = () => {
                window.cancelCalls++;
                window.readMode = 'fail';
                throw Object.assign(new Error('fixture failure'), { code });
            };
        }, failure);
        await page.goto('/parent-dashboard.html');
        const list = page.locator('#parent-membership-request-list');
        const status = page.locator('#parent-membership-cancel-status');
        await list.getByRole('button', { name: 'Cancel request' }).click();
        await expect(status).toContainText('Could not confirm cancellation');
        await expect(list).toContainText('Fixture Team');
        await page.evaluate(() => { window.readMode = 'empty'; finishHeaderAuth(); });
        await list.getByRole('button', { name: 'Retry' }).click();
        await expect(list).toHaveText('No access requests yet.');
        await expect(status).toContainText(failure === 'permission-denied' ? 'no longer available' : 'Could not confirm cancellation');
        expect(await page.evaluate(() => cancelCalls)).toBe(1);
    });
}

for (const reenter of [false, true]) {
    test(`Classic discards a late cancellation after ${reenter ? 'same-UID return' : 'switching accounts'}`, async ({ page }) => {
        await mockParentDashboardModules(page);
        await page.addInitScript(() => {
            window.holdHeaderAuth = true;
            window.readsByAccount = [];
            window.listAccess = uid => {
                window.readsByAccount.push(uid);
                const path = `teams/a/membershipRequests/${uid}__fixture`;
                const id = `${uid}__fixture`;
                return [{ id, path, teamName: uid, playerName: window.newScope ? 'New scope' : 'Original scope',
                    status: 'pending', selection: { path, id, stamp: uid } }];
            };
            window.cancelAccess = () => new Promise((resolve, reject) => {
                (window.attempts ??= []).push({ resolve, reject });
            });
        });
        await page.goto('/parent-dashboard.html');
        const list = page.locator('#parent-membership-request-list');
        const status = page.locator('#parent-membership-cancel-status');
        await list.getByRole('button', { name: 'Cancel request' }).click();
        await page.evaluate(reenter => {
            window.newScope = true;
            if (reenter) switchViewer(null);
            switchViewer(reenter ? 'parent-1' : 'parent-2');
        }, reenter);
        await expect(list).toContainText('New scope');
        await expect(list).not.toContainText('Original scope');
        await list.getByRole('button', { name: 'Cancel request' }).click();
        await page.evaluate(reenter => {
            if (reenter) attempts[0].reject(new Error('retired attempt'));
            else attempts[0].resolve('cancelled');
            finishHeaderAuth();
        }, reenter);
        await expect(status).toBeEmpty();
        await expect(list.getByText('Cancelling…')).toBeDisabled();
        expect(await page.evaluate(() => readsByAccount)).toEqual(['parent-1', reenter ? 'parent-1' : 'parent-2']);
        await page.evaluate(() => attempts[1].resolve('changed'));
        await expect(status).toContainText('This request changed');
        await expect(list.getByRole('button', { name: 'Cancel request' })).toBeEnabled();
    });
}

// Run against a staged site with PARENT_REQUEST_RULES_HOST pointing to an
// isolated loopback Firestore emulator. This test does not use the smoke mocks.
test('staged Classic withdraws through the shipped SDK and Firestore rules', async ({ page, context, baseURL }) => {
    const address = process.env.PARENT_REQUEST_RULES_HOST;
    test.skip(!address, 'Requires a staged site and isolated Firestore emulator');
    test.setTimeout(90000);
    expect(address).toMatch(/^127\.0\.0\.1:[1-9]\d{1,4}$/);
    const origin = new URL(baseURL).origin;
    expect(new URL(origin).hostname).toBe('127.0.0.1');
    const port = Number(address.split(':')[1]);
    await context.grantPermissions(['local-network-access'], { origin });
    const projectId = 'demo-allplays';
    const tag = randomUUID();
    const parent = `parent-${tag}`;
    const owner = `owner-${tag}`;
    const player = 'fixture-player';
    const a = `fixture-a-${tag}`;
    const b = `fixture-b-${tag}`;
    const own = `fixture-owner-${tag}`;
    const teams = [{ id: a, name: 'Team <A>', ownerId: owner }, { id: b, name: 'Team B', ownerId: owner },
        { id: own, name: 'Owner Team', ownerId: owner }].map(team => ({ ...team, isPublic: true, active: true }));
    const path = (team, user, athlete = player) => `teams/${team}/membershipRequests/${user}__${athlete}`;
    const request = (team, user, athlete = player) => ({
        teamId: team, playerId: athlete, requesterUserId: user, teamName: teams.find(t => t.id === team).name,
        playerName: 'Fixture Player', status: 'pending', relation: 'Parent'
    });
    const now = new Timestamp(1760000000, 1000);
    const link = { teamId: b, playerId: 'linked', teamName: 'Team B', playerName: 'Linked athlete', relation: 'Parent' };
    const fixtures = new Map([
        [`users/${parent}`, { isAdmin: false, parentOf: [link], parentTeamIds: [b], parentPlayerKeys: [`${b}::linked`], roles: ['parent'] }],
        [`users/${owner}`, { isAdmin: false, parentOf: [] }],
        [path(a, parent), request(a, parent)],
        [path(b, parent), { ...request(b, parent), createdAt: now, updatedAt: now }],
        [path(b, parent, 'other'), request(b, parent, 'other')],
        [path(b, parent, 'linked'), { ...request(b, parent, 'linked'), status: 'approved' }],
        [path(own, owner), { ...request(own, owner), createdAt: now, updatedAt: now }]
    ]);
    for (const { id, ...team } of teams) {
        fixtures.set(`teams/${id}`, team);
        fixtures.set(`teams/${id}/players/${player}`, { name: 'Fixture Player', active: true });
    }
    for (const athlete of ['linked', 'other']) {
        fixtures.set(`teams/${b}/players/${athlete}`, { name: 'Fixture Player', active: true });
    }

    const env = await initializeTestEnvironment({ projectId, firestore: {
        host: '127.0.0.1', port, rules: readFileSync('firestore.rules', 'utf8')
    } });
    const created = [];
    const privileged = async (work) => {
        let result;
        await env.withSecurityRulesDisabled(async ctx => { result = await work(ctx.firestore()); });
        return result;
    };
    const read = key => privileged(async db => (await getDoc(doc(db, key))).data());
    const errors = [];
    let uid = parent;
    let networkInterrupted = false;
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    page.on('console', message => {
        if (message.type() === 'error' || message.type() === 'warning') console.error(message.text());
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === `http://${address}`) return networkInterrupted ? route.abort() : route.continue();
        if (url.origin !== origin) return route.abort();
        // The staged CSP allows HTTPS and same-origin requests. Add only the
        // test emulator origin to this response; never rewrite the staged file.
        if (url.pathname === '/parent-dashboard.html' && route.request().isNavigationRequest()) {
            const response = await route.fetch();
            const body = (await response.text()).replace("connect-src 'self'", `connect-src 'self' http://${address}`);
            return route.fulfill({ response, body });
        }
        const js = body => route.fulfill({ contentType: 'application/javascript', body });
        if (url.pathname === '/js/firebase.js') return js(`
            import { initializeApp, getApps } from '/js/vendor/firebase-app.js';
            import { getFirestore, connectFirestoreEmulator, disableNetwork, enableNetwork } from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-firestore.js';
            export * from '/js/vendor/firebase-storage.js';
            const existing = getApps()[0];
            const app = existing || initializeApp({ projectId: '${projectId}', apiKey: 'demo-only', appId: 'demo-only' });
            export const db = getFirestore(app);
            if (!existing) connectFirestoreEmulator(db, '127.0.0.1', ${port}, {
                mockUserToken: { sub: ${JSON.stringify(uid)}, email: 'fixture@example.test', email_verified: true }
            });
            export const auth = { currentUser: { uid: ${JSON.stringify(uid)} } };
            export const onAuthStateChanged = (instance, callback) => callback(instance.currentUser);
            export const storage = null, functions = {}, getFunctions = () => functions;
            export const httpsCallable = (_, name) => async () => {
                if (name === 'listPublicTeams') return { data: { items: ${JSON.stringify(teams)} } };
                if (name === 'listParentTeamFeeRecipients') return { data: { items: [] } };
                return { data: {} };
            };
            window.toggleFixtureNetwork = online => online ? enableNetwork(db) : disableNetwork(db);
        `);
        if (url.pathname === '/js/auth.js') return js(`
            import { auth } from '/js/firebase.js?v=4433200';
            export function checkAuth(callback) { callback(auth.currentUser); }
            export async function requireAuth() { return auth.currentUser; }
        `);
        if (url.pathname === '/js/firebase-images.js') return js('export const imageStorage = null; export async function ensureImageAuth() {} export async function requireImageAuth() {}');
        if (url.pathname === '/js/telemetry.js') return js('');
        return route.continue();
    });

    const list = page.locator('#parent-membership-request-list');
    const controls = list.getByRole('button', { name: 'Cancel request' });
    const targetCard = list.locator(':scope > div').filter({ hasText: 'Team <A> · Fixture Player' });
    const status = page.locator('#parent-membership-cancel-status');
    const rosterActionFor = (staff, team, requester) => staff.evaluate(async ({ team, id }) => {
        const pageSource = await (await fetch('/parent-dashboard.html')).text();
        const dbSpecifier = pageSource.match(/from '(\.\/js\/db\.js\?v=\d+)'/)[1];
        const db = await import(dbSpecifier);
        return {
            list: (await db.listTeamParentMembershipRequests(team)).map(row => row.id),
            denial: await db.denyParentMembershipRequest(team, id, 'Fixture staff decision').then(
                () => 'denied', error => error.message
            )
        };
    }, { team, id: `${requester}__${player}` });

    try {
        await privileged(db => runTransaction(db, async tx => {
            const refs = [...fixtures.keys()].map(key => doc(db, key));
            const existing = await Promise.all(refs.map(ref => tx.get(ref)));
            if (existing.some(snap => snap.exists())) throw new Error('Fixture path collision');
            refs.forEach(ref => tx.set(ref, fixtures.get(ref.path)));
        }));
        created.push(...fixtures.keys());

        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto('/parent-dashboard.html');
        await expect(controls).toHaveCount(3);
        const target = targetCard.getByRole('button', { name: 'Cancel request' });
        await target.focus();
        await page.keyboard.press('Enter');
        await expect(status).toHaveText('Access request cancelled.');
        await expect(status).toBeFocused();
        await expect(target).toHaveCount(0);
        expect(await read(path(a, parent))).toBeUndefined();
        expect((await read(path(b, parent))).status).toBe('pending');
        expect((await read(path(b, parent, 'other'))).status).toBe('pending');
        expect((await read(path(b, parent, 'linked'))).status).toBe('approved');
        expect((await read(`users/${parent}`)).parentOf).toEqual([link]);
        await page.reload();
        await expect(controls).toHaveCount(2);
        await expect(target).toHaveCount(0);

        // While offline the SDK cannot confirm a transaction. Its cache also
        // cannot expose a cancel button or turn the remaining list into empty.
        networkInterrupted = true;
        await page.evaluate(() => window.toggleFixtureNetwork(false));
        await controls.first().click();
        await expect(status).toHaveText('Could not confirm cancellation. Check your connection and reload.', { timeout: 20000 });
        await expect(list.getByRole('button', { name: 'Retry' })).toBeEnabled();
        await expect(controls).toHaveCount(0);
        await expect(list).not.toContainText('No access requests yet.');
        expect((await read(path(b, parent))).status).toBe('pending');
        networkInterrupted = false;
        await page.evaluate(() => window.toggleFixtureNetwork(true));
        await list.getByRole('button', { name: 'Retry' }).click();
        await expect(controls).toHaveCount(2);
        await expect(status).toContainText('Could not confirm cancellation');

        // A stored sub-millisecond update invalidates the captured button.
        await privileged(db => updateDoc(doc(db, path(b, parent)), { updatedAt: new Timestamp(now.seconds, 2000) }));
        await controls.first().click();
        await expect(status).toHaveText('This request changed. Review it before cancelling.');
        expect((await read(path(b, parent))).updatedAt.nanoseconds).toBe(2000);

        const staff = await context.newPage();
        uid = owner;
        await staff.goto('/parent-dashboard.html');
        await expect(staff.getByRole('button', { name: 'Cancel request' })).toHaveCount(1);
        expect(await rosterActionFor(staff, a, parent)).toEqual({ list: [], denial: 'Request not found' });
        expect(await rosterActionFor(staff, b, parent)).toMatchObject({ denial: 'denied' });
        await controls.first().click();
        await expect(status).toHaveText('This request was already decided.');
        await expect(list).toContainText('Fixture staff decision');

        await privileged(db => updateDoc(doc(db, path(b, parent, 'other')), { status: 'approved' }));
        await controls.first().click();
        await expect(status).toHaveText('This request was already decided.');
        await expect(controls).toHaveCount(0);
        expect((await read(path(b, parent, 'other'))).status).toBe('approved');

        await staff.setViewportSize({ width: 1280, height: 720 });
        const staffList = staff.locator('#parent-membership-request-list');
        await staffList.getByRole('button', { name: 'Cancel request' }).click();
        await expect(staffList).toHaveText('No access requests yet.');
        expect(await read(path(own, owner))).toBeUndefined();
        await staff.locator('#request-team-select').selectOption(own);
        await staff.locator('#request-player-select').selectOption(player);
        await staff.getByRole('button', { name: 'Request Access', exact: true }).click();
        await expect(staffList.getByRole('button', { name: 'Cancel request' })).toBeEnabled();
        const replacement = await read(path(own, owner));
        expect(replacement.status).toBe('pending');
        expect(replacement.createdAt.toMillis()).toBeGreaterThan(now.toMillis());
        expect(replacement.createdAt.isEqual(replacement.updatedAt)).toBe(true);
        await staff.reload();
        await expect(staffList.getByRole('button', { name: 'Cancel request' })).toBeEnabled();
        expect(errors).toEqual([]);
    } finally {
        await context.close();
        try {
            await privileged(db => Promise.all(created.map(key => deleteDoc(doc(db, key)))));
        } finally {
            await env.cleanup();
        }
    }
});

for (const outcome of ['success', 'failure']) {
    test(`A superseded access read cannot undo a newer submission: ${outcome}`, async ({ page }) => {
        await mockParentDashboardModules(page);
        await page.addInitScript(() => {
            window.requestTeams = () => [{ id: 'fixture', name: 'Fixture Team', isPublic: true }];
            window.requestRoster = () => [{ id: 'fixture-player', name: 'Fixture Player' }];
            window.listAccess = () => {
                if (!window.initialRead) return new Promise((resolve, reject) => {
                    window.initialRead = { resolve, reject };
                });
                return [{ teamName: 'Current request', status: 'pending' }];
            };
        });
        await page.goto('/parent-dashboard.html');
        await page.locator('#request-team-select').selectOption('fixture');
        await page.locator('#request-player-select').selectOption('fixture-player');
        await page.getByRole('button', { name: 'Request Access', exact: true }).click();
        const list = page.locator('#parent-membership-request-list');
        await expect(list).toContainText('Current request');
        await page.evaluate(outcome => {
            if (outcome === 'failure') initialRead.reject(new Error('Stale read'));
            else initialRead.resolve([{ teamName: 'Stale earlier list' }]);
        }, outcome);
        await expect(list).toContainText('Current request');
        await expect(list).not.toContainText(/Stale earlier list|Unable to load/);
    });
}
