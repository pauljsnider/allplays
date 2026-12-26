import { expect, test } from '@playwright/test';

test.skip(process.env.SMOKE_SUITE === 'production', 'Requires the local Vite module fixture');

const ownerId = 'fixture-owner';
const teamId = 'private-fixture';
const teamLabel = 'Private Fixture A';
const prefix = 'projects/demo-allplays/databases/(default)/documents/';
const resource = (path, fields) => ({ name: prefix + path, fields });

async function installFixture(page, origin, mode) {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname)) throw new Error('Private team fixture requires a local app');
    const actorId = mode.listedAdmin ? 'fixture-listed' : ownerId;
    const email = mode.listedAdmin ? ['fixture-listed', 'example.invalid'].join('@') : null;
    await page.addInitScript(() => {
        window.__ALLPLAYS_CONFIG__ = {
            firebase: { apiKey: 'demo-key', authDomain: 'demo-allplays.firebaseapp.com', projectId: 'demo-allplays', messagingSenderId: '123456789', appId: '1:123456789:web:fixture' },
            appCheck: { enabled: false },
            performanceMonitoringEnabled: false
        };
    });
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        // All non-local traffic is denied except requests answered by this fixture.
        if (url.origin !== origin) {
            const path = url.pathname.split('/documents/')[1];
            if (url.hostname !== 'firestore.googleapis.com' || !path) return route.abort();
            if (path === `users/${actorId}`) return route.fulfill({ json: resource(path, {}) });
            if (path === `teams/${teamId}`) {
                await mode.gate;
                return route.fulfill({ json: resource(path, {
                    ownerId: { stringValue: ownerId }, name: { stringValue: teamLabel }, isPublic: { booleanValue: false },
                    ...(email && { adminEmails: { arrayValue: { values: [{ stringValue: email }] } } })
                }) });
            }
            if (path !== `teams/${teamId}/players`) return route.abort();
            if (mode.offline) return route.abort();
            return route.fulfill({ json: mode.empty ? {} : { documents: [
                resource(path + '/fixture-row', { name: { stringValue: mode.row }, active: { booleanValue: true } })
            ] } });
        }
        if (url.pathname === '/src/lib/authService.ts') {
            const original = await route.fetch();
            const body = (await original.text()).replace('export const firebaseAuth = auth;', 'export const firebaseAuth = { app: auth.app, currentUser: null };');
            return route.fulfill({ response: original, body });
        }
        if (url.pathname === '/src/lib/useAuth.ts') {
            const original = await route.fetch();
            const reactModule = (await original.text()).match(/"[^"]+\/react\.js\?v=[^"]+"/)?.[0];
            if (!reactModule) throw new Error('Missing local Vite React module');
            return route.fulfill({ contentType: 'application/javascript', body: `
                import React from ${reactModule};
                import { firebaseAuth } from '/src/lib/authService.ts';
                const owner = { uid: '${actorId}', email: ${JSON.stringify(email)}, emailVerified: ${Boolean(email)}, roles: ['coach'], getIdToken: async () => 'local-fixture' };
                firebaseAuth.currentUser = owner;
                export function useAuth() {
                    const [user, setUser] = React.useState(owner);
                    window.switchFixtureAccount = (uid) => {
                        firebaseAuth.currentUser = uid ? { ...owner, uid, email: null, emailVerified: false } : null;
                        setUser(firebaseAuth.currentUser);
                    };
                    return { user, loading: false, roles: user?.roles || [], isCoach: !!user,
                        refresh: async () => {}, signOut: async () => window.switchFixtureAccount(null) };
                }
            ` });
        }
        const overrides = url.pathname.endsWith('/js/db.js') ? {
            getTeam: 'return null;',
            getPlayers: "throw Object.assign(new Error('fixture roster denied'), { code: 'permission-denied' });",
            getPlayersWithPrivateRosterContacts: 'return arguments[1].players;',
            getGames: 'return [];',
            getConfigs: 'return [];'
        } : url.pathname === '/src/lib/profileService.ts' ? { loadProfileDocument: 'return {};' } : null;
        if (!overrides) return route.continue();
        const original = await route.fetch();
        let body = await original.text();
        for (const [name, value] of Object.entries(overrides)) {
            const entry = new RegExp(`(async function ${name}\\([^\\n]*?\\)\\s*\\{)`);
            if (!entry.test(body)) throw new Error(`Missing local fixture entry: ${name}`);
            body = body.replace(entry, `$1 ${value}`);
        }
        return route.fulfill({ response: original, body });
    });
}

for (const [width, height] of [[390, 844], [1280, 800]]) {
    test(`recovers a private direct link at ${width}px and never renders it for the next account`, async ({ page, baseURL }) => {
        const url = new URL(process.env.SMOKE_APP_BASE_URL || baseURL);
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const mode = { gate, listedAdmin: width > 400, row: 'Fixture roster player with a long label' };
        await installFixture(page, url.origin, mode);
        await page.setViewportSize({ width, height });
        await page.goto(new URL('/#/teams/' + teamId, url).href);
        await expect(page.getByRole('status', { name: 'Loading team', exact: true })).toBeVisible();
        release();
        await expect(page.getByRole('heading', { name: teamLabel })).toBeVisible();
        const roster = page.getByRole('button', { name: 'Roster', exact: true });
        if (width > 400) {
            await roster.focus();
            await page.keyboard.press('Enter');
        } else await roster.click();
        await expect(page.getByText(mode.row, { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add player', exact: true })).toBeVisible();
        await page.evaluate(() => window.switchFixtureAccount('fixture-other-coach'));
        await expect(page.getByText(mode.row, { exact: true })).toHaveCount(0);
        await expect(page.getByText('Team unavailable', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add player', exact: true })).toHaveCount(0);

        await page.evaluate(() => window.switchFixtureAccount(null));
        await expect(page.getByRole('heading', { name: teamLabel })).toHaveCount(0);
    });
}

test('retries an unavailable private roster and renders a verified empty roster', async ({ page, baseURL }) => {
    const url = new URL(process.env.SMOKE_APP_BASE_URL || baseURL);
    const mode = { offline: true, empty: true };
    await installFixture(page, url.origin, mode);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(new URL('/#/teams/' + teamId + '?tab=roster', url).href);
    await expect(page.getByText('Team unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to teams' })).toBeVisible();
    mode.offline = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('heading', { name: teamLabel })).toBeVisible();
    await expect(page.getByText(/no (active )?players/i).first()).toBeVisible();
});
