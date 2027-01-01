import { describe, expect, it, vi } from 'vitest';
import { buildConfiguredStatFields, formatGameReportEventTimestamp, resolveReportStatColumns, resolveOpponentReportStatColumns, selectClassicReportCatalog, discoverRecordedReportTeamFields } from '../../js/game-report-stats.js';

describe('game report stat helpers', () => {
  it('keeps soccer config labels even when no aggregated stats docs exist', () => {
    const result = resolveReportStatColumns({
      statsMap: {},
      resolvedConfig: {
        columns: ['GOALS', 'SHOTS', 'PASSES', 'BLOCKS', 'HUSTLE']
      }
    });

    expect(result.statKeys).toEqual(['goals', 'shots', 'passes', 'blocks', 'hustle']);
    expect(result.statLabels).toEqual({
      goals: 'GOALS',
      shots: 'SHOTS',
      passes: 'PASSES',
      blocks: 'BLOCKS',
      hustle: 'HUSTLE'
    });
  });

  it('maps legacy opponent points data onto soccer goals label when config is soccer', () => {
    const result = resolveOpponentReportStatColumns({
      opponentStats: {
        opp1: { name: '2', pts: 1, reb: 0, ast: 0 }
      },
      resolvedConfig: {
        columns: ['GOALS', 'SHOTS', 'PASSES', 'BLOCKS', 'HUSTLE']
      }
    });

    expect(result.oppKeys).toEqual(['pts', 'shots', 'passes', 'blocks', 'hustle']);
    expect(result.oppLabels).toEqual({
      pts: 'GOALS',
      shots: 'SHOTS',
      passes: 'PASSES',
      blocks: 'BLOCKS',
      hustle: 'HUSTLE'
    });
  });

  it('preserves basketball report columns when basketball stats exist', () => {
    const result = resolveReportStatColumns({
      statsMap: {
        p1: { pts: 12, reb: 5, ast: 4 }
      },
      resolvedConfig: {
        columns: ['PTS', 'REB', 'AST']
      }
    });

    expect(result.statKeys).toEqual(['pts', 'reb', 'ast']);
    expect(result.statLabels).toEqual({
      pts: 'PTS',
      reb: 'REB',
      ast: 'AST'
    });
  });

  it('adds the fouls column once edited stats expose that field', () => {
    const result = resolveReportStatColumns({
      statsMap: {
        p1: { pts: 12, reb: 5, ast: 4 },
        p2: { pts: 3, fouls: 1 }
      },
      resolvedConfig: {
        columns: ['PTS', 'REB', 'AST']
      }
    });

    expect(result.statKeys).toEqual(['pts', 'reb', 'ast', 'fouls']);
    expect(result.statLabels).toEqual({
      pts: 'PTS',
      reb: 'REB',
      ast: 'AST',
      fouls: 'FOULS'
    });
  });

  it('falls back to discovered stat keys when no config is available', () => {
    const result = resolveReportStatColumns({
      statsMap: {
        p1: { goals: 1, shots: 3 }
      },
      resolvedConfig: null
    });

    expect(result.statKeys).toEqual(['goals', 'shots']);
    expect(result.statLabels).toEqual({
      goals: 'GOALS',
      shots: 'SHOTS'
    });
  });

  it('exposes configured public Diamond columns without restoring private catalog metrics', () => {
    const result = resolveReportStatColumns({
      trackingEngine: 'diamond-v2',
      statsMap: { p1: { ab: 3, h: 1 } },
      resolvedConfig: {
        columns: ['AB', 'H', 'R', 'RBI'],
        statDefinitions: [
          { id: 'avg', label: 'Batting average', precision: 3, scope: 'player', visibility: 'public' }
        ]
      }
    });

    expect(result.statKeys.slice(0, 4)).toEqual(['ab', 'h', 'r', 'rbi']);
    expect(result.statKeys).toEqual(expect.arrayContaining(['avg']));
    expect(result.statKeys).not.toEqual(expect.arrayContaining(['era', 'whip', 'fpct']));
    expect(result.statLabels.avg).toBe('Batting average');
    expect(result.statDefinitions.era).toBeUndefined();
  });

  it('does not re-add a configured private Diamond metric through the default catalog', () => {
    const result = resolveReportStatColumns({
      trackingEngine: 'diamond-v2',
      statsMap: { p1: { h: 2, pitches: 81 } },
      resolvedConfig: {
        columns: ['H'],
        statDefinitions: [
          { id: 'h', label: 'Hits', scope: 'player', visibility: 'public' },
          { id: 'pitches', label: 'Pitch count', scope: 'player', visibility: 'private' }
        ]
      }
    });

    expect(result.statKeys).toContain('h');
    expect(result.statKeys).not.toContain('pitches');
    expect(result.statDefinitions).not.toHaveProperty('pitches');
  });

  it('does not expose Diamond metadata as opponent stat columns for legacy games', () => {
    const result = resolveOpponentReportStatColumns({
      opponentStats: {
        p1: { name: 'Player', h: 2, diamondCoverage: { batting: 'partial' }, diamondSourceRevision: 4 }
      },
      resolvedConfig: null
    });

    expect(result).toEqual({ oppKeys: ['h'], oppLabels: { h: 'H' } });
  });

  it('maps goal label to legacy pts field when needed', () => {
    expect(buildConfiguredStatFields(['GOALS'], [{ pts: 1 }])).toEqual([
      { fieldName: 'pts', label: 'GOALS' }
    ]);
  });

  it('formats numeric tracker event timestamps without Invalid Date', () => {
    const timestamp = Date.UTC(2026, 0, 1, 15, 30, 0);

    expect(formatGameReportEventTimestamp(timestamp)).toBe(
      new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    );
  });

  it('formats Firestore Timestamp event timestamps', () => {
    const timestamp = { seconds: Date.UTC(2026, 0, 1, 15, 30, 0) / 1000 };

    expect(formatGameReportEventTimestamp(timestamp)).toBe(
      new Date(timestamp.seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    );
  });

  it('omits invalid event timestamps instead of rendering Invalid Date', () => {
    expect(formatGameReportEventTimestamp({ seconds: undefined })).toBe('');
    expect(formatGameReportEventTimestamp('not-a-date')).toBe('');
  });
});

describe('classic Final snapshot selection', () => {
  const game = { statTrackerConfigId: ' target ' };
  const team = { sport: 'Basketball' };
  const rawDefinitions = [
    { id: 'turnovers', label: 'Old', scope: 'team' },
    { id: 'turnovers', label: 'Lost', scope: 'team' }
  ];
  const target = { name: 'Tie', columns: ['PTS'], baseType: 'Basketball', statDefinitions: rawDefinitions };
  const peer = { name: 'Tie', id: 'target', columns: ['REB'] };
  const makeDocs = rows => rows.map(([id, data]) => ({ id, data: vi.fn(() => data) }));
  const select = (rows, reportGame = game) => {
    const docs = makeDocs(rows);
    const selection = selectClassicReportCatalog(docs, reportGame, team);
    docs.forEach(doc => expect(doc.data).toHaveBeenCalledTimes(1));
    return selection;
  };

  it('preserves ordered legacy opponent choice without losing the exact row or its raw definitions', () => {
    const first = ['a', peer], second = ['target', target];
    const earlierPeer = select([first, second]);
    expect(earlierPeer).toMatchObject({
      config: { id: 'target', columns: ['PTS'] },
      opponentConfig: { columns: ['REB'] },
      compatible: false
    });
    expect(earlierPeer.rawDefinitions).toBe(rawDefinitions);
    expect(earlierPeer.config.statDefinitions.filter(({ id }) => id === 'turnovers'))
      .toEqual([expect.objectContaining({ label: 'Lost' })]);
    expect(select([second, first])).toMatchObject({
      config: { columns: ['PTS'] }, opponentConfig: { columns: ['PTS'] }, compatible: true
    });
    for (const rows of [[first], [[' target ', target]], []]) {
      expect(select(rows)).toMatchObject({ config: null, compatible: false, rawDefinitions: [] });
    }
  });

  it.each([
    [{}, true], [{ id: 'target' }, true], [{ id: null }, false], [{ id: ' target ' }, false],
    [{ id: 'wrong' }, false], [{ id: '' }, false]
  ])('checks the embedded ID independently of legacy selection (%j)', (embedded, compatible) => {
    const { config, opponentConfig, rawDefinitions, compatible: result } = select([
      ['target', { name: 'Tie', columns: ['PTS'], ...embedded }]
    ]);
    expect(config).toMatchObject({ id: 'target', columns: ['PTS'] });
    expect(opponentConfig.columns).toEqual(['PTS']);
    expect(rawDefinitions).toEqual([]);
    expect(result).toBe(compatible);
  });

  it('isolates a malformed neighbor from the selected row and refuses a malformed selected row', () => {
    const malformed = { columns: ['REB'], statDefinitions: [null] };
    expect(select([['neighbor', malformed], ['target', target]])).toMatchObject({
      config: { columns: ['PTS'] }, opponentConfig: null, compatible: false
    });
    expect(select([['target', malformed]])).toMatchObject({
      config: null, opponentConfig: null, compatible: false
    });
    expect(select([['neighbor', malformed]], {})).toMatchObject({
      config: null, opponentConfig: null, compatible: false
    });
  });

  it('keeps unassigned sport, sole-row, and empty policy, and preserves assigned empty columns', () => {
    const hockey = ['hockey', { baseType: 'Hockey', columns: ['GOALS'] }];
    const basketball = ['basketball', target];
    const empty = ['empty', { ...target, columns: [] }];
    expect(select([hockey, basketball], { sport: 'Hockey' }).config.id).toBe('hockey');
    expect(select([hockey, basketball], { statTrackerConfigId: ' ' }).config.id).toBe('basketball');
    expect(select([hockey, basketball], { sport: ' ' }).config).toBeNull();
    expect(select([hockey], {}).config.id).toBe('hockey');
    for (const rows of [[empty], [hockey, empty], []]) {
      expect(select(rows, {})).toMatchObject({ config: null, compatible: true });
    }
    expect(select([basketball, empty], { statTrackerConfigId: 'empty' })).toMatchObject({
      config: { id: 'empty', columns: [] }, compatible: true
    });
  });

  it('discovers distinct own recorded team keys and keeps zero without editing normalization', () => {
    const stats = Object.assign(Object.create({ inherited: 4 }), {
      qa__touch: 0, qa_touch: 19, qatouch: 2, absent: null, missing: undefined, blank: '  '
    });
    const fields = [
      { fieldName: 'qa__touch', label: 'QA__TOUCH' },
      { fieldName: 'qa_touch', label: 'QA_TOUCH' },
      { fieldName: 'qatouch', label: 'QATOUCH' }
    ];
    expect(discoverRecordedReportTeamFields(stats)).toEqual(fields);
    delete stats.qatouch;
    expect(discoverRecordedReportTeamFields(stats)).toEqual(fields.slice(0, 2));
  });
});

it('resolves classic punctuation and aliases before deduplication', () => {
  const resolvedConfig = { columns: ['3-Pt', 'PTS', 'Points', 'QA_TOUCH', 'QA__TOUCH'] };
  const report = stats => resolveReportStatColumns({ resolvedConfig, statsMap: { p: stats } });
  expect(report({ pts: 2, '3pt': 5 }).statKeys).toEqual(['3pt', 'pts', 'qa_touch', 'qa__touch']);
  expect(report({ pts: 2 }).statLabels.pts).toBe('PTS');
  expect(report({ pts: 2, points: 3 }).statKeys).toContain('points');
});
