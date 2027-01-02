import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { JSDOM } from 'jsdom';
import { parseAst } from 'vitest/node';
import { resolveVersionedModulePath } from '../../scripts/cache-bust-graph.mjs';
import { current, releaseVersion } from './browser-release.js';

// [consumer, exact path form, required bindings, kind (default static), count, split declarations]
export const entries = [
    ...'admin badge-controller live-game live-game-overlay team-media track-basketball'.split(' ')
        .map(name => [`${name}.html`, `js/${name}.js`, '', 'src']),
    ['live-tracker.html', './js/live-tracker.js', '', 'dynamic'],
    ['live-tracker.html', './js/tracker-arrival.js', '', 'dynamic'],
    ['certificates.html', './js/certificates/studio.js', '', 'src'],
    ['team-fees.html', './js/team-fees-admin.js', '', 'src'],
    ['tracking-items.html', './js/tracking-items-admin.js', '', 'src']
];
export const generator = 'scripts/build-help-workflow-html-loop.mjs';
const workflows = `admin-ops awards-certificates choose-home-dashboard communication family-sharing fees-payments
    game-day getting-started join-team live-tracker live-watch-replay postgame registration roster schedule
    team-media team-setup track-game`.split(/\s+/);
const bridge = 'js/help-workflow-chrome.js';
const chromeNames = 'checkAuth renderHeader renderFooter';
const chromeImport = path => [path, './' + bridge, chromeNames];
export const chrome = [
    ...[generator, 'help.html', ...workflows.map(name => `workflow-${name}.html`)].map(chromeImport),
    [bridge, './auth.js', 'checkAuth'], [bridge, './utils.js', 'renderHeader renderFooter']
];

export const database = [
    ...Object.entries({ 'accept-invite': 'validateAccessCode redeemParentInvite redeemHouseholdInvite redeemCoParentInvite redeemFriendInvite updateUserProfile updateTeam getTeam getUserProfile markAccessCodeAsUsed', calendar: 'getGames', 'edit-schedule': 'getTeam',
        'game-day': 'getRsvpBreakdownByPlayer', login: 'getUserProfile', 'parent-dashboard': 'getRsvpSummaries getParentDashboardData listParentRegistrationApplicationsPage',
        team: '*teamDatabase', 'team-chat': 'getTeam getTeamEmailDrafts saveTeamEmailDraft', profile: 'getUserProfile' }).map(([page, binding]) => [page + '.html', './js/db.js', binding]),
    ['js/auth.js', './db.js', 'validateAccessCode markAccessCodeAsUsed updateUserProfile redeemParentInvite redeemHouseholdInvite redeemCoParentInvite redeemFriendInvite rollbackParentInviteRedemption getUserProfile getUserTeams getTeam listMyParentMembershipRequests normalizeParentScopeLinks'],
    ['js/team-media.js', './db.js', 'getDelegatedTeamContext getTeamMediaFolders getTeamMediaItemsPage createTeamMediaFolder updateTeamMediaFolder deleteTeamMediaFolder createTeamMediaLink reserveTeamMediaOrderRange uploadTeamMediaFile uploadTeamMediaPhoto deleteTeamMediaItem reorderTeamMediaFolders reorderTeamMediaItems moveTeamMediaItems bulkDeleteTeamMediaItems setTeamMediaAlbumCover updateTeamMediaItem'],
    ['js/db.js', './rsvp-summary.js', 'computeEffectiveRsvpSummary'],
    ['js/db.js', './game-day-rsvp-breakdown.js', 'buildGameDayRsvpBreakdown'],
    ['js/game-day-rsvp-breakdown.js', './rsvp-summary.js', 'selectLatestRsvpByPlayer']
];
export const auth = [
    ['accept-invite.html', './js/auth.js', 'isEmailSignInLink completeEmailLinkSignIn checkAuth getRedirectUrl'],
    ...'dashboard edit-team login profile parent-dashboard'.split(' ').map(page => [page + '.html', './js/auth.js', 'checkAuth']),
    ...['admin', 'live-game', 'live-tracker', 'team-media'].map(name => [`js/${name}.js`, './auth.js', 'checkAuth']),
    ['js/utils.js', './auth.js', 'logout', 'dynamic']
];
export const shared = [
    ['js/utils.js', './global-search.js', 'setupHeaderSearch', 'dynamic'],
    ['js/db.js', './utils.js', 'resolveZip'], ['js/live-game.js', './live-game-state.js', 'resolveLiveStatColumns'],
    ['team.html', './js/team-staff-permissions.js', 'renderTeamStaffPermissionsSection'],
    ['drills.html', './js/team-admin-banner.js', 'renderTeamAdminBanner'],
    ['game-day.html', './js/team-admin-banner.js', 'renderTeamAdminBanner'],
    ['js/certificates/studio.js', '../team-admin-banner.js', 'renderTeamAdminBanner getTeamAccessInfo']
];
export const calendar = [
    ...['edit-schedule', 'parent-dashboard'].map(page => [page + '.html', './js/utils.js', 'getCalendarEventTrackingId isTrackedCalendarEvent']),
    ...['team', 'game-plan', 'calendar'].map(page => [page + '.html', './js/utils.js', 'isTrackedCalendarEvent']),
    ['family.html', './js/utils.js', 'expandRecurrence']
];
const search = [
    ['js/global-search.js', './db.js', 'discoverPublicTeams'], ['js/global-search.js', './utils.js', 'escapeHtml'],
    ['js/global-search.js', './firebase.js', 'db collection getDocs getDoc doc query where orderBy limit'],
    ['js/global-search.js', './global-search-visibility.js', 'canUserDiscoverPlayerInSearch filterSearchableTeams'],
    ['js/global-search.js', './team-visibility.js', 'isTeamActive'],
    ['js/db.js', './firebase.js', 'db auth storage collection getDocs getDoc doc addDoc updateDoc deleteDoc setDoc query where orderBy ' +
        'Timestamp increment arrayUnion arrayRemove deleteField limit startAfter getCountFromServer onSnapshot serverTimestamp ' +
        'collectionGroup documentId writeBatch runTransaction functions httpsCallable ref uploadBytes getDownloadURL deleteObject'],
    ['js/db.js', './firebase-images.js', 'imageStorage ensureImageAuth requireImageAuth'],
    ['js/db.js', './team-visibility.js', 'isTeamActive filterTeamsByActive shouldIncludeTeamInLiveOrUpcoming shouldIncludeTeamInReplay'],
    ...['game', 'player', 'team'].flatMap(page =>
        ['preload', 'src'].map(kind => [page + '.html', './js/firebase.js', '', kind]))
];

export function readSnapshot(paths, read = readFileSync) {
    paths ??= [...execFileSync('git', ['ls-files', '*.html', 'js/*.js', 'js/**/*.js'], { encoding: 'utf8' })
        .trim().split('\n').filter(path => !path.endsWith('.test.js')), generator];
    return Object.fromEntries(paths.map(path => {
        try { return [path, read(path, 'utf8')]; }
        catch (error) { throw Error(`${path}: read failed: ${error.message}`); }
    }));
}

function generatorHtml(source) {
    const functions = parseAst(source).body.filter(node => node.type === 'FunctionDeclaration');
    const template = name => functions.find(node => node.id.name === name)?.body.body.find(node => node.type === 'ReturnStatement')?.argument;
    const script = template('standardChromeScript');
    if (script?.quasis?.length !== 1) throw Error('missing standardChromeScript template');
    const isChromeCall = node => node?.type === 'CallExpression' && node.callee.name === 'standardChromeScript';
    function markers(node) {
        if (!node || typeof node !== 'object') return '';
        return (isChromeCall(node) ? `<script data-chrome="${node.start}"></script>` : '') +
            Object.values(node).map(markers).join('');
    }
    return ['renderArticle', 'renderIndex'].map(name => {
        const output = template(name);
        const html = output?.quasis?.map(({ value }, i) => value.cooked + markers(output.expressions[i])).join('');
        const fragment = JSDOM.fragment(html || '');
        const sites = fragment.querySelectorAll('script[data-chrome]');
        const call = sites.length === 1 && output?.expressions.find(node => String(node.start) === sites[0].dataset.chrome);
        if (!isChromeCall(call) || call.arguments.length || fragment.querySelector('script[type="module" i]'))
            throw Error(`expected one ${name} render site`);
        sites[0].replaceWith(JSDOM.fragment(script.quasis[0].value.cooked));
        return fragment;
    });
}

function isClassicScript(script) {
    const type = script.getAttribute('type') ?? (script.getAttribute('language') ? 'text/' + script.getAttribute('language') : '');
    return !type.trim() || /^(?:application\/(?:x-)?(?:java|ecma)script|text\/(?:(?:x-)?(?:java|ecma)script|javascript1\.[0-5]|jscript|livescript))$/i.test(type.trim());
}

function resolve(consumer, path, kind) {
    const url = kind === 'src' || kind === 'preload';
    if (path.startsWith('/') && !path.startsWith('//')) return resolveVersionedModulePath('index.html', '.' + path);
    return resolveVersionedModulePath(consumer === generator ? 'help.html' : consumer, url && !path.startsWith('.') ? './' + path : path);
}

function exactNames(node, names, kind) {
    const field = kind === 'ImportSpecifier' ? 'imported' : 'exported';
    // Both identifiers start at the same offset only for unaliased bindings.
    return node?.specifiers?.every(s => s.type === kind && s[field].name === s.local.name && s[field].start === s.local.start)
        && node.specifiers.map(s => s.local.name).join(' ') === names;
}

function checkBridge([auth, utils, output, ...extra]) {
    for (const [node, path, names] of [[auth, './auth.js', 'checkAuth'], [utils, './utils.js', 'renderHeader renderFooter']]) {
        if (node?.type !== 'ImportDeclaration' || node.source.value.split('?')[0] !== path ||
            node.attributes?.length || !exactNames(node, names, 'ImportSpecifier'))
            throw Error(`expected ordered auth.js and utils.js imports: ${path} ${names}`);
    }
    if (output?.type !== 'ExportNamedDeclaration' || output.source || extra.length ||
        !exactNames(output, chromeNames, 'ExportSpecifier'))
        throw Error(`expected only local exports after auth.js and utils.js imports: ${chromeNames}`);
}

function scan(consumer, source, rendered) {
    if (consumer === generator && !rendered) {
        // Check each emitted document independently; share identical edges in the version inventory.
        const edges = generatorHtml(source).flatMap(fragment => scan(consumer, source, fragment));
        return [...new Map(edges.map(edge => [JSON.stringify(edge), edge])).values()];
    }
    const edges = [];
    const help = consumer === generator || /^(help|workflow-.*)\.html$/.test(consumer);
    const imports = [];
    function add(kind, raw, bindings = []) {
        const path = raw.split(/[?#]/)[0];
        edges.push({ kind, raw, path, bindings, target: resolve(consumer, path, kind) });
    }
    function walk(node, parent, grand) {
        if (!node || typeof node !== 'object') return;
        if (help && (node.type === 'ImportExpression' || node.type === 'ImportDeclaration' ||
            (node.type?.startsWith('Export') && node.source))) imports.push(node);
        if (node.type === 'ImportDeclaration') {
            add('static', node.source.value, node.specifiers.map(s => s.imported?.name === s.local.name ? s.local.name :
                s.type === 'ImportNamespaceSpecifier' ? '*' + s.local.name : `${s.imported?.name} as ${s.local.name}`));
        }
        if (node.type === 'ImportExpression') {
            const raw = node.source.quasis?.length === 1 ? node.source.quasis[0].value.cooked : node.source.value;
            const pattern = parent.type === 'AwaitExpression' ? grand.id : parent.property?.name === 'then' && grand.arguments?.[0]?.params?.[0];
            if (typeof raw === 'string') add('dynamic', raw, pattern?.properties
                ?.filter(p => p.key && p.key.name === p.value?.name).map(p => p.key.name));
        }
        for (const child of Object.values(node)) walk(child, node, parent);
    }
    if (consumer.endsWith('.js')) {
        const ast = parseAst(source);
        if (consumer === bridge) checkBridge(ast.body);
        walk(ast);
    } else {
        const fragment = rendered ?? JSDOM.fragment(source);
        for (const script of fragment.querySelectorAll('script')) {
            const module = script.matches('script[type="module" i]');
            if (module && script.hasAttribute('src')) add('src', script.getAttribute('src'));
            else if (!script.hasAttribute('src') && (module || (help && !script.hasAttribute('nomodule') && isClassicScript(script)))) {
                const ast = parseAst(script.textContent);
                // parseAst accepts module syntax even when the browser would run a classic script.
                if (!module && ast.body.some(node => node.type === 'ImportDeclaration'))
                    throw Error('static imports require an inline module');
                walk(ast);
            }
        }
        for (const link of fragment.querySelectorAll('link[rel~="modulepreload" i][href]')) add('preload', link.getAttribute('href'));
        if (help && (imports.length !== 1 || imports[0].type !== 'ImportDeclaration' || imports[0].attributes?.length ||
            !exactNames(imports[0], chromeNames, 'ImportSpecifier') ||
            edges.some(edge => edge.kind === 'src' && !/^(?:\/js\/telemetry|\.\/js\/help-context)\.js\?v=\d+$/.test(edge.raw))))
            throw Error(`expected only one static ${bridge} import: ${chromeNames}`);
    }
    return edges;
}

const boards = './js/stat-leaderboards.js', localBoards = './stat-leaderboards.js';
const finish = 'commitStandardTrackerFinishData resetStandardTrackerData';
const split = 'splitPlayerStatsByVisibility', privateIds = 'getPrivatePlayerStatIds';
const writes = 'writeBatch runTransaction serverTimestamp doc setDoc addDoc';
const firebasePair = (file, first, second) =>
    [file, file.endsWith('.js') ? './firebase.js' : './js/firebase.js', '', 'static', 2, [first, second]];

export const compatibility = [
    ['edit-config.html', boards, 'parseAdvancedStatDefinitions validateStatDefinitionsForPublicLeaderboards'],
    ['game.html', boards, split], ['js/game-report-stats.js', localBoards, 'normalizeStatTrackerConfig'],
    ['player.html', boards, 'buildPlayerLeaderboardSnapshot selectAnalyticsConfig summarizePlayerTopStats'],
    ['team.html', boards, 'aggregateSeasonStatsByPlayerId buildPlayerLeaderboardSnapshot selectAnalyticsConfig'],
    ['track-live.html', './js/classic-live-inventory.js', 'readLiveInventory'], ['track-live.html', './js/classic-player-stat-guard.js', 'createClassicGuard'],
    ['track-live.html', boards, split + ' ' + privateIds], ['track.html', './js/classic-player-stat-guard.js', 'createClassicGuard pendingClassicWrites'],
    ['js/db.js', localBoards, 'normalizeStatTrackerConfig ' + split],
    ['js/live-tracker-finish.js', localBoards, split + ' ' + privateIds],
    ['js/live-tracker.js', localBoards, split + ' ' + privateIds + ' normalizeStoredStatKey'],
    ...['js/post-game-stat-editor.js', 'js/stat-config-presets.js'].map(file => [file, localBoards, 'normalizeStatTrackerConfig']),
    ['js/track-basketball.js', './classic-player-stat-guard.js', 'createClassicGuard pendingClassicWrites'], ['js/classic-player-stat-guard.js', localBoards, 'normalizeStatTrackerConfig getPrivatePlayerStatIds splitPlayerStatsByVisibility'], ['js/track-finish.js', localBoards, split], ['js/track-statsheet-apply.js', localBoards, split],
    ['edit-config.html', './js/stat-config-presets.js', 'getStatConfigPresetOptions getStatConfigPresetById serializeAdvancedStatDefinitions'],
    ['edit-team.html', './js/stat-config-presets.js', 'getDefaultDiamondStatConfigForSport getDefaultStatConfigForSport'],
    ['js/team-stat-config-migration.js', './stat-config-presets.js', 'getDefaultStatConfigForSport'],
    ['edit-team.html', './js/team-stat-config-migration.js', 'buildTeamSportConfigMigrationPlan'],
    ['track.html', './js/track-finish.js', finish], ['js/track-basketball.js', './track-finish.js', finish],
    ['accept-invite.html', './js/utils.js', 'renderHeader renderFooter'], ['check-admin-status.html', './js/auth.js', 'checkAuth'],
    ['dashboard.html', './js/db.js', 'deleteTeam getUnreadChatCounts'],
    ['edit-roster.html', './js/db.js', 'getPlayers listTeamTrackingItems setTeamTrackingStatus'],
    ['edit-team.html', './js/db.js', 'createTeam updateTeam getTeam copySelectedPlayersForTeamRollover'],
    ['game.html', './js/db.js', 'setCompletedGamePlayerStats setCompletedGameTeamStats'],
    ['js/game-report-stats.js', './live-game-state.js', 'resolveLiveStatConfig'],
    ['officials.html', './js/db.js', 'claimOpenOfficiatingSlot respondToOfficiatingAssignment'],
    ['drills.html', './js/db.js', 'getPlayers updatePracticeAttendance'],
    ['profile.html', './js/utils.js', 'renderHeader renderFooter escapeHtml'],
    ['widget-scoreboard.html', './js/db.js', 'getTeam getGames'], ['teams.html', './js/db.js', 'discoverPublicTeams'],
    ['track-live.html', './js/live-game-state.js', 'resolveOpponentDisplayName resolveLiveStatConfig resolveLiveStatColumns resolveGoalSportTrackerProfile'],
    ['verify-pending.html', './js/auth.js', 'checkAuth getRedirectUrl logout resendVerificationEmail'],
    ['js/admin.js', './db.js', 'getAdminTeamsPage getAdminUsersPage searchAdminUsers getGames getOfficials getOfficialsForUsers addOfficial updateOfficial deleteOfficial deleteTeam getTelemetryEvents getTelemetryDaily getTelemetryPageDaily getTelemetryRouteDaily getTelemetryEventDaily getTelemetrySessions'],
    ['js/admin.js', './utils.js', 'renderHeader renderFooter escapeHtml'],
    ['js/badge-controller.js', './auth.js', 'checkAuth'], ['js/badge-controller.js', './db.js', 'getUserTeamsWithAccess getGames'],
    ['js/certificates/studio.js', '../db.js', 'getTeam getCertificateDefaults listCertificates'],
    ['js/live-tracker.js', './db.js', 'getTeam getGameDayTeamContext getTeams getGame getPlayers getConfigs updateGame collection getDocs query subscribeLiveChat postLiveChatMessage setGameLiveStatus'],
    ['js/tracker-arrival.js', './tracker-launch-web.js', 'createWebTrackerLaunchVerifier'],
    ['js/tracker-arrival.js', './tracker-launch.js', 'trackerArrivalTarget requireNoBasketballWork documentId record queryRows same'],
    ['js/tracker-launch-web.js', './tracker-launch.js', 'createTrackerLaunchVerifier'],
    ['js/live-tracker.js', './utils.js', 'getUrlParams escapeHtml'], ['js/live-game-overlay.js', './utils.js', 'shareOrCopy'],
    ['js/team-fees-admin.js', './db.js', '', 'dynamic'], ['js/live-game-overlay.js', './db.js', '', 'dynamic'],
    ['js/live-game-overlay.js', './auth.js', '', 'dynamic'], ['js/live-game-overlay.js', './live-game-state.js', '', 'dynamic', 2],
    ['js/game-replay-playback.js', './firebase.js', '', 'dynamic', 2],
    ['js/diamond-legacy-game-context.js', './firebase.js', '', 'dynamic', 3],
    firebasePair('js/live-tracker.js', 'auth db', 'writeBatch doc setDoc addDoc onSnapshot serverTimestamp runTransaction'),
    firebasePair('js/track-basketball.js', 'db auth onAuthStateChanged getCountFromServer', writes), firebasePair('track.html', 'db auth onAuthStateChanged getCountFromServer', writes),
    firebasePair('game.html', 'db', 'auth collection deleteField doc functions getDocs httpsCallable onAuthStateChanged query orderBy runTransaction'),
    firebasePair('organization-schedule.html', 'addDoc collection db deleteDoc doc getDocs Timestamp updateDoc', 'functions httpsCallable'),
    firebasePair('parent-dashboard.html', 'functions httpsCallable', 'auth onAuthStateChanged'),
    firebasePair('player.html', 'db', 'collection functions getDocs doc getDoc httpsCallable query orderBy'),
    firebasePair('reset-password.html', 'auth', 'verifyPasswordResetCode confirmPasswordReset applyActionCode'),
    firebasePair('team.html', 'collection getDocs orderBy query where', 'db functions httpsCallable'),
    firebasePair('track-live.html', 'db auth onAuthStateChanged getCountFromServer documentId orderBy startAfter limit', 'writeBatch doc setDoc addDoc onSnapshot runTransaction'),
    firebasePair('track-statsheet.html', 'db', 'writeBatch runTransaction doc setDoc query limit')
];

const all = [...entries, ...chrome, ...database, ...auth, ...shared, ...calendar, ...search, ...compatibility];
export function checkRelease(sources, required = all, versions = current, consumers = Object.keys(sources)) {
    // Keep the independent inventory and also cover new tracked workflows.
    if (required === all) {
        const extra = consumers.filter(path => /^workflow-.*\.html$/.test(path) && !chrome.some(([file]) => file === path));
        required = [...all, ...extra.map(chromeImport)];
    }
    const graph = new Map(consumers.map(path => {
        const kind = path === generator ? 'template' : path.endsWith('.html') ? 'page module' : 'JS module';
        try { return [path, scan(path, sources[path])]; }
        catch (error) { throw Error(`${path}: ${kind} parse failed: ${error.message}`); }
    }));
    for (const [consumer, path, names, kind = 'static', count = 1, signatures] of required) {
        const target = resolve(consumer, path, kind);
        const expected = `${path}?v=${releaseVersion(target, versions)}`;
        const bindings = names.split(' ').filter(Boolean);
        const edges = graph.get(consumer) ?? [];
        const matches = edges.filter(edge => (edge.kind === kind && posix.basename(edge.path) === posix.basename(path))
            || bindings.some(binding => edge.bindings.includes(binding)));
        const mirror = consumer === generator || /^(help|workflow-.*)\.html$/.test(consumer);
        const bad = matches.find(edge => edge.kind !== kind || edge.raw !== expected ||
            !bindings.every(binding => edge.bindings.includes(binding)) || (mirror && edge.bindings.length !== bindings.length));
        const exact = matches.filter(edge => edge.kind === kind && edge.path === path);
        if (exact.length && exact.length !== count && !matches.some(edge => edge.raw !== expected)) {
            throw Error(`${consumer}: ${kind} ${expected} expected ${count}, got ${exact.length}`);
        }
        if (signatures) {
            const actual = exact.map(edge => [...edge.bindings].sort().join(' ')).sort();
            const wanted = signatures.map(names => names.split(' ').sort().join(' ')).sort();
            if (exact.length && JSON.stringify(actual) !== JSON.stringify(wanted))
                throw Error(`${consumer}: ${expected} expected bindings ${wanted}, got ${actual}`);
        }
        if (!matches.length || bad) {
            const observed = bad ? JSON.stringify(bad) : 'missing; saw ' + edges.map(e => e.kind + ' ' + e.raw).join(', ');
            throw Error(`${consumer}: expected ${kind} ${expected} ${names}, got ${observed}`);
        }
        if (typeof sources[target] !== 'string') throw Error(`${consumer}: missing ${kind} target ${expected}`);
    }
    for (const [consumer, edges] of graph) for (const { raw, target, path, kind } of edges) {
        if (!Object.hasOwn(current, target)) continue;
        const expected = `${path}?v=${releaseVersion(target, versions)}`;
        if (raw !== expected) throw Error(`${consumer}: expected ${kind} ${expected}, got ${raw}`);
        if (typeof sources[target] !== 'string') throw Error(`${consumer}: missing ${kind} target ${expected}`);
    }
}

export function checkFiles(required) {
    const consumers = [...new Set(required.map(([path]) => path))];
    checkRelease(readSnapshot([...new Set([...consumers, ...Object.keys(current)])]), required, current, consumers);
}
