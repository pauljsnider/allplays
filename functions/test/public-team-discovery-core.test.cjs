const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildDatastorePublicTeamPage,
  buildPublicTeamSearchStrategies,
  decodeCursor,
  decodeDatastoreCursor,
  decodeSearchCursor,
  matchesPublicTeamSearch,
  paginatePublicTeams,
  searchDatastorePublicTeamPage,
  scanDatastorePublicTeamPage
} = require('../public-team-discovery-core.cjs');

test('public team discovery matches public allowlisted location fields', () => {
  const team = { id: 'team-1', name: 'Falcons', city: 'Austin', state: 'TX', zip: '78701' };
  assert.equal(matchesPublicTeamSearch(team, 'austin tx'), true);
  assert.equal(matchesPublicTeamSearch(team, '787'), true);
  assert.equal(matchesPublicTeamSearch(team, 'owner@example.com'), false);
});

test('public team discovery returns stable opaque cursor pages', () => {
  const teams = [
    { id: 'team-3', name: 'Zebras', city: 'Austin' },
    { id: 'team-1', name: 'Falcons', city: 'Austin' },
    { id: 'team-2', name: 'Rockets', city: 'Austin' }
  ];
  const first = paginatePublicTeams(teams, { searchText: 'Austin', pageSize: 2 });
  assert.deepEqual(first.items.map((team) => team.id), ['team-1', 'team-2']);
  assert.equal(typeof first.nextCursor, 'string');
  assert.equal(decodeCursor(first.nextCursor, 'different search'), null);

  const second = paginatePublicTeams(teams, {
    searchText: 'Austin',
    pageSize: 2,
    cursor: first.nextCursor
  });
  assert.deepEqual(second.items.map((team) => team.id), ['team-3']);
  assert.equal(second.nextCursor, null);
});

function collectPublicTeamPages(teams, pageSize = 1) {
  const ids = [];
  let cursor = null;
  do {
    const page = paginatePublicTeams(teams, { pageSize, cursor });
    ids.push(...page.items.map((team) => team.id));
    cursor = page.nextCursor;
  } while (cursor);
  return ids;
}

test('public team discovery advances numeric names with the sorting comparator', () => {
  const teams = [
    { id: 'team-10', name: 'Team 10' },
    { id: 'team-2', name: 'Team 2' }
  ];

  assert.deepEqual(collectPublicTeamPages(teams), ['team-2', 'team-10']);
});

test('public team discovery advances case-equivalent names by id', () => {
  const teams = [
    { id: 'team-b', name: 'falcons' },
    { id: 'team-a', name: 'Falcons' }
  ];

  assert.deepEqual(collectPublicTeamPages(teams), ['team-a', 'team-b']);
});

test('public team discovery advances accent-equivalent names by id', () => {
  const teams = [
    { id: 'team-b', name: 'Aguilas' },
    { id: 'team-a', name: 'Águilas' }
  ];

  assert.deepEqual(collectPublicTeamPages(teams), ['team-a', 'team-b']);
});

test('public team discovery remains available beyond the per-request scan boundary', () => {
  const records = Array.from({ length: 201 }, (_, index) => ({
    id: `team-${String(index).padStart(4, '0')}`,
    item: { id: `team-${String(index).padStart(4, '0')}`, name: `Team ${index}` }
  }));
  const first = buildDatastorePublicTeamPage(records, {
    searchText: 'not-present',
    pageSize: 24,
    hasMore: true
  });

  assert.deepEqual(first.items, []);
  assert.equal(decodeDatastoreCursor(first.nextCursor, 'not-present').i, 'team-0199');

  const second = buildDatastorePublicTeamPage(records.slice(200), {
    searchText: '',
    pageSize: 24,
    hasMore: false
  });
  assert.deepEqual(second.items.map((team) => team.id), ['team-0200']);
  assert.equal(second.nextCursor, null);
});

test('browse resumes an existing v2 cursor and can finish on a filtered tail', async () => {
  const cursor = Buffer.from(JSON.stringify({ v: 2, s: '', i: 'a' })).toString('base64url');
  const load = async ({ afterId, limit }) => {
    const candidates = [{ id: 'b', item: { id: 'b' } }, { id: 'c', item: null }]
      .filter(({ id }) => id > afterId);
    return { records: candidates.slice(0, limit), hasMore: candidates.length > limit };
  };
  const first = await scanDatastorePublicTeamPage(load, { cursor, pageSize: 1 });
  assert.deepEqual(first.items.map(({ id }) => id), ['b']);
  assert.equal(decodeDatastoreCursor(first.nextCursor, '').i, 'b');
  const next = await scanDatastorePublicTeamPage(load, { cursor: first.nextCursor, pageSize: 1 });
  assert.deepEqual(next, { items: [], nextCursor: null });
});

function makeIndexedSearchLoader(teams, calls) {
  return async ({ strategy, cursor, limit }) => {
    calls.push({ field: strategy.field, stateField: strategy.stateField, state: strategy.state, cursor, limit });
    const matches = teams
      .filter((team) => (!strategy.stateField || team[strategy.stateField] === strategy.state) &&
        String(team[strategy.field] || '') >= strategy.start &&
        String(team[strategy.field] || '') <= strategy.end)
      .sort((left, right) => {
        const fieldResult = String(left[strategy.field]).localeCompare(String(right[strategy.field]));
        return fieldResult || left.id.localeCompare(right.id);
      });
    const start = cursor
      ? matches.findIndex((team) => team.id === cursor.id) + 1
      : 0;
    return {
      records: matches.slice(start, start + limit).map((team) => ({
        id: team.id,
        value: String(team[strategy.field]),
        data: team,
        item: { id: team.id, name: team.name, city: team.city, state: team.state, zip: team.zip }
      }))
    };
  };
}

test('indexed search uses fixed query and read budgets for a large zero-match catalog', async () => {
  const teams = Array.from({ length: 5000 }, (_, index) => ({
    id: `team-${index}`,
    name: `Team ${index}`,
    publicSearchName: `team ${index}`,
    city: 'Austin',
    publicSearchCity: 'austin',
    state: 'TX',
    publicSearchState: 'TX'
  }));
  const calls = [];
  const page = await searchDatastorePublicTeamPage(makeIndexedSearchLoader(teams, calls), {
    searchText: 'needle',
    pageSize: 24
  });

  assert.deepEqual(page.items, []);
  assert.equal(page.nextCursor, null);
  assert.equal(calls.length, 4);
  assert.equal(calls.reduce((sum, call) => sum + call.limit, 0), 28);
  assert.deepEqual(calls.map((call) => call.field), [
    'publicSearchName', 'name', 'publicSearchCity', 'city'
  ]);
});

test('indexed search builds bounded name, city/state, state, and ZIP strategies', () => {
  assert.deepEqual(buildPublicTeamSearchStrategies('Fal'), [
    { field: 'publicSearchName', start: 'fal', end: 'fal\uf8ff' },
    { field: 'name', start: 'Fal', end: 'Fal\uf8ff' },
    { field: 'publicSearchCity', start: 'fal', end: 'fal\uf8ff', state: '' },
    { field: 'city', start: 'Fal', end: 'Fal\uf8ff', state: '' }
  ]);
  assert.deepEqual(buildPublicTeamSearchStrategies('Austin, tx').slice(2), [
    {
      field: 'publicSearchCity', start: 'austin', end: 'austin\uf8ff',
      state: 'TX', stateField: 'publicSearchState'
    },
    { field: 'city', start: 'Austin', end: 'Austin\uf8ff', state: 'TX', stateField: 'state' }
  ]);
  assert.deepEqual(buildPublicTeamSearchStrategies('tx').slice(2).map(({ field }) => field), [
    'publicSearchState', 'state'
  ]);
  assert.deepEqual(buildPublicTeamSearchStrategies('787').slice(2).map(({ field }) => field), [
    'publicSearchZip', 'zip'
  ]);
});

test('indexed city/state, state, and ZIP single-hit searches end without continuation', async () => {
  const cases = [
    {
      searchText: 'Austin, tx',
      expectedField: 'publicSearchCity',
      team: {
        id: 'city-state', name: 'Bears', publicSearchName: 'bears',
        city: 'Austin', publicSearchCity: 'austin', state: 'TX', publicSearchState: 'TX'
      }
    },
    {
      searchText: 'tx',
      expectedField: 'publicSearchState',
      team: {
        id: 'state', name: 'Bears', publicSearchName: 'bears',
        state: 'TX', publicSearchState: 'TX'
      }
    },
    {
      searchText: '787',
      expectedField: 'publicSearchZip',
      team: {
        id: 'zip', name: 'Bears', publicSearchName: 'bears',
        zip: '78701', publicSearchZip: '78701'
      }
    }
  ];

  for (const searchCase of cases) {
    const calls = [];
    const page = await searchDatastorePublicTeamPage(
      makeIndexedSearchLoader([searchCase.team], calls),
      { searchText: searchCase.searchText, pageSize: 4 }
    );
    assert.deepEqual(page.items.map((team) => team.id), [searchCase.team.id]);
    assert.equal(calls.some((call) => call.field === searchCase.expectedField), true);
    assert.equal(page.nextCursor, null);
  }
});

test('indexed city/state searches constrain state before consuming each strategy budget', async () => {
  const wrongStateTeams = Array.from({ length: 10 }, (_, index) => ({
    id: `a-wrong-state-${index}`,
    name: `Bears ${index}`,
    publicSearchName: `bears ${index}`,
    city: 'Austin',
    publicSearchCity: 'austin',
    state: 'CA',
    publicSearchState: 'CA'
  }));
  const requestedStateTeam = {
    id: 'z-requested-state',
    name: 'Bears Texas',
    publicSearchName: 'bears texas',
    city: 'Austin',
    publicSearchCity: 'austin',
    state: 'TX',
    publicSearchState: 'TX'
  };
  const calls = [];

  const page = await searchDatastorePublicTeamPage(
    makeIndexedSearchLoader([...wrongStateTeams, requestedStateTeam], calls),
    { searchText: 'Austin, tx', pageSize: 4 }
  );

  assert.deepEqual(page.items.map((team) => team.id), ['z-requested-state']);
  assert.deepEqual(calls.slice(2).map(({ field, stateField, state }) => ({ field, stateField, state })), [
    { field: 'publicSearchCity', stateField: 'publicSearchState', state: 'TX' },
    { field: 'city', stateField: 'state', state: 'TX' }
  ]);
});

test('indexed search deduplicates strategies and advances every strategy cursor', async () => {
  const teams = [
    {
      id: 'alpha-1', name: 'Alpha Austin', publicSearchName: 'alpha austin',
      city: 'Alpha', publicSearchCity: 'alpha', state: 'TX', publicSearchState: 'TX'
    },
    {
      id: 'alpha-2', name: 'Alpha Bears', publicSearchName: 'alpha bears',
      city: 'Dallas', publicSearchCity: 'dallas', state: 'TX', publicSearchState: 'TX'
    },
    {
      id: 'city-1', name: 'Bears', publicSearchName: 'bears',
      city: 'Alpha', publicSearchCity: 'alpha', state: 'TX', publicSearchState: 'TX'
    },
    {
      id: 'legacy-city', name: 'Cougars',
      city: 'Alpha', state: 'TX'
    }
  ];
  const firstCalls = [];
  const first = await searchDatastorePublicTeamPage(makeIndexedSearchLoader(teams, firstCalls), {
    searchText: 'alpha',
    pageSize: 4
  });

  assert.deepEqual(first.items.map((team) => team.id), ['alpha-1']);
  assert.equal(new Set(first.items.map((team) => team.id)).size, first.items.length);
  assert.equal(typeof first.nextCursor, 'string');
  const decoded = decodeSearchCursor(first.nextCursor, 'alpha', 4);
  assert.equal(decoded.strategyCursors.every((cursor) => cursor?.done || cursor?.id), true);
  assert.equal(firstCalls.reduce((sum, call) => sum + call.limit, 0), 8);

  const secondCalls = [];
  const second = await searchDatastorePublicTeamPage(makeIndexedSearchLoader(teams, secondCalls), {
    searchText: 'alpha',
    pageSize: 4,
    cursor: first.nextCursor
  });
  assert.deepEqual(second.items.map((team) => team.id).sort(), ['alpha-2', 'city-1']);
  assert.equal(typeof second.nextCursor, 'string');
  assert.equal(secondCalls.every((call) => call.cursor?.id), true);

  const third = await searchDatastorePublicTeamPage(makeIndexedSearchLoader(teams, []), {
    searchText: 'alpha',
    pageSize: 4,
    cursor: second.nextCursor
  });
  assert.deepEqual(third.items.map((team) => team.id), ['legacy-city']);
  assert.equal(third.nextCursor, null);
  const allItems = [...first.items, ...second.items, ...third.items];
  assert.equal(new Set(allItems.map((team) => team.id)).size, 4);
});

for (const pageSize of [1, 2, 12]) {
  test(`search preserves tied IDs and pending strategies at page size ${pageSize}`, async () => {
    const teams = [
      ...['a', 'b', 'c'].map((id) => ({ id, name: 'Harbor', publicSearchName: 'harbor' })),
      { id: 'd', name: 'Boats', city: 'Harbor' }
    ];
    const seen = [];
    let cursor = null;
    for (let pageIndex = 0; pageIndex < 12; pageIndex += 1) {
      const calls = [];
      const page = await searchDatastorePublicTeamPage(makeIndexedSearchLoader(teams, calls), {
        searchText: 'Harbor', pageSize, cursor
      });
      assert.ok(calls.length <= 4);
      assert.ok(calls.reduce((sum, call) => sum + call.limit, 0) <= pageSize + calls.length);
      seen.push(...page.items.map(({ id }) => id));
      assert.ok(!page.nextCursor || page.nextCursor !== cursor);
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    assert.equal(cursor, null);
    assert.deepEqual(seen.sort(), ['a', 'b', 'c', 'd']);
  });
}

test('search resumes a saved v3 cursor after a consumed tied value', async () => {
  const cursor = Buffer.from(JSON.stringify({
    v: 3, s: 'harbor', r: 0, c: [{ v: 'harbor', i: 'a' }, { d: true }, { d: true }, { d: true }]
  })).toString('base64url');
  const teams = ['a', 'b'].map((id) => ({ id, name: 'Harbor', publicSearchName: 'harbor' }));
  const page = await searchDatastorePublicTeamPage(makeIndexedSearchLoader(teams, []), {
    cursor, searchText: 'Harbor', pageSize: 1
  });
  assert.deepEqual(page.items.map(({ id }) => id), ['b']);
  assert.equal(page.nextCursor, null);
});
