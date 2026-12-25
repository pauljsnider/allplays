// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  createBrowseGenerationGuard,
  createZipLocationResolver,
  getResolvedTeamLocationLabel,
  getStoredTeamLocationLabel,
  groupTeamsByLocation,
  mergePublicTeams,
  normalizeZipKey,
  reconcileTeamSections
} from '../../js/teams-browse-locations.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildTestCardMarkup(team, zipToLocation) {
  const location = getResolvedTeamLocationLabel(team, zipToLocation);
  return `
    <div class="team-card" tabindex="0" data-team-id="${team.id}">
      <div class="p-6">
        <h3>${team.name}</h3>
        ${location
          ? `<div class="flex items-center text-xs text-gray-500" data-team-location>
               <a target="_blank" rel="noopener noreferrer" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}">${location}</a>
             </div>`
          : ''}
      </div>
    </div>
  `;
}

function mountBrowseContainer() {
  document.body.innerHTML = `
    <input id="location-search-input" type="text" />
    <div id="teams-list">
      <div class="loading-spinner">Loading teams...</div>
    </div>
  `;
  return {
    input: document.getElementById('location-search-input'),
    container: document.getElementById('teams-list')
  };
}

describe('teams browse non-blocking ZIP location helpers', () => {
  it('renders cards immediately with stored locations and fallback before pending ZIP lookups settle', () => {
    const { container } = mountBrowseContainer();
    const pendingZip = createDeferred();
    const resolveZipFn = vi.fn(() => pendingZip.promise);
    const resolver = createZipLocationResolver(resolveZipFn);

    const teams = [
      { id: 't-denver', name: 'Denver United', city: 'Denver', state: 'CO' },
      { id: 't-location', name: 'Austin FC Youth', location: 'Austin, TX' },
      { id: 't-kc', name: 'KC Strikers', zip: '64102' }
    ];

    reconcileTeamSections(container, {
      teams,
      zipToLocation: resolver.getResolvedMap(),
      renderCardMarkup: (team) => buildTestCardMarkup(team, resolver.getResolvedMap())
    });

    // Spinner is replaced immediately and all 3 cards render while ZIP lookup is still pending.
    expect(container.querySelector('.loading-spinner')).toBeNull();
    expect(container.querySelectorAll('.team-card')).toHaveLength(3);

    const sections = Array.from(container.querySelectorAll('section[data-location-group]'));
    expect(sections.map((section) => section.dataset.locationGroup)).toEqual([
      'Austin, TX',
      'Denver, CO',
      'Other'
    ]);
    expect(sections[2].querySelector('h2').textContent).toBe('Location Unavailable');
    expect(sections[2].querySelector('.team-card').dataset.teamId).toBe('t-kc');
    expect(sections[2].querySelector('[data-team-location]')).toBeNull();
    expect(resolveZipFn).not.toHaveBeenCalled();

    // Start background lookup without awaiting it; cards remain visible immediately.
    resolver.resolveForTeams(teams);
    expect(resolveZipFn).toHaveBeenCalledTimes(1);
    expect(resolveZipFn).toHaveBeenCalledWith('64102');
    expect(resolver.isInFlight('64102')).toBe(true);
  });

  it('updates card locations and sections in place as background ZIP lookups resolve, deduplicating in-flight and 404 misses', async () => {
    const { container } = mountBrowseContainer();
    const kcDeferred = createDeferred();
    const missDeferred = createDeferred();
    const errDeferred = createDeferred();

    const resolveZipFn = vi.fn((zip) => {
      if (zip === '64102') return kcDeferred.promise;
      if (zip === '00000') return missDeferred.promise;
      if (zip === '99999') return errDeferred.promise;
      return Promise.resolve(null);
    });
    const resolver = createZipLocationResolver(resolveZipFn);

    const teams = [
      { id: 't-kc-1', name: 'KC Alpha', zip: '64102' },
      { id: 't-kc-2', name: 'KC Beta', zip: ' 64102 ' },
      { id: 't-miss', name: 'Unknown 404 Club', zip: '00000' },
      { id: 't-err', name: 'Offline Club', zip: '99999' }
    ];

    const onCardCreated = vi.fn();
    reconcileTeamSections(container, {
      teams,
      zipToLocation: resolver.getResolvedMap(),
      renderCardMarkup: (team) => buildTestCardMarkup(team, resolver.getResolvedMap()),
      onCardCreated
    });

    const initialKcCardEl = container.querySelector('.team-card[data-team-id="t-kc-1"]');
    expect(onCardCreated).toHaveBeenCalledTimes(4);

    let updateCalls = 0;
    const promises = resolver.resolveForTeams(teams, {
      onZipResolved: ({ label }) => {
        if (!label) return;
        updateCalls += 1;
        reconcileTeamSections(container, {
          teams,
          zipToLocation: resolver.getResolvedMap(),
          reuseExistingCards: true,
          renderCardMarkup: (team) => buildTestCardMarkup(team, resolver.getResolvedMap()),
          onCardCreated
        });
      }
    });

    // Duplicate ZIP '64102' / ' 64102 ' triggers only a single fetch.
    expect(resolveZipFn).toHaveBeenCalledTimes(3);
    expect(resolveZipFn.mock.calls.map(([zip]) => zip)).toEqual(['64102', '00000', '99999']);

    // Resolve 404 miss and network rejection first: no re-render, cached as null.
    missDeferred.resolve(null);
    errDeferred.reject(new Error('network timeout'));
    await Promise.all([promises[1], promises[2]]);

    expect(updateCalls).toBe(0);
    expect(resolver.hasResolved('00000')).toBe(true);
    expect(resolver.getCached('00000')).toBeNull();
    expect(resolver.hasResolved('99999')).toBe(true);
    expect(resolver.getCached('99999')).toBeNull();

    // Now resolve 64102: both KC cards move to Kansas City, MO in place without recreating DOM nodes.
    kcDeferred.resolve('Kansas City, MO');
    await promises[0];

    expect(updateCalls).toBe(1);
    expect(onCardCreated).toHaveBeenCalledTimes(4);
    const sections = Array.from(container.querySelectorAll('section[data-location-group]'));
    expect(sections.map((section) => section.dataset.locationGroup)).toEqual([
      'Kansas City, MO',
      'Other'
    ]);
    expect(sections[0].querySelector('[data-location-count]').textContent).toBe('2 teams');
    expect(sections[1].querySelector('[data-location-count]').textContent).toBe('2 teams');

    const movedKcCardEl = sections[0].querySelector('.team-card[data-team-id="t-kc-1"]');
    expect(movedKcCardEl).toBe(initialKcCardEl);
    const locationLink = movedKcCardEl.querySelector('[data-team-location] a');
    expect(locationLink.textContent).toBe('Kansas City, MO');
    expect(locationLink.getAttribute('href')).toBe('https://www.google.com/maps/search/?api=1&query=Kansas%20City%2C%20MO');

    // Subsequent calls never re-fetch resolved hits OR cached 404/error misses.
    expect(resolver.collectPendingZips(teams)).toEqual([]);
    await Promise.all(resolver.resolveForTeams(teams));
    expect(resolveZipFn).toHaveBeenCalledTimes(3);
  });

  it('ignores stale/late ZIP responses from an earlier search while keeping the resolved cache warm', async () => {
    const { container } = mountBrowseContainer();
    const guard = createBrowseGenerationGuard();
    const slowOldZip = createDeferred();
    const resolveZipFn = vi.fn(() => slowOldZip.promise);
    const resolver = createZipLocationResolver(resolveZipFn);

    // Search 1 (generation 1) renders a ZIP-only team and schedules background resolution.
    const gen1 = guard.next();
    let renderedTeams = [{ id: 't-old', name: 'Old Search Team', zip: '64102' }];
    reconcileTeamSections(container, {
      teams: renderedTeams,
      zipToLocation: resolver.getResolvedMap(),
      renderCardMarkup: (team) => buildTestCardMarkup(team, resolver.getResolvedMap())
    });

    const staleCallback = vi.fn();
    const gen1Promises = resolver.resolveForTeams(renderedTeams, {
      isCurrent: () => guard.isCurrent(gen1),
      onZipResolved: (payload) => {
        staleCallback(payload);
        reconcileTeamSections(container, {
          teams: renderedTeams,
          zipToLocation: resolver.getResolvedMap(),
          renderCardMarkup: (team) => buildTestCardMarkup(team, resolver.getResolvedMap())
        });
      }
    });

    // User immediately runs Search 2 (generation 2) with empty results before old ZIP resolves.
    guard.next();
    renderedTeams = [];
    container.innerHTML = '<div id="empty-state">No public teams found for "Atlantis".</div>';

    // Late ZIP resolution from Search 1 arrives after Search 2 replaced the view.
    slowOldZip.resolve('Kansas City, MO');
    await Promise.all(gen1Promises);

    expect(staleCallback).not.toHaveBeenCalled();
    expect(container.querySelector('#empty-state')).not.toBeNull();
    expect(container.querySelectorAll('.team-card')).toHaveLength(0);
    // Session cache still kept the geographic lookup result for future searches.
    expect(resolver.getCached('64102')).toBe('Kansas City, MO');
  });

  it('deduplicates teams across Load More pages and reuses in-flight ZIP lookups without refetching', async () => {
    const { container } = mountBrowseContainer();
    const guard = createBrowseGenerationGuard();
    const kcDeferred = createDeferred();
    const chicagoDeferred = createDeferred();

    const resolveZipFn = vi.fn((zip) => {
      if (zip === '64102') return kcDeferred.promise;
      if (zip === '60601') return chicagoDeferred.promise;
      return Promise.resolve(null);
    });
    const resolver = createZipLocationResolver(resolveZipFn);

    // Page 1 arrives with a ZIP-only team (64102).
    const gen1 = guard.next();
    let renderedTeams = mergePublicTeams([], [
      { id: 't-1', name: 'KC Wave', zip: '64102' },
      { id: 't-2', name: 'Denver Rush', city: 'Denver', state: 'CO' }
    ], { append: false });

    const render = () => {
      reconcileTeamSections(container, {
        teams: renderedTeams,
        zipToLocation: resolver.getResolvedMap(),
        reuseExistingCards: true,
        renderCardMarkup: (team) => buildTestCardMarkup(team, resolver.getResolvedMap())
      });
    };

    render();
    const page1Promises = resolver.resolveForTeams(renderedTeams, {
      isCurrent: () => guard.isCurrent(gen1),
      onZipResolved: ({ label }) => {
        if (label) render();
      }
    });
    expect(resolveZipFn).toHaveBeenCalledTimes(1);

    // While 64102 is still in flight, user clicks Load More; page 2 includes duplicate t-1,
    // another 64102 team t-3, and a new 60601 team t-4.
    const gen2 = guard.next();
    renderedTeams = mergePublicTeams(renderedTeams, [
      { id: 't-1', name: 'KC Wave', zip: '64102' },
      { id: 't-3', name: 'KC Current Youth', zip: '64102' },
      { id: 't-4', name: 'Chicago Fire Youth', zip: '60601' }
    ], { append: true });

    expect(renderedTeams.map((team) => team.id)).toEqual(['t-1', 't-2', 't-3', 't-4']);
    render();
    expect(container.querySelectorAll('.team-card')).toHaveLength(4);

    const page2Promises = resolver.resolveForTeams(renderedTeams, {
      isCurrent: () => guard.isCurrent(gen2),
      onZipResolved: ({ label }) => {
        if (label) render();
      }
    });

    // 64102 was already in flight, so only 60601 triggers a new fetch (2 total calls, not 3).
    expect(resolveZipFn).toHaveBeenCalledTimes(2);
    expect(resolveZipFn.mock.calls.map(([zip]) => zip)).toEqual(['64102', '60601']);

    // Resolving 64102 updates BOTH page 1's t-1 and page 2's t-3 under gen2 without duplicating cards.
    kcDeferred.resolve('Kansas City, MO');
    chicagoDeferred.resolve('Chicago, IL');
    await Promise.all([...page1Promises, ...page2Promises]);

    expect(container.querySelectorAll('.team-card')).toHaveLength(4);
    const sections = Array.from(container.querySelectorAll('section[data-location-group]'));
    expect(sections.map((section) => section.dataset.locationGroup)).toEqual([
      'Chicago, IL',
      'Denver, CO',
      'Kansas City, MO'
    ]);
    expect(sections[2].querySelectorAll('.team-card')).toHaveLength(2);
  });

  it('preserves keyboard focus on search input, Load More button, pagination retry, and team cards during background updates', () => {
    const { input, container } = mountBrowseContainer();
    const zipToLocation = Object.create(null);
    const teams = [
      { id: 't-denver', name: 'Denver United', city: 'Denver', state: 'CO' },
      { id: 't-kc', name: 'KC Strikers', zip: '64102' },
      { id: 't-austin', name: 'Austin Club', zip: '78701' }
    ];

    const render = () => {
      reconcileTeamSections(container, {
        teams,
        zipToLocation,
        reuseExistingCards: true,
        renderCardMarkup: (team) => buildTestCardMarkup(team, zipToLocation)
      });
    };

    render();

    // Append Load More and Pagination Error utility controls inside #teams-list.
    const retryWrapper = document.createElement('div');
    retryWrapper.id = 'teams-pagination-error';
    retryWrapper.innerHTML = '<button type="button">Retry loading teams</button>';
    container.appendChild(retryWrapper);

    const loadMoreWrapper = document.createElement('div');
    loadMoreWrapper.id = 'load-more-public-teams';
    loadMoreWrapper.innerHTML = '<button type="button">Load more teams</button>';
    container.appendChild(loadMoreWrapper);

    const loadMoreButton = loadMoreWrapper.querySelector('button');
    const retryButton = retryWrapper.querySelector('button');

    // 1. Focus in search input remains untouched.
    input.focus();
    zipToLocation['64102'] = 'Kansas City, MO';
    render();
    expect(document.activeElement).toBe(input);

    // 2. Focus on Load More button stays on the exact same button element.
    loadMoreButton.focus();
    zipToLocation['78701'] = 'Austin, TX';
    render();
    expect(document.activeElement).toBe(loadMoreButton);
    expect(container.querySelector('#load-more-public-teams button')).toBe(loadMoreButton);
    expect(container.querySelector('#teams-pagination-error button')).toBe(retryButton);

    // 3. Focus on a location link inside Denver card stays intact when a new section inserts before/after it.
    const denverLink = container.querySelector('.team-card[data-team-id="t-denver"] [data-team-location] a');
    denverLink.focus();
    teams.push({ id: 't-boise', name: 'Boise Crew', zip: '83702' });
    zipToLocation['83702'] = 'Boise, ID';
    render();
    expect(document.activeElement).toBe(denverLink);

    // 4. Focus on a card that ITSELF moves from Other into a newly resolved section is preserved.
    teams.push({ id: 't-miami', name: 'Miami Heat Youth', zip: '33101' });
    render();
    const miamiCard = container.querySelector('.team-card[data-team-id="t-miami"]');
    miamiCard.focus();
    expect(document.activeElement).toBe(miamiCard);

    zipToLocation['33101'] = 'Miami, FL';
    render();
    expect(document.activeElement).toBe(miamiCard);
    expect(miamiCard.closest('section[data-location-group]').dataset.locationGroup).toBe('Miami, FL');
  });

  it('normalizes location helpers safely and keeps teams.html non-blocking on ZIP resolution', () => {
    expect(normalizeZipKey(' 64102 ')).toBe('64102');
    expect(getStoredTeamLocationLabel({ city: 'Denver', state: 'CO' })).toBe('Denver, CO');
    expect(getStoredTeamLocationLabel({ location: 'Seattle, WA' })).toBe('Seattle, WA');
    expect(getResolvedTeamLocationLabel({ zip: 'toString' }, {})).toBe('');

    const { locationKeys, grouped } = groupTeamsByLocation([
      { id: '1', name: 'Zulu', city: 'Denver', state: 'CO' },
      { id: '2', name: 'Alpha', city: 'Denver', state: 'CO' },
      { id: '3', name: 'Mystery', zip: '00000' }
    ]);
    expect(locationKeys).toEqual(['Denver, CO', 'Other']);
    expect(grouped['Denver, CO'].map((team) => team.name)).toEqual(['Alpha', 'Zulu']);

    const teamsHtml = readFileSync(path.resolve(process.cwd(), 'teams.html'), 'utf8');
    expect(teamsHtml).not.toContain('await Promise.all(uniqueZips.map');
    expect(teamsHtml).toContain("from './js/teams-browse-locations.js?v=1'");
    expect(teamsHtml).toContain('scheduleBackgroundZipResolution(container, activeRenderGeneration);');
    expect(teamsHtml).toContain('reconcileTeamSections(container');
  });
});
