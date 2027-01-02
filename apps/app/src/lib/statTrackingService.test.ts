import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildTrackerEventDocument } from './statTrackingEvent';
import { createStatTrackingService } from './statTrackingService';

function createDependencies() {
  const deps = {
    db: { name: 'db' } as any,
    doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
    setDoc: vi.fn<(ref: unknown, data: Record<string, unknown>, options?: { merge?: boolean }) => Promise<unknown>>(async () => undefined),
    deleteDoc: vi.fn(async () => undefined),
    increment: vi.fn((value: number) => ({ __increment: value })),
    adjustGameScore: vi.fn(async () => undefined),
    runTransaction: vi.fn(async (_db: unknown, callback: any) => {
      const writes: Promise<unknown>[] = [];
      const result = await callback({
        get: async () => ({ data: () => ({}) }),
        set: (...args: any[]) => { writes.push((deps.setDoc as any)(...args)); }
      });
      await Promise.all(writes);
      return result;
    })
  };
  return deps;
}

describe('statTrackingService', () => {
  it('keeps stat tracking helpers behind typed adapters and the extracted tracker event builder', () => {
    const statTrackingServiceSource = readFileSync('src/lib/statTrackingService.ts', 'utf8');

    expect(statTrackingServiceSource).not.toContain("../../../../js/");
    expect(statTrackingServiceSource).toContain("./adapters/legacyStatTrackingDb");
    expect(statTrackingServiceSource).toContain("./statTrackingEvent");
  });

  it('builds legacy-compatible tracker event documents', () => {
    const event = buildTrackerEventDocument({
      text: '#4 Alex PTS +2',
      clock: '01:20',
      period: 'Q1',
      timestamp: 1718150400000,
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2,
        isOpponent: false
      }
    }, {
      uid: 'coach-1'
    });

    expect(event).toEqual({
      text: '#4 Alex PTS +2',
      gameTime: '01:20',
      period: 'Q1',
      timestamp: 1718150400000,
      type: 'stat',
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      isOpponent: false,
      createdBy: 'coach-1'
    });
  });

  it('adds opponent player metadata to opponent tracker event documents', () => {
    const event = buildTrackerEventDocument({
      text: 'Opponent #9 Taylor GOALS +1',
      period: 'H1',
      timestamp: 1718150400000,
      playerName: 'Taylor Guard',
      playerNumber: '9',
      opponentPlayerPhoto: 'https://img.example/opp-9.png',
      undoData: {
        type: 'stat',
        playerId: 'opp-9',
        statKey: 'GOALS',
        value: 1,
        isOpponent: true
      }
    }, {
      uid: 'coach-1'
    });

    expect(event).toEqual({
      text: 'Opponent #9 Taylor GOALS +1',
      gameTime: '',
      period: 'H1',
      timestamp: 1718150400000,
      type: 'stat',
      playerId: 'opp-9',
      statKey: 'goals',
      value: 1,
      isOpponent: true,
      opponentPlayerName: 'Taylor Guard',
      opponentPlayerNumber: '9',
      opponentPlayerPhoto: 'https://img.example/opp-9.png',
      createdBy: 'coach-1'
    });
  });

  it('records stat events, updates aggregates, and keeps score in sync', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS', 'AST'] },
      initialScore: { homeScore: 10, awayScore: 8 },
      dependencies
    });

    const result = await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +2',
      clock: '01:20',
      period: 'Q1',
      timestamp: 1001,
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2,
        isOpponent: false
      }
    }, {
      uid: 'coach-1',
      email: 'coach@example.com'
    });

    expect(result.eventId).toMatch(/^app-track-/);
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(1, { path: expect.stringContaining('teams/team-1/games/game-1/events/app-track-') }, {
      text: '#4 Alex PTS +2',
      gameTime: '01:20',
      period: 'Q1',
      timestamp: 1001,
      type: 'stat',
      playerId: 'player-1',
      statKey: 'pts',
      value: 2,
      isOpponent: false,
      createdBy: 'coach-1'
    });
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(2, { path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, {
      playerName: 'Alex',
      playerNumber: '4',
      participated: true,
      participationStatus: 'appeared',
      participationSource: 'app-stat-tracker',
      didNotPlay: false,
      stats: {
        pts: { __increment: 2 }
      }
      , liveStatsVersion: 1, liveStatsEpoch: ''
    }, { merge: true });
    expect(dependencies.adjustGameScore).toHaveBeenCalledWith('team-1', 'game-1', {
      homeScore: 2,
      awayScore: 0
    }, {
      uid: 'coach-1',
      email: 'coach@example.com'
    });
    expect(service.getCurrentScore()).toEqual({ homeScore: 12, awayScore: 8 });
    expect(service.getEventLog()).toHaveLength(1);
  });

  it('credits a team-configured custom scoring column, matching js/track-basketball.js and js/live-tracker.js getConfiguredPointsColumn() semantics', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['SCORE', 'REB', 'AST'], scoringColumn: 'SCORE' },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex SCORE +5',
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'SCORE',
        value: 5,
        isOpponent: false
      }
    }, { uid: 'coach-1' });

    expect(service.getCurrentScore()).toEqual({ homeScore: 5, awayScore: 0 });
  });

  it('does not credit the default PTS column as score once a different column is configured as scoringColumn', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS', 'SCORE', 'REB'], scoringColumn: 'SCORE' },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +5',
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 5,
        isOpponent: false
      }
    }, { uid: 'coach-1' });

    expect(service.getCurrentScore()).toEqual({ homeScore: 0, awayScore: 0 });
  });

  it('falls back to the default PTS/POINTS/GOALS scoring keys when scoringColumn does not name a real column', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS', 'REB'], scoringColumn: 'DOES_NOT_EXIST' },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +5',
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 5,
        isOpponent: false
      }
    }, { uid: 'coach-1' });

    expect(service.getCurrentScore()).toEqual({ homeScore: 5, awayScore: 0 });
  });

  it('accepts legacy custom stat column keys with punctuation', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['3-Pt', 'FG%'] },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });

    const result = await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex 3-Pt +1',
      playerName: 'Alex',
      playerNumber: '4',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: '3-Pt',
        value: 1,
        isOpponent: false
      }
    }, {
      uid: 'coach-1'
    });

    expect(result.aggregateStatKey).toBe('3-pt');
    expect(dependencies.setDoc).toHaveBeenCalledWith({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, expect.objectContaining({
      stats: {
        '3pt': { __increment: 1 }
      }
    }), { merge: true });
  });

  it('undoes the last event by reversing aggregates before deleting the event doc and restoring score', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS', 'AST'] },
      initialScore: { homeScore: 10, awayScore: 8 },
      dependencies
    });
    const user = { uid: 'coach-1', email: 'coach@example.com' };

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +2',
      clock: '01:20',
      period: 'Q1',
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2,
        isOpponent: false
      }
    }, user);

    dependencies.setDoc.mockClear();
    dependencies.adjustGameScore.mockClear();

    const undone = await service.undoLastEvent('team-1', 'game-1', user);

    expect(undone?.event.playerId).toBe('player-1');
    expect(dependencies.setDoc).toHaveBeenCalledWith({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, expect.objectContaining({
      stats: {
        pts: { __increment: -2 }
      }
    }), { merge: true });
    // Undo reverses the +2 home delta with an equal-and-opposite delta.
    expect(dependencies.adjustGameScore).toHaveBeenCalledWith('team-1', 'game-1', {
      homeScore: -2,
      awayScore: 0
    }, user);
    expect(dependencies.deleteDoc).toHaveBeenCalledWith({ path: expect.stringContaining('teams/team-1/games/game-1/events/app-track-') });
    expect(dependencies.setDoc.mock.invocationCallOrder[0]).toBeLessThan(dependencies.deleteDoc.mock.invocationCallOrder[0]);
    expect(dependencies.adjustGameScore.mock.invocationCallOrder[0]).toBeLessThan(dependencies.deleteDoc.mock.invocationCallOrder[0]);
    expect(service.getCurrentScore()).toEqual({ homeScore: 10, awayScore: 8 });
    expect(service.getEventLog()).toHaveLength(0);
    expect(await service.undoLastEvent('team-1', 'game-1', user)).toBeNull();
  });

  it('steps backward through standard tracker scoring events one undo at a time', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS'] },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });
    const user = { uid: 'coach-1' };

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +2',
      playerName: 'Alex',
      playerNumber: '4',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2
      }
    }, user);
    await service.recordEvent('team-1', 'game-1', {
      text: '#12 Sam PTS +3',
      playerName: 'Sam',
      playerNumber: '12',
      undoData: {
        type: 'stat',
        playerId: 'player-2',
        statKey: 'PTS',
        value: 3
      }
    }, user);

    expect(service.getCurrentScore()).toEqual({ homeScore: 5, awayScore: 0 });
    expect(service.getEventLog().map((entry) => entry.playerName)).toEqual(['Alex', 'Sam']);

    const firstUndo = await service.undoLastEvent('team-1', 'game-1', user);
    expect(firstUndo?.playerName).toBe('Sam');
    expect(service.getCurrentScore()).toEqual({ homeScore: 2, awayScore: 0 });
    expect(service.getEventLog().map((entry) => entry.playerName)).toEqual(['Alex']);

    const secondUndo = await service.undoLastEvent('team-1', 'game-1', user);
    expect(secondUndo?.playerName).toBe('Alex');
    expect(service.getCurrentScore()).toEqual({ homeScore: 0, awayScore: 0 });
    expect(service.getEventLog()).toEqual([]);
  });

  it('hydrates a restored tracker log so undo can revert the last app session event', async () => {
    const dependencies = createDependencies();
    const user = { uid: 'coach-1' };
    const service = createStatTrackingService({
      statConfig: { columns: ['GOALS'] },
      initialScore: { homeScore: 2, awayScore: 0 },
      initialEventLog: [{
        eventId: 'restored-event-1',
        event: {
          text: '#4 Alex GOALS +1',
          gameTime: '',
          period: 'H1',
          timestamp: 2001,
          type: 'stat',
          playerId: 'player-1',
          statKey: 'goals',
          value: 1,
          isOpponent: false,
          createdBy: 'coach-1'
        },
        scoreBefore: { homeScore: 1, awayScore: 0 },
        scoreAfter: { homeScore: 2, awayScore: 0 },
        aggregateStatKey: 'GOALS',
        aggregateDelta: 1,
        aggregatePlayerId: 'player-1',
        isOpponent: false,
        opponentStatsEntryId: null,
        opponentStatsEntryBefore: null,
        opponentStatsEntryAfter: null,
        playerName: 'Alex',
        playerNumber: '4'
      }],
      dependencies
    });

    expect(service.getCurrentScore()).toEqual({ homeScore: 2, awayScore: 0 });
    expect(service.getEventLog()).toHaveLength(1);

    const undone = await service.undoLastEvent('team-1', 'game-1', user);

    expect(undone?.eventId).toBe('restored-event-1');
    expect(dependencies.setDoc).toHaveBeenCalledWith({ path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, expect.objectContaining({
      stats: {
        goals: { __increment: -1 }
      }
    }), { merge: true });
    expect(dependencies.adjustGameScore).toHaveBeenCalledWith('team-1', 'game-1', {
      homeScore: -1,
      awayScore: 0
    }, user);
    expect(dependencies.deleteDoc).toHaveBeenCalledWith({ path: 'teams/team-1/games/game-1/events/restored-event-1' });
    expect(service.getCurrentScore()).toEqual({ homeScore: 1, awayScore: 0 });
    expect(service.getEventLog()).toEqual([]);
  });

  it('rejects unknown stat columns before writing', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS', 'AST'] },
      dependencies
    });

    await expect(service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex BLK +1',
      clock: '01:20',
      period: 'Q1',
      playerName: 'Alex',
      playerNumber: '4',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'BLK',
        value: 1,
        isOpponent: false
      }
    }, {
      uid: 'coach-1'
    })).rejects.toThrow('Unknown stat column key: blk');

    expect(dependencies.setDoc).not.toHaveBeenCalled();
    expect(dependencies.adjustGameScore).not.toHaveBeenCalled();
  });

  it('routes private stat definitions to privatePlayerStats while preserving participation', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: {
        columns: ['PTS'],
        statDefinitions: [
          { id: 'notes', scope: 'player', visibility: 'private' }
        ]
      },
      dependencies
    });

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex NOTES +1',
      clock: '01:20',
      period: 'Q1',
      playerName: 'Alex',
      playerNumber: '4',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'notes',
        value: 1,
        isOpponent: false
      }
    }, {
      uid: 'coach-1'
    });

    expect(dependencies.setDoc).toHaveBeenNthCalledWith(1, { path: expect.stringContaining('/events/app-track-') }, expect.any(Object));
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(2, { path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, {
      playerName: 'Alex',
      playerNumber: '4',
      participated: true,
      participationStatus: 'appeared',
      participationSource: 'app-stat-tracker',
      didNotPlay: false, stats: {}, liveStatsVersion: 1, liveStatsEpoch: ''
    }, { mergeFields: ['playerName', 'playerNumber', 'participated', 'participationStatus', 'participationSource', 'didNotPlay', 'stats', 'liveStatsVersion', 'liveStatsEpoch'] });
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(3, { path: 'teams/team-1/games/game-1/privatePlayerStats/player-1' }, expect.objectContaining({
      stats: {
        notes: { __increment: 1 }
      }
    }), { merge: true });
  });

  it('cleans up the event document when aggregate writes fail during record', async () => {
    const dependencies = createDependencies();
    dependencies.setDoc
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('aggregate failed'));
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS'] },
      dependencies
    });

    await expect(service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +2',
      clock: '01:20',
      period: 'Q1',
      playerName: 'Alex',
      playerNumber: '4',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2,
        isOpponent: false
      }
    }, {
      uid: 'coach-1'
    })).rejects.toThrow('aggregate failed');

    expect(dependencies.deleteDoc).toHaveBeenCalledWith({ path: expect.stringContaining('teams/team-1/games/game-1/events/app-track-') });
    expect(dependencies.adjustGameScore).not.toHaveBeenCalled();
    expect(service.getEventLog()).toHaveLength(0);
  });

  it('restores aggregate and score state if undo fails to delete the event document', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS'] },
      initialScore: { homeScore: 10, awayScore: 8 },
      dependencies
    });
    const user = { uid: 'coach-1' };

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +2',
      clock: '01:20',
      period: 'Q1',
      playerName: 'Alex',
      playerNumber: '4',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2,
        isOpponent: false
      }
    }, user);

    dependencies.setDoc.mockClear();
    dependencies.adjustGameScore.mockClear();
    dependencies.deleteDoc.mockRejectedValueOnce(new Error('delete failed'));

    await expect(service.undoLastEvent('team-1', 'game-1', user)).rejects.toThrow('delete failed');

    expect(dependencies.setDoc).toHaveBeenNthCalledWith(1, { path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, expect.objectContaining({
      stats: {
        pts: { __increment: -2 }
      }
    }), { merge: true });
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(2, { path: 'teams/team-1/games/game-1/aggregatedStats/player-1' }, expect.objectContaining({
      stats: {
        pts: { __increment: 2 }
      }
    }), { merge: true });
    // Undo applies the reversing delta, then the failed delete rolls it back with
    // the original delta.
    expect(dependencies.adjustGameScore).toHaveBeenNthCalledWith(1, 'team-1', 'game-1', {
      homeScore: -2,
      awayScore: 0
    }, user);
    expect(dependencies.adjustGameScore).toHaveBeenNthCalledWith(2, 'team-1', 'game-1', {
      homeScore: 2,
      awayScore: 0
    }, user);
    expect(service.getCurrentScore()).toEqual({ homeScore: 12, awayScore: 8 });
    expect(service.getEventLog()).toHaveLength(1);
  });

  it('records linked opponent stat entries and updates the requested opponent score side', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS', 'AST'] },
      initialScore: { homeScore: 10, awayScore: 8 },
      dependencies
    });

    const result = await service.recordEvent('team-1', 'game-1', {
      text: 'Opponent #9 Taylor PTS +3',
      clock: '01:20',
      period: 'Q1',
      playerName: 'Taylor Guard',
      playerNumber: '9',
      opponentPlayerPhoto: 'https://img.example/opp-9.png',
      opponentStatsEntryId: 'opp-9',
      opponentStatsEntryBefore: {
        name: 'Taylor Guard',
        number: '9',
        playerId: 'opp-9',
        photoUrl: 'https://img.example/opp-9.png',
        pts: 0,
        ast: 0,
        fouls: 0
      },
      opponentStatsEntryAfter: {
        name: 'Taylor Guard',
        number: '9',
        playerId: 'opp-9',
        photoUrl: 'https://img.example/opp-9.png',
        pts: 3,
        ast: 0,
        fouls: 0
      },
      teamSide: 'away',
      undoData: {
        type: 'stat',
        playerId: 'opp-9',
        statKey: 'PTS',
        value: 3,
        isOpponent: true
      }
    }, {
      uid: 'coach-1'
    });

    expect(result.opponentStatsEntryId).toBe('opp-9');
    expect(result.opponentStatsEntryAfter).toEqual({
      name: 'Taylor Guard',
      number: '9',
      playerId: 'opp-9',
      photoUrl: 'https://img.example/opp-9.png',
      pts: 3,
      ast: 0,
      fouls: 0
    });
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(1, { path: expect.stringContaining('teams/team-1/games/game-1/events/app-track-') }, expect.objectContaining({
      isOpponent: true,
      opponentPlayerName: 'Taylor Guard',
      opponentPlayerNumber: '9',
      opponentPlayerPhoto: 'https://img.example/opp-9.png'
    }));
    expect(dependencies.setDoc).toHaveBeenNthCalledWith(2, { path: 'teams/team-1/games/game-1' }, {
      opponentStats: {
        'opp-9': {
          name: 'Taylor Guard',
          number: '9',
          playerId: 'opp-9',
          photoUrl: 'https://img.example/opp-9.png',
          pts: 3
        }
      }
    }, { merge: true });
    expect(dependencies.adjustGameScore).toHaveBeenCalledWith('team-1', 'game-1', {
      homeScore: 0,
      awayScore: 3
    }, {
      uid: 'coach-1'
    });
    expect(service.getCurrentScore()).toEqual({ homeScore: 10, awayScore: 11 });
  });

  it('records unlinked opponent stat entries with anonymous player metadata', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['GOALS'] },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });

    await service.recordEvent('team-1', 'game-1', {
      text: 'Opponent Wolves GOALS +1',
      playerName: 'Wolves',
      opponentStatsEntryId: 'opponent',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'opponent',
        statKey: 'GOALS',
        value: 1,
        isOpponent: true
      }
    }, {
      uid: 'coach-1'
    });

    expect(dependencies.setDoc).toHaveBeenNthCalledWith(2, { path: 'teams/team-1/games/game-1' }, {
      opponentStats: {
        opponent: {
          name: 'Wolves',
          number: '',
          playerId: null,
          photoUrl: '',
          goals: 1
        }
      }
    }, { merge: true });
    expect(dependencies.adjustGameScore).toHaveBeenCalledWith('team-1', 'game-1', {
      homeScore: 1,
      awayScore: 0
    }, {
      uid: 'coach-1'
    });
  });

  it('undoes opponent scoring by restoring opponentStats without writing player aggregates', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS'] },
      initialScore: { homeScore: 10, awayScore: 8 },
      dependencies
    });
    const user = { uid: 'coach-1' };

    await service.recordEvent('team-1', 'game-1', {
      text: 'Opponent PTS +2',
      clock: '00:45',
      period: 'Q2',
      playerName: 'Opponent',
      opponentStatsEntryId: 'opponent',
      opponentStatsEntryBefore: {
        name: 'Opponent',
        number: '',
        playerId: null,
        photoUrl: '',
        pts: 0,
        fouls: 0
      },
      opponentStatsEntryAfter: {
        name: 'Opponent',
        number: '',
        playerId: null,
        photoUrl: '',
        pts: 2,
        fouls: 0
      },
      teamSide: 'away',
      undoData: {
        type: 'stat',
        playerId: 'opponent',
        statKey: 'PTS',
        value: 2,
        isOpponent: true
      }
    }, user);

    expect(dependencies.setDoc).toHaveBeenCalledTimes(2);
    expect(dependencies.setDoc).not.toHaveBeenCalledWith(expect.objectContaining({
      path: expect.stringContaining('/aggregatedStats/')
    }), expect.anything(), expect.anything());
    expect(service.getCurrentScore()).toEqual({ homeScore: 10, awayScore: 10 });

    dependencies.setDoc.mockClear();
    dependencies.adjustGameScore.mockClear();
    const undone = await service.undoLastEvent('team-1', 'game-1', user);

    expect(undone?.isOpponent).toBe(true);
    expect(dependencies.setDoc).toHaveBeenCalledWith({ path: 'teams/team-1/games/game-1' }, {
      opponentStats: {
        opponent: {
          pts: 0
        }
      }
    }, { merge: true });
    expect(dependencies.adjustGameScore).toHaveBeenCalledWith('team-1', 'game-1', {
      homeScore: 0,
      awayScore: -2
    }, user);
    expect(service.getCurrentScore()).toEqual({ homeScore: 10, awayScore: 8 });
  });

  it('reconciles interleaved own and opponent scoring through sequential undos', async () => {
    const dependencies = createDependencies();
    const service = createStatTrackingService({
      statConfig: { columns: ['PTS'] },
      initialScore: { homeScore: 0, awayScore: 0 },
      dependencies
    });
    const user = { uid: 'coach-1' };

    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +2',
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 2,
        isOpponent: false
      }
    }, user);
    await service.recordEvent('team-1', 'game-1', {
      text: 'Opponent PTS +3',
      playerName: 'Opponent',
      opponentStatsEntryId: 'opponent',
      opponentStatsEntryBefore: {
        name: 'Opponent',
        number: '',
        playerId: null,
        photoUrl: '',
        pts: 0,
        fouls: 0
      },
      opponentStatsEntryAfter: {
        name: 'Opponent',
        number: '',
        playerId: null,
        photoUrl: '',
        pts: 3,
        fouls: 0
      },
      teamSide: 'away',
      undoData: {
        type: 'stat',
        playerId: 'opponent',
        statKey: 'PTS',
        value: 3,
        isOpponent: true
      }
    }, user);
    await service.recordEvent('team-1', 'game-1', {
      text: '#4 Alex PTS +1',
      playerName: 'Alex',
      playerNumber: '4',
      teamSide: 'home',
      undoData: {
        type: 'stat',
        playerId: 'player-1',
        statKey: 'PTS',
        value: 1,
        isOpponent: false
      }
    }, user);

    expect(service.getCurrentScore()).toEqual({ homeScore: 3, awayScore: 3 });

    await service.undoLastEvent('team-1', 'game-1', user);
    expect(service.getCurrentScore()).toEqual({ homeScore: 2, awayScore: 3 });

    await service.undoLastEvent('team-1', 'game-1', user);
    expect(service.getCurrentScore()).toEqual({ homeScore: 2, awayScore: 0 });

    await service.undoLastEvent('team-1', 'game-1', user);
    expect(service.getCurrentScore()).toEqual({ homeScore: 0, awayScore: 0 });
  });

  it('keeps the persisted score correct when two devices track the same game (regression for #3419)', async () => {
    // Shared "server" score that the delta-applying adjustGameScore mutates, the way
    // adjustGameScore()'s Firestore transaction applies each delta to the authoritative
    // value. Before the fix, each device wrote an absolute client-local score and the
    // last writer clobbered the other's points.
    const serverScore = { homeScore: 0, awayScore: 0 };
    const adjustGameScore = vi.fn(async (_teamId: string, _gameId: string, delta: { homeScore: number; awayScore: number }) => {
      serverScore.homeScore = Math.max(0, serverScore.homeScore + delta.homeScore);
      serverScore.awayScore = Math.max(0, serverScore.awayScore + delta.awayScore);
      return { ...serverScore };
    });

    function createDevice() {
      return createStatTrackingService({
        statConfig: { columns: ['PTS'] },
        initialScore: { homeScore: 0, awayScore: 0 },
        dependencies: {
          ...createDependencies(),
          db: { name: 'db' } as any,
          doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
          setDoc: vi.fn(async () => undefined),
          deleteDoc: vi.fn(async () => undefined),
          increment: vi.fn((value: number) => ({ __increment: value })),
          adjustGameScore
        }
      });
    }

    const deviceA = createDevice();
    const deviceB = createDevice();
    const user = { uid: 'coach-1' };

    const madeBasket = (playerId: string) => ({
      text: `${playerId} PTS +2`,
      playerName: 'Player',
      playerNumber: '4',
      teamSide: 'home' as const,
      undoData: { type: 'stat' as const, playerId, statKey: 'PTS', value: 2, isOpponent: false }
    });

    // Device A scores 3 baskets (6), device B scores 2 (4), interleaved.
    await deviceA.recordEvent('team-1', 'game-1', madeBasket('a1'), user);
    await deviceB.recordEvent('team-1', 'game-1', madeBasket('b1'), user);
    await deviceA.recordEvent('team-1', 'game-1', madeBasket('a2'), user);
    await deviceB.recordEvent('team-1', 'game-1', madeBasket('b2'), user);
    await deviceA.recordEvent('team-1', 'game-1', madeBasket('a3'), user);

    // 5 made baskets * 2 = 10. Absolute writes would have clobbered to 6 (device A's
    // last local value) or 4 (device B's).
    expect(serverScore).toEqual({ homeScore: 10, awayScore: 0 });
  });
});

it('keeps the literal selected key through record, old-session Undo, and both compensation paths', async () => {
  const dependencies = createDependencies();
  const game = { path: 'teams/t/games/g' };
  const user = { uid: 'owner' };
  const statConfig = { columns: ['rating.net', 'DIFF'], scoringColumn: 'rating.net' };
  const tracker = createStatTrackingService({ dependencies, statConfig, initialScore: { homeScore: 7, awayScore: 4 } });
  const before = { name: 'Opponent fixture', number: '', playerId: 'rival', photoUrl: '', 'rating.net': -0.5, diff: -2.75 };
  const input = {
    text: 'Rating +1', teamSide: 'away' as const, opponentStatsEntryId: ' legacy.row ',
    opponentStatsEntryExists: true, opponentStatsEntryBefore: before,
    opponentStatsEntryAfter: { ...before, 'rating.net': 0.5 },
    undoData: { type: 'stat', statKey: 'rating.net', value: 1, playerId: 'rival', isOpponent: true }
  };
  const patches = () => dependencies.setDoc.mock.calls.filter(([ref]) => (ref as { path: string }).path === game.path);
  const countPatch = (count: number) => [game, { opponentStats: { ' legacy.row ': { 'rating.net': count } } }, { merge: true }];

  dependencies.adjustGameScore.mockRejectedValueOnce(new Error('Cannot update score'));
  await expect(tracker.recordEvent('t', 'g', input, user)).rejects.toThrow('Cannot update score');
  expect(patches()).toEqual([countPatch(0.5), countPatch(-0.5)]);
  expect(tracker.getEventLog()).toEqual([]);
  expect(dependencies.deleteDoc).toHaveBeenCalledTimes(1);

  const entry = await tracker.recordEvent('t', 'g', input, user);
  expect(entry.opponentStatsEntryBefore).toMatchObject({ diff: -2.75, 'rating.net': -0.5 });
  const reopened = createStatTrackingService({
    dependencies, statConfig,
    initialEventLog: [{
      ...entry, aggregateStatKey: null,
      opponentStatsEntryBefore: { ...before, diff: 0 }, opponentStatsEntryAfter: { ...input.opponentStatsEntryAfter, diff: 0 }
    }]
  });
  dependencies.deleteDoc.mockRejectedValueOnce(new Error('Denied deletion'));
  await expect(reopened.undoLastEvent('t', 'g', user)).rejects.toThrow('Denied deletion');
  expect(patches().slice(-2)).toEqual([countPatch(-0.5), countPatch(0.5)]);
  expect(reopened.getEventLog()).toHaveLength(1);
  expect(reopened.getCurrentScore()).toEqual({ homeScore: 7, awayScore: 5 });
  await reopened.undoLastEvent('t', 'g', user);
  expect(patches().slice(-1)[0]).toEqual(countPatch(-0.5));
  expect(reopened.getCurrentScore()).toEqual({ homeScore: 7, awayScore: 4 });
  expect(reopened.getEventLog()).toEqual([]);
});

it.each(['event', 'aggregate', 'undo-delete'] as const)(
  'stops successive writes or compensation once the operation loses ownership at %s',
  async boundary => {
    const dependencies = createDependencies();
    let uid = 'owner';
    const user = { uid };
    const tracker = createStatTrackingService({
      dependencies, statConfig: { columns: ['PTS'] },
      beginOperation: caller => () => {
        if (uid !== caller.uid) throw new Error('Account changed');
      }
    });
    const input = { text: 'PTS +1', undoData: { type: 'stat', statKey: 'pts', value: 1, playerId: 'p' } };
    if (boundary === 'event') {
      dependencies.setDoc.mockImplementationOnce(async () => { uid = 'replacement'; });
    } else if (boundary === 'aggregate') {
      dependencies.runTransaction.mockImplementationOnce(async (_db, callback) => callback({
        get: async () => { uid = 'replacement'; return { data: () => ({}) }; },
        set: dependencies.setDoc
      }));
    } else {
      await tracker.recordEvent('t', 'g', input, user);
      dependencies.setDoc.mockClear();
      dependencies.adjustGameScore.mockClear();
      dependencies.deleteDoc.mockImplementationOnce(async () => { uid = 'replacement'; throw new Error('Delete failed'); });
      await expect(tracker.undoLastEvent('t', 'g', user)).rejects.toThrow('Account changed');
      expect(dependencies.setDoc).toHaveBeenCalledTimes(1); // The original undo aggregate, no compensation.
      expect(dependencies.adjustGameScore).toHaveBeenCalledTimes(1);
      expect(tracker.getEventLog()).toHaveLength(1);
      return;
    }
    await expect(tracker.recordEvent('t', 'g', input, user)).rejects.toThrow('Account changed');
    expect(dependencies.setDoc).toHaveBeenCalledTimes(1); // Event only.
    expect(dependencies.adjustGameScore).not.toHaveBeenCalled();
    expect(dependencies.deleteDoc).not.toHaveBeenCalled();
    expect(tracker.getEventLog()).toHaveLength(0);
  }
);
