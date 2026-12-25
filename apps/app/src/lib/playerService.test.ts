// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const legacyPlayerDbMocks = vi.hoisted(() => ({
  collectRosterParentContacts: vi.fn((): any[] => []),
  deleteAthleteProfileMediaByPath: vi.fn(),
  deleteLegacyImageUpload: vi.fn(),
  getAggregatedStatsForGames: vi.fn(),
  getAggregatedStatsDocumentForPlayer: vi.fn(),
  getDiamondPublicPlayerStatDocument: vi.fn(),
  getAggregatedStatsForPlayer: vi.fn(),
  getConfigs: vi.fn(),
  getGameEvents: vi.fn(),
  getGames: vi.fn(),
  getPlayerPrivateProfile: vi.fn(),
  getPlayerTrackingStatuses: vi.fn(),
  getPlayers: vi.fn(),
  getPublicTrackingItems: vi.fn(),
  getRosterFieldDefinitions: vi.fn(),
  getTeam: vi.fn(),
  inviteCoParentToAthlete: vi.fn(),
  listAthleteProfilesForParent: vi.fn(),
  listCertificatesForPlayer: vi.fn(),
  releaseAthleteProfileMediaReservation: vi.fn(),
  reserveAthleteProfileMediaOwnership: vi.fn(),
  saveAthleteProfile: vi.fn(),
  setPlayerPrivateRosterProfileFields: vi.fn(),
  updatePlayer: vi.fn(),
  updatePlayerWithPrivateRosterProfileFields: vi.fn(),
  updatePlayerPrivateProfile: vi.fn(),
  updatePlayerProfile: vi.fn(),
  uploadAthleteProfileMedia: vi.fn(),
  uploadPlayerPhoto: vi.fn()
}));

const legacyPlayerProfileMocks = vi.hoisted(() => ({
  calculateEarnings: vi.fn((_rules: unknown[], _stats: Record<string, number>) => ({
    totalCents: 0,
    uncappedTotalCents: 0,
    wasCapped: false,
    breakdown: []
  })),
  buildPlayerLeaderboardSnapshot: vi.fn(() => ({ topStats: [] })),
  buildAthleteProfileShareUrl: vi.fn(() => 'https://allplays.ai/athlete-profile.html?profileId=profile-1'),
  collectPlayerVideoClips: vi.fn(() => []),
  getApplicableRulesForGame: vi.fn((rules) => rules),
  getCapSetting: vi.fn().mockResolvedValue(null),
  getIncentiveRules: vi.fn().mockResolvedValue([]),
  getPaidGames: vi.fn().mockResolvedValue(new Map()),
  getStatOptionsForTeam: vi.fn().mockResolvedValue([]),
  getVisiblePlayerTrackingSummary: vi.fn(() => []),
  isCurrentRuleVersion: vi.fn(() => true),
  markGamePaid: vi.fn(),
  retireIncentiveRule: vi.fn(),
  saveCapSetting: vi.fn(),
  saveIncentiveRule: vi.fn(),
  selectAnalyticsConfig: vi.fn(() => null),
  summarizePlayerTopStats: vi.fn(() => []),
  toggleIncentiveRule: vi.fn()
}));
const legacyRosterPrivacyMocks = vi.hoisted(() => ({
  canViewRosterField: vi.fn((field, access) => {
    if (field?.visibility === 'admins') return Boolean(access?.isAdmin);
    if (field?.visibility === 'team' || field?.visibility === 'parents') {
      return Boolean(access?.isAdmin || access?.isTeamMember || access?.isLinkedParent);
    }
    return true;
  }),
  getRosterProfileValues: vi.fn((player) => ({
    ...(player?.rosterFieldValues || {}),
    ...(player?.customFields || {}),
    ...(player?.profile?.rosterFields || {}),
    ...(player?.profile?.customFields || {})
  })),
  normalizeRosterFieldDefinitions: vi.fn((fields) => fields),
  splitProtectedRosterProfileValues: vi.fn((profile) => {
    const protectedKeys = new Set(['birthDate', 'gender', 'grade', 'school', 'jerseySize', 'memberId', 'dominantHandFoot', 'address']);
    const publicProfile = { ...(profile || {}) };
    const privateValues: Record<string, unknown> = {};
    protectedKeys.forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(publicProfile, key)) {
        privateValues[key] = publicProfile[key];
        delete publicProfile[key];
      }
    });
    if (publicProfile.customFields && typeof publicProfile.customFields === 'object') {
      publicProfile.customFields = { ...publicProfile.customFields };
      protectedKeys.forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(publicProfile.customFields, key)) {
          privateValues[key] = publicProfile.customFields[key];
          delete publicProfile.customFields[key];
        }
      });
    }
    return { publicProfile, privateValues };
  }),
  splitRosterProfileValuesByVisibility: vi.fn((fields, values) => ({
    publicValues: Object.fromEntries(
      Object.entries(values || {}).filter(([key]) =>
        fields.find(
          (field: any) =>
            field.key === key &&
            field.visibility === 'public' &&
            !['birthDate', 'gender', 'grade', 'school', 'jerseySize', 'memberId', 'dominantHandFoot', 'address'].includes(key)
        )
      )
    ),
    privateValues: Object.fromEntries(
      Object.entries(values || {}).filter(([key]) =>
        fields.find(
          (field: any) =>
            field.key === key &&
            (['birthDate', 'gender', 'grade', 'school', 'jerseySize', 'memberId', 'dominantHandFoot', 'address'].includes(key) ||
              field.visibility === 'team' ||
              field.visibility === 'parents')
        )
      )
    )
  })),
  validateRosterProfileValues: vi.fn(() => [])
}));

vi.mock('./adapters/legacyPlayerDb', () => legacyPlayerDbMocks);
vi.mock('./adapters/legacyPlayerProfile', () => legacyPlayerProfileMocks);
vi.mock('./adapters/legacyRosterPrivacy', () => legacyRosterPrivacyMocks);
vi.mock('./scheduleLogic', () => ({
  getOpenScheduleAssignments: vi.fn(() => []),
  normalizeRsvpResponse: vi.fn(() => 'not_responded')
}));
const scheduleServiceMocks = vi.hoisted(() => ({
  loadParentPlayerSchedule: vi.fn()
}));

vi.mock('./scheduleService', () => scheduleServiceMocks);
const profileServiceMocks = vi.hoisted(() => ({
  loadProfileDocument: vi.fn()
}));

vi.mock('./profileService', () => profileServiceMocks);
const appDataCacheMocks = vi.hoisted(() => ({
  clearAppDataCache: vi.fn(),
  loadCachedAppData: vi.fn((_key, loader, _options?: any) => loader())
}));

vi.mock('./appDataCache', () => appDataCacheMocks);
const teamDetailServiceMocks = vi.hoisted(() => ({
  invalidateTeamDetailBaseSnapshotCache: vi.fn()
}));

vi.mock('./teamDetailService', () => teamDetailServiceMocks);
const nativeRuntimeState = vi.hoisted(() => ({ isNative: false }));
const nativeStorageMocks = vi.hoisted(() => ({
  deleteNativePrimaryStorageFile: vi.fn(),
  uploadNativePlayerPhoto: vi.fn(),
  uploadNativePlayerPhotoFile: vi.fn()
}));
const nativeFirestoreMutationMocks = vi.hoisted(() => ({
  commitNativeFirestoreWrites: vi.fn()
}));
const diamondManagerStatsMocks = vi.hoisted(() => ({
  loadDiamondManagerStats: vi.fn()
}));
const gameReportMocks = vi.hoisted(() => ({
  loadGameReportPlays: vi.fn()
}));
const diamondStatConfigSnapshotMocks = vi.hoisted(() => ({
  buildActivationPinnedDiamondPresentationConfig: vi.fn((config: any) => config),
  currentDiamondStatConfigMatchesActivation: vi.fn((_input?: any) => true)
}));

vi.mock('./nativeRuntime', () => ({
  isNativeRuntime: () => nativeRuntimeState.isNative
}));
vi.mock('./nativeStorageUpload', () => nativeStorageMocks);
vi.mock('./nativeFirestoreMutation', () => nativeFirestoreMutationMocks);
vi.mock('./diamondManagerStatsService', () => ({
  DIAMOND_MANAGER_STATS_MAX_GAMES: 40,
  DIAMOND_MANAGER_STATS_MAX_PLAYERS: 25,
  loadDiamondManagerStats: diamondManagerStatsMocks.loadDiamondManagerStats
}));
vi.mock('./gameReportService', () => gameReportMocks);
vi.mock('./diamondStatConfigSnapshot', () => diamondStatConfigSnapshotMocks);

import {
  loadParentPlayerAthleteProfile,
  loadParentPlayerDetail,
  loadParentPlayerDetailWithAthleteProfile,
  loadParentPlayerStatTotals,
  loadParentPlayerStatsDetail,
  loadParentPlayerVideoClips,
  normalizeAthleteProfileHighlightClipUrl,
  resolvePlayerDiamondStatDocument,
  saveParentAthleteProfileDraft,
  savePlayerCustomRosterFieldValues,
  saveStaffPlayerRosterDetails,
  updateParentPlayerEditableProfile
} from './playerService';

describe('Diamond player season absence evidence', () => {
  const game = {
    id: 'game-1',
    trackingEngine: 'diamond-v2',
    diamondProjectionStatus: 'current',
    diamondProjectionComplete: true,
    diamondScorebookInstanceId: '00000000-0000-4000-8000-000000000001',
    diamondProjectionRevision: 8,
    diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
    diamondStatConfigSnapshotHash: `sha256:${'b'.repeat(64)}`,
    diamondProjectionHash: `sha256:${'c'.repeat(64)}`
  };

  it('accepts confirmed DNP/roster absence but never turns a public read failure into absence', () => {
    expect(
      resolvePlayerDiamondStatDocument({
        playerId: 'p1',
        game,
        publicDocument: {},
        privateDocument: null,
        privateLoadStatus: 'complete',
        publicLoadStatus: 'complete'
      })
    ).toMatchObject({ statVisibility: 'manager-internal', privateStatsStatus: 'complete', absenceConfirmed: true });

    expect(
      resolvePlayerDiamondStatDocument({
        playerId: 'p1',
        game,
        publicDocument: {},
        privateDocument: null,
        privateLoadStatus: 'complete',
        publicLoadStatus: 'unavailable'
      })
    ).toMatchObject({ statVisibility: 'public', privateStatsStatus: 'unavailable', absenceConfirmed: false });

    expect(
      resolvePlayerDiamondStatDocument({
        playerId: 'p1',
        game: { ...game, diamondProjectionHash: '' },
        publicDocument: {},
        privateDocument: null,
        privateLoadStatus: 'complete',
        publicLoadStatus: 'complete'
      })
    ).toMatchObject({ statVisibility: 'public', absenceConfirmed: false });
  });
});

beforeEach(() => {
  nativeRuntimeState.isNative = false;
  diamondStatConfigSnapshotMocks.buildActivationPinnedDiamondPresentationConfig.mockImplementation((config: any) => config);
  diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation.mockReturnValue(true);
  diamondManagerStatsMocks.loadDiamondManagerStats.mockResolvedValue({
    status: 'unavailable',
    reason: 'private-read-unavailable',
    documentsByGameId: new Map(),
    teamDocumentsByGameId: new Map()
  });
});

describe('saveParentAthleteProfileDraft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    legacyPlayerDbMocks.saveAthleteProfile.mockResolvedValue({ id: 'profile-1' });
    legacyPlayerDbMocks.reserveAthleteProfileMediaOwnership.mockImplementation(async (_userId, profileId) => ({
      id: profileId,
      created: false
    }));
    legacyPlayerDbMocks.releaseAthleteProfileMediaReservation.mockResolvedValue(true);
  });

  it('passes caller-provided selectedSeasonKeys to saveAthleteProfile', async () => {
    await saveParentAthleteProfileDraft({
      user: {
        uid: 'parent-1',
        parentOf: [
          { teamId: 'team-current', playerId: 'player-current' },
          { teamId: 'team-prior', playerId: 'player-prior' }
        ]
      } as any,
      teamId: 'team-current',
      playerId: 'player-current',
      draft: {
        athlete: { name: 'Sam Player', headline: '2028 Guard' },
        bio: {},
        privacy: 'public',
        clips: [],
        selectedSeasonKeys: ['team-current::player-current', 'team-prior::player-prior']
      }
    });

    expect(legacyPlayerDbMocks.saveAthleteProfile).toHaveBeenCalledWith(
      'parent-1',
      expect.objectContaining({
        selectedSeasonKeys: ['team-current::player-current', 'team-prior::player-prior']
      }),
      { profileId: expect.any(String), isNewProfile: true }
    );
  });

  it('uploads profile headshots and highlight clips into the saved athlete profile', async () => {
    const headshot = new File(['headshot'], 'headshot.png', { type: 'image/png' });
    const clip = new File(['clip-data'], 'fast-break.mp4', { type: 'video/mp4' });
    legacyPlayerDbMocks.uploadAthleteProfileMedia
      .mockResolvedValueOnce({
        url: 'https://cdn.example.com/headshot.png',
        storagePath: 'profiles/profile-1/headshot.png',
        mediaType: 'image',
        mimeType: 'image/png',
        sizeBytes: headshot.size,
        uploadedAtMs: 100
      })
      .mockResolvedValueOnce({
        url: 'https://cdn.example.com/fast-break.mp4',
        storagePath: 'profiles/profile-1/fast-break.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        sizeBytes: clip.size,
        uploadedAtMs: 200
      });
    legacyPlayerDbMocks.saveAthleteProfile.mockImplementation(async (_userId, nextDraft, options) => ({
      id: options.profileId,
      ...nextDraft
    }));

    const result = await saveParentAthleteProfileDraft({
      user: {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
      } as any,
      teamId: 'team-current',
      playerId: 'player-current',
      profileId: 'profile-1',
      draft: {
        athlete: { name: 'Sam Player' },
        bio: {},
        privacy: 'public',
        profilePhoto: null,
        clips: [
          { id: 'existing-clip', source: 'external', mediaType: 'link', title: 'Existing clip', url: 'https://video.example/existing' }
        ]
      },
      profilePhotoFile: headshot,
      highlightClipFile: clip,
      highlightClipTitle: 'Fast break'
    });

    expect(legacyPlayerDbMocks.uploadAthleteProfileMedia).toHaveBeenNthCalledWith(1, 'parent-1', 'profile-1', headshot, {
      kind: 'profile-photo'
    });
    expect(legacyPlayerDbMocks.uploadAthleteProfileMedia).toHaveBeenNthCalledWith(2, 'parent-1', 'profile-1', clip, { kind: 'clip' });
    expect(legacyPlayerDbMocks.saveAthleteProfile).toHaveBeenCalledWith(
      'parent-1',
      expect.objectContaining({
        profilePhoto: expect.objectContaining({
          url: 'https://cdn.example.com/headshot.png',
          storagePath: 'profiles/profile-1/headshot.png',
          mimeType: 'image/png',
          mediaType: 'image'
        }),
        clips: [
          expect.objectContaining({
            id: 'existing-clip',
            source: 'external',
            mediaType: 'link',
            title: 'Existing clip',
            url: 'https://video.example/existing'
          }),
          expect.objectContaining({
            source: 'upload',
            mediaType: 'video',
            title: 'Fast break',
            url: 'https://cdn.example.com/fast-break.mp4',
            storagePath: 'profiles/profile-1/fast-break.mp4',
            mimeType: 'video/mp4'
          })
        ],
        selectedSeasonKeys: ['team-current::player-current']
      }),
      { profileId: 'profile-1' }
    );
    expect(result.shareUrl).toBe('https://allplays.ai/athlete-profile.html?profileId=profile-1');
    expect(result.builderUrl).toContain('athlete-profile-builder.html');
  });

  it('removes an uploaded headshot when the highlight clip upload fails', async () => {
    const headshot = new File(['headshot'], 'headshot.png', { type: 'image/png' });
    const clip = new File(['clip-data'], 'clip.mp4', { type: 'video/mp4' });
    legacyPlayerDbMocks.deleteAthleteProfileMediaByPath.mockResolvedValue(undefined);
    legacyPlayerDbMocks.uploadAthleteProfileMedia
      .mockResolvedValueOnce({
        url: 'https://cdn.example.com/headshot.png',
        storagePath: 'athleteProfiles/profile-rollback/profile-photo/headshot.png',
        mimeType: 'image/png',
        sizeBytes: headshot.size,
        uploadedAtMs: 111,
        mediaType: 'image'
      })
      .mockRejectedValueOnce(new Error('clip upload failed'));

    await expect(
      saveParentAthleteProfileDraft({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
        } as any,
        teamId: 'team-current',
        playerId: 'player-current',
        profileId: 'profile-rollback',
        draft: {
          athlete: { name: 'Sam Player' },
          bio: {},
          privacy: 'public',
          clips: []
        },
        profilePhotoFile: headshot,
        highlightClipFile: clip
      })
    ).rejects.toThrow('clip upload failed');

    expect(legacyPlayerDbMocks.deleteAthleteProfileMediaByPath).toHaveBeenCalledWith(
      'athleteProfiles/profile-rollback/profile-photo/headshot.png'
    );
    expect(legacyPlayerDbMocks.saveAthleteProfile).not.toHaveBeenCalled();
  });

  it('rejects invalid athlete profile media before upload or save', async () => {
    await expect(
      saveParentAthleteProfileDraft({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
        } as any,
        teamId: 'team-current',
        playerId: 'player-current',
        draft: {
          athlete: { name: 'Sam Player' },
          bio: {},
          privacy: 'private',
          clips: []
        },
        profilePhotoFile: new File(['not image'], 'notes.txt', { type: 'text/plain' })
      })
    ).rejects.toThrow('Player photos must be image files.');

    await expect(
      saveParentAthleteProfileDraft({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
        } as any,
        teamId: 'team-current',
        playerId: 'player-current',
        draft: {
          athlete: { name: 'Sam Player' },
          bio: {},
          privacy: 'private',
          clips: []
        },
        highlightClipFile: {
          name: 'huge.mp4',
          type: 'video/mp4',
          size: 101 * 1024 * 1024
        } as File
      })
    ).rejects.toThrow('Choose a highlight clip under 100 MB.');

    expect(legacyPlayerDbMocks.uploadAthleteProfileMedia).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.saveAthleteProfile).not.toHaveBeenCalled();
  });

  it('saves ordered legacy-compatible clip lists with add remove reorder and upload placeholders', async () => {
    const clip = new File(['clip-data'], 'putback.mp4', { type: 'video/mp4' });
    legacyPlayerDbMocks.uploadAthleteProfileMedia.mockResolvedValueOnce({
      url: 'https://cdn.example.com/putback.mp4',
      storagePath: 'athlete-profile-media/parent-1/profile-1/putback.mp4',
      mediaType: 'video',
      mimeType: 'video/mp4',
      sizeBytes: clip.size,
      uploadedAtMs: 300
    });
    legacyPlayerDbMocks.saveAthleteProfile.mockImplementation(async (_userId, nextDraft, options) => ({
      id: options.profileId,
      ...nextDraft
    }));

    await saveParentAthleteProfileDraft({
      user: {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
      } as any,
      teamId: 'team-current',
      playerId: 'player-current',
      profileId: 'profile-1',
      draft: {
        athlete: { name: 'Sam Player' },
        bio: {},
        privacy: 'private',
        clips: [
          {
            id: 'clip-youtube',
            source: 'external',
            mediaType: 'link',
            title: 'Corner three',
            label: 'Semifinal',
            url: ' https://www.youtube.com/watch?v=LJNfHqRRhBI&t=30s '
          },
          {
            id: 'clip-upload-new',
            source: 'upload',
            mediaType: 'video',
            title: 'Putback',
            label: 'Finals',
            pendingUpload: true
          },
          {
            id: 'clip-kept',
            source: 'upload',
            mediaType: 'video',
            title: 'Existing kept clip',
            label: '',
            url: 'https://cdn.example.com/kept.mp4',
            storagePath: 'athlete-profile-media/parent-1/profile-1/kept.mp4',
            mimeType: 'video/mp4',
            sizeBytes: 2048,
            uploadedAtMs: 100
          }
        ]
      },
      highlightClipUploads: [{ id: 'clip-upload-new', file: clip, title: 'Putback', label: 'Finals' }]
    });

    expect(legacyPlayerDbMocks.uploadAthleteProfileMedia).toHaveBeenCalledWith('parent-1', 'profile-1', clip, { kind: 'clip' });
    expect(legacyPlayerDbMocks.saveAthleteProfile).toHaveBeenCalledWith(
      'parent-1',
      expect.objectContaining({
        clips: [
          {
            id: 'clip-youtube',
            source: 'external',
            mediaType: 'link',
            title: 'Corner three',
            label: 'Semifinal',
            url: 'https://www.youtube.com/watch?v=LJNfHqRRhBI&t=30s',
            storagePath: '',
            mimeType: '',
            sizeBytes: null,
            uploadedAtMs: null
          },
          {
            id: 'clip-upload-new',
            source: 'upload',
            mediaType: 'video',
            title: 'Putback',
            label: 'Finals',
            url: 'https://cdn.example.com/putback.mp4',
            storagePath: 'athlete-profile-media/parent-1/profile-1/putback.mp4',
            mimeType: 'video/mp4',
            sizeBytes: clip.size,
            uploadedAtMs: 300
          },
          {
            id: 'clip-kept',
            source: 'upload',
            mediaType: 'video',
            title: 'Existing kept clip',
            label: '',
            url: 'https://cdn.example.com/kept.mp4',
            storagePath: 'athlete-profile-media/parent-1/profile-1/kept.mp4',
            mimeType: 'video/mp4',
            sizeBytes: 2048,
            uploadedAtMs: 100
          }
        ]
      }),
      { profileId: 'profile-1' }
    );
  });

  it('validates external athlete profile clip links before save', async () => {
    expect(normalizeAthleteProfileHighlightClipUrl(' https://youtu.be/LJNfHqRRhBI ')).toBe('https://youtu.be/LJNfHqRRhBI');
    expect(normalizeAthleteProfileHighlightClipUrl('https://www.youtube.com/watch?v=LJNfHqRRhBI&t=30s')).toBe(
      'https://www.youtube.com/watch?v=LJNfHqRRhBI&t=30s'
    );
    expect(normalizeAthleteProfileHighlightClipUrl('https://www.hudl.com/video/3/123')).toBe('https://www.hudl.com/video/3/123');
    expect(() => normalizeAthleteProfileHighlightClipUrl('javascript:alert(1)')).toThrow('http or https');
    expect(() => normalizeAthleteProfileHighlightClipUrl('not a url')).toThrow('valid highlight clip link');

    await expect(
      saveParentAthleteProfileDraft({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
        } as any,
        teamId: 'team-current',
        playerId: 'player-current',
        profileId: 'profile-1',
        draft: {
          athlete: { name: 'Sam Player' },
          bio: {},
          privacy: 'private',
          clips: [{ id: 'clip-bad', source: 'external', url: 'ftp://video.example/clip.mp4' }]
        }
      })
    ).rejects.toThrow('http or https');

    expect(legacyPlayerDbMocks.uploadAthleteProfileMedia).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.saveAthleteProfile).not.toHaveBeenCalled();
  });

  it('uses the same URL policy for saved uploads and external highlights', async () => {
    expect(() => normalizeAthleteProfileHighlightClipUrl('https://user@example.test/clip')).toThrow();
    await expect(
      saveParentAthleteProfileDraft({
        user: { uid: 'parent-1', parentOf: [{ teamId: 'team-current', playerId: 'player-current' }] } as any,
        teamId: 'team-current',
        playerId: 'player-current',
        profileId: 'profile-1',
        draft: {
          athlete: { name: 'Sam Player' },
          bio: {},
          privacy: 'private',
          clips: [{ id: 'bad-upload', source: 'upload', mediaType: 'video', url: 'data:text/html,invalid' }]
        }
      })
    ).rejects.toThrow('http or https');
    expect(legacyPlayerDbMocks.saveAthleteProfile).not.toHaveBeenCalled();
  });

  it('cleans up uploaded athlete profile media when clip link validation fails', async () => {
    const headshot = new File(['headshot'], 'headshot.png', { type: 'image/png' });
    const clip = new File(['clip-data'], 'putback.mp4', { type: 'video/mp4' });
    legacyPlayerDbMocks.deleteAthleteProfileMediaByPath.mockResolvedValue(undefined);
    legacyPlayerDbMocks.uploadAthleteProfileMedia
      .mockResolvedValueOnce({
        url: 'https://cdn.example.com/headshot.png',
        storagePath: 'athlete-profile-media/parent-1/profile-1/headshot.png',
        mediaType: 'image',
        mimeType: 'image/png',
        sizeBytes: headshot.size,
        uploadedAtMs: 100
      })
      .mockResolvedValueOnce({
        url: 'https://cdn.example.com/putback.mp4',
        storagePath: 'athlete-profile-media/parent-1/profile-1/putback.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        sizeBytes: clip.size,
        uploadedAtMs: 200
      });

    await expect(
      saveParentAthleteProfileDraft({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
        } as any,
        teamId: 'team-current',
        playerId: 'player-current',
        profileId: 'profile-1',
        draft: {
          athlete: { name: 'Sam Player' },
          bio: {},
          privacy: 'private',
          clips: [
            { id: 'clip-bad', source: 'external', url: 'ftp://video.example/clip.mp4' },
            { id: 'clip-upload-new', source: 'upload', mediaType: 'video', pendingUpload: true }
          ]
        },
        profilePhotoFile: headshot,
        highlightClipUploads: [{ id: 'clip-upload-new', file: clip, title: 'Putback' }]
      })
    ).rejects.toThrow('http or https');

    expect(legacyPlayerDbMocks.deleteAthleteProfileMediaByPath).toHaveBeenCalledWith(
      'athlete-profile-media/parent-1/profile-1/headshot.png'
    );
    expect(legacyPlayerDbMocks.deleteAthleteProfileMediaByPath).toHaveBeenCalledWith(
      'athlete-profile-media/parent-1/profile-1/putback.mp4'
    );
    expect(legacyPlayerDbMocks.saveAthleteProfile).not.toHaveBeenCalled();
  });

  it('preserves privacy value through the save flow for both public and private', async () => {
    legacyPlayerDbMocks.saveAthleteProfile.mockImplementation(async (_userId, nextDraft, options) => ({
      id: options.profileId,
      ...nextDraft
    }));

    await saveParentAthleteProfileDraft({
      user: {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
      } as any,
      teamId: 'team-current',
      playerId: 'player-current',
      profileId: 'profile-1',
      draft: {
        athlete: { name: 'Sam Player' },
        bio: { position: 'Guard' },
        privacy: 'public',
        clips: [],
        selectedSeasonKeys: ['team-current::player-current']
      }
    });

    expect(legacyPlayerDbMocks.saveAthleteProfile).toHaveBeenCalledWith('parent-1', expect.objectContaining({ privacy: 'public' }), {
      profileId: 'profile-1'
    });

    legacyPlayerDbMocks.saveAthleteProfile.mockClear();
    legacyPlayerDbMocks.saveAthleteProfile.mockImplementation(async (_userId, nextDraft, options) => ({
      id: options.profileId,
      ...nextDraft
    }));

    await saveParentAthleteProfileDraft({
      user: {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-current', playerId: 'player-current' }]
      } as any,
      teamId: 'team-current',
      playerId: 'player-current',
      profileId: 'profile-1',
      draft: {
        athlete: { name: 'Sam Player' },
        bio: { position: 'Guard' },
        privacy: 'private',
        clips: [],
        selectedSeasonKeys: ['team-current::player-current']
      }
    });

    expect(legacyPlayerDbMocks.saveAthleteProfile).toHaveBeenCalledWith('parent-1', expect.objectContaining({ privacy: 'private' }), {
      profileId: 'profile-1'
    });
  });
});

describe('saveStaffPlayerRosterDetails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    legacyPlayerDbMocks.getTeam.mockResolvedValue({
      id: 'team-1',
      ownerId: 'owner-1',
      adminEmails: ['coach@example.com']
    });
    legacyPlayerDbMocks.uploadPlayerPhoto.mockResolvedValue({
      url: 'https://cdn.example.com/photo.jpg',
      path: 'profile-photos/teams/team-1/players/player-1/photo.jpg'
    });
    legacyPlayerDbMocks.updatePlayer.mockResolvedValue(undefined);
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue(null);
  });

  it('uses authenticated primary Storage for native roster photos', async () => {
    nativeRuntimeState.isNative = true;
    nativeStorageMocks.uploadNativePlayerPhotoFile.mockResolvedValue({
      url: 'https://primary.example/kid.jpg',
      path: 'profile-photos/teams/team-1/players/player-1/kid.jpg'
    });
    const file = new File(['photo'], 'kid.jpg', { type: 'image/jpeg' });

    await saveStaffPlayerRosterDetails({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      currentPlayer: { name: 'Sam Player' },
      name: 'Sam Player',
      photoFile: file
    });

    expect(nativeStorageMocks.uploadNativePlayerPhotoFile).toHaveBeenCalledWith(file, 'team-1', 'player-1');
    expect(legacyPlayerDbMocks.uploadPlayerPhoto).not.toHaveBeenCalled();
    expect(nativeFirestoreMutationMocks.commitNativeFirestoreWrites).toHaveBeenCalledWith([
      expect.objectContaining({
        pathSegments: ['teams', 'team-1', 'players', 'player-1'],
        data: expect.objectContaining({ photoUrl: 'https://primary.example/kid.jpg' })
      }),
      expect.objectContaining({
        pathSegments: ['teams', 'team-1', 'players', 'player-1', 'private', 'profile'],
        data: expect.objectContaining({
          photoPath: 'profile-photos/teams/team-1/players/player-1/kid.jpg'
        })
      })
    ]);
    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('removes a native roster photo when its player update fails', async () => {
    nativeRuntimeState.isNative = true;
    nativeStorageMocks.uploadNativePlayerPhotoFile.mockResolvedValue({
      url: 'https://primary.example/kid.jpg',
      path: 'profile-photos/teams/team-1/players/player-1/kid.jpg'
    });
    nativeFirestoreMutationMocks.commitNativeFirestoreWrites.mockRejectedValueOnce(new Error('write failed'));

    await expect(
      saveStaffPlayerRosterDetails({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player' },
        name: 'Sam Player',
        photoFile: new File(['photo'], 'kid.jpg', { type: 'image/jpeg' })
      })
    ).rejects.toThrow('write failed');

    expect(nativeStorageMocks.deleteNativePrimaryStorageFile).toHaveBeenCalledWith('profile-photos/teams/team-1/players/player-1/kid.jpg');
  });

  it('accepts an ambiguous native roster save after the private photo path confirms it committed', async () => {
    const newPath = 'profile-photos/teams/team-1/players/player-1/kid.jpg';
    nativeRuntimeState.isNative = true;
    nativeStorageMocks.uploadNativePlayerPhotoFile.mockResolvedValue({
      url: 'https://primary.example/kid.jpg',
      path: newPath
    });
    nativeFirestoreMutationMocks.commitNativeFirestoreWrites.mockRejectedValueOnce(
      Object.assign(new Error('The save may have completed.'), { commitStateUnknown: true })
    );
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce(null).mockResolvedValueOnce({ photoPath: newPath });

    const result = await saveStaffPlayerRosterDetails({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      currentPlayer: { name: 'Sam Player' },
      name: 'Sam Player',
      photoFile: new File(['photo'], 'kid.jpg', { type: 'image/jpeg' })
    });

    expect(result.payload).toMatchObject({ photoPath: newPath });
    expect(nativeStorageMocks.deleteNativePrimaryStorageFile).not.toHaveBeenCalledWith(newPath);
  });

  it('keeps a native roster photo when the authoritative commit check is unavailable', async () => {
    nativeRuntimeState.isNative = true;
    nativeStorageMocks.uploadNativePlayerPhotoFile.mockResolvedValue({
      url: 'https://primary.example/kid.jpg',
      path: 'profile-photos/teams/team-1/players/player-1/kid.jpg'
    });
    nativeFirestoreMutationMocks.commitNativeFirestoreWrites.mockRejectedValueOnce(
      Object.assign(new Error('The save may have completed.'), { commitStateUnknown: true })
    );
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('read unavailable'));

    await expect(
      saveStaffPlayerRosterDetails({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player' },
        name: 'Sam Player',
        photoFile: new File(['photo'], 'kid.jpg', { type: 'image/jpeg' })
      })
    ).rejects.toThrow('may have completed');

    expect(nativeStorageMocks.deleteNativePrimaryStorageFile).not.toHaveBeenCalled();
  });

  it('updates only dirty public roster fields and clears app cache', async () => {
    const file = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });

    const result = await saveStaffPlayerRosterDetails({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      currentPlayer: {
        name: 'Sam Player',
        number: '12',
        photoUrl: 'https://cdn.example.com/old.jpg'
      },
      name: 'Sam Player',
      number: '44',
      photoFile: file
    });

    expect(legacyPlayerDbMocks.uploadPlayerPhoto).toHaveBeenCalledWith(file, {
      returnUpload: true,
      teamId: 'team-1',
      playerId: 'player-1'
    });
    expect(legacyPlayerDbMocks.updatePlayer).toHaveBeenCalledWith('team-1', 'player-1', {
      number: '44',
      photoUrl: 'https://cdn.example.com/photo.jpg',
      photoPath: 'profile-photos/teams/team-1/players/player-1/photo.jpg'
    });
    expect(legacyPlayerDbMocks.setPlayerPrivateRosterProfileFields).not.toHaveBeenCalled();
    expect(appDataCacheMocks.clearAppDataCache).toHaveBeenCalledWith();
    // #5311: the TeamDetail roster reads teamDetailService's module-level
    // snapshot caches, so the save must invalidate them too.
    expect(teamDetailServiceMocks.invalidateTeamDetailBaseSnapshotCache).toHaveBeenCalledWith('team-1');
    expect(result).toEqual({
      updatedFields: ['number', 'photoUrl', 'photoPath'],
      payload: {
        number: '44',
        photoUrl: 'https://cdn.example.com/photo.jpg',
        photoPath: 'profile-photos/teams/team-1/players/player-1/photo.jpg'
      }
    });
  });

  it('rolls back a browser roster photo when the player update fails', async () => {
    legacyPlayerDbMocks.uploadPlayerPhoto.mockResolvedValueOnce({
      url: 'https://cdn.example.com/new-photo.jpg',
      path: 'player-photos/new-photo.jpg'
    });
    legacyPlayerDbMocks.updatePlayer.mockRejectedValueOnce(Object.assign(new Error('player update denied'), { code: 'permission-denied' }));

    await expect(
      saveStaffPlayerRosterDetails({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player' },
        name: 'Sam Player',
        photoFile: new File(['photo'], 'photo.jpg', { type: 'image/jpeg' })
      })
    ).rejects.toThrow('player update denied');

    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).toHaveBeenCalledWith('player-photos/new-photo.jpg');
  });

  it('keeps a browser roster photo when an authoritative read confirms an ambiguous update committed', async () => {
    const newPath = 'profile-photos/teams/team-1/players/player-1/new-photo.jpg';
    legacyPlayerDbMocks.uploadPlayerPhoto.mockResolvedValueOnce({
      url: 'https://cdn.example.com/new-photo.jpg',
      path: newPath
    });
    legacyPlayerDbMocks.updatePlayer.mockRejectedValueOnce(Object.assign(new Error('response unavailable'), { code: 'unavailable' }));
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce(null).mockResolvedValueOnce({ photoPath: newPath });

    const result = await saveStaffPlayerRosterDetails({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      currentPlayer: { name: 'Sam Player' },
      name: 'Sam Player',
      photoFile: new File(['photo'], 'photo.jpg', { type: 'image/jpeg' })
    });

    expect(result.payload).toMatchObject({ photoPath: newPath });
    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).not.toHaveBeenCalledWith(newPath);
  });

  it('fails closed before a replacement upload when the existing private photo path cannot load', async () => {
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockRejectedValueOnce(new Error('private profile unavailable'));
    const file = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });

    await expect(
      saveStaffPlayerRosterDetails({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player', photoUrl: 'https://cdn.example.com/old.jpg' },
        name: 'Sam Player',
        photoFile: file
      })
    ).rejects.toThrow('existing player photo state could not be loaded');

    expect(legacyPlayerDbMocks.uploadPlayerPhoto).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
  });

  it('accepts an ambiguous browser photo removal only after the private path confirms it committed', async () => {
    const oldPath = 'profile-photos/teams/team-1/players/player-1/old.jpg';
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce({ photoPath: oldPath }).mockResolvedValueOnce({ photoPath: null });
    legacyPlayerDbMocks.updatePlayer.mockRejectedValueOnce(Object.assign(new Error('response unavailable'), { code: 'unavailable' }));

    const result = await saveStaffPlayerRosterDetails({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      currentPlayer: { name: 'Sam Player', photoUrl: 'https://cdn.example.com/old.jpg' },
      name: 'Sam Player',
      removePhoto: true
    });

    expect(result.payload).toMatchObject({ photoUrl: null, photoPath: null });
    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).toHaveBeenCalledWith(oldPath);
  });

  it('preserves the prior photo when an ambiguous browser removal is not committed', async () => {
    const oldPath = 'profile-photos/teams/team-1/players/player-1/old.jpg';
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue({ photoPath: oldPath });
    legacyPlayerDbMocks.updatePlayer.mockRejectedValueOnce(Object.assign(new Error('response unavailable'), { code: 'unavailable' }));

    await expect(
      saveStaffPlayerRosterDetails({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player', photoUrl: 'https://cdn.example.com/old.jpg' },
        name: 'Sam Player',
        removePhoto: true
      })
    ).rejects.toThrow('response unavailable');

    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).not.toHaveBeenCalledWith(oldPath);
  });

  it('preserves the prior photo when an ambiguous browser removal cannot be confirmed', async () => {
    const oldPath = 'profile-photos/teams/team-1/players/player-1/old.jpg';
    legacyPlayerDbMocks.getPlayerPrivateProfile
      .mockResolvedValueOnce({ photoPath: oldPath })
      .mockRejectedValueOnce(new Error('read unavailable'));
    legacyPlayerDbMocks.updatePlayer.mockRejectedValueOnce(Object.assign(new Error('response unavailable'), { code: 'unavailable' }));

    await expect(
      saveStaffPlayerRosterDetails({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player', photoUrl: 'https://cdn.example.com/old.jpg' },
        name: 'Sam Player',
        removePhoto: true
      })
    ).rejects.toThrow('response unavailable');

    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).not.toHaveBeenCalledWith(oldPath);
  });

  it('deletes the prior permanent player photo only after a replacement is confirmed', async () => {
    const oldPath = 'profile-photos/teams/team-1/players/player-1/old.jpg';
    const newPath = 'profile-photos/teams/team-1/players/player-1/new.jpg';
    legacyPlayerDbMocks.uploadPlayerPhoto.mockResolvedValueOnce({
      url: 'https://cdn.example.com/new.jpg',
      path: newPath
    });

    await saveStaffPlayerRosterDetails({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      currentPlayer: { name: 'Sam Player', photoUrl: 'https://cdn.example.com/old.jpg', photoPath: oldPath },
      name: 'Sam Player',
      photoFile: new File(['photo'], 'new.jpg', { type: 'image/jpeg' })
    });

    expect(legacyPlayerDbMocks.updatePlayer).toHaveBeenCalledWith(
      'team-1',
      'player-1',
      expect.objectContaining({
        photoPath: newPath
      })
    );
    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).toHaveBeenCalledWith(oldPath);
  });

  it('rejects roster edits from parent-only users', async () => {
    await expect(
      saveStaffPlayerRosterDetails({
        user: {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player', number: '12' },
        name: 'Sam Player',
        number: '12'
      })
    ).rejects.toThrow('Only team owners and admins can edit roster details.');

    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
    expect(appDataCacheMocks.clearAppDataCache).not.toHaveBeenCalled();
    expect(teamDetailServiceMocks.invalidateTeamDetailBaseSnapshotCache).not.toHaveBeenCalled();
  });

  it('rejects roster edits from coachOf-only users without team admin rights', async () => {
    await expect(
      saveStaffPlayerRosterDetails({
        user: {
          uid: 'coach-2',
          email: 'assistant@example.com',
          coachOf: ['team-1']
        } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        currentPlayer: { name: 'Sam Player', number: '12' },
        name: 'Sam Player',
        number: '12'
      })
    ).rejects.toThrow('Only team owners and admins can edit roster details.');

    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
    expect(appDataCacheMocks.clearAppDataCache).not.toHaveBeenCalled();
  });
});

describe('updateParentPlayerEditableProfile native photo upload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nativeRuntimeState.isNative = true;
    nativeStorageMocks.uploadNativePlayerPhotoFile.mockResolvedValue({
      url: 'https://primary.example/parent-kid.jpg',
      path: 'profile-photos/teams/team-1/players/player-1/kid.jpg'
    });
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue(null);
  });

  it('uses the linked player path and saves the resulting URL', async () => {
    const file = new File(['photo'], 'kid.jpg', { type: 'image/jpeg' });

    await updateParentPlayerEditableProfile({
      user: {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      photoFile: file
    });

    expect(nativeStorageMocks.uploadNativePlayerPhotoFile).toHaveBeenCalledWith(file, 'team-1', 'player-1');
    expect(legacyPlayerDbMocks.uploadPlayerPhoto).not.toHaveBeenCalled();
    expect(nativeFirestoreMutationMocks.commitNativeFirestoreWrites).toHaveBeenCalledWith([
      expect.objectContaining({
        pathSegments: ['teams', 'team-1', 'players', 'player-1', 'private', 'profile'],
        data: expect.objectContaining({
          photoPath: 'profile-photos/teams/team-1/players/player-1/kid.jpg'
        })
      }),
      expect.objectContaining({
        pathSegments: ['teams', 'team-1', 'players', 'player-1'],
        data: expect.objectContaining({
          photoUrl: 'https://primary.example/parent-kid.jpg'
        })
      })
    ]);
    expect(legacyPlayerDbMocks.updatePlayerPrivateProfile).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.updatePlayerProfile).not.toHaveBeenCalled();
  });

  it('accepts an ambiguous native parent photo save after the private path confirms it committed', async () => {
    const newPath = 'profile-photos/teams/team-1/players/player-1/kid.jpg';
    nativeFirestoreMutationMocks.commitNativeFirestoreWrites.mockRejectedValueOnce(
      Object.assign(new Error('The save may have completed.'), { commitStateUnknown: true })
    );
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce(null).mockResolvedValueOnce({ photoPath: newPath });

    const result = await updateParentPlayerEditableProfile({
      user: {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      photoFile: new File(['photo'], 'kid.jpg', { type: 'image/jpeg' })
    });

    expect(result).toMatchObject({ photoPath: newPath });
    expect(nativeStorageMocks.deleteNativePrimaryStorageFile).not.toHaveBeenCalledWith(newPath);
  });

  it('removes an ambiguous native parent photo after the private path proves it did not commit', async () => {
    const newPath = 'profile-photos/teams/team-1/players/player-1/kid.jpg';
    nativeFirestoreMutationMocks.commitNativeFirestoreWrites.mockRejectedValueOnce(
      Object.assign(new Error('The save may have completed.'), { commitStateUnknown: true })
    );
    legacyPlayerDbMocks.getPlayerPrivateProfile
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ photoPath: 'profile-photos/teams/team-1/players/player-1/old.jpg' });

    await expect(
      updateParentPlayerEditableProfile({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        photoFile: new File(['photo'], 'kid.jpg', { type: 'image/jpeg' })
      })
    ).rejects.toThrow('may have completed');

    expect(nativeStorageMocks.deleteNativePrimaryStorageFile).toHaveBeenCalledWith(newPath);
  });

  it('keeps a native parent photo when the authoritative commit check is unavailable', async () => {
    nativeFirestoreMutationMocks.commitNativeFirestoreWrites.mockRejectedValueOnce(
      Object.assign(new Error('The save may have completed.'), { commitStateUnknown: true })
    );
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('read unavailable'));

    await expect(
      updateParentPlayerEditableProfile({
        user: {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        photoFile: new File(['photo'], 'kid.jpg', { type: 'image/jpeg' })
      })
    ).rejects.toThrow('may have completed');

    expect(nativeStorageMocks.deleteNativePrimaryStorageFile).not.toHaveBeenCalled();
  });
});

describe('updateParentPlayerEditableProfile browser photo durability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nativeRuntimeState.isNative = false;
    legacyPlayerDbMocks.updatePlayerPrivateProfile.mockResolvedValue(undefined);
    legacyPlayerDbMocks.uploadPlayerPhoto.mockResolvedValue({
      url: 'https://primary.example/parent-new.jpg',
      path: 'profile-photos/teams/team-1/players/player-1/new.jpg'
    });
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue(null);
  });

  it('recovers a post-commit response error and then removes the prior referenced photo', async () => {
    const oldPath = 'profile-photos/teams/team-1/players/player-1/old.jpg';
    const newPath = 'profile-photos/teams/team-1/players/player-1/new.jpg';
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValueOnce({ photoPath: oldPath }).mockResolvedValueOnce({ photoPath: newPath });
    legacyPlayerDbMocks.updatePlayerProfile.mockRejectedValueOnce(
      Object.assign(new Error('response unavailable'), { code: 'unavailable' })
    );

    const result = await updateParentPlayerEditableProfile({
      user: { uid: 'parent-1', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      photoFile: new File(['photo'], 'new.jpg', { type: 'image/jpeg' })
    });

    expect(result).toMatchObject({ photoPath: newPath });
    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).toHaveBeenCalledWith(oldPath);
    expect(legacyPlayerDbMocks.deleteLegacyImageUpload).not.toHaveBeenCalledWith(newPath);
  });

  it('fails closed before parent upload when the existing private photo path cannot load', async () => {
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockRejectedValueOnce(new Error('private profile unavailable'));

    await expect(
      updateParentPlayerEditableProfile({
        user: { uid: 'parent-1', parentOf: [{ teamId: 'team-1', playerId: 'player-1' }] } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        photoFile: new File(['photo'], 'new.jpg', { type: 'image/jpeg' })
      })
    ).rejects.toThrow('existing player photo state could not be loaded');

    expect(legacyPlayerDbMocks.uploadPlayerPhoto).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.updatePlayerProfile).not.toHaveBeenCalled();
  });
});

describe('savePlayerCustomRosterFieldValues', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    legacyPlayerDbMocks.getTeam.mockResolvedValue({
      id: 'team-1',
      ownerId: 'owner-1',
      adminEmails: ['coach@example.com']
    });
    legacyPlayerDbMocks.getPlayers.mockResolvedValue([
      {
        id: 'player-1',
        profile: {
          position: 'Guard',
          customFields: {
            nickname: 'Rocket',
            stale: 'delete me'
          }
        }
      }
    ]);
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue({
      rosterFields: {
        jerseySize: 'YM'
      }
    });
    legacyPlayerDbMocks.getRosterFieldDefinitions.mockResolvedValue([
      { key: 'nickname', label: 'Nickname', type: 'text', visibility: 'team', sortOrder: 1 },
      { key: 'jerseySize', label: 'Jersey Size', type: 'menu', visibility: 'admins', options: ['YS', 'YM'], sortOrder: 2 }
    ]);
    legacyPlayerDbMocks.updatePlayer.mockResolvedValue(undefined);
    legacyPlayerDbMocks.setPlayerPrivateRosterProfileFields.mockResolvedValue(undefined);
    legacyPlayerDbMocks.updatePlayerWithPrivateRosterProfileFields.mockResolvedValue(undefined);
  });

  it('writes only public custom roster values to the public player doc', async () => {
    legacyPlayerDbMocks.getRosterFieldDefinitions.mockResolvedValue([
      { key: 'nickname', label: 'Nickname', type: 'text', visibility: 'public', sortOrder: 1 },
      { key: 'birthDate', label: 'Birth Date', type: 'date', visibility: 'team', sortOrder: 2 },
      { key: 'jerseySize', label: 'Jersey Size', type: 'menu', visibility: 'parents', options: ['YS', 'YM'], sortOrder: 3 },
      { key: 'medicalNote', label: 'Medical Note', type: 'text', visibility: 'admins', sortOrder: 4 }
    ]);

    await savePlayerCustomRosterFieldValues({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      values: {
        nickname: 'Speedy',
        birthDate: '2014-02-03',
        jerseySize: 'YS',
        medicalNote: 'Do not store in parent-readable profile',
        stale: 'must not resurrect deleted definitions'
      }
    });

    expect(legacyPlayerDbMocks.updatePlayerWithPrivateRosterProfileFields).toHaveBeenCalledWith(
      'team-1',
      'player-1',
      {
        profile: {
          position: 'Guard',
          customFields: {
            nickname: 'Speedy'
          }
        }
      },
      {
        birthDate: '2014-02-03',
        jerseySize: 'YS'
      }
    );
  });

  it('migrates legacy protected fields and ignores legacy public visibility in app saves', async () => {
    legacyPlayerDbMocks.getPlayers.mockResolvedValue([
      {
        id: 'player-1',
        profile: {
          birthDate: '2014-02-03',
          customFields: { grade: '6', nickname: 'Rocket' }
        }
      }
    ]);
    legacyPlayerDbMocks.getRosterFieldDefinitions.mockResolvedValue([
      { key: 'nickname', label: 'Nickname', type: 'text', visibility: 'public', sortOrder: 1 },
      { key: 'grade', label: 'Grade', type: 'text', visibility: 'public', sortOrder: 2 }
    ]);

    await savePlayerCustomRosterFieldValues({
      user: { uid: 'coach-1', email: 'coach@example.com' } as any,
      teamId: 'team-1',
      playerId: 'player-1',
      values: { nickname: 'Speedy', grade: '7' }
    });

    expect(legacyPlayerDbMocks.updatePlayerWithPrivateRosterProfileFields).toHaveBeenCalledWith(
      'team-1',
      'player-1',
      {
        profile: { customFields: { nickname: 'Speedy' } }
      },
      {
        birthDate: '2014-02-03',
        jerseySize: 'YM',
        grade: '7'
      }
    );
  });

  it('does not fall back to independent writes when the atomic profile migration fails', async () => {
    legacyPlayerDbMocks.updatePlayerWithPrivateRosterProfileFields.mockRejectedValueOnce(new Error('batch failed'));

    await expect(
      savePlayerCustomRosterFieldValues({
        user: { uid: 'coach-1', email: 'coach@example.com' } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        values: { nickname: 'Speedy' }
      })
    ).rejects.toThrow('batch failed');

    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.setPlayerPrivateRosterProfileFields).not.toHaveBeenCalled();
  });

  it('rejects custom roster field edits from linked parent-only users', async () => {
    await expect(
      savePlayerCustomRosterFieldValues({
        user: {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        values: { nickname: 'Speedy' }
      })
    ).rejects.toThrow('Only team owners and admins can edit custom roster fields.');

    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.setPlayerPrivateRosterProfileFields).not.toHaveBeenCalled();
  });

  it('rejects custom roster field edits from coachOf-only users without team admin rights', async () => {
    await expect(
      savePlayerCustomRosterFieldValues({
        user: {
          uid: 'coach-2',
          email: 'assistant@example.com',
          coachOf: ['team-1']
        } as any,
        teamId: 'team-1',
        playerId: 'player-1',
        values: { nickname: 'Speedy' }
      })
    ).rejects.toThrow('Only team owners and admins can edit custom roster fields.');

    expect(legacyPlayerDbMocks.updatePlayer).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.setPlayerPrivateRosterProfileFields).not.toHaveBeenCalled();
  });
});

function buildDiamondPlayerGame(id: string, revision = 8) {
  return {
    id,
    teamId: 'team-1',
    status: 'completed',
    date: `2026-03-${String(revision).padStart(2, '0')}T18:00:00Z`,
    trackingEngine: 'diamond-v2',
    diamondProjectionStatus: 'current',
    diamondProjectionComplete: true,
    diamondProjectionRevision: revision,
    diamondScorebookInstanceId: `00000000-0000-4000-8000-${String(revision).padStart(12, '0')}`,
    diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
    diamondStatConfigSnapshotHash: `sha256:${'b'.repeat(64)}`,
    diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
    rulesProfileId: 'baseball-youth@1'
  };
}

function arrangeDefaultDiamondPlayerStatConfig() {
  const config = {
    id: 'baseball',
    baseType: 'Baseball',
    statDefinitions: [{ id: 'h', label: 'Hits', scope: 'player', visibility: 'public' }]
  };
  legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
  legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(config as any);
  return config;
}

function buildDiamondScheduleEvent(id = 'diamond-game-1', overrides: Record<string, unknown> = {}) {
  return {
    eventKey: `team-1-${id}-player-1`,
    id,
    teamId: 'team-1',
    teamName: 'Comets',
    type: 'game',
    date: new Date('2026-03-01T18:00:00Z'),
    endDate: null,
    location: 'Field 1',
    opponent: 'Owls',
    childId: 'player-1',
    childName: 'Sam Player',
    isDbGame: true,
    isCancelled: false,
    status: 'completed',
    trackingEngine: 'diamond-v2',
    assignments: [],
    openAssignmentCount: 0,
    ...overrides
  };
}

async function useRealDiamondStatConfigSnapshotImplementation() {
  const actual = await vi.importActual<typeof import('./diamondStatConfigSnapshot')>('./diamondStatConfigSnapshot');
  diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation.mockImplementation(
    actual.currentDiamondStatConfigMatchesActivation
  );
  diamondStatConfigSnapshotMocks.buildActivationPinnedDiamondPresentationConfig.mockImplementation(
    actual.buildActivationPinnedDiamondPresentationConfig
  );
  return actual;
}

function buildDiamondPlayerPublicStat(game: ReturnType<typeof buildDiamondPlayerGame>, { hits = 1, sourcePlayIds = [] as string[] } = {}) {
  return {
    schemaVersion: 1,
    trackingEngine: 'diamond-v2',
    projectionSchemaVersion: 1,
    playerId: 'player-1',
    playerName: 'Sam Player',
    playerNumber: '',
    sourceRevision: game.diamondProjectionRevision,
    checkpointHash: game.diamondProjectionCheckpointHash,
    complete: true,
    participated: true,
    participationStatus: 'appeared',
    participationSource: 'diamond-v2',
    publicStatIds: ['h'],
    stats: { h: hits },
    observedStats: {},
    derivedStats: {},
    observedDerivedStats: {},
    statCoverage: { h: 'complete' },
    statSources: sourcePlayIds.length ? { h: sourcePlayIds } : {},
    sourcePlayIds,
    unavailableDerivedStats: [],
    missingStatFamilies: [],
    coverage: { batting: 'complete' },
    teamId: 'team-1',
    diamondGameId: game.id,
    instanceId: game.diamondScorebookInstanceId,
    diamondScorebookInstanceId: game.diamondScorebookInstanceId,
    projectionGeneration: game.diamondScorebookInstanceId,
    statConfigSnapshotHash: game.diamondStatConfigSnapshotHash,
    projectionHash: game.diamondProjectionHash
  };
}

function buildDiamondPlayerPublicStats(game: ReturnType<typeof buildDiamondPlayerGame>, stats: Record<string, number>) {
  const publicStatIds = Object.keys(stats).sort();
  return {
    ...buildDiamondPlayerPublicStat(game),
    publicStatIds,
    stats,
    statCoverage: Object.fromEntries(publicStatIds.map((id) => [id, 'complete']))
  };
}

describe('loadParentPlayerDetail custom roster fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    legacyPlayerDbMocks.collectRosterParentContacts.mockReturnValue([]);
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: []
    });
    legacyPlayerDbMocks.getTeam.mockResolvedValue({
      id: 'team-1',
      name: 'Comets',
      adminEmails: ['coach@example.com']
    });
    legacyPlayerDbMocks.getPlayers.mockResolvedValue([
      {
        id: 'player-1',
        name: 'Sam Player',
        parents: [{ name: 'Jordan Parent', email: 'jordan@example.com', relation: 'Parent', source: 'household' }],
        profile: {
          customFields: {
            nickname: 'Rocket'
          }
        }
      }
    ]);
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue({
      rosterFields: {
        jerseySize: 'YM'
      }
    });
    legacyPlayerDbMocks.getRosterFieldDefinitions.mockResolvedValue([
      { key: 'nickname', label: 'Nickname', type: 'text', visibility: 'team', sortOrder: 1 },
      { key: 'jerseySize', label: 'Jersey Size', type: 'menu', visibility: 'admins', options: ['YS', 'YM'], sortOrder: 2 }
    ]);
    legacyPlayerDbMocks.getGames.mockResolvedValue([]);
    legacyPlayerDbMocks.getAggregatedStatsForGames.mockResolvedValue({});
    legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer.mockResolvedValue({});
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([]);
    legacyPlayerDbMocks.getGameEvents.mockResolvedValue([]);
    gameReportMocks.loadGameReportPlays.mockResolvedValue({
      game: {},
      plays: [],
      playsFresh: true
    });
    legacyPlayerDbMocks.listCertificatesForPlayer.mockResolvedValue([]);
    legacyPlayerDbMocks.getPublicTrackingItems.mockResolvedValue([]);
    legacyPlayerDbMocks.getPlayerTrackingStatuses.mockResolvedValue([]);
    legacyPlayerDbMocks.listAthleteProfilesForParent.mockResolvedValue([]);
    profileServiceMocks.loadProfileDocument.mockResolvedValue(null);
  });

  it('applies roster field privacy so parents do not receive admin-only custom values', async () => {
    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.listAthleteProfilesForParent).not.toHaveBeenCalled();
    expect(detail.athleteProfile).toEqual(
      expect.objectContaining({
        profile: null,
        shareUrl: '',
        builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-1&playerId=player-1',
        seasonOptions: [
          expect.objectContaining({
            seasonKey: 'team-1::player-1'
          })
        ]
      })
    );
    expect(detail.customRosterFields).toEqual([
      expect.objectContaining({
        key: 'nickname',
        label: 'Nickname',
        value: 'Rocket'
      })
    ]);
    expect(detail.customRosterFields.some((field) => field.key === 'jerseySize')).toBe(false);
    expect(JSON.stringify(detail.customRosterFields)).not.toContain('YM');
  });

  it('does not load team games or collect clips for the initial detail payload', async () => {
    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getGames).not.toHaveBeenCalled();
    expect(legacyPlayerProfileMocks.collectPlayerVideoClips).not.toHaveBeenCalled();
    expect(detail.clips).toEqual([]);
  });

  it('preserves partial schedule evidence instead of confirming an empty recent history', async () => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: [],
      isPartial: true
    });

    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail).toMatchObject({
      scheduleLoadStatus: 'partial',
      scheduleLoadError: 'Some schedule sources are temporarily unavailable. Recent games may be incomplete.',
      events: [],
      statRows: []
    });
  });

  it.each([60, -30])('keeps a live game scheduled %i minutes from now in reports but out of incentives (#5319)', async (offset) => {
    const now = Date.now();
    const liveGame = {
      eventKey: 'team-1-live-game-1-player-1',
      id: 'live-game-1',
      teamId: 'team-1',
      teamName: 'Comets',
      type: 'game',
      date: new Date(now + offset * 60 * 1000),
      endDate: null,
      location: 'Main Gym',
      opponent: 'Tigers',
      childId: 'player-1',
      childName: 'Sam Player',
      isDbGame: true,
      isCancelled: false,
      status: 'scheduled',
      liveStatus: 'live',
      homeScore: 3,
      awayScore: 0,
      assignments: [],
      openAssignmentCount: 0
    };
    const futureGame = {
      ...liveGame,
      eventKey: 'team-1-future-game-1-player-1',
      id: 'future-game-1',
      date: new Date(now + 2 * 60 * 60 * 1000),
      liveStatus: 'scheduled',
      homeScore: null,
      awayScore: null
    };
    const priorGames = Array.from({ length: 6 }, (_, index) => ({
      ...liveGame,
      eventKey: `team-1-prior-${index}-player-1`,
      id: `prior-${index}`,
      date: new Date(now - (index + 1) * 24 * 60 * 60 * 1000),
      status: 'completed',
      liveStatus: 'completed'
    }));
    const schedule = {
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: [futureGame, liveGame, ...priorGames]
    };
    const user = {
      uid: 'parent-1',
      email: 'parent@example.com',
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
    } as any;
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValueOnce(schedule).mockResolvedValueOnce({
      ...schedule,
      events: [futureGame, { ...liveGame, status: 'completed', liveStatus: 'completed' }, ...priorGames]
    });
    let liveGameReads = 0;
    await legacyPlayerDbMocks.getAggregatedStatsForPlayer.withImplementation(
      async (_teamId, gameId) => ({ pts: gameId === liveGame.id ? (++liveGameReads === 1 ? 2 : 6) : 1 }),
      async () => {
        await legacyPlayerProfileMocks.calculateEarnings.withImplementation(
          (_rules, stats) => ({ totalCents: stats.pts * 100, uncappedTotalCents: stats.pts * 100, wasCapped: false, breakdown: [] }),
          async () => {
            const liveDetail = await loadParentPlayerDetail(user, 'team-1', 'player-1');
            expect(liveDetail.statRows.map((row) => row.event.id)).toEqual([liveGame.id, ...priorGames.slice(0, 5).map(({ id }) => id)]);
            expect(liveDetail.statRows[0]).toMatchObject({ isLive: true, stats: { pts: 2 } });
            expect(liveDetail.incentives.seasonGameEarnings.map((earning) => earning.event.id)).toEqual(priorGames.map(({ id }) => id));
            expect(liveDetail.incentives.unpaidCents).toBe(600);

            const finalDetail = await loadParentPlayerDetail(user, 'team-1', 'player-1');
            expect(finalDetail.incentives.seasonGameEarnings.map((earning) => earning.event.id)).toEqual([
              liveGame.id,
              ...priorGames.slice(0, 5).map(({ id }) => id)
            ]);
            expect(finalDetail.incentives.seasonGameEarnings[0]).toMatchObject({ paid: false, totalCents: 600 });
            expect(finalDetail.incentives.unpaidCents).toBe(1100);
          }
        );
      }
    );
  });

  it('includes a live future-dated game in the full stats detail (#5319)', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([
      {
        id: 'live-game-1',
        status: 'scheduled',
        liveStatus: 'live',
        liveHasData: true,
        date: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        opponent: 'Tigers'
      }
    ]);
    legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer.mockResolvedValue({
      stats: { pts: 2 },
      timeMs: 0
    });

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.statRows).toHaveLength(1);
    expect(detail.statRows[0]).toEqual(
      expect.objectContaining({
        isLive: true,
        stats: { pts: 2 }
      })
    );
  });

  it('accepts a linked-parent Diamond schedule event only when its propagated snapshot hash matches the real catalog', async () => {
    const actualSnapshot = await useRealDiamondStatConfigSnapshotImplementation();
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }],
      diamondPublicTeamStatIds: []
    };
    const snapshotHash = actualSnapshot.buildDiamondStatConfigSnapshotHash({
      teamId: 'team-1',
      configId: config.id,
      config
    });
    const scheduleEvent = buildDiamondScheduleEvent('diamond-game-1', {
      statTrackerConfigId: config.id,
      diamondStatConfigSnapshotHash: snapshotHash,
      diamondScorebookInstanceId: '00000000-0000-4000-8000-000000000001',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: 8,
      diamondProjectionCheckpointHash: `sha256:${'a'.repeat(64)}`,
      diamondProjectionHash: `sha256:${'c'.repeat(64)}`,
      rulesProfileId: 'baseball-youth@1',
      isPublicProjection: false
    });
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: [scheduleEvent]
    });
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue(
      buildDiamondPlayerPublicStat(scheduleEvent as unknown as ReturnType<typeof buildDiamondPlayerGame>, { hits: 2 })
    );

    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(snapshotHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(detail.statRows[0]).toMatchObject({
      event: {
        id: 'diamond-game-1',
        diamondStatConfigSnapshotHash: snapshotHash
      },
      stats: { h: 2 },
      statPresentation: { isDiamond: true, projection: { pending: false } }
    });
    expect(diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledWith(
      'teams/team-1/games/diamond-game-1/diamondStatGenerations/00000000-0000-4000-8000-000000000001/publicPlayerStats',
      'player-1'
    );
  });

  it('fails a linked-parent Diamond schedule event closed when the real matcher rejects a same-ID mutation', async () => {
    const actualSnapshot = await useRealDiamondStatConfigSnapshotImplementation();
    const activatedConfig = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }],
      diamondPublicTeamStatIds: []
    };
    const mutatedConfig = {
      ...activatedConfig,
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'private' }]
    };
    const snapshotHash = actualSnapshot.buildDiamondStatConfigSnapshotHash({
      teamId: 'team-1',
      configId: activatedConfig.id,
      config: activatedConfig
    });
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: [
        buildDiamondScheduleEvent('diamond-game-1', {
          statTrackerConfigId: activatedConfig.id,
          diamondStatConfigSnapshotHash: snapshotHash,
          isPublicProjection: false
        })
      ]
    });
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([mutatedConfig]);

    await expect(
      loadParentPlayerDetail(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('keeps a projection-only Diamond schedule row pending without requiring unavailable private config evidence', async () => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: [buildDiamondScheduleEvent('projected-game-1', { isPublicProjection: true })]
    });
    legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('private config unavailable'));

    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.events).toHaveLength(1);
    expect(detail.statRows[0]).toMatchObject({
      event: { id: 'projected-game-1', isPublicProjection: true },
      stats: {},
      statPresentation: {
        isDiamond: true,
        projection: { pending: true }
      }
    });
    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['repeated config read failure', () => legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('Config read unavailable.'))],
    [
      'complete config read with no matching Diamond config',
      () => {
        legacyPlayerDbMocks.getConfigs.mockResolvedValue([]);
        legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(null);
      }
    ],
    [
      'nonempty config catalog missing the game config ID',
      () => {
        scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
          children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
          events: [{ ...buildDiamondScheduleEvent(), statTrackerConfigId: 'required-config' }]
        });
        legacyPlayerDbMocks.getConfigs.mockResolvedValue([
          {
            id: 'other-config',
            baseType: 'Baseball',
            statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }]
          }
        ]);
      }
    ]
  ])('does not serialize empty recent Diamond stats after %s', async (_label, arrangeConfigRead) => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: [buildDiamondScheduleEvent()]
    });
    arrangeConfigRead();

    await expect(
      loadParentPlayerDetail(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('includes parent-visible private roster field values for linked parents', async () => {
    legacyPlayerDbMocks.getRosterFieldDefinitions.mockResolvedValue([
      { key: 'nickname', label: 'Nickname', type: 'text', visibility: 'team', sortOrder: 1 },
      { key: 'jerseySize', label: 'Jersey Size', type: 'menu', visibility: 'parents', options: ['YS', 'YM'], sortOrder: 2 }
    ]);

    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.customRosterFields).toEqual([
      expect.objectContaining({ key: 'nickname', value: 'Rocket' }),
      expect.objectContaining({ key: 'jerseySize', value: 'YM' })
    ]);
  });

  it('includes admin-only custom roster fields for team staff', async () => {
    const detail = await loadParentPlayerDetail(
      {
        uid: 'coach-1',
        email: 'coach@example.com',
        parentOf: []
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.customRosterFields).toEqual([
      expect.objectContaining({ key: 'nickname', value: 'Rocket' }),
      expect.objectContaining({ key: 'jerseySize', value: 'YM' })
    ]);
    expect(detail.access.canEditRosterDetails).toBe(true);
    expect(detail.access.canEditCustomRosterFields).toBe(true);
  });

  it('shows linked family contacts to non-parent team viewers without loading private profile data', async () => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'linked-player', playerName: 'Linked Player' }],
      events: []
    });
    legacyPlayerDbMocks.getPlayers.mockResolvedValue([
      {
        id: 'player-1',
        name: 'Sam Player',
        parents: [{ name: 'Jordan Parent', email: 'jordan@example.com', relation: 'Parent', source: 'household' }]
      },
      { id: 'linked-player', name: 'Linked Player' }
    ]);
    legacyPlayerDbMocks.collectRosterParentContacts.mockReturnValue([
      { name: 'Jordan Parent', email: 'jordan@example.com', relation: 'Parent', source: 'household' }
    ]);

    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-2',
        email: 'teammate@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'linked-player' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.access.isLinkedParent).toBe(false);
    expect(legacyPlayerDbMocks.getPlayerPrivateProfile).not.toHaveBeenCalled();
    expect(legacyPlayerDbMocks.collectRosterParentContacts).toHaveBeenCalledWith(expect.objectContaining({ id: 'player-1' }), {
      includeImported: false,
      includeFamilyContacts: true,
      includeHousehold: true
    });
    expect(detail.familyContacts).toEqual([
      expect.objectContaining({ name: 'Jordan Parent', email: 'jordan@example.com', relation: 'Parent' })
    ]);
    expect(detail.privateProfile).toBeNull();
  });

  it('allows staff to load a player detail route without a linked parent relationship', async () => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [],
      events: []
    });

    const detail = await loadParentPlayerDetail(
      {
        uid: 'coach-2',
        email: 'assistant@example.com',
        coachOf: ['team-1'],
        parentOf: []
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.child).toEqual(
      expect.objectContaining({
        teamId: 'team-1',
        playerId: 'player-1',
        playerName: 'Sam Player'
      })
    );
    expect(detail.access.isTeamStaff).toBe(true);
  });

  it('refreshes the profile access fields before rejecting a linked parent route', async () => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [],
      events: []
    });
    profileServiceMocks.loadProfileDocument.mockResolvedValue({
      parentOf: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      parentPlayerKeys: ['team-1::player-1']
    });

    const detail = await loadParentPlayerDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [],
        parentPlayerKeys: []
      } as any,
      'team-1',
      'player-1'
    );

    expect(profileServiceMocks.loadProfileDocument).toHaveBeenCalledWith('parent-1');
    expect(scheduleServiceMocks.loadParentPlayerSchedule).toHaveBeenLastCalledWith(
      expect.objectContaining({
        parentOf: expect.arrayContaining([expect.objectContaining({ teamId: 'team-1', playerId: 'player-1' })]),
        parentPlayerKeys: expect.arrayContaining(['team-1::player-1'])
      }),
      { teamId: 'team-1', playerId: 'player-1' }
    );
    expect(detail.child).toEqual(
      expect.objectContaining({
        teamId: 'team-1',
        playerId: 'player-1',
        playerName: 'Sam Player'
      })
    );
    expect(detail.access.isLinkedParent).toBe(true);
  });

  it('keeps coachOf-only users read-only for custom roster fields', async () => {
    const detail = await loadParentPlayerDetail(
      {
        uid: 'coach-2',
        email: 'assistant@example.com',
        coachOf: ['team-1'],
        parentOf: []
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.access.isTeamStaff).toBe(true);
    expect(detail.access.canEditRosterDetails).toBe(false);
    expect(detail.access.canEditCustomRosterFields).toBe(false);
    expect(detail.customRosterFields).toEqual([expect.objectContaining({ key: 'nickname', value: 'Rocket' })]);
    expect(detail.customRosterFields.some((field) => field.key === 'jerseySize')).toBe(false);
  });

  it('loads video clips on demand and limits the player clips to 8', async () => {
    const games = [{ id: 'game-1' }, { id: 'game-2' }];
    const clips = Array.from({ length: 9 }, (_, index) => ({
      id: `clip-${index + 1}`,
      title: `Clip ${index + 1}`,
      gameDate: '',
      playLabel: '',
      url: `https://video.example/clip-${index + 1}.mp4`,
      thumbnailUrl: '',
      gameLabel: 'Game'
    }));
    legacyPlayerDbMocks.getGames.mockResolvedValue(games);
    legacyPlayerProfileMocks.collectPlayerVideoClips.mockReturnValue(clips as any);

    const result = await loadParentPlayerVideoClips(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledWith('team-1');
    expect(legacyPlayerProfileMocks.collectPlayerVideoClips).toHaveBeenCalledWith(games, {
      teamId: 'team-1',
      playerId: 'player-1'
    });
    expect(result).toEqual(clips.slice(0, 8));
  });

  it('allows profile-hydrated parent links to load video clips on demand', async () => {
    const games = [{ id: 'game-1' }];
    const clips = [
      {
        id: 'clip-1',
        title: 'Fast break',
        gameDate: '',
        playLabel: '',
        url: 'https://video.example/clip-1.mp4',
        thumbnailUrl: '',
        gameLabel: 'Game'
      }
    ];
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Sam Player' }],
      events: []
    });
    legacyPlayerDbMocks.getGames.mockResolvedValue(games);
    legacyPlayerProfileMocks.collectPlayerVideoClips.mockReturnValue(clips as any);

    const result = await loadParentPlayerVideoClips(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: []
      } as any,
      'team-1',
      'player-1'
    );

    expect(scheduleServiceMocks.loadParentPlayerSchedule).toHaveBeenCalledWith(expect.objectContaining({ uid: 'parent-1' }), {
      teamId: 'team-1',
      playerId: 'player-1'
    });
    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledWith('team-1');
    expect(legacyPlayerProfileMocks.collectPlayerVideoClips).toHaveBeenCalledWith(games, {
      teamId: 'team-1',
      playerId: 'player-1'
    });
    expect(result).toEqual(clips);
  });

  it('surfaces video clip game fetch failures to the caller', async () => {
    legacyPlayerDbMocks.getGames.mockRejectedValue(new Error('Game fetch failed.'));

    await expect(
      loadParentPlayerVideoClips(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Game fetch failed.');

    expect(legacyPlayerProfileMocks.collectPlayerVideoClips).not.toHaveBeenCalled();
  });

  it('loads all-game stat totals for a linked parent player', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([{ id: 'game-1' }, { id: 'game-2' }, { id: '' }, { gameId: 'game-3' }]);
    legacyPlayerDbMocks.getAggregatedStatsForGames.mockResolvedValue({
      'player-1': {
        goals: 7,
        assists: '2',
        empty: '',
        bad: 'not-a-number'
      },
      'player-2': {
        goals: 99
      }
    });

    const totals = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledWith('team-1', {
      requireCompleteSharedGames: true
    });
    expect(legacyPlayerDbMocks.getAggregatedStatsForGames).toHaveBeenCalledWith('team-1', ['game-1', 'game-2', 'game-3']);
    expect(totals).toEqual({
      teamId: 'team-1',
      playerId: 'player-1',
      gameCount: 3,
      gameIds: ['game-1', 'game-2', 'game-3'],
      totals: {
        goals: 7,
        assists: 2,
        empty: 0
      }
    });
  });

  it('returns authoritative empty season totals only after the game inventory completes empty', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([]);

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).resolves.toEqual({
      teamId: 'team-1',
      playerId: 'player-1',
      gameCount: 0,
      gameIds: [],
      totals: {}
    });

    expect(legacyPlayerDbMocks.getAggregatedStatsForGames).not.toHaveBeenCalled();
  });

  it('recovers a first incomplete shared-game inventory with one bounded retry and uses the expanded server result', async () => {
    legacyPlayerDbMocks.getGames
      .mockRejectedValueOnce(new Error('Shared-game inventory unavailable.'))
      .mockResolvedValueOnce([{ id: 'server-game' }]);

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).resolves.toMatchObject({
      gameCount: 1,
      gameIds: ['server-game'],
      totals: {}
    });

    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(1, 'team-1', { requireCompleteSharedGames: true });
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(2, 'team-1', { requireCompleteSharedGames: true });
    expect(legacyPlayerDbMocks.getAggregatedStatsForGames).toHaveBeenCalledWith('team-1', ['server-game']);
  });

  it('surfaces repeated incomplete shared-game inventory instead of returning authoritative empty season totals', async () => {
    legacyPlayerDbMocks.getGames.mockRejectedValue(new Error('Shared-game inventory unavailable.'));

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Player game history is temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(1, 'team-1', { requireCompleteSharedGames: true });
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(2, 'team-1', { requireCompleteSharedGames: true });
    expect(legacyPlayerDbMocks.getAggregatedStatsForGames).not.toHaveBeenCalled();
  });

  it('recovers a transient legacy aggregate read without omitting older season totals', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([{ id: 'legacy-game-1' }]);
    legacyPlayerDbMocks.getAggregatedStatsForGames
      .mockRejectedValueOnce(new Error('Legacy totals unavailable.'))
      .mockResolvedValueOnce({ 'player-1': { goals: 3 } });

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).resolves.toMatchObject({ totals: { goals: 3 } });

    expect(legacyPlayerDbMocks.getAggregatedStatsForGames).toHaveBeenCalledTimes(2);
  });

  it('surfaces a repeated legacy aggregate read failure instead of omitting older season totals', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([{ id: 'legacy-game-1' }]);
    legacyPlayerDbMocks.getAggregatedStatsForGames.mockRejectedValue(new Error('Legacy totals unavailable.'));

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Player season totals are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getAggregatedStatsForGames).toHaveBeenCalledTimes(2);
  });

  it('does not retry or require a failed stat-config read for a legacy-only season', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([{ id: 'legacy-game-1' }]);
    legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('Config read unavailable.'));
    legacyPlayerDbMocks.getAggregatedStatsForGames.mockResolvedValue({ 'player-1': { goals: 3 } });

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).resolves.toMatchObject({ totals: { goals: 3 } });

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['repeated config read failure', () => legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('Config read unavailable.'))],
    [
      'complete config read with no matching Diamond config',
      () => {
        legacyPlayerDbMocks.getConfigs.mockResolvedValue([]);
        legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(null);
      }
    ],
    [
      'nonempty config catalog missing the game config ID',
      () => {
        legacyPlayerDbMocks.getGames.mockResolvedValue([
          {
            ...buildDiamondPlayerGame('diamond-game-1'),
            statTrackerConfigId: 'required-config'
          }
        ]);
        legacyPlayerDbMocks.getConfigs.mockResolvedValue([
          {
            id: 'other-config',
            baseType: 'Baseball',
            statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }]
          }
        ]);
      }
    ]
  ])('does not return complete empty Diamond season totals after %s', async (_label, arrangeConfigRead) => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([buildDiamondPlayerGame('diamond-game-1')]);
    arrangeConfigRead();

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the exact game config is missing',
      [{ ...buildDiamondPlayerGame('diamond-game-1'), statTrackerConfigId: 'required-config' }],
      [{ id: 'other-config', baseType: 'Baseball', statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }] }]
    ],
    [
      'completed Diamond games mix explicit and missing config IDs',
      [{ ...buildDiamondPlayerGame('diamond-game-1'), statTrackerConfigId: 'config-1' }, buildDiamondPlayerGame('diamond-game-2')],
      [{ id: 'config-1', baseType: 'Baseball', statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }] }]
    ]
  ])('fails closed when %s', async (_label, games, configs) => {
    legacyPlayerDbMocks.getGames.mockResolvedValue(games);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue(configs);

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('uses each Diamond game exact config and unions public definitions without visibility bleed', async () => {
    const gameA = { ...buildDiamondPlayerGame('diamond-game-a', 1), statTrackerConfigId: 'config-a' };
    const gameB = { ...buildDiamondPlayerGame('diamond-game-b', 2), statTrackerConfigId: 'config-b' };
    const configA = {
      id: 'config-a',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'public', topStat: true },
        { id: 'rbi', scope: 'player', visibility: 'private', topStat: true }
      ]
    };
    const configB = {
      id: 'config-b',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'private', topStat: true },
        { id: 'rbi', scope: 'player', visibility: 'public', topStat: true }
      ]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([gameA, gameB]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([configB, configA]);
    (legacyPlayerProfileMocks.selectAnalyticsConfig as any).mockImplementation((configs: any[]) => configs[0] || null);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameA, { h: 1, rbi: 100 }))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameB, { h: 100, rbi: 2 }));

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result.totals).toEqual({ h: 1, rbi: 2 });
    expect(result.statPresentation?.statCoverage).toMatchObject({ h: 'partial', rbi: 'partial' });
    expect(result.statDefinitions?.map((definition) => definition.id)).toEqual(['h', 'rbi']);
    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(1);
  });

  it('keeps a projection-only Diamond season pending instead of requiring a private config or asserting absence', async () => {
    const projectionGame = {
      id: 'projected-game-1',
      status: 'completed',
      date: '2026-03-01T18:00:00Z',
      trackingEngine: 'diamond-v2',
      isPublicProjection: true
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([projectionGame]);
    legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('private config unavailable'));

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result).toMatchObject({
      gameCount: 1,
      gameIds: ['projected-game-1'],
      totals: {},
      statPresentation: { projectionPending: true },
      diamond: {
        pending: true,
        publicStatsStatus: 'partial',
        absenceConfirmed: false
      }
    });
    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('keeps a canonical shared-only Diamond season pending without reading a synthetic stat path', async () => {
    const sharedGame = {
      id: 'shared-tournament-game-1',
      status: 'completed',
      date: '2026-03-01T18:00:00Z',
      trackingEngine: 'diamond-v2',
      isSharedGame: true,
      isPublicProjection: false
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([sharedGame]);
    legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('team-local config unavailable'));

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result).toMatchObject({
      gameCount: 1,
      totals: {},
      diamond: { pending: true, publicStatsStatus: 'partial', absenceConfirmed: false }
    });
    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('keeps canonical stats usable when a public projection row lacks activation evidence', async () => {
    const actualSnapshot = await useRealDiamondStatConfigSnapshotImplementation();
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }],
      diamondPublicTeamStatIds: []
    };
    const configHash = actualSnapshot.buildDiamondStatConfigSnapshotHash({
      teamId: 'team-1',
      configId: config.id,
      config
    });
    const canonicalGame = {
      ...buildDiamondPlayerGame('canonical-game-1'),
      statTrackerConfigId: config.id,
      diamondStatConfigSnapshotHash: configHash,
      isPublicProjection: false
    };
    const projectionGame = {
      id: 'projected-game-1',
      status: 'completed',
      date: '2026-03-02T18:00:00Z',
      trackingEngine: 'diamond-v2',
      isPublicProjection: true
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([canonicalGame, projectionGame]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue(
      buildDiamondPlayerPublicStat(canonicalGame as ReturnType<typeof buildDiamondPlayerGame>, { hits: 2 })
    );

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result).toMatchObject({
      gameCount: 2,
      totals: { h: 2 },
      diamond: {
        pending: true,
        publicStatsStatus: 'partial',
        absenceConfirmed: false
      }
    });
    expect(result.statPresentation?.statCoverage.h).toBe('partial');
    expect(diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(1);
  });

  it('keeps canonical stats usable beside a shared Diamond row that lacks team-local activation evidence', async () => {
    const actualSnapshot = await useRealDiamondStatConfigSnapshotImplementation();
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }],
      diamondPublicTeamStatIds: []
    };
    const configHash = actualSnapshot.buildDiamondStatConfigSnapshotHash({
      teamId: 'team-1',
      configId: config.id,
      config
    });
    const canonicalGame = {
      ...buildDiamondPlayerGame('canonical-game-1'),
      statTrackerConfigId: config.id,
      diamondStatConfigSnapshotHash: configHash,
      isSharedGame: false,
      isPublicProjection: false
    };
    const sharedGame = {
      id: 'shared-tournament-game-1',
      status: 'completed',
      date: '2026-03-02T18:00:00Z',
      trackingEngine: 'diamond-v2',
      isSharedGame: true,
      isPublicProjection: false
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([canonicalGame, sharedGame]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue(
      buildDiamondPlayerPublicStat(canonicalGame as ReturnType<typeof buildDiamondPlayerGame>, { hits: 2 })
    );

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result).toMatchObject({
      gameCount: 2,
      totals: { h: 2 },
      diamond: { pending: true, publicStatsStatus: 'partial', absenceConfirmed: false }
    });
    expect(result.statPresentation?.statCoverage.h).toBe('partial');
    expect(diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(1);
  });

  it('keeps confirmed canonical absence pending beside a shared Diamond row without retrying a synthetic path', async () => {
    const canonicalGame = {
      ...buildDiamondPlayerGame('canonical-game-1'),
      statTrackerConfigId: 'baseball'
    };
    const sharedGame = {
      id: 'shared-tournament-game-1',
      teamId: 'team-1',
      status: 'completed',
      date: '2026-03-02T18:00:00Z',
      trackingEngine: 'diamond-v2',
      isSharedGame: true,
      isPublicProjection: false
    };
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([canonicalGame, sharedGame]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue({});

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result).toMatchObject({
      gameCount: 2,
      totals: {},
      statPresentation: { projectionPending: true },
      diamond: {
        hasDiamond: true,
        pending: true,
        publicStatsStatus: 'partial',
        absenceConfirmed: false
      }
    });
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(1);
  });

  it('preserves complete derived totals across two games with the same allowed public stat set', async () => {
    const gameA = { ...buildDiamondPlayerGame('diamond-game-a', 1), statTrackerConfigId: 'baseball' };
    const gameB = { ...buildDiamondPlayerGame('diamond-game-b', 2), statTrackerConfigId: 'baseball' };
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'public' },
        { id: 'ab', scope: 'player', visibility: 'public' },
        { id: 'avg', scope: 'player', visibility: 'public' }
      ]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([gameA, gameB]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(config as any);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameA, { ab: 2, h: 1 }))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameB, { ab: 4, h: 2 }));

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result.totals).toMatchObject({ ab: 6, h: 3, avg: 0.5 });
    expect(result.statPresentation?.statCoverage.avg).toBe('complete');
  });

  it('does not claim derived coverage across multiple public games with changing allowed stat sets', async () => {
    const gameA = { ...buildDiamondPlayerGame('diamond-game-a', 1), statTrackerConfigId: 'config-a' };
    const gameB = { ...buildDiamondPlayerGame('diamond-game-b', 2), statTrackerConfigId: 'config-b' };
    const configA = {
      id: 'config-a',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'public' },
        { id: 'ab', scope: 'player', visibility: 'public' },
        { id: 'avg', scope: 'player', visibility: 'public' }
      ]
    };
    const configB = {
      id: 'config-b',
      baseType: 'Baseball',
      statDefinitions: [...configA.statDefinitions, { id: 'rbi', scope: 'player', visibility: 'public' }]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([gameA, gameB]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([configA, configB]);
    legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(configA as any);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameA, { ab: 2, h: 1 }))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameB, { ab: 4, h: 2 }));

    const result = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(result.totals).toMatchObject({ ab: 6, h: 3 });
    expect(result.totals).not.toHaveProperty('avg');
    expect(result.statPresentation?.statCoverage.avg).not.toBe('complete');
  });

  it('recovers a transient Diamond stat-config read with one bounded retry', async () => {
    const game = { ...buildDiamondPlayerGame('diamond-game-1'), statTrackerConfigId: 'baseball' };
    const config = { id: 'baseball', baseType: 'Baseball', statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }] };
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getConfigs.mockRejectedValueOnce(new Error('Config read unavailable.')).mockResolvedValueOnce([config]);
    legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(config as any);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue(buildDiamondPlayerPublicStat(game, { hits: 2 }));

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).resolves.toMatchObject({
      totals: { h: 2 },
      diamond: { hasDiamond: true, publicStatsStatus: 'complete' }
    });

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
  });

  it('fails closed when a same-ID current config no longer matches the activation-pinned visibility', async () => {
    const game = { ...buildDiamondPlayerGame('diamond-game-1'), statTrackerConfigId: 'baseball' };
    const mutatedConfig = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'private' }]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([mutatedConfig]);
    diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation.mockReturnValue(false);

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('rejects a multi-game same-ID catalog when only one activation hash matches the current config', async () => {
    const firstGame = { ...buildDiamondPlayerGame('diamond-game-1'), statTrackerConfigId: 'baseball' };
    const secondGame = {
      ...buildDiamondPlayerGame('diamond-game-2'),
      statTrackerConfigId: 'baseball',
      diamondStatConfigSnapshotHash: `sha256:${'d'.repeat(64)}`
    };
    const currentConfig = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([firstGame, secondGame]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([currentConfig]);
    diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation.mockImplementation(
      ({ game }: any) => game.diamondStatConfigSnapshotHash === firstGame.diamondStatConfigSnapshotHash
    );

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(diamondStatConfigSnapshotMocks.currentDiamondStatConfigMatchesActivation).toHaveBeenCalledTimes(4);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('loads player stats detail playing time from aggregated stat document metadata', async () => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([{ id: 'game-1', status: 'completed', date: '2026-03-01T18:00:00Z', opponent: 'Owls' }]);
    legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer.mockResolvedValue({
      stats: {
        pts: 14,
        reb: 6
      },
      timeMs: 960000
    });

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer).toHaveBeenCalledWith('team-1', 'game-1', 'player-1');
    expect(detail.statRows[0]).toEqual(
      expect.objectContaining({
        stats: { pts: 14, reb: 6 },
        timeMs: 960000
      })
    );
    expect(detail.summary.gamesWithTime).toBe(1);
    expect(detail.summary.totalTimeMs).toBe(960000);
    expect(detail.summary.totals).toEqual({ pts: 14, reb: 6 });
  });

  it('recovers one incomplete shared-game inventory and keeps a legitimately empty stats detail cacheable', async () => {
    legacyPlayerDbMocks.getGames.mockRejectedValueOnce(new Error('Shared-game inventory unavailable.'));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );
    const cacheCalls = appDataCacheMocks.loadCachedAppData.mock.calls;
    const cacheOptions = cacheCalls[cacheCalls.length - 1]?.[2];

    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(1, 'team-1', { requireCompleteSharedGames: true });
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(2, 'team-1', { requireCompleteSharedGames: true });
    expect(detail.summary).toMatchObject({ gamesPlayed: 0, totals: {} });
    expect(cacheOptions?.shouldCache(detail)).toBe(true);
  });

  it('does not cache a repeated game-inventory failure and expands on a later ordinary load', async () => {
    legacyPlayerDbMocks.getGames
      .mockRejectedValueOnce(new Error('Shared-game inventory unavailable.'))
      .mockRejectedValueOnce(new Error('Shared-game inventory unavailable.'))
      .mockResolvedValue([{ id: 'game-1', status: 'completed', date: '2026-03-01T18:00:00Z' }]);
    legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer.mockResolvedValue({ stats: { pts: 5 } });
    const user = {
      uid: 'parent-1',
      email: 'parent@example.com',
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
    } as any;

    await expect(loadParentPlayerStatsDetail(user, 'team-1', 'player-1')).rejects.toThrow(
      'Player game history is temporarily unavailable. Refresh to retry.'
    );
    await expect(loadParentPlayerStatsDetail(user, 'team-1', 'player-1')).resolves.toMatchObject({
      summary: { gamesPlayed: 1, totals: { pts: 5 } }
    });

    expect(legacyPlayerDbMocks.getGames).toHaveBeenCalledTimes(3);
    expect(legacyPlayerDbMocks.getGames).toHaveBeenNthCalledWith(3, 'team-1', { requireCompleteSharedGames: true });
  });

  it.each([
    ['repeated config read failure', () => legacyPlayerDbMocks.getConfigs.mockRejectedValue(new Error('Config read unavailable.'))],
    [
      'complete config read with no matching Diamond config',
      () => {
        legacyPlayerDbMocks.getConfigs.mockResolvedValue([]);
        legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(null);
      }
    ],
    [
      'nonempty config catalog missing the game config ID',
      () => {
        legacyPlayerDbMocks.getGames.mockResolvedValue([
          {
            ...buildDiamondPlayerGame('diamond-game-1'),
            statTrackerConfigId: 'required-config'
          }
        ]);
        legacyPlayerDbMocks.getConfigs.mockResolvedValue([
          {
            id: 'other-config',
            baseType: 'Baseball',
            statDefinitions: [{ id: 'h', scope: 'player', visibility: 'public' }]
          }
        ]);
      }
    ]
  ])('does not return or cache complete empty Diamond stats detail after %s', async (_label, arrangeConfigRead) => {
    legacyPlayerDbMocks.getGames.mockResolvedValue([buildDiamondPlayerGame('diamond-game-1')]);
    arrangeConfigRead();

    await expect(
      loadParentPlayerStatsDetail(
        {
          uid: 'parent-1',
          email: 'parent@example.com',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistic definitions are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getConfigs).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
  });

  it('filters mixed-config Diamond rows per game and unions aggregate definitions deterministically', async () => {
    const gameA = { ...buildDiamondPlayerGame('diamond-game-a', 1), statTrackerConfigId: 'config-a' };
    const gameB = { ...buildDiamondPlayerGame('diamond-game-b', 2), statTrackerConfigId: 'config-b' };
    const configA = {
      id: 'config-a',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'public', topStat: true },
        { id: 'rbi', scope: 'player', visibility: 'private', topStat: true }
      ]
    };
    const configB = {
      id: 'config-b',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'private', topStat: true },
        { id: 'rbi', scope: 'player', visibility: 'public', topStat: true }
      ]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([gameA, gameB]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([configB, configA]);
    (legacyPlayerProfileMocks.selectAnalyticsConfig as any).mockImplementation((configs: any[]) => configs[0] || null);
    (legacyPlayerProfileMocks.buildPlayerLeaderboardSnapshot as any).mockImplementation(({ config }: any) => ({
      statId: config.statDefinitions[0].id
    }));
    (legacyPlayerProfileMocks.summarizePlayerTopStats as any).mockImplementation(({ statId }: any) => [
      {
        id: statId,
        label: statId.toUpperCase(),
        rank: 1,
        totalPlayers: 1,
        value: statId === 'h' ? 1 : 2,
        formattedValue: statId === 'h' ? '1' : '2'
      }
    ]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameB, { h: 100, rbi: 2 }))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameA, { h: 1, rbi: 100 }));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.statRows.map((row) => [row.event.id, row.stats])).toEqual([
      ['diamond-game-b', { rbi: 2 }],
      ['diamond-game-a', { h: 1 }]
    ]);
    expect(
      detail.statRows.map((row) => ({
        completeStats: row.completeStats,
        definitionIds: row.statDefinitions?.map((definition) => definition.id),
        statCoverage: row.statPresentation?.statCoverage,
        observedStatKeys: row.statPresentation?.observedStatKeys,
        unavailableStatKeys: row.statPresentation?.unavailableStatKeys
      }))
    ).toEqual([
      {
        completeStats: { rbi: 2 },
        definitionIds: ['rbi'],
        statCoverage: { rbi: 'complete' },
        observedStatKeys: [],
        unavailableStatKeys: []
      },
      {
        completeStats: { h: 1 },
        definitionIds: ['h'],
        statCoverage: { h: 'complete' },
        observedStatKeys: [],
        unavailableStatKeys: []
      }
    ]);
    expect(detail.summary.totals).toEqual({ h: 1, rbi: 2 });
    expect(detail.summary.statDefinitions?.map((definition) => definition.id)).toEqual(['h', 'rbi']);
    expect(detail.summary.statPresentation?.statCoverage).toMatchObject({ h: 'partial', rbi: 'partial' });
    expect(detail.summary.topStats).toEqual([]);
  });

  it('preserves complete derived detail coverage across two games with the same allowed public stat set', async () => {
    const gameA = { ...buildDiamondPlayerGame('diamond-game-a', 1), statTrackerConfigId: 'baseball' };
    const gameB = { ...buildDiamondPlayerGame('diamond-game-b', 2), statTrackerConfigId: 'baseball' };
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', scope: 'player', visibility: 'public' },
        { id: 'ab', scope: 'player', visibility: 'public' },
        { id: 'avg', scope: 'player', visibility: 'public' }
      ]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([gameA, gameB]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(config as any);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameB, { ab: 4, h: 2 }))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameA, { ab: 2, h: 1 }));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.summary.totals).toMatchObject({ ab: 6, h: 3, avg: 0.5 });
    expect(detail.summary.statPresentation?.statCoverage.avg).toBe('complete');
  });

  it('unions top-stat definitions across exact game configs when every ranked value is complete', async () => {
    const gameA = { ...buildDiamondPlayerGame('diamond-game-a', 1), statTrackerConfigId: 'config-a' };
    const gameB = { ...buildDiamondPlayerGame('diamond-game-b', 2), statTrackerConfigId: 'config-b' };
    const configA = {
      id: 'config-a',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', label: 'Hits from A', rankingOrder: 'asc', scope: 'player', visibility: 'public', topStat: true },
        { id: 'rbi', scope: 'player', visibility: 'public' }
      ]
    };
    const configB = {
      id: 'config-b',
      baseType: 'Baseball',
      statDefinitions: [
        { id: 'h', label: 'Hits from B', rankingOrder: 'desc', scope: 'player', visibility: 'public' },
        { id: 'rbi', scope: 'player', visibility: 'public', topStat: true }
      ]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue([gameA, gameB]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([configB, configA]);
    (legacyPlayerProfileMocks.selectAnalyticsConfig as any).mockImplementation((configs: any[]) => configs[0] || null);
    (legacyPlayerProfileMocks.buildPlayerLeaderboardSnapshot as any).mockImplementation(({ config }: any) => ({
      statId: config.statDefinitions[0].id
    }));
    (legacyPlayerProfileMocks.summarizePlayerTopStats as any).mockImplementation(({ statId }: any) => [
      {
        id: statId,
        label: statId.toUpperCase(),
        rank: 1,
        totalPlayers: 1,
        value: statId === 'h' ? 3 : 5,
        formattedValue: statId === 'h' ? '3' : '5'
      }
    ]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameB, { h: 2, rbi: 3 }))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStats(gameA, { h: 1, rbi: 2 }));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.summary.totals).toEqual({ h: 3, rbi: 5 });
    expect(detail.summary.statPresentation?.statCoverage).toMatchObject({ h: 'complete', rbi: 'complete' });
    expect(detail.summary.statDefinitions?.find((definition) => definition.id === 'h')).toMatchObject({
      label: 'H',
      rankingOrder: 'desc'
    });
    expect(detail.summary.topStats.map((stat) => stat.id)).toEqual(['h', 'rbi']);
  });

  it('keeps configured private Diamond stats out of public rows, totals, and rankings', async () => {
    const instanceId = '00000000-0000-4000-8000-000000000001';
    const checkpointHash = `sha256:${'a'.repeat(64)}`;
    const configHash = `sha256:${'b'.repeat(64)}`;
    const projectionHash = `sha256:${'c'.repeat(64)}`;
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      columns: ['H'],
      statDefinitions: [
        { id: 'h', label: 'Hits', scope: 'player', visibility: 'public', topStat: true },
        { id: 'pitches', label: 'Pitch count', scope: 'player', visibility: 'private', topStat: true }
      ]
    };
    legacyPlayerDbMocks.getTeam.mockResolvedValue({ id: 'team-1', name: 'Comets', sport: 'Baseball' });
    legacyPlayerDbMocks.getPlayers.mockResolvedValue([
      { id: 'player-1', name: 'Sam Player' },
      { id: 'player-2', name: 'Other Player' }
    ]);
    legacyPlayerDbMocks.getGames.mockResolvedValue([
      {
        id: 'game-1',
        status: 'completed',
        date: '2026-03-01T18:00:00Z',
        opponent: 'Owls',
        trackingEngine: 'diamond-v2',
        diamondProjectionStatus: 'current',
        diamondProjectionRevision: 4,
        diamondProjectionComplete: true,
        diamondScorebookInstanceId: instanceId,
        diamondProjectionCheckpointHash: checkpointHash,
        diamondStatConfigSnapshotHash: configHash,
        diamondProjectionHash: projectionHash,
        rulesProfileId: 'baseball-youth@1'
      }
    ]);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(config as any);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue({
      schemaVersion: 1,
      trackingEngine: 'diamond-v2',
      projectionSchemaVersion: 1,
      playerId: 'player-1',
      playerName: 'Sam Player',
      playerNumber: '',
      sourceRevision: 4,
      checkpointHash,
      complete: true,
      participated: true,
      participationStatus: 'appeared',
      participationSource: 'diamond-v2',
      publicStatIds: ['h'],
      stats: { h: 2 },
      observedStats: {},
      derivedStats: {},
      observedDerivedStats: {},
      statCoverage: { h: 'complete' },
      statSources: {},
      sourcePlayIds: [],
      unavailableDerivedStats: [],
      missingStatFamilies: [],
      coverage: { batting: 'complete' },
      teamId: 'team-1',
      diamondGameId: 'game-1',
      instanceId,
      diamondScorebookInstanceId: instanceId,
      projectionGeneration: instanceId,
      statConfigSnapshotHash: configHash,
      projectionHash
    });

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.statRows[0].stats).toEqual({ h: 2 });
    expect(detail.summary.totals).toEqual(expect.objectContaining({ h: 2 }));
    expect(detail.summary.totals).not.toHaveProperty('pitches');
    expect(detail.summary.statDefinitions?.map((definition) => definition.id)).not.toContain('pitches');
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledWith(
      `teams/team-1/games/game-1/diamondStatGenerations/${instanceId}/publicPlayerStats`,
      'player-1'
    );
    expect(legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer).not.toHaveBeenCalled();
    expect(legacyPlayerProfileMocks.buildPlayerLeaderboardSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        players: [{ id: 'player-1', name: 'Sam Player' }]
      })
    );
  });

  it('recovers a partial-empty Diamond first load with exactly one bounded retry', async () => {
    const game = buildDiamondPlayerGame('diamond-game-1');
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument
      .mockRejectedValueOnce(new Error('temporary rules propagation'))
      .mockResolvedValueOnce(buildDiamondPlayerPublicStat(game, { hits: 2 }));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(2);
    expect(detail.summary).toMatchObject({
      totals: { h: 2 },
      diamond: { pending: false, publicStatsStatus: 'complete', absenceConfirmed: false }
    });
  });

  it('rejects repeated partial-empty Diamond season totals so AI callers cannot infer zero', async () => {
    const game = buildDiamondPlayerGame('diamond-game-1');
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockRejectedValue(new Error('rules denied'));

    await expect(
      loadParentPlayerStatTotals(
        {
          uid: 'parent-1',
          parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistics are temporarily unavailable. Refresh to retry.');

    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(2);
  });

  it('carries partial nonempty Diamond totals as lower-bound evidence for AI consumers', async () => {
    const game1 = buildDiamondPlayerGame('diamond-game-1', 8);
    const game2 = buildDiamondPlayerGame('diamond-game-2', 9);
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([game1, game2]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockImplementation(async (path: string) => {
      if (path.includes('/diamond-game-2/')) throw new Error('temporary partial read');
      return buildDiamondPlayerPublicStat(game1, { hits: 1 });
    });

    const totals = await loadParentPlayerStatTotals(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(2);
    expect(totals).toMatchObject({
      totals: { h: 1 },
      diamond: {
        hasDiamond: true,
        pending: true,
        publicStatsStatus: 'partial',
        absenceConfirmed: false
      }
    });
  });

  it('accepts a complete-empty Diamond projection without retrying or inventing pending stats', async () => {
    const game = buildDiamondPlayerGame('diamond-game-1');
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue({});

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(1);
    expect(detail.summary).toMatchObject({
      gamesPlayed: 0,
      totals: {},
      statPresentation: { projectionPending: false },
      diamond: { hasDiamond: true, pending: false, publicStatsStatus: 'complete', absenceConfirmed: true }
    });
    expect(detail.gameEventsLoadStatus).toBe('complete');
  });

  it('keeps confirmed canonical absence pending beside a public projection row without retrying a synthetic path', async () => {
    const canonicalGame = {
      ...buildDiamondPlayerGame('canonical-game-1'),
      statTrackerConfigId: 'baseball'
    };
    const projectionGame = {
      id: 'projected-game-1',
      teamId: 'team-1',
      status: 'completed',
      date: '2026-03-02T18:00:00Z',
      trackingEngine: 'diamond-v2',
      isPublicProjection: true
    };
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([canonicalGame, projectionGame]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue({});

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(detail.summary).toMatchObject({
      gamesPlayed: 0,
      totals: {},
      statPresentation: { projectionPending: true },
      diamond: {
        hasDiamond: true,
        pending: true,
        publicStatsStatus: 'partial',
        absenceConfirmed: false
      }
    });
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(1);
  });

  it('keeps a partial nonempty result visible and uncached so a later ordinary load expands it', async () => {
    const game1 = buildDiamondPlayerGame('diamond-game-1', 8);
    const game2 = buildDiamondPlayerGame('diamond-game-2', 9);
    arrangeDefaultDiamondPlayerStatConfig();
    const game2Attempts = { count: 0 };
    legacyPlayerDbMocks.getGames.mockResolvedValue([game1, game2]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockImplementation(async (path: string) => {
      if (path.includes('/diamond-game-2/')) {
        game2Attempts.count += 1;
        if (game2Attempts.count === 1) throw new Error('temporary partial read');
        return buildDiamondPlayerPublicStat(game2, { hits: 1 });
      }
      return buildDiamondPlayerPublicStat(game1, { hits: 1 });
    });

    const user = {
      uid: 'parent-1',
      parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
    } as any;
    const partial = await loadParentPlayerStatsDetail(user, 'team-1', 'player-1');
    const cacheCalls = appDataCacheMocks.loadCachedAppData.mock.calls;
    const firstCacheOptions = cacheCalls[cacheCalls.length - 1]?.[2];

    expect(partial.summary).toMatchObject({
      totals: { h: 1 },
      diamond: { pending: true, publicStatsStatus: 'partial' }
    });
    expect(firstCacheOptions?.shouldCache(partial)).toBe(false);

    const expanded = await loadParentPlayerStatsDetail(user, 'team-1', 'player-1');
    expect(expanded.summary).toMatchObject({
      totals: { h: 2 },
      diamond: { pending: false, publicStatsStatus: 'complete' }
    });
    expect(game2Attempts.count).toBe(2);
  });

  it('loads Diamond player events only through sanitized replay and validated source play ids', async () => {
    const game = buildDiamondPlayerGame('diamond-game-1');
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue(
      buildDiamondPlayerPublicStat(game, { hits: 1, sourcePlayIds: ['play-1'] })
    );
    gameReportMocks.loadGameReportPlays.mockResolvedValue({
      game,
      plays: [
        { id: 'other-play', text: 'Other player scored', period: 'Top 1', clock: '', timestamp: new Date('2026-03-08T18:01:00Z') },
        { id: 'play-1', text: 'Sam Player singled', period: 'Bottom 1', clock: '', timestamp: new Date('2026-03-08T18:02:00Z') }
      ],
      playsFresh: true,
      replay: { requestedVisibility: 'public', visibility: 'public', source: 'public-sanitized' }
    });

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getGameEvents).not.toHaveBeenCalled();
    expect(gameReportMocks.loadGameReportPlays).toHaveBeenCalledWith('team-1', 'diamond-game-1', { statVisibility: 'public' });
    expect(detail.gameEventsLoadStatus).toBe('complete');
    expect(detail.gameEventRows[0]?.events).toEqual([expect.objectContaining({ id: 'play-1', description: 'Sam Player singled' })]);
  });

  it('retries incomplete Diamond replay once and never converts rule denial to authoritative no events', async () => {
    const game = buildDiamondPlayerGame('diamond-game-1');
    arrangeDefaultDiamondPlayerStatConfig();
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockResolvedValue(
      buildDiamondPlayerPublicStat(game, { hits: 1, sourcePlayIds: ['play-1'] })
    );
    gameReportMocks.loadGameReportPlays.mockResolvedValue({
      game,
      plays: [],
      playsFresh: false,
      replayError: 'Diamond play-by-play could not be refreshed completely. Retry the report.'
    });

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(gameReportMocks.loadGameReportPlays).toHaveBeenCalledTimes(2);
    expect(legacyPlayerDbMocks.getGameEvents).not.toHaveBeenCalled();
    expect(detail.gameEventRows).toEqual([]);
    expect(detail.gameEventsLoadStatus).toBe('unavailable');
    const cacheCalls = appDataCacheMocks.loadCachedAppData.mock.calls;
    expect(cacheCalls[cacheCalls.length - 1]?.[2]?.shouldCache(detail)).toBe(false);
  });

  it('preserves the legacy direct game-event read path unchanged', async () => {
    const game = { id: 'legacy-game-1', status: 'completed', date: '2026-03-01T18:00:00Z', opponent: 'Owls' };
    legacyPlayerDbMocks.getGames.mockResolvedValue([game]);
    legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer.mockResolvedValue({ stats: { pts: 2 } });
    legacyPlayerDbMocks.getGameEvents.mockResolvedValue([
      {
        id: 'legacy-event-1',
        playerId: 'player-1',
        statKey: 'pts',
        value: 2,
        description: 'Made basket',
        timestamp: '2026-03-01T18:02:00Z'
      }
    ]);

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getGameEvents).toHaveBeenCalledWith('team-1', 'legacy-game-1', { limit: 200 });
    expect(gameReportMocks.loadGameReportPlays).not.toHaveBeenCalled();
    expect(detail.gameEventsLoadStatus).toBe('not-requested');
    expect(detail.gameEventRows[0]?.events[0]).toEqual(expect.objectContaining({ id: 'legacy-event-1' }));
  });

  it('loads a complete 41-game Diamond manager season in bounded coherent chunks', async () => {
    const checkpointHash = `sha256:${'a'.repeat(64)}`;
    const configHash = `sha256:${'b'.repeat(64)}`;
    const projectionHash = `sha256:${'c'.repeat(64)}`;
    const games = Array.from({ length: 41 }, (_, index) => {
      const instanceId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
      return {
        id: `diamond-game-${String(index + 1).padStart(2, '0')}`,
        teamId: 'team-1',
        status: 'completed',
        date: new Date(Date.UTC(2026, 0, index + 1, 18)).toISOString(),
        trackingEngine: 'diamond-v2',
        diamondProjectionStatus: 'current',
        diamondProjectionComplete: true,
        diamondProjectionRevision: index + 1,
        diamondScorebookInstanceId: instanceId,
        diamondProjectionCheckpointHash: checkpointHash,
        diamondStatConfigSnapshotHash: configHash,
        diamondProjectionHash: projectionHash,
        rulesProfileId: 'baseball-youth@1'
      };
    });
    const config = {
      id: 'baseball',
      baseType: 'Baseball',
      statDefinitions: [{ id: 'h', label: 'Hits', scope: 'player', visibility: 'public' }]
    };
    legacyPlayerDbMocks.getGames.mockResolvedValue(games);
    legacyPlayerDbMocks.getConfigs.mockResolvedValue([config]);
    legacyPlayerProfileMocks.selectAnalyticsConfig.mockReturnValue(config as any);
    diamondManagerStatsMocks.loadDiamondManagerStats.mockImplementation(async ({ games: requestedGames, playerIds }: any) => ({
      status: 'complete',
      reason: null,
      documentsByGameId: new Map(
        requestedGames.map((game: any) => [
          game.id,
          playerIds.map((requestedPlayerId: string) => ({
            id: requestedPlayerId,
            data: {
              trackingEngine: 'diamond-v2',
              authoritative: true,
              complete: true,
              projectionSchemaVersion: 1,
              playerId: requestedPlayerId,
              side: 'home',
              instanceId: game.diamondScorebookInstanceId,
              diamondScorebookInstanceId: game.diamondScorebookInstanceId,
              projectionGeneration: game.diamondScorebookInstanceId,
              sourceRevision: game.diamondProjectionRevision,
              checkpointHash,
              statConfigSnapshotHash: configHash,
              projectionHash,
              stats: { h: 1 },
              observedStats: {},
              derivedStats: {},
              observedDerivedStats: {},
              statCoverage: { h: 'complete' },
              coverage: { batting: 'complete' },
              participated: true
            }
          }))
        ])
      ),
      teamDocumentsByGameId: new Map()
    }));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'coach-1',
        email: 'coach@example.com',
        parentOf: []
      } as any,
      'team-1',
      'player-1'
    );

    expect(diamondManagerStatsMocks.loadDiamondManagerStats).toHaveBeenCalledTimes(2);
    expect(diamondManagerStatsMocks.loadDiamondManagerStats.mock.calls.map(([request]) => request.games.length)).toEqual([40, 1]);
    expect(diamondManagerStatsMocks.loadDiamondManagerStats.mock.calls.every(([request]) => request.playerIds.length === 1)).toBe(true);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).not.toHaveBeenCalled();
    expect(detail.statRows).toHaveLength(20);
    expect(detail.summary).toMatchObject({
      gamesPlayed: 41,
      totals: { h: 41 },
      hasMoreGames: true,
      diamond: {
        pending: false,
        requestedStatVisibility: 'manager-internal',
        statVisibility: 'manager-internal',
        privateStatsStatus: 'complete',
        privateStatsReason: null,
        publicStatsStatus: 'not-requested'
      }
    });
  });

  it('rejects a repeated partial-empty public fallback after one bounded retry', async () => {
    const checkpointHash = `sha256:${'d'.repeat(64)}`;
    const configHash = `sha256:${'e'.repeat(64)}`;
    const projectionHash = `sha256:${'f'.repeat(64)}`;
    arrangeDefaultDiamondPlayerStatConfig();
    const games = Array.from({ length: 41 }, (_, index) => ({
      id: `diamond-game-${String(index + 1).padStart(2, '0')}`,
      teamId: 'team-1',
      status: 'completed',
      date: new Date(Date.UTC(2026, 0, index + 1, 18)).toISOString(),
      trackingEngine: 'diamond-v2',
      diamondProjectionStatus: 'current',
      diamondProjectionComplete: true,
      diamondProjectionRevision: index + 1,
      diamondScorebookInstanceId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      diamondProjectionCheckpointHash: checkpointHash,
      diamondStatConfigSnapshotHash: configHash,
      diamondProjectionHash: projectionHash,
      rulesProfileId: 'baseball-youth@1'
    }));
    legacyPlayerDbMocks.getGames.mockResolvedValue(games);
    diamondManagerStatsMocks.loadDiamondManagerStats
      .mockResolvedValueOnce({
        status: 'complete',
        reason: null,
        documentsByGameId: new Map(),
        teamDocumentsByGameId: new Map()
      })
      .mockResolvedValueOnce({
        status: 'unavailable',
        reason: 'private-read-unavailable',
        documentsByGameId: new Map(),
        teamDocumentsByGameId: new Map()
      });
    let activePublicReads = 0;
    let maxActivePublicReads = 0;
    legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument.mockImplementation(async () => {
      activePublicReads += 1;
      maxActivePublicReads = Math.max(maxActivePublicReads, activePublicReads);
      await Promise.resolve();
      activePublicReads -= 1;
      throw new Error('public read unavailable');
    });

    await expect(
      loadParentPlayerStatsDetail(
        {
          uid: 'coach-1',
          email: 'coach@example.com',
          parentOf: []
        } as any,
        'team-1',
        'player-1'
      )
    ).rejects.toThrow('Diamond statistics are temporarily unavailable. Refresh to retry.');

    expect(diamondManagerStatsMocks.loadDiamondManagerStats.mock.calls.map(([request]) => request.games.length)).toEqual([40, 1]);
    expect(legacyPlayerDbMocks.getDiamondPublicPlayerStatDocument).toHaveBeenCalledTimes(82);
    expect(maxActivePublicReads).toBeLessThanOrEqual(8);
  });

  it('preserves the bounded 20-game legacy stats read and summary path when Diamond is absent', async () => {
    const games = Array.from({ length: 40 }, (_, index) => ({
      id: `game-${String(index + 1)}`,
      status: 'completed',
      date: new Date(Date.UTC(2026, 7, 1, 18, 0, index)).toISOString(),
      opponent: `Opponent ${String(index + 1)}`
    }));
    legacyPlayerDbMocks.getGames.mockResolvedValue(games);
    legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer.mockImplementation(async () => ({
      stats: { pts: 1 },
      timeMs: 60_000
    }));

    const detail = await loadParentPlayerStatsDetail(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', playerId: 'player-1' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.getAggregatedStatsDocumentForPlayer).toHaveBeenCalledTimes(20);
    expect(detail.statRows).toHaveLength(20);
    expect(detail.summary).toMatchObject({
      gamesPlayed: 20,
      gamesWithTime: 20,
      totalTimeMs: 1_200_000,
      totals: { pts: 20 },
      averages: { pts: 1 },
      gameLimit: 20,
      hasMoreGames: true
    });
  });
});

describe('loadParentPlayerAthleteProfile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads athlete profiles only when explicitly requested for the profile section', async () => {
    legacyPlayerDbMocks.listAthleteProfilesForParent.mockResolvedValue([
      {
        id: 'profile-1',
        privacy: 'public',
        seasons: [
          { teamId: 'team-1', playerId: 'player-1' },
          { teamId: 'team-2', playerId: 'player-2' }
        ]
      },
      {
        id: 'profile-2',
        privacy: 'private',
        seasons: [{ teamId: 'team-9', playerId: 'player-9' }]
      }
    ]);

    const athleteProfile = await loadParentPlayerAthleteProfile(
      {
        uid: 'parent-1',
        parentOf: [
          { teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' },
          { teamId: 'team-2', teamName: 'Storm', playerId: 'player-2', playerName: 'Alex Player' }
        ]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.listAthleteProfilesForParent).toHaveBeenCalledTimes(1);
    expect(legacyPlayerDbMocks.listAthleteProfilesForParent).toHaveBeenCalledWith('parent-1');
    expect(athleteProfile).toEqual(
      expect.objectContaining({
        profile: expect.objectContaining({ id: 'profile-1' }),
        shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
        builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-1&playerId=player-1&profileId=profile-1',
        seasonOptions: [
          expect.objectContaining({ seasonKey: 'team-1::player-1' }),
          expect.objectContaining({ seasonKey: 'team-2::player-2' })
        ]
      })
    );
  });

  it('hydrates the athlete profile for non-page callers that need the resolved profile record', async () => {
    scheduleServiceMocks.loadParentPlayerSchedule.mockResolvedValue({
      children: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }],
      events: []
    });
    legacyPlayerDbMocks.getTeam.mockResolvedValue({
      id: 'team-1',
      name: 'Comets',
      adminEmails: ['coach@example.com']
    });
    legacyPlayerDbMocks.getPlayers.mockResolvedValue([
      {
        id: 'player-1',
        name: 'Sam Player'
      }
    ]);
    legacyPlayerDbMocks.getGames.mockResolvedValue([]);
    legacyPlayerDbMocks.listCertificatesForPlayer.mockResolvedValue([]);
    legacyPlayerDbMocks.getPublicTrackingItems.mockResolvedValue([]);
    legacyPlayerDbMocks.getPlayerTrackingStatuses.mockResolvedValue([]);
    legacyPlayerDbMocks.getPlayerPrivateProfile.mockResolvedValue(null);
    legacyPlayerDbMocks.getRosterFieldDefinitions.mockResolvedValue([]);
    legacyPlayerDbMocks.listAthleteProfilesForParent.mockResolvedValue([
      {
        id: 'profile-1',
        privacy: 'private',
        seasons: [{ teamId: 'team-1', playerId: 'player-1' }]
      }
    ]);

    const detail = await loadParentPlayerDetailWithAthleteProfile(
      {
        uid: 'parent-1',
        email: 'parent@example.com',
        parentOf: [{ teamId: 'team-1', teamName: 'Comets', playerId: 'player-1', playerName: 'Sam Player' }]
      } as any,
      'team-1',
      'player-1'
    );

    expect(legacyPlayerDbMocks.listAthleteProfilesForParent).toHaveBeenCalledWith('parent-1');
    expect(detail.athleteProfile).toEqual(
      expect.objectContaining({
        profile: expect.objectContaining({ id: 'profile-1' }),
        shareUrl: 'https://allplays.ai/athlete-profile.html?profileId=profile-1',
        builderUrl: 'https://allplays.ai/athlete-profile-builder.html?teamId=team-1&playerId=player-1&profileId=profile-1'
      })
    );
  });
});
