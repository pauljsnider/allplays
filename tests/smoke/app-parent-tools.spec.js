import { expect, test } from '@playwright/test';

test.skip(
    process.env.SMOKE_SUITE === 'production',
    'Module-mocked app specs need the Vite dev server; production runs cover the deployed bundle via app-production-bootstrap.spec.js'
);

// Local validation overlay: keep dummy-project telemetry and external assets offline.
test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = { firebase: {
            apiKey: 'local-parent-tools-fixture', authDomain: 'demo-parent-tools.firebaseapp.com',
            projectId: 'demo-parent-tools', messagingSenderId: '123456789', appId: '1:123456789:web:fixture'
        } };
    });
    await page.route('**/*', async (route) => {
        const host = new URL(route.request().url()).hostname;
        if (host === '127.0.0.1' || host === 'localhost') await route.continue();
        else await route.abort();
    });
    await page.route(/\/src\/lib\/performanceInstrumentation\.ts(\?.*)?$/, async (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
            export const now = () => performance.now();
            export const getPerformancePlatform = () => 'web';
            export const buildPerformanceTraceName = (label) => label;
            export function startPerformanceSpan() { return { startedAt: now(), end() {} }; }
            export function recordCompletedPerformanceSpan() {}
        `
    }));
});

const appBaseUrl = process.env.SMOKE_APP_BASE_URL || '';

test.skip(!appBaseUrl, 'SMOKE_APP_BASE_URL is required for React app smoke tests');
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

function appUrl(baseURL, hashPath) {
    const url = new URL('/', appBaseUrl || baseURL);
    url.hash = hashPath;
    return url.toString();
}

const parentHouseholdServiceMock = `
    export async function loadParentHouseholdInviteModel() {
        window.__parentToolLoadCounts.household += 1;
        return {
            linkedPlayers: [{ teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9' }],
            members: [...(window.__householdPending || []), ...(window.__householdRevoked ? [] : [{
                id: 'member-1',
                displayName: 'Casey Caregiver',
                email: 'caregiver@example.com',
                status: 'active',
                organizerUserId: 'user-1',
                relation: 'Caregiver',
                teamName: 'Bears',
                playerName: 'Pat Star',
                playerNumber: '9'
            }])]
        };
    }
    export async function createParentHouseholdMemberInvite(_user, details) {
        window.__householdCreates.push(details);
        if (window.__householdIssueDenied) throw new Error('Premium access is required to issue this invite.');
        const code = 'SAFE2345';
        const inviteUrl = 'https://allplays.ai/app/#/accept-invite?code=SAFE2345&type=household';
        window.__householdPending = [{
            ...details, id: 'new-invite', status: 'pending', organizerUserId: 'user-1',
            accessCode: code, inviteUrl
        }];
        return { code, inviteUrl, email: details.email, emailSent: false };
    }
    export async function revokeParentHouseholdMemberAccess() {
        window.__householdRevocations.push('member-1');
        if (window.__householdRevocationShouldFail) throw new Error('Unable to revoke household access.');
        window.__householdRevoked = true;
        return { success: true };
    }
`;

const parentFeesServiceMock = `
    export function getTrustedStripeCheckoutUrl(value) {
        try {
            const parsed = new URL(String(value || '').trim());
            return parsed.protocol === 'https:'
                && parsed.hostname === 'checkout.stripe.com'
                && !parsed.username
                && !parsed.password
                && !parsed.port
                ? String(value || '').trim()
                : '';
        } catch {
            return '';
        }
    }
    export async function loadParentFeesForApp() {
        window.__parentToolLoadCounts.fees += 1;
        return [{
            id: 'fee-1',
            title: 'Team dues',
            teamId: 'team-1',
            batchId: 'batch-1',
            recipientId: 'recipient-1',
            teamName: 'Bears',
            playerName: 'Pat Star',
            status: 'open',
            amountLabel: '$120',
            dueLabel: 'Jun 1',
            statusLabel: 'Open',
            balanceDueCents: 12000,
            checkoutUrl: 'https://checkout.stripe.com/c/pay/fee',
            canPay: true,
            lineItems: [{ title: 'Season', amountCents: 12000 }],
            installments: [{ label: 'Deposit', amountCents: 6000 }],
            ledgerEntries: [{ label: 'Adjustment', amountCents: -1000 }]
        }];
    }
    export async function initiateParentTeamFeeCheckout(teamId, batchId, recipientId) {
        window.__teamFeeCheckoutCalls.push({ teamId, batchId, recipientId });
        return { success: true, checkoutUrl: 'https://checkout.stripe.com/c/pay/created-fee' };
    }
`;

const parentCalendarServiceMock = `
    export async function loadParentCalendarTools() {
        window.__parentToolLoadCounts.calendar += 1;
        return {
            events: [{ teamId: 'team-1', teamName: 'Bears', title: 'Practice', opponent: '', date: new Date('2100-06-01T18:00:00Z') }],
            teams: [{ teamId: 'team-1', teamName: 'Bears', eventCount: 1 }]
        };
    }
    export function buildParentScheduleIcs() {
        return 'BEGIN:VCALENDAR\\r\\nEND:VCALENDAR';
    }
    export function getCalendarEventShareText(event) {
        return event.teamName + ' ' + event.title;
    }
    export async function getPrivateTeamCalendarFeedUrl() {
        return 'https://feed.example.test/team-1.ics';
    }
    export function getAppleCalendarFeedUrl(url) {
        return 'webcal://' + url.replace(/^https?:\\/\\//, '');
    }
    export function getGoogleCalendarFeedUrl(url) {
        return 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent(url);
    }
`;

const parentFamilyShareServiceMock = `
    export async function loadFamilyShareModel() {
        window.__parentToolLoadCounts.share += 1;
        return {
            children: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Pat Star' }],
            tokens: [{ id: 'token-1', label: 'Grandma', url: 'https://allplays.ai/app/#/family/token-1', childCount: 1, extraCalendarUrls: [] }]
        };
    }
    export async function createParentFamilyShare(user, label, urls) {
        window.__familyCreates.push({ label, urls });
        return { tokenId: 'token-2', url: 'https://allplays.ai/app/#/family/token-2' };
    }
    export async function revokeParentFamilyShare() {}
    export async function updateParentFamilyShareCalendars() {}
`;

const parentRegistrationsServiceMock = `
    export async function loadParentRegistrations() {
        window.__parentToolLoadCounts.registrations += 1;
        return [{
            id: 'form-1',
            teamId: 'team-1',
            teamName: 'Bears',
            programName: 'Summer Camp',
            description: 'Skills week',
            season: 'Summer',
            feeLabel: '$75.00',
            paymentNotice: 'Online checkout available.',
            onlineCheckout: true,
            options: [{ id: 'opt-1' }],
            url: 'https://allplays.ai/registration.html?teamId=team-1&formId=form-1'
        }];
    }
    export async function loadParentRegistrationApplicationsPage() {
        return { applications: [], nextCursor: null, retryCursor: null, hasMore: false, errors: [] };
    }
    export async function submitOfflineRegistration() {
        return { status: 'pending', registrationId: 'registration-1' };
    }
    export async function initiateRegistrationCheckout() {
        return { success: true, checkoutUrl: 'https://checkout.stripe.com/c/pay/registration-checkout' };
    }
    export async function cancelRegistrationCheckout() {
        return { released: true };
    }
    function buildRegistrationDetail() {
        return {
            teamName: 'Bears',
            isPublished: true,
            onlineCheckout: true,
            legacyUrl: 'https://allplays.ai/registration.html?teamId=team-1&formId=form-1',
            form: {
                programName: 'Summer Camp',
                description: 'Skills week',
                season: 'Summer',
                currency: 'USD',
                participantFields: [{ id: 'name', label: 'Player name', type: 'text', required: false }],
                guardianFields: [],
                waiverText: '',
                registrationOptionCounts: {}
            },
            options: [{ id: 'opt-1', title: 'Full week', description: 'Skills week', capacityLimit: 20, waitlistEnabled: true }],
            feeSnapshot: { finalAmountDueCents: 7500 },
            paymentNotice: 'Online checkout available.',
            paymentPlans: []
        };
    }
    export async function loadParentRegistrationDetail() {
        return buildRegistrationDetail();
    }
    export async function loadPublicRegistrationDetail() {
        return buildRegistrationDetail();
    }
    export async function loadStaffRegistrationDetail() {
        return buildRegistrationDetail();
    }
    export const VOLUNTEER_SCREENING_STATUSES = ['pending', 'submitted', 'cleared', 'flagged', 'expired', 'rejected'];
    export function normalizeVolunteerScreeningStatus(value) {
        return VOLUNTEER_SCREENING_STATUSES.includes(value) ? value : 'pending';
    }
    let screening = {
        screeningRequired: true,
        screeningProvider: 'Fixture provider',
        screeningStatus: 'pending',
        screeningProviderReference: 'FIXTURE-1'
    };
    export async function loadTeamRegistrationQueuePage(_teamId, _formId, options) {
        const reviews = options?.status === 'waitlisted' ? [] : [{
            id: 'review-1', status: 'pending', participantName: 'Fixture Volunteer',
            participant: {}, guardian: {}, ...screening
        }];
        return { reviews, lastDoc: null, hasMore: false, totalWaitlisted: 0 };
    }
    export async function loadTeamRegistrationRosterPlayers() {
        return [];
    }
    export async function approveTeamRegistrationForApp() {
        return { success: true };
    }
    export async function rejectTeamRegistrationForApp() {
        return { success: true };
    }
    export async function extendTeamRegistrationOfferForApp() {
        return { success: true };
    }
    export async function acceptTeamRegistrationOfferForApp() {
        return { success: true };
    }
    export async function updateRegistrationScreeningForApp(_user, _teamId, _formId, _registrationId, options) {
        screening = {
            ...screening,
            screeningStatus: options.status,
            screeningProviderReference: options.providerReference,
            screeningUpdatedByName: 'Fixture Manager'
        };
        return {
            screeningStatus: screening.screeningStatus,
            screeningProviderReference: screening.screeningProviderReference
        };
    }
    export async function loadRegistrationScreeningForApp() {
        return screening;
    }
`;

const parentCertificatesServiceMock = `
    const certificate = {
        id: 'cert-1',
        teamId: 'team-1',
        teamName: 'Bears',
        playerId: 'player-1',
        playerName: 'Pat Star',
        title: 'Hustle Award',
        narrative: 'Great effort.',
        url: 'https://allplays.ai/certificates.html#teamId=team-1&certificateId=cert-1'
    };
    export async function loadParentCertificate(_user, teamId, certificateId) {
        return teamId === certificate.teamId && certificateId === certificate.id ? certificate : null;
    }
    export async function loadParentCertificates() {
        window.__parentToolLoadCounts.certificates += 1;
        return [certificate];
    }
`;

async function mockParentToolsModules(page, { paymentsEnabled = false, staff = false } = {}) {
    await page.addInitScript(({ paymentsEnabled }) => {
        if (paymentsEnabled) {
            window.__ALLPLAYS_CONFIG__ = {
                ...(window.__ALLPLAYS_CONFIG__ || {}),
                paymentsEnabled: true
            };
        }
        window.__openedPublicUrls = [];
        window.__teamFeeCheckoutCalls = [];
        window.__sharedUrls = [];
        window.__accessRequests = [];
        window.__cancelledAccessRequests = [];
        window.__publicTeamLoads = 0;
        window.__playerLoads = [];
        window.__downloads = [];
        window.__familyCreates = [];
        window.__householdCreates = [];
        window.__householdRevoked = false;
        window.__householdRevocations = [];
        window.__householdRevocationShouldFail = false;
        window.__clipboardShouldFail = false;
        window.__parentToolLoadCounts = {
            fees: 0,
            calendar: 0,
            household: 0,
            share: 0,
            registrations: 0,
            certificates: 0
        };
        window.__mediaUploads = [];
        window.__mediaLinks = [];
        window.__mediaDeletes = [];
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: async (value) => {
                    if (window.__clipboardShouldFail) throw new Error('Clipboard unavailable.');
                    window.__copiedText = String(value);
                }
            }
        });
    }, { paymentsEnabled });

    await page.route(/\/src\/lib\/useAuth\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export function useAuth() {
                    window.__triggerSameUserRehydrate = () => {
                        window.location.hash = '/parent-tools/calendar?rehydrate=' + Date.now();
                    };
                    const user = {
                        uid: 'user-1',
                        email: 'parent@example.com',
                        displayName: 'Pat Parent',
                        roles: ${staff ? "['coach']" : "['parent']"},
                        coachOf: ${staff ? "['team-1']" : '[]'},
                        parentOf: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Pat Star', teamName: 'Bears' }]
                    };
                    return {
                        user,
                        profile: { parentOf: user.parentOf },
                        loading: false,
                        error: null,
                        roles: user.roles,
                        isParent: ${!staff},
                        isCoach: ${staff},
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
                export async function copyPublicText(value) {
                    window.__copiedText = String(value);
                    return 'copied';
                }
                export async function sharePublicUrl(input) {
                    window.__sharedUrls.push(input);
                    return 'shared';
                }
                export async function exportCalendarIcsFile(filename, text) {
                    if (window.__failNextCalendarExport) {
                        window.__failNextCalendarExport = false;
                        throw new Error('Calendar download interrupted.');
                    }
                    window.__downloads.push({ filename, text });
                    return 'downloaded';
                }
            `
        });
    });

    await page.route(/\/src\/lib\/parentToolsAccessService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                const playersByTeam = {
                    'team-1': [{ id: 'player-1', name: 'Pat Star', number: '9', photoUrl: null }],
                    'team-2': [
                        { id: 'player-2', name: 'Cam Comet', number: '22', photoUrl: null },
                        { id: 'player-3', name: 'Sam Comet', number: '31', photoUrl: null }
                    ]
                };
                let requests = [{ id: 'user-1__player-1', teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat Star', relation: 'Parent', status: 'pending' }];
                export async function loadParentAccessModel() {
                    return { requests };
                }
                export async function discoverParentAccessTeams(options = {}) {
                    window.__publicTeamLoads += 1;
                    if (options.cursor === 'cursor-2') {
                        return { teams: [{ id: 'team-2', name: 'Comets', sport: 'Soccer', city: 'Austin', state: 'TX' }], nextCursor: null };
                    }
                    return { teams: [{ id: 'team-1', name: 'Bears', sport: 'Basketball', zip: '66210' }], nextCursor: 'cursor-2' };
                }
                export async function loadParentAccessTeam(teamId) {
                    return { id: String(teamId), name: 'Bears', sport: 'Basketball', zip: '66210' };
                }
                export async function loadParentAccessPlayers(teamId) {
                    window.__playerLoads.push(String(teamId));
                    return playersByTeam[teamId] || [];
                }
                export async function submitParentAccessRequest(teamId, playerId, relation) {
                    window.__accessRequests.push({ teamId, playerId, relation });
                    requests = [...requests, {
                        id: 'user-1__' + playerId,
                        teamId,
                        teamName: teamId === 'team-2' ? 'Comets' : 'Bears',
                        playerId,
                        playerName: playersByTeam[teamId].find((player) => player.id === playerId).name,
                        relation,
                        status: 'pending'
                    }];
                    return { success: true };
                }
                export async function cancelParentAccessRequest(teamId, requestId) {
                    window.__cancelledAccessRequests.push({ teamId, requestId });
                    requests = requests.filter((request) => request.teamId !== teamId || request.id !== requestId);
                    return { success: true, requestId };
                }
            `
        });
    });

    await page.route(/\/src\/lib\/parentHouseholdService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: parentHouseholdServiceMock
        });
    });

    await page.route(/\/src\/lib\/parentFeesService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: parentFeesServiceMock
        });
    });

    await page.route(/\/src\/lib\/parentCalendarService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: parentCalendarServiceMock
        });
    });

    await page.route(/\/src\/lib\/parentFamilyShareService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: parentFamilyShareServiceMock
        });
    });

    await page.route(/\/src\/lib\/parentRegistrationsService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: parentRegistrationsServiceMock
        });
    });

    await page.route(/\/src\/lib\/parentCertificatesService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: parentCertificatesServiceMock
        });
    });

    await page.route(/\/src\/lib\/parentToolsService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export async function loadParentAccessModel() {
                    return {
                        requests: [{ id: 'request-1', teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat Star', relation: 'Parent', status: 'pending' }]
                    };
                }
                export async function discoverParentAccessTeams(options = {}) {
                    window.__publicTeamLoads += 1;
                    if (options.cursor === 'cursor-2') {
                        return { teams: [{ id: 'team-2', name: 'Comets', sport: 'Soccer', city: 'Austin', state: 'TX' }], nextCursor: null };
                    }
                    return { teams: [{ id: 'team-1', name: 'Bears', sport: 'Basketball', zip: '66210' }], nextCursor: 'cursor-2' };
                }
                export async function loadParentAccessTeam(teamId) {
                    return { id: String(teamId), name: 'Bears', sport: 'Basketball', zip: '66210' };
                }
                export async function loadParentAccessPlayers(teamId) {
                    window.__playerLoads.push(String(teamId));
                    if (String(teamId) === 'team-2') {
                        return [
                            { id: 'player-2', name: 'Cam Comet', number: '22', photoUrl: null },
                            { id: 'player-3', name: 'Sam Comet', number: '31', photoUrl: null }
                        ];
                    }
                    return [{ id: 'player-1', name: 'Pat Star', number: '9', photoUrl: null }];
                }
                export async function submitParentAccessRequest(teamId, playerId, relation) {
                    window.__accessRequests.push({ teamId, playerId, relation });
                    return { success: true };
                }
                export async function loadParentHouseholdInviteModel() {
                    window.__parentToolLoadCounts.household += 1;
                    return {
                        linkedPlayers: [{ teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat Star', playerNumber: '9' }],
                        members: []
                    };
                }
                export async function createParentHouseholdMemberInvite() {
                    return { code: 'HOUSE123', inviteUrl: 'https://allplays.ai/accept-invite.html?code=HOUSE123' };
                }
                export async function loadParentFeesForApp() {
                    window.__parentToolLoadCounts.fees += 1;
                    return [{
                        id: 'fee-1',
                        title: 'Team dues',
                        teamId: 'team-1',
                        teamName: 'Bears',
                        playerName: 'Pat Star',
                        status: 'open',
                        amountLabel: '$120',
                        dueLabel: 'Jun 1',
                        statusLabel: 'Open',
                        balanceDueCents: 12000,
                        checkoutUrl: 'https://checkout.stripe.com/c/pay/fee',
                        canPay: true,
                        lineItems: [{ title: 'Season', amountCents: 12000 }],
                        installments: [{ label: 'Deposit', amountCents: 6000 }],
                        ledgerEntries: [{ label: 'Adjustment', amountCents: -1000 }]
                    }];
                }
                export async function initiateParentTeamFeeCheckout() {
                    return { success: true, checkoutUrl: 'https://checkout.stripe.com/c/pay/created-fee' };
                }
                export async function loadParentCalendarTools() {
                    window.__parentToolLoadCounts.calendar += 1;
                    return {
                        events: [{ teamId: 'team-1', teamName: 'Bears', title: 'Practice', opponent: '', date: new Date('2100-06-01T18:00:00Z') }],
                        teams: [{ teamId: 'team-1', teamName: 'Bears', eventCount: 1 }]
                    };
                }
                export function buildParentScheduleIcs() {
                    return 'BEGIN:VCALENDAR\\r\\nEND:VCALENDAR';
                }
                export function downloadIcs(filename, text) {
                    window.__downloads.push({ filename, text });
                }
                export function getCalendarEventShareText(event) {
                    return event.teamName + ' ' + event.title;
                }
                export async function getPrivateTeamCalendarFeedUrl() {
                    return 'https://feed.example.test/team-1.ics';
                }
                export function getAppleCalendarFeedUrl(url) {
                    return 'webcal://' + url.replace(/^https?:\\/\\//, '');
                }
                export function getGoogleCalendarFeedUrl(url) {
                    return 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent(url);
                }
                export async function loadFamilyShareModel() {
                    window.__parentToolLoadCounts.share += 1;
                    return {
                        children: [{ teamId: 'team-1', playerId: 'player-1', playerName: 'Pat Star' }],
                        tokens: [{ id: 'token-1', label: 'Grandma', url: 'https://allplays.ai/app/#/family/token-1', childCount: 1, extraCalendarUrls: [] }]
                    };
                }
                export async function createParentFamilyShare(user, label, urls) {
                    window.__familyCreates.push({ label, urls });
                    return { tokenId: 'token-2', url: 'https://allplays.ai/app/#/family/token-2' };
                }
                export async function revokeParentFamilyShare() {}
                export async function updateParentFamilyShareCalendars() {}
                export async function loadParentCertificates() {
                    window.__parentToolLoadCounts.certificates += 1;
                    return [{
                        id: 'cert-1',
                        teamId: 'team-1',
                        teamName: 'Bears',
                        playerId: 'player-1',
                        playerName: 'Pat Star',
                        title: 'Hustle Award',
                        narrative: 'Great effort.',
                        url: 'https://allplays.ai/certificates.html#teamId=team-1&certificateId=cert-1'
                    }];
                }
                export async function loadTeamMediaForApp() {
                    return {
                        team: { id: 'team-1', name: 'Bears' },
                        canManage: false,
                        canContribute: true,
                        folders: [{
                            id: 'folder-1',
                            name: 'Game photos',
                            visibility: 'team',
                            itemCount: 1,
                            items: [{ id: 'photo-1', title: 'Tipoff', type: 'photo', uploadedBy: 'user-1', url: 'https://img.example.test/tipoff.jpg' }]
                        }]
                    };
                }
                export async function createTeamMediaAlbumForApp() {
                    return 'folder-2';
                }
                const nextMediaOrderByFolder = new Map();
                export async function reserveParentTeamMediaOrderRange(teamId, folderId, count) {
                    if (window.__rejectNextMediaReservation) {
                        window.__rejectNextMediaReservation = false;
                        throw new Error('firestore/unavailable');
                    }
                    const key = JSON.stringify([teamId, folderId]);
                    const start = nextMediaOrderByFolder.get(key) ?? 10;
                    nextMediaOrderByFolder.set(key, start + count);
                    return Array.from({ length: count }, (_, index) => start + index);
                }
                export async function uploadParentTeamMediaPhoto(teamId, folderId, file, order) {
                    window.__mediaUploads.push({ type: 'photo', teamId, folderId, name: file.name, order });
                    return 'photo-2';
                }
                export async function uploadParentTeamMediaFile(teamId, folderId, file, order) {
                    window.__mediaUploads.push({ type: 'file', teamId, folderId, name: file.name, order });
                    return 'file-1';
                }
                export async function addParentTeamMediaLink(teamId, folderId, title, url) {
                    const parsed = new URL(String(url || '').trim());
                    const host = parsed.hostname.toLowerCase();
                    if (!['youtube.com', 'youtu.be', 'vimeo.com'].some((allowed) => host === allowed || host.endsWith('.' + allowed))) {
                        throw new Error('Enter a valid YouTube or Vimeo URL.');
                    }
                    window.__mediaLinks.push({ teamId, folderId, title, url });
                    return 'link-1';
                }
                export async function deleteTeamMediaItemForApp(teamId, item) {
                    window.__mediaDeletes.push({ teamId, itemId: item.id });
                    await new Promise((resolve) => setTimeout(resolve, 50));
                    return undefined;
                }
                export async function bulkDeleteTeamMediaItemsForApp() {
                    return undefined;
                }
                export async function updateTeamMediaItemForApp() {
                    return undefined;
                }
                export async function moveTeamMediaItemForApp() {
                    return undefined;
                }
                export async function setTeamMediaAlbumCoverForApp() {
                    return undefined;
                }
            `
        });
    });
}

test('mobile registration review saves volunteer screening and refreshes the same applicant', async ({ page, baseURL }) => {
    await mockParentToolsModules(page, { staff: true });
    await page.goto(appUrl(baseURL, '/teams/team-1/registrations/form-1'), { waitUntil: 'domcontentloaded' });

    const panel = page.getByTestId('registration-screening-panel');
    await expect(panel.getByText('Provider: Fixture provider')).toBeVisible();
    await panel.getByLabel('Screening status').selectOption('cleared');
    await panel.getByLabel('Screening provider reference').fill('');
    await panel.getByRole('button', { name: 'Save screening' }).click();

    await expect(panel.getByText('Updated by Fixture Manager')).toBeVisible();
    await expect(panel.getByText('cleared', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(panel.getByLabel('Screening provider reference')).toHaveValue('');
    await expect(page.getByRole('heading', { name: 'Fixture Volunteer' })).toBeVisible();
});

test('parent tools hub completes access, fees, calendars, share, registration, and awards flows', async ({ page, baseURL }) => {
    await mockParentToolsModules(page, { paymentsEnabled: true });
    await page.goto(appUrl(baseURL, '/parent-tools/access'), { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Family workflows' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Request player access')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request access without a code' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__publicTeamLoads)).toBe(0);
    await expect.poll(() => page.evaluate(() => window.__playerLoads.length)).toBe(0);
    // P09 scopes cleanup to the nearest semantic container of the exact player text.
    const requestCard = (playerName) => page.getByText(playerName, { exact: true })
        .locator('xpath=ancestor-or-self::article[1]');
    const existingRequest = requestCard('Pat Star');
    const newRequest = requestCard('Sam Comet');
    const cancelRequest = { name: 'Cancel request', exact: true };
    await expect(existingRequest.getByText('pending', { exact: true })).toBeVisible();
    await expect(newRequest).toHaveCount(0);

    await page.getByRole('button', { name: 'Request access without a code' }).click();
    await expect.poll(() => page.evaluate(() => window.__publicTeamLoads)).toBe(0);
    await page.getByRole('button', { name: 'Browse' }).click();
    await expect.poll(() => page.evaluate(() => window.__publicTeamLoads)).toBe(1);
    await expect(page.getByLabel('Team', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Load more teams' }).click();
    await expect.poll(() => page.evaluate(() => window.__publicTeamLoads)).toBe(2);
    await page.getByLabel('Team', { exact: true }).selectOption('team-2');
    await expect.poll(() => page.evaluate(() => window.__playerLoads)).toEqual(['team-2']);
    const playerChooser = page.getByLabel('Player', { exact: true });
    const sendRequestButton = page.getByRole('button', { name: 'Send request', exact: true });
    await expect(playerChooser).toBeVisible();
    await expect(playerChooser.getByRole('option', { name: '#22 Cam Comet' })).toHaveCount(1);
    await expect(playerChooser.getByRole('option', { name: '#31 Sam Comet' })).toHaveCount(1);
    await expect(playerChooser).toHaveValue('');
    await expect(sendRequestButton).toBeDisabled();
    await expect.poll(() => page.evaluate(() => window.__accessRequests)).toEqual([]);
    await playerChooser.selectOption('player-3');
    await expect(sendRequestButton).toBeEnabled();
    await expect.poll(() => page.evaluate(() => window.__accessRequests)).toEqual([]);
    await sendRequestButton.click();
    await expect.poll(() => page.evaluate(() => window.__accessRequests.at(-1))).toEqual({ teamId: 'team-2', playerId: 'player-3', relation: 'Parent' });
    await expect(newRequest.getByText('pending', { exact: true })).toBeVisible();
    await newRequest.getByRole('button', cancelRequest).click();
    await expect.poll(() => page.evaluate(() => window.__cancelledAccessRequests)).toEqual([{ teamId: 'team-2', requestId: 'user-1__player-3' }]);
    await expect(page.getByText('Access request cancelled.')).toBeVisible();
    await expect(newRequest).toHaveCount(0);
    await expect(existingRequest.getByText('pending', { exact: true })).toBeVisible();
    await expect(existingRequest.getByRole('button', cancelRequest)).toBeEnabled();

    await page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Fees' }).click();
    await expect(page.getByText('Team dues')).toBeVisible();
    await expect(page.getByText('Line items')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Pay fee/ })).toBeVisible();
    await page.getByRole('button', { name: 'View details' }).click();
    await expect(page.getByText('Line items')).toBeVisible();
    await page.getByRole('button', { name: /Pay fee/ }).click();
    await expect.poll(() => page.evaluate(() => window.__teamFeeCheckoutCalls)).toEqual([{
        teamId: 'team-1',
        batchId: 'batch-1',
        recipientId: 'recipient-1'
    }]);
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://checkout.stripe.com/c/pay/created-fee');

    await page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Calendar' }).click();
    await expect(page.getByText('Calendar tools')).toBeVisible();
    await page.getByRole('button', { name: /Download/ }).click();
    await expect.poll(() => page.evaluate(() => window.__downloads.at(-1)?.filename)).toBe('all-plays-family-schedule.ics');
    await page.getByRole('button', { name: /Copy agenda/ }).click();
    await expect.poll(() => page.evaluate(() => window.__copiedText)).toBe('Bears Practice');
    await page.getByRole('button', { name: 'Apple' }).click();
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('webcal://feed.example.test/team-1.ics');

    await page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Share' }).click();
    await expect(page.getByText('Family share')).toBeVisible();
    await page.getByPlaceholder(/Label/).fill('Grandpa');
    await page.evaluate(() => {
        window.__clipboardShouldFail = true;
    });
    await page.getByRole('button', { name: /Create share link/ }).click();
    await expect.poll(() => page.evaluate(() => window.__familyCreates.at(-1))).toEqual({ label: 'Grandpa', urls: [] });
    await expect(page.getByText('https://allplays.ai/app/#/family/token-2')).toBeVisible();
    await page.getByRole('button', { name: 'Share newly created family link' }).click();
    await expect.poll(() => page.evaluate(() => window.__sharedUrls.at(-1)?.url)).toBe('https://allplays.ai/app/#/family/token-2');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

    await page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Register' }).click();
    await expect(page.getByText('Summer Camp')).toBeVisible();
    await expect(page.getByRole('link', { name: /Review/ })).toBeVisible();
    await page.getByRole('button', { name: /Legacy form/ }).click();
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://allplays.ai/registration.html?teamId=team-1&formId=form-1');
    await page.getByRole('link', { name: /Review/ }).click();
    const registrationDescription = page.getByLabel('Registration description');
    await expect(registrationDescription).toHaveText('Skills week');
    await expect(page.getByRole('heading', { name: 'Participant information' })).toBeVisible();
    expect(await page.evaluate(() => {
        const description = document.querySelector('[aria-label="Registration description"]');
        const participantHeading = Array.from(document.querySelectorAll('h2')).find((heading) => heading.textContent?.trim() === 'Participant information');
        return Boolean(description && participantHeading && (description.compareDocumentPosition(participantHeading) & Node.DOCUMENT_POSITION_FOLLOWING));
    })).toBe(true);
    await expect(page.getByRole('button', { name: 'Pay registration with Stripe' })).toBeVisible();
    await page.getByRole('button', { name: 'Pay registration with Stripe' }).click();
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://checkout.stripe.com/c/pay/registration-checkout');

    await page.goto(appUrl(baseURL, '/parent-tools/certificates'), { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Hustle Award')).toBeVisible();
    await page.getByRole('button', { name: 'Share' }).last().click();
    await expect.poll(() => page.evaluate(() => window.__sharedUrls.at(-1)?.url)).toBe('https://allplays.ai/certificates.html#teamId=team-1&certificateId=cert-1');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('parent calendar Retry restarts an interrupted ICS export', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mockParentToolsModules(page);
    await page.goto(appUrl(baseURL, '/parent-tools/calendar'), { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Keep calendars updated' })).toBeVisible();
    expect(pageErrors).toEqual([]);

    await page.evaluate(() => { window.__failNextCalendarExport = true; });
    await page.getByRole('button', { name: 'Download .ics', exact: true }).click();
    await expect(page.getByText('Calendar download interrupted.')).toBeVisible();
    const loadsBeforeRetry = await page.evaluate(() => window.__parentToolLoadCounts.calendar);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();

    await expect.poll(() => page.evaluate(() => window.__downloads.map(({ filename }) => filename)))
        .toEqual(['all-plays-family-schedule.ics']);
    await expect(page.getByText('Calendar download started.')).toBeVisible();
    expect(await page.evaluate(() => window.__parentToolLoadCounts.calendar)).toBe(loadsBeforeRetry);
    expect(pageErrors).toEqual([]);
});

test('mobile household panel confirms revocation and removes the caregiver membership', async ({ page, baseURL }) => {
    await mockParentToolsModules(page);
    await page.goto(appUrl(baseURL, '/parent-tools/household'), { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Casey Caregiver')).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: 'Revoke Casey Caregiver access to Pat Star' }).click();

    const confirmation = page.getByRole('dialog', { name: 'Revoke household access?' });
    await expect(confirmation).toContainText('Casey Caregiver will lose access to Pat Star.');
    const householdLoadsBeforeRevocation = await page.evaluate(() => window.__parentToolLoadCounts.household);
    await confirmation.getByRole('button', { name: 'Revoke access' }).click();

    await expect.poll(() => page.evaluate(() => window.__householdRevocations)).toEqual(['member-1']);
    await expect.poll(() => page.evaluate(() => window.__parentToolLoadCounts.household)).toBe(householdLoadsBeforeRevocation + 1);
    await expect(page.getByText('No active household access')).toBeVisible();
    await expect(page.getByText('Casey Caregiver')).toHaveCount(0);
    await expect(page.getByText('Pat Star')).toHaveCount(1);
});

test('mobile household panel preserves membership when revocation fails', async ({ page, baseURL }) => {
    await mockParentToolsModules(page);
    await page.goto(appUrl(baseURL, '/parent-tools/household'), { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
        window.__householdRevocationShouldFail = true;
    });

    const householdPanel = page.locator('section.app-card').filter({ hasText: 'Active household access' });
    await expect(householdPanel.getByText('Casey Caregiver')).toBeVisible({ timeout: 15000 });
    await expect(householdPanel).toContainText('Caregiver for Pat Star #9 - Bears');
    await page.getByRole('button', { name: 'Revoke Casey Caregiver access to Pat Star' }).click();
    await page.getByRole('dialog', { name: 'Revoke household access?' }).getByRole('button', { name: 'Revoke access' }).click();

    await expect(page.getByText('Unable to revoke household access.')).toBeVisible();
    await expect(householdPanel.getByText('Casey Caregiver')).toBeVisible();
    await expect(householdPanel).toContainText('Caregiver for Pat Star #9 - Bears');

    const householdLoadsBeforeRefresh = await page.evaluate(() => window.__parentToolLoadCounts.household);
    await page.getByRole('button', { name: 'Refresh' }).first().click();
    await expect.poll(() => page.evaluate(() => window.__parentToolLoadCounts.household)).toBe(householdLoadsBeforeRefresh + 1);
    await expect(householdPanel.getByText('Casey Caregiver')).toBeVisible();
    await expect(householdPanel).toContainText('Caregiver for Pat Star #9 - Bears');
});

for (const viewport of [{ width: 320, height: 720 }, { width: 390, height: 844 }]) {
    test(`existing family share actions are thumb-friendly at ${viewport.width}px`, async ({ page, baseURL }) => {
        await page.setViewportSize(viewport);
        await mockParentToolsModules(page);
        await page.goto(appUrl(baseURL, '/parent-tools/share'), { waitUntil: 'domcontentloaded' });

        const tokenCard = page.locator('section.app-card').filter({ hasText: 'Grandma' });
        await expect(tokenCard).toBeVisible({ timeout: 15000 });
        const actions = tokenCard.getByRole('button').filter({ hasText: /^(Copy|Share|Feeds|Revoke)$/ });
        await expect(actions).toHaveCount(4);

        const geometry = await actions.evaluateAll((buttons) => buttons.map((button) => {
            const rect = button.getBoundingClientRect();
            return {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                height: rect.height,
                fullyVisible: button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight
            };
        }));
        const cardRect = await tokenCard.evaluate((card) => {
            const rect = card.getBoundingClientRect();
            return { left: rect.left, right: rect.right };
        });

        expect(geometry.every(({ left, right, height, fullyVisible }) => left >= cardRect.left && right <= cardRect.right && height >= 44 && fullyVisible)).toBe(true);
        expect(Math.abs(geometry[0].top - geometry[1].top)).toBeLessThan(1);
        expect(Math.abs(geometry[2].top - geometry[3].top)).toBeLessThan(1);
        expect(geometry[2].top).toBeGreaterThan(geometry[0].top);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });
}

test.describe('desktop Family navigation', () => {
    test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

    test('keeps Family in persistent navigation and active for nested tools', async ({ page, baseURL }) => {
        await mockParentToolsModules(page);
        await page.goto(appUrl(baseURL, '/parent-tools/fees'), { waitUntil: 'domcontentloaded' });

        const primaryNav = page.getByRole('navigation', { name: 'Primary navigation' });
        const familyLink = primaryNav.getByRole('link', { name: 'Family' });
        await expect(familyLink).toBeVisible();
        await expect(familyLink).toHaveClass(/bg-primary-50/);

        await primaryNav.getByRole('link', { name: 'My Teams' }).click();
        await expect(page).toHaveURL(/#\/teams(?:\/team-1)?$/);
        await primaryNav.getByRole('link', { name: 'Family' }).click();
        await expect(page.getByRole('heading', { name: 'Family workflows' })).toBeVisible();
    });
});

test('mobile navigation keeps frequent destinations visible and exposes Family through More', async ({ page, baseURL }) => {
    await mockParentToolsModules(page);
    await page.goto(appUrl(baseURL, '/parent-tools/fees'), { waitUntil: 'domcontentloaded' });

    const primaryNav = page.getByRole('navigation', { name: 'Primary navigation' });
    await expect(primaryNav.getByRole('link')).toHaveCount(4);
    expect(await primaryNav.getByRole('link').allTextContents()).toEqual(['Home', 'Schedule', 'Messages', 'My Teams']);
    expect(await primaryNav.locator('a, button').evaluateAll((targets) => targets.every((target) => target.getBoundingClientRect().height >= 44))).toBe(true);
    const moreButton = primaryNav.getByRole('button', { name: 'More' });
    await expect(moreButton).toHaveAttribute('aria-current', 'page');

    await moreButton.click();
    const moreDialog = page.getByRole('dialog', { name: 'More from ALL PLAYS' });
    await expect(moreDialog).toBeVisible();
    await expect(moreDialog.getByRole('link', { name: /Profile/ })).toHaveAttribute('href', /#\/profile$/);
    await expect(moreDialog.getByRole('link', { name: /Family/ })).toHaveAttribute('aria-current', 'page');
    await expect(moreDialog.getByRole('link', { name: /Discover/ })).toHaveAttribute('href', /#\/discover$/);
    expect(await moreDialog.locator('a, button').evaluateAll((targets) => targets.every((target) => target.getBoundingClientRect().height >= 44))).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

    await page.keyboard.press('Escape');
    await expect(moreDialog).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Fees' })).toHaveAttribute('aria-current', 'page');
});

test('parent fees workflow renders payment states and blocks overlapping checkout', async ({ page, baseURL }) => {
    await mockParentToolsModules(page, { paymentsEnabled: true });
    await page.addInitScript(() => {
        window.__teamFeeCheckoutCalls = [];
        window.__resolveTeamFeeCheckout = null;
    });
    await page.unroute(/\/src\/lib\/parentFeesService\.ts(\?.*)?$/);
    await page.route(/\/src\/lib\/parentFeesService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                export function getTrustedStripeCheckoutUrl(value) {
                    try {
                        const parsed = new URL(String(value || '').trim());
                        return parsed.protocol === 'https:'
                            && parsed.hostname === 'checkout.stripe.com'
                            && !parsed.username
                            && !parsed.password
                            && !parsed.port
                            ? String(value || '').trim()
                            : '';
                    } catch {
                        return '';
                    }
                }
                export async function loadParentFeesForApp() {
                    window.__parentToolLoadCounts.fees += 1;
                    return [{
                        id: 'fee-online',
                        title: 'Online registration',
                        teamId: 'team-1',
                        batchId: 'batch-online',
                        recipientId: 'recipient-online',
                        teamName: 'Bears',
                        playerName: 'Pat Star',
                        status: 'unpaid',
                        amountLabel: '$125',
                        dueLabel: 'Jul 1',
                        statusLabel: 'Open',
                        balanceDueCents: 12500,
                        checkoutUrl: '',
                        canPay: true,
                        checkoutInitiatable: true,
                        paymentAction: 'createCheckout',
                        lineItems: [],
                        installments: [],
                        ledgerEntries: []
                    }, {
                        id: 'fee-second-online',
                        title: 'Tournament fee',
                        teamId: 'team-1',
                        batchId: 'batch-second',
                        recipientId: 'recipient-second',
                        teamName: 'Bears',
                        playerName: 'Pat Star',
                        status: 'unpaid',
                        amountLabel: '$80',
                        dueLabel: 'Jul 8',
                        statusLabel: 'Open',
                        balanceDueCents: 8000,
                        checkoutUrl: '',
                        canPay: true,
                        checkoutInitiatable: true,
                        paymentAction: 'createCheckout',
                        lineItems: [],
                        installments: [],
                        ledgerEntries: []
                    }, {
                        id: 'fee-offline',
                        title: 'Cash registration',
                        teamId: 'team-1',
                        batchId: 'batch-offline',
                        recipientId: 'recipient-offline',
                        teamName: 'Bears',
                        playerName: 'Pat Star',
                        status: 'unpaid',
                        amountLabel: '$65',
                        dueLabel: 'Jul 15',
                        statusLabel: 'Open',
                        balanceDueCents: 6500,
                        checkoutUrl: '',
                        canPay: false,
                        checkoutInitiatable: false,
                        paymentAction: '',
                        offlinePaymentInstructions: 'Bring cash or check to practice.',
                        lineItems: [],
                        installments: [],
                        ledgerEntries: []
                    }, {
                        id: 'fee-paid',
                        title: 'Paid registration',
                        teamId: 'team-1',
                        batchId: 'batch-paid',
                        recipientId: 'recipient-paid',
                        teamName: 'Bears',
                        playerName: 'Pat Star',
                        status: 'paid',
                        amountLabel: '$125',
                        dueLabel: 'Paid',
                        statusLabel: 'Paid',
                        balanceDueCents: 0,
                        canPay: false,
                        checkoutInitiatable: false,
                        paymentAction: '',
                        lineItems: [],
                        installments: [],
                        ledgerEntries: [{ label: 'Paid by card', amountCents: 12500 }]
                    }, {
                        id: 'fee-canceled',
                        title: 'Canceled registration',
                        teamId: 'team-1',
                        batchId: 'batch-canceled',
                        recipientId: 'recipient-canceled',
                        teamName: 'Bears',
                        playerName: 'Pat Star',
                        status: 'canceled',
                        amountLabel: '$65',
                        dueLabel: 'Canceled',
                        statusLabel: 'Canceled',
                        balanceDueCents: 0,
                        canPay: false,
                        checkoutInitiatable: false,
                        paymentAction: '',
                        lineItems: [],
                        installments: [],
                        ledgerEntries: []
                    }];
                }
                export async function initiateParentTeamFeeCheckout(teamId, batchId, recipientId) {
                    window.__teamFeeCheckoutCalls.push({ teamId, batchId, recipientId });
                    return new Promise((resolve) => {
                        window.__resolveTeamFeeCheckout = () => resolve({ success: true, checkoutUrl: 'https://checkout.stripe.com/c/pay/online-registration' });
                    });
                }
            `
        });
    });

    await page.goto(appUrl(baseURL, '/parent-tools/fees'), { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Online registration')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Cash registration')).toBeVisible();
    await expect(page.getByText('Bring cash or check to practice.')).toBeVisible();
    await expect(page.getByText('Paid registration')).toBeHidden();
    await expect(page.getByText('Canceled registration')).toBeHidden();

    const onlineCard = page.locator('section.app-card', { hasText: 'Online registration' });
    const secondOnlineCard = page.locator('section.app-card', { hasText: 'Tournament fee' });
    const offlineCard = page.locator('section.app-card', { hasText: 'Cash registration' });
    await expect(onlineCard.getByRole('button', { name: /Pay fee/ })).toBeVisible();
    await expect(secondOnlineCard.getByRole('button', { name: /Pay fee/ })).toBeVisible();
    await expect(offlineCard.getByRole('button', { name: /Pay fee/ })).toHaveCount(0);

    await onlineCard.getByRole('button', { name: /Pay fee/ }).click();
    await expect(onlineCard.getByRole('button', { name: /Opening checkout/ })).toBeVisible();
    await expect(secondOnlineCard.getByRole('button', { name: /Pay fee/ })).toBeDisabled();
    await expect.poll(() => page.evaluate(() => window.__teamFeeCheckoutCalls)).toEqual([{
        teamId: 'team-1',
        batchId: 'batch-online',
        recipientId: 'recipient-online'
    }]);

    await page.evaluate(() => window.__resolveTeamFeeCheckout());
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://checkout.stripe.com/c/pay/online-registration');

    await page.getByRole('button', { name: 'All' }).click();
    await expect(page.getByText('Paid registration')).toBeVisible();
    await expect(page.getByText('Canceled registration')).toBeVisible();
});

test('same-user parent auth rehydrate does not reload visited hidden panels', async ({ page, baseURL }) => {
    await mockParentToolsModules(page);
    await page.goto(appUrl(baseURL, '/parent-tools/access'), { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Request player access')).toBeVisible({ timeout: 15000 });
    await page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Fees' }).click();
    await expect(page.getByText('Team dues')).toBeVisible();
    await page.getByRole('navigation', { name: 'Family tools' }).getByRole('link', { name: 'Calendar' }).click();
    await expect(page.getByText('Calendar tools')).toBeVisible();

    const countsBeforeRehydrate = await page.evaluate(() => ({ ...window.__parentToolLoadCounts }));
    expect(countsBeforeRehydrate.fees).toBeGreaterThan(0);
    expect(countsBeforeRehydrate.calendar).toBeGreaterThan(0);

    await page.evaluate(() => window.__triggerSameUserRehydrate());
    await expect(page.getByText('Calendar tools')).toBeVisible();
    await expect.poll(() => page.evaluate(() => ({ ...window.__parentToolLoadCounts }))).toEqual(countsBeforeRehydrate);
});

test('awards deep links surface the requested certificate first on mobile', async ({ page, baseURL }) => {
    await mockParentToolsModules(page);
    await page.route(/\/src\/lib\/parentCertificatesService\.ts(\?.*)?$/, async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
                const certificates = [{
                    id: 'cert-2',
                    teamId: 'team-2',
                    teamName: 'Falcons',
                    playerId: 'player-2',
                    playerName: 'Taylor Wings',
                    title: 'Leadership Award',
                    narrative: 'Great teammate.',
                    url: 'https://allplays.ai/certificates.html#teamId=team-2&certificateId=cert-2'
                }, {
                    id: 'cert-1',
                    teamId: 'team-1',
                    teamName: 'Bears',
                    playerId: 'player-1',
                    playerName: 'Pat Star',
                    title: 'Hustle Award',
                    narrative: 'Great effort.',
                    url: 'https://allplays.ai/certificates.html#teamId=team-1&certificateId=cert-1'
                }];
                export async function loadParentCertificate(_user, teamId, certificateId) {
                    return certificates.find((certificate) => certificate.teamId === teamId && certificate.id === certificateId) || null;
                }
                export async function loadParentCertificates() {
                    return certificates;
                }
            `
        });
    });

    await page.goto(appUrl(baseURL, '/parent-tools/certificates?teamId=team-1&certificateId=cert-1'), { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Opened from a notification')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Hustle Award', { exact: true })).toBeVisible();
    await expect(page.getByText('Leadership Award', { exact: true })).toHaveCount(0);
    const activeAwardsTab = page.getByRole('link', { name: 'Awards', exact: true });
    await expect(activeAwardsTab).toHaveAttribute('aria-current', 'page');
    await expect.poll(async () => {
        const tabBox = await activeAwardsTab.boundingBox();
        return Boolean(tabBox && tabBox.x >= 0 && tabBox.x + tabBox.width <= 390);
    }).toBe(true);
    const requestedAwardCard = page.locator('section.app-card', { hasText: 'Hustle Award' });
    const viewAwardButton = requestedAwardCard.getByRole('button', { name: 'View award' });
    await expect(viewAwardButton).toBeVisible();
    const box = await viewAwardButton.boundingBox();
    expect(box && box.y + box.height).toBeLessThanOrEqual(844);
    await expect(requestedAwardCard.getByRole('button', { name: 'Share' })).toBeVisible();
    await viewAwardButton.click();
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://allplays.ai/certificates.html#teamId=team-1&certificateId=cert-1');

    await page.getByRole('button', { name: 'Show all awards' }).click();
    await expect(page.getByText('Leadership Award')).toBeVisible();
    await expect(requestedAwardCard.getByRole('button', { name: 'View award' })).toBeVisible();
    await expect(requestedAwardCard.getByRole('button', { name: 'Share' })).toBeVisible();
    const leadershipAwardCard = page.locator('section.app-card', { hasText: 'Leadership Award' });
    await expect(leadershipAwardCard.getByRole('button', { name: 'Open' })).toBeVisible();
    await expect(leadershipAwardCard.getByRole('button', { name: 'Share' })).toBeVisible();
});

test('team media route supports photo upload, file upload, link add, and media open', async ({ page, baseURL }) => {
    await mockParentToolsModules(page);
    await page.goto(appUrl(baseURL, '/teams/team-1/media'), { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Bears media' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Game photos' })).toBeVisible();
    await expect(page.getByText('Tipoff')).toBeVisible();

    await page.locator('input[accept="image/*"]').setInputFiles([
        { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('photo') },
        { name: 'photo-2.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('photo-2') }
    ]);
    await expect.poll(() => page.evaluate(() => window.__mediaUploads)).toEqual([
        { type: 'photo', teamId: 'team-1', folderId: 'folder-1', name: 'photo.jpg', order: 10 },
        { type: 'photo', teamId: 'team-1', folderId: 'folder-1', name: 'photo-2.jpg', order: 11 }
    ]);

    await page.locator('input[accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx"]').setInputFiles({
        name: 'packet.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('packet')
    });
    await expect.poll(() => page.evaluate(() => window.__mediaUploads.at(-1))).toEqual({ type: 'file', teamId: 'team-1', folderId: 'folder-1', name: 'packet.pdf', order: 12 });

    await page.getByPlaceholder('Video title').fill('Replay');
    await page.getByPlaceholder('https://...').fill('https://example.com/not-a-video');
    await page.getByRole('button', { name: /Add link/ }).click();
    await expect(page.getByText('Enter a valid YouTube or Vimeo URL.')).toBeVisible();
    await expect(page.getByPlaceholder('Video title')).toHaveValue('Replay');
    await expect(page.getByPlaceholder('https://...')).toHaveValue('https://example.com/not-a-video');
    expect(await page.evaluate(() => window.__mediaLinks)).toEqual([]);

    await page.getByPlaceholder('https://...').fill('https://youtu.be/replay123');
    await page.getByRole('button', { name: /Add link/ }).click();
    await expect.poll(() => page.evaluate(() => window.__mediaLinks.at(-1))).toEqual({ teamId: 'team-1', folderId: 'folder-1', title: 'Replay', url: 'https://youtu.be/replay123' });

    await page.getByRole('button', { name: 'Open Tipoff' }).click();
    await expect.poll(() => page.evaluate(() => window.__openedPublicUrls.at(-1))).toBe('https://img.example.test/tipoff.jpg');

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /Delete Tipoff/ }).click();
    await expect(page.getByRole('button', { name: /Game photos/ })).toBeEnabled();
    await expect.poll(() => page.evaluate(() => window.__mediaDeletes.at(-1))).toEqual({ teamId: 'team-1', itemId: 'photo-1' });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

for (const kind of ['photo', 'file']) {
    test(`team media reservation ${kind} failure clears progress and retries the same selection`, async ({ page, baseURL }) => {
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        await mockParentToolsModules(page);
        await page.goto(appUrl(baseURL, '/teams/team-1/media'), { waitUntil: 'domcontentloaded' });
        await expect(page.getByRole('heading', { name: 'Bears media' })).toBeVisible();
        await page.evaluate(() => { window.__rejectNextMediaReservation = true; });
        const input = page.locator(kind === 'photo' ? 'input[accept="image/*"]' : 'input[accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.ppt,.pptx"]');
        const files = [1, 2].map((index) => ({
            name: `retry-${index}.${kind === 'photo' ? 'jpg' : 'pdf'}`,
            mimeType: kind === 'photo' ? 'image/jpeg' : 'application/pdf',
            buffer: Buffer.from(`data-${index}`)
        }));
        await input.setInputFiles(files);
        await expect(page.getByText(`No ${kind}s uploaded. Check your connection and try again.`, { exact: true })).toBeVisible();
        const progress = page.getByLabel('Upload progress list');
        await expect(progress.getByText('Upload failed.', { exact: true })).toHaveCount(2);
        await expect(progress.getByText('Uploading…', { exact: true })).toHaveCount(0);
        expect(await page.evaluate(() => window.__mediaUploads)).toEqual([]);
        await expect(input).toHaveValue('');
        await expect(page.getByRole('button', { name: 'Photo', exact: true })).toBeEnabled();
        await expect(page.getByRole('button', { name: 'File', exact: true })).toBeEnabled();
        await input.setInputFiles(files);
        await expect(page.getByText(`2 ${kind}s uploaded.`, { exact: true })).toBeVisible();
        await expect(progress.getByText('Uploaded', { exact: true })).toHaveCount(2);
        await expect(progress.getByText('Uploading…', { exact: true })).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => window.__mediaUploads.map((item) => item.order))).toEqual([10, 11]);
        await expect(input).toHaveValue('');
        expect(pageErrors).toEqual([]);
    });
}

test('registration history belongs to the current parent across account changes', async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await mockParentToolsModules(page);
    await page.route(/\/src\/lib\/useAuth\.ts(\?.*)?$/, (route) => route.fulfill({
        status: 200, contentType: 'application/javascript', body: `
            export function useAuth() {
                const uid = window.__nextParent ? 'parent-2' : 'parent-1';
                const user = { uid, email: uid + '@example.com', emailVerified: true, displayName: 'Parent', roles: ['parent'], parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] };
                return { user, profile: null, loading: false, error: null, roles: ['parent'], isParent: true, isCoach: false, isAdmin: false, isPlatformAdmin: false, refresh: async () => {}, signOut: async () => {} };
            }
        `
    }));
    const historyMock = parentRegistrationsServiceMock.replace(
        'export async function loadParentRegistrationApplicationsPage() {\n        return { applications: [], nextCursor: null, retryCursor: null, hasMore: false, errors: [] };\n    }',
        `export async function loadParentRegistrationApplicationsPage(user, options) {
            const row = (name) => ({ id: name, registrationKey: name, teamId: 'team-1', formId: 'form-1', teamName: 'Team', programName: 'Program', playerName: name, statusLabel: 'Pending' });
            const result = (name, more = false) => ({ applications: [row(name)], nextCursor: more ? { page: 2 } : null, retryCursor: null, hasMore: more, errors: [] });
            if (user.uid === 'parent-2') return new Promise(resolve => { window.__finishCurrentHistory = () => resolve(result('Current family')); });
            if (options.cursor) return new Promise(resolve => { window.__finishPreviousPage = () => resolve(result('Previous late page')); });
            return result('Previous family', true);
        }`
    );
    await page.route(/\/src\/lib\/parentRegistrationsService\.ts(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: historyMock }));
    await page.goto(appUrl(baseURL, '/parent-tools/registrations'), { waitUntil: 'domcontentloaded' });
    expect(pageErrors).toEqual([]);
    await expect(page.getByText('Previous family', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Load more applications' }).click();
    await expect.poll(() => page.evaluate(() => typeof window.__finishPreviousPage)).toBe('function');
    await page.evaluate(() => { window.__nextParent = true; window.location.hash = '/parent-tools/registrations?account=2'; });
    await expect.poll(() => page.evaluate(() => typeof window.__finishCurrentHistory)).toBe('function');
    expect(pageErrors).toEqual([]);
    await expect(page.getByText('Previous family', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Load more applications' })).toHaveCount(0);
    await page.evaluate(() => window.__finishCurrentHistory());
    await expect(page.getByText('Current family', { exact: true })).toBeVisible();
    await page.evaluate(() => window.__finishPreviousPage());
    await expect(page.getByText('Previous late page', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Current family', { exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
});

for (const state of ['locked', 'allowed', 'server denied']) {
    test(`household issuance: ${state}`, async ({ page, baseURL }) => {
        await mockParentToolsModules(page);
        await page.addInitScript((denied) => { window.__householdIssueDenied = denied; }, state === 'server denied');
        await page.route(/\/src\/lib\/usePremiumFeatureAccess\.ts(\?.*)?$/, (route) => route.fulfill({
            contentType: 'application/javascript',
            body: `export function usePremiumFeatureAccess() { return {
                state: '${state === 'locked' ? 'locked' : 'unlocked'}', feature: 'family-plan'
            }; }`
        }));
        await page.goto(appUrl(baseURL, '/parent-tools/household'), { waitUntil: 'domcontentloaded' });
        const create = page.getByRole('button', { name: 'Create invite', exact: true });
        await expect(page.getByText('No pending household invites')).toBeVisible();
        if (state === 'locked') {
            await expect(create).toBeDisabled();
            expect(await page.evaluate(() => window.__householdCreates)).toEqual([]);
            return;
        }

        await page.getByRole('textbox', { name: 'Email' }).fill('invitee@example.test');
        await page.getByRole('textbox', { name: 'Relation' }).fill('Caregiver');
        await create.click();
        if (state === 'server denied') {
            await expect(page.getByText('Premium access is required to issue this invite.')).toBeVisible();
            await expect(page.getByText('No pending household invites')).toBeVisible();
            await expect(page.getByText('Invite created.')).toHaveCount(0);
        } else {
            await expect(page.getByText('Invite created.')).toBeVisible();
            await expect(page.getByText('No pending household invites')).toHaveCount(0);
            await expect(page.getByText('SAFE2345', { exact: true }).first()).toBeVisible();
            await page.getByRole('button', { name: 'Copy link' }).click();
            await expect.poll(() => page.evaluate(() => window.__copiedText)).toBe(
                'https://allplays.ai/app/#/accept-invite?code=SAFE2345&type=household'
            );
        }
        expect(await page.evaluate(() => window.__householdCreates)).toEqual([
            { playerKey: 'team-1::player-1', displayName: '', email: 'invitee@example.test', relation: 'Caregiver' }
        ]);
    });
}
