// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAppDataCache,
  getParentHomeSecondaryCacheKey,
  getParentScheduleScopeCacheKey,
  getParentScheduleSummaryCacheKey,
  getTeamsSummaryBootstrapCacheKey,
  loadCachedAppData,
  publicTeamsListingCachePrefix,
  subscribeAppDataCacheClear
} from './appDataCache';

const legacyMocks = vi.hoisted(() => ({
  createTeam: vi.fn(),
  createConfig: vi.fn(),
  getDefaultDiamondStatConfigForSport: vi.fn(),
  getDefaultStatConfigForSport: vi.fn(),
  getStatConfigPresetOptions: vi.fn()
}));
const diamondMocks = vi.hoisted(() => ({
  configureDiamondTeam: vi.fn()
}));

vi.mock('./adapters/legacyTeamCreation', () => legacyMocks);
vi.mock('./diamondScorebookService', () => diamondMocks);

import { configureCreatedTeamDiamondForApp, createTeamForApp, getCreateTeamSportOptions } from './teamCreationService';

const user = {
  uid: 'coach-1',
  email: 'coach@example.com',
  displayName: 'Coach'
} as any;

beforeEach(() => {
  vi.clearAllMocks();
  clearAppDataCache();
  legacyMocks.createTeam.mockResolvedValue('team-new');
  legacyMocks.createConfig.mockResolvedValue('config-new');
  legacyMocks.getDefaultDiamondStatConfigForSport.mockReturnValue({
    name: 'Diamond Standard',
    baseType: 'Baseball',
    statDefinitions: [{ id: 'pa' }]
  });
  legacyMocks.getDefaultStatConfigForSport.mockReturnValue({ name: 'Soccer Standard', baseType: 'Soccer' });
  legacyMocks.getStatConfigPresetOptions.mockReturnValue([
    { baseType: 'Custom' },
    { baseType: 'Basketball' },
    { baseType: 'Soccer' },
    { baseType: 'Basketball' }
  ]);
  diamondMocks.configureDiamondTeam.mockResolvedValue({
    configured: true,
    teamId: 'team-new',
    sport: 'baseball',
    rulesProfileId: 'baseball-youth',
    rulesProfileVersion: 1
  });
});

describe('createTeamForApp', () => {
  it('creates a team with owner fields and adds the default sport stat config', async () => {
    const result = await createTeamForApp(user, {
      name: '  KC Current U12  ',
      sport: ' Soccer ',
      zip: '66210-1234',
      isPublic: false
    });

    expect(result).toEqual({
      teamId: 'team-new',
    defaultStatConfigCreated: true,
    defaultStatConfigError: null,
    diamondScorebookConfigured: false,
    diamondScorebookError: null
    });
    expect(legacyMocks.createTeam).toHaveBeenCalledWith({
      name: 'KC Current U12',
      sport: 'Soccer',
      zip: '662101234',
      isPublic: false,
      ownerId: 'coach-1',
      ownerEmail: 'coach@example.com',
      ownerEmailLower: 'coach@example.com',
      adminEmails: []
    });
    expect(legacyMocks.getDefaultStatConfigForSport).toHaveBeenCalledWith('Soccer');
    expect(legacyMocks.createConfig).toHaveBeenCalledWith('team-new', { name: 'Soccer Standard', baseType: 'Soccer' });
  });

  it('invalidates the creator team-summary, schedule-scope, schedule-summary, and Home secondary caches after the team write succeeds', async () => {
    const creatorCacheKey = getTeamsSummaryBootstrapCacheKey(user.uid);
    const creatorScheduleKey = getParentScheduleSummaryCacheKey(user.uid);
    const creatorSecondaryKey = getParentHomeSecondaryCacheKey(user.uid);
    const otherCacheKey = getTeamsSummaryBootstrapCacheKey('coach-2');
    const creatorScopeKey = getParentScheduleScopeCacheKey(user.uid);
    const otherScopeKey = getParentScheduleScopeCacheKey('coach-2');
    await loadCachedAppData(creatorCacheKey, async () => 'stale creator teams', { persist: false });
    await loadCachedAppData(creatorScheduleKey, async () => 'stale creator schedule', { persist: false });
    await loadCachedAppData(creatorSecondaryKey, async () => 'stale creator home', { persist: false });
    await loadCachedAppData(otherCacheKey, async () => 'other coach teams', { persist: false });
    await loadCachedAppData(creatorScopeKey, async () => 'stale creator scope', { persist: false });
    await loadCachedAppData(otherScopeKey, async () => 'other coach scope', { persist: false });

    await createTeamForApp(user, { name: 'Team', sport: 'Soccer' });

    const reloadCreatorTeams = vi.fn(async () => 'creator teams with new team');
    const reloadCreatorSchedule = vi.fn(async () => 'creator schedule with new team');
    const reloadCreatorHome = vi.fn(async () => 'creator home with new team');
    const reloadOtherTeams = vi.fn(async () => 'unexpected reload');
    const reloadCreatorScope = vi.fn(async () => 'creator scope with new team');
    const reloadOtherScope = vi.fn(async () => 'unexpected scope reload');
    await expect(loadCachedAppData(creatorCacheKey, reloadCreatorTeams, { persist: false }))
      .resolves.toBe('creator teams with new team');
    await expect(loadCachedAppData(creatorScheduleKey, reloadCreatorSchedule, { persist: false }))
      .resolves.toBe('creator schedule with new team');
    await expect(loadCachedAppData(creatorSecondaryKey, reloadCreatorHome, { persist: false }))
      .resolves.toBe('creator home with new team');
    await expect(loadCachedAppData(otherCacheKey, reloadOtherTeams, { persist: false }))
      .resolves.toBe('other coach teams');
    await expect(loadCachedAppData(creatorScopeKey, reloadCreatorScope, { persist: false }))
      .resolves.toBe('creator scope with new team');
    await expect(loadCachedAppData(otherScopeKey, reloadOtherScope, { persist: false }))
      .resolves.toBe('other coach scope');
    expect(reloadCreatorTeams).toHaveBeenCalledTimes(1);
    expect(reloadCreatorSchedule).toHaveBeenCalledTimes(1);
    expect(reloadCreatorHome).toHaveBeenCalledTimes(1);
    expect(reloadOtherTeams).not.toHaveBeenCalled();
    expect(reloadCreatorScope).toHaveBeenCalledTimes(1);
    expect(reloadOtherScope).not.toHaveBeenCalled();
  });

  it('invalidates cached public team listings after creating a team', async () => {
    const clearedPrefixes: string[] = [];
    const unsubscribe = subscribeAppDataCacheClear((prefix) => clearedPrefixes.push(prefix));
    try {
      await createTeamForApp(user, { name: 'Austin Bats', sport: 'Baseball', isPublic: true });
      expect(clearedPrefixes).toContain(publicTeamsListingCachePrefix);
    } finally {
      unsubscribe();
    }
  });

  it('returns a non-blocking warning when the stat config write fails after team creation', async () => {
    legacyMocks.createConfig.mockRejectedValueOnce(new Error('permission denied'));

    await expect(createTeamForApp(user, {
      name: 'Team',
      sport: 'Basketball',
      zip: '12345',
      isPublic: true
    })).resolves.toEqual({
      teamId: 'team-new',
    defaultStatConfigCreated: false,
    defaultStatConfigError: 'permission denied',
    diamondScorebookConfigured: false,
    diamondScorebookError: null
    });
    expect(legacyMocks.createTeam).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Baseball', 'baseball'],
    ['Softball', 'fastpitch'],
    ['Fastpitch', 'fastpitch']
  ] as const)('explicitly configures %s with the shared Diamond profile contract', async (sport, diamondSport) => {
    const result = await createTeamForApp(user, {
      name: 'Diamond team',
      sport,
      diamondScorebook: {
        enabled: true,
        rulesProfileId: `${diamondSport}-youth`,
        rulesProfileVersion: 1,
        captureMode: 'full'
      }
    });

    expect(diamondMocks.configureDiamondTeam).toHaveBeenCalledWith('team-new', diamondSport, `${diamondSport}-youth`, {
      enabled: true,
      rulesProfileVersion: 1,
      captureMode: 'full'
    });
    expect(legacyMocks.getDefaultDiamondStatConfigForSport).toHaveBeenCalledWith(sport);
    expect(legacyMocks.createConfig).toHaveBeenCalledWith('team-new', expect.objectContaining({ name: 'Diamond Standard' }));
    expect(result).toMatchObject({ diamondScorebookConfigured: true, diamondScorebookError: null });
  });

  it('keeps the new team and legacy stat config usable when optional Diamond setup is unavailable', async () => {
    diamondMocks.configureDiamondTeam.mockRejectedValueOnce(new Error('policy disabled'));

    await expect(createTeamForApp(user, {
      name: 'Baseball team',
      sport: 'Baseball',
      diamondScorebook: { enabled: true }
    })).resolves.toEqual({
      teamId: 'team-new',
      defaultStatConfigCreated: true,
      defaultStatConfigError: null,
      diamondScorebookConfigured: false,
      diamondScorebookError: 'policy disabled'
    });
    expect(legacyMocks.createConfig).toHaveBeenCalledTimes(1);
  });

  it('does not call Diamond setup unless a supported team explicitly opts in', async () => {
    await createTeamForApp(user, { name: 'Baseball team', sport: 'Baseball' });
    await createTeamForApp(user, { name: 'Soccer team', sport: 'Soccer' });

    expect(diamondMocks.configureDiamondTeam).not.toHaveBeenCalled();
    expect(legacyMocks.getDefaultDiamondStatConfigForSport).not.toHaveBeenCalled();
  });

  it('returns the created team id when preset resolution fails after the team write', async () => {
    legacyMocks.getDefaultStatConfigForSport.mockImplementationOnce(() => {
      throw new Error('preset unavailable');
    });

    await expect(createTeamForApp(user, {
      name: 'Team',
      sport: 'Basketball',
      zip: '12345',
      isPublic: true
    })).resolves.toEqual({
      teamId: 'team-new',
      defaultStatConfigCreated: false,
      defaultStatConfigError: 'preset unavailable',
      diamondScorebookConfigured: false,
      diamondScorebookError: null
    });
    expect(legacyMocks.createTeam).toHaveBeenCalledTimes(1);
    expect(legacyMocks.createConfig).not.toHaveBeenCalled();
  });

  it('skips default stat config creation when no sport preset exists', async () => {
    legacyMocks.getDefaultStatConfigForSport.mockReturnValueOnce(null);

    await expect(createTeamForApp(user, {
      name: 'Curling Club',
      sport: 'Curling'
    })).resolves.toEqual({
      teamId: 'team-new',
      defaultStatConfigCreated: false,
      defaultStatConfigError: null,
      diamondScorebookConfigured: false,
      diamondScorebookError: null
    });
    expect(legacyMocks.createConfig).not.toHaveBeenCalled();
  });

  it('does not attempt config creation when the team write fails or returns no id', async () => {
    legacyMocks.createTeam.mockRejectedValueOnce(new Error('team write failed'));

    await expect(createTeamForApp(user, {
      name: 'Team',
      sport: 'Soccer'
    })).rejects.toThrow('team write failed');
    expect(legacyMocks.createConfig).not.toHaveBeenCalled();

    legacyMocks.createTeam.mockResolvedValueOnce('  ');

    await expect(createTeamForApp(user, {
      name: 'Team',
      sport: 'Soccer'
    })).rejects.toThrow('Team could not be created.');
    expect(legacyMocks.createConfig).not.toHaveBeenCalled();
  });

  it('validates required creator and team fields before writing', async () => {
    await expect(createTeamForApp(null, { name: 'Team', sport: 'Soccer' })).rejects.toThrow('Sign in to create a team.');
    await expect(createTeamForApp(user, { name: ' ', sport: 'Soccer' })).rejects.toThrow('Team name is required.');
    await expect(createTeamForApp(user, { name: 'Team', sport: ' ' })).rejects.toThrow('Sport is required.');
    expect(legacyMocks.createTeam).not.toHaveBeenCalled();
  });
});

describe('configureCreatedTeamDiamondForApp', () => {
  it('retries the exact Diamond setup against the existing team without creating another team', async () => {
    await configureCreatedTeamDiamondForApp(' team-existing ', 'Baseball', {
      enabled: true,
      rulesProfileId: 'baseball-nfhs',
      rulesProfileVersion: 1,
      captureMode: 'full'
    });

    expect(diamondMocks.configureDiamondTeam).toHaveBeenCalledWith('team-existing', 'baseball', 'baseball-nfhs', {
      enabled: true,
      rulesProfileVersion: 1,
      captureMode: 'full'
    });
    expect(legacyMocks.createTeam).not.toHaveBeenCalled();
    expect(legacyMocks.createConfig).not.toHaveBeenCalled();
  });

  it('keeps a repeated configuration failure available to the caller', async () => {
    diamondMocks.configureDiamondTeam.mockRejectedValueOnce(new Error('still unavailable'));

    await expect(
      configureCreatedTeamDiamondForApp('team-existing', 'Fastpitch', {
        enabled: true,
        rulesProfileId: 'fastpitch-youth',
        rulesProfileVersion: 1,
        captureMode: 'quick'
      })
    ).rejects.toThrow('still unavailable');

    expect(legacyMocks.createTeam).not.toHaveBeenCalled();
  });
});

describe('getCreateTeamSportOptions', () => {
  it('derives unique sports from default stat config presets', () => {
    expect(getCreateTeamSportOptions()).toEqual(['Basketball', 'Soccer']);
  });

  it('keeps every built-in sport available when the preset catalog is empty', () => {
    legacyMocks.getStatConfigPresetOptions.mockReturnValueOnce([]);

    expect(getCreateTeamSportOptions()).toEqual([
      'Basketball',
      'Soccer',
      'Baseball',
      'Softball',
      'Football',
      'Volleyball'
    ]);
  });

  it('adds Fastpitch only when the Diamond creation UI is explicitly enabled', () => {
    legacyMocks.getStatConfigPresetOptions.mockReturnValueOnce([]);

    expect(getCreateTeamSportOptions({ includeDiamondSports: true })).toEqual([
      'Basketball',
      'Soccer',
      'Baseball',
      'Softball',
      'Football',
      'Volleyball',
      'Fastpitch'
    ]);
    expect(getCreateTeamSportOptions()).not.toContain('Fastpitch');
  });
});
