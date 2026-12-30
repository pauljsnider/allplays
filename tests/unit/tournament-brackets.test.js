import { describe, expect, it } from 'vitest';
import {
  buildPoolStandingsIndex,
  collectTournamentAdvancementPatches,
  collectTournamentPoolSeeds,
  describeTournamentSource,
  getTournamentWinner,
  planTournamentPoolAdvancement,
  resolveTournamentGame
} from '../../js/tournament-brackets.js';

describe('tournament bracket helpers', () => {
  it('describes pool seed sources with readable labels', () => {
    expect(describeTournamentSource({
      sourceType: 'pool_seed',
      poolName: 'Pool A',
      seed: 1
    })).toBe('Pool A #1');
  });

  it('returns the completed winner side only when a game is final', () => {
    expect(getTournamentWinner({
      status: 'completed',
      homeScore: 3,
      awayScore: 1
    })).toBe('home');

    expect(getTournamentWinner({
      status: 'completed',
      homeScore: 2,
      awayScore: 2
    })).toBe(null);

    expect(getTournamentWinner({
      status: 'live',
      homeScore: 3,
      awayScore: 1
    })).toBe(null);
  });

  it('resolves downstream slots from pool seeding and prior-game winners', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        status: 'completed',
        homeScore: 4,
        awayScore: 1,
        tournament: {
          bracketName: 'Gold',
          roundName: 'Semifinal',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 2 }
          }
        }
      },
      {
        id: 'final-1',
        competitionType: 'tournament',
        status: 'scheduled',
        tournament: {
          bracketName: 'Gold',
          roundName: 'Final',
          slotAssignments: {
            home: { sourceType: 'game_result', gameId: 'semi-1', outcome: 'winner' },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 1 }
          }
        }
      }
    ];

    const poolStandings = {
      'Pool A': [{ teamName: 'Tigers' }],
      'Pool B': [{ teamName: 'Bears' }, { teamName: 'Lions' }]
    };

    const patches = collectTournamentAdvancementPatches(games, { poolStandings });
    expect(patches).toEqual([
      {
        gameId: 'semi-1',
        tournament: {
          resolved: {
            homeLabel: 'Tigers',
            awayLabel: 'Lions',
            homeTeamName: 'Tigers',
            awayTeamName: 'Lions',
            matchupLabel: 'Tigers vs Lions',
            ready: true
          }
        }
      },
      {
        gameId: 'final-1',
        tournament: {
          resolved: {
            homeLabel: 'Tigers',
            awayLabel: 'Bears',
            homeTeamName: 'Tigers',
            awayTeamName: 'Bears',
            matchupLabel: 'Tigers vs Bears',
            ready: true
          }
        }
      }
    ]);
  });

  it('keeps placeholders when upstream winners are unresolved', () => {
    const patches = collectTournamentAdvancementPatches([
      {
        id: 'semi-1',
        competitionType: 'tournament',
        status: 'scheduled',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'team', teamName: 'Tigers' },
            away: { sourceType: 'team', teamName: 'Lions' }
          }
        }
      },
      {
        id: 'final-1',
        competitionType: 'tournament',
        status: 'scheduled',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'game_result', gameId: 'semi-1', outcome: 'winner' },
            away: { sourceType: 'team', teamName: 'Bears' }
          }
        }
      }
    ]);

    expect(patches[1]).toEqual({
      gameId: 'final-1',
      tournament: {
        resolved: {
          homeLabel: 'Winner semi-1',
          awayLabel: 'Bears',
          homeTeamName: null,
          awayTeamName: 'Bears',
          matchupLabel: 'Winner semi-1 vs Bears',
          ready: false
        }
      }
    });
  });

  it('leaves a cyclic result slot unresolved without losing the known opponent', () => {
    const gameWithWinnerFrom = (id, upstreamId, opponent) => ({
      id,
      status: 'completed',
      homeScore: 3,
      awayScore: 1,
      tournament: {
        slotAssignments: {
          home: { sourceType: 'game_result', gameId: upstreamId, outcome: 'winner' },
          away: { sourceType: 'team', teamName: opponent }
        }
      }
    });
    const first = gameWithWinnerFrom('first', 'second', 'Tigers');
    const second = gameWithWinnerFrom('second', 'first', 'Lions');

    expect(resolveTournamentGame(first, [first, second])).toEqual({
      homeLabel: 'Winner second',
      awayLabel: 'Tigers',
      homeTeamName: null,
      awayTeamName: 'Tigers',
      matchupLabel: 'Winner second vs Tigers',
      ready: false
    });
  });

  it('reuses existing resolved pool seeds when advancing one pool', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        status: 'completed',
        homeScore: 3,
        awayScore: 1,
        tournament: {
          poolName: 'Pool A',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 2 }
          },
          resolved: {
            homeLabel: 'Pool A #1',
            awayLabel: 'Lions',
            homeTeamName: null,
            awayTeamName: 'Lions',
            matchupLabel: 'Pool A #1 vs Lions',
            ready: false
          }
        }
      },
      {
        id: 'final-1',
        competitionType: 'tournament',
        status: 'scheduled',
        tournament: {
          bracketName: 'Gold',
          roundName: 'Final',
          slotAssignments: {
            home: { sourceType: 'game_result', gameId: 'semi-1', outcome: 'winner' },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 1 }
          },
          resolved: {
            homeLabel: 'Winner semi-1',
            awayLabel: 'Bears',
            homeTeamName: null,
            awayTeamName: 'Bears',
            matchupLabel: 'Winner semi-1 vs Bears',
            ready: false
          }
        }
      }
    ];

    expect(buildPoolStandingsIndex(games)).toEqual({
      'Pool B': [{ teamName: 'Bears' }, { teamName: 'Lions' }]
    });
    expect(collectTournamentPoolSeeds(games, 'Pool A')).toEqual([1]);

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.patches).toEqual([
      {
        gameId: 'semi-1',
        tournament: {
          resolved: {
            homeLabel: 'Tigers',
            awayLabel: 'Lions',
            homeTeamName: 'Tigers',
            awayTeamName: 'Lions',
            matchupLabel: 'Tigers vs Lions',
            ready: true
          }
        }
      },
      {
        gameId: 'final-1',
        tournament: {
          resolved: {
            homeLabel: 'Tigers',
            awayLabel: 'Bears',
            homeTeamName: 'Tigers',
            awayTeamName: 'Bears',
            matchupLabel: 'Tigers vs Bears',
            ready: true
          }
        }
      }
    ]);
  });

  it('advances division-scoped pools when division lives on the tournament game', () => {
    const games = [
      {
        id: 'gold-semi',
        competitionType: 'tournament',
        tournament: {
          divisionName: '10U Gold',
          bracketName: 'Gold',
          roundName: 'Semifinal',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 2 }
          }
        }
      },
      {
        id: 'silver-semi',
        competitionType: 'tournament',
        tournament: {
          divisionName: '12U Silver',
          bracketName: 'Silver',
          roundName: 'Semifinal',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'team', teamName: 'Wolves' }
          },
          resolved: {
            homeLabel: '12U Silver • Pool A #1',
            awayLabel: 'Wolves',
            homeTeamName: null,
            awayTeamName: 'Wolves',
            matchupLabel: '12U Silver • Pool A #1 vs Wolves',
            ready: false
          }
        }
      }
    ];

    expect(collectTournamentPoolSeeds(games, '10U Gold • Pool A')).toEqual([1, 2]);
    expect(collectTournamentPoolSeeds(games, '12U Silver • Pool A')).toEqual([1]);

    const plan = planTournamentPoolAdvancement(games, {
      poolName: '10U Gold • Pool A',
      ranking: ['Tigers', 'Lions']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.requiredSeeds).toEqual([1, 2]);
    expect(plan.missingSeeds).toEqual([]);
    expect(plan.patches).toEqual([
      {
        gameId: 'gold-semi',
        tournament: {
          resolved: {
            homeLabel: 'Tigers',
            awayLabel: 'Lions',
            homeTeamName: 'Tigers',
            awayTeamName: 'Lions',
            matchupLabel: 'Tigers vs Lions',
            ready: true
          }
        }
      }
    ]);
    expect(plan.previewRows).toEqual([
      expect.objectContaining({
        gameId: 'gold-semi',
        slot: 'home',
        sourceLabel: '10U Gold • Pool A #1',
        nextTeamName: 'Tigers'
      }),
      expect.objectContaining({
        gameId: 'gold-semi',
        slot: 'away',
        sourceLabel: '10U Gold • Pool A #2',
        nextTeamName: 'Lions'
      })
    ]);
  });


  it('warns when advancement creates a same-pool initial matchup', () => {
    const games = [
      {
        id: 'gold-semi',
        competitionType: 'tournament',
        tournament: {
          divisionName: '10U Gold',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 2 }
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: '10U Gold • Pool A',
      ranking: ['Tigers', 'Lions']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.poolProtectionWarnings).toEqual([
      {
        gameId: 'gold-semi',
        poolName: '10U Gold • Pool A',
        homeTeamName: 'Tigers',
        awayTeamName: 'Lions',
        homeSourceLabel: '10U Gold • Pool A #1',
        awaySourceLabel: '10U Gold • Pool A #2',
        warning: 'Tigers and Lions both advanced from 10U Gold • Pool A.'
      }
    ]);
  });

  it('does not warn when advancement creates a cross-pool matchup', () => {
    const games = [
      {
        id: 'gold-semi',
        competitionType: 'tournament',
        tournament: {
          divisionName: '10U Gold',
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 1 }
          },
          resolved: {
            homeLabel: '10U Gold • Pool A #1',
            awayLabel: '10U Gold • Pool B #1',
            homeTeamName: null,
            awayTeamName: null,
            matchupLabel: '10U Gold • Pool A #1 vs 10U Gold • Pool B #1',
            ready: false
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: '10U Gold • Pool A',
      ranking: ['Tigers'],
      poolStandings: {
        '10U Gold • Pool B': [{ teamName: 'Bears' }]
      }
    });

    expect(plan.skipped).toBe(false);
    expect(plan.poolProtectionWarnings).toEqual([]);
  });

  it('does not warn for same-named pools in different divisions', () => {
    const games = [
      {
        id: 'gold-semi',
        competitionType: 'tournament',
        tournament: {
          bracketName: 'Gold',
          slotAssignments: {
            home: { sourceType: 'pool_seed', divisionName: '10U Gold', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', divisionName: '12U Gold', poolName: 'Pool A', seed: 1 }
          },
          resolved: {
            homeLabel: '10U Gold • Pool A #1',
            awayLabel: '12U Gold • Pool A #1',
            homeTeamName: null,
            awayTeamName: null,
            matchupLabel: '10U Gold • Pool A #1 vs 12U Gold • Pool A #1',
            ready: false
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: '10U Gold • Pool A',
      ranking: ['Tigers'],
      poolStandings: {
        '12U Gold • Pool A': [{ teamName: 'Bears' }]
      }
    });

    expect(plan.skipped).toBe(false);
    expect(plan.poolProtectionWarnings).toEqual([]);
  });

  it('skips pool advancement when a required seed is missing', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 2 }
          },
          resolved: {
            homeLabel: 'Pool A #1',
            awayLabel: 'Pool A #2',
            homeTeamName: null,
            awayTeamName: null,
            matchupLabel: 'Pool A #1 vs Pool A #2',
            ready: false
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });

    expect(plan.skipped).toBe(true);
    expect(plan.missingSeeds).toEqual([2]);
    expect(plan.patches).toEqual([]);
    expect(plan.reason).toContain('#2');
  });

  it('skips pool advancement when finalized standings are missing', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'team', teamName: 'Lions' }
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A'
    });

    expect(plan.skipped).toBe(true);
    expect(plan.missingSeeds).toEqual([1]);
    expect(plan.patches).toEqual([]);
    expect(plan.reason).toContain('No finalized ranking');
  });

  it('skips pool advancement when no eligible bracket slots exist', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 1 },
            away: { sourceType: 'team', teamName: 'Lions' }
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });

    expect(plan.skipped).toBe(true);
    expect(plan.requiredSeeds).toEqual([]);
    expect(plan.patches).toEqual([]);
    expect(plan.reason).toContain('No eligible pool-seed bracket slots');
  });

  it('previews existing slot overwrites before saving advancement', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'team', teamName: 'Lions' }
          },
          resolved: {
            homeLabel: 'Old Tigers',
            awayLabel: 'Lions',
            homeTeamName: 'Old Tigers',
            awayTeamName: 'Lions',
            matchupLabel: 'Old Tigers vs Lions',
            ready: true
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.requiresOverwriteConfirmation).toBe(true);
    expect(plan.previewRows).toEqual([
      expect.objectContaining({
        gameId: 'semi-1',
        slot: 'home',
        currentTeamName: 'Old Tigers',
        nextTeamName: 'Tigers',
        overwritesExistingTeam: true
      })
    ]);
  });

  it('requires pool-protection override when advancement creates same-pool matchup', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 2 }
          },
          resolved: {
            homeLabel: 'Pool A #1',
            awayLabel: 'Pool A #2',
            homeTeamName: null,
            awayTeamName: null,
            matchupLabel: 'Pool A #1 vs Pool A #2',
            ready: false
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers', 'Lions']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.requiresPoolProtectionOverride).toBe(true);
    expect(plan.poolProtectionConflicts).toEqual([
      {
        gameId: 'semi-1',
        poolName: 'Pool A',
        homeTeamName: 'Tigers',
        awayTeamName: 'Lions',
        homeSourceLabel: 'Pool A #1',
        awaySourceLabel: 'Pool A #2',
        matchupLabel: 'Tigers vs Lions'
      }
    ]);
  });

  it('does not require pool-protection override for cross-pool matchups', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 1 }
          },
          resolved: {
            homeLabel: 'Pool A #1',
            awayLabel: 'Bears',
            homeTeamName: null,
            awayTeamName: 'Bears',
            matchupLabel: 'Pool A #1 vs Bears',
            ready: false
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.requiresPoolProtectionOverride).toBe(false);
    expect(plan.poolProtectionConflicts).toEqual([]);
  });

  it('does not require pool-protection override for existing same-pool games outside advancement patches', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'team', teamName: 'Bears' }
          }
        }
      },
      {
        id: 'unrelated-final',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool C', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool C', seed: 2 }
          },
          resolved: {
            homeLabel: 'Wolves',
            awayLabel: 'Hawks',
            homeTeamName: 'Wolves',
            awayTeamName: 'Hawks',
            matchupLabel: 'Wolves vs Hawks',
            ready: true
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });

    expect(plan.skipped).toBe(false);
    expect(plan.patches.map((patch) => patch.gameId)).toEqual(['semi-1']);
    expect(plan.requiresPoolProtectionOverride).toBe(false);
    expect(plan.poolProtectionConflicts).toEqual([]);
  });

  it('carries source pools through game-result slots for pool-protection conflicts', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        status: 'completed',
        homeScore: 2,
        awayScore: 1,
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'pool_seed', poolName: 'Pool B', seed: 1 }
          }
        }
      },
      {
        id: 'final-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'game_result', gameId: 'semi-1', outcome: 'winner' },
            away: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 2 }
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers', 'Lions'],
      poolStandings: {
        'Pool B': [{ teamName: 'Bears' }]
      }
    });

    expect(plan.requiresPoolProtectionOverride).toBe(true);
    expect(plan.poolProtectionConflicts).toEqual([
      expect.objectContaining({
        gameId: 'final-1',
        poolName: 'Pool A',
        matchupLabel: 'Tigers vs Lions'
      })
    ]);
  });
  it('keeps finalized pool-seed slots stable after advancement is saved', () => {
    const games = [
      {
        id: 'semi-1',
        competitionType: 'tournament',
        tournament: {
          slotAssignments: {
            home: { sourceType: 'pool_seed', poolName: 'Pool A', seed: 1 },
            away: { sourceType: 'team', teamName: 'Lions' }
          }
        }
      }
    ];

    const plan = planTournamentPoolAdvancement(games, {
      poolName: 'Pool A',
      ranking: ['Tigers']
    });
    const savedGames = games.map((game) => game.id === 'semi-1'
      ? {
          ...game,
          tournament: {
            ...game.tournament,
            ...plan.patches[0].tournament
          }
        }
      : game);

    expect(plan.patches).toHaveLength(1);
    expect(collectTournamentAdvancementPatches(savedGames)).toEqual([]);
  });
});

describe('saved tournament score ordering', () => {
  const team = teamName => Object.freeze({ sourceType: 'team', teamName });
  const result = outcome => Object.freeze({ sourceType: 'game_result', gameId: 'semi', outcome });
  const row = (id, home, away) => Object.freeze({
    id, competitionType: 'tournament',
    tournament: Object.freeze({ slotAssignments: Object.freeze({ home, away }) })
  });
  const semi = row('semi', team('Host'), team('Visitor'));
  const final = row('final', result('winner'), result('loser'));
  const rematch = row('rematch', result('loser'), result('winner'));
  const read = (input, target = final) => collectTournamentAdvancementPatches(Object.freeze(
    input ? [Object.freeze({ ...semi, status: 'completed', ...input }), target] : [target]
  )).find(patch => patch.gameId === target.id).tournament.resolved;

  it.each([
    [false, ' TEAM-OPPONENT ', 3, 1, 'Visitor', 'Host'],
    [false, 'team-opponent', 1, 4, 'Host', 'Visitor'],
    [false, 'venue', 1, 3, 'Visitor', 'Host'],
    [false, 'venue', 4, 1, 'Host', 'Visitor'],
    [true, 'team-opponent', 1, 3, 'Visitor', 'Host'],
    [true, 'team-opponent', 4, 1, 'Host', 'Visitor'],
    [true, 'venue', 1, 3, 'Visitor', 'Host'],
    [true, 'venue', 4, 1, 'Host', 'Visitor'],
    [undefined, 'team-opponent', 4, 0, 'Host', 'Visitor'],
    [null, 'team-opponent', 4, 0, 'Host', 'Visitor'],
    [false, undefined, 0, 4, 'Visitor', 'Host'],
    [false, 'unknown', 0, 4, 'Visitor', 'Host'],
    [false, 'team-opponent', ' 3 ', '0', 'Visitor', 'Host']
  ])('resolves both references from isHome=%s, order=%s, scores=%s:%s',
    (isHome, scoreOrientation, homeScore, awayScore, winner, loser) => {
      const scores = { isHome, scoreOrientation, homeScore, awayScore, liveStartedAt: 1, opponentStats: {} };
      expect(read(scores)).toMatchObject({ homeTeamName: winner, awayTeamName: loser, ready: true });
      expect(read(scores, rematch)).toMatchObject({ homeTeamName: loser, awayTeamName: winner, ready: true });
    });

  it.each([undefined, null, '', '  ', 'not a score', NaN, Infinity, false, [], {}])(
    'keeps both slots unresolved when either total is invalid (%j)', invalid => {
      for (const [homeScore, awayScore] of [[invalid, 3], [3, invalid]]) {
        expect(read({ homeScore, awayScore })).toMatchObject({
          homeTeamName: null, awayTeamName: null, ready: false, matchupLabel: 'Winner semi vs Loser semi'
        });
      }
    }
  );

  it('does not infer a result for a missing, scheduled or tied game, and re-reads a correction', () => {
    for (const input of [null, { status: 'scheduled', homeScore: 3, awayScore: 1 }, { homeScore: 0, awayScore: 0 }]) {
      expect(read(input)).toMatchObject({ ready: false, matchupLabel: 'Winner semi vs Loser semi' });
    }
    expect(read({ isHome: false, scoreOrientation: 'team-opponent', homeScore: 3, awayScore: 1 }).matchupLabel).toBe('Visitor vs Host');
    expect(read({ isHome: false, scoreOrientation: 'venue', homeScore: 4, awayScore: 1 }).matchupLabel).toBe('Host vs Visitor');
  });
});
