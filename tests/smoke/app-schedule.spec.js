import { expect, test } from '@playwright/test';
import { expectVisualSnapshot, installVisualNetworkGuard } from './helpers/visual-regression.js';

test.skip(
    process.env.SMOKE_SUITE === 'production',
    'Module-mocked app specs need the Vite dev server; production runs cover the deployed bundle via app-production-bootstrap.spec.js'
);

const appBaseUrl = process.env.SMOKE_APP_BASE_URL || '';
test.skip(!appBaseUrl, 'SMOKE_APP_BASE_URL is required for React app smoke tests');

function appUrl(baseURL, hashPath) {
    const url = new URL('/', appBaseUrl || baseURL);
    url.hash = hashPath;
    return url.toString();
}

function captureUnexpectedPageErrors(page) {
    const pageErrors = [];
    page.on('pageerror', (error) => {
        if (/Installations:.*API key not valid/i.test(error.message)) return;
        pageErrors.push(error.message);
    });
    return pageErrors;
}

async function waitForScheduleRoute(page, readyLocator) {
    await expect(async () => {
        await expect(page.getByText('Loading ALL PLAYS')).toBeHidden({ timeout: 1000 });
        await expect(readyLocator).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30000 });
}

function mobileScheduleHeader(page) {
    return page.locator('.schedule-header').first();
}

function mobileScheduleFilter(page) {
    return page.locator('.schedule-mobile-controls').getByLabel('Schedule filter', { exact: true });
}

function mobilePlayerFilter(page) {
    return page.locator('.schedule-mobile-controls').getByLabel('Player filter', { exact: true });
}

async function mockScheduleModules(page, options = {}) {
    const gameDate = options.gameDate || '2030-05-28T18:00:00Z';
    const practiceDate = options.practiceDate || '2030-05-29T19:00:00Z';
    const practiceSeries = options.practiceSeries || null;
    const authRoles = options.isAdmin ? ['parent', 'admin'] : options.isCoach ? ['parent', 'coach'] : ['parent'];
    const scheduleLoadError = options.scheduleLoadError || '';
    const rideshareLoadError = options.rideshareLoadError || '';
    const assignmentClaimError = options.assignmentClaimError || '';
    const staffManageable = options.staffManageable === true;
    const gameStatus = options.gameStatus || 'scheduled';
    const gameLiveStatus = options.gameLiveStatus || null;
    const gameHomeScore = options.gameHomeScore ?? null;
    const gameAwayScore = options.gameAwayScore ?? null;
    const gameCompetitionType = options.gameCompetitionType || 'league';
    const gameTournament = options.gameTournament || null;
    const gameMyRsvp = options.gameMyRsvp || 'not_responded';
    const gameMyRsvpNote = options.gameMyRsvpNote || '';
    const gameTrackingEngine = options.gameTrackingEngine || null;
    const gameIsHome = Object.prototype.hasOwnProperty.call(options, 'gameIsHome') ? options.gameIsHome : true;
    const gameStatTrackerConfigId = Object.prototype.hasOwnProperty.call(options, 'gameStatTrackerConfigId')
        ? options.gameStatTrackerConfigId
        : 'tracker-config-1';
    const coachesOnlyGameNoteText = options.coachesOnlyGameNoteText || '';
    const extraUpcomingEvents = Array.from({ length: options.extraUpcomingEvents || 0 }, (_, index) => {
        const day = String(index + 1).padStart(2, '0');
        return `baseEvent({ eventKey: 'bulk-upcoming-${index}', id: 'bulk-upcoming-${index}', childId: 'player-1', childName: 'Pat', date: new Date('2030-06-${day}T18:00:00Z'), opponent: 'Team ${index + 1}', location: 'Field ${index + 1}' })`;
    }).join(',\n                            ');
    const extraPastEvents = Array.from({ length: options.extraPastEvents || 0 }, (_, index) => {
        const day = String(index + 1).padStart(2, '0');
        return `baseEvent({ eventKey: 'bulk-past-${index}', id: 'bulk-past-${index}', childId: 'player-1', childName: 'Pat', date: new Date('2026-01-${day}T18:00:00Z'), opponent: 'Past ${index + 1}', location: 'Old Field ${index + 1}' })`;
    }).join(',\n                            ');

    await page.addInitScript(({ blockPopup }) => {
        window.localStorage.clear();
        window.sessionStorage.clear();
        window.__ALLPLAYS_CONFIG__ = {
            firebase: {
                apiKey: 'preview-smoke-key',
                authDomain: 'allplays-preview-smoke.firebaseapp.com',
                projectId: 'allplays-preview-smoke',
                messagingSenderId: '123456789',
                appId: '1:123456789:web:previewsmoke'
            },
            appCheck: { enabled: false },
            performanceMonitoringEnabled: false,
            telemetryEnabled: false
        };
        const RealDate = Date;
        const fixedNow = new RealDate('2026-05-20T12:00:00Z').getTime();
        class FixedDate extends RealDate {
            constructor(...args) {
                if (args.length === 0) {
                    super(fixedNow);
                } else {
                    super(...args);
                }
            }
            static now() {
                return fixedNow;
            }
            static parse(value) {
                return RealDate.parse(value);
            }
            static UTC(...args) {
                return RealDate.UTC(...args);
            }
        }
        window.Date = FixedDate;
        window.__scheduleCalls = {
            loads: 0,
            rsvps: [],
            rideshare: [],
            assignments: [],
            packets: [],
            chatSubscriptions: [],
            coachesOnlyGameNotesModuleLoads: 0,
            coachesOnlyGameNotes: []
        };
        window.__trackerCalls = {
            recordEvents: [],
            undoEvents: []
        };
        window.__sharedPayloads = [];
        window.__copiedAgenda = '';
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: async (text) => {
                    window.__copiedAgenda = text;
                }
            }
        });
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async (payload) => {
                window.__sharedPayloads.push(payload);
            }
        });
        if (blockPopup) {
            const open = window.open.bind(window);
            window.open = (...args) => args[0] === 'about:blank' ? null : open(...args);
        }
    }, { blockPopup: options.blockPopup === true });

    // The schedule fixture supplies its own signed-in user rather than Firebase Auth.
    await page.route(/\/src\/lib\/authService\.ts(\?.*)?$/, async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.has('schedule-smoke-original')) return route.fallback();
        url.searchParams.set('schedule-smoke-original', '1');
        await route.fulfill({
            contentType: 'application/javascript',
            body: `
                export * from ${JSON.stringify(url.pathname + url.search)};
                export function capturePacketSession(uid) {
                    if (uid !== 'user-1') throw new Error('Unexpected fixture account');
                    return { uid };
                }
                export function assertPacketSession(session) {
                    if (session.uid !== 'user-1') throw new Error('Unexpected fixture account');
                }
            `
        });
    });

    await page.route(/\/src\/lib\/useAuth\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                import { setLivePlaysAppUid } from '/src/lib/livePlaysScope.ts';
                if (${JSON.stringify(options.livePlaysPreview === true)}) setLivePlaysAppUid('user-1');
                const user = {
                    uid: 'user-1',
                    email: 'parent@example.com',
                    displayName: 'Pat Parent',
                    roles: ${JSON.stringify(authRoles)},
                    parentOf: [
                        { teamId: 'team-1', playerId: 'player-1', playerName: 'Pat', teamName: 'Bears' },
                        { teamId: 'team-1', playerId: 'player-2', playerName: 'Sam', teamName: 'Bears' }
                    ]
                };

                export function useAuth() {
                    return {
                        user,
                        profile: { parentOf: user.parentOf },
                        loading: false,
                        error: null,
                        roles: user.roles,
                        isParent: true,
                        isCoach: ${JSON.stringify(options.isCoach === true)},
                        isAdmin: ${JSON.stringify(options.isAdmin === true)},
                        isPlatformAdmin: ${JSON.stringify(options.isPlatformAdmin === true)},
                        refresh: async () => {},
                        signOut: async () => {}
                    };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/coachesOnlyGameNotesService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                window.__scheduleCalls.coachesOnlyGameNotesModuleLoads += 1;
                let noteText = ${JSON.stringify(coachesOnlyGameNoteText)};

                export const COACHES_ONLY_GAME_NOTE_MAX_LENGTH = 5000;
                export function isCoachesOnlyGameNoteSaveUncertainError(error) {
                    return error?.mayHaveSaved === true;
                }

                export async function loadCoachesOnlyGameNoteForApp({ teamId, gameId, userId, sharedGamePath = '' }) {
                    window.__scheduleCalls.coachesOnlyGameNotes.push({ action: 'load', teamId, gameId, userId, sharedGamePath });
                    return {
                        exists: noteText.length > 0,
                        text: noteText,
                        updatedAt: null,
                        updatedBy: noteText.length > 0 ? 'manager-1' : null
                    };
                }

                export async function saveCoachesOnlyGameNoteForApp({ teamId, gameId, userId, text, sharedGamePath = '' }) {
                    window.__scheduleCalls.coachesOnlyGameNotes.push({ action: 'save', teamId, gameId, userId, text, sharedGamePath });
                    noteText = text;
                    return { text, updatedBy: userId };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/scheduleService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                function baseEvent(overrides) {
                    const linkedOpponent = ${JSON.stringify(options.linkedOpponent === true)};
                    return {
                        eventKey: overrides.eventKey,
                        id: overrides.id,
                        teamId: 'team-1',
                        teamName: 'Bears',
                        gamePlan: ${JSON.stringify(options.gamePlan || null)},
                        type: overrides.type || 'game',
                        date: overrides.date,
                        endDate: overrides.endDate || new Date(overrides.date.getTime() + 60 * 60 * 1000),
                        location: overrides.location || ${JSON.stringify(options.gameLocation || 'Main Gym')},
                        locationDetail: overrides.locationDetail || null,
                        opponent: overrides.opponent || 'Falcons',
                        opponentTeamId: overrides.opponentTeamId ?? (linkedOpponent ? 'opp-team-1' : null),
                        opponentTeamName: overrides.opponentTeamName || (linkedOpponent ? 'Ravens Academy' : null),
                        opponentTeamPhoto: overrides.opponentTeamPhoto || (linkedOpponent ? 'https://allplays.ai/ravens.png' : null),
                        title: overrides.title || null,
                        childId: overrides.childId,
                        childName: overrides.childName,
                        isLinkedParentChild: overrides.isLinkedParentChild !== false,
                        isDbGame: overrides.isDbGame !== false,
                        isCancelled: false,
                        canUpdateScore: overrides.canUpdateScore !== false,
                        livePlaysManagerHint: ${JSON.stringify(options.livePlaysPreview === true)},
                        livePlaysSportHint: ${JSON.stringify(options.livePlaysPreview ? 'volleyball' : null)},
                        statTrackerConfigId: overrides.statTrackerConfigId ?? ${JSON.stringify(gameStatTrackerConfigId)},
                        trackingEngine: overrides.trackingEngine ?? ${JSON.stringify(gameTrackingEngine)},
                        status: overrides.status || 'scheduled',
                        liveStatus: overrides.liveStatus || null,
                        rawReplayLifecycle: overrides.rawReplayLifecycle ?? {
                            type: overrides.type ?? 'game',
                            status: overrides.status ?? 'scheduled',
                            liveStatus: overrides.liveStatus ?? null
                        },
                        homeScore: overrides.homeScore ?? null,
                        awayScore: overrides.awayScore ?? null,
                        isHome: overrides.isHome !== undefined ? overrides.isHome : ${JSON.stringify(gameIsHome)},
                        kitColor: 'Blue',
                        arrivalTime: null,
                        notes: overrides.notes || null,
                        seasonLabel: overrides.seasonLabel || 'Spring 2026',
                        competitionType: overrides.competitionType || 'league',
                        tournament: overrides.tournament || null,
                        countsTowardSeasonRecord: true,
                        sourceType: overrides.sourceType || 'db',
                        sourceLabel: overrides.sourceLabel || 'ALL PLAYS schedule',
                        isImported: overrides.isImported === true,
                        visibility: 'team',
                        myRsvp: overrides.myRsvp || ${JSON.stringify(gameMyRsvp)},
                        myRsvpNote: overrides.myRsvpNote || ${JSON.stringify(gameMyRsvpNote)},
                        myRsvpNoteHydrated: overrides.myRsvpNoteHydrated === true,
                        rsvpSummary: overrides.rsvpSummary || { going: 1, maybe: 0, notGoing: 0, notResponded: 1 },
                        rideshareSummary: overrides.rideshareSummary || { offerCount: 1, seatsLeft: 2, requests: 1, pending: 1, confirmed: 0, isFull: false },
                        assignments: overrides.assignments || getAssignments(),
                        isTeamStaff: overrides.isTeamStaff === true,
                        isTeamAdmin: overrides.isTeamAdmin === true || overrides.isTeamStaff === true,
                        availabilityLocked: false,
                        availabilityCutoffLabel: 'No cutoff',
                        availabilityPreferences: { cutoffMinutesBeforeStart: 0, noteVisibility: 'team' },
                        availabilityNoteVisibility: 'team',
                        availabilityNotesVisible: true,
                        availabilityNotes: overrides.availabilityNotes || [
                            { displayName: 'Dana Parent', response: 'maybe', note: 'May arrive from another field.' }
                        ],
                        practiceAttendanceSummary: null,
                        practiceHomePacketSummary: overrides.practiceHomePacketSummary || null,
                        practiceSessionId: overrides.practiceSessionId || null,
                        practiceHomePacket: overrides.practiceHomePacket || null,
                        practicePacketCompletions: [],
                        replayVideo: overrides.replayVideo ?? window.__mockReplayVideo ?? null,
                        rawReplayState: overrides.rawReplayState ?? ((overrides.replayVideo ?? window.__mockReplayVideo)
                            ? { replayVideo: overrides.replayVideo ?? window.__mockReplayVideo }
                            : {}),
                        canManageReplayVideo: overrides.canManageReplayVideo === true || overrides.isTeamStaff === true
                    };
                }

                function initialRideOffers() {
                    return [
                        {
                            id: 'offer-away',
                            sourceGameId: 'game-1',
                            driverUserId: 'driver-2',
                            driverName: 'Dana Driver',
                            seatCapacity: 3,
                            seatCountConfirmed: 1,
                            direction: 'to',
                            note: 'Leaving from the school lot',
                            status: 'open',
                            requests: [
                                { id: 'user-1__player-2', parentUserId: 'user-1', childId: 'player-2', childName: 'Sam', status: 'pending' }
                            ]
                        },
                        {
                            id: 'offer-own',
                            sourceGameId: 'game-1',
                            driverUserId: 'user-1',
                            driverName: 'Pat Parent',
                            seatCapacity: 2,
                            seatCountConfirmed: 0,
                            direction: 'round-trip',
                            note: 'Can take two after work',
                            status: 'open',
                            requests: [
                                { id: 'other-parent__player-3', parentUserId: 'other-parent', childId: 'player-3', childName: 'Taylor', status: 'pending' }
                            ]
                        }
                    ];
                }

                function getRideOffers() {
                    if (!window.__mockRideOffers) {
                        window.__mockRideOffers = initialRideOffers();
                    }
                    return window.__mockRideOffers;
                }

                function initialAssignments() {
                    return [
                        { role: 'Snacks', value: '', claimable: true, claim: null },
                        { role: 'Scorebook', value: 'Jamie', claimable: false, claim: null },
                        { role: 'Drinks', value: '', claimable: true, claim: { id: 'Drinks', claimedByUserId: 'user-1', claimedByName: 'Pat Parent' } },
                        { role: 'Setup', value: '', claimable: true, claim: { id: 'Setup', claimedByUserId: 'other-parent', claimedByName: 'Taylor' } }
                    ];
                }

                function getAssignments() {
                    if (!window.__mockAssignments) {
                        window.__mockAssignments = initialAssignments();
                    }
                    return window.__mockAssignments;
                }

                function summarizeRideOffers(offers) {
                    const openOffers = offers.filter((offer) => offer.status === 'open');
                    const totals = openOffers.reduce((acc, offer) => {
                        acc.seatsLeft += Math.max(0, Number(offer.seatCapacity || 0) - Number(offer.seatCountConfirmed || 0));
                        acc.requests += offer.requests.length;
                        acc.pending += offer.requests.filter((request) => request.status !== 'confirmed' && request.status !== 'waitlisted' && request.status !== 'declined').length;
                        acc.confirmed += offer.requests.filter((request) => request.status === 'confirmed').length;
                        return acc;
                    }, { seatsLeft: 0, requests: 0, pending: 0, confirmed: 0 });
                    return {
                        offerCount: openOffers.length,
                        seatsLeft: totals.seatsLeft,
                        requests: totals.requests,
                        pending: totals.pending,
                        confirmed: totals.confirmed,
                        isFull: openOffers.length > 0 && totals.seatsLeft === 0
                    };
                }

                export async function addTeamCalendarUrl(teamId, url) {
                    window.__scheduleCalls.calendarUrls = (window.__scheduleCalls.calendarUrls || []).concat({ action: 'add', teamId, url });
                    return { calendarUrls: [url], added: true };
                }

                export async function removeTeamCalendarUrl(teamId, url) {
                    window.__scheduleCalls.calendarUrls = (window.__scheduleCalls.calendarUrls || []).concat({ action: 'remove', teamId, url });
                    return { calendarUrls: [], removed: true };
                }

                export async function createScheduleImportGame(teamId, row, user) {
                    window.__scheduleCalls.csvImports = (window.__scheduleCalls.csvImports || []).concat({ type: 'game', teamId, row, userId: user?.uid || null });
                    return 'imported-game';
                }

                export async function createScheduleImportPractice(teamId, row, user) {
                    window.__scheduleCalls.csvImports = (window.__scheduleCalls.csvImports || []).concat({ type: 'practice', teamId, row, userId: user?.uid || null });
                    return 'imported-practice';
                }

                export async function finalizeScheduleImportBatch() {
                    return { ok: true };
                }

                export async function createScheduledGameForApp(teamId, form, user) {
                    window.__scheduleCalls.gameCreates = (window.__scheduleCalls.gameCreates || []).concat({ teamId, form, userId: user?.uid || null });
                    return { id: 'game-created' };
                }

                export async function createScheduledTournamentBlockForApp(teamId, form, user) {
                    window.__scheduleCalls.tournamentCreates = (window.__scheduleCalls.tournamentCreates || []).concat({ teamId, form, userId: user?.uid || null });
                    if (${Boolean(options.rejectTournament)}) throw new Error('Tournament save denied.');
                    return ['tournament-created'];
                }

                export async function createScheduledPracticeForApp(teamId, form, user) {
                    window.__scheduleCalls.practiceCreates = (window.__scheduleCalls.practiceCreates || []).concat({ teamId, form, userId: user?.uid || null });
                    return { id: 'practice-created' };
                }

                export async function loadScheduleStatTrackerConfigsForApp(_team, _user, request) {
                    const options = [
                        { id: 'tracker-config-1', name: 'Basketball Standard', label: 'Basketball Standard', sport: 'basketball', defaultGameTitle: 'Game' }
                    ];
                    if (!request && ${Boolean(options.failFirstTournamentLookup)}) {
                        window.__scheduleCalls.tournamentLookups = (window.__scheduleCalls.tournamentLookups || 0) + 1;
                        if (window.__scheduleCalls.tournamentLookups === 1) return [];
                    }
                    if (request && ${Boolean(options.holdTrackerLookup)}) {
                        const result = await new Promise(resolve => { window.finishTrackerLookup = resolve; });
                        if (result === 'offline') throw new Error('Offline');
                        return { options: result || [], sport: 'basketball', capped: false };
                    }
                    return request ? { options, sport: 'basketball', capped: false } : options;
                }

                export async function loadScorekeeperStatTrackerConfigsForApp() {
                    return [
                        {
                            id: 'tracker-config-1',
                            name: 'Basketball Standard',
                            baseType: ${JSON.stringify(options.trackerSport || 'Basketball')},
                            columns: ['GOALS', 'SHOTS'],
                            statDefinitions: [
                                { id: 'goals', label: 'GOALS' },
                                { id: 'shots', label: 'SHOTS' }
                            ]
                        }
                    ];
                }

                export async function loadScheduledPracticeSeriesForEdit(teamId, eventId, user) {
                    window.__scheduleCalls.practiceSeriesLoads = (window.__scheduleCalls.practiceSeriesLoads || []).concat({ teamId, eventId, userId: user?.uid || null });
                    return {
                        seriesId: 'series-1',
                        eventId,
                        input: {
                            title: 'Practice',
                            startDate: new Date(${JSON.stringify(practiceDate)}),
                            endDate: ${practiceSeries ? 'new Date("2026-12-25T00:25")' : `new Date(new Date(${JSON.stringify(practiceDate)}).getTime() + 90 * 60 * 1000)`},
                            location: 'Main Gym',
                            notes: '',
                            recurrence: { isRecurring: true, byDays: ['WE'], interval: 1, endType: 'never' }
                        }
                    };
                }

                export async function updateScheduledGameForApp(teamId, gameId, input, user, updateOptions) {
                    window.__scheduleCalls.gameUpdates = (window.__scheduleCalls.gameUpdates || []).concat({ teamId, gameId, input, userId: user?.uid || null, updateOptions: updateOptions || null });
                    return { success: true };
                }

                export async function linkGameYouTubeReplayForApp(teamId, gameId, replayUrl, user, options = {}) {
                    const parsed = new URL(replayUrl);
                    const videoId = parsed.searchParams.get('v');
                    const replayVideo = {
                        provider: 'youtube',
                        videoId,
                        embedUrl: 'https://www.youtube.com/embed/' + videoId,
                        publicUrl: 'https://www.youtube.com/watch?v=' + videoId,
                        status: 'ready',
                        linkedBy: user?.uid || null,
                        linkedAt: new Date()
                    };
                    window.__mockReplayVideo = replayVideo;
                    window.__scheduleCalls.replayUpdates = (window.__scheduleCalls.replayUpdates || []).concat({
                        action: 'link',
                        teamId,
                        gameId,
                        replayUrl,
                        userId: user?.uid || null,
                        expectedReplayState: options.expectedReplayState ?? {},
                        replayVideo
                    });
                    return replayVideo;
                }

                export async function removeGameReplayForApp(teamId, gameId, user, expectedReplayState = {}) {
                    window.__mockReplayVideo = null;
                    window.__scheduleCalls.replayUpdates = (window.__scheduleCalls.replayUpdates || []).concat({
                        action: 'remove',
                        teamId,
                        gameId,
                        userId: user?.uid || null,
                        expectedReplayState
                    });
                    return { removed: true, updatedAt: new Date() };
                }

                export async function updateScheduledPracticeForApp(teamId, input, user, options) {
                    window.__scheduleCalls.practiceUpdates = (window.__scheduleCalls.practiceUpdates || []).concat({ teamId, input, userId: user?.uid || null, options });
                    return { success: true };
                }

                export async function revertScheduledPracticeOccurrenceForApp(teamId, eventId, user) {
                    window.__scheduleCalls.practiceReverts = (window.__scheduleCalls.practiceReverts || []).concat({ teamId, eventId, userId: user?.uid || null });
                    return { success: true };
                }

                export async function loadHomeScoringPlayers(teamId = 'team-1', gameId = 'game-1') {
                    window.__scheduleCalls.trackerRosters = (window.__scheduleCalls.trackerRosters || []).concat({ teamId, gameId });
                    if (${JSON.stringify(options.livePlaysPreview === true)}) return [];
                    return [
                        { id: 'player-1', name: 'Pat', number: '7', points: 12, fouls: 0, stats: { goals: 1, shots: 2 } },
                        { id: 'player-2', name: 'Sam', number: '8', points: 4, fouls: 0, stats: { goals: 0, shots: 1 } }
                    ];
                }

                export async function loadOpponentScoringPlayers(teamId = '') {
                    window.__scheduleCalls.opponentRosters = (window.__scheduleCalls.opponentRosters || []).concat({ teamId });
                    if (teamId === 'opp-team-1') {
                        return [
                            { id: 'opp-9', name: 'Taylor Guard', number: '9', photoUrl: 'https://allplays.ai/opp-9.png', points: 0, fouls: 0, stats: {} }
                        ];
                    }
                    return [];
                }

                export async function loadOpponentStatsForGame(teamId = 'team-1', gameId = 'game-1') {
                    window.__scheduleCalls.opponentStats = (window.__scheduleCalls.opponentStats || []).concat({ teamId, gameId });
                    return {
                        'opp-9': {
                            name: 'Taylor Guard',
                            number: '9',
                            playerId: 'opp-9',
                            photoUrl: 'https://allplays.ai/opp-9.png',
                            goals: 0,
                            shots: 0,
                            fouls: 0
                        }
                    };
                }

                export async function recordPlayerScoringStat(teamId, gameId, playerId, stat) {
                    const player = (await loadHomeScoringPlayers()).find((candidate) => candidate.id === playerId);
                    const points = Number(stat?.value || 0);
                    window.__scheduleCalls.playerScoring = (window.__scheduleCalls.playerScoring || []).concat({ teamId, gameId, playerId, stat });
                    return {
                        homeScore: (${JSON.stringify(gameHomeScore)} ?? 0) + points,
                        awayScore: ${JSON.stringify(gameAwayScore)} ?? 0,
                        playerPoints: Number(player?.points || 0) + points,
                        liveEventId: 'live-player-score'
                    };
                }

                export async function recordPlayerGameStat(teamId, gameId, playerId, stat) {
                    const player = (await loadHomeScoringPlayers()).find((candidate) => candidate.id === playerId);
                    const foulValue = Math.max(0, Number(stat?.value || 0) || 0);
                    const liveEventId = 'live-' + playerId + '-foul-' + Date.now();
                    const trackerEventId = 'tracker-' + playerId + '-foul-' + Date.now();
                    window.__scheduleCalls.playerGameStats = (window.__scheduleCalls.playerGameStats || []).concat({
                        action: 'record',
                        teamId,
                        gameId,
                        playerId,
                        stat,
                        liveEventId,
                        trackerEventId
                    });
                    return {
                        trackerEventId,
                        liveEventId,
                        playerId,
                        playerName: player?.name || '',
                        playerNumber: player?.number || '',
                        statKey: String(stat?.statKey || ''),
                        value: foulValue,
                        playerStatTotal: Math.max(0, Number(player?.fouls || 0) + foulValue),
                        liveEvent: {
                            eventId: liveEventId,
                            type: 'stat',
                            statKey: String(stat?.statKey || ''),
                            value: foulValue,
                            period: 'H1',
                            isOpponent: false
                        }
                    };
                }

                export async function undoRecordedPlayerGameStat(teamId, gameId, stat) {
                    const player = (await loadHomeScoringPlayers()).find((candidate) => candidate.id === stat?.playerId);
                    window.__scheduleCalls.playerGameStats = (window.__scheduleCalls.playerGameStats || []).concat({
                        action: 'undo',
                        teamId,
                        gameId,
                        stat
                    });
                    return {
                        playerStatTotal: Math.max(0, Number(player?.fouls || 0) - Math.max(0, Number(stat?.value || 0) || 0))
                    };
                }

                export async function loadParentSchedule() {
                    if (window.__scheduleCalls.revokedPlayer) throw new TypeError('Failed to fetch');
                    if (${JSON.stringify(scheduleLoadError)}) {
                        throw new Error(${JSON.stringify(scheduleLoadError)});
                    }
                    window.__scheduleCalls.loads += 1;
                    const rideshareSummary = summarizeRideOffers(getRideOffers());
                    return {
                        children: [
                            { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat' },
                            { teamId: 'team-1', teamName: 'Bears', playerId: 'player-2', playerName: 'Sam' }
                        ],
                        events: [
                            ...(${JSON.stringify(practiceSeries)} || []).map(({ key, end }) => {
                                const id = 'practice-master__' + key;
                                return baseEvent({
                                    id, eventKey: id + '-player-1', type: 'practice', childId: 'player-1', childName: 'Pat',
                                    title: 'Overnight practice', date: new Date(key + 'T23:55'),
                                    endDate: new Date(end), isTeamStaff: ${JSON.stringify(staffManageable)}
                                });
                            }),
                            baseEvent({ eventKey: 'game-1-player-1', id: 'game-1', childId: 'player-1', childName: 'Pat', date: new Date(${JSON.stringify(gameDate)}), rideshareSummary, status: ${JSON.stringify(gameStatus)}, liveStatus: ${JSON.stringify(gameLiveStatus)}, homeScore: ${JSON.stringify(gameHomeScore)}, awayScore: ${JSON.stringify(gameAwayScore)}, competitionType: ${JSON.stringify(gameCompetitionType)}, tournament: ${JSON.stringify(gameTournament)}, isTeamStaff: ${JSON.stringify(staffManageable)} }),
                            baseEvent({ eventKey: 'game-1-player-2', id: 'game-1', childId: 'player-2', childName: 'Sam', date: new Date(${JSON.stringify(gameDate)}), myRsvp: 'maybe', rideshareSummary, status: ${JSON.stringify(gameStatus)}, liveStatus: ${JSON.stringify(gameLiveStatus)}, homeScore: ${JSON.stringify(gameHomeScore)}, awayScore: ${JSON.stringify(gameAwayScore)}, competitionType: ${JSON.stringify(gameCompetitionType)}, tournament: ${JSON.stringify(gameTournament)}, isTeamStaff: ${JSON.stringify(staffManageable)} }),
                            baseEvent({
                                eventKey: 'practice-1-player-1',
                                id: 'practice-1',
                                type: 'practice',
                                childId: 'player-1',
                                childName: 'Pat',
                                date: new Date('${practiceDate}'),
                                title: 'Practice',
                                location: ${JSON.stringify(options.practiceLocation || 'Main Gym')},
                                opponent: 'TBD',
                                practiceSessionId: 'session-1',
                                practiceHomePacketSummary: '2 drills · 20 min',
                                practiceHomePacket: {
                                    totalMinutes: 20,
                                    blocks: [
                                        { type: 'Drill', duration: 10, drillTitle: 'Ball Mastery', description: '100 touches at home.' },
                                        { type: 'Drill', duration: 10, drillTitle: 'Passing Wall', description: 'Two-touch passing.' }
                                    ]
                                }
                            })
                            ${extraUpcomingEvents ? `,\n                            ${extraUpcomingEvents}` : ''}
                            ${extraPastEvents ? `,\n                            ${extraPastEvents}` : ''}
                        ].filter((event) => !${Boolean(options.emptySchedule)} && !window.__scheduleCalls.deletions?.some((deleted) => deleted.id === event.id))
                    };
                }

                export async function loadParentScheduleChildren() {
                    return [
                        { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat' },
                        { teamId: 'team-1', teamName: 'Bears', playerId: 'player-2', playerName: 'Sam' }
                    ];
                }

                export async function loadParentScheduleScope(user) {
                    return {
                        profile: { uid: user?.uid || 'user-1' },
                        children: (await loadParentScheduleChildren()).filter(
                            (child) => child.playerId !== window.__scheduleCalls.revokedPlayer
                        ),
                        staffTeams: ${staffManageable
                          ? "[{ teamId: 'team-1', teamName: 'Bears' }]"
                          : '[]'},
                        isPartial: false
                    };
                }

                export async function hydrateParentScheduleDetails(schedule) {
                    return schedule;
                }

                export async function hydrateParentScheduleEventOptionalDetails(schedule) {
                    return schedule;
                }

                export async function hydrateParentScheduleRsvps(schedule, user, options = {}) {
                    schedule.events.forEach((event) => {
                        event.myRsvpNoteHydrated = true;
                    });
                    options.onProgress?.([...schedule.events]);
                    return schedule;
                }

                export function resolveCachedParentScheduleEvents() {
                    return [];
                }

                export async function loadParentScheduleEventDetail(user, { teamId, eventId }) {
                    const result = await loadParentSchedule(user);
                    const events = result.events.filter((event) => event.teamId === teamId && event.id === eventId);
                    if (window.__recoverSibling && !window.__familyIncomplete) {
                        events.unshift({ ...events[0], eventKey: 'practice-1-player-2', childId: 'player-2', childName: 'Alex' });
                    }
                    return { ...result, familyIncomplete: window.__familyIncomplete, events };
                }

                export async function submitParentScheduleRsvp(event, user, response, note = '') {
                    window.__scheduleCalls.rsvps.push({ eventKey: event.eventKey, childId: event.childId, userId: user.uid, response, note });
                    return { going: 2, maybe: 0, notGoing: 0, notResponded: 0 };
                }

                export async function submitParentScheduleRsvpForChildren(events, user, response, note = '') {
                    events.forEach((event) => {
                        window.__scheduleCalls.rsvps.push({ eventKey: event.eventKey, childId: event.childId, userId: user.uid, response, note });
                    });
                    return { going: events.length, maybe: 0, notGoing: 0, notResponded: 0 };
                }

                export async function enableRsvpForImportedCalendarEvent(event) {
                    const trackedEventId = 'calendar-materialized-event';
                    window.__scheduleCalls.materializedEvent = { eventId: event.id, trackedEventId };
                    return trackedEventId;
                }

                export async function updateGameScore(teamId, gameId, score, user) {
                    const payload = {
                        homeScore: Number(score?.homeScore ?? 0),
                        awayScore: Number(score?.awayScore ?? 0),
                        scoreUpdatedBy: user?.uid || null
                    };
                    if (${JSON.stringify(options.deferScoreSave === true)}) {
                        await new Promise(resolve => { window.finishScheduleScoreSave = resolve; });
                    }
                    window.__scheduleCalls.scoreUpdates = (window.__scheduleCalls.scoreUpdates || []).concat({ teamId, gameId, payload });
                    return payload;
                }

                export async function adjustGameScore(teamId, gameId, scoreDelta, user) {
                    const delta = {
                        homeScore: Number(scoreDelta?.homeScore ?? 0),
                        awayScore: Number(scoreDelta?.awayScore ?? 0)
                    };
                    window.__scheduleCalls.scoreAdjustments = (window.__scheduleCalls.scoreAdjustments || []).concat({ teamId, gameId, delta, adjustedBy: user?.uid || null });
                    return { homeScore: delta.homeScore, awayScore: delta.awayScore, shared: false };
                }

                export function isGameLiveStatusStuck() { return false; }
                export async function repairStuckLiveGameStatusForApp() { return false; }

                export async function publishLiveScoreUpdateEvent(teamId, gameId, score, user, previousScore, assertCurrent) {
                    assertCurrent?.();
                    const payload = {
                        homeScore: Number(score?.homeScore ?? 0),
                        awayScore: Number(score?.awayScore ?? 0),
                        previousHomeScore: Number(previousScore?.homeScore ?? 0),
                        previousAwayScore: Number(previousScore?.awayScore ?? 0),
                        userId: user?.uid || null
                    };
                    window.__scheduleCalls.liveScoreEvents = (window.__scheduleCalls.liveScoreEvents || []).concat({ teamId, gameId, payload });
                    if (${JSON.stringify(options.scorePublishError || '')}) throw new Error(${JSON.stringify(options.scorePublishError || '')});
                    return { type: 'score_update', ...payload, committedLifecycle: ${JSON.stringify(options.committedLifecycle ?? null)} };
                }

                export function buildLiveGameClockPeriods(game = {}) {
                    const requested = String(game?.liveClockPeriod || game?.period || '').trim();
                    return requested ? [requested, 'H2'].filter((period, index, list) => list.indexOf(period) === index) : ['H1', 'H2'];
                }

                export function resolveLiveGameClockSnapshot(game = {}, now = new Date()) {
                    const persistedClockMs = Math.max(0, Number(game?.liveClockMs ?? game?.gameClockMs ?? 0) || 0);
                    const running = game?.liveClockRunning === true;
                    const updatedAt = game?.liveClockUpdatedAt ? new Date(game.liveClockUpdatedAt) : now;
                    const elapsedMs = running ? Math.max(0, now.getTime() - updatedAt.getTime()) : 0;
                    const periods = buildLiveGameClockPeriods(game);
                    const requested = String(game?.liveClockPeriod || game?.period || '').trim();
                    const period = periods.includes(requested) ? requested : periods[0] || 'H1';
                    return {
                        persistedClockMs,
                        effectiveClockMs: persistedClockMs + elapsedMs,
                        running,
                        period,
                        updatedAt
                    };
                }

                export async function updateLiveGameClockState(teamId, gameId, clock, user) {
                    const payload = {
                        liveClockMs: Math.max(0, Number(clock?.liveClockMs ?? 0) || 0),
                        liveClockRunning: clock?.liveClockRunning === true,
                        liveClockPeriod: String(clock?.liveClockPeriod || clock?.currentGame?.liveClockPeriod || clock?.currentGame?.period || 'H1').trim() || 'H1',
                        liveClockUpdatedAt: new Date(),
                        liveClockUpdatedBy: user?.uid || null,
                        period: String(clock?.liveClockPeriod || clock?.currentGame?.liveClockPeriod || clock?.currentGame?.period || 'H1').trim() || 'H1',
                        liveStatus: 'live',
                        liveHasData: true
                    };
                    window.__scheduleCalls.liveClock = (window.__scheduleCalls.liveClock || []).concat({ teamId, gameId, payload, userId: user?.uid || null });
                    return payload;
                }

                export async function deleteScheduledGameForApp(event, user) {
                    window.__scheduleCalls.deletions = (window.__scheduleCalls.deletions || []).concat({
                        teamId: event.teamId, id: event.id, userId: user.uid
                    });
                    return { deleted: true, scope: 'game' };
                }

                export async function cancelScheduledGameForApp(teamId, gameId, user) {
                    window.__scheduleCalls.cancellations = (window.__scheduleCalls.cancellations || []).concat({ teamId, gameId, userId: user?.uid || null });
                    return { status: 'cancelled', isCancelled: true };
                }

                export async function cancelPracticeOccurrenceForApp(event, user) {
                    window.__scheduleCalls.practiceCancellations = (window.__scheduleCalls.practiceCancellations || []).concat({
                        teamId: event?.teamId || null,
                        eventId: event?.id || null,
                        userId: user?.uid || null
                    });
                    return { status: 'cancelled', isCancelled: true };
                }

                export async function loadAutoFilledLineupDraftPreviewForApp(event, user, formationId) {
                    return {
                        formationId,
                        formationName: '5v5 Basketball',
                        numPeriods: 4,
                        positions: [
                            { id: 'pg', name: 'Point guard', playerId: 'player-1', playerName: 'Pat', playerNumber: '7' },
                            { id: 'sg', name: 'Shooting guard', playerId: 'player-2', playerName: 'Sam', playerNumber: '8' }
                        ],
                        goingPlayers: [
                            { id: 'player-1', name: 'Pat', number: '7' },
                            { id: 'player-2', name: 'Sam', number: '8' }
                        ],
                        gamePlan: { ...(event?.gamePlan || {}), formationId, lineups: { pg: 'player-1', sg: 'player-2' } }
                    };
                }

                export async function saveScheduledGameLineupDraftForApp(event, user, formationId) {
                    const preview = await loadAutoFilledLineupDraftPreviewForApp(event, user, formationId);
                    window.__scheduleCalls.lineupDrafts = (window.__scheduleCalls.lineupDrafts || []).concat({ eventId: event?.id || null, userId: user?.uid || null, formationId });
                    return preview;
                }

                export async function loadGameDayLiveEventsForApp(teamId, gameId, readOptions = {}) {
                    window.__foulHistoryRequested = readOptions.fullHistory === true;
                    window.__scheduleCalls.liveEvents = (window.__scheduleCalls.liveEvents || []).concat({ action: 'load', teamId, gameId });
                    const events = ${JSON.stringify(options.liveEvents || [])};
                    return readOptions.fullHistory ? events : events.slice(-20);
                }

                export async function saveGameSummaryDraftForApp(teamId, gameId, payload) {
                    window.__APP_GAME_SUMMARY_DRAFTS__ = [...(window.__APP_GAME_SUMMARY_DRAFTS__ || []), { teamId, gameId, ...payload }];
                    return { summary: payload?.summary || '' };
                }
                export async function saveGameDaySubstitutionForApp(teamId, gameId, user, payload) {
                    window.__scheduleCalls.liveEvents = (window.__scheduleCalls.liveEvents || []).concat({ action: 'substitution', teamId, gameId, userId: user?.uid || null, payload });
                    return {
                        rotationPlan: payload?.rotationPlan || {},
                        rotationActual: payload?.rotationActual || {},
                        coachingNotes: payload?.coachingNotes || []
                    };
                }

                export async function completeGameWrapupForApp(teamId, gameId, payload, user) {
                    window.__scheduleCalls.wrapup = (window.__scheduleCalls.wrapup || []).concat({
                        teamId,
                        gameId,
                        payload,
                        userId: user?.uid || null
                    });
                    return {
                        ...(payload || {}),
                        status: 'completed',
                        liveStatus: 'completed'
                    };
                }

                export async function publishGamePlanForApp(event, user) {
                    const version = Number.parseInt(String(event?.gamePlan?.publishedVersion || ''), 10) || 0;
                    const gamePlan = {
                        ...(event?.gamePlan || {}),
                        isPublished: true,
                        publishedVersion: version + 1,
                        publishedLineups: event?.gamePlan?.lineups || {},
                        publishedReadBy: []
                    };
                    window.__scheduleCalls.lineupPublishes = (window.__scheduleCalls.lineupPublishes || []).concat({ eventId: event?.id || null, userId: user?.uid || null });
                    return { gamePlan, notificationError: '' };
                }

                export function onPracticePacketConfirmed(notify) {
                    window.__packetNotify = notify;
                    return () => { delete window.__packetNotify; };
                }
                export async function loadScopedParentPracticePacket(event, childEvents, uid) {
                    if (uid !== 'user-1' || window.__packetFailure) throw Error('Unavailable');
                    window.__scheduleCalls.packets.push({ action: 'load', eventId: event.id, sessionId: event.practiceSessionId });
                    if (!event.practiceHomePacket || window.__packetEmpty) return null;
                    return {
                        sessionId: event.practiceSessionId || event.id,
                        teamId: event.teamId,
                        eventId: event.id,
                        title: event.title || 'Practice',
                        date: event.date,
                        location: event.location || 'TBD',
                        homePacket: event.practiceHomePacket,
                        unavailableChildIds: window.__unavailable || [],
                        completions: window.__mockPacketCompletions || [],
                        children: childEvents.map((childEvent) => ({ id: childEvent.childId, name: childEvent.childName }))
                    };
                }

                export async function loadStaffPracticePacket(event, childEvents) {
                    window.__scheduleCalls.packets.push({ action: 'staff-load', eventId: event.id, sessionId: event.practiceSessionId });
                    return {
                        sessionId: event.practiceSessionId || event.id,
                        teamId: event.teamId,
                        eventId: event.id,
                        title: event.title || 'Practice',
                        date: event.date,
                        location: event.location || 'TBD',
                        homePacket: event.practiceHomePacket || { blocks: [], totalMinutes: 0 },
                        completions: window.__mockPacketCompletions || [],
                        children: childEvents.map((childEvent) => ({ id: childEvent.childId, name: childEvent.childName })),
                        packetTitle: event.practiceHomePacket?.packetTitle || ((event.title || 'Practice') + ' home packet'),
                        dueDate: event.practiceHomePacket?.dueDate || null,
                        totalMinutes: event.practiceHomePacket?.totalMinutes || 0
                    };
                }

                export async function loadStaffPracticeAttendance(event) {
                    window.__scheduleCalls.attendance = (window.__scheduleCalls.attendance || []).concat({ action: 'load', eventId: event?.id || null });
                    return { players: [], checkedInCount: 0, rosterSize: 0 };
                }

                export async function saveStaffPracticeAttendance(event, user, attendance) {
                    const saved = Array.isArray(attendance) ? attendance.map((entry) => ({ ...entry })) : [];
                    window.__scheduleCalls.attendance = (window.__scheduleCalls.attendance || []).concat({
                        action: 'save',
                        eventId: event?.id || null,
                        userId: user?.uid || null,
                        count: saved.length
                    });
                    return saved;
                }

                export async function saveStaffPracticePacket(event, user, input, childEvents) {
                    const blocks = Array.isArray(input?.blocks)
                        ? input.blocks.map((block, index) => ({
                            drillId: block?.drillId || null,
                            drillTitle: block?.drillTitle || ('Home Drill ' + (index + 1)),
                            type: block?.type || 'Technical',
                            duration: Number.parseInt(String(block?.duration || 10), 10) || 10,
                            description: block?.description || '',
                            notes: block?.notes || ''
                        }))
                        : [];
                    const homePacket = {
                        packetTitle: input?.packetTitle || ((event.title || 'Practice') + ' home packet'),
                        dueDate: input?.dueDate || null,
                        totalMinutes: blocks.reduce((sum, block) => sum + block.duration, 0),
                        blocks
                    };
                    window.__scheduleCalls.packets.push({ action: 'staff-save', eventId: event?.id || null, userId: user?.uid || null, blockCount: blocks.length });
                    return {
                        sessionId: event.practiceSessionId || event.id,
                        teamId: event.teamId,
                        eventId: event.id,
                        title: event.title || 'Practice',
                        date: event.date,
                        location: event.location || 'TBD',
                        homePacket,
                        completions: window.__mockPacketCompletions || [],
                        children: childEvents.map((childEvent) => ({ id: childEvent.childId, name: childEvent.childName })),
                        packetTitle: homePacket.packetTitle,
                        dueDate: homePacket.dueDate,
                        totalMinutes: homePacket.totalMinutes
                    };
                }

                export async function markScopedParentPracticePacketComplete(packet, user, child) {
                    const completion = {
                        id: user.uid + '__' + child.id,
                        parentUserId: user.uid,
                        parentName: user.displayName || user.email,
                        childId: child.id,
                        childName: child.name,
                        status: 'completed'
                    };
                    window.__mockPacketCompletions = (window.__mockPacketCompletions || []).filter((item) => item.id !== completion.id).concat(completion);
                    window.__scheduleCalls.packets.push({ action: 'complete', sessionId: packet.sessionId, childId: child.id });
                    window.__packetNotify(packet.teamId, packet.eventId, packet.sessionId, completion);
                    return completion;
                }

                export async function loadParentScheduleAssignments() {
                    window.__scheduleCalls.assignments.push({ action: 'load' });
                    return getAssignments();
                }

                export async function claimParentScheduleAssignmentSlot(event, user, role) {
                    if (${JSON.stringify(assignmentClaimError)}) {
                        throw new Error(${JSON.stringify(assignmentClaimError)});
                    }
                    const assignment = getAssignments().find((item) => item.role === role);
                    if (!assignment) throw new Error('Assignment not found');
                    if (assignment.claim) throw new Error('This slot has already been claimed.');
                    assignment.claim = { id: role, claimedByUserId: user.uid, claimedByName: user.displayName || user.email };
                    window.__scheduleCalls.assignments.push({ action: 'claim', role, userId: user.uid });
                }

                export async function releaseParentScheduleAssignmentClaim(event, role) {
                    const assignment = getAssignments().find((item) => item.role === role);
                    if (assignment) assignment.claim = null;
                    window.__scheduleCalls.assignments.push({ action: 'release', role });
                }

                export async function createScheduleAssignment(event, user, input = {}) {
                    const role = String(input.role || '').trim();
                    if (!role) throw new Error('Role is required.');
                    if (getAssignments().some((assignment) => String(assignment.role || '').toLowerCase() === role.toLowerCase())) {
                        throw new Error('An assignment with that role already exists.');
                    }
                    const assignment = {
                        role,
                        value: input.claimable === false ? String(input.value || '').trim() : '',
                        claimable: input.claimable !== false,
                        claim: null
                    };
                    window.__mockAssignments = getAssignments().concat(assignment);
                    window.__scheduleCalls.assignments.push({ action: 'create', role, userId: user?.uid || null, input });
                    return getAssignments();
                }

                export async function updateScheduleAssignment(event, user, currentRole, input = {}) {
                    const role = String(input.role || '').trim();
                    if (!role) throw new Error('Role is required.');
                    const currentKey = String(currentRole || '').trim().toLowerCase();
                    const index = getAssignments().findIndex((assignment) => String(assignment.role || '').toLowerCase() === currentKey);
                    if (index < 0) throw new Error('Assignment not found.');
                    if (getAssignments().some((assignment, assignmentIndex) => assignmentIndex !== index && String(assignment.role || '').toLowerCase() === role.toLowerCase())) {
                        throw new Error('An assignment with that role already exists.');
                    }
                    const assignment = {
                        role,
                        value: input.claimable === false ? String(input.value || '').trim() : '',
                        claimable: input.claimable !== false,
                        claim: null
                    };
                    window.__mockAssignments = getAssignments().map((item, assignmentIndex) => assignmentIndex === index ? assignment : item);
                    window.__scheduleCalls.assignments.push({ action: 'update', currentRole, role, userId: user?.uid || null, input });
                    return getAssignments();
                }

                export async function removeScheduleAssignment(event, user, role) {
                    const roleKey = String(role || '').trim().toLowerCase();
                    const before = getAssignments().length;
                    window.__mockAssignments = getAssignments().filter((assignment) => String(assignment.role || '').toLowerCase() !== roleKey);
                    if (window.__mockAssignments.length === before) throw new Error('Assignment not found.');
                    window.__scheduleCalls.assignments.push({ action: 'remove', role, userId: user?.uid || null });
                    return getAssignments();
                }

                export async function loadParentScheduleRideOffers() {
                    if (${JSON.stringify(rideshareLoadError)}) {
                        throw new Error(${JSON.stringify(rideshareLoadError)});
                    }
                    window.__scheduleCalls.rideshare.push({ action: 'load' });
                    return getRideOffers();
                }

                export async function createParentScheduleRideOffer(event, user, input) {
                    const offer = {
                        id: 'offer-created-' + getRideOffers().length,
                        sourceGameId: event.id,
                        driverUserId: user.uid,
                        driverName: user.displayName || user.email,
                        seatCapacity: input.seatCapacity,
                        seatCountConfirmed: 0,
                        direction: input.direction,
                        note: input.note || null,
                        status: 'open',
                        requests: []
                    };
                    getRideOffers().unshift(offer);
                    window.__scheduleCalls.rideshare.push({ action: 'create', eventId: event.id, userId: user.uid, input });
                    return offer.id;
                }

                export async function requestParentScheduleRideSpot(event, offer, user, child) {
                    const found = getRideOffers().find((item) => item.id === offer.id);
                    if (!found) throw new Error('Offer not found');
                    const request = {
                        id: user.uid + '__' + child.childId,
                        parentUserId: user.uid,
                        childId: child.childId,
                        childName: child.childName,
                        status: 'pending'
                    };
                    found.requests = found.requests.filter((item) => item.id !== request.id).concat(request);
                    window.__scheduleCalls.rideshare.push({ action: 'request', offerId: offer.id, childId: child.childId, childName: child.childName });
                    return request.id;
                }

                export async function cancelParentScheduleRideRequest(event, offer, requestId) {
                    const found = getRideOffers().find((item) => item.id === offer.id);
                    if (found) {
                        found.requests = found.requests.filter((request) => request.id !== requestId);
                    }
                    window.__scheduleCalls.rideshare.push({ action: 'cancel', offerId: offer.id, requestId });
                }

                export async function updateParentScheduleRideRequestStatus(event, offer, requestId, status) {
                    const found = getRideOffers().find((item) => item.id === offer.id);
                    const request = found?.requests.find((item) => item.id === requestId);
                    if (request) request.status = status;
                    if (found) {
                        found.seatCountConfirmed = found.requests.filter((item) => item.status === 'confirmed').length;
                    }
                    window.__scheduleCalls.rideshare.push({ action: 'decision', offerId: offer.id, requestId, status });
                }

                export async function setParentScheduleRideOfferStatus(event, offer, status) {
                    const found = getRideOffers().find((item) => item.id === offer.id);
                    if (found) found.status = status;
                    window.__scheduleCalls.rideshare.push({ action: 'status', offerId: offer.id, status });
                }

                export async function loadStaffScheduleRsvpBreakdown() {
                    return {
                        counts: { going: 1, maybe: 0, notGoing: 0, notResponded: 1 },
                        grouped: {
                            not_responded: [],
                            going: [],
                            maybe: [],
                            not_going: []
                        }
                    };
                }

                export async function submitStaffScheduleRsvpOverride(event, user, playerId, response) {
                    window.__scheduleCalls.staffRsvps = (window.__scheduleCalls.staffRsvps || []).concat({
                        eventId: event?.id || null,
                        userId: user?.uid || null,
                        playerId,
                        response
                    });
                    return { playerId, response };
                }

                export async function loadStaffRsvpReminderPreview() {
                    return { missingPlayerCount: 0, eligibleEmailCount: 0, players: [] };
                }

                export async function sendStaffRsvpReminder() {
                    return { missingPlayerCount: 0, eligibleEmailCount: 0, emailSentCount: 0, players: [] };
                }

                export function createStaffRsvpAvailabilityLoader() {
                    return {
                        loadBreakdown(event, user) {
                            return loadStaffScheduleRsvpBreakdown(event, user);
                        },
                        loadReminderPreview(event, user) {
                            return loadStaffRsvpReminderPreview(event, user);
                        },
                        invalidateEvent() {}
                    };
                }

                export function summarizeParentScheduleRideOffers(offers) {
                    return summarizeRideOffers(offers);
                }
            `
        });
    });

    await page.route(/\/src\/lib\/statTrackingService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                function normalizeScore(score = {}) {
                    return {
                        homeScore: Math.max(0, Number(score.homeScore || 0)),
                        awayScore: Math.max(0, Number(score.awayScore || 0))
                    };
                }

                function normalizeStatKey(value) {
                    return String(value || '').trim().toLowerCase();
                }

                function isScoringStatKey(statKey) {
                    return ['pts', 'points', 'goals', 'goal'].includes(statKey);
                }

                export function createDefaultStatTrackingService(options = {}) {
                    let currentScore = normalizeScore(options.initialScore);
                    const log = Array.isArray(options.initialEventLog) ? [...options.initialEventLog] : [];
                    return {
                        async recordEvent(teamId, gameId, input, user) {
                            if (window.__rejectTrackerStat) throw new Error("Stat save unavailable");
                            const statKey = normalizeStatKey(input?.undoData?.statKey);
                            const value = Number(input?.undoData?.value || 0);
                            const scoreBefore = { ...currentScore };
                            const scoreAfter = { ...currentScore };
                            if (isScoringStatKey(statKey)) {
                                if (input?.teamSide === 'away') scoreAfter.awayScore += value;
                                else scoreAfter.homeScore += value;
                            }
                            const entry = {
                                eventId: 'smoke-event-' + (log.length + 1),
                                event: {
                                    text: input?.text || '',
                                    period: input?.period || '',
                                    statKey,
                                    value,
                                    isOpponent: input?.undoData?.isOpponent === true
                                },
                                scoreBefore,
                                scoreAfter,
                                aggregateStatKey: statKey,
                                aggregateDelta: value,
                                aggregatePlayerId: input?.undoData?.playerId || null,
                                isOpponent: input?.undoData?.isOpponent === true,
                                opponentStatsEntryId: input?.opponentStatsEntryId || null,
                                opponentStatsEntryBefore: input?.opponentStatsEntryBefore || null,
                                opponentStatsEntryAfter: input?.opponentStatsEntryAfter || null,
                                playerName: input?.playerName || 'Player',
                                playerNumber: input?.playerNumber || ''
                            };
                            currentScore = scoreAfter;
                            log.push(entry);
                            window.__trackerCalls.recordEvents.push({ teamId, gameId, input, userId: user?.uid || null, scoreAfter });
                            return entry;
                        },
                        async undoLastEvent(teamId, gameId, user) {
                            const entry = log.pop() || null;
                            if (entry) currentScore = { ...entry.scoreBefore };
                            window.__trackerCalls.undoEvents.push({ teamId, gameId, userId: user?.uid || null, entry });
                            return entry;
                        },
                        getEventLog() {
                            return log.map((entry) => ({ ...entry, event: { ...entry.event } }));
                        },
                        getCurrentScore() {
                            return { ...currentScore };
                        }
                    };
                }

                export function buildTrackerEventDocument(input, user) {
                    return {
                        text: input?.text || '',
                        gameTime: input?.clock || input?.gameTime || '',
                        period: input?.period || 'Q1',
                        timestamp: Number(input?.timestamp || Date.now()),
                        type: input?.undoData?.type || 'game_log',
                        playerId: input?.undoData?.playerId || null,
                        statKey: normalizeStatKey(input?.undoData?.statKey) || null,
                        value: Number(input?.undoData?.value || 0),
                        isOpponent: input?.undoData?.isOpponent === true,
                        createdBy: user?.uid || ''
                    };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/gameReportService\.ts(\?.*)?$/, async (route) => {
        const mockReportPlays = `
            [
                { id: 'play-1', text: 'Pat scored in transition', period: 'Q1', clock: '8:12', timestamp: new Date('2026-05-21T18:05:00Z') },
                { id: 'play-2', text: 'Sam grabbed a rebound', period: 'Q2', clock: '4:30', timestamp: new Date('2026-05-21T18:22:00Z') }
            ]
        `;
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export async function loadGameReportPlays(teamId, gameId) {
                    window.__scheduleCalls.gameReportPlays = { teamId, gameId };
                    return {
                        game: {
                            id: gameId,
                            opponent: 'Falcons',
                            status: 'completed',
                            liveStatus: 'completed',
                            homeScore: 4,
                            awayScore: 2
                        },
                        plays: ${mockReportPlays}
                    };
                }

                export async function loadGameReportSections(teamId, gameId) {
                    window.__scheduleCalls.gameReport = { teamId, gameId };
                    return {
                        team: { id: teamId, name: 'Bears' },
                        game: {
                            id: gameId,
                            opponent: 'Falcons',
                            status: 'completed',
                            liveStatus: 'completed',
                            homeScore: 4,
                            awayScore: 2,
                            summary: '**Strong start**\\nPat helped set the tone early and the team finished strong.\\n- Shared the ball well'
                        },
                        summary: '**Strong start**\\nPat helped set the tone early and the team finished strong.\\n- Shared the ball well',
                        statKeys: ['pts', 'reb'],
                        statLabels: { pts: 'PTS', reb: 'REB' },
                        hasPlayingTime: true,
                        playerRows: [
                            { playerId: 'player-1', playerName: 'Pat', number: '7', stats: { pts: 12, reb: 5 }, timeMs: 1200000, didNotPlay: false },
                            { playerId: 'player-2', playerName: 'Sam', number: '9', stats: { pts: 4, reb: 2 }, timeMs: 900000, didNotPlay: false }
                        ],
                        opponentStatKeys: ['pts', 'fouls'],
                        opponentStatLabels: { pts: 'PTS', fouls: 'FOULS' },
                        opponentRows: [
                            { id: 'opp-1', name: 'Opp Guard', number: '2', stats: { pts: 8, fouls: 1 } }
                        ],
                        teamStatKeys: ['turnovers', 'assists'],
                        teamStatLabels: { turnovers: 'Turnovers', assists: 'Assists' },
                        teamStats: { turnovers: 6, assists: 11 },
                        statSheetPhotoUrl: 'https://allplays.ai/mock-statsheet.jpg',
                        highlightClips: [
                            { title: 'Fast break', description: 'Pat scores in transition', period: 'Q1', gameTime: '8:12', startMs: 1000, endMs: 5000, url: 'https://allplays.ai/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true&clipStart=1000&clipEnd=5000' }
                        ],
                        plays: ${mockReportPlays},
                        teamInsights: [
                            { title: 'Offensive catalyst', body: 'Pat led the scoring with 12 points.', tone: 'positive' }
                        ],
                        playerInsightRows: [
                            { playerId: 'player-1', playerName: 'Pat', insights: [{ title: 'Closing presence', body: 'Pat stayed involved late.', tone: 'positive' }] }
                        ],
                        emptyInsightsMessage: ''
                    };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/liveGameChatService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export function canUseLiveGameChat() {
                    return true;
                }

                export function getLiveGameChatNotice() {
                    return null;
                }

                export function subscribeToLiveGameChat(teamId, gameId, onMessages) {
                    window.__scheduleCalls.chatSubscriptions.push({ teamId, gameId });
                    queueMicrotask(() => onMessages([]));
                    return () => {};
                }

                export async function sendLiveGameChatMessage() {
                    return { id: 'smoke-chat-message' };
                }
            `
        });
    });
}

test('@visual app schedule loads agenda filters, player select, calendar, export, and game detail link', async ({ page, baseURL }) => {
    const url = appUrl(baseURL, '/schedule');
    await installVisualNetworkGuard(page, url);
    await mockScheduleModules(page);
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    await waitForScheduleRoute(page, page.getByRole('heading', { name: 'Games, practices, RSVP' }));
    await expect(page.locator('.schedule-header').getByText('RSVP · this view', { exact: true })).toBeVisible();
    await expect(page.getByText('Family agenda')).toBeVisible();
    await expect(page.getByText('Parent queue')).toBeVisible();
    await expect(page.getByText('Next up')).toBeVisible();
    await expect(page.getByText('For Pat · Bears').first()).toBeVisible();
    await expect(page.locator('article').getByText('RSVP needed').first()).toBeVisible();
    await expect(page.getByText('Snacks: Open')).toHaveCount(0);
    await expect(page.getByText('Rideshare')).toHaveCount(0);
    expect(await page.evaluate(() => window.__scheduleCalls.loads)).toBeGreaterThanOrEqual(1);
    await expectVisualSnapshot(page, 'family-schedule.png', {
        maxDiffPixels: undefined,
        maxDiffPixelRatio: 0.01
    });

    await page.getByRole('button', { name: 'Upcoming Practices' }).click();
    await expect(page.getByRole('heading', { name: 'Practice · Wed, May 29, 7:00 PM', exact: true })).toBeVisible();
    await expect(page.getByText('Home packet: 2 drills · 20 min')).toHaveCount(0);
    await expect(page.getByText('vs. Falcons')).not.toBeVisible();

    await page.getByRole('button', { name: 'All Upcoming' }).click();
    await page.getByLabel('Player', { exact: true }).selectOption('player-2');
    await expect(page.getByText('For Sam · Bears')).toBeVisible();
    await expect(page.getByText('For Pat · Bears')).not.toBeVisible();

    const detailLink = page.getByRole('link', { name: 'Game details' }).first();
    await expect(detailLink).toHaveAttribute('href', /#\/schedule\/team-1\/game-1\?childId=player-2&section=assignments$/);
    expect(await page.evaluate(() => window.__scheduleCalls.rsvps)).toEqual([]);

    await page.getByRole('button', { name: 'Calendar', exact: true }).click();
    await expect(page.getByText('May 2030')).toBeVisible();
    await expect(page.getByText('vs. Falcons').first()).toBeVisible();

    await page.getByRole('button', { name: '.ics' }).click();
    await expect(page.getByText('Calendar download started.')).toBeVisible();

    await page.getByLabel('Player', { exact: true }).selectOption('');
    await page.getByRole('button', { name: 'Copy agenda' }).click();
    await expect(page.getByText('Schedule details copied.')).toBeVisible();
    expect(await page.evaluate(() => window.__copiedAgenda)).toContain('vs. Falcons');

    await page.locator('.schedule-web-sidebar').getByRole('button', { name: 'Packets' }).click();
    await expect(page.getByText('1 practice packet needs review')).toBeVisible();
    await expect(page.getByText('2 drills · 20 min')).toBeVisible();
});

test('parent can RSVP to multiple games and practices from the schedule', async ({ page, baseURL }) => {
    await mockScheduleModules(page);
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    await waitForScheduleRoute(page, page.getByRole('heading', { name: 'Games, practices, RSVP' }));
    await page.getByRole('button', { name: 'Review RSVPs' }).click();

    const dialog = page.getByRole('dialog', { name: 'Respond to multiple events' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('2 selected')).toBeVisible();
    await dialog.getByRole('button', { name: 'Going' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText('2 RSVPs saved as going.')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.rsvps)).toEqual([
        { eventKey: 'game-1-player-1', childId: 'player-1', userId: 'user-1', response: 'going', note: '' },
        { eventKey: 'practice-1-player-1', childId: 'player-1', userId: 'user-1', response: 'going', note: '' }
    ]);

    await page.getByRole('button', { name: 'Review RSVPs' }).click();
    await expect(page.getByRole('dialog', { name: 'Respond to multiple events' }).locator('span').filter({ hasText: /^Going$/ })).toHaveCount(2);
});

for (const width of [320, 1280]) {
    test(`app standard tracker records linked opponent stat entry and visit notes at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.route('**/*', route => new URL(route.request().url()).origin === new URL(appBaseUrl).origin
            ? route.fallback() : route.abort());
        await mockScheduleModules(page, { isCoach: true, linkedOpponent: true });
        await page.goto(appUrl(baseURL, '/schedule/team-1/game-1/track'), { waitUntil: 'domcontentloaded' });

        await waitForScheduleRoute(page, page.getByTestId('standard-tracker-opponent-grid'));
        await expect(page.getByText('Ravens Academy')).toBeVisible();
        const teamNote = page.getByRole('textbox', { name: /Notes for Team/ }).first();
        const opponentNote = page.getByRole('textbox', { name: /Notes for Opponent/ });
        const logTeamNote = page.getByRole('button', { name: /Log note for Team/ }).first();
        const logOpponentNote = page.getByRole('button', { name: /Log note for Opponent/ });
        const expectTouchHeight = async (control, label) => {
            await expect(control).toBeEnabled();
            expect.soft(await control.evaluate(node => node.getBoundingClientRect().height), label).toBeGreaterThanOrEqual(44);
        };
        const log = page.getByRole('list', { name: 'Plays this visit' });
        await expect(page.getByText('No plays this visit.')).toBeVisible();
        await teamNote.fill('team observation');
        await teamNote.press('Enter');
        await expect(page.getByText('No plays this visit.')).toBeVisible();
        await expectTouchHeight(teamNote, 'Team note field height');
        await expectTouchHeight(logTeamNote, 'Team Log button height');
        await logTeamNote.click();
        await expect(teamNote).toBeFocused();
        const stat = page.getByRole('button', { name: 'Opponent #9 Taylor Guard GOALS add one' });
        await page.evaluate(() => { window.__rejectTrackerStat = true; });
        await stat.click();
        await expect(page.getByText('Stat save unavailable')).toBeVisible();
        await expect(log.getByRole('listitem')).toHaveCount(1);
        await page.evaluate(() => { window.__rejectTrackerStat = false; });
        await stat.click();

        await expect(page.getByText('0-1')).toBeVisible();
        await expect(page.getByText('Opponent #9 Taylor Guard GOALS +1 recorded.')).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__trackerCalls.recordEvents[0]?.input)).toMatchObject({
            text: 'Opponent #9 Taylor Guard GOALS +1',
            teamSide: 'away',
            opponentStatsEntryId: 'opp-9',
            opponentStatsEntryBefore: {
                name: 'Taylor Guard',
                number: '9',
                playerId: 'opp-9',
                photoUrl: 'https://allplays.ai/opp-9.png',
                goals: 0,
                shots: 0,
                fouls: 0
            },
            opponentStatsEntryAfter: {
                name: 'Taylor Guard',
                number: '9',
                playerId: 'opp-9',
                photoUrl: 'https://allplays.ai/opp-9.png',
                goals: 1,
                shots: 0,
                fouls: 0
            },
            undoData: {
                type: 'stat',
                playerId: 'opp-9',
                statKey: 'goals',
                value: 1,
                isOpponent: true
            }
        });
        await opponentNote.fill('<b>' + 'x'.repeat(240) + '</b>');
        expect((await opponentNote.inputValue()).length).toBe(240);
        await expectTouchHeight(opponentNote, 'Opponent note field height');
        await expectTouchHeight(logOpponentNote, 'Opponent Log button height');
        await logOpponentNote.click();
        await expect(log.getByRole('listitem')).toHaveText([
            /Opponent.*<b>x+/, /Opponent.*GOALS \+1/, /Team.*team observation/
        ]);
        expect(await log.evaluate(node => node.scrollWidth)).toBe(await log.evaluate(node => node.clientWidth));
        expect(await page.evaluate(() => window.__trackerCalls.recordEvents.length)).toBe(1);
        const removeOpponentNote = log.getByRole('button', { name: /Remove note.*Opponent/ });
        await expectTouchHeight(log.getByRole('button', { name: /Remove note.*Team/ }), 'Team Remove note button height');
        await expectTouchHeight(removeOpponentNote, 'Opponent Remove note button height');
        await removeOpponentNote.click();
        await expect(page.getByRole('heading', { name: 'Game log · this visit' })).toBeFocused();
        await expect(log.getByRole('listitem')).toHaveCount(2);
        await page.reload();
        await expect(page.getByText('No plays this visit.')).toBeVisible();
        await expect(teamNote).toHaveValue('');
        await expect(opponentNote).toHaveValue('');
    });
}

test('tournament game keeps RSVP, tracking, finalization, and reports on the shared game lifecycle', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gameStatus: 'live',
        gameLiveStatus: 'live',
        gameHomeScore: 4,
        gameAwayScore: 2,
        gameCompetitionType: 'tournament',
        gameTournament: {
            divisionName: '10U Gold',
            bracketName: 'Gold Bracket',
            roundName: 'Championship',
            poolName: 'Pool A'
        }
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=availability'), { waitUntil: 'domcontentloaded' });

    const eventSummaryCard = page.locator('.event-summary-card');
    await waitForScheduleRoute(page, eventSummaryCard.getByRole('heading', { name: 'vs. Falcons' }));
    await expect(page.getByText('10U Gold / Gold Bracket / Championship').first()).toBeVisible();
    await expect(page.getByText(/Pool: Pool A/).first()).toBeVisible();

    const availabilitySection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Availability' }) });
    await availabilitySection.getByRole('button', { name: 'Going', exact: true }).click();
    await expect(page.getByText('2 children marked going.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.rsvps)).toEqual([
        { eventKey: 'game-1-player-1', childId: 'player-1', userId: 'user-1', response: 'going', note: '' },
        { eventKey: 'game-1-player-2', childId: 'player-2', userId: 'user-1', response: 'going', note: '' }
    ]);

    await page.getByRole('button', { name: 'Game', exact: true }).click();
    await page.getByTestId('standard-tracker-launch').click();
    await waitForScheduleRoute(page, page.getByTestId('standard-tracker-grid'));
    await page.getByRole('button', { name: '#7 Pat GOALS add one' }).click();
    await expect(page.getByText('#7 Pat GOALS +1 recorded.')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__trackerCalls.recordEvents[0])).toMatchObject({
        teamId: 'team-1',
        gameId: 'game-1',
        input: {
            text: '#7 Pat GOALS +1',
            undoData: { playerId: 'player-1', statKey: 'goals', value: 1, isOpponent: false }
        }
    });

    await page.getByRole('link', { name: 'Game hub' }).click();
    await waitForScheduleRoute(page, page.getByRole('heading', { name: 'Game hub' }));
    await page.getByRole('button', { name: 'Post-game wrap-up', exact: true }).click();
    await page.getByLabel('Generate AI summary').uncheck();
    await page.getByRole('button', { name: 'Complete wrap-up' }).click();
    await expect(page.getByText('Wrap-up saved without AI summary.')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.wrapup?.[0])).toMatchObject({
        teamId: 'team-1',
        gameId: 'game-1',
        userId: 'user-1',
        payload: { homeScore: 4, awayScore: 2, status: 'completed', liveStatus: 'completed' }
    });

    await page.getByRole('button', { name: 'Report sections', exact: true }).click();
    const reportSections = page.locator('#game-hub-report-panel');
    await expect(reportSections.getByText('Pat helped set the tone early and the team finished strong.')).toBeVisible();
    await expect(reportSections.locator('strong').filter({ hasText: 'Strong start' })).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.gameReport)).toEqual({ teamId: 'team-1', gameId: 'game-1' });
});

for (const width of [390, 1280]) {
    test(`corrects a completed wrap-up without posting at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 900 });
        const localOrigin = new URL(appBaseUrl).origin;
        await page.route('**/*', route => new URL(route.request().url()).origin === localOrigin
            ? route.fallback()
            : route.abort());
        await mockScheduleModules(page, {
            isCoach: true,
            staffManageable: true,
            gameStatus: 'completed',
            gameLiveStatus: 'completed',
            gameHomeScore: 3,
            gameAwayScore: 0,
            scorePublishError: 'Live feed closed'
        });
        await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });
        const wrapup = page.getByRole('button', { name: 'Post-game wrap-up', exact: true });
        await waitForScheduleRoute(page, wrapup);
        await wrapup.click();
        await page.getByLabel('Generate AI summary').uncheck();
        await expect(page.getByLabel('Email recap after save')).not.toBeChecked();
        await page.getByRole('button', { name: 'Final home score up' }).click();
        await page.getByRole('button', { name: 'Run wrap-up again' }).click();
        await expect(page.getByText('Wrap-up saved without AI summary.')).toBeVisible();
        expect(await page.evaluate(() => window.__scheduleCalls.scoreUpdates)).toEqual([
            expect.objectContaining({ payload: expect.objectContaining({ homeScore: 4, awayScore: 0 }) })
        ]);
        expect(await page.evaluate(() => window.__scheduleCalls.wrapup)).toEqual([
            expect.objectContaining({ payload: expect.objectContaining({ homeScore: 4, awayScore: 0 }) })
        ]);
        await expect(page.getByText('4-0', { exact: true }).first()).toBeVisible();
        await page.getByRole('button', { name: 'Run wrap-up again' }).click();
        await expect(page.getByText('Wrap-up saved without AI summary.')).toBeVisible();
        expect(await page.evaluate(() => window.__scheduleCalls.wrapup.at(-1).payload))
            .toMatchObject({ homeScore: 4, awayScore: 0 });
        expect(await page.evaluate(() => window.__scheduleCalls.wrapup.length)).toBe(2);
        expect(await page.evaluate(() => window.__scheduleCalls.liveScoreEvents || [])).toEqual([]);
    });
}

test('calendar day selection opens a visible event picker for multiple events', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { practiceDate: '2030-05-28T19:00:00Z' });
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    const calendarToggle = page.getByRole('link', { name: 'Calendar', exact: true });
    await waitForScheduleRoute(page, mobileScheduleFilter(page));
    await expect(calendarToggle).toBeVisible();
    await calendarToggle.click();
    await page.getByRole('button', { name: /May 2030 28, 2 events/ }).click();

    const picker = page.getByRole('dialog', { name: /Tuesday, May 28/ });
    await expect(picker).toBeVisible();
    await expect(picker.getByText('2 events')).toBeVisible();
    await expect(picker.getByText('vs. Falcons')).toBeVisible();
    await expect(picker.getByText('Practice').first()).toBeVisible();
    await expect(picker.getByText('Open game')).toBeVisible();
    await expect(picker.getByText('Open practice')).toBeVisible();
    expect(await picker.evaluate((node) => window.getComputedStyle(node).position)).toBe('fixed');

    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);

    await page.getByRole('button', { name: /May 2030 28, 2 events/ }).click();
    const pickerAfterEscape = page.getByRole('dialog', { name: /Tuesday, May 28/ });
    await expect(pickerAfterEscape).toBeVisible();
    await pickerAfterEscape.getByLabel('Close calendar events').click({ position: { x: 4, y: 4 } });
    await expect(pickerAfterEscape).toHaveCount(0);

    await page.getByRole('button', { name: /May 2030 28, 2 events/ }).click();
    const pickerForClose = page.getByRole('dialog', { name: /Tuesday, May 28/ });
    await pickerForClose.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(pickerForClose).toHaveCount(0);

    await page.getByRole('button', { name: /May 2030 28, 2 events/ }).click();
    const pickerForNavigation = page.getByRole('dialog', { name: /Tuesday, May 28/ });
    await pickerForNavigation.locator('a').filter({ hasText: 'Open practice' }).click();
    await expect(page).toHaveURL(/#\/schedule\/team-1\/practice-1\?childId=player-1&section=game$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

for (const scope of ['family', 'staff']) {
    for (const width of [390, 1440]) {
        test(`schedule deletion refreshes both child rows in ${scope} at ${width}px`, async ({ page, baseURL }) => {
            await page.setViewportSize({ width, height: 950 });
            await mockScheduleModules(page, { isCoach: true, staffManageable: true });
            await page.goto(appUrl(baseURL, `/schedule?scope=${scope}`), { waitUntil: 'domcontentloaded' });

            const remove = page.getByRole('button', { name: 'Delete game', exact: true });
            await expect(remove.first()).toBeVisible({ timeout: 15000 });
            expect(await remove.first().evaluate((button) => button.closest('a'))).toBeNull();
            await remove.first().click();
            const confirm = page.getByRole('dialog', { name: 'Delete this game?' });
            await expect(confirm).toContainText('Bears');
            await confirm.getByRole('button', { name: 'Keep it' }).click();
            expect(await page.evaluate(() => window.__scheduleCalls.deletions)).toBeUndefined();

            await remove.first().click();
            await confirm.getByRole('button', { name: 'Delete game permanently' }).click();
            await expect(remove).toHaveCount(0);
            await expect(page.getByRole('link').filter({ hasText: 'Falcons' })).toHaveCount(0);
            await expect(page).toHaveURL(new RegExp(`scope=${scope}`));
            expect(await page.evaluate(() => window.__scheduleCalls.deletions)).toEqual([
                { teamId: 'team-1', id: 'game-1', userId: 'user-1' }
            ]);
        });
    }
}

test('web schedule desktop layout stays dense and keeps schedule workflows visible', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await mockScheduleModules(page, { extraUpcomingEvents: 4 });
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    await waitForScheduleRoute(page, page.getByRole('heading', { name: 'Games, practices, RSVP' }));
    await expect(page.locator('.schedule-web-sidebar')).toBeVisible();
    await expect(page.getByText('Family agenda')).toBeVisible();
    await expect(page.getByText('Parent queue')).toBeVisible();
    await expect(page.getByText('Next up')).toBeVisible();
    await expect(page.getByRole('button', { name: 'All Upcoming' })).toBeVisible();
    await expect(page.getByLabel('Player', { exact: true })).toBeVisible();

    const familyRsvp = page.getByRole('region', { name: 'Family RSVP' });
    await expect(familyRsvp.getByRole('button', { name: 'Review RSVPs' })).toBeEnabled();

    const headerHeight = await page.locator('.schedule-header').first().evaluate((node) => node.getBoundingClientRect().height);
    expect(headerHeight).toBeLessThanOrEqual(210);

    const visibleCards = await page.locator('.schedule-event-card').evaluateAll((cards) => cards.filter((card) => {
        const rect = card.getBoundingClientRect();
        return rect.top < window.innerHeight && rect.bottom > 0;
    }).length);
    expect(visibleCards).toBeGreaterThanOrEqual(4);

    const firstCard = page.locator('.schedule-event-card').first();
    await expect(firstCard.getByText('Availability needed')).toBeVisible();
    await expect(firstCard.getByText('1 task open')).toBeVisible();
    await expect(firstCard.getByText('4 seats open')).toBeVisible();
    await expect(firstCard.getByRole('link', { name: 'Game details' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});


for (const [width, householdLocation, variant, location = 'Oak & Étoile #12 East'] of [
    [390, 'Grandparents’ (use side door)', 'separated note'],
    [1280, 'Taylor’s home by the blue mailbox', 'locator note'],
    [390, 'Coach Taylor’s house don’t ring the bell', 'negative instruction'],
    [1280, 'Grandparents’ place where everyone is meeting', 'relative clause'],
    [390, 'Coach Taylor’s house take the gravel driveway all the way to the end', 'take instruction', 'Miller’s #7 North'],
    [390, 'Coach Taylor’s house walk to the back door closest to the garage', 'qualified path', 'Miller’s #7 North'],
    [390, 'Parents’ home walk about ten feet down the driveway', 'distance', 'Miller’s #7 North'],
    [1280, 'Taylor’s house walk up the stairs one at a time', 'manner', 'Miller’s #7 North'],
    [1280, 'Parents’ home walk to the back door first', 'travel path', 'Miller’s #7 North'],
    [390, 'Coach Taylor’s house Go Around Back', 'title-cased motion', 'Miller’s #7 North'],
    [1280, 'Parents’ home Through Back Gate', 'title-cased access', 'Legacy East'],
    [390, 'Miller’s House at Riverbend', 'unnumbered possessive', 'Blue Valley Rec'],
]) {
    test(`app restores directions for named schedule venues at ${width}px (${variant})`, async ({ page, context, baseURL }, testInfo) => {
        await page.setViewportSize({ width, height: 844 });
        const route = appUrl(baseURL, '/schedule');
        const origin = new URL(route).origin;
        const requests = [];
        await page.route('**/*', request => new URL(request.request().url()).origin === origin
            ? request.fallback() : request.abort());
        await context.route('https://www.google.com/maps/search/**', request => {
            requests.push(new URL(request.request().url()).searchParams.get('query'));
            return request.fulfill({ body: 'Local Maps fixture' });
        });
        await mockScheduleModules(page, { gameLocation: location, practiceLocation: householdLocation });
        await page.goto(route, { waitUntil: 'domcontentloaded' });
        const isPhone = width === 390;
        const cards = page.locator(isPhone ? '.schedule-event-row-mobile' : '.schedule-event-card');
        const game = cards.filter({ hasText: 'vs. Falcons' }).first();
        const household = cards.filter({ hasText: householdLocation }).first();
        const directions = card => isPhone ? card.getByRole('button', { name: /Directions to/ })
            : card.getByRole('link', { name: 'Map', exact: true });
        await expect(directions(game)).toBeVisible();
        await expect(household).toBeVisible();
        await expect(directions(household)).toHaveCount(0);
        await expect(game.getByRole('link', { name: 'Forecast' })).toHaveCount(0);
        expect(requests).toEqual([]);
        if (!isPhone) {
            expect(new URL(await directions(game).getAttribute('href')).searchParams.get('query')).toBe(location);
            await expect(directions(game)).toHaveAttribute('rel', 'noreferrer');
        } else {
            await expect(directions(game)).toHaveAccessibleName('Directions to vs. Falcons at ' + location);
        }
        await page.screenshot({ path: testInfo.outputPath('app-schedule-maps.png') });
        const popupPromise = page.waitForEvent('popup');
        await directions(game).click();
        const popup = await popupPromise;
        await expect(popup.getByText('Local Maps fixture')).toBeVisible();
        await popup.close();
        expect(requests).toEqual([location]);
        await expect(page).toHaveURL(route);

        const detailUrl = appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1');
        await page.goto(detailUrl);
        for (let pass = 0; pass < 2; pass++) {
            await expect(page.locator('.event-summary-card').getByRole('heading', { name: 'vs. Falcons' })).toBeVisible();
            if (isPhone) {
                await expect(page.getByRole('link', { name: 'Directions' })).toHaveCount(0);
                await page.getByRole('button', { name: 'Details', exact: true }).click();
            }
            const detailDirections = page.getByRole('link', { name: 'Directions' });
            await expect(detailDirections).toBeVisible();
            expect(new URL(await detailDirections.getAttribute('href')).searchParams.get('query')).toBe(location);
            await expect(page.getByRole('link', { name: 'Forecast' })).toHaveCount(0);
            if (pass === 0) await page.reload();
        }
        expect(requests).toEqual([location]);
    });
}

test('iOS-sized schedule smoke covers list, event nav, and rideshare without overflow', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page);
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    await expect(mobileScheduleFilter(page)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.schedule-web-sidebar')).toBeHidden();
    const mobileActionQueue = page.locator('.schedule-action-queue-mobile');
    await expect(mobileActionQueue.getByText('Needs attention', { exact: true })).toBeVisible();
    const gameHubAction = mobileActionQueue.getByRole('link', { name: /RSVP needed for Pat.*vs\. Falcons/ });
    await expect(gameHubAction).toHaveAttribute('href', /#\/schedule\/team-1\/game-1\?childId=player-1&section=game$/);
    const firstScheduleRow = page.locator('.schedule-event-row-detail').first();
    await expect(firstScheduleRow).toBeVisible();
    const queueBox = await mobileActionQueue.boundingBox();
    const firstRowBox = await firstScheduleRow.boundingBox();
    expect(queueBox && firstRowBox && queueBox.y + queueBox.height <= firstRowBox.y).toBe(true);
    await expect(firstScheduleRow.getByText('1 task open')).toBeVisible();
    await expect(firstScheduleRow.getByText('4 seats open')).toBeVisible();
    const scheduleRowCount = await page.locator('.schedule-event-row-detail').count();
    expect(scheduleRowCount).toBeGreaterThanOrEqual(2);
    expect(scheduleRowCount).toBeLessThanOrEqual(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

    await gameHubAction.click();
    await expect(page).toHaveURL(/#\/schedule\/team-1\/game-1\?childId=player-1&section=game$/);
    await expect(page.getByRole('heading', { name: 'Game hub' })).toBeVisible();

    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.event-summary-card').getByRole('heading', { name: 'vs. Falcons' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Availability', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rideshare', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Rideshare', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Rideshare' })).toBeVisible();
    await expect(page.getByText('Dana Driver')).toBeVisible();
    await expect(page.getByText('Request spot')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('team manager loads and saves a coaches-only game note', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, {
        isAdmin: true,
        staffManageable: true,
        coachesOnlyGameNoteText: 'Watch the weak-side press after halftime.'
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => {
        const noteCalls = await page.evaluate(() => window.__scheduleCalls?.coachesOnlyGameNotes || []);
        return {
            moduleLoads: await page.evaluate(() => window.__scheduleCalls?.coachesOnlyGameNotesModuleLoads || 0),
            hasOnlyExpectedLoads: noteCalls.length > 0 && noteCalls.every((call) => (
                call.action === 'load'
                && call.teamId === 'team-1'
                && call.gameId === 'game-1'
                && call.userId === 'user-1'
                && call.sharedGamePath === ''
            )),
            pageErrors: [...pageErrors]
        };
    }).toEqual({
        moduleLoads: 1,
        hasOnlyExpectedLoads: true,
        pageErrors: []
    });
    expect(pageErrors).toEqual([]);

    const panel = page.getByTestId('coaches-only-game-notes-panel');
    await expect(panel).toBeVisible();
    const notes = panel.getByLabel('Coaches-only notes', { exact: true });
    await expect(notes).toHaveValue('Watch the weak-side press after halftime.');

    await notes.fill('Switch to zone if the press starts trapping Pat.');
    await panel.getByRole('button', { name: 'Save private note', exact: true }).click();

    await expect(panel.getByRole('status')).toHaveText('Private note saved.');
    await expect.poll(() => page.evaluate(() => (
        window.__scheduleCalls?.coachesOnlyGameNotes?.filter((call) => call.action === 'save') || []
    ))).toEqual([{
        action: 'save',
        teamId: 'team-1',
        gameId: 'game-1',
        userId: 'user-1',
        text: 'Switch to zone if the press starts trapping Pat.',
        sharedGamePath: ''
    }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('parent non-manager cannot see or call coaches-only game notes', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mockScheduleModules(page, {
        coachesOnlyGameNoteText: 'This private note must not load for a parent.'
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => ({
        moduleLoads: await page.evaluate(() => window.__scheduleCalls?.coachesOnlyGameNotesModuleLoads || 0),
        noteCalls: await page.evaluate(() => window.__scheduleCalls?.coachesOnlyGameNotes || []),
        pageErrors: [...pageErrors]
    })).toEqual({
        moduleLoads: 1,
        noteCalls: [],
        pageErrors: []
    });
    expect(pageErrors).toEqual([]);

    await expect(page.getByRole('heading', { name: 'Game hub' })).toBeVisible();
    await expect(page.getByTestId('coaches-only-game-notes-panel')).toHaveCount(0);
    expect(await page.evaluate(() => window.__scheduleCalls.coachesOnlyGameNotes)).toEqual([]);
});

test('iOS-sized Game hub deep link opens and positions Live chat without an accordion tap', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page);
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game&panel=chat'), { waitUntil: 'domcontentloaded' });

    const chatPanel = page.getByTestId('live-game-chat-panel');
    await waitForScheduleRoute(page, chatPanel);
    await expect(page.getByRole('button', { name: 'Live chat', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'Open Live chat tool' })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.chatSubscriptions)).toEqual([
        { teamId: 'team-1', gameId: 'game-1' }
    ]);
    await expect(page).toHaveURL(/#\/schedule\/team-1\/game-1\?childId=player-1&section=game&panel=chat$/);

    await expect.poll(async () => {
        const navBox = await page.locator('.event-nav-mobile').boundingBox();
        const panelBox = await page.locator('#game-hub-chat-panel').boundingBox();
        if (!navBox || !panelBox) return false;
        return panelBox.y >= navBox.y + navBox.height - 1 && panelBox.y < 844 - 80;
    }).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

for (const { width, blockPopup } of [
    { width: 1280, blockPopup: false },
    { width: 390, blockPopup: false },
    { width: 1280, blockPopup: true }
]) {
    test(`Watch live at ${width}px with popups ${blockPopup ? 'blocked' : 'allowed'}`, async ({ page, context, baseURL }) => {
        const hubUrl = appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game');
        const overlayUrl = 'https://allplays.ai/live-game-overlay.html?teamId=team-1&gameId=game-1';
        const requests = [];
        // Context routing sees the initial popup navigation. Do not access live services.
        await context.route('**/*', (route) => {
            const url = route.request().url();
            if (new URL(url).origin === new URL(hubUrl).origin) return route.continue();
            if (!url.startsWith('https://allplays.ai/live-game-overlay.html?')) return route.abort();
            requests.push({ url, referer: route.request().headers().referer });
            return new Promise((resolve) => setTimeout(resolve, 500))
                .then(() => route.fulfill({ contentType: 'text/html', body: '<h1>Local overlay fixture</h1>' }));
        });
        await page.setViewportSize({ width, height: 844 });
        await mockScheduleModules(page, { isCoach: true, staffManageable: true, blockPopup, gameDate: '2026-05-20T12:00:00Z' });
        await page.goto(hubUrl, { waitUntil: 'domcontentloaded' });
        const startClock = page.getByRole('button', { name: 'Start clock', exact: true });
        await waitForScheduleRoute(page, startClock);
        await startClock.click();
        const pauseClock = page.getByRole('button', { name: 'Pause clock', exact: true });
        await expect(pauseClock).toBeVisible();
        const originalUrl = page.url();

        const watch = page.getByRole('button', { name: 'Watch live', exact: true });
        if (blockPopup) {
            await watch.click();
            await expect(page).toHaveURL(overlayUrl);
            await expect(page.getByRole('heading', { name: 'Local overlay fixture' })).toBeVisible();
            expect(context.pages()).toEqual([page]);
            expect(requests.map(({ url }) => url)).toEqual([overlayUrl]);
        } else {
            const [overlay] = await Promise.all([page.waitForEvent('popup'), watch.click()]);
            await expect(overlay).toHaveURL(overlayUrl);
            await expect(overlay.getByRole('heading', { name: 'Local overlay fixture' })).toBeVisible();
            expect(await overlay.evaluate(() => window.opener)).toBeNull();
            expect(context.pages()).toHaveLength(2);
            await expect(page).toHaveURL(originalUrl);
            await pauseClock.click();
            await expect(startClock).toBeVisible();
            expect(requests).toEqual([{ url: overlayUrl, referer: undefined }]);
        }
    });
}

test('mobile game-day score tray stays above the bottom nav while deeper panels scroll', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gameDate: '2026-05-20T12:00:00Z',
        committedLifecycle: { liveStatus: 'live' },
        gameStatus: 'live',
        gameLiveStatus: 'live',
        gameHomeScore: 4,
        gameAwayScore: 2
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });

    const tray = page.getByRole('region', { name: 'Mobile live score controls' });
    await waitForScheduleRoute(page, tray);
    await expect(tray).toBeVisible();
    await expect(tray.getByText('4-2')).toBeVisible();

    const bottomNav = page.locator('nav[aria-label="Primary navigation"]').last();
    const [trayBox, navBox] = await Promise.all([tray.boundingBox(), bottomNav.boundingBox()]);
    expect(trayBox?.bottom || 0).toBeLessThanOrEqual((navBox?.y || 0) + 1);
    expect(await tray.evaluate((node) => window.getComputedStyle(node).position)).toBe('fixed');

    await page.getByRole('button', { name: 'Report sections', exact: true }).click();
    await page.getByRole('button', { name: 'Live chat', exact: true }).scrollIntoViewIfNeeded();
    await expect(tray).toBeVisible();

    const homeIncrease = tray.getByRole('button', { name: 'Sticky home score up' });
    const homeIncreaseBox = await homeIncrease.boundingBox();
    expect(homeIncreaseBox?.height || 0).toBeGreaterThanOrEqual(44);
    await homeIncrease.click();

    await expect(tray.getByText('5-2')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Save score/ })).toHaveCount(0);
    await expect(tray.getByText('Autosaving score change…')).toBeVisible();
    await expect(tray.getByText('Score autosaved and posted to live play-by-play.')).toBeVisible({ timeout: 3000 });
    expect(await page.evaluate(() => window.__scheduleCalls.scoreUpdates)).toEqual([
        { teamId: 'team-1', gameId: 'game-1', payload: { homeScore: 5, awayScore: 2, scoreUpdatedBy: 'user-1' } }
    ]);
    expect(await page.evaluate(() => window.__scheduleCalls.liveScoreEvents)).toHaveLength(1);
});

test('a live score autosave posts once to the original game after leaving the hub', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gameDate: '2026-05-20T12:00:00Z',
        gameStatus: 'live',
        gameLiveStatus: 'live',
        gameHomeScore: 4,
        gameAwayScore: 2,
        deferScoreSave: true
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });
    const tray = page.getByRole('region', { name: 'Mobile live score controls' });
    await waitForScheduleRoute(page, tray);
    await tray.getByRole('button', { name: 'Sticky home score up' }).click();
    await page.waitForFunction(() => typeof window.finishScheduleScoreSave === 'function');

    await page.evaluate(() => { window.location.hash = '/schedule'; });
    await expect(page.getByRole('heading', { name: 'Schedule', exact: true })).toBeVisible();
    await expect(tray).toHaveCount(0);
    await page.evaluate(() => window.finishScheduleScoreSave());

    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.liveScoreEvents)).toEqual([
        { teamId: 'team-1', gameId: 'game-1', payload: { homeScore: 5, awayScore: 2, previousHomeScore: 4, previousAwayScore: 2, userId: 'user-1' } }
    ]);
    expect(await page.evaluate(() => window.__scheduleCalls.scoreUpdates)).toEqual([
        { teamId: 'team-1', gameId: 'game-1', payload: { homeScore: 5, awayScore: 2, scoreUpdatedBy: 'user-1' } }
    ]);
});

test('substitution live logs survive delayed helper initialization', async ({ page, baseURL }) => {
    const errors = captureUnexpectedPageErrors(page);
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = {
            firebase: { apiKey: 'demo-api-key', authDomain: 'demo-allplays.firebaseapp.com', projectId: 'demo-allplays', messagingSenderId: '1234567890', appId: '1:1234567890:web:allplayssmoke' },
            appCheck: { enabled: false },
            diamondScorebookUiEnabled: false
        };
    });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gamePlan: { formationId: 'basketball-5v5', numPeriods: 4, periodDuration: 8, lineups: { 'Q1-pg': 'player-1' }, isPublished: true },
        liveEvents: [{ eventId: 'score-1', type: 'score_update', description: 'Bears 2 - Wolves 0', createdAt: '2026-05-20T11:00:00Z' }]
    });
    let releaseHelper;
    const helperGate = new Promise((resolve) => { releaseHelper = resolve; });
    let helperRequested = false;
    await page.route(/\/src\/lib\/adapters\/legacyScheduleHelpers\.ts(\?.*)?$/, async (route) => {
        helperRequested = true;
        await helperGate;
        await route.continue();
    });
    try {
        await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });
        await expect(async () => {
            expect(errors).toEqual([]);
            await expect(page.getByRole('button', { name: 'Live substitutions', exact: true })).toBeVisible({ timeout: 1000 });
        }).toPass({ timeout: 10000 });
        await page.getByRole('button', { name: 'Live substitutions', exact: true }).click({ timeout: 3000 });
        await expect.poll(() => helperRequested).toBe(true);
        expect(errors).toEqual([]);
        await expect(page.getByText('Bears 2 - Wolves 0', { exact: true })).toBeVisible();
        releaseHelper();
        await expect(page.getByRole('combobox', { name: 'Out', exact: true })).toBeEnabled();
        expect(errors).toEqual([]);
        await expect(page.getByText('Bears 2 - Wolves 0', { exact: true })).toBeVisible();
    } finally {
        releaseHelper();
    }
});

test('landscape mobile shell keeps the game-day score tray fixed above navigation', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gameStatus: 'live',
        gameLiveStatus: 'live',
        gameHomeScore: 4,
        gameAwayScore: 2
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });

    const tray = page.getByRole('region', { name: 'Mobile live score controls' });
    await waitForScheduleRoute(page, tray);
    await expect(tray).toBeVisible();

    const bottomNav = page.locator('nav[aria-label="Primary navigation"]').last();
    const [trayBox, navBox] = await Promise.all([tray.boundingBox(), bottomNav.boundingBox()]);
    expect(trayBox?.bottom || 0).toBeLessThanOrEqual((navBox?.y || 0) + 1);
    expect(await tray.evaluate((node) => window.getComputedStyle(node).position)).toBe('fixed');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(tray).toHaveCount(0);
});

test('iOS-sized staff schedule keeps tools collapsed below the event list', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { isCoach: true, staffManageable: true });
    await page.goto(appUrl(baseURL, '/schedule?scope=staff'), { waitUntil: 'domcontentloaded' });

    await expect(mobileScheduleFilter(page)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.schedule-event-row-detail').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Manage schedule/ })).toBeVisible();
    await expect(page.getByText('Add external calendar')).toHaveCount(0);
    await expect(page.getByText('Draft schedule with AI')).toHaveCount(0);
    await expect(page.getByText('Import schedule CSV')).toHaveCount(0);

    await page.getByRole('button', { name: /Manage schedule/ }).click();
    await expect(page.getByText('Add external calendar')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Manage the whole schedule in chat' })).toBeVisible();
    const importLink = page.getByRole('link', { name: 'Manage with AI' });
    await expect(importLink).toBeVisible();
    await expect(importLink).toHaveAttribute('href', /\/ai\?.*newChat=1.*intent=schedule-import/);
    await expect(page.getByText('Draft schedule with AI')).toHaveCount(0);
    await expect(page.getByText('Import schedule CSV')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

for (const width of [390, 1280]) {
    test.describe(`Single-game tracker inventory at ${width}px`, () => {
        test.use({ timezoneId: 'America/Los_Angeles' });
        test('gates the first submit, retries from failure and confirms a backdated game', async ({ page, baseURL }) => {
            await page.setViewportSize({ width, height: 844 });
            const url = appUrl(baseURL, width === 390 ? '/schedule?scope=staff&staffTools=1&staffSection=add' : '/schedule');
            await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
                ? route.fallback() : route.abort());
            const errors = captureUnexpectedPageErrors(page);
            await mockScheduleModules(page, {
                isCoach: true, staffManageable: true, holdTrackerLookup: true, emptySchedule: width === 390
            });
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            if (width !== 390) await page.getByRole('button', { name: /Manage schedule/ }).click();
            const game = page.getByRole('region', { name: 'Create game' });
            const opponent = game.getByLabel('Opponent');
            const tracker = game.getByLabel('Tracker config');
            const submit = game.getByRole('button', { name: 'Create game', exact: true });
            const confirm = game.getByRole('button', { name: 'Create game anyway' });
            const retry = game.getByRole('button', { name: 'Retry' });

            await expect(tracker).toBeDisabled();
            await expect(submit).toBeDisabled();
            await opponent.fill('Fixture visitors');
            await game.getByLabel('Starts').fill('2026-05-19T23:30');
            await game.getByLabel('Ends').fill('2026-05-20T01:00');
            await game.getByLabel('Arrival').fill('2026-05-19T23:00');
            await game.getByLabel('Location').fill('Fixture court');
            await game.getByLabel('Notes').fill('Fixture note');
            await game.getByLabel('Home / away').selectOption('away');
            await game.getByLabel('Competition').selectOption('tournament');
            await game.getByLabel('Counts toward season record').uncheck();
            await opponent.press('Enter');
            await expect(confirm).toHaveCount(0);

            await page.waitForFunction(() => typeof window.finishTrackerLookup === 'function');
            await page.evaluate(() => window.finishTrackerLookup('offline'));
            await expect(game.getByRole('alert')).toHaveText('Could not load tracker configs.');
            await expect(submit).toBeDisabled();
            await retry.focus();
            await retry.press('Enter');
            await expect(retry).toBeFocused();
            await page.evaluate(() => window.finishTrackerLookup([]));
            await expect(game.getByRole('status')).toHaveText('No tracker configs found.');
            await expect(submit).toBeEnabled();
            await opponent.press('Enter');
            await expect(confirm).toBeEnabled();

            await retry.click();
            await expect(confirm).toBeDisabled();
            await opponent.press('Enter');
            expect(await page.evaluate(() => window.__scheduleCalls.gameCreates || [])).toEqual([]);
            await page.evaluate(() => window.finishTrackerLookup([
                { id: 'a', name: 'Same' }, { id: 'b', name: 'Same' }, { id: 'c', name: 'Same (a)' }
            ]));
            await expect(tracker).toHaveValue('');
            await tracker.selectOption('b');
            await expect(tracker.locator('option:checked')).toHaveText('Same (b)');
            await expect(game.getByRole('status')).toHaveText('Selected: Same (b).');
            await confirm.click();
            await expect.poll(() => page.evaluate(() => {
                const form = window.__scheduleCalls.gameCreates?.[0]?.form;
                return form && JSON.parse(JSON.stringify(form));
            })).toMatchObject({
                opponent: 'Fixture visitors', location: 'Fixture court', notes: 'Fixture note',
                startDate: '2026-05-20T06:30:00.000Z', endDate: '2026-05-20T08:00:00.000Z', arrivalTime: '2026-05-20T06:00:00.000Z',
                isHome: false, competitionType: 'tournament', countsTowardSeasonRecord: false, statTrackerConfigId: 'b'
            });
            await expect(page.getByText('Game created and schedule refreshed.')).toBeVisible();
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
            expect(errors).toEqual([]);
        });
    });
}

test('iOS-sized staff schedule submits every row in a multi-game tournament block', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { isCoach: true, staffManageable: true, failFirstTournamentLookup: true });
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    await expect(mobileScheduleFilter(page)).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: /Manage schedule/ }).click();
    await page.getByRole('button', { name: 'New tournament block' }).click();

    await expect(page.getByRole('heading', { name: 'Add tournament for Bears' })).toBeVisible();
    await page.getByLabel('Tournament division').fill('10U Gold');
    await page.getByLabel('Tournament bracket').fill('Gold Bracket');
    await page.getByLabel('Tournament round').fill('Semifinal');
    await page.getByLabel('Tournament pool').fill('Pool A');
    await page.getByLabel('Game 1 opponent').fill('Tigers');
    await page.getByLabel('Game 1 location').fill('Main Gym');

    await page.getByRole('button', { name: 'Add another game' }).click();
    await expect(page.getByText('Game 2')).toBeVisible();
    await page.getByLabel('Game 2 opponent').fill('Lions');
    await page.getByLabel('Game 2 location').fill('Field 2');
    await page.getByRole('button', { name: 'Retry tracker lookup' }).click();
    await page.getByLabel('Game 2 tracker config').selectOption('tracker-config-1');
    await expect(page.getByLabel('Game 1 opponent')).toHaveValue('Tigers');
    await expect(page.getByLabel('Game 2 opponent')).toHaveValue('Lions');
    expect(await page.evaluate(() => window.__scheduleCalls.tournamentLookups)).toBe(2);
    expect(await page.evaluate(() => window.__scheduleCalls.tournamentCreates || [])).toEqual([]);
    await page.getByRole('button', { name: 'Create tournament', exact: true }).click();

    await expect.poll(async () => page.evaluate(() => {
        const call = window.__scheduleCalls?.tournamentCreates?.[0];
        return call ? {
            teamId: call.teamId,
            opponents: call.form.games.map((game) => game.opponent),
            locations: call.form.games.map((game) => game.location),
            configs: call.form.games.map((game) => game.statTrackerConfigId)
        } : null;
    })).toEqual({
        teamId: 'team-1',
        opponents: ['Tigers', 'Lions'],
        locations: ['Main Gym', 'Field 2'],
        configs: ['', 'tracker-config-1']
    });
    await expect(page.getByText('Tournament created and schedule refreshed.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Add tournament for Bears' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

for (const width of [390, 1280]) {
    test.describe(`Tournament review at ${width}px`, () => {
        test.use({ timezoneId: 'America/Los_Angeles' });
        test(`past tournament starts require separate confirmation at ${width}px`, async ({ page, baseURL }) => {
            const desktop = width === 1280;
            const url = appUrl(baseURL, '/schedule');
            await page.setViewportSize({ width, height: 844 });
            await installVisualNetworkGuard(page, url);
            await mockScheduleModules(page, { isCoach: true, staffManageable: true, rejectTournament: desktop });
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            await page.getByRole('button', { name: /Manage schedule/ }).click();
            await page.getByRole('button', { name: 'New tournament block' }).click();
            const dialog = page.getByRole('dialog', { name: 'Create tournament block' });
            const review = dialog.getByRole('button', { name: 'Create tournament', exact: true });
            const confirm = dialog.getByRole('button', { name: 'Create tournament anyway' });
            const calls = () => page.evaluate(() => window.__scheduleCalls.tournamentCreates || []);
            await review.click();
            await expect(dialog.getByText('Tournament division is required.').first()).toBeVisible();
            await expect(confirm).toHaveCount(0);
            await dialog.getByLabel('Tournament division').fill('10U');
            await dialog.getByLabel('Tournament bracket').fill('Gold');
            await dialog.getByLabel('Tournament round').fill('Semifinal');
            await dialog.getByLabel('Game 1 opponent').fill('Tigers');
            await dialog.getByLabel('Game 1 starts').fill('2026-05-19T23:55');
            await dialog.getByLabel('Game 1 ends').fill('2026-05-20T01:00');
            await dialog.getByRole('button', { name: 'Add another game' }).click();
            await dialog.getByLabel('Game 2 opponent').fill('Lions');
            if (desktop) await dialog.getByLabel('Game 2 starts').fill('2026-05-19T18:30');
            if (!desktop) await review.dblclick();
            await dialog.getByLabel('Game 1 opponent').press('Enter');
            await dialog.getByLabel('Game 1 opponent').press('Enter');
            const alert = dialog.getByRole('alert');
            await expect(alert).toContainText('Game 1 (May 19, 2026, 11:55 PM)');
            if (desktop) await expect(alert).toContainText('Game 2 (May 19, 2026, 6:30 PM)');
            else await expect(alert).not.toContainText('Game 2');
            expect(await calls()).toEqual([]);
            expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
            await confirm.press('Enter');
            const attempts = await calls();
            expect(attempts).toHaveLength(1);
            expect(attempts[0].form.games[0].startDate.toISOString()).toBe('2026-05-20T06:55:00.000Z');
            expect(attempts[0].form.games.map((game) => game.opponent)).toEqual(['Tigers', 'Lions']);
            if (desktop) {
                await expect(dialog.getByText('Tournament save denied.')).toBeVisible();
                await review.click();
                await expect(confirm).toBeVisible();
                expect(await calls()).toHaveLength(1);
            } else {
                await expect(page.getByText('Tournament created and schedule refreshed.')).toBeVisible();
                await expect(dialog).toHaveCount(0);
            }
        });
    });
}

test('Android-sized schedule smoke covers practice packet and More workflow without overflow', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await mockScheduleModules(page);
    await page.goto(appUrl(baseURL, '/schedule/team-1/practice-1?childId=player-1'), { waitUntil: 'domcontentloaded' });

    await waitForScheduleRoute(page, page.locator('.event-summary-card'));
    await expect(page.getByRole('button', { name: 'Practice packet ready, review packet' })).toBeVisible();

    await page.getByRole('button', { name: 'Practice packet ready, review packet' }).click();
    await expect(page.getByRole('heading', { name: 'Practice hub' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Packet ready' })).toBeVisible();
    await expect(page.getByText('Ball Mastery')).toBeVisible();
    await expect(page.getByText('Passing Wall')).toBeVisible();
    await page.getByRole('button', { name: 'Mark complete: Pat' }).click();
    await expect(page.getByText('Pat marked complete.')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

for (const width of [390, 1280]) {
    test('packet status uses the recovered family order at ' + width, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockScheduleModules(page);
        await page.addInitScript(() => {
            window.__recoverSibling = true;
            window.__familyIncomplete = true;
        });
        await page.goto(appUrl(baseURL, '/schedule/team-1/practice-1' + (width === 390 ? '?section=game' : '')));
        if (width === 1280) await page.getByRole('button', { name: 'More, packet ready', exact: true }).first().click();
        const panel = page.locator('#practice-packet-panel');
        await expect(panel.getByText('Pat: Needs completion')).toBeVisible();
        await expect(panel.getByRole('button', { name: /Mark complete:/ })).toHaveCount(0);
        await page.evaluate(() => { window.__familyIncomplete = false; });
        await panel.getByRole('button', { name: 'Retry' }).click();
        await expect(panel.getByText('0/2')).toBeVisible();
        await expect(panel.getByRole('button', { name: 'Mark complete: Alex' })).toBeEnabled();
        expect(await page.evaluate(() => window.__scheduleCalls.packets.every(call => call.action === 'load'))).toBe(true);
    });

    test('packet status waits for complete detail on a cold link at ' + width, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockScheduleModules(page);
        await page.addInitScript(() => { window.__familyIncomplete = true; });
        await page.goto(appUrl(baseURL, '/schedule/team-1/practice-1?section=game'));
        const panel = page.locator('#practice-packet-panel');
        await expect(panel.getByText('Pat: Needs completion')).toBeVisible();
        await expect(panel.getByRole('button', { name: /Mark complete:/ })).toHaveCount(0);
        await expect(panel.getByText('0/1')).toHaveCount(0);
        await page.evaluate(() => { window.__familyIncomplete = false; });
        await panel.getByRole('button', { name: 'Retry' }).click();
        await expect(panel.getByRole('button', { name: 'Mark complete: Pat' })).toBeEnabled();
        expect(await page.evaluate(() => window.__scheduleCalls.packets.every(call => call.action === 'load'))).toBe(true);
    });

    test('packet status refreshes incomplete detail at ' + width, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockScheduleModules(page);
        await page.addInitScript(() => { window.__familyIncomplete = true; });
        await page.goto(appUrl(baseURL, '/schedule/team-1/practice-1?childId=player-1&section=game'));
        const panel = page.locator('#practice-packet-panel');
        await expect(panel.getByText('Status unavailable')).toBeVisible();
        await expect(panel.getByText('Needs completion')).toBeVisible();
        await expect(panel.getByText('0/1')).toHaveCount(0);
        await page.evaluate(() => { window.__familyIncomplete = false; });
        await panel.getByRole('button', { name: 'Retry' }).click();
        await expect(panel.getByText('0/1')).toBeVisible();
        await expect(panel.getByRole('button', { name: 'Retry' })).toHaveCount(0);
        expect(await page.evaluate(() => window.__scheduleCalls.packets.every(call => call.action === 'load'))).toBe(true);
    });

    test('packet status retry and confirmation at ' + width, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 900 });
        await mockScheduleModules(page);
        await page.addInitScript(() => { window.__packetFailure = true; });
        await page.goto(appUrl(baseURL, '/schedule/team-1/practice-1?childId=player-1&section=game'));
        const panel = page.locator('#practice-packet-panel');
        await expect(panel.getByText('Unable to load the practice packet.')).toBeVisible();
        await page.evaluate(() => { window.__packetFailure = false; window.__unavailable = ['player-1']; });
        const retry = panel.getByRole('button', { name: 'Retry' });
        await retry.focus();
        await expect(retry).toBeFocused();
        await retry.press('Enter');
        await expect(panel.getByRole('status').filter({ hasText: 'Status unavailable' })).toBeVisible();
        await expect(panel.getByText('Needs completion')).toHaveCount(0);
        await expect(panel.getByRole('button', { name: 'Mark complete: Pat' })).toBeEnabled();
        await page.evaluate(() => { window.__unavailable = []; });
        await retry.click();
        await expect(panel.getByText('Needs completion')).toBeVisible();
        await panel.getByRole('button', { name: 'Mark complete: Pat' }).click();
        await expect(panel.getByText('Packet completed')).toBeVisible();
        await expect(panel.getByText('Pat marked complete.')).toBeVisible();
        await page.getByRole('button', { name: 'More, packet ready', exact: true }).first().click();
        await page.getByRole('button', { name: 'Practice packet ready, review packet' }).click();
        await expect(panel.getByText('Packet completed')).toBeVisible();
        await page.evaluate(() => { window.__packetEmpty = true; });
        await page.getByRole('button', { name: 'Availability', exact: true }).click();
        await expect(panel).toHaveCount(0);
        await page.getByRole('button', { name: 'Practice packet ready, review packet' }).click();
        await expect(panel.getByText('No packet posted yet')).toBeVisible();
        await expect(panel.getByText(/marked complete/)).toHaveCount(0);
    });
}

test('ended schedule event shows read-only availability', async ({ page, baseURL }) => {
    await mockScheduleModules(page, { gameDate: '2026-05-19T18:00:00Z' });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=availability'), { waitUntil: 'domcontentloaded' });

    await expect(page.locator('.event-summary-card').getByText('Event ended', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Availability' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Going', exact: true })).toHaveCount(0);
    await expect(page.getByText('Availability needed', { exact: true })).toHaveCount(0);
});

test('app schedule event detail exposes parent actions and RSVP', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, {
        gameStatus: 'completed',
        gameLiveStatus: 'completed',
        gameHomeScore: 4,
        gameAwayScore: 2
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=availability'), { waitUntil: 'domcontentloaded' });

    const eventSummaryCard = page.locator('.event-summary-card');
    await expect(eventSummaryCard.getByRole('heading', { name: 'vs. Falcons' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Pat · Bears')).toBeVisible();
    await expect(page.getByText('Availability needed')).toBeVisible();
    await expect(page.getByText('Are Pat and Sam going?')).toBeVisible();
    await expect(page.getByText('Needs attention', { exact: true })).toBeVisible();
    await expect(page.getByText('Review assignments')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Availability' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
    const eventSummaryBox = await page.locator('.event-summary-card').boundingBox();
    const eventNavBox = await page.locator('.event-section-nav').boundingBox();
    expect(eventSummaryBox?.height || 0).toBeLessThanOrEqual(220);
    expect(eventNavBox?.y || 0).toBeLessThanOrEqual(360);

    await page.getByRole('button', { name: 'Rideshare', exact: true }).click();
    const rideshareSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Rideshare' }) });
    await expect(rideshareSection.getByText('Seats open')).toBeVisible();
    await expect(rideshareSection.getByText('4', { exact: true }).first()).toBeVisible();
    await expect(rideshareSection.getByText('Dana Driver')).toBeVisible();
    await expect(rideshareSection.getByText('Leaving from the school lot')).toBeVisible();
    await expect(rideshareSection.getByText('Pat Parent')).toBeVisible();
    await expect(rideshareSection.getByText('Taylor')).toBeVisible();
    await expect(rideshareSection.locator('article').filter({ hasText: 'Dana Driver' }).getByRole('button', { name: 'Close' })).toHaveCount(0);
    await expect(rideshareSection.locator('article').filter({ hasText: 'Dana Driver' }).getByRole('button', { name: 'Confirm' })).toHaveCount(0);

    await rideshareSection.locator('article').filter({ hasText: 'Dana Driver' }).getByRole('button', { name: 'Request spot' }).click();
    await expect(rideshareSection.getByText('Ride requested for Pat.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.rideshare.some((call) => call.action === 'request' && call.offerId === 'offer-away' && call.childId === 'player-1'))).toBe(true);
    await expect(rideshareSection.getByText('Your request for Pat: pending')).toBeVisible();
    await rideshareSection.locator('article').filter({ hasText: 'Dana Driver' }).getByRole('button', { name: 'Cancel' }).click();
    await expect(rideshareSection.getByText('Ride request cancelled.')).toBeVisible();

    await rideshareSection.locator('article').filter({ hasText: 'Pat Parent' }).getByRole('button', { name: 'Confirm' }).click();
    await expect(rideshareSection.getByText('Ride request confirmed.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.rideshare.some((call) => call.action === 'decision' && call.offerId === 'offer-own' && call.status === 'confirmed'))).toBe(true);

    await rideshareSection.getByRole('button', { name: 'Offer Ride' }).click();
    await rideshareSection.getByLabel('Seats').fill('4');
    await rideshareSection.getByLabel('Direction').selectOption('round-trip');
    await rideshareSection.getByLabel('Note').fill('Leaving after the team talk');
    await rideshareSection.getByRole('button', { name: 'Save' }).click();
    await expect(rideshareSection.getByText('Ride offer saved.')).toBeVisible();
    await expect(rideshareSection.getByText('Leaving after the team talk')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.rideshare.some((call) => call.action === 'create' && call.input.seatCapacity === 4 && call.input.direction === 'round-trip'))).toBe(true);

    await page.getByRole('button', { name: 'Availability', exact: true }).click();
    const availabilitySection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Availability' }) });
    await expect(availabilitySection.getByRole('heading', { name: 'Availability' })).toBeVisible();
    await expect(availabilitySection.getByText('Dana Parent')).toBeVisible();
    await availabilitySection.getByRole('button', { name: 'Add note' }).click();
    await availabilitySection.getByLabel('Availability note').fill('Arriving after school pickup.');
    await availabilitySection.getByRole('button', { name: 'Going' }).click();
    expect(await page.evaluate(() => window.__scheduleCalls.rsvps)).toEqual([
        { eventKey: 'game-1-player-1', childId: 'player-1', userId: 'user-1', response: 'going', note: 'Arriving after school pickup.' },
        { eventKey: 'game-1-player-2', childId: 'player-2', userId: 'user-1', response: 'going', note: 'Arriving after school pickup.' }
    ]);
    await expect(page.getByText('2 children marked going.')).toBeVisible();

    await page.getByRole('button', { name: 'Assignments', exact: true }).click();
    const assignmentsSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assignments' }) });
    await expect(assignmentsSection.getByText('4 posted · 1 open')).toBeVisible();
    await expect(assignmentsSection.getByText('Snacks')).toBeVisible();
    await expect(assignmentsSection.getByText('Drinks')).toBeVisible();
    await expect(assignmentsSection.getByText('You')).toBeVisible();
    await expect(assignmentsSection.getByText('Scorebook: Jamie')).toHaveCount(0);
    await expect(assignmentsSection.getByRole('button', { name: 'Show filled assignments (2)' })).toBeVisible();
    await assignmentsSection.getByRole('button', { name: 'Show filled assignments (2)' }).click();
    await expect(assignmentsSection.getByText('Setup')).toBeVisible();
    await expect(assignmentsSection.getByText('Taylor')).toBeVisible();
    await expect(assignmentsSection.getByText('Scorebook: Jamie')).toBeVisible();
    await assignmentsSection.locator('article').filter({ hasText: 'Snacks' }).getByRole('button', { name: 'Sign up' }).click();
    await expect(assignmentsSection.getByText('Snacks claimed.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.assignments.some((call) => call.action === 'claim' && call.role === 'Snacks'))).toBe(true);
    await expect(assignmentsSection.locator('article').filter({ hasText: 'Snacks' }).getByText('You')).toBeVisible();
    await assignmentsSection.locator('article').filter({ hasText: 'Snacks' }).getByRole('button', { name: 'Release' }).click();
    await expect(assignmentsSection.getByText('Snacks released.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.assignments.some((call) => call.action === 'release' && call.role === 'Snacks'))).toBe(true);

    await page.getByRole('button', { name: 'Game', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Game hub' })).toBeVisible();
    const reportPanelToggle = page.getByRole('button', { name: 'Report sections', exact: true });
    await expect(reportPanelToggle).toBeVisible();
    await reportPanelToggle.click();
    await expect(page.getByText('Pat helped set the tone early and the team finished strong.')).toBeVisible();
    const reportSections = page.locator('#game-hub-report-panel');
    await expect(reportSections.locator('strong').filter({ hasText: 'Strong start' })).toBeVisible();
    await expect(reportSections.getByText('**Strong start**')).toHaveCount(0);
    await expect(reportSections.locator('li').filter({ hasText: 'Shared the ball well' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Team chat/ })).toHaveCount(0);
    const replayUrl = 'https://allplays.ai/live-game-overlay.html?teamId=team-1&gameId=game-1&replay=true';
    await page.context().route(replayUrl, (route) => route.fulfill({ body: 'Replay overlay' }));
    const [replay] = await Promise.all([
        page.waitForEvent('popup'),
        page.getByRole('button', { name: 'Watch replay' }).click()
    ]);
    await expect(replay).toHaveURL(replayUrl);
    await replay.close();
    await page.getByRole('button', { name: 'Share replay' }).click();
    expect(await page.evaluate(() => window.__sharedPayloads[0]?.url)).toBe('https://share.allplays.ai/watch?teamId=team-1&gameId=game-1&replay=true&overlay=true');
    expect(await page.evaluate(() => window.__sharedPayloads[0]?.text)).toContain('https://share.allplays.ai/watch?teamId=team-1&gameId=game-1&replay=true&overlay=true');
    await expect(page.getByRole('button', { name: 'Open report', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Share match report' }).click();
    expect(await page.evaluate(() => window.__sharedPayloads[1]?.url)).toBe('https://share.allplays.ai/report?teamId=team-1&gameId=game-1');
    expect(await page.evaluate(() => window.__sharedPayloads[1]?.text)).toContain('https://share.allplays.ai/report?teamId=team-1&gameId=game-1');
    expect(await page.evaluate(() => window.__scheduleCalls.gameReport)).toEqual({ teamId: 'team-1', gameId: 'game-1' });
    await page.getByRole('button', { name: 'Players' }).click();
    const playerLink = page.getByRole('link', { name: /#7 Pat/ });
    await expect(playerLink).toBeVisible();
    await expect(playerLink).toContainText('12');
    await expect(playerLink).toHaveAttribute('href', /https:\/\/allplays\.ai\/player\.html#teamId=team-1&gameId=game-1&playerId=player-1/);
    await page.getByRole('button', { name: 'Plays' }).click();
    await expect(page.getByText('Pat scored in transition')).toBeVisible();
    await page.getByRole('button', { name: 'Opponent' }).click();
    await expect(page.getByText('Opp Guard')).toBeVisible();
    await page.getByRole('button', { name: 'Insights' }).click();
    await expect(page.getByText('Offensive catalyst')).toBeVisible();
    await page.getByRole('button', { name: 'Media' }).click();
    await expect(page.getByText('Pat scores in transition')).toBeVisible();
    await expect(page.getByText('Score sheet photo')).toBeVisible();
    await expect(page.getByText('Turnovers')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);


});

test('app Diamond schedule editor locks pinned fields across authenticated reloads and saves other edits', async ({ page, baseURL }) => {
    const pageErrors = captureUnexpectedPageErrors(page);
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = {
            firebase: {
                apiKey: 'demo-api-key',
                authDomain: 'demo-allplays.firebaseapp.com',
                projectId: 'demo-allplays',
                messagingSenderId: '1234567890',
                appId: '1:1234567890:web:allplayssmoke'
            },
            appCheck: { enabled: false }
        };
    });
    await mockScheduleModules(page, {
        staffManageable: true,
        gameTrackingEngine: 'diamond-v2',
        gameIsHome: true,
        gameStatTrackerConfigId: 'tracker-config-1'
    });
    const url = appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game');

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForScheduleRoute(page, page.getByRole('heading', { name: 'Game hub' }));
    await page.getByRole('button', { name: 'Edit game' }).click();

    await expect(page.getByLabel('Home / away')).toBeDisabled();
    await expect(page.getByLabel('Tracker config')).toBeDisabled();
    await expect(page.getByText('Home/away and tracker config are locked after Diamond activation.')).toBeVisible();

    await page.getByLabel('Location').fill('Diamond Field');
    await page.getByRole('button', { name: 'Save game' }).click();
    await expect(page.getByText('Game schedule was updated.')).toBeVisible();

    expect(await page.evaluate(() => window.__scheduleCalls.gameUpdates[0])).toMatchObject({
        teamId: 'team-1',
        gameId: 'game-1',
        input: { location: 'Diamond Field' },
        userId: 'user-1',
        updateOptions: { preservePinnedDiamondFields: true }
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForScheduleRoute(page, page.getByRole('heading', { name: 'Game hub' }));
    await page.getByRole('button', { name: 'Edit game' }).click();
    await expect(page.getByLabel('Home / away')).toBeDisabled();
    await expect(page.getByLabel('Tracker config')).toBeDisabled();
    expect(pageErrors).toEqual([]);
});

test('app completed-game manager links, replaces, and removes a YouTube replay', async ({ page, baseURL }) => {
    const pageErrors = captureUnexpectedPageErrors(page);
    page.on('dialog', async (dialog) => dialog.accept());
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gameStatus: 'completed',
        gameLiveStatus: 'completed',
        gameHomeScore: 4,
        gameAwayScore: 2
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=availability'), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    expect(pageErrors).toEqual([]);

    await waitForScheduleRoute(page, page.locator('.event-summary-card'));
    await page.getByRole('button', { name: 'Game', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Game hub' })).toBeVisible();

    const replaySection = page.getByRole('region', { name: 'YouTube replay' });
    await expect(replaySection).toBeVisible();
    await page.getByRole('region', { name: 'Edit game schedule' }).getByRole('button', { name: 'Edit recording link' }).click();
    await expect(replaySection.getByRole('heading', { name: 'YouTube replay' })).toBeFocused();
    await replaySection.getByRole('button', { name: 'Link YouTube replay' }).click();
    await replaySection.getByLabel('YouTube video URL').fill('https://youtu.be/0IuY8Oryi1k?si=share');
    await replaySection.getByRole('button', { name: 'Save replay' }).click();
    await expect(replaySection.getByText('Linked', { exact: true })).toBeVisible();

    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.replayUpdates?.[0])).toMatchObject({
        action: 'link',
        teamId: 'team-1',
        gameId: 'game-1',
        replayUrl: 'https://www.youtube.com/watch?v=0IuY8Oryi1k',
        userId: 'user-1',
        expectedReplayState: {},
        replayVideo: {
            provider: 'youtube',
            videoId: '0IuY8Oryi1k',
            publicUrl: 'https://www.youtube.com/watch?v=0IuY8Oryi1k',
            status: 'ready'
        }
    });

    await replaySection.getByRole('button', { name: 'Replace link' }).click();
    await replaySection.getByLabel('YouTube video URL').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30');
    await replaySection.getByRole('button', { name: 'Replace replay' }).click();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.replayUpdates?.[1]?.replayVideo?.videoId)).toBe('dQw4w9WgXcQ');
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.replayUpdates?.[1]?.expectedReplayState?.replayVideo?.videoId)).toBe('0IuY8Oryi1k');

    await replaySection.getByRole('button', { name: 'Remove' }).click();
    await expect(replaySection.getByRole('button', { name: 'Link YouTube replay' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.replayUpdates?.[2])).toMatchObject({
        action: 'remove',
        teamId: 'team-1',
        gameId: 'game-1',
        userId: 'user-1',
        expectedReplayState: {
            replayVideo: {
                videoId: 'dQw4w9WgXcQ'
            }
        }
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
    expect(pageErrors).toEqual([]);
});

test('app schedule saves edited availability notes without re-tapping RSVP', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, {
        gameMyRsvp: 'going',
        gameMyRsvpNote: 'Original note'
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=availability'), { waitUntil: 'domcontentloaded' });

    const availabilitySection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Availability' }) });
    await waitForScheduleRoute(page, availabilitySection.getByRole('heading', { name: 'Availability' }));
    await availabilitySection.getByRole('button', { name: 'Set individually' }).click();
    await expect(availabilitySection.getByText('Availability saved')).toBeVisible();

    const noteInput = availabilitySection.getByLabel('Availability note');
    await noteInput.fill('Running late from pickup.');
    await expect(availabilitySection.getByText('Unsaved note changes')).toBeVisible();
    await availabilitySection.getByRole('button', { name: 'Save note' }).click();

    await expect(page.getByText('Pat availability note saved.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.rsvps)).toEqual([
        { eventKey: 'game-1-player-1', childId: 'player-1', userId: 'user-1', response: 'going', note: 'Running late from pickup.' }
    ]);

    await page.getByRole('button', { name: 'Rideshare', exact: true }).click();
    await page.getByRole('button', { name: 'Availability', exact: true }).click();
    await expect(availabilitySection.getByLabel('Availability note')).toHaveValue('Running late from pickup.');
    await expect(availabilitySection.getByRole('button', { name: 'Save note' })).toHaveCount(0);
});

test('app practice more tab uses hub cards and shares event details without a link', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page);
    await page.goto(appUrl(baseURL, '/schedule/team-1/practice-1?childId=player-1'), { waitUntil: 'domcontentloaded' });

    await waitForScheduleRoute(page, page.locator('.event-summary-card'));
    await expect(page.locator('.event-summary-card')).toContainText('Practice');
    await expect(page.getByRole('button', { name: 'Practice packet ready, review packet' })).toBeVisible();
    await page.getByRole('button', { name: 'Practice packet ready, review packet' }).click();
    await expect(async () => {
        await expect(page.getByText('Loading ALL PLAYS')).toBeHidden({ timeout: 1000 });
        await expect(page.getByRole('heading', { name: 'Practice hub' })).toBeVisible({ timeout: 1000 });
        await expect(page.getByText('2 drills · 20 min · Main Gym')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30000 });
    const practiceHub = page.locator('.app-card').filter({ has: page.getByRole('heading', { name: 'Practice hub' }) });
    await expect(practiceHub.locator('article').first().getByRole('heading', { name: 'Share practice' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open packet' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open team' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Team chat/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Packet ready' })).toBeVisible();
    await expect(page.getByText('Ball Mastery')).toBeVisible();
    await expect(page.getByText('Passing Wall')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark complete: Pat' })).toBeVisible();

    await page.getByRole('button', { name: 'Share practice' }).first().click();
    const payload = await page.evaluate(() => window.__sharedPayloads[0]);
    expect(payload.url).toBeUndefined();
    expect(payload.text).toContain('Bears Practice');
    expect(payload.text).toContain('Main Gym');
    expect(payload.text).toContain('Packet: 2 drills · 20 min');
    expect(payload.text).not.toContain('allplays.ai');

    await page.getByRole('button', { name: 'Mark complete: Pat' }).click();
    await expect(page.getByText('Pat marked complete.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.packets.some((call) => call.action === 'complete' && call.childId === 'player-1'))).toBe(true);
});

test('app schedule assignments supports parent sign up and release', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { gameMyRsvp: 'going' });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1'), { waitUntil: 'domcontentloaded' });

    const assignmentsSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assignments' }) });
    await expect(async () => {
        await page.getByRole('button', { name: 'Assignments', exact: true }).click();
        await expect(assignmentsSection.getByText('4 posted · 1 open')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    const snacksCard = assignmentsSection.locator('article').filter({ hasText: 'Snacks' });
    const drinksCard = assignmentsSection.locator('article').filter({ hasText: 'Drinks' });
    const setupCard = assignmentsSection.locator('article').filter({ hasText: 'Setup' });

    await expect(assignmentsSection.getByText('4 posted · 1 open')).toBeVisible();
    await expect(assignmentsSection.getByText('Scorebook: Jamie')).toHaveCount(0);
    await expect(snacksCard.getByRole('button', { name: 'Sign up' })).toBeVisible();
    await expect(drinksCard.getByText('You')).toBeVisible();
    await expect(assignmentsSection.getByRole('button', { name: 'Show filled assignments (2)' })).toBeVisible();
    await assignmentsSection.getByRole('button', { name: 'Show filled assignments (2)' }).click();
    await expect(setupCard.getByText('Taylor')).toBeVisible();
    await expect(assignmentsSection.getByText('Scorebook: Jamie')).toBeVisible();

    await snacksCard.getByRole('button', { name: 'Sign up' }).click();
    await expect(assignmentsSection.getByText('Snacks claimed.')).toBeVisible();
    await expect(assignmentsSection.getByText('4 posted · 0 open')).toBeVisible();
    await expect(snacksCard.getByText('You')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.assignments.some((call) => call.action === 'claim' && call.role === 'Snacks'))).toBe(true);

    await snacksCard.getByRole('button', { name: 'Release' }).click();
    await expect(assignmentsSection.getByText('Snacks released.')).toBeVisible();
    await expect(assignmentsSection.getByText('4 posted · 1 open')).toBeVisible();
    await expect(snacksCard.getByRole('button', { name: 'Sign up' })).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.assignments.some((call) => call.action === 'release' && call.role === 'Snacks'))).toBe(true);
});

for (const [response, label] of [
    ['not_responded', 'RSVP needed'],
    ['maybe', 'Maybe'],
    ['not_going', "Can't go"]
]) {
    test(`app schedule blocks assignment claims when availability is ${response}`, async ({ page, baseURL }) => {
        const pageErrors = captureUnexpectedPageErrors(page);
        await mockScheduleModules(page, { gameMyRsvp: response });
        await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=assignments'), { waitUntil: 'domcontentloaded' });
        const assignmentsSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assignments' }) });
        await waitForScheduleRoute(page, assignmentsSection.getByText('4 posted · 1 open'));
        expect(pageErrors).toEqual([]);
        const snacksCard = assignmentsSection.locator('article').filter({ hasText: 'Snacks' });
        await expect(snacksCard.getByText(`Current availability: ${label}`)).toBeVisible();
        await snacksCard.getByRole('button', { name: 'Sign up' }).click();
        expect(await page.evaluate(() => window.__scheduleCalls.assignments.filter((call) => call.action === 'claim'))).toEqual([]);
        await expect(snacksCard.getByText('You', { exact: true })).toHaveCount(0);
    });
}

test('mobile schedule routes blocked sign-up through availability before claiming', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { gameMyRsvp: 'not_responded' });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=assignments'), { waitUntil: 'domcontentloaded' });

    const assignmentsSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assignments' }) });
    await waitForScheduleRoute(page, assignmentsSection.getByText('4 posted · 1 open'));
    const snacksCard = assignmentsSection.locator('article').filter({ hasText: 'Snacks' });

    await snacksCard.getByRole('button', { name: 'Sign up' }).click();
    await expect(page).toHaveURL(/section=availability/);
    await expect(page.getByRole('heading', { name: 'Availability' })).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.assignments.filter((call) => call.action === 'claim'))).toEqual([]);

    const availabilitySection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Availability' }) });
    await availabilitySection.getByRole('button', { name: 'Going', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.rsvps)).toEqual([
        { eventKey: 'game-1-player-1', childId: 'player-1', userId: 'user-1', response: 'going', note: '' },
        { eventKey: 'game-1-player-2', childId: 'player-2', userId: 'user-1', response: 'going', note: '' }
    ]);
    await expect(page.getByRole('heading', { name: 'Assignments' })).toBeVisible();

    const resumedAssignmentsSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assignments' }) });
    const resumedSnacksCard = resumedAssignmentsSection.locator('article').filter({ hasText: 'Snacks' });
    await expect(resumedSnacksCard.getByRole('button', { name: 'Sign up' })).toBeVisible();
    await resumedSnacksCard.getByRole('button', { name: 'Sign up' }).click();
    await expect(resumedAssignmentsSection.getByText('Snacks claimed.')).toBeVisible();
    await expect(resumedSnacksCard.getByText('You')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.assignments.filter((call) => call.action === 'claim'))).toEqual([
        { action: 'claim', role: 'Snacks', userId: 'user-1' }
    ]);
});

test('app schedule lets team staff create, edit, and remove assignments', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { isCoach: true, staffManageable: true });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=assignments'), { waitUntil: 'domcontentloaded' });

    const assignmentsSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assignments' }) });
    await waitForScheduleRoute(page, assignmentsSection.getByText('4 posted · 1 open'));

    await assignmentsSection.getByRole('button', { name: 'Add assignment' }).click();
    const addForm = assignmentsSection.getByRole('form', { name: 'Add assignment' });
    await addForm.getByLabel('Task').fill('Team photos');
    await addForm.getByRole('button', { name: 'Add assignment' }).click();

    await expect(assignmentsSection.getByText('Team photos added.')).toBeVisible();
    const createdCard = assignmentsSection.locator('article').filter({ hasText: 'Team photos' });
    await expect(createdCard).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.assignments.find((call) => call.action === 'create'))).toMatchObject({
        action: 'create',
        role: 'Team photos',
        userId: 'user-1',
        input: { role: 'Team photos', value: '', claimable: true }
    });

    await createdCard.getByRole('button', { name: 'Edit' }).click();
    const editForm = assignmentsSection.getByRole('form', { name: 'Edit assignment Team photos' });
    await editForm.getByLabel('Task').fill('Scorebook backup');
    await editForm.getByLabel('Let parents sign up').uncheck();
    await editForm.getByLabel('Assigned to').fill('Jamie');
    await editForm.getByRole('button', { name: 'Save assignment' }).click();

    await expect(assignmentsSection.getByText('Scorebook backup updated.')).toBeVisible();
    await assignmentsSection.getByRole('button', { name: 'Show filled assignments (3)' }).click();
    const updatedCard = assignmentsSection.locator('article').filter({ hasText: 'Scorebook backup' });
    await expect(updatedCard.getByText('Scorebook backup: Jamie')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.assignments.find((call) => call.action === 'update'))).toMatchObject({
        action: 'update',
        currentRole: 'Team photos',
        role: 'Scorebook backup',
        userId: 'user-1',
        input: { role: 'Scorebook backup', value: 'Jamie', claimable: false }
    });

    await updatedCard.getByRole('button', { name: 'Remove' }).click();
    await expect(assignmentsSection.getByText('Scorebook backup removed.')).toBeVisible();
    await expect(updatedCard).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.assignments.find((call) => call.action === 'remove'))).toMatchObject({
        action: 'remove',
        role: 'Scorebook backup',
        userId: 'user-1'
    });
});

test('app schedule keeps filters compact on phone', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page);
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    const scheduleFilter = mobileScheduleFilter(page);
    await waitForScheduleRoute(page, scheduleFilter);

    const mobileRows = page.locator('.schedule-event-row-detail');
    await expect(async () => {
        await expect(scheduleFilter).toBeVisible({ timeout: 1000 });
        await expect(page.getByRole('button', { name: 'Upcoming Practices' })).toBeHidden();
        await expect(page.getByRole('link', { name: /Game details/i })).toHaveCount(0);
        await expect(mobileRows.first()).toBeVisible({ timeout: 1000 });

        const compactRowCount = await mobileRows.count();
        expect(compactRowCount).toBeGreaterThanOrEqual(2);
        expect(compactRowCount).toBeLessThanOrEqual(3);

        const rowHeights = await mobileRows.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
        for (const rowHeight of rowHeights) {
            expect(rowHeight).toBeLessThanOrEqual(104);
        }
    }).toPass({ timeout: 30000 });

    await scheduleFilter.selectOption('upcoming-practices');
    await expect(page.getByRole('heading', { name: 'Practice · Wed, May 29, 7:00 PM', exact: true })).toBeVisible();
    await expect(page.getByText('Home packet: 2 drills · 20 min')).toHaveCount(0);
    await expect(page.getByText('vs. Falcons')).not.toBeVisible();

    await expect(page.locator('.schedule-header').getByText('1 event · 1 RSVP needed in this view · 1 packets')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('app schedule paginates long agenda lists and resets on filter changes', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { extraUpcomingEvents: 22, extraPastEvents: 12 });
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    await waitForScheduleRoute(page, mobileScheduleFilter(page));
    const mobileRows = page.locator('.schedule-event-row-detail');
    await expect(async () => {
        await expect(mobileRows.first()).toBeVisible({ timeout: 1000 });
        await expect(mobileRows).toHaveCount(10, { timeout: 1000 });
        await expect(page.getByText(/Showing 10 of 2[45] events/)).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await page.getByRole('button', { name: 'Show 10 more' }).click();
    await expect(mobileRows).toHaveCount(20);
    await page.getByRole('button', { name: /Show [45] more/ }).click();
    const expandedRowCount = await mobileRows.count();
    expect(expandedRowCount).toBeGreaterThanOrEqual(24);
    expect(expandedRowCount).toBeLessThanOrEqual(25);
    await expect(page.getByRole('button', { name: /Show .* more/ })).toHaveCount(0);

    await mobileScheduleFilter(page).selectOption('past-all');
    await expect(mobileRows).toHaveCount(10);
    await expect(page.getByText('Showing 10 of 12 events')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show 2 more' })).toBeVisible();

    await mobilePlayerFilter(page).selectOption('player-2');
    await expect(mobileRows).toHaveCount(0);
    await expect(page.getByText('No events in this filter')).toBeVisible();
    await expect(page.getByRole('button', { name: /Show .* more/ })).toHaveCount(0);
});

test('schedule role permissions let admins manage non-owned rideshare requests', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { isAdmin: true });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1'), { waitUntil: 'domcontentloaded' });

    const rideshareTab = page.getByRole('button', { name: 'Rideshare', exact: true });
    await waitForScheduleRoute(page, rideshareTab);
    await rideshareTab.click();
    const rideshareSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Rideshare' }) });
    const danaCard = rideshareSection.locator('article').filter({ hasText: 'Dana Driver' });
    await expect(danaCard.getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(danaCard.getByRole('button', { name: 'Confirm' })).toBeVisible();
    await expect(danaCard.getByRole('button', { name: 'Waitlist' })).toBeVisible();
    await expect(danaCard.getByRole('button', { name: 'Decline' })).toBeVisible();

    await danaCard.getByRole('button', { name: 'Confirm' }).click();
    await expect(rideshareSection.getByText('Ride request confirmed.')).toBeVisible();
    expect(await page.evaluate(() => window.__scheduleCalls.rideshare.some((call) => call.action === 'decision' && call.offerId === 'offer-away' && call.status === 'confirmed'))).toBe(true);
});

test('schedule failure states show errors without trapping users in spinners', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(page, { scheduleLoadError: 'Schedule unavailable.' });
    await page.goto(appUrl(baseURL, '/schedule'), { waitUntil: 'domcontentloaded' });

    const scheduleError = page.getByText('Unable to load schedule while offline. Check your connection and try again.');
    await waitForScheduleRoute(page, scheduleError);
    await expect(page.getByText('Loading schedule')).toHaveCount(0);

    const errorPage = await page.context().newPage();
    await errorPage.setViewportSize({ width: 390, height: 844 });
    await mockScheduleModules(errorPage, {
        rideshareLoadError: 'Rideshare unavailable.',
        assignmentClaimError: 'Slot already taken.',
        gameMyRsvp: 'going'
    });
    await errorPage.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1'), { waitUntil: 'domcontentloaded' });

    const rideshareTab = errorPage.getByRole('button', { name: 'Rideshare', exact: true });
    await waitForScheduleRoute(errorPage, rideshareTab);
    await rideshareTab.click();
    await expect(errorPage.getByText('Rideshare unavailable.')).toBeVisible({ timeout: 15000 });
    await expect(errorPage.getByText('Loading rideshare offers')).toHaveCount(0);

    await errorPage.getByRole('button', { name: 'Assignments', exact: true }).click();
    const assignmentsSection = errorPage.locator('section').filter({ has: errorPage.getByRole('heading', { name: 'Assignments' }) });
    await assignmentsSection.locator('article').filter({ hasText: 'Snacks' }).getByRole('button', { name: 'Sign up' }).click();
    await expect(assignmentsSection.getByText('Slot already taken.')).toBeVisible({ timeout: 15000 });
    await errorPage.close();
});


test('foul tracker retains earlier fouls and bonus after twenty newer plays', async ({ page, baseURL }) => {
    const errors = captureUnexpectedPageErrors(page);
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = {
            firebase: { apiKey: 'demo-api-key', authDomain: 'demo-allplays.firebaseapp.com', projectId: 'demo-allplays', messagingSenderId: '1234567890', appId: '1:1234567890:web:allplayssmoke' },
            appCheck: { enabled: false },
            diamondScorebookUiEnabled: false
        };
    });
    await mockScheduleModules(page, {
        isCoach: true,
        staffManageable: true,
        gameStatus: 'live',
        gameLiveStatus: 'live',
        liveEvents: Array.from({ length: 27 }, (_, index) => ({
            id: `event-${index}`, type: 'stat', statKey: index < 7 ? 'fouls' : 'pts',
            value: 1, period: 'Q1', isOpponent: false
        }))
    });
    await page.goto(appUrl(baseURL, '/schedule/team-1/game-1?childId=player-1&section=game'), { waitUntil: 'domcontentloaded' });
    await expect(async () => {
        expect(errors).toEqual([]);
        await expect(page.getByRole('button', { name: 'Foul tracker', exact: true })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await page.getByRole('button', { name: 'Foul tracker', exact: true }).click({ timeout: 3000 });
    const panel = page.getByTestId('game-day-foul-panel');
    expect(errors).toEqual([]);
    await expect(panel.getByText('7 team fouls this period', { exact: true })).toBeVisible();
    await expect(panel.getByLabel('Team foul bonus state')).toContainText('Q1 · Bonus');
    expect(await page.evaluate(() => window.__foulHistoryRequested)).toBe(true);
    await page.getByRole('button', { name: 'Foul tracker', exact: true }).click({ timeout: 3000 });
    await page.getByRole('button', { name: 'Foul tracker', exact: true }).click({ timeout: 3000 });
    await expect(panel.getByText('7 team fouls this period', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
});

for (const trigger of ['manual refresh', 'tab return']) {
    test(`failed schedule refresh removes a former player but keeps the linked sibling on ${trigger}`, async ({ page, baseURL }) => {
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setViewportSize({ width: 390, height: 844 });
        await mockScheduleModules(page);
        await page.goto(appUrl(baseURL, '/schedule?scope=family'), { waitUntil: 'domcontentloaded' });

        // Use rendered data for readiness: foregrounding the page can start another valid read.
        const cards = page.getByRole('link');
        await waitForScheduleRoute(page, cards.filter({ hasText: 'Pat' }).first());
        await expect(cards.filter({ hasText: 'Sam' }).first()).toBeVisible();
        expect(errors).toEqual([]);

        if (trigger === 'tab return') {
            // Model a quick tab switch without depending on the runner's window focus.
            await page.evaluate(() => {
                Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
                document.dispatchEvent(new Event('visibilitychange'));
                window.__scheduleCalls.revokedPlayer = 'player-1';
                Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
                document.dispatchEvent(new Event('visibilitychange'));
                delete document.visibilityState;
            });
        } else {
            await page.evaluate(() => { window.__scheduleCalls.revokedPlayer = 'player-1'; });
            await page.getByRole('button', { name: 'Refresh schedule' }).click();
        }

        await expect(page.getByText(/Unable to refresh schedule while offline/)).toBeVisible();
        expect(errors).toEqual([]);
        await expect(cards.filter({ hasText: 'Pat' })).toHaveCount(0);
        await expect(page.locator('a[href*="childId=player-1"]')).toHaveCount(0);
        await expect(cards.filter({ hasText: 'Sam' }).first()).toBeVisible();
    });
}

test.describe('app weekly practices in Chicago', () => {
    test.beforeEach(async ({ page, baseURL }) => {
        await installVisualNetworkGuard(page, appUrl(baseURL, '/schedule'));
    });
    test.use({ timezoneId: 'America/Chicago' });
    const series = [
        { key: '2026-12-24', end: '2026-12-25T00:25' },
        { key: '2026-12-31', end: '2027-01-01T00:25' },
        { key: '2027-01-07', end: '2027-01-08T00:25' }
    ];

    test('defaults repeat to the selected local weekday and submits it with a count', async ({ page, baseURL }) => {
        await page.clock.setFixedTime(new Date('2026-12-20T12:00-06:00'));
        await mockScheduleModules(page, { isCoach: true, staffManageable: true });
        await page.goto(appUrl(baseURL, '/schedule?scope=staff'));
        await page.getByRole('button', { name: /Manage schedule/ }).click();
        const form = page.getByRole('region', { name: 'Create practice' });
        await form.getByLabel('Repeat weekly').check();
        const starts = form.getByLabel('Starts', { exact: true });
        for (const { key } of series) {
            await starts.fill(key + 'T23:55');
            await expect(form.getByRole('checkbox', { checked: true })).toHaveCount(2);
            await expect(form.getByRole('checkbox', { name: 'Thu' })).toBeChecked();
        }
        await starts.fill('2026-12-24T23:55');
        await form.locator('input[type=datetime-local]').nth(1).fill(series[0].end);
        await form.getByRole('combobox', { name: 'Ends' }).selectOption('count');
        await form.getByLabel('Count', { exact: true }).fill('3');
        await form.getByRole('button', { name: 'Create practice' }).click();
        await expect(form.getByLabel('Repeat weekly')).not.toBeChecked();
        const calls = await page.evaluate(() => window.__scheduleCalls.practiceCreates);
        expect(calls).toHaveLength(1);
        expect(calls[0].form.recurrence).toMatchObject({ byDays: ['TH'], countValue: 3 });
    });

    for (const [width, clock] of [[390, '2026-12-24T23:59'], [1280, '2026-12-25T00:01']]) {
        test(`keeps instance and series end dates separate at ${width}px`, async ({ page, baseURL }) => {
            await page.setViewportSize({ width, height: 844 });
            await page.clock.setFixedTime(new Date(clock + '-06:00'));
            await mockScheduleModules(page, { isCoach: true, staffManageable: true, practiceSeries: series, practiceDate: '2026-12-24T23:55' });
            for (const { key, end } of series) {
                const eventId = 'practice-master__' + key;
                await page.goto(appUrl(baseURL, `/schedule/team-1/${eventId}?childId=player-1&section=more`));
                await page.locator('aside').getByRole('button', { name: 'More', exact: true }).click();
                const editor = page.getByRole('region', { name: 'Edit practice schedule' });
                await editor.getByRole('button', { name: 'Edit practice' }).click();
                const ends = editor.getByLabel('Ends', { exact: true }).and(editor.locator('input'));
                await expect(ends).toHaveValue(end);
                await editor.getByRole('button', { name: 'Entire series' }).click();
                await expect(ends).toHaveValue(series[0].end);
                await expect(editor.getByRole('checkbox', { name: 'Wed' })).toBeChecked();
                await expect(editor.getByRole('checkbox', { name: 'Thu' })).not.toBeChecked();
                await editor.getByRole('button', { name: 'This occurrence' }).click();
                await expect(ends).toHaveValue(end);
                if (key === '2026-12-31') {
                    await editor.getByLabel('Starts', { exact: true }).fill(key + 'T23:15');
                    await ends.fill(key + 'T23:45');
                    await editor.getByRole('button', { name: 'Save practice' }).click();
                    await expect.poll(() => page.evaluate(() => window.__scheduleCalls.practiceUpdates?.map(call => call.options))).toEqual([
                        expect.objectContaining({ eventId, scope: 'occurrence' })
                    ]);
                }
            }
        });
    }

    test('does not offer practice editing to a read-only viewer', async ({ page, baseURL }) => {
        await page.clock.setFixedTime(new Date('2026-12-25T00:01-06:00'));
        await mockScheduleModules(page, { practiceSeries: series });
        await page.goto(appUrl(baseURL, '/schedule/team-1/practice-master__2026-12-31?childId=player-1&section=more'));
        await waitForScheduleRoute(page, page.locator('.event-summary-card'));
        await page.locator('aside').getByRole('button', { name: 'More', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Edit practice schedule' })).toHaveCount(0);
    });
});

for (const width of [390, 1280]) {
    test(`app shows an early final in Past Events and Recent Results at ${width}px`, async ({ page, baseURL }) => {
        const url = appUrl(baseURL, '/schedule');
        await page.setViewportSize({ width, height: 844 });
        await installVisualNetworkGuard(page, url);
        await mockScheduleModules(page, {
            gameDate: '2026-07-18T14:00:00Z', practiceDate: '2026-07-18T15:00:00Z',
            gameStatus: 'scheduled', gameLiveStatus: 'final', gameHomeScore: 0, gameAwayScore: 2
        });
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await waitForScheduleRoute(page, page.getByRole('heading', { name: /^Practice ·/ }).first());
        const select = (value, label) => width === 390
            ? mobileScheduleFilter(page).selectOption(value)
            : page.getByRole('button', { name: label, exact: true }).press('Enter');
        const final = page.getByRole('heading', { name: /vs\. Falcons/ }).first();
        await expect(final).toBeHidden();
        await select('past-all', 'Past Events');
        await expect(final).toBeVisible();
        await select('recent-results', 'Recent Results');
        await expect(final).toBeVisible();
        await select('upcoming-games', 'Upcoming Games');
        await expect(final).toBeHidden();
    });
}


for (const width of [320, 1280]) {
    test(`Standard baseball preview is one non-interactive status above both grids at ${width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize({ width, height: 850 });
        const url = appUrl(baseURL, '/schedule/team-1/game-1/track');
        await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
            ? route.fallback() : route.abort());
        await mockScheduleModules(page, { isCoach: true, linkedOpponent: true, trackerSport: 'Baseball' });
        for (const [file, extra] of [
            ['launchFeatures', 'export const STANDARD_BASEBALL_LIVE_ENABLED = true;'],
            ['adapters/legacyStatTrackingDb', `
                export async function countStatEvents() { return 0; }
                export function observeStandardBaseballSituation(_scope, deliver) {
                    deliver({ kind: 'checking' });
                    window.pushSituation = deliver;
                    return { stop() { window.pushSituation = null; }, retire() { deliver({ kind: 'unknown-epoch' }); } };
                }
            `]
        ]) {
            await page.route(url => url.pathname === '/src/lib/' + file + '.ts' && !url.searchParams.has('preview-smoke-original'), route => route.fulfill({
                contentType: 'application/javascript',
                body: `export * from '/src/lib/${file}.ts?preview-smoke-original';
` + extra
            }));
        }
        await page.goto(url);
        const status = page.getByRole('status').filter({ hasText: /live situation|Top 8/i });
        const team = page.getByTestId('standard-tracker-grid');
        const opponent = page.getByTestId('standard-tracker-opponent-grid');
        await expect(status).toHaveText('Checking live situation…');
        const cell = team.getByRole('button', { name: /SHOTS/i }).first();
        await cell.focus();
        const push = (kind, state) => page.evaluate(value => window.pushSituation(value), { kind, state });
        await push('confirmed', { inning: 8, half: 'top', balls: 2, strikes: 1, outs: 2,
            bases: { first: true, second: false, third: true } });
        await expect(status).toHaveText('Top 8 · 2 balls · 1 strike · 2 outs · Bases: 1, 3');
        expect(await status.evaluate(node => node.scrollWidth <= node.clientWidth && !node.hasAttribute('tabindex'))).toBe(true);
        for (const grid of [team, opponent]) {
            expect((await status.boundingBox()).y).toBeLessThan((await grid.boundingBox()).y);
        }
        await expect(cell).toBeFocused();
        await push('unavailable');
        await expect(status).toHaveText('Live situation unavailable');
        await expect(cell).toBeEnabled();
        await push('confirmed', { inning: 8, half: 'top', balls: 0, strikes: 0, outs: 0,
            bases: { first: false, second: false, third: false } });
        await expect(status).toContainText('Bases empty');
        await cell.press('Enter');
        await expect(status).toHaveText('Live situation unavailable');
        await expect(page.getByRole('button', { name: 'Undo last' })).toBeEnabled();
        await push('refused');
        await expect(status).toHaveCount(0);
    });

    test.describe(`Standard live plays at ${width}px`, () => {
        test.use({ hasTouch: width === 320 });
        test(`Standard live plays preview handles empty, reconnect and scope loss at ${width}px`, async ({ page, baseURL }) => {
            await page.setViewportSize({ width, height: 844 });
            const url = appUrl(baseURL, '/schedule/team-1/game-1/track');
            const errors = captureUnexpectedPageErrors(page);
            await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.fallback() : route.abort());
            await mockScheduleModules(page, { isCoach: true, livePlaysPreview: true });
            await page.route(/\/src\/lib\/standardLivePlaysFlag\.ts(\?.*)?$/, route => {
                const original = new URL(route.request().url());
                if (original.searchParams.has('preview-original')) return route.fallback();
                original.searchParams.set('preview-original', '1');
                return route.fulfill({ contentType: 'application/javascript', body: `
                    export * from ${JSON.stringify(original.pathname + original.search)};
                    export const STANDARD_LIVE_PLAYS_ENABLED = true;
                ` });
            });
            await page.route(/\/src\/lib\/adapters\/legacyLivePlaysHost\.ts(\?.*)?$/, route => route.fulfill({
                contentType: 'application/javascript',
                body: `
                    import { setLivePlaysAppUid } from '/src/lib/livePlaysScope.ts';
                    export function openStandardLivePlays({ scope, emit, subscribeScopeLoss }) {
                        let revision = 0;
                        const publish = kind => emit({ scope, revision: ++revision, kind, evidence: { expiresAt: Date.now() + 5000, game: { liveClockRunning: { kind: 'value', value: false } } } });
                        const close = subscribeScopeLoss(() => publish('unavailable'));
                        window.retirePreview = () => setLivePlaysAppUid(null);
                        publish('unavailable');
                        window.finishPreviewReload = () => publish('evidence');
                        window.previewReloads = 0;
                        return { reload() { window.previewReloads += 1; publish('loading'); }, close };
                    }
                `
            }));
            const label = '<img src=x>' + 'long-set-label-'.repeat(14);
            await page.route(/\/src\/lib\/adapters\/liveVolleyballView\.ts(\?.*)?$/, route => route.fulfill({
                contentType: 'application/javascript',
                body: `export function projectVolleyballView() {
                    return window.previewRally ? { home: 0, away: 1, yourTeam: 'Away', set: ${JSON.stringify(label)}, serve: 'Away',
                        plays: [{ id: 'rally', label: 'Away ace' }] } : 'empty';
                }`
            }));
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            const launch = page.getByRole('button', { name: 'Live plays' });
            await waitForScheduleRoute(page, launch);
            await expect(page.getByText('No active roster players found.')).toBeVisible();
            await launch.press('Enter');
            const heading = page.getByRole('heading', { name: 'Live plays' });
            await expect(heading).toBeFocused();
            await expect(page.getByText('Live situation unavailable.')).toBeVisible();
            const reload = page.getByRole('button', { name: 'Reload' });
            expect(await reload.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
            const point = await reload.boundingBox();
            const x = point.x + point.width / 2;
            const y = point.y + point.height / 2;
            if (width === 320) {
                await page.touchscreen.tap(x, y);
                await expect(page.getByText('Loading live situation…')).toBeVisible();
                await page.touchscreen.tap(x, y);
            } else {
                await page.mouse.dblclick(x, y, { delay: 40 });
            }
            await expect(heading).toBeVisible();
            await expect(page.getByText('Loading live situation…')).toBeVisible();
            expect(await page.evaluate(() => window.previewReloads)).toBe(1);
            await page.evaluate(() => window.finishPreviewReload());
            await expect(page.getByText('Nothing to show yet', { exact: true })).toBeVisible();
            await expect(page.getByRole('region', { name: 'Live plays' }).getByText(/^(Home|Away|Elapsed:)|Serving:/)).toHaveCount(0);
            await expect(page.getByRole('heading', { name: 'Recent plays' })).toHaveCount(0);
            await expect(reload).toBeVisible();
            await expect(page.getByRole('button', { name: 'Back to stats' })).toBeVisible();
            await reload.click();
            await page.evaluate(() => { window.previewRally = true; window.finishPreviewReload(); });
            await expect(page.getByText('Away ace', { exact: true })).toBeVisible();
            await expect(page.getByText(label, { exact: false })).toBeVisible();
            expect(await page.locator('img[src="x"]').count()).toBe(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
            await page.getByRole('button', { name: 'Back to stats' }).click();
            await expect(launch).toBeFocused();
            await expect(page.getByText('Stats are read-only. Return to Game hub.')).toBeVisible();
            await launch.click();
            await reload.click();
            await page.evaluate(() => { window.previewRally = false; window.finishPreviewReload(); });
            await expect(page.getByText('Nothing to show yet', { exact: true })).toBeVisible();
            await page.evaluate(() => window.retirePreview());
            await expect(page.getByText('Nothing to show yet', { exact: true })).toHaveCount(0);
            await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
            await page.getByRole('link', { name: 'Game hub' }).click();
            await expect(page).toHaveURL(/#\/schedule\/team-1\/game-1\?section=game$/);
            expect(errors).toEqual([]);
        });
    });
}
