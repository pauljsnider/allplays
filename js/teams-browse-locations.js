const LOCATION_GROUP_FALLBACK = 'Other';
const LOCATION_GROUP_FALLBACK_HEADING = 'Location Unavailable';
const SVG_NS = 'http://www.w3.org/2000/svg';
const PRESERVED_UTILITY_IDS = new Set([
  'teams-pagination-error',
  'load-more-public-teams'
]);

export function normalizeZipKey(zip) {
  return String(zip ?? '').trim();
}

export function getStoredTeamLocationLabel(team) {
  const city = String(team?.city || '').trim();
  const state = String(team?.state || '').trim();
  if (city && state) return `${city}, ${state}`;
  const location = String(team?.location || '').trim();
  return city || state || location || '';
}

export function getResolvedTeamLocationLabel(team, zipToLocation = {}) {
  const stored = getStoredTeamLocationLabel(team);
  if (stored) return stored;
  const zip = normalizeZipKey(team?.zip);
  if (!zip || !zipToLocation) return '';
  if (zipToLocation instanceof Map) {
    return zipToLocation.get(zip) || '';
  }
  return Object.prototype.hasOwnProperty.call(zipToLocation, zip)
    ? (zipToLocation[zip] || '')
    : '';
}

export function mergePublicTeams(existingTeams = [], incomingTeams = [], { append = false } = {}) {
  const source = append
    ? [...(Array.isArray(existingTeams) ? existingTeams : []), ...(Array.isArray(incomingTeams) ? incomingTeams : [])]
    : (Array.isArray(incomingTeams) ? incomingTeams : []);
  const seenIds = new Set();
  const merged = [];

  for (const team of source) {
    if (!team || typeof team !== 'object') continue;
    const id = team.id != null && String(team.id).trim() !== '' ? String(team.id) : null;
    if (id !== null) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    merged.push(team);
  }

  return merged;
}

export function groupTeamsByLocation(teams = [], zipToLocation = {}) {
  const grouped = Object.create(null);

  for (const team of Array.isArray(teams) ? teams : []) {
    const loc = getResolvedTeamLocationLabel(team, zipToLocation) || LOCATION_GROUP_FALLBACK;
    if (!grouped[loc]) grouped[loc] = [];
    grouped[loc].push(team);
  }

  const locationKeys = Object.keys(grouped).sort((a, b) => {
    if (a === LOCATION_GROUP_FALLBACK) return 1;
    if (b === LOCATION_GROUP_FALLBACK) return -1;
    return a.localeCompare(b);
  });

  for (const loc of locationKeys) {
    grouped[loc].sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || '')));
  }

  return { grouped, locationKeys };
}

export function createBrowseGenerationGuard() {
  let activeGeneration = 0;
  return {
    next() {
      activeGeneration += 1;
      return activeGeneration;
    },
    current() {
      return activeGeneration;
    },
    isCurrent(generation) {
      return generation === activeGeneration;
    }
  };
}

export function createZipLocationResolver(resolveZipFn) {
  const resolved = new Map();
  const inFlight = new Map();
  const zipToLocation = Object.create(null);

  function resolve(zip) {
    const key = normalizeZipKey(zip);
    if (!key) return Promise.resolve(null);
    if (resolved.has(key)) return Promise.resolve(resolved.get(key));
    if (inFlight.has(key)) return inFlight.get(key);

    let rawResult;
    try {
      rawResult = resolveZipFn(key);
    } catch {
      rawResult = null;
    }

    const lookupPromise = Promise.resolve(rawResult)
      .then((value) => {
        const label = typeof value === 'string' ? value.trim() : '';
        return label || null;
      })
      .catch(() => null)
      .then((normalizedLabel) => {
        resolved.set(key, normalizedLabel);
        zipToLocation[key] = normalizedLabel;
        return normalizedLabel;
      })
      .finally(() => {
        inFlight.delete(key);
      });

    inFlight.set(key, lookupPromise);
    return lookupPromise;
  }

  function collectPendingZips(teams = []) {
    const uniquePending = [];
    const seen = new Set();

    for (const team of Array.isArray(teams) ? teams : []) {
      if (getStoredTeamLocationLabel(team)) continue;
      const key = normalizeZipKey(team?.zip);
      if (!key || seen.has(key) || resolved.has(key)) continue;
      seen.add(key);
      uniquePending.push(key);
    }

    return uniquePending;
  }

  function resolveForTeams(teams = [], { isCurrent = () => true, onZipResolved = () => {} } = {}) {
    const pendingZips = collectPendingZips(teams);
    if (pendingZips.length === 0) return [];

    return pendingZips.map((zip) =>
      resolve(zip).then((label) => {
        if (!isCurrent()) return null;
        onZipResolved({ zip, label, zipToLocation });
        return label;
      })
    );
  }

  return {
    resolve,
    collectPendingZips,
    resolveForTeams,
    hasResolved(zip) {
      return resolved.has(normalizeZipKey(zip));
    },
    isInFlight(zip) {
      return inFlight.has(normalizeZipKey(zip));
    },
    getCached(zip) {
      return resolved.get(normalizeZipKey(zip));
    },
    getResolvedMap() {
      return zipToLocation;
    }
  };
}

export function captureContainerFocus(container, doc = container?.ownerDocument) {
  const activeElement = doc?.activeElement || null;
  if (!activeElement || !container || !container.contains(activeElement)) {
    return null;
  }

  const cardEl = typeof activeElement.closest === 'function'
    ? activeElement.closest('.team-card[data-team-id]')
    : null;

  return {
    element: activeElement,
    teamId: cardEl?.dataset?.teamId || null,
    isLocationLink: typeof activeElement.matches === 'function'
      ? activeElement.matches('[data-team-location] a')
      : false,
    isLoadMoreButton: typeof activeElement.closest === 'function'
      ? Boolean(activeElement.closest('#load-more-public-teams'))
      : false,
    isRetryButton: typeof activeElement.closest === 'function'
      ? Boolean(activeElement.closest('#teams-pagination-error'))
      : false
  };
}

export function restoreContainerFocus(container, focusState, doc = container?.ownerDocument) {
  if (!focusState || !container || !doc) return false;
  if (doc.activeElement === focusState.element && container.contains(focusState.element)) {
    return true;
  }

  let target = null;
  if (focusState.element?.isConnected && container.contains(focusState.element)) {
    target = focusState.element;
  } else if (focusState.isLoadMoreButton) {
    target = container.querySelector('#load-more-public-teams button');
  } else if (focusState.isRetryButton) {
    target = container.querySelector('#teams-pagination-error button');
  } else if (focusState.teamId) {
    const cards = container.querySelectorAll('.team-card[data-team-id]');
    const card = Array.from(cards).find((el) => el.dataset?.teamId === focusState.teamId);
    if (card) {
      target = focusState.isLocationLink
        ? (card.querySelector('[data-team-location] a') || card)
        : card;
    }
  }

  if (target && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
    return true;
  }

  return false;
}

function buildLocationRowElement(doc, location) {
  const row = doc.createElement('div');
  row.className = 'flex items-center text-xs text-gray-500';
  row.setAttribute('data-team-location', '');

  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'w-4 h-4 mr-1');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('viewBox', '0 0 24 24');

  const pathPin = doc.createElementNS(SVG_NS, 'path');
  pathPin.setAttribute('stroke-linecap', 'round');
  pathPin.setAttribute('stroke-linejoin', 'round');
  pathPin.setAttribute('stroke-width', '2');
  pathPin.setAttribute('d', 'M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z');

  const pathDot = doc.createElementNS(SVG_NS, 'path');
  pathDot.setAttribute('stroke-linecap', 'round');
  pathDot.setAttribute('stroke-linejoin', 'round');
  pathDot.setAttribute('stroke-width', '2');
  pathDot.setAttribute('d', 'M15 11a3 3 0 11-6 0 3 3 0 016 0z');

  svg.appendChild(pathPin);
  svg.appendChild(pathDot);

  const link = doc.createElement('a');
  link.className = 'hover:text-primary-600 transition';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
  link.textContent = location;

  row.appendChild(svg);
  row.appendChild(link);
  return row;
}

export function updateTeamCardLocationElement(cardEl, location, doc = cardEl?.ownerDocument) {
  if (!cardEl || !doc) return;
  const normalizedLocation = String(location || '').trim();
  const existingRow = cardEl.querySelector('[data-team-location]');

  if (!normalizedLocation) {
    existingRow?.remove();
    return;
  }

  const expectedHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(normalizedLocation)}`;
  if (existingRow) {
    const existingLink = existingRow.querySelector('a');
    if (existingLink) {
      if (existingLink.textContent !== normalizedLocation) {
        existingLink.textContent = normalizedLocation;
      }
      if (existingLink.getAttribute('href') !== expectedHref) {
        existingLink.setAttribute('href', expectedHref);
      }
      return;
    }
    existingRow.remove();
  }

  const cardBody = cardEl.firstElementChild || cardEl;
  cardBody.appendChild(buildLocationRowElement(doc, normalizedLocation));
}

function createLocationSectionElement(doc, loc, count) {
  const section = doc.createElement('section');
  section.className = 'space-y-4';
  section.dataset.locationGroup = loc;

  const headerRow = doc.createElement('div');
  headerRow.className = 'flex items-center justify-between px-2';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'flex items-center gap-3';

  const accentBar = doc.createElement('div');
  accentBar.className = 'h-1 w-12 bg-gradient-to-r from-primary-500 to-primary-700 rounded-full';

  const heading = doc.createElement('h2');
  heading.className = 'text-2xl md:text-3xl font-bold text-gray-900';
  heading.textContent = loc === LOCATION_GROUP_FALLBACK ? LOCATION_GROUP_FALLBACK_HEADING : loc;

  titleGroup.appendChild(accentBar);
  titleGroup.appendChild(heading);

  const countBadge = doc.createElement('span');
  countBadge.className = 'text-sm text-gray-500 bg-gray-100 px-3 py-1 rounded-full font-medium';
  countBadge.setAttribute('data-location-count', '');
  countBadge.textContent = `${count} team${count === 1 ? '' : 's'}`;

  headerRow.appendChild(titleGroup);
  headerRow.appendChild(countBadge);

  const grid = doc.createElement('div');
  grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6';
  grid.setAttribute('data-location-cards', '');

  section.appendChild(headerRow);
  section.appendChild(grid);
  return section;
}

function parseSingleElement(doc, markup) {
  const template = doc.createElement('template');
  template.innerHTML = String(markup || '').trim();
  return template.content.firstElementChild;
}

export function reconcileTeamSections(
  container,
  {
    teams = [],
    zipToLocation = {},
    renderCardMarkup,
    onCardCreated = () => {},
    reuseExistingCards = true,
    doc = container?.ownerDocument
  } = {}
) {
  if (!container || !doc) return { grouped: {}, locationKeys: [] };

  const focusState = captureContainerFocus(container, doc);
  const { grouped, locationKeys } = groupTeamsByLocation(teams, zipToLocation);
  const desiredLocationKeys = new Set(locationKeys);

  const existingSections = new Map();
  const existingCards = new Map();

  for (const child of Array.from(container.children)) {
    if (child.tagName === 'SECTION' && child.dataset?.locationGroup) {
      existingSections.set(child.dataset.locationGroup, child);
      continue;
    }
    if (!PRESERVED_UTILITY_IDS.has(child.id)) {
      child.remove();
    }
  }

  for (const cardEl of Array.from(container.querySelectorAll('.team-card[data-team-id]'))) {
    const id = cardEl.dataset?.teamId;
    if (id && !existingCards.has(id)) {
      existingCards.set(id, cardEl);
    }
  }

  const desiredCardElements = new Set();

  locationKeys.forEach((loc, sectionIndex) => {
    const teamsForLoc = grouped[loc];
    let sectionEl = existingSections.get(loc);
    if (!sectionEl) {
      sectionEl = createLocationSectionElement(doc, loc, teamsForLoc.length);
      existingSections.set(loc, sectionEl);
    } else {
      const countBadge = sectionEl.querySelector('[data-location-count]');
      const nextCountText = `${teamsForLoc.length} team${teamsForLoc.length === 1 ? '' : 's'}`;
      if (countBadge && countBadge.textContent !== nextCountText) {
        countBadge.textContent = nextCountText;
      }
    }

    const currentAtPosition = container.children[sectionIndex] || null;
    if (currentAtPosition !== sectionEl) {
      container.insertBefore(sectionEl, currentAtPosition);
    }

    const gridEl = sectionEl.querySelector('[data-location-cards]');
    if (!gridEl) return;

    teamsForLoc.forEach((team, cardIndex) => {
      const teamId = team?.id != null && String(team.id).trim() !== '' ? String(team.id) : null;
      let cardEl = reuseExistingCards && teamId ? existingCards.get(teamId) : null;
      const locationLabel = getResolvedTeamLocationLabel(team, zipToLocation);

      if (cardEl) {
        updateTeamCardLocationElement(cardEl, locationLabel, doc);
      } else {
        cardEl = parseSingleElement(doc, renderCardMarkup(team));
        if (!cardEl) return;
        onCardCreated(cardEl, team);
      }

      desiredCardElements.add(cardEl);
      const currentCardAtPosition = gridEl.children[cardIndex] || null;
      if (currentCardAtPosition !== cardEl) {
        gridEl.insertBefore(cardEl, currentCardAtPosition);
      }
    });
  });

  for (const cardEl of existingCards.values()) {
    if (!desiredCardElements.has(cardEl)) {
      cardEl.remove();
    }
  }

  for (const [loc, sectionEl] of existingSections.entries()) {
    if (!desiredLocationKeys.has(loc)) {
      sectionEl.remove();
    }
  }

  restoreContainerFocus(container, focusState, doc);
  return { grouped, locationKeys };
}
