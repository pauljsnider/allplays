import { releaseVersion } from '../helpers/browser-release.js';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

function stripHtml(value) {
    return String(value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

class MockClassList {
    constructor(initial = []) {
        this.tokens = new Set(initial);
    }

    add(...tokens) {
        tokens.forEach((token) => this.tokens.add(token));
    }

    remove(...tokens) {
        tokens.forEach((token) => this.tokens.delete(token));
    }

    toggle(token, force) {
        const shouldAdd = force === undefined ? !this.tokens.has(token) : !!force;
        if (shouldAdd) {
            this.tokens.add(token);
        } else {
            this.tokens.delete(token);
        }
        return shouldAdd;
    }

    contains(token) {
        return this.tokens.has(token);
    }

    toggle(token, force) {
        if (force === true) {
            this.add(token);
            return true;
        }
        if (force === false) {
            this.remove(token);
            return false;
        }
        if (this.contains(token)) {
            this.remove(token);
            return false;
        }
        this.add(token);
        return true;
    }
}

class MockEvent {
    constructor(type) {
        this.type = type;
        this.defaultPrevented = false;
        this.target = null;
        this.currentTarget = null;
    }

    preventDefault() {
        this.defaultPrevented = true;
    }
}

class MockElement {
    constructor(id = '') {
        this.id = id;
        this.value = '';
        this.checked = false;
        this.disabled = false;
        this.textContent = '';
        this.href = '';
        this.files = [];
        this.attributes = {};
        this.dataset = {};
        this.listeners = new Map();
        this.classList = new MockClassList();
        this._innerHTML = '';
        this._removeButtons = [];
        this._rolloverStaffInputs = [];
    }

    addEventListener(type, handler) {
        const handlers = this.listeners.get(type) || [];
        handlers.push(handler);
        this.listeners.set(type, handlers);
    }

    async dispatchEvent(event) {
        event.target = this;
        event.currentTarget = this;
        const handlers = this.listeners.get(event.type) || [];
        for (const handler of handlers) {
            await handler.call(this, event);
        }
        return !event.defaultPrevented;
    }

    async click() {
        await this.dispatchEvent(new MockEvent('click'));
    }

    focus() {}

    replaceChildren() { this.children = []; this.textContent = ''; }
    appendChild(child) { this.children ||= []; this.children.push(child); return child; }

    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }

    closest() {
        return this;
    }

    querySelectorAll(selector) {
        if (selector === '.remove-admin-btn') {
            return this._removeButtons;
        }
        if (selector === '.rollover-staff-email') {
            return this._rolloverStaffInputs;
        }
        if (selector === '.rollover-staff-email:checked') {
            return this._rolloverStaffInputs.filter((input) => input.checked);
        }
        return [];
    }

    set innerHTML(value) {
        this._innerHTML = value;
        this.textContent = stripHtml(value);
        if (this.id === 'rollover-staff-list') {
            const rolloverStaffInputs = [];
            for (const match of String(value).matchAll(/<input[^>]*class="[^"]*rollover-staff-email[^"]*"[^>]*value="([^"]+)"([^>]*)>/g)) {
                const input = new MockElement();
                input.value = match[1];
                input.checked = /\bchecked\b/.test(match[2]);
                input.classList.add('rollover-staff-email');
                rolloverStaffInputs.push(input);
            }
            this._rolloverStaffInputs = rolloverStaffInputs;
            return;
        }

        if (this.id !== 'admin-list') {
            return;
        }

        const removeButtons = [];
        for (const match of String(value).matchAll(/data-email="([^"]+)"/g)) {
            const button = new MockElement();
            button.dataset.email = match[1];
            button.classList.add('remove-admin-btn');
            removeButtons.push(button);
        }
        this._removeButtons = removeButtons;
    }

    get innerHTML() {
        return this._innerHTML;
    }
}

class MockLocation {
    constructor(href) {
        this._href = href;
    }

    get href() {
        return this._href;
    }

    set href(value) {
        this._href = new URL(value, this._href).toString();
    }

    get origin() {
        return new URL(this._href).origin;
    }

    get search() {
        return new URL(this._href).search;
    }
}

function createEnvironment(initialState, overrides = {}) {
    const ids = [
        'header-container',
        'footer-container',
        'team-admin-banner',
        'page-title',
        'team-create-options',
        'post-create-next-steps',
        'post-create-roster-btn',
        'post-create-schedule-btn',
        'team-create-mode-registration',
        'registration-import-panel',
        'registration-source-select',
        'registration-empty-state',
        'registration-import-help',
        'team-form',
        'advanced-team-setup',
        'name',
        'description',
        'sport',
        'diamond-fastpitch-sport-option',
        'diamond-team-setup',
        'diamond-scorebook-enabled',
        'diamond-team-setup-options',
        'diamond-rules-profile',
        'diamond-capture-mode',
        'teamColorPrimary',
        'teamColorSecondary',
        'notificationEmail',
        'leagueUrl',
        'bracketUrl',
        'standingsEnabled',
        'standingsRankingMode',
        'standingsPointWin',
        'standingsPointTie',
        'standingsPointLoss',
        'standingsMaxGoalDiff',
        'standingsTiebreakers',
        'standingsTwoTeamTiebreakers',
        'standingsMultiTeamTiebreakers',
        'zip',
        'isPublic',
        'teamPassRecordedReplayPaywallEnabled',
        'streamUrl',
        'stream-detect',
        'team-permissions-empty',
        'scorekeepingAccessMode',
        'scorekeeping-member-list',
        'streamingAccessMode',
        'streaming-member-list',
        'teamMediaManagement-member-list',
        'videography-member-list',
        'streamAccessMode',
        'stream-volunteer-panel',
        'stream-volunteer-list',
        'stream-volunteer-email-input',
        'add-stream-volunteer-btn',
        'roster-rollover-section',
        'rosterRolloverEnabled',
        'roster-rollover-controls',
        'rosterRolloverSourceTeam',
        'roster-rollover-status',
        'roster-rollover-preview',
        'access-rollover-panel',
        'team-management-card',
        'rollover-source-team',
        'rollover-staff-review',
        'rollover-staff-enabled',
        'rollover-staff-list',
        'rollover-member-note',
        'add-admin-btn',
        'admin-list',
        'add-admin-form',
        'admin-email-input',
        'admin-invite-status',
        'admin-invite-code',
        'admin-code-text',
        'copy-admin-code-btn',
        'copy-admin-link-btn',
        'team-id-panel',
        'team-id-text',
        'team-id-status',
        'copy-team-id-btn',
        'registrationProviderName',
        'registrationExternalTeamId',
        'registrationCopiedTeamId',
        'registrationLastSyncStatus',
        'registration-connection-status',
        'registration-sync-status',
        'registration-sync-time',
        'registration-connection-help',
        'registration-refresh-btn',
        'clear-registration-provider-btn',
        'pending-admin-list',
        'save-admin-btn',
        'cancel-admin-btn',
        'manage-roster-btn',
        'manage-schedule-btn',
        'photo-preview',
        'photo-upload',
        'banner-preview',
        'banner-upload',
        'save-btn',
        'add-default-assignment-btn',
        'default-assignment-rows',
        'excludePlayingTime'
    ];

    const elements = new Map(ids.map((id) => [id, new MockElement(id)]));
    elements.get('page-title').textContent = 'Create New Team';
    elements.get('post-create-next-steps').classList.add('hidden');
    elements.get('team-management-card').classList.add('hidden');
    elements.get('add-admin-form').classList.add('hidden');
    elements.get('admin-invite-status').classList.add('hidden');
    elements.get('admin-invite-code').classList.add('hidden');
    elements.get('roster-rollover-controls').classList.add('hidden');
    elements.get('roster-rollover-preview').classList.add('hidden');
    elements.get('access-rollover-panel').classList.add('hidden');
    elements.get('rollover-staff-review').classList.add('hidden');
    elements.get('save-btn').textContent = 'Save Team';
    elements.get('advanced-team-setup').open = false;
    elements.get('teamColorPrimary').value = '#5ec9c5';
    elements.get('teamColorSecondary').value = '#d32f3a';
    elements.get('standingsPointWin').value = '3';
    elements.get('standingsPointTie').value = '1';
    elements.get('standingsPointLoss').value = '0';
    elements.get('isPublic').checked = true;
    elements.get('excludePlayingTime').checked = false;
    elements.get('streamAccessMode').value = 'admins';
    elements.get('diamond-team-setup').classList.add('hidden');
    elements.get('diamond-team-setup-options').classList.add('hidden');
    elements.get('diamond-capture-mode').value = 'quick';
    elements.get('photo-upload').files = [];
    elements.get('banner-upload').files = [];

    const document = {
        createElement() { return new MockElement(); },
        getElementById(id) {
            const element = elements.get(id);
            if (!element) {
                throw new Error(`Unknown test element: ${id}`);
            }
            return element;
        },
        querySelectorAll(selector) {
            return Array.from(elements.values()).flatMap((element) => element.querySelectorAll(selector));
        }
    };

    const alerts = [];
    const prompts = [];
    const location = new MockLocation(overrides.href || 'http://example.com/edit-team.html?teamId=team-1');
    const state = deepClone(initialState);
    const window = {
        document,
        location,
        __ALLPLAYS_CONFIG__: overrides.runtimeConfig,
        navigator: {
            clipboard: {
                async writeText() {}
            }
        },
        alert(message) {
            alerts.push(String(message));
        },
        prompt(message, details) {
            prompts.push({ message: String(message), details: String(details || '') });
            return '';
        },
        Event: MockEvent
    };

    elements.get('team-form').requestSubmit = async function () {
        await this.dispatchEvent(new MockEvent('submit'));
    };

    return { alerts, document, elements, prompts, state, window };
}

function extractEditTeamModule() {
    const html = readFileSync(new URL('../../edit-team.html', import.meta.url), 'utf8');
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    if (!match) {
        throw new Error('Edit Team module script not found');
    }

    return match[1]
        .replace(
            /import\s+\{\s*createTeam,\s*updateTeam,\s*getTeam,\s*getUserProfile,\s*getUserTeamsWithAccess,\s*getPlayers,\s*getPlayerPrivateProfile,\s*copySelectedPlayersForTeamRollover,\s*uploadTeamPhoto(?:,\s*deleteLegacyImageUpload)?,\s*addConfig,\s*getUnreadChatCount,\s*inviteAdmin,\s*addTeamAdminEmail,\s*getTeamAccessCodes(?:,\s*getConfigs,\s*getGames,\s*updateGame)?(?:,\s*getRegistrationSources)?(?:,\s*syncRegistrationProvider)?\s*\}\s+from\s+'\.\/js\/db\.js\?v=\d+';/,
            'const { createTeam, updateTeam, getTeam, getUserProfile, getUserTeamsWithAccess, getPlayers, getPlayerPrivateProfile, copySelectedPlayersForTeamRollover, uploadTeamPhoto, deleteLegacyImageUpload, addConfig, getUnreadChatCount, inviteAdmin, addTeamAdminEmail, getAllUsers, getTeamAccessCodes, getConfigs, getGames, updateGame, getRegistrationSources, syncRegistrationProvider } = deps.db;'
        )
        .replace(
            "import { validateProfilePhotoFile } from './js/profile-photo-paths.js?v=3';",
            'const { validateProfilePhotoFile } = deps.profilePhotoPaths;'
        )
        .replace(
            `import { getDefaultDiamondStatConfigForSport, getDefaultStatConfigForSport } from './js/stat-config-presets.js?v=${releaseVersion('js/stat-config-presets.js')}';`,
            'const { getDefaultDiamondStatConfigForSport, getDefaultStatConfigForSport } = deps.statConfigPresets;'
        )
        .replace(
            `import { buildTeamSportConfigMigrationPlan } from './js/team-stat-config-migration.js?v=${releaseVersion('js/team-stat-config-migration.js')}';`,
            'const { buildTeamSportConfigMigrationPlan } = deps.teamStatConfigMigration;'
        )
        .replace(
            "import { configureDiamondTeamForSport } from './js/diamond-scorebook-client.js?v=9';",
            'const { configureDiamondTeamForSport } = deps.diamondScorebookClient;'
        )
        .replace(
            "import { listDiamondRulesProfilesForSport } from './js/diamond-rules-profiles.js?v=2';",
            'const { listDiamondRulesProfilesForSport } = deps.diamondRulesProfiles;'
        )
        .replace(
            "import { isDiamondScorebookUiEnabled } from './js/launch-features.js?v=5';",
            'const { isDiamondScorebookUiEnabled } = deps.launchFeatures;'
        )
        .replace(
            /import\s+\{\s*renderHeader,\s*renderFooter,\s*getUrlParams,\s*escapeHtml\s*\}\s+from\s+'\.\/js\/utils\.js\?v=\d+';/,
            'const { renderHeader, renderFooter, getUrlParams, escapeHtml } = deps.utils;'
        )
        .replace(
            /import\s+\{\s*checkAuth,\s*sendInviteEmail\s*\}\s+from\s+'\.\/js\/auth\.js\?v=\d+';/,
            'const { checkAuth, sendInviteEmail } = deps.auth;'
        )
        .replace(
            /import\s+\{\s*renderTeamAdminBanner\s*\}\s+from\s+'\.\/js\/team-admin-banner\.js\?v=\d+';/,
            'const { renderTeamAdminBanner } = deps.teamAdminBanner;'
        )
        .replace(
            "import { normalizeYouTubeEmbedUrl } from './js/live-stream-utils.js?v=2';",
            'const { normalizeYouTubeEmbedUrl } = deps.liveStreamUtils;'
        )
        .replace(
            /import\s+\{\s*hasFullTeamAccess,\s*normalizeAdminEmailList,\s*normalizeStreamVolunteerEmailList,\s*normalizeTeamPermissions\s*\}\s+from\s+'\.\/js\/team-access\.js\?v=\d+';/,
            'const { hasFullTeamAccess, normalizeAdminEmailList, normalizeStreamVolunteerEmailList, normalizeTeamPermissions } = deps.teamAccess;'
        )
        .replace(
            "import { processPendingAdminInvites, buildAdminInviteFollowUp, inviteExistingTeamAdmin, loadPendingAdminInviteEmails, loadPendingAdminInvites, resendPendingAdminInvite } from './js/edit-team-admin-invites.js?v=7';",
            'const { processPendingAdminInvites, buildAdminInviteFollowUp, inviteExistingTeamAdmin, loadPendingAdminInviteEmails, loadPendingAdminInvites, resendPendingAdminInvite } = deps.editTeamAdminInvites;'
        )
        .replace(
            "import { buildRolloverAccessPreview, buildStaffAdminRolloverUpdate } from './js/rollover-access.js?v=1';",
            'const { buildRolloverAccessPreview, buildStaffAdminRolloverUpdate } = deps.rolloverAccess;'
        )
        .replace(
            "import { buildRosterRolloverPreviewRows } from './js/roster-rollover-preview.js?v=1';",
            'const { buildRosterRolloverPreviewRows } = deps.rosterRolloverPreview;'
        )
        .replace(
            "import { buildAppJoinUrl } from './js/join-code.js?v=3';",
            'const buildAppJoinUrl = deps.buildAppJoinUrl || (() => "");'
        );
}

const editTeamModuleSource = extractEditTeamModule();
const runEditTeamModule = new AsyncFunction('deps', editTeamModuleSource);

async function bootEditTeam(initialState, overrides = {}, dependencyOverrides = {}) {
    const env = createEnvironment(initialState, overrides);
    const previousGlobals = new Map();
    const globalOverrides = {
        document: env.document,
        window: env.window,
        navigator: env.window.navigator,
        Event: MockEvent,
        alert: env.window.alert,
        prompt: env.window.prompt,
        setTimeout: (callback) => {
            callback();
            return 1;
        }
    };

    for (const [key, value] of Object.entries(globalOverrides)) {
        previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {
            configurable: true,
            writable: true,
            value
        });
    }

    const baseDeps = {
        db: {
            async createTeam(teamData) {
                env.state.createCalls = env.state.createCalls || [];
                env.state.createCalls.push({ teamData: deepClone(teamData) });
                return 'team-created';
            },
            async updateTeam(teamId, teamData) {
                env.state.updateCalls.push({ teamId, teamData: deepClone(teamData) });
                env.state.team = { ...env.state.team, ...deepClone(teamData), id: teamId };
            },
            async getTeam(teamId) {
                return env.state.team && env.state.team.id === teamId ? deepClone(env.state.team) : null;
            },
            async getUserProfile() {
                return deepClone(env.state.userProfile || {});
            },
            async getUserTeamsWithAccess() {
                return deepClone(env.state.sourceTeams || []);
            },
            async getPlayers() {
                return deepClone(env.state.players || []);
            },
            async getPlayerPrivateProfile(teamId, playerId) {
                return deepClone(env.state.privateProfiles?.[`${teamId}/${playerId}`] || env.state.privateProfiles?.[playerId] || null);
            },
            async copySelectedPlayersForTeamRollover() {
                return { copiedCount: 0 };
            },
            async uploadTeamPhoto() {
                throw new Error('Not implemented in test');
            },
            async deleteLegacyImageUpload() {},
            async addConfig() {
                return 'config-1';
            },
            async getUnreadChatCount() {
                return 0;
            },
            async inviteAdmin() {
                return { code: 'INVITE123' };
            },
            async addTeamAdminEmail() {},
            async getAllUsers() {
                return env.state.users || [];
            },
            async getTeamAccessCodes(teamId) {
                return (env.state.teamAccessCodes || []).filter((code) => code.teamId === teamId);
            },
            async getConfigs() {
                return deepClone(env.state.configs || []);
            },
            async getGames() {
                return deepClone(env.state.games || []);
            },
            async updateGame(teamId, gameId, gameData) {
                env.state.updateGameCalls = env.state.updateGameCalls || [];
                env.state.updateGameCalls.push({ teamId, gameId, gameData: deepClone(gameData) });
            },
            async getRegistrationSources() {
                return [];
            },
            async syncRegistrationProvider() {
                return { synced: false };
            }
        },
        utils: {
            renderHeader(container) {
                container.textContent = 'Header';
            },
            renderFooter(container) {
                container.textContent = 'Footer';
            },
            getUrlParams() {
                return Object.fromEntries(new URLSearchParams(env.window.location.search).entries());
            },
            escapeHtml(value) {
                return String(value ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;')
                    .replace(/'/g, '&#039;');
            }
        },
        auth: {
            async checkAuth(callback) {
                await callback(deepClone(env.state.currentUser));
            },
            async sendInviteEmail() {}
        },
        teamAdminBanner: {
            renderTeamAdminBanner(container) {
                container.textContent = 'Team Admin Banner';
            }
        },
        liveStreamUtils: {
            normalizeYouTubeEmbedUrl(url) {
                return url;
            }
        },
        statConfigPresets: {
            getDefaultDiamondStatConfigForSport() {
                return null;
            },
            getDefaultStatConfigForSport() {
                return null;
            }
        },
        teamStatConfigMigration: {
            buildTeamSportConfigMigrationPlan() {
                return {
                    sportChanged: false,
                    needsNewConfig: false,
                    targetConfigId: null,
                    gameIdsToUpdate: []
                };
            }
        },
        diamondScorebookClient: {
            async configureDiamondTeamForSport() {
                return { configured: false };
            }
        },
        diamondRulesProfiles: {
            listDiamondRulesProfilesForSport(sport) {
                const normalized = String(sport || '').trim().toLowerCase();
                if (normalized === 'baseball') {
                    return [
                        { id: 'baseball-youth', version: 1, sport: 'baseball', label: 'Baseball — configurable youth' },
                        { id: 'baseball-nfhs', version: 1, sport: 'baseball', label: 'Baseball — NFHS style' }
                    ];
                }
                if (normalized === 'softball' || normalized === 'fastpitch') {
                    return [{ id: 'fastpitch-youth', version: 1, sport: 'fastpitch', label: 'Fastpitch — configurable youth' }];
                }
                return [];
            }
        },
        launchFeatures: {
            isDiamondScorebookUiEnabled() {
                return env.window.__ALLPLAYS_CONFIG__?.diamondScorebookUiEnabled === true;
            }
        },
        teamAccess: await import('../../js/team-access.js'),
        rolloverAccess: await import('../../js/rollover-access.js'),
        rosterRolloverPreview: await import('../../js/roster-rollover-preview.js'),
        profilePhotoPaths: await import('../../js/profile-photo-paths.js'),
        editTeamAdminInvites: {
            ...(await import('../../js/edit-team-admin-invites.js')),
            async processPendingAdminInvites() {
                return { results: [], fallbackCodeCount: 0, failedCount: 0 };
            },
            buildAdminInviteFollowUp() {
                return { shareableCount: 0, unresolvedCount: 0, shareableDetails: '' };
            },
            async inviteExistingTeamAdmin({ email }) {
                return { status: 'sent', email, code: '' };
            }
        }
    };

    const deps = {
        ...baseDeps,
        ...dependencyOverrides,
        db: {
            ...baseDeps.db,
            ...(dependencyOverrides.db || {})
        },
        utils: {
            ...baseDeps.utils,
            ...(dependencyOverrides.utils || {})
        },
        auth: {
            ...baseDeps.auth,
            ...(dependencyOverrides.auth || {})
        },
        teamAdminBanner: {
            ...baseDeps.teamAdminBanner,
            ...(dependencyOverrides.teamAdminBanner || {})
        },
        liveStreamUtils: {
            ...baseDeps.liveStreamUtils,
            ...(dependencyOverrides.liveStreamUtils || {})
        },
        statConfigPresets: {
            ...baseDeps.statConfigPresets,
            ...(dependencyOverrides.statConfigPresets || {})
        },
        teamStatConfigMigration: {
            ...baseDeps.teamStatConfigMigration,
            ...(dependencyOverrides.teamStatConfigMigration || {})
        },
        diamondScorebookClient: {
            ...baseDeps.diamondScorebookClient,
            ...(dependencyOverrides.diamondScorebookClient || {})
        },
        diamondRulesProfiles: {
            ...baseDeps.diamondRulesProfiles,
            ...(dependencyOverrides.diamondRulesProfiles || {})
        },
        launchFeatures: {
            ...baseDeps.launchFeatures,
            ...(dependencyOverrides.launchFeatures || {})
        },
        teamAccess: {
            ...baseDeps.teamAccess,
            ...(dependencyOverrides.teamAccess || {})
        },
        rolloverAccess: {
            ...baseDeps.rolloverAccess,
            ...(dependencyOverrides.rolloverAccess || {})
        },
        rosterRolloverPreview: {
            ...baseDeps.rosterRolloverPreview,
            ...(dependencyOverrides.rosterRolloverPreview || {})
        },
        editTeamAdminInvites: {
            ...baseDeps.editTeamAdminInvites,
            ...(dependencyOverrides.editTeamAdminInvites || {})
        }
    };

    env.cleanup = () => {
        for (const [key, descriptor] of previousGlobals.entries()) {
            if (descriptor) {
                Object.defineProperty(globalThis, key, descriptor);
            } else {
                delete globalThis[key];
            }
        }
    };

    await runEditTeamModule(deps);
    for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
    }

    return env;
}

describe('edit team admin access persistence', () => {
    it('defers advanced setup controls behind a collapsed create-mode disclosure', async () => {
        const html = readFileSync(new URL('../../edit-team.html', import.meta.url), 'utf8');
        const advancedIndex = html.indexOf('id="advanced-team-setup"');
        expect(advancedIndex).toBeGreaterThan(-1);
        expect(html.indexOf('id="zip"')).toBeLessThan(advancedIndex);
        expect(html.indexOf('id="isPublic"')).toBeLessThan(advancedIndex);
        expect(html.indexOf('id="teamColorPrimary"')).toBeGreaterThan(advancedIndex);
        expect(html.indexOf('id="registrationProviderName"')).toBeGreaterThan(advancedIndex);
        expect(html).toContain('Registration Provider Connection');
        expect(html).toContain('manually pull Sports Connect roster snapshots when needed.');
        expect(html).toContain('function getRegistrationProviderCapability(provider, externalTeamId, source = {})');
        expect(html).toContain("state: 'sync_ready'");
        expect(html).toContain("state: 'sync_success'");
        expect(html).toContain("state: 'sync_error'");
        expect(html).not.toContain("state: 'live_connected'");
        expect(html).toContain('Re-import');
        expect(html).toContain('id="team-create-mode-registration"');
        expect(html).toContain('No registration sources are configured yet. Start with a blank team or load provider data before using this import path.');
        expect(html).toContain('registrationMode.setAttribute(\'aria-disabled\', String(registrationMode.disabled));');
        expect(html).toContain('configuredRegistrationTeams.length === 0');

        const createEnv = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        }, { href: 'http://example.com/edit-team.html' });
        try {
            expect(createEnv.elements.get('advanced-team-setup').open).toBe(false);
        } finally {
            createEnv.cleanup();
        }
    });

    it('boots the created-state next-step actions in the edit-team harness', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Spring Sharks',
                description: 'First season',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState, { href: 'http://example.com/edit-team.html?teamId=team-1&created=1' });
        try {
            expect(env.elements.get('post-create-next-steps').classList.contains('hidden')).toBe(false);
            expect(env.elements.get('team-management-card').classList.contains('hidden')).toBe(true);
            expect(env.elements.get('post-create-roster-btn').href).toBe('edit-roster.html?teamId=team-1');
            expect(env.elements.get('post-create-schedule-btn').href).toBe('edit-schedule.html?teamId=team-1');
            expect(env.elements.get('manage-roster-btn').href).toBe('edit-roster.html?teamId=team-1');
            expect(env.elements.get('manage-schedule-btn').href).toBe('edit-schedule.html?teamId=team-1');
        } finally {
            env.cleanup();
        }
    });

    it('does not backfill team permissions when saving an unrelated edit to a legacy team', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Legacy Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            env.elements.get('name').value = 'Legacy Sharks Updated';

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.name).toBe('Legacy Sharks Updated');
            expect(env.state.updateCalls[0].teamData).not.toHaveProperty('teamPermissions');
        } finally {
            env.cleanup();
        }
    });

    it('persists team permissions for legacy teams after the permissions UI is changed', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Legacy Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            env.elements.get('scorekeepingAccessMode').value = 'selected';
            await env.elements.get('scorekeepingAccessMode').dispatchEvent(new MockEvent('change'));

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.teamPermissions).toMatchObject({
                scorekeeping: { mode: 'selected', memberIds: [] },
                streaming: { mode: 'all_confirmed', memberIds: [] },
                teamMediaManagement: { mode: 'selected', memberIds: [] },
                videography: { mode: 'selected', memberIds: [] }
            });
        } finally {
            env.cleanup();
        }
    });

    it('loads confirmed permission members from team roster parents without reading all users', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Legacy Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [],
                teamPermissions: {
                    scorekeeping: { mode: 'selected', memberIds: ['parent-1'] },
                    streaming: { mode: 'selected', memberIds: [] },
                    teamMediaManagement: { mode: 'selected', memberIds: [] },
                    videography: { mode: 'selected', memberIds: [] }
                }
            },
            players: [
                {
                    id: 'player-1',
                    name: 'Avery',
                    parents: [
                        { userId: 'parent-1', name: 'Jordan Parent', email: 'jordan@example.com' },
                        { userId: 'parent-2', fullName: 'Casey Guardian', email: 'casey@example.com' }
                    ]
                },
                {
                    id: 'player-2',
                    name: 'Blake',
                    parents: [
                        { userId: 'parent-1', name: 'Jordan Parent', email: 'jordan@example.com' }
                    ]
                }
            ],
            updateCalls: []
        };
        const getAllUsersCalls = [];
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async getAllUsers() {
                    getAllUsersCalls.push(true);
                    throw new Error('Edit Team should not scan the global users collection for team permission members');
                }
            }
        });
        try {
            expect(getAllUsersCalls).toHaveLength(0);
            expect(env.elements.get('team-permissions-empty').classList.contains('hidden')).toBe(true);
            expect(env.elements.get('scorekeeping-member-list').textContent).toContain('Jordan Parent');
            expect(env.elements.get('scorekeeping-member-list').textContent).toContain('jordan@example.com');
            expect(env.elements.get('scorekeeping-member-list').textContent).toContain('Casey Guardian');
            expect(env.elements.get('teamMediaManagement-member-list').textContent).toContain('Jordan Parent');
            expect(env.elements.get('teamMediaManagement-member-list').textContent).toContain('Casey Guardian');
            expect(env.elements.get('scorekeeping-member-list').innerHTML.match(/value="parent-1"/g)).toHaveLength(1);
            expect(env.elements.get('scorekeeping-member-list').innerHTML).toContain('value="parent-1" checked');
        } finally {
            env.cleanup();
        }
    });

    it('loads selected permission members from private-profile parent links when public roster parents are redacted', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Legacy Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [],
                teamPermissions: {
                    scorekeeping: { mode: 'selected', memberIds: ['parent-private'] },
                    streaming: { mode: 'selected', memberIds: [] },
                    teamMediaManagement: { mode: 'selected', memberIds: [] },
                    videography: { mode: 'selected', memberIds: [] }
                }
            },
            players: [
                {
                    id: 'player-private',
                    name: 'Avery',
                    parents: []
                },
                {
                    id: 'player-public',
                    name: 'Blake',
                    parents: [
                        { userId: 'parent-public', name: 'Public Parent', email: 'public@example.com' }
                    ]
                }
            ],
            privateProfiles: {
                'team-1/player-private': {
                    parents: [
                        { userId: 'parent-private', name: 'Private Parent', email: 'private@example.com' }
                    ]
                }
            },
            updateCalls: []
        };
        const privateProfileCalls = [];
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async getPlayerPrivateProfile(teamId, playerId) {
                    privateProfileCalls.push({ teamId, playerId });
                    return deepClone(initialState.privateProfiles[`${teamId}/${playerId}`] || null);
                }
            }
        });
        try {
            expect(privateProfileCalls).toEqual([{ teamId: 'team-1', playerId: 'player-private' }]);
            expect(env.elements.get('team-permissions-empty').classList.contains('hidden')).toBe(true);
            expect(env.elements.get('scorekeeping-member-list').textContent).toContain('Private Parent');
            expect(env.elements.get('scorekeeping-member-list').textContent).toContain('private@example.com');
            expect(env.elements.get('scorekeeping-member-list').textContent).toContain('Public Parent');
            expect(env.elements.get('teamMediaManagement-member-list').textContent).toContain('Private Parent');
            expect(env.elements.get('teamMediaManagement-member-list').textContent).toContain('Public Parent');
            expect(env.elements.get('scorekeeping-member-list').innerHTML).toContain('value="parent-private" checked');
        } finally {
            env.cleanup();
        }
    });

    it('blocks Sports Connect roster import until a stored provider snapshot exists', () => {
        const html = readFileSync(new URL('../../edit-roster.html', import.meta.url), 'utf8');

        expect(html).toContain('Sports Connect metadata is saved for this team, but provider-based roster import requires a stored roster snapshot.');
        expect(html).toContain('Import unavailable: no stored registration roster snapshot exists for this team yet.');
        expect(html).toContain('Run Re-import from Sports Connect on Edit Team, then return here to preview and import the saved roster.');
        expect(html).not.toContain('provider connector stores a roster snapshot');
        expect(html).not.toContain('A live connector must create a stored roster snapshot');
        expect(html).not.toContain('Sports Connect live import requires a provider connector');
        expect(html).toContain("previewButton.disabled = !hasImportableSnapshot;");
        expect(html).toContain("importButton.disabled = true;");
    });

    it('saves the simple create path with safe advanced defaults', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        };

        const env = await bootEditTeam(initialState, { href: 'http://example.com/edit-team.html' });
        try {
            env.elements.get('name').value = 'Spring Sharks';
            env.elements.get('description').value = 'First season';
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('zip').value = '66209';
            env.elements.get('bracketUrl').value = 'https://example.com/bracket';
            expect(env.elements.get('advanced-team-setup').open).toBe(false);

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.createCalls).toHaveLength(1);
            expect(env.state.createCalls[0].teamData).toMatchObject({
                name: 'Spring Sharks',
                description: 'First season',
                sport: 'Basketball',
                zip: '66209',
                isPublic: true,
                colors: { primary: '#5ec9c5', secondary: '#d32f3a' },
                standingsConfig: {
                    enabled: false,
                    rankingMode: 'points',
                    points: { win: 3, tie: 1, loss: 0 },
                    maxGoalDiff: null
                },
                teamPassConfig: { recordedReplayPaywallEnabled: false },
                teamPermissions: {
                    scorekeeping: { mode: 'all_confirmed', memberIds: [] },
                    streaming: { mode: 'all_confirmed', memberIds: [] },
                    teamMediaManagement: { mode: 'selected', memberIds: [] },
                    videography: { mode: 'selected', memberIds: [] }
                },
                bracketUrl: 'https://example.com/bracket',
                streamAccessMode: 'admins',
                streamVolunteerEmails: [],
                defaultAssignments: [],
                twitchChannel: null,
                streamEmbedUrl: null,
                youtubeEmbedUrl: null,
                ownerId: 'owner-1',
                ownerEmail: 'owner@example.com'
            });
            expect(env.state.createCalls[0].teamData.registrationSource).toBeNull();
        } finally {
            env.cleanup();
        }
    });

    it('keeps Diamond off by default and sends an explicit profile only after opt-in', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        };
        const configurationCalls = [];
        const env = await bootEditTeam(initialState, {
            href: 'http://example.com/edit-team.html',
            runtimeConfig: { diamondScorebookUiEnabled: true }
        }, {
            diamondScorebookClient: {
                async configureDiamondTeamForSport(teamId, sport, options) {
                    configurationCalls.push({ teamId, sport, options: deepClone(options) });
                    return { configured: true, enabled: true, settings: options };
                }
            }
        });
        try {
            expect(env.elements.get('diamond-scorebook-enabled').checked).toBe(false);
            expect(env.elements.get('diamond-team-setup').classList.contains('hidden')).toBe(true);

            env.elements.get('name').value = 'Diamond Sharks';
            env.elements.get('sport').value = 'Baseball';
            await env.elements.get('sport').dispatchEvent(new MockEvent('change'));
            expect(env.elements.get('diamond-team-setup').classList.contains('hidden')).toBe(false);
            expect(env.elements.get('diamond-rules-profile').value).toBe('baseball-youth@1');

            env.elements.get('diamond-scorebook-enabled').checked = true;
            await env.elements.get('diamond-scorebook-enabled').dispatchEvent(new MockEvent('change'));
            env.elements.get('diamond-rules-profile').value = 'baseball-nfhs@1';
            env.elements.get('diamond-capture-mode').value = 'full';
            await env.elements.get('team-form').requestSubmit();

            expect(configurationCalls).toEqual([{
                teamId: 'team-created',
                sport: 'Baseball',
                options: {
                    enabled: true,
                    rulesProfileId: 'baseball-nfhs',
                    rulesProfileVersion: 1,
                    captureMode: 'full'
                }
            }]);
        } finally {
            env.cleanup();
        }
    });

    it.each([
        ['missing', undefined],
        ['false', { diamondScorebookUiEnabled: false }]
    ])('keeps Diamond setup unavailable with %s runtime config and preserves normal Baseball creation', async (_label, runtimeConfig) => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        };
        const configurationCalls = [];
        const env = await bootEditTeam(initialState, {
            href: 'http://example.com/edit-team.html',
            runtimeConfig
        }, {
            diamondScorebookClient: {
                async configureDiamondTeamForSport(...args) {
                    configurationCalls.push(args);
                    return { configured: true };
                }
            }
        });
        try {
            env.elements.get('name').value = 'Classic Baseball';
            env.elements.get('sport').value = 'Baseball';
            await env.elements.get('sport').dispatchEvent(new MockEvent('change'));

            expect(env.elements.get('diamond-team-setup').hidden).toBe(true);
            expect(env.elements.get('diamond-team-setup').classList.contains('hidden')).toBe(true);

            env.elements.get('diamond-scorebook-enabled').checked = true;
            await env.elements.get('team-form').requestSubmit();

            expect(configurationCalls).toEqual([]);
            expect(env.state.createCalls).toHaveLength(1);
            expect(env.state.createCalls[0].teamData.sport).toBe('Baseball');
        } finally {
            env.cleanup();
        }
    });

    it('retries Diamond enrollment on the existing team after a transient setup failure', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Existing Sharks',
                sport: 'Baseball',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                isPublic: true,
                adminEmails: []
            },
            createCalls: [],
            updateCalls: []
        };
        const configurationCalls = [];
        let attempt = 0;
        const env = await bootEditTeam(initialState, {
            href: 'http://example.com/edit-team.html?teamId=team-1&created=1',
            runtimeConfig: { diamondScorebookUiEnabled: true }
        }, {
            diamondScorebookClient: {
                async configureDiamondTeamForSport(...args) {
                    configurationCalls.push(deepClone(args));
                    attempt += 1;
                    if (attempt === 1) throw new Error('temporary setup failure');
                    return { configured: true, enabled: true };
                }
            }
        });
        try {
            expect(env.elements.get('diamond-team-setup').hidden).toBe(false);
            env.elements.get('diamond-scorebook-enabled').checked = true;
            await env.elements.get('diamond-scorebook-enabled').dispatchEvent(new MockEvent('change'));
            env.elements.get('diamond-rules-profile').value = 'baseball-nfhs@1';
            env.elements.get('diamond-capture-mode').value = 'full';

            await env.elements.get('team-form').requestSubmit();

            expect(env.alerts.at(-1)).toContain('Retry from this page; no second team will be created.');
            expect(env.window.location.href).toContain('teamId=team-1');
            expect(env.elements.get('diamond-team-setup').hidden).toBe(false);

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.createCalls).toEqual([]);
            expect(configurationCalls).toEqual([
                ['team-1', 'Baseball', {
                    enabled: true,
                    rulesProfileId: 'baseball-nfhs',
                    rulesProfileVersion: 1,
                    captureMode: 'full'
                }],
                ['team-1', 'Baseball', {
                    enabled: true,
                    rulesProfileId: 'baseball-nfhs',
                    rulesProfileVersion: 1,
                    captureMode: 'full'
                }]
            ]);
            expect(env.window.location.href).toBe('http://example.com/dashboard.html');
        } finally {
            env.cleanup();
        }
    });

    it.each([
        ['manual', 'normal'], ['registration', 'normal'], ['registration', 'deny removal'],
        ['manual', 'deny marker'], ['manual', 'no storage'], ['registration', 'rejected'], ['manual', 'setup fails']
    ])('retires creator caches before photo setup after a %s save (%s)', async (mode, fault) => {
        const operations = [];
        let cacheAtUpload;
        const keys = ['parent-schedule-scope', 'teams-summary-bootstrap', 'app-schedule-summary', 'home-secondary']
            .map((prefix) => 'allplays:appDataCache:' + encodeURIComponent(prefix + ':owner:1'));
        const peerKey = keys[0] + 'peer';
        const revisionKey = 'allplays:team-create-revision:owner%3A1';
        const storage = new Map([...keys, peerKey].map((key) => [key, 'warm']));
        let commit, rejectWrite;
        const write = new Promise((resolve, reject) => { commit = resolve; rejectWrite = reject; });
        const initialState = {
            currentUser: { uid: 'owner:1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        };
        const env = await bootEditTeam(initialState, { href: 'http://example.com/edit-team.html' }, {
            db: {
                async createTeam(teamData) {
                    operations.push({ type: 'create', teamData: deepClone(teamData) });
                    return write;
                },
                async getRegistrationSources() {
                    return [{ provider: 'Sports Connect', sourceId: 'fixture-source', externalTeamId: 'external-1',
                        externalTeamName: 'Imported Team', sport: 'Basketball' }];
                },
                async uploadTeamPhoto(file, options) {
                    cacheAtUpload = [...storage.keys()];
                    operations.push({ type: 'upload', file, options: deepClone(options) });
                    if (fault === 'setup fails' && operations.length === 2) throw new Error('photo fixture unavailable');
                    return {
                        url: 'https://cdn.example.test/team-created.jpg',
                        path: 'profile-photos/teams/team-created/team/team.jpg'
                    };
                },
                async updateTeam(teamId, teamData) {
                    operations.push({ type: 'update', teamId, teamData: deepClone(teamData) });
                }
            }
        });
        try {
            env.elements.get('name').value = 'Photo Sharks';
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('photo-upload').files = [{ name: 'team.jpg', type: 'image/jpeg', size: 123 }];

            if (mode === 'registration') {
                const modeQuery = 'input[name="teamCreateMode"]:checked';
                env.document.querySelector = (selector) => selector === modeQuery ? { value: mode } : null;
                const picker = env.elements.get('registration-source-select');
                picker.value = '0';
                await picker.dispatchEvent(new MockEvent('change'));
            }
            Object.defineProperty(env.window, 'localStorage', { get() {
                if (fault === 'no storage') throw new Error(fault);
                return {
                    removeItem(key) {
                        if (fault === 'deny removal') throw new Error(fault);
                        storage.delete(key);
                    },
                    setItem(key, value) {
                        if (fault === 'deny marker') throw new Error(fault);
                        storage.set(key, value);
                    }
                };
            } });
            const submit = env.elements.get('team-form').requestSubmit();
            expect([...storage.keys()]).toEqual([...keys, peerKey]);
            if (fault === 'rejected') {
                rejectWrite(new Error('write rejected'));
                await submit;
                expect([...storage.keys()]).toEqual([...keys, peerKey]);
                expect(env.alerts.at(-1)).toContain('write rejected');
                return;
            }
            commit('team-created');
            await submit;

            const retained = fault === 'deny removal' || fault === 'no storage' ? keys : [];
            const markers = fault === 'deny marker' || fault === 'no storage' ? [] : [revisionKey];
            expect(cacheAtUpload).toEqual([...retained, peerKey, ...markers]);
            if (fault === 'setup fails') {
                expect(env.alerts.at(-1)).toContain('its photo could not be saved');
                const revision = storage.get(revisionKey);
                await env.elements.get('team-form').requestSubmit();
                expect(operations.filter(({ type }) => type === 'create')).toHaveLength(1);
                expect(storage.get(revisionKey)).toBe(revision);
                return;
            }
            if (mode === 'registration') expect(operations[0].teamData.registrationSource).toMatchObject({ sourceId: 'fixture-source', externalTeamId: 'external-1' });
            expect(operations.map(({ type }) => type)).toEqual(['create', 'upload', 'update']);
            expect(operations[0].teamData).toMatchObject({ photoUrl: null, photoPath: null });
            expect(operations[1].options).toEqual({ returnUpload: true, teamId: 'team-created' });
            expect(operations[2]).toMatchObject({
                teamId: 'team-created',
                teamData: {
                    photoUrl: 'https://cdn.example.test/team-created.jpg',
                    photoPath: 'profile-photos/teams/team-created/team/team.jpg'
                }
            });
        } finally {
            env.cleanup();
        }
    });

    it.each([
        [{ name: 'empty.jpg', type: 'image/jpeg', size: 0 }, 'non-empty image file'],
        [{ name: 'notes.txt', type: 'text/plain', size: 123 }, 'image file'],
        [{ name: 'huge.jpg', type: 'image/jpeg', size: 6 * 1024 * 1024 }, '5 MB or smaller']
    ])('rejects an invalid new-team photo before creating its owner', async (file, expectedMessage) => {
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        }, { href: 'http://example.com/edit-team.html' });
        try {
            env.elements.get('name').value = 'Photo Sharks';
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('photo-upload').files = [file];

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.createCalls).toEqual([]);
            expect(env.state.updateCalls).toEqual([]);
            expect(env.alerts.at(-1)).toContain(expectedMessage);
            expect(env.elements.get('save-btn').disabled).toBe(false);
        } finally {
            env.cleanup();
        }
    });

    it('lets another team admin replace a team photo and cleans the prior owned path after persistence', async () => {
        const deletedPaths = [];
        const initialState = {
            currentUser: { uid: 'admin-2', email: 'admin2@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Photo Sharks',
                description: '',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: ['admin2@example.com'],
                photoUrl: 'https://cdn.example.test/old.jpg',
                photoPath: 'profile-photos/teams/team-1/team/old.jpg'
            },
            updateCalls: []
        };
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new.jpg',
                        path: 'profile-photos/teams/team-1/team/new.jpg'
                    };
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('photo-upload').files = [{ name: 'new.jpg', type: 'image/jpeg', size: 123 }];

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData).toMatchObject({
                photoUrl: 'https://cdn.example.test/new.jpg',
                photoPath: 'profile-photos/teams/team-1/team/new.jpg'
            });
            expect(deletedPaths).toEqual(['profile-photos/teams/team-1/team/old.jpg']);
        } finally {
            env.cleanup();
        }
    });

    it('preserves an uploaded replacement when an existing team save outcome is uncertain', async () => {
        const deletedPaths = [];
        let teamReads = 0;
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Photo Sharks',
                description: '',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                photoUrl: 'https://cdn.example.test/old.jpg',
                photoPath: 'profile-photos/teams/team-1/team/old.jpg'
            },
            updateCalls: []
        };
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new.jpg',
                        path: 'profile-photos/teams/team-1/team/new.jpg'
                    };
                },
                async updateTeam() {
                    throw Object.assign(new Error('network unavailable'), { code: 'firestore/unavailable' });
                },
                async getTeam() {
                    teamReads += 1;
                    if (teamReads === 1) return deepClone(initialState.team);
                    throw new Error('confirmation read unavailable');
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('photo-upload').files = [{ name: 'new.jpg', type: 'image/jpeg', size: 123 }];

            await env.elements.get('team-form').requestSubmit();

            expect(deletedPaths).toEqual([]);
            expect(env.alerts.at(-1)).toContain('team save may have completed');
            expect(env.alerts.at(-1)).toContain('uploaded photo was preserved');
        } finally {
            env.cleanup();
        }
    });

    it('accepts an ambiguous existing-team save only after the new photo path is authoritative', async () => {
        const deletedPaths = [];
        let teamReads = 0;
        const oldTeam = {
            id: 'team-1',
            ownerId: 'owner-1',
            name: 'Photo Sharks',
            description: '',
            sport: 'Basketball',
            notificationEmail: '',
            leagueUrl: '',
            standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
            zip: '66209',
            isPublic: true,
            photoUrl: 'https://cdn.example.test/old.jpg',
            photoPath: 'profile-photos/teams/team-1/team/old.jpg'
        };
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: oldTeam,
            updateCalls: []
        }, undefined, {
            db: {
                async getTeam() {
                    teamReads += 1;
                    return teamReads === 1
                        ? deepClone(oldTeam)
                        : { ...deepClone(oldTeam), photoUrl: 'https://cdn.example.test/new.jpg', photoPath: 'profile-photos/teams/team-1/team/new.jpg' };
                },
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new.jpg',
                        path: 'profile-photos/teams/team-1/team/new.jpg'
                    };
                },
                async updateTeam() {
                    throw Object.assign(new Error('network unavailable'), { code: 'firestore/unavailable' });
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('photo-upload').files = [{ name: 'new.jpg', type: 'image/jpeg', size: 123 }];

            await env.elements.get('team-form').requestSubmit();

            expect(deletedPaths).toEqual(['profile-photos/teams/team-1/team/old.jpg']);
            expect(env.window.location.href).toMatch(/\/dashboard\.html$/);
            expect(env.alerts.some((message) => message.includes('may have completed'))).toBe(false);
        } finally {
            env.cleanup();
        }
    });

    it('deletes an uploaded replacement when an authoritative re-read shows it was not committed', async () => {
        const deletedPaths = [];
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Photo Sharks',
                description: '',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                photoUrl: 'https://cdn.example.test/old.jpg',
                photoPath: 'profile-photos/teams/team-1/team/old.jpg'
            },
            updateCalls: []
        };
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new.jpg',
                        path: 'profile-photos/teams/team-1/team/new.jpg'
                    };
                },
                async updateTeam() {
                    throw Object.assign(new Error('network unavailable'), { code: 'firestore/unavailable' });
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('photo-upload').files = [{ name: 'new.jpg', type: 'image/jpeg', size: 123 }];

            await env.elements.get('team-form').requestSubmit();

            expect(deletedPaths).toEqual(['profile-photos/teams/team-1/team/new.jpg']);
            expect(env.window.location.href).not.toBe('dashboard.html');
            expect(env.alerts.at(-1)).toContain('Error saving team');
        } finally {
            env.cleanup();
        }
    });

    it('preserves a new team photo when its document update outcome is uncertain', async () => {
        const deletedPaths = [];
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        }, { href: 'http://example.com/edit-team.html' }, {
            db: {
                async createTeam() {
                    return 'team-created';
                },
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new.jpg',
                        path: 'profile-photos/teams/team-created/team/new.jpg'
                    };
                },
                async updateTeam() {
                    throw Object.assign(new Error('network unavailable'), { code: 'unavailable' });
                },
                async getTeam() {
                    throw new Error('confirmation read unavailable');
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('name').value = 'Photo Sharks';
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('photo-upload').files = [{ name: 'new.jpg', type: 'image/jpeg', size: 123 }];

            await env.elements.get('team-form').requestSubmit();

            expect(deletedPaths).toEqual([]);
            expect(env.alerts.some((message) => message.includes('photo save state could not be confirmed'))).toBe(true);
            expect(env.window.location.href).toContain('teamId=team-created');
        } finally {
            env.cleanup();
        }
    });

    it('runs sport migration before saving the new team sport so failed migrations can be retried', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            configs: [
                { id: 'cfg-basketball', baseType: 'Basketball', columns: ['PTS'] }
            ],
            games: [
                { id: 'game-1', status: 'scheduled', statTrackerConfigId: 'cfg-basketball' }
            ],
            updateCalls: [],
            updateGameCalls: [],
            operationOrder: []
        };

        const env = await bootEditTeam(initialState, undefined, {
            teamStatConfigMigration: {
                buildTeamSportConfigMigrationPlan() {
                    return {
                        sportChanged: true,
                        shouldCreateTargetConfig: true,
                        targetConfigId: null,
                        targetConfigData: { baseType: 'Soccer', columns: ['GOALS'] },
                        gameIdsToUpdate: ['game-1']
                    };
                }
            },
            db: {
                async getConfigs() {
                    initialState.operationOrder.push('getConfigs');
                    return deepClone(initialState.configs || []);
                },
                async getGames() {
                    initialState.operationOrder.push('getGames');
                    return deepClone(initialState.games || []);
                },
                async addConfig() {
                    initialState.operationOrder.push('addConfig');
                    return 'cfg-soccer';
                },
                async updateGame(teamId, gameId, gameData) {
                    initialState.operationOrder.push(`updateGame:${gameId}`);
                    initialState.updateGameCalls.push({ teamId, gameId, gameData: deepClone(gameData) });
                    throw new Error('game migration failed');
                },
                async updateTeam(teamId, teamData) {
                    initialState.operationOrder.push('updateTeam');
                    initialState.updateCalls.push({ teamId, teamData: deepClone(teamData) });
                    initialState.team = { ...initialState.team, ...deepClone(teamData), id: teamId };
                }
            }
        });
        try {
            env.elements.get('sport').value = 'Soccer';

            await env.elements.get('team-form').requestSubmit();

            expect(initialState.operationOrder).toEqual([
                'getConfigs',
                'getGames',
                'addConfig',
                'updateGame:game-1'
            ]);
            expect(initialState.updateCalls).toEqual([]);
            expect(initialState.team.sport).toBe('Basketball');
            expect(env.alerts.at(-1)).toContain('game migration failed');
        } finally {
            env.cleanup();
        }
    });

    it('blocks a third sport on a mismatched dark-rollout Diamond team before any upload, migration, configuration, or team write', async () => {
        const operations = [];
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Diamond Sharks',
                description: 'Travel team',
                sport: 'Soccer',
                diamondScorebook: {
                    enabled: true,
                    sport: 'baseball',
                    rulesProfileId: 'baseball-youth',
                    rulesProfileVersion: 1,
                    captureMode: 'quick'
                },
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState, {
            href: 'http://example.com/edit-team.html?teamId=team-1'
        }, {
            db: {
                async uploadTeamPhoto() {
                    operations.push('uploadTeamPhoto');
                    return { url: 'https://example.test/new.jpg', path: 'profile-photos/teams/team-1/team/new.jpg' };
                },
                async getConfigs() {
                    operations.push('getConfigs');
                    return [];
                },
                async getGames() {
                    operations.push('getGames');
                    return [];
                },
                async addConfig() {
                    operations.push('addConfig');
                    return 'config-1';
                },
                async updateGame() {
                    operations.push('updateGame');
                },
                async updateTeam() {
                    operations.push('updateTeam');
                }
            },
            diamondScorebookClient: {
                async configureDiamondTeamForSport() {
                    operations.push('configureDiamondTeamForSport');
                    return { configured: true, enabled: true };
                }
            }
        });
        try {
            operations.length = 0;
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('photo-upload').files = [{ name: 'new.jpg', type: 'image/jpeg', size: 123 }];

            await env.elements.get('team-form').requestSubmit();

            expect(operations).toEqual([]);
            expect(env.state.updateCalls).toEqual([]);
            expect(env.alerts.at(-1)).toContain('Diamond Scorebook v2 is enrolled for baseball');
            expect(env.alerts.at(-1)).toContain('no changes were written');
            expect(env.elements.get('save-btn').disabled).toBe(false);
            expect(env.elements.get('save-btn').textContent).toBe('Save Team');
            expect(env.window.location.href).toBe('http://example.com/edit-team.html?teamId=team-1');
        } finally {
            env.cleanup();
        }
    });

    it('repairs an existing Diamond sport mismatch back to the stored enrollment sport while rollout UI is dark', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Diamond Sharks',
                description: 'Travel team',
                sport: 'Soccer',
                diamondScorebook: {
                    enabled: true,
                    sport: 'baseball',
                    rulesProfileId: 'baseball-youth',
                    rulesProfileVersion: 1,
                    captureMode: 'quick'
                },
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState, {
            href: 'http://example.com/edit-team.html?teamId=team-1'
        });
        try {
            env.elements.get('sport').value = 'Baseball';

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.sport).toBe('Baseball');
            expect(env.alerts.some((message) => message.includes('no changes were written'))).toBe(false);
            expect(env.window.location.href).toBe('http://example.com/dashboard.html');
        } finally {
            env.cleanup();
        }
    });

    it('still saves unrelated edits when an enrolled Diamond team keeps its sport', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Diamond Sharks',
                description: 'Travel team',
                sport: 'Baseball',
                diamondScorebook: { enabled: true, sport: 'baseball' },
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            env.elements.get('name').value = 'Diamond Sharks Updated';

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData).toMatchObject({
                name: 'Diamond Sharks Updated',
                sport: 'Baseball'
            });
        } finally {
            env.cleanup();
        }
    });

    it('preserves classic team sport changes when Diamond is not enrolled', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Classic Sharks',
                sport: 'Basketball',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            env.elements.get('sport').value = 'Soccer';

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.sport).toBe('Soccer');
        } finally {
            env.cleanup();
        }
    });

    it('keeps advanced setup open when editing an existing team', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Soccer',
                notificationEmail: 'notify@example.com',
                leagueUrl: 'https://example.com/league',
                bracketUrl: 'https://example.com/bracket',
                standingsConfig: {
                    enabled: true,
                    rankingMode: 'points',
                    points: { win: 5, tie: 2, loss: 1 },
                    maxGoalDiff: 3,
                    twoTeamTiebreakers: ['wins'],
                    multiTeamTiebreakers: ['goals_for']
                },
                colors: { primary: '#111111', secondary: '#eeeeee' },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            expect(env.elements.get('advanced-team-setup').open).toBe(true);
            expect(env.elements.get('teamColorPrimary').value).toBe('#111111');
            expect(env.elements.get('notificationEmail').value).toBe('notify@example.com');
            expect(env.elements.get('leagueUrl').value).toBe('https://example.com/league');
            expect(env.elements.get('bracketUrl').value).toBe('https://example.com/bracket');
            expect(env.elements.get('standingsEnabled').checked).toBe(true);
            expect(env.elements.get('standingsPointWin').value).toBe('5');
        } finally {
            env.cleanup();
        }
    });

    it('persists a normalized admin list after removing an admin and blocks the removed admin on the next load', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: ['coach1@example.com', ' CoachTwo@Example.com ']
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            const removeButtons = env.elements.get('admin-list').querySelectorAll('.remove-admin-btn');
            expect(removeButtons).toHaveLength(2);

            await removeButtons[0].click();
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.adminEmails).toEqual(['coachtwo@example.com']);
        } finally {
            env.cleanup();
        }

        const reloadEnv = await bootEditTeam({
            ...env.state,
            currentUser: { uid: 'user-removed', email: 'coach1@example.com' }
        });
        try {
            expect(reloadEnv.alerts).toContain("You don't have permission to edit this team.");
            expect(reloadEnv.window.location.href).toBe('http://example.com/dashboard.html');
        } finally {
            reloadEnv.cleanup();
        }
    });

  it('does not rewrite normalized admin emails during an existing-team metadata save', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [' Existing@Example.com ', 'existing@example.com']
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            await env.elements.get('add-admin-btn').click();
            env.elements.get('admin-email-input').value = 'NewAdmin@Example.COM';
            await env.elements.get('save-admin-btn').click();
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData).not.toHaveProperty('adminEmails');
        } finally {
            env.cleanup();
        }

        const reloadEnv = await bootEditTeam({
            ...env.state,
            currentUser: { uid: 'user-new', email: 'newadmin@example.com' }
        });
        try {
            expect(reloadEnv.alerts).toContain("You don't have permission to edit this team.");
            expect(reloadEnv.window.location.href).toBe('http://example.com/dashboard.html');
        } finally {
            reloadEnv.cleanup();
        }
    });

    it('keeps invited existing-team admins out of the saved admin list until redemption', async () => {
        const future = Date.now() + 60_000;
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: ['existing@example.com']
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            await env.elements.get('add-admin-btn').click();
            env.elements.get('admin-email-input').value = 'pending@example.com';
            await env.elements.get('save-admin-btn').click();
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData).not.toHaveProperty('adminEmails');
            expect(env.elements.get('admin-list').textContent).not.toContain('pending@example.com');
        } finally {
            env.cleanup();
        }

        const ownerReloadEnv = await bootEditTeam({
            ...env.state,
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            teamAccessCodes: [
                {
                    id: 'invite-1',
                    teamId: 'team-1',
                    email: 'pending@example.com',
                    type: 'admin_invite',
                    used: false,
                    expiresAt: { toMillis: () => future }
                }
            ]
        });
        try {
            await ownerReloadEnv.elements.get('add-admin-btn').click();
            ownerReloadEnv.elements.get('admin-email-input').value = 'pending@example.com';
            await ownerReloadEnv.elements.get('save-admin-btn').click();

            expect(ownerReloadEnv.elements.get('admin-invite-status').textContent).toBe('This email has a pending invitation. Use its link or resend it below; no Save is needed.');
        } finally {
            ownerReloadEnv.cleanup();
        }

        const reloadEnv = await bootEditTeam({
            ...env.state,
            currentUser: { uid: 'user-pending', email: 'pending@example.com' }
        });
        try {
            expect(reloadEnv.alerts).toContain("You don't have permission to edit this team.");
            expect(reloadEnv.window.location.href).toBe('http://example.com/dashboard.html');
        } finally {
            reloadEnv.cleanup();
        }
    });

    it('preserves disabled rollover access across new-team admin rerenders', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            sourceTeams: [
                {
                    id: 'source-1',
                    name: 'Spring Sharks',
                    adminEmails: ['coach-a@example.com', 'coach-b@example.com']
                }
            ],
            createCalls: [],
            updateCalls: []
        };

        const env = await bootEditTeam(initialState, { href: 'http://example.com/edit-team.html' });
        try {
            env.elements.get('rollover-source-team').value = 'source-1';
            await env.elements.get('rollover-source-team').dispatchEvent(new MockEvent('change'));
            expect(env.elements.get('rollover-staff-enabled').checked).toBe(true);

            env.elements.get('rollover-staff-enabled').checked = false;
            await env.elements.get('add-admin-btn').click();
            env.elements.get('admin-email-input').value = 'manual@example.com';
            await env.elements.get('save-admin-btn').click();

            expect(env.elements.get('rollover-staff-enabled').checked).toBe(false);
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.createCalls).toHaveLength(1);
            expect(env.state.createCalls[0].teamData.adminEmails).toEqual(['manual@example.com']);
        } finally {
            env.cleanup();
        }
    });

    it('preserves individual rollover staff deselections across admin add and remove rerenders', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            sourceTeams: [
                {
                    id: 'source-1',
                    name: 'Spring Sharks',
                    adminEmails: ['coach-a@example.com', 'coach-b@example.com']
                }
            ],
            createCalls: [],
            updateCalls: []
        };

        const env = await bootEditTeam(initialState, { href: 'http://example.com/edit-team.html' });
        try {
            env.elements.get('rollover-source-team').value = 'source-1';
            await env.elements.get('rollover-source-team').dispatchEvent(new MockEvent('change'));

            const findRolloverInput = (email) => env.elements.get('rollover-staff-list')
                .querySelectorAll('.rollover-staff-email')
                .find((input) => input.value === email);

            expect(findRolloverInput('coach-a@example.com').checked).toBe(true);
            expect(findRolloverInput('coach-b@example.com').checked).toBe(true);
            findRolloverInput('coach-b@example.com').checked = false;

            await env.elements.get('add-admin-btn').click();
            env.elements.get('admin-email-input').value = 'manual@example.com';
            await env.elements.get('save-admin-btn').click();
            expect(findRolloverInput('coach-b@example.com').checked).toBe(false);

            const removeButtons = env.elements.get('admin-list').querySelectorAll('.remove-admin-btn');
            expect(removeButtons).toHaveLength(1);
            await removeButtons[0].click();
            expect(findRolloverInput('coach-b@example.com').checked).toBe(false);

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.createCalls).toHaveLength(1);
            expect(env.state.createCalls[0].teamData.adminEmails).toEqual(['coach-a@example.com']);
            expect(env.state.createCalls[0].teamData.accessRolloverAudit.staffAdmins).toEqual([
                { email: 'coach-a@example.com', sourceTeamId: 'source-1', rolledOverAt: expect.any(String) }
            ]);
        } finally {
            env.cleanup();
        }
    });


    it('allows admins to edit and clear legacy registration provider metadata without external calls', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [],
                registrationProvider: {
                    provider: 'sports-connect',
                    externalTeamId: 'SC-123',
                    sourceId: 'sports-connect',
                    externalTeamName: 'Sharks 12U',
                    season: 'Spring 2026',
                    division: '12U',
                    teamId: 'team-1',
                    providerId: 'sports-connect',
                    connectionStatus: 'metadata_configured',
                    syncEnabled: false,
                    lastSyncStatus: 'Not synced',
                    lastSyncAt: '2026-05-10T18:30:00.000Z'
                }
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            expect(env.elements.get('registrationProviderName').value).toBe('Sports Connect');
            expect(env.elements.get('registrationExternalTeamId').value).toBe('SC-123');
            expect(env.elements.get('registrationCopiedTeamId').value).toBe('team-1');
            expect(env.elements.get('registrationLastSyncStatus').value).toBe('Ready to fetch Sports Connect data');
            expect(env.elements.get('registration-connection-status').textContent).toBe('Ready to fetch Sports Connect data');
            expect(env.elements.get('registration-sync-status').textContent).toBe('Ready to fetch Sports Connect data');
            expect(env.elements.get('registration-sync-time').textContent).toContain('2026');
            expect(env.elements.get('registration-refresh-btn').disabled).toBe(false);

            env.elements.get('registrationProviderName').value = 'League Apps';
            env.elements.get('registrationExternalTeamId').value = 'LA-456';
            await env.elements.get('registrationProviderName').dispatchEvent(new MockEvent('change'));
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.registrationSource).toEqual({
                provider: 'League Apps',
                externalTeamId: 'LA-456',
                sourceId: 'sports-connect',
                externalTeamName: 'Sharks 12U',
                season: 'Spring 2026',
                division: '12U',
                teamId: 'team-1',
                providerId: null,
                connectionStatus: 'metadata_configured',
                providerCapability: 'metadata_configured',
                syncEnabled: false,
                lastSyncStatus: 'Registration metadata only. No live sync.',
                lastSyncAt: '2026-05-10T18:30:00.000Z'
            });

            await env.elements.get('clear-registration-provider-btn').click();
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(2);
            expect(env.state.updateCalls[1].teamData.registrationSource).toBeNull();
        } finally {
            env.cleanup();
        }
    });

    it('saves Sports Connect metadata as configured and blocks manual pull until mapping is saved', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        let syncCalls = 0;
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async syncRegistrationProvider() {
                    syncCalls += 1;
                    throw new Error('sync should wait until the mapping is saved');
                }
            }
        });
        try {
            env.elements.get('registrationProviderName').value = 'sports-connect';
            env.elements.get('registrationExternalTeamId').value = 'SC-987';
            await env.elements.get('registrationProviderName').dispatchEvent(new MockEvent('change'));

            expect(env.elements.get('registrationLastSyncStatus').value).toBe('Ready to fetch Sports Connect data');
            expect(env.elements.get('registration-connection-status').textContent).toBe('Ready to fetch Sports Connect data');
            expect(env.elements.get('registration-sync-status').textContent).toBe('Ready to fetch Sports Connect data');
            expect(env.elements.get('registration-connection-help').textContent).toContain('Save this Sports Connect provider mapping before running the provider pull.');
            expect(env.elements.get('registration-refresh-btn').disabled).toBe(true);
            expect(env.elements.get('registration-refresh-btn').textContent).toBe('Re-import from Sports Connect');
            await env.elements.get('registration-refresh-btn').click();
            expect(syncCalls).toBe(0);

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls[0].teamData.registrationSource).toEqual({
                provider: 'sports-connect',
                providerId: 'sports-connect',
                externalTeamId: 'SC-987',
                teamId: 'team-1',
                connectionStatus: 'sync_ready',
                providerCapability: 'sync_ready',
                syncEnabled: true,
                lastSyncStatus: 'Ready to fetch Sports Connect data'
            });
        } finally {
            env.cleanup();
        }
    });

    it('shows successful Sports Connect manual fetch status after reloading the persisted snapshot', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [],
                registrationSource: {
                    provider: 'sports-connect',
                    externalTeamId: 'SC-987',
                    teamId: 'team-1',
                    providerId: 'sports-connect',
                    connectionStatus: 'sync_ready',
                    syncEnabled: true,
                    lastSyncStatus: 'Ready to fetch Sports Connect data'
                }
            },
            updateCalls: []
        };

        let syncCalls = 0;
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async syncRegistrationProvider(teamId) {
                    syncCalls += 1;
                    env.state.team.registrationSource = {
                        ...env.state.team.registrationSource,
                        connectionStatus: 'sync_success',
                        lastSyncStatus: 'success',
                        lastSyncAt: '2026-06-23T15:00:00.000Z',
                        lastSyncError: null,
                        playerCount: 2
                    };
                    env.state.team.registrationRosterSnapshot = {
                        provider: 'Sports Connect',
                        externalTeamId: 'SC-987',
                        players: [
                            { externalPlayerId: 'athlete-1', name: 'Avery Lee' },
                            { externalPlayerId: 'athlete-2', name: 'Sam Jones' }
                        ]
                    };
                    return { success: true, teamId, playerCount: 2, fetchedAt: '2026-06-23T15:00:00.000Z' };
                }
            }
        });
        try {
            expect(env.elements.get('registration-refresh-btn').disabled).toBe(false);

            await env.elements.get('registration-refresh-btn').click();

            expect(syncCalls).toBe(1);
            expect(env.elements.get('registration-sync-status').textContent).toBe('Sports Connect connected');
            expect(env.elements.get('registration-connection-status').textContent).toBe('Sports Connect connected');
            expect(env.elements.get('registration-connection-help').textContent).toContain('2 roster players saved for roster import');
            expect(env.state.team.registrationRosterSnapshot.players).toHaveLength(2);
        } finally {
            env.cleanup();
        }
    });

    it('shows failed Sports Connect manual fetch status after reloading the persisted error', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [],
                registrationSource: {
                    provider: 'sports-connect',
                    externalTeamId: 'SC-987',
                    teamId: 'team-1',
                    providerId: 'sports-connect',
                    connectionStatus: 'sync_ready',
                    syncEnabled: true,
                    lastSyncStatus: 'Ready to fetch Sports Connect data'
                }
            },
            updateCalls: []
        };

        let syncCalls = 0;
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async syncRegistrationProvider() {
                    syncCalls += 1;
                    env.state.team.registrationSource = {
                        ...env.state.team.registrationSource,
                        connectionStatus: 'sync_error',
                        lastSyncStatus: 'error',
                        lastSyncAt: '2026-06-23T15:05:00.000Z',
                        lastSyncError: 'Connector failed upstream'
                    };
                    throw new Error('Connector failed upstream');
                }
            }
        });
        try {
            await env.elements.get('registration-refresh-btn').click();

            expect(syncCalls).toBe(1);
            expect(env.elements.get('registration-sync-status').textContent).toBe('Sports Connect sync failed');
            expect(env.elements.get('registration-connection-status').textContent).toBe('Sports Connect sync failed');
            expect(env.elements.get('registration-connection-help').textContent).toContain('Sports Connect import failed: Connector failed upstream');
            expect(env.alerts.at(-1)).toContain('Sports Connect import failed: Connector failed upstream');
        } finally {
            env.cleanup();
        }
    });

    it('round-trips the archived replay Team Pass gate setting', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                adminEmails: [],
                teamPassConfig: {
                    checkoutEnabled: false,
                    recordedReplayPaywallEnabled: true
                }
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            expect(env.elements.get('teamPassRecordedReplayPaywallEnabled').checked).toBe(true);

            env.elements.get('teamPassRecordedReplayPaywallEnabled').checked = false;
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.teamPassConfig).toEqual({
                checkoutEnabled: false,
                recordedReplayPaywallEnabled: false
            });
        } finally {
            env.cleanup();
        }
    });

    it('round-trips expanded standings settings for tournament rules', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sharks',
                description: 'Travel team',
                sport: 'Soccer',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                standingsConfig: {
                    enabled: true,
                    rankingMode: 'points',
                    points: { win: 3, tie: 1, loss: 0 },
                    maxGoalDiff: 4,
                    twoTeamTiebreakers: ['head_to_head', 'goal_diff', 'name'],
                    multiTeamTiebreakers: ['group_head_to_head', 'goal_diff', 'goals_for', 'name']
                },
                zip: '66209',
                isPublic: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            expect(env.elements.get('standingsPointWin').value).toBe('3');
            expect(env.elements.get('standingsMaxGoalDiff').value).toBe('4');
            expect(env.elements.get('standingsTwoTeamTiebreakers').value).toBe('head_to_head, goal_diff, name');
            expect(env.elements.get('standingsMultiTeamTiebreakers').value).toBe('group_head_to_head, goal_diff, goals_for, name');

            env.elements.get('standingsPointWin').value = '5';
            env.elements.get('standingsPointTie').value = '2';
            env.elements.get('standingsPointLoss').value = '1';
            env.elements.get('standingsMaxGoalDiff').value = '3';
            env.elements.get('standingsTwoTeamTiebreakers').value = 'head_to_head, wins';
            env.elements.get('standingsMultiTeamTiebreakers').value = 'group_head_to_head, goals_for, fewest_goals_allowed';

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.standingsConfig).toEqual({
                enabled: true,
                rankingMode: 'points',
                points: { win: 5, tie: 2, loss: 1 },
                maxGoalDiff: 3,
                tiebreakers: ['head_to_head', 'wins'],
                twoTeamTiebreakers: ['head_to_head', 'wins'],
                multiTeamTiebreakers: ['group_head_to_head', 'goals_for', 'fewest_goals_allowed']
            });
        } finally {
            env.cleanup();
        }
    });

    it('loads and persists the excludePlayingTime toggle on edit-team.html', async () => {
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Sun Devils',
                description: 'Youth basketball',
                sport: 'Basketball',
                notificationEmail: 'notify@example.com',
                leagueUrl: '',
                zip: '66209',
                isPublic: true,
                excludePlayingTime: true,
                adminEmails: []
            },
            updateCalls: []
        };

        const env = await bootEditTeam(initialState);
        try {
            expect(env.elements.get('excludePlayingTime').checked).toBe(true);

            env.elements.get('excludePlayingTime').checked = false;
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData.excludePlayingTime).toBe(false);

            env.elements.get('excludePlayingTime').checked = true;
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(2);
            expect(env.state.updateCalls[1].teamData.excludePlayingTime).toBe(true);
        } finally {
            env.cleanup();
        }
    });

    it('renders Team Logo label and Team Photo / Banner upload controls on edit-team.html', () => {
        const html = readFileSync(new URL('../../edit-team.html', import.meta.url), 'utf8');

        expect(html).toContain('<label for="photo-upload" class="block text-sm font-medium text-gray-700">Team Logo</label>');
        expect(html).not.toContain('>Team Photo</label>');
        expect(html).toContain('<label for="banner-upload" class="block text-sm font-medium text-gray-700">Team Photo / Banner</label>');
        expect(html).toContain('id="banner-preview"');
        expect(html).toContain('id="banner-upload"');
        expect(html).toContain('logo, team photo / banner');
    });

    it('creates a team before uploading and saving both Team Logo and Team Photo / Banner', async () => {
        const operations = [];
        let uploadCount = 0;
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        }, { href: 'http://example.com/edit-team.html' }, {
            db: {
                async createTeam(teamData) {
                    operations.push({ type: 'create', teamData: deepClone(teamData) });
                    return 'team-created';
                },
                async uploadTeamPhoto(file, options) {
                    uploadCount += 1;
                    operations.push({ type: 'upload', fileName: file.name, options: deepClone(options) });
                    return uploadCount === 1
                        ? {
                            url: 'https://cdn.example.test/logo.png',
                            path: 'profile-photos/teams/team-created/team/logo.png'
                        }
                        : {
                            url: 'https://cdn.example.test/banner.jpg',
                            path: 'profile-photos/teams/team-created/team/banner.jpg'
                        };
                },
                async updateTeam(teamId, teamData) {
                    operations.push({ type: 'update', teamId, teamData: deepClone(teamData) });
                }
            }
        });
        try {
            env.elements.get('name').value = 'Banner Sharks';
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('photo-upload').files = [{ name: 'logo.png', type: 'image/png', size: 123 }];
            env.elements.get('banner-upload').files = [{ name: 'banner.jpg', type: 'image/jpeg', size: 456 }];

            await env.elements.get('team-form').requestSubmit();

            expect(operations.map(({ type }) => type)).toEqual(['create', 'upload', 'upload', 'update']);
            expect(operations[0].teamData).toMatchObject({
                photoUrl: null,
                photoPath: null,
                bannerUrl: null,
                bannerPath: null
            });
            expect(operations[1]).toMatchObject({
                fileName: 'logo.png',
                options: { returnUpload: true, teamId: 'team-created' }
            });
            expect(operations[2]).toMatchObject({
                fileName: 'banner.jpg',
                options: { returnUpload: true, teamId: 'team-created' }
            });
            expect(operations[3]).toMatchObject({
                teamId: 'team-created',
                teamData: {
                    photoUrl: 'https://cdn.example.test/logo.png',
                    photoPath: 'profile-photos/teams/team-created/team/logo.png',
                    bannerUrl: 'https://cdn.example.test/banner.jpg',
                    bannerPath: 'profile-photos/teams/team-created/team/banner.jpg'
                }
            });
        } finally {
            env.cleanup();
        }
    });

    it.each([
        [{ name: 'empty.jpg', type: 'image/jpeg', size: 0 }, 'non-empty image file'],
        [{ name: 'notes.txt', type: 'text/plain', size: 123 }, 'image file'],
        [{ name: 'huge.jpg', type: 'image/jpeg', size: 6 * 1024 * 1024 }, '5 MB or smaller']
    ])('rejects an invalid new-team banner before creating its owner', async (file, expectedMessage) => {
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            createCalls: [],
            updateCalls: []
        }, { href: 'http://example.com/edit-team.html' });
        try {
            env.elements.get('name').value = 'Banner Sharks';
            env.elements.get('sport').value = 'Basketball';
            env.elements.get('photo-upload').files = [{ name: 'valid-logo.png', type: 'image/png', size: 123 }];
            env.elements.get('banner-upload').files = [file];

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.createCalls).toEqual([]);
            expect(env.state.updateCalls).toEqual([]);
            expect(env.alerts.at(-1)).toContain(expectedMessage);
            expect(env.elements.get('save-btn').disabled).toBe(false);
        } finally {
            env.cleanup();
        }
    });

    it('loads, preserves, and replaces an existing Team Photo / Banner with prior-path cleanup', async () => {
        const deletedPaths = [];
        const initialState = {
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Banner Sharks',
                description: '',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                photoUrl: 'https://cdn.example.test/logo.png',
                photoPath: 'profile-photos/teams/team-1/team/logo.png',
                bannerUrl: 'https://cdn.example.test/old-banner.jpg',
                bannerPath: 'profile-photos/teams/team-1/team/old-banner.jpg'
            },
            updateCalls: []
        };
        const env = await bootEditTeam(initialState, undefined, {
            db: {
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new-banner.jpg',
                        path: 'profile-photos/teams/team-1/team/new-banner.jpg'
                    };
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            expect(env.elements.get('banner-preview').innerHTML).toContain('https://cdn.example.test/old-banner.jpg');

            // First save without choosing a new banner preserves existing bannerUrl/bannerPath
            await env.elements.get('team-form').requestSubmit();
            expect(env.state.updateCalls[0].teamData).toMatchObject({
                bannerUrl: 'https://cdn.example.test/old-banner.jpg',
                bannerPath: 'profile-photos/teams/team-1/team/old-banner.jpg'
            });
            expect(deletedPaths).toEqual([]);

            // Replacing banner uploads new banner and deletes prior banner path
            env.elements.get('banner-upload').files = [{ name: 'new-banner.jpg', type: 'image/jpeg', size: 256 }];
            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls[1].teamData).toMatchObject({
                bannerUrl: 'https://cdn.example.test/new-banner.jpg',
                bannerPath: 'profile-photos/teams/team-1/team/new-banner.jpg'
            });
            expect(deletedPaths).toEqual(['profile-photos/teams/team-1/team/old-banner.jpg']);
        } finally {
            env.cleanup();
        }
    });

    it('rolls back an uploaded logo if an existing-team banner upload fails before save', async () => {
        const deletedPaths = [];
        let uploadAttempt = 0;
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Banner Sharks',
                description: '',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                photoUrl: 'https://cdn.example.test/old-logo.png',
                photoPath: 'profile-photos/teams/team-1/team/old-logo.png',
                bannerUrl: 'https://cdn.example.test/old-banner.jpg',
                bannerPath: 'profile-photos/teams/team-1/team/old-banner.jpg'
            },
            updateCalls: []
        }, undefined, {
            db: {
                async uploadTeamPhoto() {
                    uploadAttempt += 1;
                    if (uploadAttempt === 1) {
                        return {
                            url: 'https://cdn.example.test/new-logo.png',
                            path: 'profile-photos/teams/team-1/team/new-logo.png'
                        };
                    }
                    throw new Error('storage unavailable');
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('photo-upload').files = [{ name: 'new-logo.png', type: 'image/png', size: 123 }];
            env.elements.get('banner-upload').files = [{ name: 'new-banner.jpg', type: 'image/jpeg', size: 456 }];

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toEqual([]);
            expect(deletedPaths).toEqual(['profile-photos/teams/team-1/team/new-logo.png']);
            expect(env.alerts.at(-1)).toContain('Failed to upload team photo / banner');
            expect(env.elements.get('save-btn').disabled).toBe(false);
        } finally {
            env.cleanup();
        }
    });

    it('reconciles ambiguous and non-committed existing-team banner saves safely', async () => {
        const deletedPaths = [];
        let teamReads = 0;
        const oldTeam = {
            id: 'team-1',
            ownerId: 'owner-1',
            name: 'Banner Sharks',
            description: '',
            sport: 'Basketball',
            notificationEmail: '',
            leagueUrl: '',
            standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
            zip: '66209',
            isPublic: true,
            bannerUrl: 'https://cdn.example.test/old-banner.jpg',
            bannerPath: 'profile-photos/teams/team-1/team/old-banner.jpg'
        };
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: oldTeam,
            updateCalls: []
        }, undefined, {
            db: {
                async getTeam() {
                    teamReads += 1;
                    return teamReads === 1
                        ? deepClone(oldTeam)
                        : {
                            ...deepClone(oldTeam),
                            bannerUrl: 'https://cdn.example.test/new-banner.jpg',
                            bannerPath: 'profile-photos/teams/team-1/team/new-banner.jpg'
                        };
                },
                async uploadTeamPhoto() {
                    return {
                        url: 'https://cdn.example.test/new-banner.jpg',
                        path: 'profile-photos/teams/team-1/team/new-banner.jpg'
                    };
                },
                async updateTeam() {
                    throw Object.assign(new Error('network unavailable'), { code: 'firestore/unavailable' });
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('banner-upload').files = [{ name: 'new-banner.jpg', type: 'image/jpeg', size: 256 }];

            await env.elements.get('team-form').requestSubmit();

            expect(deletedPaths).toEqual(['profile-photos/teams/team-1/team/old-banner.jpg']);
            expect(env.window.location.href).toMatch(/\/dashboard\.html$/);
        } finally {
            env.cleanup();
        }
    });

    it('restores previous banner and logo state when a pre-write failure rolls back an upload', async () => {
        const deletedPaths = [];
        let getConfigsAttempts = 0;
        const env = await bootEditTeam({
            currentUser: { uid: 'owner-1', email: 'owner@example.com' },
            team: {
                id: 'team-1',
                ownerId: 'owner-1',
                name: 'Banner Sharks',
                description: '',
                sport: 'Basketball',
                notificationEmail: '',
                leagueUrl: '',
                standingsConfig: { enabled: false, rankingMode: 'points', tiebreakers: [] },
                zip: '66209',
                isPublic: true,
                photoUrl: 'https://cdn.example.test/old-logo.png',
                photoPath: 'profile-photos/teams/team-1/team/old-logo.png',
                bannerUrl: 'https://cdn.example.test/old-banner.jpg',
                bannerPath: 'profile-photos/teams/team-1/team/old-banner.jpg'
            },
            updateCalls: []
        }, undefined, {
            db: {
                async uploadTeamPhoto(file) {
                    return file.name === 'new-logo.png'
                        ? {
                            url: 'https://cdn.example.test/new-logo.png',
                            path: 'profile-photos/teams/team-1/team/new-logo.png'
                        }
                        : {
                            url: 'https://cdn.example.test/new-banner.jpg',
                            path: 'profile-photos/teams/team-1/team/new-banner.jpg'
                        };
                },
                async getConfigs() {
                    getConfigsAttempts += 1;
                    if (getConfigsAttempts === 1) {
                        throw new Error('configs load failed');
                    }
                    return [];
                },
                async deleteLegacyImageUpload(path) {
                    deletedPaths.push(path);
                }
            }
        });
        try {
            env.elements.get('photo-upload').files = [{ name: 'new-logo.png', type: 'image/png', size: 123 }];
            env.elements.get('banner-upload').files = [{ name: 'new-banner.jpg', type: 'image/jpeg', size: 256 }];

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toEqual([]);
            expect(deletedPaths).toEqual([
                'profile-photos/teams/team-1/team/new-logo.png',
                'profile-photos/teams/team-1/team/new-banner.jpg'
            ]);

            env.elements.get('photo-upload').files = [];
            env.elements.get('banner-upload').files = [];

            await env.elements.get('team-form').requestSubmit();

            expect(env.state.updateCalls).toHaveLength(1);
            expect(env.state.updateCalls[0].teamData).toMatchObject({
                photoUrl: 'https://cdn.example.test/old-logo.png',
                photoPath: 'profile-photos/teams/team-1/team/old-logo.png',
                bannerUrl: 'https://cdn.example.test/old-banner.jpg',
                bannerPath: 'profile-photos/teams/team-1/team/old-banner.jpg'
            });
        } finally {
            env.cleanup();
        }
    });
});
