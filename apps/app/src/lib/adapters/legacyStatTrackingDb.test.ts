import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFinishCompletionPlan } from '@legacy/live-tracker-finish.js';
import { collection, db, getCountFromServer, query, where } from '@legacy/firebase.js';
import { countStatEvents } from './legacyStatTrackingDb';

vi.mock('@legacy/firebase.js', () => {
  const documents = new Map<string, Record<string, unknown>[]>();
  return {
    db: documents,
    doc: vi.fn(),
    setDoc: vi.fn(),
    deleteDoc: vi.fn(),
    increment: vi.fn(),
    runTransaction: vi.fn(),
    collection: vi.fn((database: typeof documents, ...path: string[]) => database.get(path.join('/')) ?? []),
    where: vi.fn((field: string, operator: string, value: unknown) => {
      if (operator !== '==') throw new Error('Unexpected operator');
      return (document: Record<string, unknown>) => document[field] === value;
    }),
    query: vi.fn((documents: Record<string, unknown>[], filter: (document: Record<string, unknown>) => boolean) =>
      ({ documents, filter })
    ),
    getCountFromServer: vi.fn(async ({ documents, filter }) => ({
      data: () => ({ count: documents.filter(filter).length })
    }))
  };
});


const events = db as Map<string, Record<string, unknown>[]>;
const path = 'teams/team-a/games/game-a/events';

describe('countStatEvents', () => {
  beforeEach(() => { events.clear(); vi.clearAllMocks(); });

  it('uses the game events path and counts only stat documents from legacy Finish and other writers', async () => {
    const plan = buildFinishCompletionPlan({
      teamId: 'team-a',
      gameId: 'game-a',
      log: [
        { text: 'Voice note', ts: 1 },
        { text: 'Two points', ts: 2, undoData: { type: 'stat', value: 2, statKey: 'pts', playerId: 'p1' } }
      ]
    });
    events.set(path, plan.eventWrites.map((write: { data: Record<string, unknown> }) => write.data));
    expect(await countStatEvents('team-a', 'game-a')).toBe(1);
    expect(collection).toHaveBeenCalledWith(db, 'teams', 'team-a', 'games', 'game-a', 'events');
    expect(where).toHaveBeenCalledWith('type', '==', 'stat');
    expect(query).toHaveBeenCalledWith(collection.mock.results[0].value, where.mock.results[0].value);
    expect(getCountFromServer).toHaveBeenCalledWith(query.mock.results[0].value);
    events.get(path)?.push({ type: 'stat', isOpponent: true }, { type: 'substitution' }, { text: 'No structured type' });
    events.set('teams/team-a/games/game-a/aggregatedStats', [{ type: 'stat' }]);
    events.set('teams/team-a/games/game-a/liveEvents', [{ type: 'stat' }]);
    expect(await countStatEvents('team-a', 'game-a')).toBe(2);
    expect(await countStatEvents('team-a', 'empty')).toBe(0);
  });

  it('has no timestamp requirement or cap and does not count other games', async () => {
    events.set(path, [
      ...Array.from({ length: 60 }, (_, timestamp) => ({ type: 'stat', timestamp })),
      { type: 'stat' }
    ]);
    events.set('teams/team-a/games/game-b/events', [{ type: 'stat' }]);
    expect(await countStatEvents('team-a', 'game-a')).toBe(61);
    expect(await countStatEvents('team-a', 'game-b')).toBe(1);
  });
});
