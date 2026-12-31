import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceFirstSuccessfulRead } from '../../js/hedged-read.js';

describe('raceFirstSuccessfulRead', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('keeps the fallback idle when the primary read completes promptly', async () => {
        const fallback = vi.fn().mockResolvedValue({ source: 'rest' });

        await expect(raceFirstSuccessfulRead({
            primary: () => Promise.resolve({ source: 'sdk' }),
            fallback,
            label: 'Profile load',
            fallbackDelayMs: 750,
            primaryTimeoutMs: 5000
        })).resolves.toEqual({
            value: { source: 'sdk' },
            source: 'primary',
            primaryError: undefined
        });

        await vi.advanceTimersByTimeAsync(1000);
        expect(fallback).not.toHaveBeenCalled();
    });

    it('returns the authoritative fallback without waiting for a stalled primary timeout', async () => {
        const fallback = vi.fn().mockResolvedValue({ source: 'rest' });
        const read = raceFirstSuccessfulRead({
            primary: () => new Promise(() => {}),
            fallback,
            label: 'Schedule read',
            fallbackDelayMs: 750,
            primaryTimeoutMs: 5000
        });

        await vi.advanceTimersByTimeAsync(749);
        expect(fallback).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        await expect(read).resolves.toEqual({
            value: { source: 'rest' },
            source: 'fallback',
            primaryError: undefined
        });
    });

    it('starts the fallback immediately after a primary failure', async () => {
        const fallback = vi.fn().mockResolvedValue(['team-1']);

        await expect(raceFirstSuccessfulRead({
            primary: () => Promise.reject(new Error('SDK unavailable')),
            fallback,
            fallbackDelayMs: 750
        })).resolves.toEqual(expect.objectContaining({
            value: ['team-1'],
            source: 'fallback',
            primaryError: expect.objectContaining({ message: 'SDK unavailable' })
        }));
        expect(fallback).toHaveBeenCalledTimes(1);
    });

    it('rejects when neither source completes authoritatively', async () => {
        const read = raceFirstSuccessfulRead({
            primary: () => Promise.reject(new Error('SDK unavailable')),
            fallback: () => Promise.reject(new Error('REST unavailable')),
            fallbackDelayMs: 750
        });

        await expect(read).rejects.toThrow('REST unavailable');
    });

    it('rejects within the configured bounds when both sources stall', async () => {
        const read = raceFirstSuccessfulRead({
            primary: () => new Promise(() => {}),
            fallback: () => new Promise(() => {}),
            label: 'Bounded read',
            fallbackDelayMs: 100,
            primaryTimeoutMs: 500,
            fallbackTimeoutMs: 500
        });

        await vi.advanceTimersByTimeAsync(599);
        let settled = false;
        void read.finally(() => { settled = true; }).catch(() => {});
        await Promise.resolve();
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        await expect(read).rejects.toThrow('Bounded read fallback timed out.');
    });

    it('does not mask a non-transport primary failure with a fallback result', async () => {
        const fallback = vi.fn().mockResolvedValue([]);
        const read = raceFirstSuccessfulRead({
            primary: () => Promise.reject(Object.assign(new Error('permission denied'), {
                code: 'permission-denied'
            })),
            fallback,
            shouldFallbackAfterPrimaryError: () => false
        });

        await expect(read).rejects.toThrow('permission denied');
        await vi.advanceTimersByTimeAsync(1000);
        expect(fallback).not.toHaveBeenCalled();
    });
});

it('retires an expired primary before allowing the fallback to win', async () => {
    vi.useFakeTimers();
    try {
        let release;
        const obsolete = vi.fn();
        const closed = new Set();
        const retireBranch = vi.fn(source => closed.add(source));
        const pending = raceFirstSuccessfulRead({
            primary: async () => {
                await new Promise(resolve => { release = resolve; });
                if (!closed.has('primary')) obsolete();
                return 'old';
            },
            fallback: () => new Promise(resolve => setTimeout(() => resolve('new'), 20)),
            primaryTimeoutMs: 5,
            fallbackDelayMs: 0,
            fallbackTimeoutMs: 50,
            retireBranch
        });
        await vi.advanceTimersByTimeAsync(5);
        release();
        await vi.advanceTimersByTimeAsync(20);
        await expect(pending).resolves.toMatchObject({ source: 'fallback', value: 'new' });
        expect(obsolete).not.toHaveBeenCalled();
        expect(retireBranch.mock.calls).toEqual([['primary'], ['fallback']]);
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.useRealTimers();
    }
});

describe('guarded hedge reentry and failure', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it.each(['before', 'primary', 'predicate', 'hook', 'delay'] )('retires exactly once on abort at %s', async phase => {
        const owner = new AbortController();
        const reason = new Error('retired');
        const retire = () => owner.abort(reason);
        const fallback = vi.fn();
        const primary = vi.fn(() => {
            if (phase === 'primary') retire();
            if (phase === 'delay') return new Promise(() => {});
            throw new Error('primary failed');
        });
        const predicate = vi.fn(() => {
            if (phase === 'predicate') retire();
            return true;
        });
        const hook = vi.fn(() => { if (phase === 'hook') retire(); });
        if (phase === 'before') retire();
        const result = raceFirstSuccessfulRead({
            primary, fallback, fallbackDelayMs: 1, signal: owner.signal,
            retireBranch: hook, shouldFallbackAfterPrimaryError: predicate
        });
        const check = expect(result).rejects.toBe(reason);
        if (phase === 'delay') {
            vi.advanceTimersByTime(1); // Queued fallback dispatch has not yet run.
            retire();
        }
        await check;
        expect(primary).toHaveBeenCalledTimes(phase === 'before' ? 0 : 1);
        expect(predicate).toHaveBeenCalledTimes(phase === 'predicate' ? 1 : 0);
        expect(fallback).not.toHaveBeenCalled();
        expect(hook.mock.calls).toEqual([['primary'], ['fallback']]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('retires the earlier fallback and observes its late rejection before the primary wins', async () => {
        let resolvePrimary;
        let rejectFallback;
        const hooks = vi.fn();
        const value = { partial: true };
        const result = raceFirstSuccessfulRead({
            primary: () => new Promise(resolve => { resolvePrimary = resolve; }),
            fallback: () => new Promise((_, reject) => { rejectFallback = reject; }),
            fallbackDelayMs: 1, fallbackTimeoutMs: 3, primaryTimeoutMs: 50, retireBranch: hooks
        });
        await vi.advanceTimersByTimeAsync(4);
        expect(hooks.mock.calls).toEqual([['fallback']]);
        rejectFallback(new Error('late fallback failure'));
        resolvePrimary(value);
        await expect(result).resolves.toEqual({ value, source: 'primary', primaryError: undefined });
        expect(hooks.mock.calls).toEqual([['fallback'], ['primary']]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('preserves error precedence and does not start a disallowed fallback', async () => {
        const fallbackError = new Error('fallback');
        const primaryError = new Error('primary');
        const fallback = vi.fn(() => { throw fallbackError; });
        const primary = () => { throw primaryError; };
        const retireBranch = vi.fn();
        await expect(raceFirstSuccessfulRead({
            primary, fallback, retireBranch, shouldFallbackAfterPrimaryError: () => false
        })).rejects.toBe(primaryError);
        expect(fallback).not.toHaveBeenCalled();
        expect(retireBranch.mock.calls).toEqual([['primary'], ['fallback']]);
        await expect(raceFirstSuccessfulRead({ primary, fallback, retireBranch })).rejects.toBe(fallbackError);
        expect(vi.getTimerCount()).toBe(0);
    });
});
