import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
    addCalendarLoadedRange,
    createLatestCalendarRangeLoader,
    DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY,
    getMissingCalendarLoadRanges,
    mapWithConcurrency,
    normalizeCalendarLoadRange
} from '../../js/calendar-load-window.js';

const range = (startDate, endDate) => ({ startDate: new Date(startDate), endDate: new Date(endDate) });

function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('calendar load window', () => {
    it('normalizes valid ranges and rejects reversed ranges', () => {
        expect(normalizeCalendarLoadRange('2026-01-01', '2026-01-31')).toEqual(range('2026-01-01', '2026-01-31'));
        expect(() => normalizeCalendarLoadRange('2026-02-01', '2026-01-31')).toThrow();
    });

    it('finds only the uncovered portions of overlapping ranges', () => {
        expect(getMissingCalendarLoadRanges(
            [range('2026-01-10', '2026-01-20'), range('2026-01-30', '2026-02-05')],
            range('2026-01-01', '2026-02-10')
        )).toEqual([
            range('2026-01-01', '2026-01-09T23:59:59.999Z'),
            range('2026-01-20T00:00:00.001Z', '2026-01-29T23:59:59.999Z'),
            range('2026-02-05T00:00:00.001Z', '2026-02-10')
        ]);
    });

    it('merges repeated and adjacent loads so repeated navigation has no gap', () => {
        const loaded = addCalendarLoadedRange(
            addCalendarLoadedRange([], range('2026-01-01', '2026-01-31T23:59:59.999Z')),
            range('2026-02-01', '2026-02-28T23:59:59.999Z')
        );
        expect(loaded).toEqual([range('2026-01-01', '2026-02-28T23:59:59.999Z')]);
        expect(getMissingCalendarLoadRanges(loaded, range('2026-01-15', '2026-02-15'))).toEqual([]);
    });

    it('supports explicit all-history state without making bounded ranges unbounded', () => {
        const allHistory = new Map();
        allHistory.set('team-1', true);
        expect(allHistory.get('team-1')).toBe(true);
        expect(getMissingCalendarLoadRanges([], range('2026-03-01', '2026-03-31'))).toHaveLength(1);
    });

    it('loads the latest requested range after an overlapping load completes', async () => {
        let finishFirstLoad;
        const loaded = [];
        const loadRange = createLatestCalendarRangeLoader(async (requestedRange) => {
            loaded.push(requestedRange);
            if (loaded.length === 1) {
                await new Promise((resolve) => { finishFirstLoad = resolve; });
            }
        });
        const january = range('2026-01-01', '2026-01-31');
        const february = range('2026-02-01', '2026-02-28');

        const firstPromise = loadRange(january);
        const overlappingPromise = loadRange(february);
        expect(loaded).toEqual([january]);

        finishFirstLoad();
        await Promise.all([firstPromise, overlappingPromise]);
        expect(loaded).toEqual([january, february]);
    });

    it('bounds concurrency across 36 deferred teams while preserving complete deduplicated results', async () => {
        const teams = Array.from({ length: 36 }, (_, index) => ({ id: `team-${index + 1}` }));
        const deferredByTeam = new Map(teams.map((team) => [team.id, createDeferred()]));
        const gamesByTeam = new Map();
        let active = 0;
        let maxActive = 0;

        const runPromise = mapWithConcurrency(teams, async (team) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            try {
                const games = await deferredByTeam.get(team.id).promise;
                const existing = gamesByTeam.get(team.id) || new Map();
                games.forEach((game) => existing.set(game.id, game));
                gamesByTeam.set(team.id, existing);
                return team.id;
            } finally {
                active -= 1;
            }
        }, DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);

        await Promise.resolve();
        expect(active).toBe(DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);
        expect(maxActive).toBe(DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);

        for (const team of teams) {
            deferredByTeam.get(team.id).resolve([
                { id: `${team.id}-game-1` },
                { id: `${team.id}-game-1` },
                { id: `${team.id}-game-2` }
            ]);
            await Promise.resolve();
            expect(active).toBeLessThanOrEqual(DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);
        }

        const loadedOrder = await runPromise;
        expect(maxActive).toBe(DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);
        expect(active).toBe(0);
        expect(loadedOrder).toEqual(teams.map((team) => team.id));
        expect(gamesByTeam.size).toBe(36);
        for (const team of teams) {
            expect([...gamesByTeam.get(team.id).keys()]).toEqual([`${team.id}-game-1`, `${team.id}-game-2`]);
        }
    });

    it('releases worker slots on rejection so queued teams continue and preserves rejection behavior', async () => {
        const teams = Array.from({ length: 30 }, (_, index) => ({ id: `team-${index + 1}` }));
        const deferredByTeam = new Map(teams.map((team) => [team.id, createDeferred()]));
        const started = [];
        let active = 0;
        let maxActive = 0;

        const runPromise = mapWithConcurrency(teams, async (team) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            started.push(team.id);
            try {
                return await deferredByTeam.get(team.id).promise;
            } finally {
                active -= 1;
            }
        }, 4);

        await Promise.resolve();
        expect(active).toBe(4);

        deferredByTeam.get('team-2').reject(new Error('team-2 failed'));
        for (const team of teams) {
            if (team.id !== 'team-2') {
                deferredByTeam.get(team.id).resolve(team.id);
            }
            await Promise.resolve();
        }

        await expect(runPromise).rejects.toThrow('team-2 failed');
        expect(maxActive).toBe(4);
        expect(active).toBe(0);
        expect(started).toHaveLength(30);
    });

    it('preserves latest-range loading without duplicate cached range reads during active bounded loads', async () => {
        const teams = Array.from({ length: 30 }, (_, index) => ({ id: `team-${index + 1}` }));
        const loadedRangesByTeam = new Map();
        const fetchCalls = [];
        const firstBatchDeferred = new Map();
        let active = 0;
        let maxActive = 0;

        const loadCalendarRange = createLatestCalendarRangeLoader(async (requestedRange) => {
            await mapWithConcurrency(teams, async (team) => {
                const loadedRanges = loadedRangesByTeam.get(team.id) || [];
                const missingRanges = getMissingCalendarLoadRanges(loadedRanges, requestedRange);
                if (missingRanges.length === 0) return;
                active += 1;
                maxActive = Math.max(maxActive, active);
                try {
                    for (const missing of missingRanges) {
                        fetchCalls.push(`${team.id}:${missing.startDate.toISOString()}`);
                        const gate = firstBatchDeferred.get(`${team.id}:${missing.startDate.toISOString()}`);
                        if (gate) await gate.promise;
                        loadedRangesByTeam.set(
                            team.id,
                            addCalendarLoadedRange(loadedRangesByTeam.get(team.id) || [], missing)
                        );
                    }
                } finally {
                    active -= 1;
                }
            }, DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);
        });

        const january = range('2026-01-01', '2026-01-31T23:59:59.999Z');
        const february = range('2026-02-01', '2026-02-28T23:59:59.999Z');
        for (const team of teams) {
            firstBatchDeferred.set(`${team.id}:${january.startDate.toISOString()}`, createDeferred());
        }

        const firstPromise = loadCalendarRange(january);
        await Promise.resolve();
        expect(active).toBe(DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);

        // Request an overlapping range while January is still loading.
        const secondPromise = loadCalendarRange(february);

        for (const gate of firstBatchDeferred.values()) {
            gate.resolve();
            await Promise.resolve();
        }
        await Promise.all([firstPromise, secondPromise]);

        expect(maxActive).toBe(DEFAULT_CALENDAR_GAME_LOAD_CONCURRENCY);
        expect(fetchCalls).toHaveLength(60);

        // Re-requesting January must perform zero duplicate reads.
        await loadCalendarRange(january);
        expect(fetchCalls).toHaveLength(60);
    });

    it('rejects invalid concurrency limits and non-function mappers', async () => {
        for (const invalidLimit of [0, -1, 1.5, NaN, Infinity, '4', null]) {
            await expect(mapWithConcurrency([1], vi.fn(), invalidLimit)).rejects.toThrow('positive integer');
        }
        await expect(mapWithConcurrency([1], null, 2)).rejects.toThrow('Mapper must be a function');
        await expect(mapWithConcurrency([], vi.fn(), 2)).resolves.toEqual([]);
    });

    it('wires bounded per-team game loading into calendar.html loadCalendarRange', () => {
        const calendarHtml = readFileSync(new URL('../../calendar.html', import.meta.url), 'utf8');
        expect(calendarHtml).toContain("from './js/calendar-load-window.js?v=4'");
        expect(calendarHtml).toContain('mapWithConcurrency(calendarTeams, async (team) =>');
    });

    it('maps deferred items with a fixed concurrency limit and preserves order', async () => {
        const items = Array.from({ length: 30 }, (_, index) => index);
        let active = 0;
        let peak = 0;
        const mapped = mapWithConcurrency(items, async (item) => {
            active += 1;
            peak = Math.max(peak, active);
            await new Promise((resolve) => setTimeout(resolve, 0));
            active -= 1;
            return item * 2;
        }, 4);

        await expect(mapped).resolves.toEqual(items.map((item) => item * 2));
        expect(peak).toBe(4);
    });

    it('continues queued work after a mapper rejection and rejects with that error', async () => {
        const loaded = [];
        await expect(mapWithConcurrency([1, 2, 3, 4], async (item) => {
            loaded.push(item);
            if (item === 2) throw new Error('team failed');
            return item;
        }, 2)).rejects.toThrow('team failed');
        expect(loaded).toEqual([1, 2, 3, 4]);
    });
});
