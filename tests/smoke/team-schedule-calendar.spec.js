import { readFileSync } from 'node:fs';
import { serializePublicGame } from '../../functions/public-team-api-core.cjs';
import { test, expect } from '@playwright/test';

function buildUrl(baseURL, path) {
    const url = new URL(path, `${baseURL}/`);
    url.searchParams.set('cb', String(Date.now()));
    return url.toString();
}

function makeIso(date) {
    return date.toISOString();
}

function addDays(baseDate, days, hour = 18) {
    const next = new Date(baseDate);
    next.setUTCDate(next.getUTCDate() + days);
    next.setUTCHours(hour, 0, 0, 0);
    return next;
}

function monthDelta(fromDate, toDate) {
    return ((toDate.getUTCFullYear() - fromDate.getUTCFullYear()) * 12)
        + (toDate.getUTCMonth() - fromDate.getUTCMonth());
}

function parseCalendarMonthLabel(label) {
    const trimmed = String(label || '').trim();
    const match = trimmed.match(/^([A-Za-z]+)\s+(\d{4})$/);
    if (!match) {
        throw new Error(`Unexpected calendar month label: ${trimmed}`);
    }

    const [, monthName, yearText] = match;
    const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
    if (Number.isNaN(monthIndex)) {
        throw new Error(`Unable to parse calendar month label: ${trimmed}`);
    }

    return new Date(Date.UTC(Number(yearText), monthIndex, 1));
}

function buildDbStub({
    team,
    games,
    trackedUids,
    publicCalendarEvents = [],
    players = [],
    configs = [],
    configReadMode = 'success',
    privateRsvps = [],
    deferSchedule = false,
    deferRsvps = false
}) {
    return `
const team = ${JSON.stringify(team)};
const games = ${JSON.stringify(games)};
const trackedUids = ${JSON.stringify(trackedUids)};
const publicCalendarEvents = ${JSON.stringify(publicCalendarEvents)};
const configs = ${JSON.stringify(configs)};
const configReadMode = ${JSON.stringify(configReadMode)};
const privateRsvps = ${JSON.stringify(privateRsvps)};
const deferRsvps = ${JSON.stringify(deferRsvps)};

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

export async function getTeam(teamId) {
    return { ...clone(team), id: teamId };
}

export async function getPlayers() {
    return ${JSON.stringify(players)};
}

export async function getLiveEvents() { return []; }
export async function getGameEvents(teamId, gameId) {
    if (window.__readEvents) return window.__readEvents(gameId);
    return window.__teamEvents || [];
}
export async function getGames(teamId, options) {
    window.__preferPublicGames = options?.preferPublicProjection;
    return clone(games);
}

export async function getPublicTeamCalendarEvents() {
    return clone(publicCalendarEvents).map((event) => ({
        ...event,
        dtstart: new Date(event.dtstart),
        dtend: event.dtend ? new Date(event.dtend) : null
    }));
}

export async function getConfigs() {
    window.__getConfigsCalls = (window.__getConfigsCalls || 0) + 1;
    if (configReadMode === 'defer') await new Promise(resolve => { window.releaseConfig = resolve; });
    if (configReadMode === 'reject') {
        throw new Error('classic config unavailable');
    }
    return clone(configs);
}

export async function getTrackedCalendarEventUids() {
    if (${JSON.stringify(deferSchedule)}) {
        await new Promise((resolve) => { window.__releaseSchedule = resolve; });
    }
    return clone(trackedUids);
}

export async function getUnreadChatCounts() {
    return {};
}

export async function postChatMessage() {
    return undefined;
}

export async function getUserProfile() {
    return null;
}

export async function getAllUsers() {
    return [];
}

export async function saveTeamAvailabilityPreferences() {
    return undefined;
}

export async function grantScorekeeperAccess() {
    return undefined;
}

export async function revokeScorekeeperAccess() {
    return undefined;
}

export async function grantStreamScoreAccess() {
    return undefined;
}

export async function revokeStreamScoreAccess() {
    return undefined;
}

export async function getRsvps() {
    window.__teamRsvpReadCalls = (window.__teamRsvpReadCalls || 0) + 1;
    if (!deferRsvps) return clone(privateRsvps);
    window.__pendingTeamRsvpReads ||= [];
    return new Promise((resolve) => {
        window.__pendingTeamRsvpReads.push(() => resolve(clone(privateRsvps)));
        window.__resolveNextTeamRsvpRead = () => window.__pendingTeamRsvpReads.shift()?.();
    });
}

export async function getRsvpSummaries() {
    return new Map();
}

export async function submitRsvp() {
    return undefined;
}

export async function getMyRsvp() {
    return null;
}

export async function getMyRsvps() {
    return [];
}

export async function getLocalAttractionSponsors() {
    return [];
}

export async function getAdSpaceSponsors() {
    return [];
}

export async function getPublicTrackingItems() {
    return [];
}

export async function getPlayerTrackingStatuses() {
    return [];
}
	`;
}

function buildUtilsStub({ calendarEvents, teamId = 'team-a', rejectCalendar = false, realSeasons = false, localIcs = false }) {
    return `
const calendarEvents = ${JSON.stringify(calendarEvents)};

function toDate(value) {
    return value instanceof Date ? value : new Date(value);
}

export function renderHeader() {}
export function renderFooter() {}

export function getUrlParams() {
    return { teamId: ${JSON.stringify(teamId)} };
}

export function formatDate(value) {
    return toDate(value).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
}

export function formatShortDate(value) {
    return formatDate(value);
}

export function formatTime(value) {
    return toDate(value).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit'
    });
}

export async function fetchAndParseCalendar(url) {
    if (${JSON.stringify(localIcs)}) {
        const { parseICS } = await import('./utils.js');
        const response = await fetch(url);
        if (!response.ok) throw new Error('Calendar unavailable');
        return parseICS(await response.text());
    }
    if (${JSON.stringify(rejectCalendar)}) throw new Error('Calendar unavailable');
    return calendarEvents.map((event) => ({
        ...event,
        dtstart: new Date(event.dtstart)
    }));
}

export function extractOpponent(summary, teamName = '') {
    const clean = String(summary || '')
        .replace(/\\[CANCELED\\]\\s*/gi, '')
        .replace(/\\s+/g, ' ')
        .trim();

    if (/practice/i.test(clean)) {
        return clean.replace(new RegExp(teamName, 'ig'), '').trim() || 'Practice';
    }

    const withoutTeam = teamName ? clean.replace(new RegExp(teamName, 'ig'), '').trim() : clean;
    const versusMatch = withoutTeam.match(/(?:vs\\.?|v\\.?|@)\\s*(.+)$/i);
    if (versusMatch) {
        return versusMatch[1].trim();
    }

    return withoutTeam || clean || 'Opponent';
}

export function isPracticeEvent(summary) {
    return /practice/i.test(String(summary || ''));
}

export function isTrackedCalendarEvent(event, trackedUids) {
    return Boolean(event?.uid) && Array.isArray(trackedUids) && trackedUids.includes(event.uid);
}

export function expandRecurrence(events = []) {
    return Array.isArray(events) ? events : [];
}

${realSeasons
    ? "export { escapeHtml } from './utils.js';"
    : "export function escapeHtml(value) { return String(value ?? ''); }"}

export async function shareOrCopy(input) { window.__lastShare = input; return { status: 'copied' }; }
`;
}

function buildAuthStub({ authenticatedManager = false } = {}) {
    const initialUser = authenticatedManager
        ? { uid: 'manager-1', email: 'manager@example.test' }
        : null;
    return `
const initialUser = ${JSON.stringify(initialUser)};
export function checkAuth(callback) {
    window.__emitTeamAuth = (user) => callback(user);
    callback(initialUser);
}
`;
}

const LEAGUE_STUB = `
export async function fetchLeagueStandings() {
    return { ok: false, rows: [], match: null };
}
`;

const NATIVE_STUB = `
export function computeNativeStandings() {
    return [];
}
`;

const STAT_STUB = `
export async function aggregateSeasonStatsByPlayerId() {
    return {};
}

export function buildPlayerLeaderboardSnapshot() {
    return null;
}

export function selectAnalyticsConfig() {
    return null;
}
`;

const ANALYTICS_STAT_STUB = `
export async function aggregateSeasonStatsByPlayerId({ games = [], seasonLabel = '', loadGameStats } = {}) {
    for (const game of games) {
        const gameYear = String(new Date(game.date).getUTCFullYear());
        if (!seasonLabel || seasonLabel === gameYear) {
            await loadGameStats(game);
        }
    }
    return {};
}

export function buildPlayerLeaderboardSnapshot() {
    return null;
}

export function selectAnalyticsConfig() {
    return null;
}
`;

const SEASON_RECORD_STUB = `
function toDate(value) {
    return value?.toDate ? value.toDate() : new Date(value);
}

export function calculateSeasonRecord(games, options = {}) {
    const selectedSeason = String(options.seasonLabel || '');
    const filtered = (Array.isArray(games) ? games : []).filter((game) => {
        const date = toDate(game.date);
        return !selectedSeason || String(date.getUTCFullYear()) === selectedSeason;
    }).filter((game) => game.status === 'completed' && game.type !== 'practice');

    return filtered.reduce((record, game) => {
        if (Number(game.homeScore) > Number(game.awayScore)) {
            record.wins += 1;
        } else if (Number(game.homeScore) < Number(game.awayScore)) {
            record.losses += 1;
        } else {
            record.ties += 1;
        }
        return record;
    }, { wins: 0, losses: 0, ties: 0 });
}

export function inferSeasonLabelFromGame(game) {
    if (typeof game?.seasonLabel === 'string' && game.seasonLabel.trim()) {
        return game.seasonLabel.trim();
    }
    const d = toDate(game?.date || Date.now());
    return Number.isNaN(d.getTime()) ? String(new Date().getFullYear()) : String(d.getUTCFullYear());
}

export function gameCountsTowardSeasonRecord(game) {
    return game?.countsTowardSeasonRecord !== false;
}

export function isCompletedGame(game) {
    if (!game || game.type === 'practice') return false;
    const status = String(game.status || '').toLowerCase();
    const liveStatus = String(game.liveStatus || '').toLowerCase();
    if (status !== 'completed' && liveStatus !== 'completed') return false;
    return typeof game.homeScore === 'number' && typeof game.awayScore === 'number';
}

export function getTeamScorePair(game) {
    const orientation = String(game?.scoreOrientation || '').trim().toLowerCase();
    const isSharedMirror = !!String(game?.sharedScheduleSourceTeamId || '').trim();
    const hasLegacyTrackerPayload = game?.liveHasData === true
        || Object.prototype.hasOwnProperty.call(game || {}, 'opponentStats');
    const hasAppVenueTrackingMetadata = game?.liveStartedAt != null;
    const useStoredScoreOrder = isSharedMirror
        || orientation === 'team-opponent'
        || (orientation !== 'venue' && hasLegacyTrackerPayload && !hasAppVenueTrackingMetadata)
        || game?.isHome !== false;
    return {
        teamScore: useStoredScoreOrder ? game?.homeScore : game?.awayScore,
        opponentScore: useStoredScoreOrder ? game?.awayScore : game?.homeScore
    };
}

export function listSeasonLabels(games) {
    const labels = Array.from(new Set((Array.isArray(games) ? games : []).map((game) => String(toDate(game.date).getUTCFullYear()))));
    return labels.sort().reverse();
}
`;

function buildFirebaseStub({ pointsByGame = {}, deferPrivateCalendarToken = false } = {}) {
    return `
export const db = {};
export const functions = {};
const deferPrivateCalendarToken = ${JSON.stringify(deferPrivateCalendarToken)};

export function httpsCallable(_functions, name) {
    return async (data) => {
        window.__privateCalendarCallableCalls ||= [];
        window.__privateCalendarCallableCalls.push({ name, data });
        if (name === 'getGameReplayPlayback') {
            return { data: { state: 'ready', available: true,
                replayVideo: { provider: 'youtube', videoId: 'T3f9AjVhn9U', status: 'ready' } } };
        }
        if (name === 'syncGameReplayTiming') {
            await new Promise(resolve => window.finishTiming = resolve);
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('youtube:T3f9AjVhn9U'));
            return { data: { state: 'ready', replayTiming: {
                status: 'ready', startedAtMs: 1772400000000, durationSec: 3600, revision: 'a'.repeat(64),
                videoKey: Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
            } } };
        }
        if (name === 'getPrivateTeamCalendarFeedToken' && deferPrivateCalendarToken) {
            window.__pendingPrivateCalendarTokens ||= [];
            return new Promise((resolve) => {
                window.__pendingPrivateCalendarTokens.push(resolve);
                window.__resolveNextPrivateCalendarToken = (token = 'stale-private-calendar-token') => {
                    window.__pendingPrivateCalendarTokens.shift()?.({ data: { token } });
                };
            });
        }
        return { data: { token: 'private-calendar-token' } };
    };
}

export function collection(_db, path) {
    return { path };
}

export function query(ref) {
    return ref;
}

export function where() {
    return {};
}

export function orderBy() {
    return null;
}

export async function getDocs(ref) {
    const pointsByGame = ${JSON.stringify(pointsByGame)};
    const gameId = ref?.path?.endsWith('/aggregatedStats') ? ref.path.split('/').at(-2) : null;
    if (gameId && pointsByGame[gameId] != null) {
        if (window.__statsGate) await window.__statsGate;
        const docs = [{ id: 'p1', data: () => ({ stats: { pts: pointsByGame[gameId] } }) }];
        return { empty: false, docs, forEach: callback => docs.forEach(callback) };
    }
    if (String(ref?.path || '').endsWith('/statTrackerConfigs')) {
        window.__getConfigsCalls = (window.__getConfigsCalls || 0) + 1;
    }
    return {
        empty: true,
        docs: [],
        forEach() {}
    };
}
`;
}

const TEAM_ADMIN_BANNER_STUB = `
export function renderTeamAdminBanner() {}

export function getTeamAccessInfo() {
    return { hasAccess: false };
}
`;

const TOURNAMENT_STANDINGS_STUB = `
export function computeTournamentPoolStandings() {
    return [];
}
`;

const ROSTER_FIELD_PRIVACY_STUB = `
export function getVisibleRosterFieldValues() {
    return {};
}
`;

const AVAILABILITY_PREFERENCES_STUB = `
export function buildAvailabilityNoteRows() {
    const rsvps = arguments[0];
    return (Array.isArray(rsvps) ? rsvps : [])
        .filter((entry) => typeof entry?.note === 'string' && entry.note.trim())
        .map((entry) => ({
            displayName: entry.displayName || 'Team member',
            note: entry.note.trim()
        }));
}

export function formatAvailabilityCutoff() {
    return 'No cutoff';
}

export function isAvailabilityLocked() {
    return false;
}

export function normalizeAvailabilityPreferences(preferences = {}) {
    return {
        cutoffMinutesBeforeStart: 0,
        noteVisibility: 'admins',
        ...preferences
    };
}
`;

const SCHEDULE_NOTIFICATIONS_STUB = `
export function buildAvailabilityReminderRecipients() {
    return [];
}

export function buildRsvpReminderMessage() {
    return '';
}
`;

const TEAM_PASS_STUB = `
export function renderTeamPassCard() {}
`;

const PLAYER_TRACKING_SUMMARY_STUB = `
export function getVisiblePlayerTrackingSummary() {
    return [];
}
`;

const TEAM_STAFF_PERMISSIONS_STUB = `
export function renderTeamStaffPermissionsSection() {}
`;

const LOCAL_ATTRACTIONS_STUB = `
export function normalizeExternalWebsiteUrl(value) {
    return value || '';
}

export function selectRotatingSponsor(sponsors = []) {
    return Array.isArray(sponsors) ? sponsors[0] || null : null;
}
`;

async function mockTeamPageModules(page, scenario) {
    await page.route('https://www.googletagmanager.com/**', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: ''
    }));
    await page.route('https://cdn.tailwindcss.com/**', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
window.tailwind = window.tailwind || { config: {} };
const smokeStyles = document.createElement('style');
smokeStyles.textContent = '.min-h-11 { min-height: 2.75rem; }';
document.head.appendChild(smokeStyles);
`
    }));
    await page.route('**/js/db.js?v=*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: buildDbStub(scenario)
    }));
    await page.route('**/js/utils.js?v=*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: buildUtilsStub(scenario)
    }));
    await page.route('**/js/league-standings.js?v=1', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: LEAGUE_STUB
    }));
    await page.route('**/js/native-standings.js?v=1', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: NATIVE_STUB
    }));
    if (!scenario.realSeasons) {
        await page.route(/\/js\/stat-leaderboards\.js(?:\?v=\d+)?$/, (route) => route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: scenario.enableAnalyticsLoad ? ANALYTICS_STAT_STUB : STAT_STUB
        }));
        await page.route('**/js/season-record.js', (route) => route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: SEASON_RECORD_STUB
        }));
    }
    await page.route('**/js/auth.js?v=*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: buildAuthStub(scenario)
    }));
    await page.route(/\/js\/firebase\.js(?:\?.*)?$/, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: buildFirebaseStub(scenario)
    }));
    await page.route('**/js/team-admin-banner.js*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: scenario.authenticatedManager
            ? 'export function renderTeamAdminBanner() {} export function getTeamAccessInfo() { return { hasAccess: true, accessLevel: "full" }; }'
            : TEAM_ADMIN_BANNER_STUB
    }));
    await page.route('**/js/tournament-standings.js?v=4', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: TOURNAMENT_STANDINGS_STUB
    }));
    await page.route('**/js/roster-field-privacy.js', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: ROSTER_FIELD_PRIVACY_STUB
    }));
    await page.route('**/js/availability-preferences.js?v=1', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: AVAILABILITY_PREFERENCES_STUB
    }));
    await page.route('**/js/schedule-notifications.js?v=7', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: SCHEDULE_NOTIFICATIONS_STUB
    }));
    await page.route('**/js/local-attractions.js?v=2', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: LOCAL_ATTRACTIONS_STUB
    }));
    await page.route('**/js/premium-entitlements.js*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: scenario.enableAnalyticsLoad
            ? 'export async function readTeamPremiumEntitlement() { return { state: "active" }; } export function renderPremiumGateState() { return false; }'
            : 'export async function readTeamPremiumEntitlement() { return null; } export function renderPremiumGateState() {}'
    }));
    await page.route('**/js/team-pass.js?v=*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: TEAM_PASS_STUB
    }));
    await page.route('**/js/player-tracking-summary.js?v=*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: PLAYER_TRACKING_SUMMARY_STUB
    }));
    await page.route('**/js/team-staff-permissions.js?v=*', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: TEAM_STAFF_PERMISSIONS_STUB
    }));
}

test('team banner preserves the full photo and falls back to the logo alone on a failed load', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const bannerUrl = new URL('/img/ai-soccer.jpg', baseURL).href;
    const photoUrl = new URL('/img/logo_small.png', baseURL).href;
    await mockTeamPageModules(page, {
        team: { name: 'Comets', sport: 'Soccer', isPublic: true, bannerUrl, photoUrl },
        games: [], trackedUids: [], calendarEvents: []
    });
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'load' });
    expect(pageErrors).toEqual([]);
    const header = page.locator('#team-header');
    const banner = header.getByRole('img', { name: 'Comets team banner' });
    const logo = header.getByRole('img', { name: 'Comets', exact: true });
    await expect(banner).toHaveAttribute('src', bannerUrl);
    await expect(banner).toHaveCSS('object-fit', 'contain');
    await expect(logo).toHaveAttribute('src', photoUrl);
    await expect(logo).toHaveCSS('object-fit', 'contain');
    await page.route(bannerUrl, route => route.abort());
    await page.reload({ waitUntil: 'load' });
    await expect(logo).toBeVisible();
    await expect(header.locator('.ap-team-banner')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
});

test('team Diamond config mismatch retries twice per load and exposes a reload-safe retry action', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
        const nextLoad = Number(window.sessionStorage.getItem('team-config-document-loads') || 0) + 1;
        window.sessionStorage.setItem('team-config-document-loads', String(nextLoad));
    });
    const completedDate = addDays(new Date(), -2, 18);
    const scenario = {
        team: { name: 'Diamond Team', sport: 'Baseball' },
        games: [{
            id: 'diamond-game-1',
            date: makeIso(completedDate),
            type: 'game',
            status: 'completed',
            homeScore: 4,
            awayScore: 2,
            trackingEngine: 'diamond-v2',
            statTrackerConfigId: 'diamond-config',
            diamondStatConfigSnapshotHash: `sha256:${'a'.repeat(64)}`
        }],
        configs: [{
            id: 'diamond-config',
            diamondPublicTeamStatIds: [],
            statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }]
        }],
        trackedUids: [],
        calendarEvents: [],
        enableAnalyticsLoad: true,
        authenticatedManager: true
    };

    await mockTeamPageModules(page, scenario);
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });

    const alert = page.getByRole('alert');
    const retryButton = page.getByRole('button', { name: 'Retry loading Diamond statistic definitions' });
    await expect(alert).toContainText('Diamond statistic definitions could not be verified.');
    await expect(retryButton).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__getConfigsCalls)).toBe(2);
    const target = await retryButton.boundingBox();
    expect(target).not.toBeNull();
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(pageErrors).toEqual([]);

    await retryButton.click();
    await expect.poll(() => page.evaluate(() => Number(window.sessionStorage.getItem('team-config-document-loads')))).toBe(2);
    await expect(page.getByRole('alert')).toContainText('Diamond statistic definitions could not be verified.');
    await expect(page.getByRole('button', { name: 'Retry loading Diamond statistic definitions' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__getConfigsCalls)).toBe(2);
    expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type)).toBe('reload');
    expect(pageErrors).toEqual([]);
});

test('team classic config read rejection reaches the generic error path without a Diamond retry', async ({ page, baseURL }) => {
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
    });
    const scenario = {
        team: { name: 'Classic Team', sport: 'Soccer' },
        games: [{
            id: 'classic-game-1',
            date: makeIso(addDays(new Date(), -2, 18)),
            type: 'game',
            status: 'completed',
            homeScore: 2,
            awayScore: 1,
            trackingEngine: 'standard'
        }],
        configReadMode: 'reject',
        trackedUids: [],
        calendarEvents: [],
        enableAnalyticsLoad: true
    };

    await mockTeamPageModules(page, scenario);
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });

    await expect(page.locator('#team-header')).toContainText('Classic Team');
    await expect.poll(() => page.evaluate(() => window.__getConfigsCalls)).toBe(1);
    await expect.poll(() => consoleErrors.some((message) => message.includes('classic config unavailable'))).toBe(true);
    await expect(page.locator('[data-retry-diamond-config]')).toHaveCount(0);
    await expect(page.locator('#configured-team-leaderboards-section')).toHaveText('');
    expect(pageErrors).toEqual([]);
});

async function gotoCalendarMonth(page, fromDate, targetDate) {
    void fromDate;

    for (let index = 0; index < 24; index += 1) {
        const currentLabel = await page.locator('#schedule-calendar-month-label').textContent();
        const visibleMonth = parseCalendarMonthLabel(currentLabel);
        const delta = monthDelta(visibleMonth, targetDate);

        if (delta === 0) {
            return;
        }

        await page.locator(delta > 0 ? '#schedule-calendar-next' : '#schedule-calendar-prev').click();
    }

    throw new Error(`Unable to navigate calendar to ${targetDate.toISOString()}`);
}

test('team schedule calendar shows only practices in the dedicated practice filter and modal', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const now = new Date();
    const sharedDate = addDays(now, 7, 18);
    const scenario = {
        team: {
            name: 'Team A',
            sport: 'Soccer',
            calendarUrls: ['https://calendar.test/team-a.ics']
        },
        games: [
            {
                id: 'game-1',
                opponent: 'Rivals FC',
                location: 'Field 1',
                type: 'game',
                status: 'scheduled',
                date: makeIso(sharedDate)
            }
        ],
        trackedUids: [],
        calendarEvents: [
            {
                uid: 'practice-1',
                dtstart: makeIso(new Date(sharedDate.getTime() + (60 * 60 * 1000))),
                summary: 'Team A Practice',
                location: 'Gym 1',
                status: 'CONFIRMED'
            }
        ]
    };

    await mockTeamPageModules(page, scenario);
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('load');

    expect(pageErrors).toEqual([]);
    await expect(page.locator('#team-header')).toContainText('Team A');

    await page.locator('#schedule-view-calendar').click();
    await page.locator('#schedule-filter-upcoming-practices').click();
    await gotoCalendarMonth(page, now, sharedDate);

    const dayCell = page.locator(`[data-schedule-day="${sharedDate.getUTCDate()}"]`);
    await expect(dayCell).toContainText('Practice');
    await expect(dayCell).not.toContainText('Rivals FC');

    await dayCell.click();

    await expect(page.locator('#schedule-day-modal')).not.toHaveClass(/hidden/);
    await expect(page.locator('#schedule-day-modal-content')).toContainText('Practice');
    await expect(page.locator('#schedule-day-modal-content')).toContainText('Gym 1');
    await expect(page.locator('#schedule-day-modal-content')).not.toContainText('Rivals FC');
});

test('team private sync provisions before enabling popup-safe provider actions', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = {
            teamCalendarFeedFunctionUrl: 'https://functions.example.test/teamCalendarFeed'
        };
        window.__calendarProviderUrls = [];
        window.open = (url) => {
            window.__calendarProviderUrls.push(String(url));
            return null;
        };
    });
    await mockTeamPageModules(page, {
        team: { name: 'Team A', sport: 'Soccer' },
        games: [],
        trackedUids: [],
        calendarEvents: [],
        authenticatedManager: true
    });
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('load');

    expect(pageErrors).toEqual([]);
    await expect(page.locator('#team-header')).toContainText('Team A');
    await page.locator('#sync-calendar').click();
    await expect(page.locator('#sync-calendar-feedback')).toContainText('Choose where to subscribe');
    await expect(page.locator('#sync-calendar-google')).toBeEnabled();
    await expect.poll(() => page.evaluate(() => window.__privateCalendarCallableCalls)).toEqual([{
        name: 'getPrivateTeamCalendarFeedToken',
        data: { teamId: 'team-a' }
    }]);

    await page.locator('#sync-calendar-google').click();
    await expect.poll(() => page.evaluate(() => window.__calendarProviderUrls)).toEqual([
        'https://calendar.google.com/calendar/render?cid=https%3A%2F%2Ffunctions.example.test%2FteamCalendarFeed%3FteamId%3Dteam-a%26token%3Dprivate-calendar-token'
    ]);
    await expect.poll(() => page.evaluate(() => window.__privateCalendarCallableCalls)).toHaveLength(1);
});

for (const transition of [
    {
        label: 'UID change',
        nextUser: { uid: 'manager-2', email: 'other-manager@example.test' }
    },
    {
        label: 'sign-out',
        nextUser: null
    }
]) {
    test(`team ${transition.label} synchronously clears private UI and rejects held A reads`, async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        const upcomingDate = addDays(new Date(), 5, 18);
        await page.addInitScript(() => {
            window.__ALLPLAYS_CONFIG__ = {
                teamCalendarFeedFunctionUrl: 'https://functions.example.test/teamCalendarFeed'
            };
        });
        await mockTeamPageModules(page, {
            team: {
                name: 'Private Team A',
                sport: 'Soccer',
                availabilityPreferences: { noteVisibility: 'admins' }
            },
            games: [{
                id: 'private-game-1',
                opponent: 'Rivals',
                location: 'Private Field',
                type: 'game',
                status: 'scheduled',
                date: makeIso(upcomingDate)
            }],
            trackedUids: [],
            calendarEvents: [],
            authenticatedManager: true,
            deferRsvps: true,
            deferPrivateCalendarToken: true,
            privateRsvps: [{
                displayName: 'Manager A child',
                note: 'manager-a-private-note'
            }]
        });
        await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });

        await expect.poll(() => page.evaluate(() => window.__teamRsvpReadCalls || 0)).toBe(1);
        await expect(page.locator('#sync-calendar')).toBeVisible();
        await page.locator('#sync-calendar').click();
        await expect.poll(() => page.evaluate(() => window.__privateCalendarCallableCalls?.length || 0)).toBe(1);
        await expect(page.locator('#sync-calendar-modal')).not.toHaveClass(/hidden/);

        const immediate = await page.evaluate((nextUser) => {
            const dayModal = document.getElementById('schedule-day-modal');
            const dayTitle = document.getElementById('schedule-day-modal-title');
            const dayContent = document.getElementById('schedule-day-modal-content');
            dayModal?.classList.remove('hidden');
            if (dayTitle) dayTitle.textContent = 'Manager A private day';
            if (dayContent) dayContent.innerHTML = '<p>manager-a-private-note</p>';
            document.getElementById('team-nav-banner').innerHTML = '<p>manager-a-private-nav</p>';
            document.getElementById('team-pass-container').innerHTML = '<p>manager-a-private-pass</p>';
            document.getElementById('availability-settings-section').innerHTML = '<p>manager-a-private-settings</p>';
            document.getElementById('team-staff-permissions-section').innerHTML = '<p>manager-a-private-staff</p>';
            window.__emitTeamAuth(nextUser);
            return {
                dayModalHidden: dayModal?.classList.contains('hidden'),
                dayTitle: dayTitle?.textContent,
                dayContent: dayContent?.textContent,
                syncModalHidden: document.getElementById('sync-calendar-modal')?.classList.contains('hidden'),
                syncFeedback: document.getElementById('sync-calendar-feedback')?.textContent,
                syncActionsDisabled: ['sync-calendar-apple', 'sync-calendar-google', 'sync-calendar-copy']
                    .every((id) => document.getElementById(id)?.disabled),
                syncButtonHidden: document.getElementById('sync-calendar')?.classList.contains('hidden'),
                nav: document.getElementById('team-nav-banner')?.textContent,
                pass: document.getElementById('team-pass-container')?.textContent,
                availability: document.getElementById('availability-settings-section')?.textContent,
                staff: document.getElementById('team-staff-permissions-section')?.textContent,
                roster: document.getElementById('roster-list')?.textContent,
                schedule: document.getElementById('schedule-list')?.textContent,
                controlsDisabled: ['download-ics', 'print-schedule', 'schedule-view-list']
                    .every((id) => document.getElementById(id)?.disabled)
            };
        }, transition.nextUser);

        expect(immediate).toEqual({
            dayModalHidden: true,
            dayTitle: '',
            dayContent: '',
            syncModalHidden: true,
            syncFeedback: '',
            syncActionsDisabled: true,
            syncButtonHidden: true,
            nav: '',
            pass: '',
            availability: '',
            staff: '',
            roster: '',
            schedule: '',
            controlsDisabled: true
        });

        await page.evaluate(() => {
            window.__resolveNextTeamRsvpRead?.();
            window.__resolveNextPrivateCalendarToken?.('manager-a-private-token');
        });
        await page.waitForTimeout(50);

        await expect(page.locator('body')).not.toContainText('manager-a-private-note');
        await expect(page.locator('#sync-calendar-modal')).toHaveClass(/hidden/);
        await expect(page.locator('#sync-calendar-feedback')).toHaveText('');
        await expect(page.locator('#sync-calendar-apple')).toBeDisabled();
        await expect(page.locator('#sync-calendar-google')).toBeDisabled();
        await expect(page.locator('#sync-calendar-copy')).toBeDisabled();
        expect(pageErrors).toEqual([]);
    });
}

test('public team schedule uses projected calendar events without a browser-visible feed URL', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const now = new Date();
    const practiceDate = addDays(now, 7, 18);
    const scenario = {
        team: {
            name: 'Public Team',
            sport: 'Soccer',
            isPublic: true,
            hasCalendarSources: true
        },
        games: [],
        trackedUids: [],
        calendarEvents: [],
        publicCalendarEvents: [{
            id: 'opaque-calendar-event',
            uid: 'opaque-calendar-event',
            dtstart: makeIso(practiceDate),
            summary: 'Public Team Practice',
            location: 'Public Gym',
            status: 'SCHEDULED',
            isPublicProjection: true
        }]
    };

    await mockTeamPageModules(page, scenario);
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('load');

    expect(pageErrors).toEqual([]);
    await expect(page.locator('#team-header')).toContainText('Public Team');
    await page.locator('#schedule-view-calendar').click();
    await page.locator('#schedule-filter-upcoming-practices').click();
    await gotoCalendarMonth(page, now, practiceDate);

    const dayCell = page.locator(`[data-schedule-day="${practiceDate.getUTCDate()}"]`);
    await expect(dayCell).toContainText('Practice');
    await dayCell.click();
    await expect(page.locator('#schedule-day-modal-content')).toContainText('Public Gym');
});

test('team schedule print uses the selected range and black-and-white layout', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const now = new Date();
    const inRangeGameDate = addDays(now, 7, 18);
    const inRangePracticeDate = addDays(now, 10, 17);
    const outOfRangeDate = addDays(now, 45, 18);
    const scenario = {
        team: {
            name: 'Team A',
            sport: 'Soccer',
            calendarUrls: []
        },
        games: [
            {
                id: 'game-1',
                opponent: 'Rivals FC',
                location: 'Field 1',
                type: 'game',
                status: 'scheduled',
                date: makeIso(inRangeGameDate)
            },
            {
                id: 'practice-1',
                title: 'Practice',
                location: 'Gym 1',
                type: 'practice',
                status: 'scheduled',
                date: makeIso(inRangePracticeDate)
            },
            {
                id: 'game-2',
                opponent: 'Late FC',
                location: 'Field 2',
                type: 'game',
                status: 'scheduled',
                date: makeIso(outOfRangeDate)
            }
        ],
        trackedUids: [],
        calendarEvents: []
    };

    await page.addInitScript(() => {
        window.__printCalls = 0;
        window.print = () => {
            window.__printCalls += 1;
        };
    });
    await mockTeamPageModules(page, scenario);
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('load');

    expect(pageErrors).toEqual([]);
    await expect(page.locator('#team-header')).toContainText('Team A');
    await page.locator('#show-practices').check();
    await page.locator('#schedule-filter-all-upcoming').click();

    const dialogValues = [
        inRangeGameDate.toISOString().slice(0, 10),
        inRangePracticeDate.toISOString().slice(0, 10),
        'all',
        true
    ];
    page.on('dialog', async (dialog) => {
        const value = dialogValues.shift();
        if (dialog.type() === 'confirm') {
            await (value ? dialog.accept() : dialog.dismiss());
            return;
        }
        await dialog.accept(String(value));
    });

    await page.locator('#print-schedule-options').scrollIntoViewIfNeeded();
    await page.locator('#print-schedule-options').click({ force: true });

    await expect.poll(() => page.evaluate(() => window.__printCalls)).toBe(1);
    await expect(page.locator('#schedule-print-container')).toHaveClass(/schedule-print-bw/);
    await expect(page.locator('#schedule-print-container tbody tr')).toHaveCount(2);
    await expect(page.locator('#schedule-print-container')).toContainText('Rivals FC');
    await expect(page.locator('#schedule-print-container')).toContainText('Practice');
    await expect(page.locator('#schedule-print-container')).not.toContainText('Late FC');
});

test('team schedule keeps tracked duplicates and cancelled items out of the wrong filter buckets', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const now = new Date();
    const completedDate = addDays(now, -5, 18);
    const upcomingDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 10, 18, 0, 0, 0));
    const cancelledDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 11, 18, 0, 0, 0));
    const scenario = {
        team: {
            name: 'Team A',
            sport: 'Soccer',
            calendarUrls: ['https://calendar.test/team-a.ics']
        },
        games: [
            {
                id: 'completed-1',
                opponent: 'Falcons',
                location: 'Stadium 1',
                type: 'game',
                status: 'completed',
                homeScore: 3,
                awayScore: 1,
                date: makeIso(completedDate)
            }
        ],
        trackedUids: ['tracked-uid-1'],
        calendarEvents: [
            {
                uid: 'tracked-uid-1',
                dtstart: makeIso(addDays(now, 4, 18)),
                summary: 'Team A vs Duplicate FC',
                location: 'Hidden Field',
                status: 'CONFIRMED'
            },
            {
                uid: 'upcoming-uid-1',
                dtstart: makeIso(upcomingDate),
                summary: 'Team A vs Meteors',
                location: 'Field 2',
                status: 'CONFIRMED'
            },
            {
                uid: 'cancelled-uid-1',
                dtstart: makeIso(cancelledDate),
                summary: '[CANCELED] Team A vs Storm',
                location: 'Field 3',
                status: 'CANCELLED'
            }
        ]
    };

    await mockTeamPageModules(page, scenario);
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('load');

    expect(pageErrors).toEqual([]);
    await page.locator('#schedule-filter-recent-results').click();
    await expect(page.locator('#schedule-list')).toContainText('Falcons');
    await expect(page.locator('#schedule-list')).not.toContainText('Meteors');
    await expect(page.locator('#schedule-list')).not.toContainText('Storm');
    await expect(page.locator('#schedule-list')).not.toContainText('Duplicate FC');

    await page.locator('#schedule-filter-all-upcoming').click();
    await expect(page.locator('#schedule-list')).toContainText('Meteors');
    await expect(page.locator('#schedule-list')).not.toContainText('Storm');
    await expect(page.locator('#schedule-list')).not.toContainText('Duplicate FC');
    await expect(page.locator('#schedule-list')).not.toContainText('Falcons');

    await page.locator('#schedule-view-calendar').click();
    await expect(page.locator('#schedule-calendar-grid')).toContainText('vs Meteors');
    await expect(page.locator('#schedule-calendar-grid')).not.toContainText('Storm');
    await expect(page.locator('#schedule-calendar-grid')).not.toContainText('Duplicate FC');

    await page.locator('#schedule-filter-past-events').click();
    await page.locator('#schedule-view-list').click();
    await expect(page.locator('#schedule-list')).toContainText('Falcons');
    await expect(page.locator('#schedule-list')).not.toContainText('Storm');
    await expect(page.locator('#schedule-list')).not.toContainText('Meteors');
    await expect(page.locator('#schedule-list')).not.toContainText('Duplicate FC');

    await page.locator('#schedule-filter-cancelled').press('Space');
    await expect(page.locator('#schedule-filter-cancelled')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#schedule-filter-past-events')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#schedule-list')).toContainText('Storm');
    await expect(page.locator('#schedule-list')).not.toContainText('Falcons');
    await page.locator('#schedule-view-calendar').click();
    await expect(page.locator('#schedule-calendar-grid')).toContainText('vs Storm');
    await expect(page.locator('#schedule-calendar-grid')).not.toContainText('Duplicate FC');
});

for (const width of [390, 1280]) {
    test(`team cancellation filters and initial Next Game at ${width}px`, async ({ page, baseURL }, testInfo) => {
        await page.setViewportSize({ width, height: 844 });
        await page.clock.setFixedTime(new Date('2026-12-15T00:00:00Z'));
        const event = (id, offset, fields = {}) => ({
            id,
            type: 'game',
            opponent: id,
            status: 'scheduled',
            date: makeIso(new Date(Date.UTC(2026, 11, 15, offset))),
            ...fields
        });
        await mockTeamPageModules(page, {
            team: { name: 'Team A', sport: 'Soccer' },
            games: [
                ...Array.from({ length: 7 }, (_, i) => event(`Final ${i + 1}`, -24 * (i + 1), {
                    status: 'completed', homeScore: 3, awayScore: 1
                })),
                ...Array.from({ length: 5 }, (_, i) => event(`Cancelled Fixture ${i + 1}`, 2 + i, {
                    status: ' Cancelled '
                })),
                event('Cancelled Practice', 8, { type: 'practice', title: 'Cancelled Practice', isCancelled: true }),
                event('Scheduled Control', 48)
            ],
            trackedUids: [],
            calendarEvents: [],
            deferSchedule: true
        });
        await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
        const nextGame = page.locator('#season-overview-next-game-body');
        const cancelled = page.locator('#schedule-filter-cancelled');
        await page.waitForFunction(() => typeof window.__releaseSchedule === 'function');
        await expect(nextGame).toContainText('Scheduled Control');
        await page.evaluate(() => window.__releaseSchedule());
        await expect(cancelled).toHaveAttribute('aria-pressed', 'false');
        await expect(nextGame).toContainText('Scheduled Control');

        const cards = page.locator('#schedule-list > div');
        await page.locator('#schedule-filter-past-events').press('Enter');
        await expect(cards).toHaveCount(7);
        await expect(cards.filter({ hasText: /Final [1-7]/ })).toHaveCount(7);
        await cancelled.press('Enter');
        await expect(cards).toHaveCount(5);
        await expect(cards.first()).toContainText('Cancelled Fixture 5');
        await page.locator('#show-practices').check();
        await expect(cards).toHaveCount(6);
        await expect(cards.first()).toContainText('Cancelled Practice');
        await expect(nextGame).toContainText('Scheduled Control');
        await testInfo.attach('cancelled-list', {
            body: await page.locator('#schedule-list').screenshot(),
            contentType: 'image/png'
        });

        await page.locator('#schedule-view-calendar').click();
        const practiceMarker = page.locator('#schedule-calendar-grid').getByText('Practice', { exact: true });
        await expect(practiceMarker).toBeVisible();
        await page.locator('#show-practices').uncheck();
        await expect(practiceMarker).toHaveCount(0);
        await page.locator('#schedule-filter-all-upcoming').click();
        await page.locator('#schedule-view-list').click();
        await expect(cards).toHaveCount(1);
        await expect(cards.first()).toContainText('Scheduled Control');
    });
}

test('team shows an empty Cancelled list when a calendar feed fails', async ({ page, baseURL }) => {
    await mockTeamPageModules(page, {
        team: { name: 'Team A', sport: 'Soccer', calendarUrls: ['https://calendar.test/team-a.ics'] },
        games: [],
        trackedUids: [],
        calendarEvents: [],
        rejectCalendar: true
    });
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    const cancelled = page.locator('#schedule-filter-cancelled');
    await expect(cancelled).toHaveAttribute('aria-pressed', 'false');
    await cancelled.click();
    await expect(page.locator('#schedule-list')).toHaveText('No cancelled events.');
});

test('team videos show playable scores for the selected season and clear on season change', async ({ page, baseURL }) => {
    const game = { type: 'game', status: 'completed', opponent: 'Rivals FC', homeScore: 6, awayScore: 1 };
    await mockTeamPageModules(page, {
        team: { name: 'Comets', sport: 'Soccer' }, trackedUids: [], calendarEvents: [],
        games: [
            { ...game, id: 'latest', date: '2026-03-01T16:00:00Z', hasRecordedReplay: true },
            { ...game, id: 'older', date: '2025-03-01T16:00:00Z', hasRecordedReplay: false }
        ]
    });
    await page.addInitScript(() => {
        window.__teamEvents = Array.from({ length: 7 }, (_, i) => ({
            id: 'score-' + i, type: 'goal', statKey: 'goals', isOpponent: i === 6, value: 1,
            period: 'H2', gameTime: '4' + i + ':04', timestamp: 1772400100000 + i * 60000
        }));
    });
    await page.route('https://i.ytimg.com/**', route => route.fulfill({ path: 'img/ai-soccer.jpg' }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    const gallery = page.locator('#team-videos');
    await gallery.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => !!window.finishTiming);
    await expect(gallery).toContainText('Loading scoring highlights');
    await page.evaluate(() => window.finishTiming());
    const links = gallery.getByRole('link');
    await expect(links).toHaveCount(5);
    await expect(links.first()).toHaveAttribute('href', /action=score-5&actionMode=play/);
    await gallery.getByRole('button', { name: 'Show all 6' }).click();
    await expect(links).toHaveCount(6);
    await gallery.getByRole('button', { name: 'Share clip' }).first().click();
    expect(await page.evaluate(() => window.__lastShare.url)).toContain('action=score-5&actionMode=clip');
    await page.locator('#season-record-filter').selectOption('2025');
    await gallery.scrollIntoViewIfNeeded();
    await expect(gallery).toContainText('No playable scoring highlights');
    await expect(links).toHaveCount(0);
});

test('team skips an early final in Next Game and keeps its calendar details in Past Events', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
    await mockTeamPageModules(page, {
        team: { name: 'Team A', sport: 'Soccer' },
        games: [
            { id: 'early', type: 'game', opponent: 'Final fixture', date: '2026-12-15T14:00:00Z',
                status: 'scheduled', liveStatus: 'final', homeScore: 0, awayScore: 2 },
            { id: 'next', type: 'game', opponent: 'Next fixture', date: '2026-12-15T15:00:00Z', status: 'scheduled' }
        ],
        trackedUids: [],
        deferSchedule: true
    });
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.__releaseSchedule === 'function');
    const nextGame = page.locator('#season-overview-next-game-body');
    await expect(nextGame).toContainText('Next fixture');
    await page.evaluate(() => window.__releaseSchedule());
    const list = page.locator('#schedule-list');
    await expect(list).toContainText('Recent Results (Last 3)');
    await expect(nextGame).toContainText('Next fixture');
    await page.locator('#schedule-filter-upcoming-games').click();
    await expect(list).toContainText('Next fixture');
    await expect(list).not.toContainText('Final fixture');
    await page.locator('#schedule-filter-past-events').press('Enter');
    await expect(list).toContainText('Final fixture');
    await expect(list).not.toContainText('View Live');
    await page.locator('#schedule-view-calendar').click();
    await page.locator('[data-schedule-day="15"]').click();
    await expect(page.locator('#schedule-day-modal-content')).toContainText('Score: 0 - 2');
    await page.evaluate(() => window.setScheduleFilter('upcoming-games'));
    await expect(page.locator('#schedule-day-modal-content')).toContainText('Next fixture');
    await expect(page.locator('#schedule-day-modal-content')).not.toContainText('Final fixture');
});

const winter = `Winter 2 < 3 & 4 > 1 "&amp;" 'A'`;
const seasonGame = { type: 'game', status: 'completed', opponent: 'Rivals', homeScore: 4, awayScore: 1 };
const seasonGames = [
    { ...seasonGame, id: 'win', date: '2021-07-01T12:00:00Z', seasonLabel: `  ${winter}  `, hasRecordedReplay: true },
    { ...seasonGame, id: 'loss', date: '2020-07-01T23:00:00-07:00', homeScore: 0, seasonLabel: '  ' }
];

async function openSeasonPage(page, baseURL, overrides = {}) {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => {
        errors.push(dialog.message());
        await dialog.dismiss();
    });
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin
        ? route.continue() : route.abort());
    await mockTeamPageModules(page, {
        team: { name: 'Team A', sport: 'Soccer' }, trackedUids: [], calendarEvents: [],
        games: seasonGames, realSeasons: true, enableAnalyticsLoad: true,
        players: [{ id: 'p1', name: 'Player 1' }], pointsByGame: { win: 4, loss: 2 },
        configs: [{ columns: ['PTS'], statDefinitions: [
            { id: 'pts', acronym: 'PTS', label: 'PTS', visibility: 'public', scope: 'player', topStat: true }
        ] }],
        ...overrides
    });
    await page.addInitScript(() => {
        window.__teamEvents = [{
            id: 'score-1', type: 'goal', statKey: 'goals', isOpponent: false, value: 1,
            period: 'H2', gameTime: '41:04', timestamp: 1772400160000
        }];
    });
    await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'), { waitUntil: 'domcontentloaded' });
    return errors;
}

async function expectSeason(page, selected, tally, labels = [winter, '2020']) {
    const title = page.locator('#season-record-title');
    const filter = page.locator('#season-record-filter');
    const heading = `Season Record (${selected})`;
    await expect(title).toHaveText(heading);
    expect(await title.textContent()).toBe(heading);
    await expect(title).toHaveAccessibleName(heading.replace(/\s+/g, ' '));
    await expect(title.locator('*')).toHaveCount(0);
    await expect(filter).toHaveValue(selected);
    expect(await filter.locator('option').evaluateAll(options =>
        options.map(option => [option.textContent, option.value, option.childElementCount])
    )).toEqual(labels.map(label => [label, label, 0]));
    await expect(page.locator('#season-record-value')).toHaveText(tally);
}

async function expectSeasonPanels(page, win) {
    const graphs = page.locator('#team-performance-graphs');
    const gallery = page.locator('#team-videos');
    const leaders = page.locator('#configured-team-leaderboards-section');
    const summary = win ? '1 wins, 0 losses, 0 ties' : '0 wins, 1 losses, 0 ties';
    await expect(graphs.getByRole('img', { name: summary })).toHaveCount(1);
    await expect(leaders).toContainText('Configured Stat Leaders');
    await expect(leaders.getByText('PTS', { exact: true })).toBeAttached();
    await expect(leaders.getByRole('link')).toHaveAccessibleName(win ? /Player 1.* 4$/ : /Player 1.* 2$/);
    await gallery.scrollIntoViewIfNeeded();
    await expect(gallery.getByRole('heading')).toHaveText('Videos');
    if (win) {
        await expect(gallery.getByRole('link')).toHaveAttribute('href', /action=score-1&actionMode=play/);
    } else {
        await expect(gallery).toContainText('No playable scoring highlights this season.');
        await expect(gallery.getByRole('link')).toHaveCount(0);
    }
    for (const panel of [graphs, gallery, leaders]) await expect(panel).not.toContainText('Winter');
}

for (const width of [390, 1280]) {
    test(`season text and selected results stay consistent at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 844 });
        const errors = await openSeasonPage(page, baseURL);
        const filter = page.locator('#season-record-filter');
        await expectSeason(page, winter, '1-0');
        await page.locator('#team-videos').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => !!window.finishTiming);
        await expect(page.locator('#team-videos')).toContainText('Loading scoring highlights…');
        await page.evaluate(() => window.finishTiming());
        await expectSeasonPanels(page, true);
        if (width === 1280) {
            await filter.press('ArrowDown');
            await expect(filter).toBeFocused();
        } else {
            await filter.selectOption('2020');
        }
        await expectSeason(page, '2020', '0-1');
        await expectSeasonPanels(page, false);
        await filter.selectOption(winter);
        await expectSeason(page, winter, '1-0');
        await expectSeasonPanels(page, true);
        expect(errors).toEqual([]);
    });
}

for (const projected of [true, false]) {
    test(`season text matches the ${projected ? 'public' : 'direct'} game key`, async ({ page, baseURL }) => {
        const label = winter + '   ' + 'B'.repeat(100);
        const games = [{ ...seasonGames[0], seasonLabel: label }, seasonGames[1]];
        const db = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
        const mapper = db.match(/function mapPublicGameProjection\([\s\S]*?\n}/)[0];
        const map = new Function('mapExactPublicDiamondEnvelope', `${mapper}; return mapPublicGameProjection;`)(() => null);
        const errors = await openSeasonPage(page, baseURL, {
            authenticatedManager: !projected,
            games: projected ? games.map(game => map(serializePublicGame(game), 'team-a')) : games
        });
        await expect(page.locator('#season-record-title')).toBeVisible();
        expect(await page.evaluate(() => window.__preferPublicGames)).toBe(projected);
        const key = projected ? label.replace(/\s+/g, ' ').slice(0, 100) : label;
        await expectSeason(page, key, '1-0', [key, '2020']);
        expect(errors).toEqual([]);
    });
}

for (const empty of [true, false]) {
    test(`season defaults to the current year ${empty ? 'without games' : 'before a named season'}`, async ({ page, baseURL }) => {
        const year = String(new Date().getUTCFullYear());
        const games = empty ? [] : [seasonGames[0], { ...seasonGames[1], date: `${year}-07-01T12:00:00Z` }];
        const errors = await openSeasonPage(page, baseURL, { games });
        await expectSeason(page, year, empty ? '0-0' : '0-1', empty ? [year] : [winter, year]);
        if (empty) await expect(page.locator('#season-record-played')).toHaveText('No countable games completed yet');
        expect(errors).toEqual([]);
    });
}

for (const [mode, width] of [['reject', 390], ['reject', 1280], ['defer', 390], ['missing', 1280]]) {
    test(`season record works independently of stats: ${mode} at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 844 });
        if (mode === 'defer') {
            await page.addInitScript(() => {
                window.__statsGate = new Promise(resolve => { window.releaseStats = resolve; });
            });
        }
        const rejected = mode === 'reject' && page.waitForEvent('console', msg => msg.text().includes('classic config unavailable'));
        const errors = await openSeasonPage(page, baseURL, mode === 'missing' ? { configs: [] } : { configReadMode: mode });
        await expectSeason(page, winter, '1-0');
        await page.locator('#season-record-filter').selectOption('2020');
        await expectSeason(page, '2020', '0-1');
        if (mode === 'defer') {
            await page.evaluate(() => window.releaseConfig());
            await expectSeason(page, '2020', '0-1');
            await page.evaluate(() => window.releaseStats());
            await expect(page.locator('#configured-team-leaderboards-section')).toContainText('Configured Stat Leaders');
        } else {
            if (rejected) await rejected;
            await expect(page.locator('#configured-team-leaderboards-section')).toHaveText('');
        }
        await expectSeason(page, '2020', '0-1');
        await page.locator('#season-record-filter').selectOption(winter);
        await expectSeason(page, winter, '1-0');
        expect(errors).toEqual([]);
    });
}

for (const first of ['previous', 'current']) {
    test(`season videos ignore retired reads when ${first} finishes first`, async ({ page, baseURL }) => {
        await page.addInitScript(() => {
            window.pending = {};
            window.__readEvents = id => new Promise((resolve, reject) => {
                window.pending[id] = { resolve, reject };
            });
        });
        const errors = await openSeasonPage(page, baseURL, {
            games: seasonGames.map(game => ({ ...game, hasRecordedReplay: true }))
        });
        const gallery = page.locator('#team-videos');
        await gallery.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => !!window.pending.win);
        await page.locator('#season-record-filter').selectOption('2020');
        await gallery.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => !!window.pending.loss);
        if (first === 'previous') {
            await page.evaluate(() => window.pending.win.reject(new Error('unavailable')));
            await expect(gallery).toContainText('Loading scoring highlights…');
            await page.evaluate(() => window.pending.loss.resolve([]));
            await expectSeasonPanels(page, false);
        } else {
            await page.evaluate(() => window.pending.loss.reject(new Error('unavailable')));
            const retry = gallery.getByRole('button', { name: 'Retry' });
            await expect(retry).toBeVisible();
            await page.evaluate(() => {
                window.pending.win.resolve([]);
                window.__readEvents = () => window.__teamEvents;
            });
            await retry.click();
            await page.waitForFunction(() => !!window.finishTiming);
            await page.evaluate(() => window.finishTiming());
            await expect(gallery.getByRole('link')).toHaveAttribute('href', /gameId=loss.*action=score-1/);
        }
        await expectSeason(page, '2020', '0-1');
        expect(errors).toEqual([]);
    });
}

for (const width of [390, 1280]) {
    test(`team schedule links named venues at ${width}px`, async ({ page, context, baseURL }, testInfo) => {
        await page.setViewportSize({ width, height: 844 });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const origin = new URL(baseURL).origin;
        const calendarUrl = origin + '/test-schedule.ics';
        const dateAt = index => addDays(new Date(), 2 + index);
        const household = `Household's ${'A'.repeat(100)}`;
        const labels = ["Dad's", 'Dad’s', 'TBD', 'Main Gym', '123 Main St', household, 'Riverside Minerals #8 North', 'Miller’s #7 North', 'Legacy East', 'Blue Valley Rec', 'Étoile, Nord & Co #12 East'];
        const saved = [], calendar = [];

        for (const [index, location] of labels.entries()) {
            for (const type of ['practice', 'game']) {
                const key = `${type} ${101 + index}`;
                const date = dateAt(index);
                saved.push({ id: `saved-${index}-${type}`, title: `Saved ${key}`,
                    opponent: `Saved ${key}`, type, status: 'scheduled', date: makeIso(date), location });
                const start = makeIso(dateAt(index + 12)).replace(/[-:]|\.\d+/g, '');
                calendar.push('BEGIN:VEVENT', `UID:import-${index}-${type}`, `DTSTART:${start}`,
                    `SUMMARY:Imported ${key}`, `LOCATION:${location.replaceAll(',', '\\,')}`, 'END:VEVENT');
            }
        }

        await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await page.route(calendarUrl, route => route.fulfill({ contentType: 'text/calendar',
            body: ['BEGIN:VCALENDAR', 'VERSION:2.0', ...calendar, 'END:VCALENDAR'].join('\r\n') }));
        let mapsRequests = 0;
        await context.route('https://www.google.com/maps/search/**', route => {
            mapsRequests++;
            return route.fulfill({ body: 'Local Maps fixture' });
        });
        await mockTeamPageModules(page, {
            team: { name: 'Fixture Team', sport: 'Soccer', calendarUrls: [calendarUrl] },
            games: saved, calendarEvents: [], trackedUids: [], authenticatedManager: true,
            realSeasons: true, localIcs: true
        });
        await page.goto(buildUrl(baseURL, '/team.html#teamId=team-a'));
        const list = page.locator('#schedule-list');
        const check = async (type) => {
            for (const [index, location] of labels.entries()) {
                for (const source of ['Saved', 'Imported']) {
                    const row = list.locator(':scope > div.group').filter({ hasText: `${source} ${type} ${101 + index}` });
                    const links = row.locator('a[href^="https://www.google.com/maps/"]');
                    if (index < 3 || location === household) {
                        const text = row.getByText(location, { exact: true });
                        await expect(text).toBeVisible();
                        expect(await text.evaluate(node => node.tabIndex)).toBe(-1);
                        await expect(links).toHaveCount(0);
                    } else {
                        await expect(links).toHaveAccessibleName(location);
                        await expect(links).toHaveAttribute('rel', 'noopener noreferrer');
                        expect(new URL(await links.getAttribute('href')).searchParams.get('query')).toBe(location);
                    }
                }
            }
        };
        await page.locator('#schedule-filter-upcoming-practices').click();
        await check('practice');
        await page.screenshot({ path: testInfo.outputPath('team-practices.png') });
        expect(mapsRequests).toBe(0);
        const venue = list.getByRole('link', { name: 'Riverside Minerals #8 North', exact: true }).first();
        await venue.focus();
        const popupPromise = page.waitForEvent('popup');
        await venue.press('Enter');
        const popup = await popupPromise;
        await expect(popup.getByText('Local Maps fixture')).toBeVisible();
        expect(await popup.evaluate(() => window.opener)).toBeNull();
        await popup.close();

        await context.setOffline(true);
        await page.locator('#schedule-filter-upcoming-games').click();
        await check('game');
        await page.locator('#schedule-filter-upcoming-practices').click();
        await check('practice');
        expect(mapsRequests).toBe(1);

        await context.setOffline(false);
        await page.locator('#schedule-filter-recent-results').click();
        await expect(list).toContainText('No recent completed games right now.');
        await page.route(calendarUrl, route => route.fulfill({ status: 503 }));
        const calendarFailed = page.waitForEvent('console', msg => msg.text().includes('Calendar import unavailable:'));
        await page.reload();
        await calendarFailed;
        await page.locator('#schedule-filter-upcoming-practices').click();
        await expect(list.getByText('Saved practice 101', { exact: false })).toBeVisible();
        await expect(list.getByText('Imported practice 101', { exact: false })).toHaveCount(0);
        expect(errors).toEqual([]);
    });
}
