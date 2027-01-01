// Test boundary for the named Firestore catalog (ASCII fixture names and IDs).
export function catalogEntries(rows, constraints) {
  const byId = ([a], [b]) => a < b ? -1 : a > b ? 1 : 0;
  if (!constraints.length) return rows.slice().sort(byId);
  if (constraints.length !== 1 || constraints[0].field !== 'name' || constraints[0].direction !== 'asc') {
    throw new Error('Unexpected catalog query constraints');
  }
  return rows.filter(([, data]) => Object.hasOwn(data, 'name')).sort((a, b) =>
    a[1].name < b[1].name ? -1 : a[1].name > b[1].name ? 1 : byId(a, b)
  );
}

const alpha = {
  name: 'Alpha', baseType: 'Basketball', columns: [' PTS ', ' ', 'Synthetic Long Label'],
  statDefinitions: [
    { id: 'effort', label: ' Internal effort ', scope: ' PLAYER ', visibility: ' PRIVATE ' },
    { id: 'turnovers', label: ' Team losses ', scope: ' TEAM ', visibility: ' PUBLIC ' }
  ]
};
const zulu = { name: 'Zulu', baseType: 'Basketball', columns: ['REB'] };
const hockey = { name: 'Hockey', baseType: 'Hockey', columns: ['GOALS'] };
const catalog = [['z-alpha', alpha], ['a-zulu', zulu], ['missing', { columns: ['STL'] }]];
const winners = {
  alpha: [['points', 'PTS'], ['stat', 'Stat'], ['synthetic long label', 'Synthetic Long Label']],
  zulu: [['reb', 'REB']],
  hockey: [['points', 'GOALS']],
  none: [['points', 'POINTS'], ['reb', 'REB']]
};
/** @type {[string, [string, Record<string, unknown>][], Record<string, string>, keyof typeof winners][]} */

const cases = [
  ['name beats ID order', catalog, {}, 'alpha'],
  ['equal names use ID order', [['z-alpha', alpha], ['a-zulu', { ...zulu, name: 'Alpha' }]], {}, 'zulu'],
  ['missing name is excluded even for the explicit target', catalog, { statTrackerConfigId: 'missing' }, 'alpha'],
  ['missing name alone is empty', [catalog[2]], { statTrackerConfigId: 'missing' }, 'none'],
  ['explicit second entry beats the sport match', catalog, { statTrackerConfigId: 'a-zulu' }, 'zulu'],
  ['explicit empty columns beat the sport match', [...catalog, ['empty', { ...zulu, columns: [] }]], { statTrackerConfigId: 'empty' }, 'none'],
  ['nonmatching ID falls back to team sport', catalog, { statTrackerConfigId: 'unknown' }, 'alpha'],
  ['game sport beats team sport', [...catalog, ['hockey', hockey]], { sport: 'Hockey' }, 'hockey'],
  ['sole usable catalog entry can have another sport', [['hockey', hockey]], {}, 'hockey'],
  ['sole unusable entry uses stored fields', [['empty', { ...hockey, columns: [] }]], {}, 'none'],
  ['multiple nonmatches do not pick the only usable entry', [['hockey', hockey], ['empty', { ...hockey, columns: [] }]], {}, 'none'],
  ['empty catalog uses stored fields', [], {}, 'none']
];

export const reportCatalogCases = cases.map(([name, rows, game, winner]) => ({
  name, rows, game: { statTrackerConfigId: '', ...game }, fields: winners[winner],
  teamLabel: winner === 'alpha' ? 'Team losses' : 'TURNOVERS'
}));

// Website reports select the assigned snapshot identity, not an embedded ID.
export const exactReportCatalogCases = [
  ...reportCatalogCases.map(fixture => {
    const missing = !!fixture.game.statTrackerConfigId
      && !catalogEntries(fixture.rows, [{ field: 'name', direction: 'asc' }])
        .some(([id]) => id === fixture.game.statTrackerConfigId);
    return {
      ...fixture,
      playerFields: missing ? winners.none : fixture.fields,
      opponentFields: fixture.fields,
      teamCells: [[missing ? 'TURNOVERS' : fixture.teamLabel, '0']],
      refused: missing
    };
  }),
  {
    name: 'assigned snapshot overrides conflicting embedded ID',
    rows: [['exact', { ...alpha, id: 'elsewhere', columns: ['PTS'] }]],
    game: { statTrackerConfigId: 'exact' },
    playerFields: [['points', 'PTS']],
    opponentFields: [['points', 'PTS']],
    teamCells: [['Team losses', '0']],
    refused: false
  },
  ...['a-peer', 'z-peer', null].map(peerId => ({
    name: peerId ? 'tied embedded ID ' + peerId : 'only the embedded ID is returned',
    rows: [
      ...(peerId ? [['exact', { ...alpha, columns: ['PTS'], statDefinitions: [
        { id: 'turnovers', label: 'Lost', scope: 'team', visibility: 'public' }
      ] }]] : []),
      [peerId || 'a-peer', { ...zulu, name: 'Alpha', id: 'exact' }]
    ],
    game: { statTrackerConfigId: ' exact ' },
    playerFields: peerId ? [['points', 'PTS']] : winners.none,
    opponentFields: peerId === 'z-peer' ? [['points', 'PTS']] : winners.zulu,
    teamCells: peerId ? [['Lost', '0']] : [
      ['TURNOVERS', '0'], ['QA__TOUCH', '0'], ['QA_TOUCH', '19'], ['QATOUCH', '2']
    ],
    refused: peerId === null
  }))
];
