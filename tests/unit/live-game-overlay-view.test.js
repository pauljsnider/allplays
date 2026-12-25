import { describe, expect, it, vi } from 'vitest';
import {
    clearViewState, DEFAULT_VIEW_STATE, getVideoReplaySpeed, loadViewState, sanitizeViewState, saveViewState, VIEW_STATE_KEY
} from '../../js/live-game-overlay-view.js';

function memoryStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key)
    };
}

describe('overlay view state', () => {
    const custom = {
        v: 1, panels: { plays: false, insights: true }, mobilePanel: 'plays', insight: 'chat', focus: true,
        scoreboardHidden: true, speed: 20, dockPosition: 'top', dockCollapsed: true, autoHide: false
    };

    it('round trips every layout preference', () => {
        const storage = memoryStorage();
        expect(saveViewState(custom, () => storage)).toBe(true);
        expect(loadViewState(() => storage)).toEqual(custom);
        expect(clearViewState(() => storage)).toBe(true);
        expect(loadViewState(() => storage)).toEqual(DEFAULT_VIEW_STATE);
    });

    it('stores layout preferences only', () => {
        const storage = memoryStorage();
        saveViewState({ ...custom, teamId: 'team-1', chat: 'hello', panels: { ...custom.panels, playerId: 'p1' } }, () => storage);
        expect(JSON.parse(storage.getItem(VIEW_STATE_KEY))).toEqual(custom);
    });

    it.each([
        ['panels', 'open'], ['mobilePanel', 'chat'], ['insight', 'secrets'], ['focus', 'true'], ['scoreboardHidden', 1],
        ['speed', 5], ['speed', '2'], ['dockPosition', 'left'], ['dockCollapsed', null], ['autoHide', 0]
    ])('replaces an invalid %s value (%s) with the default', (field, value) => {
        expect(sanitizeViewState({ ...custom, [field]: value })[field]).toEqual(DEFAULT_VIEW_STATE[field]);
    });

    it('falls back to the defaults for another version, corrupt JSON and empty storage', () => {
        expect(sanitizeViewState({ ...custom, v: 2 })).toEqual(DEFAULT_VIEW_STATE);
        expect(loadViewState(() => memoryStorage({ [VIEW_STATE_KEY]: '{nope' }))).toEqual(DEFAULT_VIEW_STATE);
        expect(loadViewState(() => memoryStorage())).toEqual(DEFAULT_VIEW_STATE);
    });

    it('never throws when browser storage is denied or full', () => {
        const denied = vi.fn(() => { throw new Error('SecurityError'); });
        expect(loadViewState(denied)).toEqual(DEFAULT_VIEW_STATE);
        expect(saveViewState(custom, denied)).toBe(false);
        expect(clearViewState(denied)).toBe(false);
        expect(saveViewState(custom, () => ({ setItem() { throw new Error('QuotaExceededError'); } }))).toBe(false);
    });

    it('only starts video at speeds that show video', () => {
        expect([1, 2, 3, 4, 10, 20, 50].map(getVideoReplaySpeed)).toEqual([1, 2, 1, 1, 1, 1, 1]);
    });
});
