import { expect, test } from '@playwright/test';

const AUTH_STUB = `
export function checkAuth(callback) {
  callback(null);
}
`;

const DB_STUB = `
const pages = {
  browse: [
    { id: 'alpha', name: 'Alpha Soccer', sport: 'Soccer', description: 'Open play', isPublic: true, city: 'Denver', state: 'CO' }
  ],
  browseNext: [
    { id: 'current', name: 'Kansas City Current', sport: 'Soccer', description: 'Midwest club', isPublic: true, city: 'Kansas City', state: 'MO' }
  ],
  kansas: [
    { id: 'current', name: 'Kansas City Current', sport: 'Soccer', description: 'Midwest club', isPublic: true, zip: '64102', city: 'Kansas City', state: 'MO' }
  ],
  kansasNext: [
    { id: 'kc-wave', name: 'KC Wave', sport: 'Soccer', description: 'Second search page', isPublic: true, city: 'Kansas City', state: 'KS' }
  ]
};

window.__teamSearchCalls = [];
window.__runtimeZipFallbackCalls = 0;
window.__teamFailures = { browse: true, search: true };

export async function discoverPublicTeams(options = {}) {
  window.__teamSearchCalls.push(options);
  const filter = String(options.searchText || '').trim().toLowerCase();
  if (!filter) {
    if (options.cursor === 'page-2') {
      if (window.__teamFailures.browse) {
        window.__teamFailures.browse = false;
        throw new Error('browse pagination failed');
      }
      return { teams: pages.browseNext, nextCursor: null };
    }
    return { teams: pages.browse, nextCursor: 'page-2' };
  }
  if (filter === 'harbor') {
    if (!options.cursor) return { teams: [], nextCursor: 'harbor-2' };
    if (options.cursor === 'harbor-2') {
      return { teams: [{ id: 'hidden', isPublic: false }], nextCursor: 'harbor-3' };
    }
    return { teams: [], nextCursor: null };
  }
  if (filter.includes('kansas')) {
    if (options.cursor === 'search-page-2') {
      if (window.__teamFailures.search) {
        window.__teamFailures.search = false;
        throw new Error('filtered pagination failed');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { teams: pages.kansasNext, nextCursor: null };
    }
    return { teams: pages.kansas, nextCursor: 'search-page-2' };
  }
  return { teams: [], nextCursor: null };
}

export async function getTeams() {
  throw new Error('teams.html should use discoverPublicTeams instead of getTeams');
}
`;

const UTILS_STUB = `
export function renderHeader(container) {
  container.innerHTML = '<header>ALL PLAYS</header>';
}

export function renderFooter(container) {
  container.innerHTML = '<footer></footer>';
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[char]));
}

export function getSafeImageUrl(value) {
  return value || '';
}

export async function resolveZip() {
  window.__runtimeZipFallbackCalls += 1;
  return null;
}
`;

test('browse teams location search paginates filtered results and clear restores browse page', async ({ page, baseURL }) => {
    await page.route('**/js/auth.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: AUTH_STUB }));
    await page.route('**/js/db.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: DB_STUB }));
    await page.route('**/js/telemetry.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
    await page.route('**/js/utils.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: UTILS_STUB }));

    await page.goto(`${baseURL}/teams.html`, { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Alpha Soccer')).toBeVisible();
    await expect(page.getByText('Kansas City Current')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__teamSearchCalls)).toEqual([{ cursor: null, pageSize: 24 }]);

    await page.getByRole('button', { name: 'Load more teams' }).click();
    await expect(page.getByText('Alpha Soccer')).toBeVisible();
    await expect(page.getByText('Could not load more teams. Try again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry loading teams' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load more teams' })).toBeVisible();
    await page.getByRole('button', { name: 'Retry loading teams' }).click();
    await expect(page.getByText('Kansas City Current')).toBeVisible();
    await expect(page.getByText('Alpha Soccer')).toBeVisible();
    await expect(page.getByText('Could not load more teams. Try again.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry loading teams' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__teamSearchCalls.at(-1))).toEqual({ cursor: 'page-2', pageSize: 24 });

    await page.locator('#location-search-input').fill('Kansas');
    await page.locator('#search-button').click();

    await expect(page.getByText('Kansas City Current')).toBeVisible();
    await expect(page.getByText('Alpha Soccer')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__teamSearchCalls.at(-1))).toEqual({ searchText: 'Kansas', cursor: null, pageSize: 24 });
    await expect(page.getByRole('button', { name: 'Load more teams' })).toBeVisible();

    await page.locator('#location-search-input').fill('Chicago');
    await page.getByRole('button', { name: 'Load more teams' }).click();

    await expect(page.getByText('Kansas City Current')).toBeVisible();
    await expect(page.getByText('Could not load more teams. Try again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry loading teams' })).toBeVisible();
    await page.getByRole('button', { name: 'Retry loading teams' }).evaluate((button) => {
      button.click();
      document.querySelector('#load-more-public-teams button').click();
    });
    await expect(page.getByText('KC Wave')).toBeVisible();
    await expect(page.getByText('Kansas City Current')).toHaveCount(1);
    await expect(page.getByText('KC Wave')).toHaveCount(1);
    await expect(page.getByText('Could not load more teams. Try again.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry loading teams' })).toHaveCount(0);
    await expect(page.getByText('Alpha Soccer')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__teamSearchCalls.filter((call) => call.cursor === 'search-page-2').length)).toBe(2);
    await expect.poll(() => page.evaluate(() => window.__teamSearchCalls.at(-1))).toEqual({ searchText: 'Kansas', cursor: 'search-page-2', pageSize: 24 });
    await expect.poll(() => page.evaluate(() => window.__runtimeZipFallbackCalls)).toBe(0);
    expect(new URL(page.url()).pathname).toMatch(/\/teams\.html$/);

    await page.locator('#clear-search-button').click();

    await expect(page.getByText('Alpha Soccer')).toBeVisible();
    await expect(page.getByText('Kansas City Current')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__teamSearchCalls.at(-1))).toEqual({ cursor: null, pageSize: 24 });
});

test('legacy search progresses through empty and client-filtered pages before showing no results', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/js/auth.js?v=*', (route) => route.fulfill({ contentType: 'application/javascript', body: AUTH_STUB }));
    await page.route('**/js/db.js?v=*', (route) => route.fulfill({ contentType: 'application/javascript', body: DB_STUB }));
    await page.route('**/js/telemetry.js?v=*', (route) => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await page.route('**/js/utils.js?v=*', (route) => route.fulfill({ contentType: 'application/javascript', body: UTILS_STUB }));
    await page.goto(`${baseURL}/teams.html`, { waitUntil: 'domcontentloaded' });

    await page.locator('#location-search-input').fill('Harbor');
    await page.locator('#search-button').click();
    const more = page.getByRole('button', { name: 'Load more teams' });
    for (const cursor of ['harbor-2', 'harbor-3']) {
        await expect(page.getByRole('status')).toHaveText('No matches on this page. Keep looking.');
        await expect(page.getByText('No public teams found', { exact: false })).toHaveCount(0);
        await more.press('Enter');
        await expect.poll(() => page.evaluate(() => window.__teamSearchCalls.at(-1).cursor)).toBe(cursor);
    }
    await expect(page.getByText('No public teams found for "Harbor".')).toBeVisible();
    await expect(more).toHaveCount(0);
});

test('browse teams renders cards immediately while ZIP lookups resolve in background and preserves focus', async ({ page, baseURL }) => {
    const NONBLOCKING_DB_STUB = `
      const pages = {
        browse1: [
          { id: 'stored-denver', name: 'Denver United', sport: 'Soccer', description: 'Stored location', isPublic: true, city: 'Denver', state: 'CO' },
          { id: 'zip-kc', name: 'KC Strikers', sport: 'Soccer', description: 'Delayed ZIP team', isPublic: true, zip: '64102' },
          { id: 'zip-404', name: 'Mystery Squad', sport: 'Soccer', description: 'Missing ZIP team', isPublic: true, zip: '00000' }
        ],
        browse2: [
          { id: 'zip-kc', name: 'KC Strikers', sport: 'Soccer', description: 'Duplicate on page 2', isPublic: true, zip: '64102' },
          { id: 'zip-kc-2', name: 'KC Wave', sport: 'Soccer', description: 'Shares resolved ZIP', isPublic: true, zip: '64102' },
          { id: 'zip-late', name: 'Chicago Blaze', sport: 'Soccer', description: 'Pending ZIP before search switch', isPublic: true, zip: '60601' }
        ],
        denverSearch: [
          { id: 'stored-denver', name: 'Denver United', sport: 'Soccer', description: 'Stored location', isPublic: true, city: 'Denver', state: 'CO' }
        ]
      };

      export async function discoverPublicTeams(options = {}) {
        const filter = String(options.searchText || '').trim().toLowerCase();
        if (filter.includes('denver')) {
          return { teams: pages.denverSearch, nextCursor: null };
        }
        if (options.cursor === 'page-2') {
          return { teams: pages.browse2, nextCursor: null };
        }
        return { teams: pages.browse1, nextCursor: 'page-2' };
      }
    `;

    const CONTROLLED_ZIP_UTILS_STUB = `
      window.__zipCalls = [];
      window.__pendingZipResolvers = {};

      export function renderHeader(container) {
        container.innerHTML = '<header>ALL PLAYS</header>';
      }

      export function renderFooter(container) {
        container.innerHTML = '<footer></footer>';
      }

      export function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (char) => ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#039;'
        }[char]));
      }

      export function getSafeImageUrl(value) {
        return value || '';
      }

      export function resolveZip(zip) {
        window.__zipCalls.push(zip);
        if (zip === '00000') {
          return Promise.resolve(null);
        }
        return new Promise((resolve) => {
          window.__pendingZipResolvers[zip] = resolve;
        });
      }
    `;

    await page.route('**/js/auth.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: AUTH_STUB }));
    await page.route('**/js/db.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: NONBLOCKING_DB_STUB }));
    await page.route('**/js/telemetry.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
    await page.route('**/js/utils.js?v=*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: CONTROLLED_ZIP_UTILS_STUB }));

    await page.goto(`${baseURL}/teams.html`, { waitUntil: 'domcontentloaded' });

    // Cards render immediately BEFORE 64102 resolves.
    await expect(page.getByText('Denver United')).toBeVisible();
    await expect(page.getByText('KC Strikers')).toBeVisible();
    await expect(page.getByText('Mystery Squad')).toBeVisible();
    await expect(page.locator('section[data-location-group="Other"]')).toContainText('KC Strikers');
    await expect(page.locator('section[data-location-group="Other"]')).toContainText('Mystery Squad');
    await expect.poll(() => page.evaluate(() => window.__zipCalls)).toEqual(['64102', '00000']);

    // Focus Load More button while 64102 is still pending, then resolve 64102 in background.
    const loadMoreBtn = page.getByRole('button', { name: 'Load more teams' });
    await loadMoreBtn.focus();
    await expect(loadMoreBtn).toBeFocused();

    await page.evaluate(() => {
      window.__pendingZipResolvers['64102']('Kansas City, MO');
    });

    await expect(page.locator('section[data-location-group="Kansas City, MO"]')).toContainText('KC Strikers');
    await expect(page.locator('section[data-location-group="Kansas City, MO"] a')).toHaveText('Kansas City, MO');
    await expect(page.locator('section[data-location-group="Other"]')).toContainText('Mystery Squad');
    await expect(page.locator('section[data-location-group="Other"]')).not.toContainText('KC Strikers');
    // Keyboard focus stays on Load More button across the background DOM update.
    await expect(loadMoreBtn).toBeFocused();

    // Click Load More: no duplicate KC Strikers, no re-fetch of 64102 or 00000, and 60601 starts pending.
    await loadMoreBtn.click();
    await expect(page.getByText('KC Wave')).toBeVisible();
    await expect(page.getByText('Chicago Blaze')).toBeVisible();
    await expect(page.locator('.team-card[data-team-id="zip-kc"]')).toHaveCount(1);
    await expect(page.locator('section[data-location-group="Kansas City, MO"] .team-card')).toHaveCount(2);
    await expect.poll(() => page.evaluate(() => window.__zipCalls)).toEqual(['64102', '00000', '60601']);

    // Switch to a new search BEFORE 60601 resolves; late 60601 resolution must not overwrite Denver search.
    await page.locator('#location-search-input').fill('Denver');
    await page.locator('#search-button').click();
    await expect(page.getByText('Denver United')).toBeVisible();
    await expect(page.getByText('Chicago Blaze')).toHaveCount(0);

    await page.evaluate(() => {
      window.__pendingZipResolvers['60601']('Chicago, IL');
    });

    await expect(page.locator('.team-card')).toHaveCount(1);
    await expect(page.locator('section[data-location-group="Chicago, IL"]')).toHaveCount(0);
    await expect(page.getByText('Denver United')).toBeVisible();
});
