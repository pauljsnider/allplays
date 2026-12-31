// Fixed adoption floors from the versions tested on master. Bump only current alongside browser references.
const minimum = Object.freeze({
    'js/tracker-arrival.js': '1', 'js/tracker-launch.js': '1', 'js/tracker-launch-web.js': '1',
    'js/help-workflow-chrome.js': '1',
    'js/stat-leaderboards.js': '4', 'js/stat-config-presets.js': '4',
    'js/team-stat-config-migration.js': '4', 'js/track-finish.js': '9',
    'js/db.js': '4433238', 'js/auth.js': '4433242', 'js/utils.js': '443413',
    'js/firebase.js': '4433199', 'js/firebase-images.js': '18',
    'js/rsvp-summary.js': '2', 'js/game-day-rsvp-breakdown.js': '3',
    'js/admin.js': '443384', 'js/badge-controller.js': '9',
    'js/certificates/studio.js': '443407', 'js/live-game.js': '443406',
    'js/live-game-overlay.js': '112', 'js/live-tracker.js': '443363',
    'js/team-fees-admin.js': '443403', 'js/team-media.js': '44566',
    'js/track-basketball.js': '443359', 'js/tracking-items-admin.js': '443401',
    'js/team-staff-permissions.js': '443386', 'js/team-admin-banner.js': '443388',
    'js/global-search.js': '443394', 'js/live-game-state.js': '85',
    'js/global-search-visibility.js': '44336', 'js/team-visibility.js': '2'
});

export const current = Object.freeze({
    'js/tracker-arrival.js': '11', 'js/tracker-launch.js': '11', 'js/tracker-launch-web.js': '11',
    'js/help-workflow-chrome.js': '14',
    'js/db.js': '4433251', 'js/auth.js': '4433255', 'js/utils.js': '443426',
    'js/admin.js': '443397', 'js/badge-controller.js': '22', 'js/certificates/studio.js': '443420',
    'js/live-game.js': '443421', 'js/live-game-overlay.js': '127', 'js/live-tracker.js': '443378',
    'js/team-fees-admin.js': '443416', 'js/team-media.js': '44579', 'js/track-basketball.js': '443372',
    'js/tracking-items-admin.js': '443414', 'js/team-staff-permissions.js': '443399', 'js/team-admin-banner.js': '443401',
    'js/global-search.js': '443407', 'js/live-game-state.js': '98', 'js/track-finish.js': '15',
    'js/stat-leaderboards.js': '10', 'js/stat-config-presets.js': '10', 'js/team-stat-config-migration.js': '10',
    'js/firebase.js': '4433200', 'js/firebase-images.js': '18',
    'js/rsvp-summary.js': '2', 'js/game-day-rsvp-breakdown.js': '3',
    'js/global-search-visibility.js': '44336', 'js/team-visibility.js': '2'
});

export function releaseVersion(path, versions = current) {
    if (!Object.hasOwn(minimum, path)) throw Error(`Unknown browser module: ${path}`);
    for (const [target, floor] of Object.entries(minimum)) {
        const key = versions[target];
        if (!Object.hasOwn(versions, target) || typeof key !== 'string' || !/^[1-9]\d*$/.test(key)
            || !Number.isSafeInteger(Number(key)) || Number(key) < Number(floor)) {
            throw Error(`${target}: expected release >= ${floor}, got ${key}`);
        }
    }
    for (const target of Object.keys(versions)) {
        if (!Object.hasOwn(minimum, target)) throw Error(`Unknown release expectation: ${target}`);
    }
    return versions[path];
}

export function browserSpecifier(path, prefix = '', versions = current) {
    return `${prefix}${path}?v=${releaseVersion(path, versions)}`;
}
