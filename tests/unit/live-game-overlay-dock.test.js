import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDockIdleController } from '../../js/live-game-overlay-dock.js';

describe('replay dock idle controller', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    function setup() {
        const state = { blocked: false };
        const onIdleChange = vi.fn();
        return { state, onIdleChange, dock: createDockIdleController({ isBlocked: () => state.blocked, onIdleChange }) };
    }

    it('fades after four quiet seconds and returns on input', () => {
        const { dock, onIdleChange } = setup();
        dock.activity();
        vi.advanceTimersByTime(3999);
        expect(onIdleChange).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onIdleChange.mock.calls).toEqual([[true]]);
        dock.activity();
        expect(onIdleChange.mock.calls).toEqual([[true], [false]]);
    });

    it('does not let per-frame evaluation postpone or repeat the fade', () => {
        const { dock, onIdleChange } = setup();
        for (let elapsed = 0; elapsed < 6000; elapsed += 16) {
            dock.evaluate();
            vi.advanceTimersByTime(16);
        }
        expect(onIdleChange.mock.calls).toEqual([[true]]);
    });

    it('stays visible while blocked and shows again when a block starts', () => {
        const { dock, state, onIdleChange } = setup();
        state.blocked = true;
        dock.activity();
        dock.evaluate();
        vi.advanceTimersByTime(10_000);
        expect(onIdleChange).not.toHaveBeenCalled();
        state.blocked = false;
        dock.evaluate();
        vi.advanceTimersByTime(4000);
        state.blocked = true;
        dock.evaluate();
        expect(onIdleChange.mock.calls).toEqual([[true], [false]]);
    });

    it('rechecks the block when the countdown ends and stops on dispose', () => {
        const { dock, state, onIdleChange } = setup();
        dock.activity();
        state.blocked = true;
        vi.advanceTimersByTime(4000);
        state.blocked = false;
        dock.activity();
        dock.dispose();
        vi.advanceTimersByTime(10_000);
        expect(onIdleChange).not.toHaveBeenCalled();
    });
});
