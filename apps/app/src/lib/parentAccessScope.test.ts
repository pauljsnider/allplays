import { describe, expect, it } from 'vitest';
import { isActiveParentPlayer, mergeParentAccessUser, mergeParentOfLinks, mergeParentScopeStrings, playerListsParent } from './parentAccessScope';

const madisonLink = { teamId: 'team-1', playerId: 'player-1', teamName: 'Bears', playerName: 'Madison Player' };
const willLink = { teamId: 'team-2', playerId: 'player-2', teamName: 'Hawks', playerName: 'Will Player' };

describe('mergeParentScopeStrings', () => {
  it('unions both stores and dedupes', () => {
    expect(mergeParentScopeStrings(['team-1', 'team-2'], ['team-2', 'team-3'])).toEqual(['team-1', 'team-2', 'team-3']);
  });

  it('ignores blank and non-array values', () => {
    expect(mergeParentScopeStrings(undefined, ['team-1', '', '  '])).toEqual(['team-1']);
  });
});

describe('mergeParentOfLinks', () => {
  it('keeps a link present in only one store', () => {
    expect(mergeParentOfLinks([madisonLink], [willLink])).toEqual([madisonLink, willLink]);
  });

  it('dedupes the same child link across stores', () => {
    expect(mergeParentOfLinks([madisonLink], [{ ...madisonLink, teamName: 'Bears (stale)' }])).toEqual([madisonLink]);
  });

  it('drops links without a team or player', () => {
    expect(mergeParentOfLinks([{ teamId: 'team-1' }, { playerId: 'player-9' }], [])).toEqual([]);
  });
});

describe('mergeParentAccessUser', () => {
  it('unions a profile link created after sign-in with the in-memory user (#5246)', () => {
    const user = {
      uid: 'parent-1',
      parentOf: [madisonLink],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1'],
      coachOf: []
    } as any;
    const profile = {
      parentOf: [willLink],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2']
    };

    const merged = mergeParentAccessUser(user, profile, {
      validatedSnapshotLinkKeys: new Set(['team-1::player-1'])
    });

    expect(merged?.parentOf).toEqual([madisonLink, willLink]);
    expect(merged?.parentTeamIds).toEqual(['team-1', 'team-2']);
    expect(merged?.parentPlayerKeys).toEqual(['team-1::player-1', 'team-2::player-2']);
  });

  it('drops an unvalidated snapshot-only link when the profile has current parent scope (#5252)', () => {
    const user = {
      uid: 'parent-1',
      parentOf: [willLink],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2'],
      coachOf: ['team-old-coach']
    } as any;
    const profile = {
      parentOf: [madisonLink],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1'],
      coachOf: []
    };

    const merged = mergeParentAccessUser(user, profile);

    expect(merged?.parentOf).toEqual([madisonLink]);
    expect(merged?.parentTeamIds).toEqual(['team-1']);
    expect(merged?.parentPlayerKeys).toEqual(['team-1::player-1']);
    expect(merged?.coachOf).toEqual([]);
  });

  it('keeps a snapshot-only link only after live player membership validates it (#5252)', () => {
    const user = {
      uid: 'parent-1',
      parentOf: [willLink],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2']
    } as any;
    const profile = {
      parentOf: [madisonLink],
      parentTeamIds: ['team-1'],
      parentPlayerKeys: ['team-1::player-1']
    };

    const merged = mergeParentAccessUser(user, profile, {
      validatedSnapshotLinkKeys: new Set(['team-2::player-2'])
    });

    expect(merged?.parentOf).toEqual([willLink, madisonLink]);
    expect(merged?.parentTeamIds).toEqual(['team-2', 'team-1']);
    expect(merged?.parentPlayerKeys).toEqual(['team-2::player-2', 'team-1::player-1']);
  });

  it('requires live corroboration even when a successfully read profile has no scope fields', () => {
    const user = {
      uid: 'parent-1',
      parentOf: [willLink],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2']
    } as any;

    expect(mergeParentAccessUser(user, {})).toMatchObject({
      parentOf: [],
      parentTeamIds: [],
      parentPlayerKeys: []
    });
    expect(mergeParentAccessUser(user, {}, { validatedSnapshotLinkKeys: new Set(['team-2::player-2']) })).toMatchObject({
      parentOf: [willLink],
      parentTeamIds: ['team-2'],
      parentPlayerKeys: ['team-2::player-2']
    });
  });

  it('keeps a player-only key without promoting a stale link to household or team access', () => {
    const user = { uid: 'parent-1', parentOf: [willLink], parentTeamIds: ['team-2'] } as any;
    expect(mergeParentAccessUser(user, { parentTeamIds: [], parentPlayerKeys: ['team-2::player-2'] })).toMatchObject({
      parentOf: [],
      parentTeamIds: [],
      parentPlayerKeys: ['team-2::player-2']
    });
  });

  it('does not use an inactive player or a malformed UID to validate a snapshot', () => {
    for (const player of [{ active: false }, { archived: true }, { status: 'inactive' }]) {
      expect(isActiveParentPlayer(player)).toBe(false);
      expect(playerListsParent({ ...player, parents: [{ userId: 'parent-1' }] }, 'parent-1')).toBe(false);
    }
    expect(playerListsParent({ parents: [{ userId: ['parent-1'] }] }, 'parent-1')).toBe(false);
    expect(playerListsParent({ guardianUserId: 'parent-1' }, 'parent-1')).toBe(true);
  });

  it('preserves a fresh profile team scope even when no player link is available', () => {
    const user = {
      uid: 'parent-1',
      parentOf: [],
      parentTeamIds: ['stale-team'],
      parentPlayerKeys: []
    } as any;

    expect(mergeParentAccessUser(user, {
      parentOf: [],
      parentTeamIds: ['current-team'],
      parentPlayerKeys: []
    })).toMatchObject({
      parentOf: [],
      parentTeamIds: ['current-team'],
      parentPlayerKeys: []
    });
  });

  it('returns the user unchanged without a uid or profile', () => {
    const user = { uid: 'parent-1', parentOf: [madisonLink] } as any;
    expect(mergeParentAccessUser(user, null)).toBe(user);
    expect(mergeParentAccessUser(null, { parentOf: [willLink] })).toBeNull();
  });
});
