import { describe, expect, it } from 'vitest';
import { RosterTab } from './RosterTab';
import { getLoadedRosterTab, loadRosterTab } from './rosterTabLoader';

describe('loadRosterTab', () => {
  it('resolves the roster component expected by the lazy boundary', async () => {
    expect(getLoadedRosterTab()).toBeUndefined();
    await expect(loadRosterTab()).resolves.toEqual({ default: RosterTab });
    expect(getLoadedRosterTab()).toBe(RosterTab);
  });
});
