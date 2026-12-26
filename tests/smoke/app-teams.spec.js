import { expect, test } from '@playwright/test';
import { expectVisualSnapshot, installVisualNetworkGuard } from './helpers/visual-regression.js';

test.skip(
    process.env.SMOKE_SUITE === 'production',
    'Module-mocked app specs need the Vite dev server; production runs cover the deployed bundle via app-production-bootstrap.spec.js'
);

function appUrl(baseURL, hashPath) {
    const defaultBaseURL = 'http://localhost:3000/'; // A safe default for local testing
    const appBaseURL = process.env.SMOKE_APP_BASE_URL || baseURL || defaultBaseURL;
    const url = new URL('/', appBaseURL);
    url.hash = hashPath;
    return url.toString();
}

async function waitForTeamsRoute(page, readyLocator, { requireSearchInput = true, pageErrors = [] } = {}) {
    const searchInput = page.getByPlaceholder('Search teams or players');
    const teamsLoadingState = page.getByText(/^Loading teams$/);
    await expect(async () => {
        expect(pageErrors).toEqual([]);
        await expect(page.getByText('Loading ALL PLAYS')).toBeHidden({ timeout: 3000 });
        await expect(teamsLoadingState).toHaveCount(0, { timeout: 3000 });
        if (requireSearchInput) {
            await expect(searchInput).toBeVisible({ timeout: 3000 });
        }
        if (readyLocator) {
            await expect(readyLocator).toBeVisible({ timeout: 3000 });
        }
    }).toPass({ timeout: 45000 });
}

async function waitForTeamDetailRoute(page, teamName, { pageErrors = [] } = {}) {
    await expect(async () => {
        expect(pageErrors).toEqual([]);
        await expect(page.getByText('Loading ALL PLAYS')).toBeHidden({ timeout: 3000 });
        await expect(page.getByText('Loading team')).toHaveCount(0, { timeout: 3000 });
        await expect(page.getByRole('heading', { name: teamName })).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 45000 });
}

async function mockTeamsModules(page, { scenario = '', managedTeam = false, rosterPlayerCount = 2, privateCalendarEligible = true } = {}) {
    await page.addInitScript(({ scenarioName, shouldManageTeam, teamRosterPlayerCount, canUsePrivateCalendarSync }) => {
        window.__ALLPLAYS_CONFIG__ = {
            performanceMonitoringEnabled: false,
            firebase: {
                apiKey: 'demo-api-key',
                authDomain: 'demo-allplays.firebaseapp.com',
                projectId: 'demo-allplays',
                messagingSenderId: '1234567890',
                appId: '1:1234567890:web:allplayssmoke'
            },
            appCheck: { enabled: false },
            diamondScorebookUiEnabled: false
        };
        window.__openedPublicUrls = [];
        window.__copiedPublicTexts = [];
        window.__sharedPublicUrls = [];
        window.__privateCalendarTeamIds = [];
        window.__homeLoads = 0;
        window.__rosterDeactivations = [];
        window.__teamsScenario = scenarioName;
        window.__managedTeam = shouldManageTeam;
        window.__teamRosterPlayerCount = teamRosterPlayerCount;
        window.__cardUpcomingCount = 3;
        window.__canUsePrivateCalendarSync = canUsePrivateCalendarSync;
    }, { scenarioName: scenario, shouldManageTeam: managedTeam, teamRosterPlayerCount: rosterPlayerCount, canUsePrivateCalendarSync: privateCalendarEligible });

    await page.route(/\/src\/lib\/useAuth\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export function useAuth() {
                    const coachOnly = window.__teamsScenario === 'coach-only';
                    const user = {
                        uid: 'user-1',
                        email: 'parent@example.com',
                        displayName: 'Pat Parent',
                        emailVerified: true,
                        roles: coachOnly ? ['coach'] : ['parent', 'coach'],
                        parentTeamIds: coachOnly ? [] : ['team-1'],
                        parentOf: coachOnly ? [] : [
                            { teamId: 'team-1', playerId: 'player-1', playerName: 'Pat Star', teamName: 'Bears' },
                            { teamId: 'team-1', playerId: 'player-2', playerName: 'Sam Wing', teamName: 'Bears' },
                            { teamId: 'team-single', playerId: 'player-9', playerName: 'Riley Guard', teamName: 'Rockets' }
                        ]
                    };
                    return {
                        user,
                        profile: { parentOf: user.parentOf },
                        loading: false,
                        error: null,
                        roles: user.roles,
                        isParent: !coachOnly,
                        isCoach: true,
                        isAdmin: false,
                        isPlatformAdmin: false,
                        refresh: async () => {},
                        signOut: async () => {}
                    };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/publicActions\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export async function openPublicUrl(url) {
                    window.__openedPublicUrls.push(String(url));
                }
                export async function copyPublicText(text) {
                    window.__copiedPublicTexts.push(String(text));
                    return 'copied';
                }
                export async function sharePublicUrl(payload) {
                    window.__sharedPublicUrls.push(String(payload?.url || ''));
                    return 'shared';
                }
                export async function exportCsvFile() {
                    return 'downloaded';
                }
            `
        });
    });

    await page.route(/\/src\/lib\/parentToolsService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export async function getPrivateTeamCalendarFeedUrl(teamId) {
                    window.__privateCalendarTeamIds.push(String(teamId));
                    return 'https://us-central1-game-flow-c6311.cloudfunctions.net/teamCalendarFeed?teamId=' + encodeURIComponent(teamId) + '&token=stored-token';
                }

                export function getAppleCalendarFeedUrl(feedUrl) {
                    return String(feedUrl || '').replace(/^https?:\\/\\//i, 'webcal://');
                }

                export function getGoogleCalendarFeedUrl(feedUrl) {
                    return 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent(feedUrl);
                }
            `
        });
    });

    await page.route(/\/src\/lib\/usePremiumFeatureAccess\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export function usePremiumFeatureAccess() {
                    return { state: 'unlocked', reason: 'global-open' };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/homeService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                function event(overrides = {}) {
                    return {
                        eventKey: overrides.eventKey || 'team-1::game-next::player-1',
                        id: overrides.id || 'game-next',
                        teamId: overrides.teamId || 'team-1',
                        teamName: overrides.teamName || 'Bears',
                        type: overrides.type || 'game',
                        date: overrides.date || new Date('2100-06-01T18:00:00Z'),
                        location: overrides.location || 'Main Gym',
                        opponent: overrides.opponent || 'Falcons',
                        title: overrides.title || null,
                        childId: overrides.childId || 'player-1',
                        childName: overrides.childName || 'Pat Star',
                        isDbGame: true,
                        isCancelled: false,
                        myRsvp: overrides.myRsvp || 'not_responded',
                        assignments: [],
                        practiceHomePacketSummary: overrides.practiceHomePacketSummary || null
                    };
                }

                export async function loadParentHomeSummary(...args) {
                    return loadParentHome(...args);
                }

                export async function loadParentTeamsSummaryBootstrap(...args) {
                    const home = await loadParentHome(...args);
                    return {
                        home,
                        scheduleScope: {
                            profile: {},
                            children: home.teams.flatMap((team) => team.players || [])
                        }
                    };
                }

                export async function loadParentTeamsSummary(...args) {
                    return loadParentHome(...args);
                }

                export async function loadParentScheduleSummary() {
                    return [];
                }

                export async function loadParentHomeWithSecondaryData(...args) {
                    return loadParentHome(...args);
                }

                export async function loadParentHome() {
                    window.__homeLoads += 1;
                    if (window.__teamsScenario === 'error') {
                        throw new Error('Team service down');
                    }
                    if (window.__teamsScenario === 'empty') {
                        return {
                            players: [],
                            teams: [],
                            upcomingEvents: [],
                            actionItems: [],
                            fees: [],
                            metrics: { players: 0, teams: 0, rsvpNeeded: 0, unreadMessages: 0, packetsReady: 0 }
                        };
                    }
                    if (window.__teamsScenario === 'coach-only') {
                        return {
                            players: [],
                            teams: [{
                                teamId: 'team-1',
                                teamName: 'Bears',
                                role: 'Coach',
                                sport: 'Basketball',
                                players: [],
                                unreadCount: 0,
                                openActions: 0
                            }],
                            upcomingEvents: [],
                            actionItems: [],
                            fees: [],
                            metrics: { players: 0, teams: 1, rsvpNeeded: 0, unreadMessages: 0, packetsReady: 0 }
                        };
                    }
                    const bearsNext = event();
                    const rocketsNext = event({
                        eventKey: 'team-single::game-next::player-9',
                        id: 'rocket-game',
                        teamId: 'team-single',
                        teamName: 'Rockets',
                        childId: 'player-9',
                        childName: 'Riley Guard',
                        opponent: 'Comets',
                        date: new Date('2100-06-02T19:00:00Z')
                    });
                    return {
                        players: [],
                        teams: [
                            {
                                teamId: 'team-1',
                                teamName: 'Bears',
                                role: 'Parent',
                                sport: 'Basketball',
                                photoUrl: 'https://img.example.test/bears.png',
                                players: [
                                    { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat Star' },
                                    { teamId: 'team-1', teamName: 'Bears', playerId: 'player-2', playerName: 'Sam Wing' }
                                ],
                                nextEvent: bearsNext,
                                eventCount: 5,
                                upcomingEventCount: 1,
                                unreadCount: 12,
                                openActions: 2
                            },
                            {
                                teamId: 'team-staff',
                                teamName: 'Staff Wolves',
                                role: 'Coach',
                                sport: 'Soccer',
                                photoUrl: 'https://img.example.test/wolves.png',
                                players: [],
                                nextEvent: null,
                                eventCount: 0,
                                upcomingEventCount: 0,
                                unreadCount: 3,
                                openActions: 0
                            },
                            {
                                teamId: 'team-single',
                                teamName: 'Rockets',
                                role: 'Parent',
                                sport: 'Basketball',
                                photoUrl: '',
                                players: [{ teamId: 'team-single', teamName: 'Rockets', playerId: 'player-9', playerName: 'Riley Guard' }],
                                nextEvent: rocketsNext,
                                eventCount: 1,
                                upcomingEventCount: 1,
                                unreadCount: 0,
                                openActions: 0
                            }
                        ],
                        upcomingEvents: [bearsNext, rocketsNext],
                        actionItems: [],
                        fees: [],
                        metrics: { players: 3, teams: 3, rsvpNeeded: 2, unreadMessages: 15, packetsReady: 0 }
                    };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/teamDetailService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export async function loadTeamRosterCount(teamId) {
                    if (window.__teamsScenario === 'card-counts' && teamId === 'team-staff') return null;
                    if (teamId === 'team-1') return window.__teamRosterPlayerCount;
                    return teamId === 'team-staff' ? 0 : 1;
                }

                export async function loadTeamStreamUrl() { return null; }

                export async function inviteTeamAdminForApp() {
                    return { status: 'sent', email: 'coach@example.com' };
                }

                export async function createRosterParentInviteForApp() {
                    return { code: 'ABCD1234', inviteUrl: 'https://allplays.ai/app/#/accept-invite?code=ABCD1234&type=parent', status: 'pending', existingUser: false, autoLinked: false, teamName: 'Bears', playerName: 'Pat Star' };
                }

                export async function createStatTrackerConfigForApp() {
                    return 'config-new';
                }

                export async function addRosterPlayerForApp() {
                    return { playerId: 'player-new' };
                }

                export async function loadRosterImportContextForApp() {
                    return { fields: [], players: [] };
                }

                export async function applyRosterImportPlanForApp(teamId, user, operations) {
                    return {
                        savedOperations: operations,
                        deactivatedCount: 0,
                        reactivatedCount: 0,
                        inviteResults: []
                    };
                }

                export async function archiveTeamTrackingItemForApp() {}

                export async function deactivateRosterPlayerForApp(teamId, playerId) {
                    window.__rosterDeactivations.push({ teamId, playerId });
                }

                export async function loadTeamTrackingAdmin() {
                    return [];
                }

                export async function grantScorekeeperAccessForApp() {
                    return { success: true };
                }

                export async function revokeScorekeeperAccessForApp() {
                    return { success: true };
                }

                export async function revokeTeamAdminAccessForApp() {
                    return { success: true };
                }

                export async function grantVideographerAccessForApp() {
                    return { success: true };
                }

                export async function revokeVideographerAccessForApp() {
                    return { success: true };
                }

                export async function grantTeamMediaManagerAccessForApp() {
                    return { success: true };
                }

                export async function revokeTeamMediaManagerAccessForApp() {
                    return { success: true };
                }

                export async function saveTeamTrackingItemForApp() {
                    return 'tracking-item-1';
                }

                export async function saveTeamScheduleNotificationsForApp(teamId, settings = {}) {
                    return {
                        enabled: settings.enabled !== false,
                        reminderHours: settings.reminderHours || 24,
                        delivery: 'team_chat',
                        hasExplicitReminderHours: true,
                        summary: 'Team default reminder window: 24 hours before event start.'
                    };
                }

                export async function setPlayerTrackingStatusForApp() {}

                export async function updateStatTrackerConfigForApp() {}

                export async function loadTeamStaffPermissions() {
                    return null;
                }

                export async function loadTeamRosterParentInvites() {
                    return [];
                }

                export async function loadTeamDetailInsights(teamId) {
                    if (teamId === 'team-empty') {
                        return { leaderboards: [], trackingSummaries: [] };
                    }
                    return {
                        leaderboards: [{ id: 'pts', label: 'Points', leaders: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', photoUrl: 'https://img.example.test/player.png', rank: 1, formattedValue: '88' }] }],
                        trackingSummaries: [{ playerId: 'player-1', playerName: 'Pat Star', photoUrl: 'https://img.example.test/player.png', items: [
                            { id: 'item-1', title: 'Bring ball', description: 'For warmups', isComplete: true },
                            { id: 'item-2', title: 'Upload waiver', description: '', isComplete: false }
                        ] }]
                    };
                }

                export async function loadTeamDetailSponsors(teamId) {
                    if (teamId === 'team-empty') {
                        return { sponsors: [] };
                    }
                    return { sponsors: [{ id: 'sponsor-1', name: 'Pizza Place', description: 'After the game', imageUrl: 'https://img.example.test/pizza.png', websiteUrl: 'https://pizza.example.test' }] };
                }

                export function buildPublicTeamGamesIcsUrl(teamId) {
                    return teamId ? 'https://us-central1-game-flow-c6311.cloudfunctions.net/publicTeamGamesIcs?teamId=' + encodeURIComponent(teamId) : '';
                }

                export function canExposePublicFanFeed(team = {}, events = []) {
                    return (events || []).some((event) => event?.type === 'game'
                        && event?.visibility !== 'private'
                        && event?.isPrivate !== true
                        && event?.status !== 'deleted'
                        && event?.liveStatus !== 'deleted'
                        && ((team?.isPublic !== false && team?.active !== false)
                            || event?.isPublic === true
                            || event?.shareable === true
                            || event?.publicCalendar === true));
                }

                export async function loadRosterFieldDefinitionsForApp() {
                    return [];
                }

                export async function updateTeamSettingsForApp() {}

                export async function loadTeamScorePreviews() { return window.__teamScores || []; }
                export async function loadParentTeamDetailBootstrap(teamId, user, options) {
                    window.__teamBootstrapOptions = options;
                    return loadParentTeamDetail(teamId);
                }

                export async function loadParentTeamDetail(teamId) {
                    if (teamId === 'team-empty') {
                        return {
                            team: {
                                id: 'team-empty',
                                currentSeasonId: 'summer-2100',
                                ownerId: 'owner-empty',
                                name: 'Empty Team',
                                sport: 'Soccer',
                                photoUrl: null,
                                description: '',
                                zip: '',
                                isPublic: true,
                                active: true,
                                leagueUrl: null,
                                bracketUrl: null,
                                streamUrl: null,
                                websiteUrl: 'https://allplays.ai/team.html#teamId=team-empty',
                                editTeamUrl: 'https://allplays.ai/edit-team.html#teamId=team-empty',
                                mediaUrl: 'https://allplays.ai/team-media.html#teamId=team-empty',
                                registrationProvider: [],
                                scheduleNotifications: {
                                    enabled: true,
                                    reminderHours: 24,
                                    delivery: 'team_chat',
                                    hasExplicitReminderHours: true,
                                    summary: 'Team default reminder window: 24 hours before event start.'
                                }
                            },
                            players: [],
                            inactivePlayers: [],
                            linkedPlayers: [],
                            upcomingEvents: [],
                            recentResults: [],
                            nextEvent: null,
                            record: { label: '2100', wins: 0, losses: 0, ties: 0, gamesPlayed: 0, winPercentage: null },
                            standings: { enabled: false, label: 'No standings configured', rows: [], currentRow: null },
                            leaderboards: [],
                            trackingSummaries: [],
                            sponsors: [],
                            statTrackerConfigs: [],
                            canManageTeam: false,
                            canManageAdmins: false,
                            canUsePrivateCalendarSync: false,
                            staffPermissions: null,
                            counts: { games: 0, practices: 0, completedGames: 0 }
                        };
                    }
                    const nextDate = new Date('2100-06-01T18:00:00Z');
                    const resultDate = new Date('2026-05-01T18:00:00Z');
                    return {
                        team: {
                            id: 'team-1',
                            currentSeasonId: 'summer-2100',
                            ownerId: 'owner-1',
                            name: 'Bears',
                            sport: 'Basketball',
                            photoUrl: 'https://img.example.test/bears.png',
                            bannerUrl: window.__teamsScenario === 'banner' ? 'https://img.example.test/squad.jpg' : null,
                            description: 'Parent-facing team page',
                            zip: '66210',
                            isPublic: true,
                            active: true,
                            leagueUrl: 'https://league.example.test/standings',
                            bracketUrl: 'https://bracket.example.test/official',
                            streamUrl: 'https://youtube.example.test/watch',
                            websiteUrl: 'https://allplays.ai/team.html#teamId=team-1',
                            editTeamUrl: 'https://allplays.ai/edit-team.html#teamId=team-1',
                            mediaUrl: 'https://allplays.ai/team-media.html#teamId=team-1',
                            registrationProvider: [{ label: 'Provider', value: 'Sports Connect' }],
                            scheduleNotifications: {
                                enabled: true,
                                reminderHours: 24,
                                delivery: 'team_chat',
                                hasExplicitReminderHours: true,
                                summary: 'Team default reminder window: 24 hours before event start.'
                            }
                        },
                        players: Array.from({ length: window.__teamRosterPlayerCount }, (_, index) => index === 0
                            ? { id: 'player-1', name: 'Pat Star', number: '9', photoUrl: 'https://img.example.test/player.png', position: 'Guard', isLinked: true, active: true }
                            : index === 1
                                ? { id: 'player-2', name: 'Sam Wing', number: '12', photoUrl: null, position: 'Forward', isLinked: false, active: true }
                                : { id: 'player-' + (index + 1), name: 'Roster Player ' + (index + 1), number: String(index + 1), photoUrl: null, position: 'Guard', isLinked: false, active: true }),
                        inactivePlayers: [],
                        linkedPlayers: [
                            { id: 'player-1', name: 'Pat Star', number: '9', photoUrl: 'https://img.example.test/player.png', position: 'Guard', isLinked: true, active: true }
                        ],
                        upcomingEvents: window.__teamsScenario === 'stale-team-detail' ? [] : [
                            { id: 'game-next', type: 'game', title: 'vs. Falcons', date: nextDate, location: 'Main Gym', opponent: 'Falcons', status: '', homeScore: null, awayScore: null, isCancelled: false }
                        ],
                        recentResults: [
                            { id: 'game-final', type: 'game', title: 'vs. Wolves', date: resultDate, location: 'Main Gym', opponent: 'Wolves', status: 'completed', homeScore: 42, awayScore: 35, isCancelled: false }
                        ],
                        nextEvent: window.__teamsScenario === 'stale-team-detail'
                            ? null
                            : { id: 'game-next', type: 'game', title: 'vs. Falcons', date: nextDate, location: 'Main Gym', opponent: 'Falcons', status: '', homeScore: null, awayScore: null, isCancelled: false },
                        record: { label: '2100', wins: 4, losses: 2, ties: 0, gamesPlayed: 6, winPercentage: 66.7 },
                        standings: { enabled: true, label: 'Points table', rows: [{ team: 'Bears', rank: 1, record: '4-2', pf: 180, pa: 150 }], currentRow: { team: 'Bears', rank: 1, record: '4-2', pf: 180, pa: 150 } },
                        leaderboards: [{ id: 'pts', label: 'Points', leaders: [{ playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9', photoUrl: 'https://img.example.test/player.png', rank: 1, formattedValue: '88' }] }],
                        trackingSummaries: [{ playerId: 'player-1', playerName: 'Pat Star', photoUrl: 'https://img.example.test/player.png', items: [
                            { id: 'item-1', title: 'Bring ball', description: 'For warmups', isComplete: true },
                            { id: 'item-2', title: 'Upload waiver', description: '', isComplete: false }
                        ] }],
                        sponsors: [{ id: 'sponsor-1', name: 'Pizza Place', description: 'After the game', imageUrl: 'https://img.example.test/pizza.png', websiteUrl: 'https://pizza.example.test' }],
                        statTrackerConfigs: [],
                        canManageTeam: window.__managedTeam,
                        canManageAdmins: window.__managedTeam,
                        canUsePrivateCalendarSync: window.__canUsePrivateCalendarSync,
                        staffPermissions: null,
                        counts: { games: 8, practices: 3, completedGames: 6 }
                    };
                }

                export async function reactivateRosterPlayerForApp() {}
            `
        });
    });

    await page.route(/\/src\/lib\/scheduleService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export async function loadTeamUpcomingCount(teamId) {
                    if (window.__teamsScenario === 'card-counts' && teamId === 'team-1') return window.__cardUpcomingCount;
                    return teamId === 'team-staff' ? 0 : 1;
                }

                export function createStaffRsvpReminderPreviewLoader() {
                    return async () => ({
                        eligibleRecipients: [],
                        uncoveredPlayers: [],
                        emailRecipientCount: 0,
                        playerCount: 0
                    });
                }

                export async function loadParentSchedule() {
                    if (window.__teamsScenario === 'stale-team-detail') {
                        return {
                            children: [],
                            staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
                            events: [{
                                eventKey: 'team-1::game-schedule-only',
                                id: 'game-schedule-only',
                                teamId: 'team-1',
                                teamName: 'Bears',
                                title: 'Bears vs Tigers',
                                type: 'game',
                                date: new Date('2100-08-23T22:15:00Z'),
                                location: 'Main Gym',
                                opponent: 'Tigers',
                                childId: 'player-1',
                                childName: 'Pat Star',
                                isDbGame: false,
                                status: 'scheduled',
                                homeScore: null,
                                awayScore: null,
                                isCancelled: false,
                                assignments: [],
                                openAssignmentCount: 0
                            }],
                            isPartial: false
                        };
                    }
                    return {
                        children: [],
                        staffTeams: [{ teamId: 'team-1', teamName: 'Bears' }],
                        events: [{
                            eventKey: 'team-1::game-next',
                            id: 'game-next',
                            teamId: 'team-1',
                            teamName: 'Bears',
                            title: 'vs. Falcons',
                            type: 'game',
                            date: new Date('2100-06-01T18:00:00Z'),
                            location: 'Main Gym',
                            opponent: 'Falcons',
                            childId: 'player-1',
                            childName: 'Pat Star',
                            isDbGame: true,
                            status: 'scheduled',
                            homeScore: null,
                            awayScore: null,
                            isCancelled: false,
                            assignments: [],
                            openAssignmentCount: 0
                        }, {
                            eventKey: 'team-1::game-final',
                            id: 'game-final',
                            teamId: 'team-1',
                            teamName: 'Bears',
                            title: 'vs. Wolves',
                            type: 'game',
                            date: new Date('2026-05-01T18:00:00Z'),
                            location: 'Main Gym',
                            opponent: 'Wolves',
                            childId: 'player-1',
                            childName: 'Pat Star',
                            isDbGame: true,
                            status: 'completed',
                            homeScore: 42,
                            awayScore: 35,
                            isCancelled: false,
                            assignments: [],
                            openAssignmentCount: 0
                        }],
                        isPartial: false
                    };
                }

                export async function enableRsvpForImportedCalendarEvent() {
                    return 'calendar-materialized-event';
                }

                export async function sendStaffRsvpReminder() {
                    return { messageId: 'message-1', emailRecipientCount: 0 };
                }
            `
        });
    });
}

async function mockPublicTeamsBrowseModule(page, { slowSearch = false } = {}) {
    await page.addInitScript(({ shouldSlowSearch }) => {
        window.__publicTeamSearchCalls = [];
        window.__publicTeamStandingsCalls = [];
        window.__slowPublicTeamSearch = shouldSlowSearch;
    }, { shouldSlowSearch: slowSearch });

    await page.route(/\/src\/lib\/publicTeamsService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                const firstPage = [
                    {
                        teamId: 'search-atl-1',
                        teamName: 'Atlanta Fire',
                        photoUrl: '',
                        role: 'Public',
                        sport: 'Soccer',
                        location: 'Atlanta, GA',
                        players: [],
                        eventCount: 0,
                        upcomingEventCount: 0,
                        unreadCount: 0,
                        openActions: 0,
                        nextEvent: null,
                        appAccess: true,
                        webAccess: true,
                        isPublic: true,
                    }
                ];
                const secondPage = [
                    {
                        teamId: 'search-atl-2',
                        teamName: 'Atlanta United 2',
                        photoUrl: '',
                        role: 'Public',
                        sport: 'Soccer',
                        location: 'Atlanta, GA',
                        players: [],
                        eventCount: 0,
                        upcomingEventCount: 0,
                        unreadCount: 0,
                        openActions: 0,
                        nextEvent: null,
                        appAccess: true,
                        webAccess: true,
                        isPublic: true,
                    },
                    {
                        teamId: 'search-kc-1',
                        teamName: 'Kansas City Current',
                        photoUrl: '',
                        role: 'Public',
                        sport: 'Soccer',
                        location: 'Kansas City, MO',
                        players: [],
                        eventCount: 0,
                        upcomingEventCount: 0,
                        unreadCount: 0,
                        openActions: 0,
                        nextEvent: null,
                        appAccess: true,
                        webAccess: true,
                        isPublic: true,
                    }
                ];

                export function getCachedPublicTeamsPage() {
                    return null;
                }

                export async function getPublicTeamsPage({ searchText, cursor = null } = {}) {
                    window.__publicTeamSearchCalls.push({ searchText, cursor });
                    if (searchText === 'atlanta' && cursor === null && window.__slowPublicTeamSearch) {
                        await new Promise((resolve) => setTimeout(resolve, 1000));
                    }
                    if (searchText === 'atlanta' && cursor === null) {
                        return { teams: firstPage, nextCursor: 'search-page-2' };
                    }
                    if (searchText === 'atlanta' && cursor === 'search-page-2') {
                        return { teams: secondPage, nextCursor: null };
                    }
                    return { teams: [], nextCursor: null };
                }

                export async function hydratePublicTeamRosterCounts(teams) {
                    return teams;
                }

                export async function getPublicTeamDetail(teamId) {
                    return {
                        id: teamId,
                        name: teamId === 'search-atl-1' ? 'Atlanta Fire' : 'Public Team',
                        sport: 'Soccer',
                        description: 'Community soccer team.',
                        photoUrl: null,
                        bannerUrl: 'https://img.example.test/squad.jpg',
                        city: 'Atlanta',
                        state: 'GA',
                        zip: '30303',
                        location: 'Atlanta, GA'
                    };
                }

                export async function getPublicTeamStandings(teamId) {
                    window.__publicTeamStandingsCalls.push(teamId);
                    return null;
                }

                export async function getPublicTeamRecentResults() {
                    return [
                        {
                            id: 'result-1',
                            date: new Date('2026-08-06T18:00:00.000Z'),
                            opponent: 'North Atlanta Community Soccer Academy Owls',
                            teamScore: 4,
                            opponentScore: 1,
                            result: 'win'
                        }
                    ];
                }
            `
        });
    });
}

async function mockTeamCreationModule(page) {
    await page.addInitScript(() => {
        window.__createdTeams = [];
    });

    await page.route(/\/src\/lib\/teamCreationService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export function getCreateTeamSportOptions() {
                    return ['Basketball', 'Soccer', 'Baseball', 'Softball'];
                }

                export function getCreateTeamDiamondProfileOptions() {
                    return [];
                }

                export async function configureCreatedTeamDiamondForApp() {
                    return { configured: true };
                }

                export async function createTeamForApp(user, input) {
                    window.__createdTeams.push({
                        userId: user?.uid || '',
                        ownerEmail: user?.email || '',
                        input
                    });
                    return {
                        teamId: 'team-created',
                        defaultStatConfigCreated: true,
                        defaultStatConfigError: null
                    };
                }
            `
        });
    });
}

for (const width of [390, 1280]) {
    test(`distinguishes linked players from the roster at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 844 });
        const url = appUrl(baseURL, '/teams');
        await installVisualNetworkGuard(page, url);
        await mockTeamsModules(page, { scenario: 'coach-only', managedTeam: true, rosterPlayerCount: 6 });
        await page.goto(url);

        const heading = page.getByRole('heading', { name: '1 team ready', exact: true });
        const pill = page.locator('.teams-header span').filter({
            has: page.getByText('Linked players', { exact: true })
        }).filter({ has: page.getByText('0', { exact: true }) });
        const card = page.getByRole('link', { name: 'Open Bears' });
        await waitForTeamsRoute(page, heading);
        await expect(card.getByText('6 players', { exact: true })).toBeVisible();
        await expect(card).toHaveAccessibleDescription('6 players 1 upcoming');
        await expect(pill).toBeInViewport({ ratio: 1 });
        expect(await pill.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

        await card.click();
        await expect(page).toHaveURL(/#\/teams\/team-1$/);
        await waitForTeamDetailRoute(page, 'Bears');
        await page.evaluate(() => { window.__teamRosterPlayerCount += 1; });
        await page.goBack();
        await expect(page).toHaveURL(/#\/teams$/);
        await expect(card.getByText('7 players', { exact: true })).toBeVisible();
        await expect(card).toHaveAccessibleDescription('7 players 1 upcoming');
        await expect(pill).toBeVisible();
    });

    test(`rechecks card totals after returning to My Teams at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 844 });
        const url = appUrl(baseURL, '/teams');
        await installVisualNetworkGuard(page, url);
        await mockTeamsModules(page, { scenario: 'card-counts', managedTeam: true, rosterPlayerCount: 6 });
        await page.goto(url);
        const link = page.getByRole('link', { name: 'Open Bears' });
        await expect(link).toHaveAccessibleDescription('6 players 3 upcoming');
        await expect(page.getByRole('link', { name: 'Open Staff Wolves' })).toHaveAccessibleDescription('Players unavailable 0 upcoming');
        await link.focus();
        await page.keyboard.press('Enter');
        await waitForTeamDetailRoute(page, 'Bears');
        // Simulate independent successful data writes while the chooser is unmounted.
        await page.evaluate(() => { window.__teamRosterPlayerCount += 1; });
        await page.goBack();
        await expect(link).toHaveAccessibleDescription('7 players 3 upcoming');
        await link.click();
        await waitForTeamDetailRoute(page, 'Bears');
        await page.evaluate(() => { window.__cardUpcomingCount += 1; });
        await page.goBack();
        await expect(link).toHaveAccessibleDescription('7 players 4 upcoming');
    });
}

test.describe('mobile My Teams', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('@visual opens parent and staff teams with a compact team switcher', async ({ page, baseURL }) => {
        const url = appUrl(baseURL, '/teams?selectedTeamId=team-staff&from=home');
        await installVisualNetworkGuard(page, url);
        await mockTeamsModules(page);
        await page.goto(url, { waitUntil: 'domcontentloaded' });

        const teamsReadyHeading = page.getByRole('heading', { name: '3 teams ready' });
        await waitForTeamsRoute(page, teamsReadyHeading);
        await expect(teamsReadyHeading).toBeVisible();
        await expect(page.getByText('Choose a team', { exact: true })).toBeVisible();
        await expect(page.getByPlaceholder('Search teams or players')).toBeVisible();
        await expect(page.getByRole('link', { name: 'Open Staff Wolves' })).toHaveAccessibleDescription('Currently selected team 0 players 0 upcoming');
        await expectVisualSnapshot(page, 'my-teams-mobile.png', { fullPage: false, maxDiffPixels: 500 });
        await page.getByPlaceholder('Search teams or players').fill('Riley');
        await expect(page.getByRole('link', { name: 'Open Rockets' }).first()).toBeVisible();
        await expect(page.getByRole('link', { name: 'Open Staff Wolves' })).toHaveCount(0);
        await expect(page.getByRole('link', { name: 'Open Bears' })).toHaveCount(0);
        await page.getByPlaceholder('Search teams or players').fill('zzz');
        await expect(page.getByText('No teams match that search.')).toBeVisible();
        await page.getByPlaceholder('Search teams or players').fill('Staff Wolves');
        await expect(page.getByRole('link', { name: 'Open Staff Wolves' }).first()).toHaveAccessibleDescription('Currently selected team 0 players 0 upcoming');
        const staffLauncherRow = page.locator('article.team-launcher-row');
        await expect(staffLauncherRow.locator('a')).toHaveCount(1);
        await expect(staffLauncherRow.locator('a[href*="/messages/"], a[href*="/schedule"]')).toHaveCount(0);
        await expect(page.getByRole('link', { name: 'Chat', exact: true })).toHaveCount(0);
        await expect(page.getByText('No player is linked to this account for the team, but team chat is available.')).toHaveCount(0);
        await expect(page.getByText('Coach/admin tools')).toHaveCount(0);
        await expect(page.getByText('Team drills')).toHaveCount(0);

        await page.goto(appUrl(baseURL, '/teams?selectedTeamId=team-1&from=home'), { waitUntil: 'domcontentloaded' });
        await waitForTeamsRoute(page, teamsReadyHeading);
        await page.getByPlaceholder('Search teams or players').fill('');
        await expect(page.getByRole('link', { name: 'Open Bears' }).first()).toHaveAccessibleDescription('Currently selected team 2 players 1 upcoming');
        await expect(page.getByText('Pat Star, Sam Wing')).toBeVisible();
        await expect(page.getByText('Coach/admin tools')).toHaveCount(0);
        await expect(page.getByRole('link', { name: /Team drills/ })).toHaveCount(0);
        const bearsLauncherRow = page.locator('article.team-launcher-row').filter({ has: page.getByRole('link', { name: 'Open Bears' }) });
        await expect(bearsLauncherRow.locator('a')).toHaveCount(1);
        await expect(bearsLauncherRow.locator('a[href*="/messages/"], a[href*="/schedule"]')).toHaveCount(0);
        await expect(page.getByRole('link', { name: 'Chat', exact: true })).toHaveCount(0);
        await expect(page.getByText('12 unread').first()).toBeVisible();
        await page.getByRole('link', { name: 'Open Bears' }).first().click();
        await waitForTeamDetailRoute(page, 'Bears');
        await expect(page.getByText('Team tools')).toBeVisible();
        await expect(page.locator('a[href="#/schedule?teamId=team-1&view=packets"]')).toBeVisible();
        await expect(page.getByRole('link', { name: /Website team page/ })).toHaveAttribute('href', 'https://allplays.ai/team.html#teamId=team-1');
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });

    test('renders empty and error states with recovery links instead of spinners', async ({ page, baseURL }) => {
        await mockTeamsModules(page, { scenario: 'empty' });
        await page.goto(appUrl(baseURL, '/teams?scenario=empty'), { waitUntil: 'domcontentloaded' });

        const emptyHeading = page.getByRole('heading', { name: 'No teams linked yet' });
        await waitForTeamsRoute(page, emptyHeading, { requireSearchInput: false });
        const emptyState = page.locator('section').filter({ hasText: 'No teams available' });
        await expect(page.getByText('No teams available')).toBeVisible();
        await expect(page.getByRole('link', { name: 'Create team' })).toHaveAttribute('href', '#/teams/new');
        await expect(page.getByRole('link', { name: 'Accept invite' })).toHaveAttribute('href', '#/accept-invite');
        await emptyState.getByRole('link', { name: 'Browse teams' }).click();
        await expect(page).toHaveURL(/#\/teams\/browse$/);
        await expect.poll(() => page.evaluate(() => window.__openedPublicUrls)).toEqual([]);
        await expect(page.getByText(/^Loading teams$/)).toHaveCount(0);
    });

    test('creates a team from the native app flow', async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        await mockTeamsModules(page, { scenario: 'empty' });
        await mockTeamCreationModule(page);
        await page.goto(appUrl(baseURL, '/teams?scenario=empty'), { waitUntil: 'domcontentloaded' });

        await waitForTeamsRoute(page, page.getByRole('heading', { name: 'No teams linked yet' }), { requireSearchInput: false, pageErrors });
        await page.getByRole('link', { name: 'Create team' }).click();

        await expect(page).toHaveURL(/#\/teams\/new$/);
        await expect(page.getByRole('heading', { name: 'Create team' })).toBeVisible();
        await page.getByPlaceholder('Team name').fill('KC Current U12');
        await page.getByLabel('Sport').selectOption('Soccer');
        await page.getByPlaceholder('66210').fill('66210-1234');
        await page.getByLabel('Public team').uncheck();
        await page.getByRole('button', { name: 'Create team' }).click();

        await expect(page).toHaveURL(/#\/teams\/team-created$/);
        await expect.poll(() => page.evaluate(() => window.__createdTeams.at(-1))).toEqual({
            userId: 'user-1',
            ownerEmail: 'parent@example.com',
            input: {
                name: 'KC Current U12',
                sport: 'Soccer',
                zip: '66210-1234',
                isPublic: false
            }
        });
    });

    test('browse teams paginates searched results on mobile without clearing the query', async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => {
            if (!error.message.startsWith('Installations: Create Installation request failed')) {
                pageErrors.push(error.message);
            }
        });
        await mockTeamsModules(page, { scenario: 'empty' });
        await mockPublicTeamsBrowseModule(page, { slowSearch: true });
        await page.route('https://img.example.test/squad.jpg', route => route.fulfill({ path: 'img/ai-soccer.jpg' }));
        await page.goto(appUrl(baseURL, '/teams/browse'), { waitUntil: 'domcontentloaded' });

        expect(pageErrors).toEqual([]);
        await expect(page.getByRole('heading', { name: 'Discover Public Teams' })).toBeVisible();
        const searchInput = page.getByPlaceholder('Search by team, city, state, or zip');
        await searchInput.fill('atlanta');
        await page.getByRole('button', { name: 'Search public teams' }).click();

        await expect(page.getByText('Searching public teams for "atlanta".')).toBeVisible();
        await expect(page.getByText('Browsing teams across all regions.')).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        await expect(page.getByText('Atlanta Fire', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Load more teams' })).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__publicTeamSearchCalls.at(-1))).toEqual({ searchText: 'atlanta', cursor: null });

        await page.getByRole('button', { name: 'Load more teams' }).click();

        await expect(page.getByText('Atlanta United 2', { exact: true })).toBeVisible();
        await expect(page.getByText('Kansas City Current', { exact: true })).toBeVisible();
        await expect(searchInput).toHaveValue('atlanta');
        await expect(page.getByRole('heading', { level: 3 })).toHaveCount(2);
        await expect(page.getByRole('button', { name: 'Load more teams' })).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => window.__publicTeamSearchCalls.at(-1))).toEqual({ searchText: 'atlanta', cursor: 'search-page-2' });
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        await expect(page).toHaveURL(/#\/teams\/browse$/);

        const atlantaFireLink = page.getByRole('link', { name: 'View Atlanta Fire public team' });
        await expect(atlantaFireLink).toHaveAttribute('href', '#/teams/search-atl-1/public');
        await expect.poll(async () => atlantaFireLink.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        await atlantaFireLink.click();

        await expect(async () => {
            expect(pageErrors).toEqual([]);
            await expect(page.getByRole('heading', { name: 'Atlanta Fire' })).toBeVisible({ timeout: 500 });
        }).toPass({ timeout: 5000 });
        await expect.poll(() => page.evaluate(() => window.__publicTeamStandingsCalls)).toEqual(['search-atl-1']);
        await expect(page.getByAltText('Atlanta Fire team banner')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Standings', exact: true })).toBeVisible();
        await expect(page.getByText('Standings are currently unavailable', { exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Recent results' })).toBeVisible();
        const recentResult = page.getByTestId('public-recent-result');
        await expect(recentResult).toContainText('North Atlanta Community Soccer Academy Owls');
        await expect(recentResult).toContainText('4');
        await expect(recentResult).toContainText('1');
        await expect(recentResult).toContainText('Win');
        await expect.poll(async () => recentResult.evaluate((node) => {
            const bounds = node.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= window.innerWidth + 1;
        })).toBe(true);
        await expect(page.getByRole('link', { name: 'Back to team search' })).toHaveAttribute('href', '#/teams/browse');
        await expect(page.getByRole('link', { name: 'Enter a join code' })).toHaveAttribute('href', '#/accept-invite');
        await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });

    test('shows load failures without trapping the user in loading state', async ({ page, baseURL }) => {
        await mockTeamsModules(page, { scenario: 'error' });
        await page.goto(appUrl(baseURL, '/teams?scenario=error'), { waitUntil: 'domcontentloaded' });

        await waitForTeamsRoute(page, page.getByText('Teams could not load'), { requireSearchInput: false });
        await expect(page.getByText('Teams could not load')).toBeVisible();
        await expect(page.getByText('Try loading teams again to restore your team dashboard.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Retry team load' })).toBeVisible();
        await expect(page.getByText(/^Loading teams$/)).toHaveCount(0);
        await expect(page.getByText('No teams available')).toHaveCount(0);
    });

    test('reopens the roster without a loading flash and skips the calendar in settings', async ({ page, baseURL }) => {
        await mockTeamsModules(page, { managedTeam: true });
        await page.goto(appUrl(baseURL, '/teams/team-1?tab=roster'), { waitUntil: 'domcontentloaded' });
        const rows = page.getByTestId('roster-player-row');
        await expect(rows).toHaveCount(2, { timeout: 15000 });

        await page.evaluate(() => { location.hash = '/teams/team-1/edit'; });
        await expect(page.getByRole('heading', { name: 'Edit team' })).toBeVisible();
        expect.soft(await page.evaluate(() => window.__teamBootstrapOptions?.includeOverviewSchedule)).toBe(false);

        await page.evaluate(() => {
            window.__teamRosterPlayerCount = 3;
            window.__rosterFlash = false;
            const observer = new MutationObserver(() => {
                if (document.querySelector('[aria-label="Loading roster"]')) window.__rosterFlash = true;
            });
            observer.observe(document.body, { childList: true, subtree: true });
            location.hash = '/teams/team-1?tab=roster';
        });
        await expect(rows).toHaveCount(3);
        expect(await page.evaluate(() => window.__rosterFlash)).toBe(false);
    });

    test('opens and cancels roster deactivation without a native prompt', async ({ page, baseURL }) => {
        await mockTeamsModules(page, { managedTeam: true });
        await page.goto(appUrl(baseURL, '/teams/team-1?tab=roster'), { waitUntil: 'domcontentloaded' });
        const row = page.getByTestId('roster-player-row').filter({ hasText: 'Pat Star' });
        const deactivate = row.getByRole('button', { name: 'Deactivate', exact: true });
        await deactivate.click();
        const dialog = page.getByRole('dialog', { name: 'Deactivate Pat Star?' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText(/Linked parents may lose access/)).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(deactivate).toBeVisible();
    });

    for (const input of ['touch', 'mouse']) {
        test(`keeps the roster open after rapid repeat confirmation (${input})`, async ({ page, baseURL }) => {
            await mockTeamsModules(page, { managedTeam: true, rosterPlayerCount: 12 });
            await page.goto(appUrl(baseURL, '/teams/team-1?tab=roster'), { waitUntil: 'domcontentloaded' });
            const row = page.getByTestId('roster-player-row').filter({ hasText: 'Pat Star' });
            await row.getByRole('button', { name: 'Deactivate', exact: true }).click();

            const dialog = page.getByRole('dialog', { name: 'Deactivate Pat Star?' });
            const confirm = dialog.getByRole('button', { name: 'Deactivate' });
            await expect(confirm).toBeVisible();
            const box = await confirm.boundingBox();
            const x = box.x + box.width / 2;
            const y = box.y + box.height / 2;
            // Align the second row's non-button padding beneath the confirm button.
            const underlyingRow = page.getByTestId('roster-player-row').filter({ hasText: 'Sam Wing' });
            await underlyingRow.evaluate((element, targetY) => {
                window.scrollBy(0, element.getBoundingClientRect().top + 6 - targetY);
            }, y);
            const rowBox = await underlyingRow.boundingBox();
            expect(x).toBeGreaterThan(rowBox.x);
            expect(x).toBeLessThan(rowBox.x + rowBox.width);
            expect(y - rowBox.y).toBeGreaterThan(0);
            expect(y - rowBox.y).toBeLessThan(12);

            if (input === 'touch') {
                await page.touchscreen.tap(x, y);
                expect(await confirm.isVisible()).toBe(true);
                // Leave time for a fast response before the second physical tap.
                await page.waitForTimeout(100);
                await page.touchscreen.tap(x, y);
            } else {
                await page.mouse.dblclick(x, y, { delay: 40 });
            }

            await expect(dialog).toHaveCount(0);
            await expect(page.getByText('Pat Star deactivated.')).toBeVisible();
            await expect(page).toHaveURL(/#\/teams\/team-1\?tab=roster$/);
            expect(await page.evaluate(() => window.__rosterDeactivations)).toEqual([
                { teamId: 'team-1', playerId: 'player-1' }
            ]);
        });
    }

    test('keeps team detail tabs reachable while managing a long mobile roster', async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        await mockTeamsModules(page, { managedTeam: true, rosterPlayerCount: 12 });
        await page.goto(appUrl(baseURL, '/teams/team-1?tab=roster'), { waitUntil: 'domcontentloaded' });

        await waitForTeamDetailRoute(page, 'Bears', { pageErrors });
        expect(pageErrors).toEqual([]);
        // #5318 restores overview rows as a fallback when schedule sources lag.
        expect(await page.evaluate(() => ({
            enabled: window.__teamBootstrapOptions?.includeOverviewSchedule !== false,
            deferred: typeof window.__teamBootstrapOptions?.onOverviewReady === 'function'
        }))).toEqual({ enabled: true, deferred: true });
        const tabNav = page.getByTestId('team-detail-tab-nav');
        await expect(tabNav).toBeVisible();
        await expect(page.getByText('Add player').first()).toBeVisible();
        await expect(page.getByTestId('roster-player-row')).toHaveCount(12);
        await expect(page.getByLabel(/^Recipient email for /)).toHaveCount(0);
        const rosterRows = page.getByTestId('roster-player-row');
        const manageInviteButtons = page.getByRole('button', { name: 'Manage invite' });
        await expect(manageInviteButtons).toHaveCount(12);
        const firstManageInvite = rosterRows.nth(0).getByRole('button', { name: 'Manage invite' });
        await expect.poll(async () => firstManageInvite.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        await firstManageInvite.click();
        await expect(page.getByLabel('Recipient email for Pat Star')).toBeVisible();
        await rosterRows.nth(1).getByRole('button', { name: 'Manage invite' }).click();
        await expect(page.getByLabel('Recipient email for Pat Star')).toHaveCount(0);
        await expect(page.getByLabel('Recipient email for Sam Wing')).toBeVisible();
        await expect(page.getByTestId('parent-invite-editor')).toHaveCount(1);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        await rosterRows.nth(1).getByRole('button', { name: 'Close invite' }).click();
        await expect(page.getByTestId('parent-invite-editor')).toHaveCount(0);
        await expect(tabNav.getByRole('button', { name: /Roster/ })).toHaveAttribute('aria-pressed', 'true');
        expect(await tabNav.evaluate((node) => window.getComputedStyle(node).position)).toBe('sticky');

        await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
        await expect(tabNav).toBeVisible();

        const shellHeader = page.locator('.app-page > header');
        const bottomNav = page.getByRole('navigation', { name: 'Primary navigation' });
        await expect.poll(async () => {
            const headerBox = await shellHeader.boundingBox();
            const tabsBox = await tabNav.boundingBox();
            const bottomBox = await bottomNav.boundingBox();
            if (!headerBox || !tabsBox || !bottomBox) return false;
            return tabsBox.y >= headerBox.y + headerBox.height - 1
                && tabsBox.y + tabsBox.height <= bottomBox.y + 1;
        }).toBe(true);

        await tabNav.getByRole('button', { name: /More/ }).click();
        await expect(page).toHaveURL(/#\/teams\/team-1\?tab=more$/);
        const statConfigs = page.getByText('Stat tracker configs', { exact: true });
        await expect(statConfigs).toBeAttached();
        await statConfigs.evaluate((node) => node.scrollIntoView({ block: 'center' }));
        await expect(statConfigs).toBeVisible();
        await expect(tabNav).toBeVisible();

        await tabNav.getByRole('button', { name: /Overview/ }).click();
        await expect(page).toHaveURL(/#\/teams\/team-1$/);
        await expect(tabNav.getByRole('button', { name: /Overview/ })).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByText('Parent actions')).toBeAttached();
    });

    test('shrinks the page after switching from a long roster to a shorter team tab', async ({ page, baseURL }) => {
        await mockTeamsModules(page, { rosterPlayerCount: 12 });
        await page.goto(appUrl(baseURL, '/teams/team-1?tab=roster'), { waitUntil: 'domcontentloaded' });

        await waitForTeamDetailRoute(page, 'Bears');
        const tabNav = page.getByTestId('team-detail-tab-nav');
        await expect(page.getByText('Roster Player 12')).toBeVisible();
        const rosterHeights = await page.evaluate(() => ({
            documentHeight: document.documentElement.scrollHeight,
            bodyHeight: document.body.scrollHeight,
            rootHeight: document.querySelector('#root')?.scrollHeight || 0
        }));
        await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));

        await tabNav.getByRole('button', { name: /Insights/ }).click();
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
        await expect(page).toHaveURL(/#\/teams\/team-1\?tab=insights$/);
        await expect(page.getByText('Player checklist')).toBeVisible();

        const shorterTabMetrics = await page.evaluate(() => ({
            documentHeight: document.documentElement.scrollHeight,
            bodyHeight: document.body.scrollHeight,
            rootHeight: document.querySelector('#root')?.scrollHeight || 0,
            teamPageBottom: Math.ceil((document.querySelector('.team-detail-page')?.getBoundingClientRect().bottom || 0) + window.scrollY)
        }));
        expect(shorterTabMetrics.documentHeight).toBeLessThan(rosterHeights.documentHeight);
        expect(shorterTabMetrics.bodyHeight).toBeLessThan(rosterHeights.bodyHeight);
        expect(shorterTabMetrics.rootHeight).toBeLessThan(rosterHeights.rootHeight);
        expect(shorterTabMetrics.documentHeight - shorterTabMetrics.teamPageBottom).toBeLessThanOrEqual(200);
    });

    test('team detail tabs expose parent-facing team page features', async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => {
            if (!error.message.startsWith('Installations: Create Installation request failed')) {
                pageErrors.push(error.message);
            }
        });
        await mockTeamsModules(page, { scenario: 'banner' });
        await page.route('https://img.example.test/squad.jpg', route => route.fulfill({ path: 'img/ai-soccer.jpg' }));
        await page.route('https://img.example.test/bears.png', route => route.fulfill({ path: 'img/logo_small.png' }));
        await page.goto(appUrl(baseURL, '/teams/team-1'), { waitUntil: 'domcontentloaded' });

        await waitForTeamDetailRoute(page, 'Bears', { pageErrors });
        await expect(page.getByAltText('Bears team banner')).toHaveCSS('object-fit', 'contain');
        await expect(page.getByAltText('Bears logo')).toBeVisible();
        await expect(page.getByText('4-2').first()).toBeVisible();
        await expect(page.getByText('Parent actions')).toBeVisible();
        await expect(page.locator('a[href="#/schedule?teamId=team-1&filter=availability"]')).toBeVisible();
        await page.getByRole('button', { name: 'Open website team page' }).click();
        await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://allplays.ai/team.html#teamId=team-1');

        await page.getByRole('button', { name: /Schedule/ }).click();
        await expect(page.getByText('vs. Falcons')).toBeVisible();
        await expect(page.getByText('vs. Wolves')).toBeVisible();
        await expect(page.getByText('42-35')).toBeVisible();
        await expect(page.locator('a[href="#/schedule/team-1/game-next"]')).toBeVisible();

        await page.getByRole('button', { name: /Roster/ }).click();
        await expect(page.getByText('#9 Pat Star')).toBeVisible();
        await expect(page.getByText('Yours')).toBeVisible();
        await expect(page.locator('a[href="#/players/team-1/player-1"]')).toBeVisible();

        await page.getByRole('button', { name: /Insights/ }).click();
        await expect(page.getByText('Bring ball')).toBeVisible();
        await expect(page.getByText('Upload waiver')).toBeVisible();
        await expect(page.getByText('Done')).toBeVisible();
        await expect(page.getByText('Open')).toBeVisible();
        await expect(page.getByText('Points')).toBeVisible();
        await expect(page.getByText('88')).toBeVisible();

        await page.getByTestId('team-detail-tab-nav').getByRole('button', { name: /More/ }).click();
        await expect(async () => {
            expect(pageErrors).toEqual([]);
            await expect(page.getByText('Private calendar sync')).toBeVisible({ timeout: 3000 });
        }).toPass({ timeout: 10000 });
        await page.getByRole('button', { name: 'Copy Link' }).click();
        await expect(page.getByText('Private calendar link copied.')).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__privateCalendarTeamIds)).toEqual(['team-1']);
        await expect.poll(() => page.evaluate(() => window.__copiedPublicTexts.at(-1))).toBe(
            'https://us-central1-game-flow-c6311.cloudfunctions.net/teamCalendarFeed?teamId=team-1&token=stored-token'
        );
        await expect(page.getByText('Fan Feed', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Copy or Share Fan Feed' }).click();
        await expect(page.getByText('Fan feed share sheet opened.')).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__sharedPublicUrls.at(-1))).toBe(
            'https://us-central1-game-flow-c6311.cloudfunctions.net/publicTeamGamesIcs?teamId=team-1'
        );
        await expect(page.getByText('Website team page')).toBeVisible();
        await expect(page.getByText('Media albums')).toBeVisible();
        await expect(page.getByText('Watch stream')).toBeVisible();
        await expect(page.getByText('Tournament bracket')).toBeVisible();
        await expect(page.getByText('Open official bracket.')).toBeVisible();
        await expect(page.getByText('League page')).toBeVisible();
        await expect(page.getByText('Sports Connect', { exact: true })).toBeVisible();
        await expect(page.getByText('Pizza Place')).toBeVisible();
        await page.getByRole('link', { name: /Watch stream/ }).click();
        await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://youtube.example.test/watch');
        await page.getByRole('link', { name: /Tournament bracket/ }).click();
        await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://bracket.example.test/official');
        await page.getByRole('link', { name: /Pizza Place/ }).click();
        await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://pizza.example.test');
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        expect(pageErrors).toEqual([]);
    });

    test('keeps private calendar sync hidden for an authenticated but ineligible viewer', async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => {
            if (!error.message.startsWith('Installations: Create Installation request failed')) {
                pageErrors.push(error.message);
            }
        });
        await mockTeamsModules(page, { privateCalendarEligible: false });
        await page.goto(appUrl(baseURL, '/teams/team-1'), { waitUntil: 'domcontentloaded' });

        await waitForTeamDetailRoute(page, 'Bears', { pageErrors });
        await page.getByTestId('team-detail-tab-nav').getByRole('button', { name: /More/ }).click();
        expect(pageErrors).toEqual([]);
        await expect(page.getByText('Private calendar sync')).toHaveCount(0);
        await expect(page.getByText('Fan Feed', { exact: true })).toBeVisible();
        await expect(page.getByText('Website team page')).toBeVisible();
        expect(await page.evaluate(() => window.__privateCalendarTeamIds)).toEqual([]);
    });

    test('keeps a complete schedule event on the team overview across tab changes when the bootstrap is stale', async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => {
            if (!error.message.startsWith('Installations: Create Installation request failed')) {
                pageErrors.push(error.message);
            }
        });
        await mockTeamsModules(page, { scenario: 'stale-team-detail' });
        await page.goto(appUrl(baseURL, '/teams/team-1?scenario=stale-team-detail'), { waitUntil: 'domcontentloaded' });

        expect(pageErrors).toEqual([]);
        await waitForTeamDetailRoute(page, 'Bears');
        const tabNav = page.getByTestId('team-detail-tab-nav');
        await expect(tabNav.getByRole('button', { name: /Overview/ })).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('link', { name: /Next event/ })).toContainText('Bears vs Tigers');
        await expect(page.getByRole('link', { name: /Next event/ })).toContainText('Main Gym');
        await expect(page.getByText('Schedule is clear for now')).toHaveCount(0);

        await tabNav.getByRole('button', { name: /Schedule/ }).click();
        await expect(page.getByText('Bears vs Tigers', { exact: true })).toBeVisible();
        await expect(page.getByText('No team events found.')).toHaveCount(0);

        await tabNav.getByRole('button', { name: /Overview/ }).click();
        await expect(page.getByRole('link', { name: /Next event/ })).toContainText('Bears vs Tigers');
        await expect(page.getByRole('link', { name: /Next event/ })).toContainText('Main Gym');
        await expect(page.getByText('Schedule is clear for now')).toHaveCount(0);
        expect(pageErrors).toEqual([]);
    });

    test('team detail tab routes preserve back navigation inside the team page', async ({ page, baseURL }) => {
        await mockTeamsModules(page);
        await page.goto(appUrl(baseURL, '/teams'), { waitUntil: 'domcontentloaded' });

        const teamsReadyHeading = page.getByRole('heading', { name: '3 teams ready' });
        await waitForTeamsRoute(page, teamsReadyHeading);
        await page.getByRole('link', { name: 'Open Bears' }).click();

        await waitForTeamDetailRoute(page, 'Bears');
        await page.getByRole('button', { name: /Roster/ }).click();
        await expect(page).toHaveURL(/#\/teams\/team-1\?tab=roster$/);
        await expect(page.getByRole('button', { name: /Roster/ })).toHaveAttribute('aria-pressed', 'true');

        await page.goBack();
        await waitForTeamDetailRoute(page, 'Bears');
        await expect(page).toHaveURL(/#\/teams\/team-1$/);
        await expect(page.getByRole('button', { name: /Overview/ })).toHaveAttribute('aria-pressed', 'true');

        await page.goBack();
        await waitForTeamsRoute(page, teamsReadyHeading);
        await expect(page).toHaveURL(/#\/teams$/);
    });

    test('team detail empty tabs are useful and navigable', async ({ page, baseURL }) => {
        await mockTeamsModules(page);
        await page.goto(appUrl(baseURL, '/teams/team-empty'), { waitUntil: 'domcontentloaded' });

        await waitForTeamDetailRoute(page, /Empty Team/i);
        await expect(page.getByText('No completed games yet')).toBeVisible();
        await expect(page.getByText('Schedule is clear for now')).toBeVisible();

        await page.getByRole('button', { name: /Schedule/ }).click();
        await expect(page.getByText('No team events found.')).toBeVisible();
        await page.getByRole('button', { name: /Roster/ }).click();
        await expect(page.getByText('No players have been added yet.')).toBeVisible();
        await page.getByRole('button', { name: /Insights/ }).click();
        await expect(page.getByText('No parent-visible tracking items for your players yet.')).toBeVisible();
        await expect(page.getByText('Leaderboards appear after public stat configs and completed tracked games exist.')).toBeVisible();
        await page.getByTestId('team-detail-tab-nav').getByRole('button', { name: /More/ }).click();
        await expect(page.getByText('Team links')).toBeVisible();
        await expect(page.getByText('Tournament bracket')).toHaveCount(0);
        await expect(page.getByText('Loading team')).toHaveCount(0);
    });
});

test.describe('desktop My Teams', () => {
    test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false });

    test('keeps the browser My Teams workspace dense as a team switcher', async ({ page, baseURL }) => {
        await mockTeamsModules(page);
        await page.goto(appUrl(baseURL, '/teams?selectedTeamId=team-1'), { waitUntil: 'domcontentloaded' });

        const readyHeading = page.getByRole('heading', { name: /\d+ teams? ready|\d+ Teams?/i });
        await waitForTeamsRoute(page, readyHeading);
        await expect(page.getByText('Choose a team to open its page and tools.')).toBeVisible();
        await expect(page.getByPlaceholder('Search teams or players')).toBeVisible();
        await expect(page.getByText('Team navigation')).toHaveCount(0);
        const launcherRows = page.locator('.teams-team-rail article.team-launcher-row');
        await expect(launcherRows).toHaveCount(3);
        await expect(launcherRows.locator('a')).toHaveCount(3);
        await expect(launcherRows.locator('a[href*="/messages/"], a[href*="/schedule"]')).toHaveCount(0);
        await expect(page.locator('.teams-header')).toBeVisible();
        await expect.poll(async () => {
            const box = await page.locator('.teams-header').boundingBox();
            return Math.round(box?.height || 0);
        }).toBeLessThan(155);
        await page.getByPlaceholder('Search teams or players').fill('Rockets');
        await expect(page.getByRole('link', { name: 'Open Rockets' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Open Bears' })).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });

    test('keeps the team detail tab navigation static on desktop', async ({ page, baseURL }) => {
        await mockTeamsModules(page, { managedTeam: true });
        await page.goto(appUrl(baseURL, '/teams/team-1?tab=roster'), { waitUntil: 'domcontentloaded' });

        await waitForTeamDetailRoute(page, 'Bears');
        const tabNav = page.getByTestId('team-detail-tab-nav');
        await expect(tabNav).toBeVisible();
        await expect(tabNav).toHaveCount(1);
        expect(await tabNav.evaluate((node) => window.getComputedStyle(node).position)).toBe('static');
        await expect(tabNav.getByRole('button', { name: /Roster/ })).toHaveAttribute('aria-pressed', 'true');

        const rosterImportLink = page.getByRole('link', { name: 'Start roster import' });
        await expect(page.getByText('Bulk roster import')).toBeVisible();
        await expect(rosterImportLink).toBeVisible();
        const launchUrl = new URL(await rosterImportLink.getAttribute('href'), page.url());
        const launchParams = new URLSearchParams(launchUrl.hash.split('?')[1]);
        expect(launchParams.get('newChat')).toBe('1');
        expect(launchParams.get('intent')).toBe('roster-import');
        expect(launchParams.get('teamId')).toBe('team-1');
        expect(launchParams.get('teamName')).toBe('Bears');
        expect(launchParams.get('prompt')).toContain('Import or update the Bears roster');
    });
});
