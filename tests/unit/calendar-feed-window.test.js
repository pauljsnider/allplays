import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
    CALENDAR_FEED_LOOKAHEAD_DAYS,
    CALENDAR_FEED_LOOKBACK_DAYS,
    CALENDAR_FEED_MAX_RECURRING_MASTERS,
    buildCalendarFeedGamesQuery,
    buildCalendarFeedRecurringMastersQuery,
    buildRecurringMastersOverflowLogContext,
    getCalendarFeedDateWindow,
    isCalendarFeedRecurringMastersOverflow,
    normalizeCalendarFeedRecurringMastersLimit
} = require('../../functions/calendar-feed-window-core.cjs');

describe('calendar feed game query window', () => {
    it('keeps recent history and one future season in a bounded window', () => {
        const { start, end } = getCalendarFeedDateWindow(new Date('2026-07-11T12:00:00.000Z'));

        expect(CALENDAR_FEED_LOOKBACK_DAYS).toBe(90);
        expect(CALENDAR_FEED_LOOKAHEAD_DAYS).toBe(365);
        expect(start.toISOString()).toBe('2026-04-12T12:00:00.000Z');
        expect(end.toISOString()).toBe('2027-07-11T12:00:00.000Z');
    });

    it('applies inclusive date bounds before ordering the games query', () => {
        const query = {
            where: vi.fn(),
            orderBy: vi.fn()
        };
        query.where.mockReturnValue(query);
        query.orderBy.mockReturnValue(query);

        const result = buildCalendarFeedGamesQuery(query, {
            now: new Date('2026-07-11T12:00:00.000Z')
        });

        expect(query.where).toHaveBeenNthCalledWith(1, 'date', '>=', new Date('2026-04-12T12:00:00.000Z'));
        expect(query.where).toHaveBeenNthCalledWith(2, 'date', '<=', new Date('2027-07-11T12:00:00.000Z'));
        expect(query.orderBy).toHaveBeenCalledWith('date');
        expect(result).toBe(query);
    });

    it('loads recurring masters independently of original start date with a max + 1 overflow probe', () => {
        const query = {
            where: vi.fn(),
            limit: vi.fn()
        };
        query.where.mockReturnValue(query);
        query.limit.mockReturnValue(query);

        const result = buildCalendarFeedRecurringMastersQuery(query);

        expect(CALENDAR_FEED_MAX_RECURRING_MASTERS).toBe(200);
        expect(query.where).toHaveBeenCalledWith('isSeriesMaster', '==', true);
        expect(query.limit).toHaveBeenCalledWith(CALENDAR_FEED_MAX_RECURRING_MASTERS + 1);
        expect(result).toBe(query);
    });

    it('supports custom positive recurring-master limits and detects exact-limit vs overflow snapshots', () => {
        const query = {
            where: vi.fn(),
            limit: vi.fn()
        };
        query.where.mockReturnValue(query);
        query.limit.mockReturnValue(query);

        buildCalendarFeedRecurringMastersQuery(query, { maxRecurringMasters: 25 });
        expect(query.limit).toHaveBeenCalledWith(26);

        expect(isCalendarFeedRecurringMastersOverflow({ docs: new Array(25).fill({}) }, { maxRecurringMasters: 25 })).toBe(false);
        expect(isCalendarFeedRecurringMastersOverflow({ docs: new Array(26).fill({}) }, { maxRecurringMasters: 25 })).toBe(true);
        expect(buildRecurringMastersOverflowLogContext('team-42', { maxRecurringMasters: 25, returnedCount: 26 })).toEqual({
            teamId: 'team-42',
            maxRecurringMasters: 25,
            returnedCount: 26
        });
    });

    it('rejects invalid anchors, invalid limits, and unqueryable collections', () => {
        expect(() => getCalendarFeedDateWindow('not-a-date')).toThrow('requires a valid date');
        expect(() => buildCalendarFeedGamesQuery(null)).toThrow('must support bounded queries');
        expect(() => buildCalendarFeedRecurringMastersQuery(null)).toThrow('must support recurring-master queries');
        expect(() => buildCalendarFeedRecurringMastersQuery({ where: () => ({}) })).toThrow('must support limit()');
        expect(normalizeCalendarFeedRecurringMastersLimit(2_147_483_646)).toBe(2_147_483_646);
        for (const invalid of [0, -1, 1.5, 2_147_483_647, Number.MAX_VALUE, NaN, Infinity, '10', null]) {
            expect(() => normalizeCalendarFeedRecurringMastersLimit(invalid)).toThrow('positive integer');
            expect(() => buildCalendarFeedRecurringMastersQuery({ where: () => ({ limit: () => ({}) }) }, { maxRecurringMasters: invalid })).toThrow('positive integer');
            expect(() => isCalendarFeedRecurringMastersOverflow({ docs: [] }, { maxRecurringMasters: invalid })).toThrow('positive integer');
        }
    });
});
