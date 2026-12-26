import { beforeEach, describe, expect, it, vi } from 'vitest';

const legacyParentToolsMocks = vi.hoisted(() => ({
  db: { __db: true },
  doc: vi.fn((...args: unknown[]) => ({ path: args.slice(1).join('/') })),
  getRegistrationGuardianDrafts: vi.fn(() => []),
  getRegistrationPlayerDraft: vi.fn((review: any) => ({ name: review?.participant?.name || 'Volunteer' })),
  getRegistrationSubmittedData: vi.fn((review: any) => review?.submittedData || {}),
  listTeamRegistrationReviewsPage: vi.fn(),
  normalizeRegistrationStatus: vi.fn((value: unknown) => String(value || 'pending')),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
  getDoc: vi.fn(),
  runTransaction: vi.fn(),
  transactionUpdate: vi.fn(),
  calculateRegistrationFeeSnapshot: vi.fn(() => ({ finalAmountDueCents: 0 })),
  getActiveRegistrationOptions: vi.fn(() => []),
  getRegistrationPaymentNotice: vi.fn(() => ''),
  getTeam: vi.fn(),
  hasOnlineRegistrationCheckout: vi.fn(() => false),
  listParentRegistrationApplicationsPage: vi.fn(),
  listPublishedTeamRegistrationForms: vi.fn(),
  normalizeRegistrationForm: vi.fn((form, context) => ({
    ...form,
    id: form.id || context.formId,
    teamId: form.teamId || context.teamId,
    programName: form.programName || form.title || '',
    description: form.description || '',
    season: form.season || '',
    status: form.status || 'open'
  }))
}));
const profileServiceMocks = vi.hoisted(() => ({
  hydrateParentAccessUser: vi.fn()
}));

vi.mock('./adapters/legacyParentTools', () => legacyParentToolsMocks);
vi.mock('./profileService', () => profileServiceMocks);

import {
  loadParentRegistrationApplicationsPage,
  loadRegistrationScreeningForApp,
  loadTeamRegistrationQueuePage,
  normalizeVolunteerScreeningStatus,
  updateRegistrationScreeningForApp,
  loadParentRegistrationDetail,
  loadParentRegistrations
} from './parentRegistrationsService';
import type { AuthUser } from './types';

function parentUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    uid: 'parent-1',
    email: 'Parent@Example.com',
    emailVerified: true,
    displayName: 'Parent One',
    roles: ['parent'],
    ...overrides
  };
}

describe('parent registration application history', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    profileServiceMocks.hydrateParentAccessUser.mockImplementation(async (user) => user);
  });

  it('delegates with UID and verified email while preserving pagination and partial errors', async () => {
    const cursor = {
      guardianEmail: { id: 'guardian-cursor' },
      submittedByUserId: { id: 'submitter-cursor' }
    };
    const nextCursor = {
      guardianEmail: { id: 'next-guardian' },
      submittedByUserId: { id: 'next-submitter' }
    };
    const retryCursor = { ...cursor };
    const page = {
      applications: [
        {
          id: 'registration-1',
          registrationKey: 'teams/team-1/registrationForms/form-1/registrations/registration-1',
          teamId: 'team-1',
          formId: 'form-1',
          teamName: 'Falcons',
          programName: 'Spring League',
          playerName: 'Player One',
          guardianEmail: 'parent@example.com',
          status: 'pending',
          statusLabel: 'Pending Review',
          selectedOptionLabel: 'Standard',
          submittedAt: { seconds: 1, nanoseconds: 0 }
        }
      ],
      nextCursor,
      retryCursor,
      hasMore: true,
      errors: [
        {
          code: 'parent-registration-query-failed',
          identity: 'submitter-uid',
          retryable: true,
          message: 'Some registration applications could not be loaded. Retry this registration page.'
        }
      ]
    };
    legacyParentToolsMocks.listParentRegistrationApplicationsPage.mockResolvedValue(page);

    const result = await loadParentRegistrationApplicationsPage(parentUser(), { cursor });

    expect(legacyParentToolsMocks.listParentRegistrationApplicationsPage).toHaveBeenCalledWith(
      { uid: 'parent-1', email: 'Parent@Example.com' },
      { cursor }
    );
    expect(result).toBe(page);
    expect(result).toMatchObject({ nextCursor, retryCursor, hasMore: true, errors: page.errors });
  });

  it('uses the UID without exposing an unverified email to the legacy query', async () => {
    const page = { applications: [], nextCursor: null, retryCursor: null, hasMore: false, errors: [] };
    legacyParentToolsMocks.listParentRegistrationApplicationsPage.mockResolvedValue(page);

    await loadParentRegistrationApplicationsPage(parentUser({ emailVerified: false }));

    expect(legacyParentToolsMocks.listParentRegistrationApplicationsPage).toHaveBeenCalledWith(
      { uid: 'parent-1', email: '' },
      { cursor: null }
    );
  });

  it('rejects unauthenticated loads before delegation', async () => {
    await expect(loadParentRegistrationApplicationsPage(null)).rejects.toThrow('Sign in to load registration applications.');
    expect(legacyParentToolsMocks.listParentRegistrationApplicationsPage).not.toHaveBeenCalled();
  });
});

describe('volunteer screening controls for registration review', () => {
  const originalPending = { status: 'pending', providerReference: 'OLD', updatedAt: null } as const;

  beforeEach(() => {
    vi.clearAllMocks();
    legacyParentToolsMocks.runTransaction.mockImplementation(async (_db, action) => action({
      get: async () => ({
        exists: () => true,
        data: () => ({ screeningRequired: true, screeningStatus: 'pending', screeningProviderReference: 'OLD' })
      }),
      update: legacyParentToolsMocks.transactionUpdate
    }));
  });

  it('normalizes allowed screening statuses and defaults unsupported values to pending', () => {
    expect(normalizeVolunteerScreeningStatus('CLEARED')).toBe('cleared');
    expect(normalizeVolunteerScreeningStatus('  submitted  ')).toBe('submitted');
    expect(normalizeVolunteerScreeningStatus('flagged')).toBe('flagged');
    expect(normalizeVolunteerScreeningStatus('expired')).toBe('expired');
    expect(normalizeVolunteerScreeningStatus('rejected')).toBe('rejected');
    expect(normalizeVolunteerScreeningStatus('unknown-value')).toBe('pending');
    expect(normalizeVolunteerScreeningStatus('')).toBe('pending');
  });

  it('maps screening fields for screening-required reviews and omits them for non-screening reviews', async () => {
    legacyParentToolsMocks.listTeamRegistrationReviewsPage.mockResolvedValue({
      registrations: [
        {
          id: 'reg-screened',
          status: 'pending',
          participant: { name: 'Coach Casey' },
          screeningRequired: true,
          screeningProvider: 'Sterling Volunteers',
          screeningStatus: 'SUBMITTED',
          screeningProviderReference: '  REF-100  ',
          screeningUpdatedAt: '2026-04-10T12:00:00Z',
          screeningUpdatedBy: 'admin-1',
          screeningUpdatedByName: 'Admin Pat'
        },
        {
          id: 'reg-plain',
          status: 'pending',
          participant: { name: 'Player Sam' },
          screeningRequired: false,
          screeningProvider: 'Should Not Leak',
          screeningStatus: 'cleared',
          screeningProviderReference: 'STALE'
        }
      ],
      lastDoc: null,
      hasMore: false
    });

    const page = await loadTeamRegistrationQueuePage('team-1', 'form-1');
    expect(page.reviews[0]).toMatchObject({
      id: 'reg-screened',
      screeningRequired: true,
      screeningProvider: 'Sterling Volunteers',
      screeningStatus: 'submitted',
      screeningProviderReference: 'REF-100',
      screeningUpdatedAt: '2026-04-10T12:00:00Z',
      screeningUpdatedBy: 'admin-1',
      screeningUpdatedByName: 'Admin Pat'
    });
    expect(page.reviews[1]).toMatchObject({
      id: 'reg-plain',
      screeningRequired: false,
      screeningProvider: '',
      screeningStatus: '',
      screeningProviderReference: '',
      screeningUpdatedAt: null,
      screeningUpdatedBy: '',
      screeningUpdatedByName: ''
    });
  });

  it('writes normalized screening status, provider reference, and audit fields for authorized managers', async () => {
    const coach = parentUser({
      uid: 'coach-1',
      displayName: 'Coach Taylor',
      email: '',
      roles: ['coach'],
      coachOf: ['team-1']
    });

    const result = await updateRegistrationScreeningForApp(coach, 'team-1', 'form-1', 'reg-1', {
      original: originalPending,
      status: 'CLEARED',
      providerReference: '  BG-90210  '
    });

    expect(result).toEqual({
      screeningStatus: 'cleared',
      screeningProviderReference: 'BG-90210'
    });
    expect(legacyParentToolsMocks.doc).toHaveBeenCalledWith(
      legacyParentToolsMocks.db,
      'teams',
      'team-1',
      'registrationForms',
      'form-1',
      'registrations',
      'reg-1'
    );
    expect(legacyParentToolsMocks.transactionUpdate).toHaveBeenCalledWith(
      { path: 'teams/team-1/registrationForms/form-1/registrations/reg-1' },
      {
        screeningStatus: 'cleared',
        screeningProviderReference: 'BG-90210',
        screeningUpdatedAt: { __serverTimestamp: true },
        screeningUpdatedBy: 'coach-1',
        screeningUpdatedByName: 'Coach Taylor',
        updatedAt: { __serverTimestamp: true }
      }
    );
  });

  it('preserves a newer flag and audit when another manager saves a stale reference edit', async () => {
    let record = {
      screeningRequired: true,
      screeningStatus: 'cleared',
      screeningProviderReference: 'REF-1',
      screeningUpdatedAt: null as unknown,
      screeningUpdatedBy: 'original-manager',
      screeningUpdatedByName: 'Original Manager'
    };
    const update = vi.fn((_ref, patch) => { record = { ...record, ...patch }; });
    legacyParentToolsMocks.runTransaction.mockImplementation(async (_db, action) => action({
      get: async () => ({ exists: () => true, data: () => ({ ...record }) }),
      update
    }));

    const managerA = parentUser({ uid: 'manager-a', roles: ['admin'] });
    const managerB = parentUser({ uid: 'manager-b', displayName: 'Manager B', roles: ['admin'] });
    const original = { status: 'cleared', providerReference: 'REF-1', updatedAt: null } as const;
    await updateRegistrationScreeningForApp(managerB, 'team-1', 'form-1', 'reg-1', {
      original, status: 'flagged', providerReference: 'REF-1'
    });
    const newerScreening = { ...record };
    await expect(updateRegistrationScreeningForApp(managerA, 'team-1', 'form-1', 'reg-1', {
      original, status: 'cleared', providerReference: 'REF-2'
    })).rejects.toThrow(/Use Refresh/);
    expect(update).toHaveBeenCalledTimes(1);
    expect(record).toEqual(newerScreening);
    expect(record).toMatchObject({
      screeningStatus: 'flagged',
      screeningProviderReference: 'REF-1',
      screeningUpdatedBy: 'manager-b',
      screeningUpdatedByName: 'Manager B',
      screeningUpdatedAt: { __serverTimestamp: true }
    });
  });

  it('compares screening audit timestamps by value and rejects an intervening audit-only update', async () => {
    const timestamp = (nanoseconds: number) => ({
      seconds: 1775131200,
      nanoseconds,
      isEqual: (other: { seconds: number; nanoseconds: number }) =>
        other.seconds === 1775131200 && other.nanoseconds === nanoseconds
    });
    let currentUpdatedAt = timestamp(100);
    legacyParentToolsMocks.runTransaction.mockImplementation(async (_db, action) => action({
      get: async () => ({
        exists: () => true,
        data: () => ({
          screeningRequired: true, screeningStatus: 'pending', screeningProviderReference: 'OLD',
          screeningUpdatedAt: currentUpdatedAt
        })
      }),
      update: legacyParentToolsMocks.transactionUpdate
    }));
    const manager = parentUser({ roles: ['admin'] });
    const options = {
      original: { ...originalPending, updatedAt: timestamp(100) },
      status: 'pending', providerReference: ''
    };
    await updateRegistrationScreeningForApp(manager, 'team-1', 'form-1', 'reg-1', options);

    currentUpdatedAt = timestamp(200);
    await expect(updateRegistrationScreeningForApp(manager, 'team-1', 'form-1', 'reg-1', options))
      .rejects.toThrow(/Use Refresh/);
    expect(legacyParentToolsMocks.transactionUpdate).toHaveBeenCalledTimes(1);
  });

  it('rejects signed-out, guardian, coach-label-only, wrong-team, and UID-less users before reading or writing', async () => {
    const deniedUsers = [
      null,
      parentUser(),
      parentUser({ roles: ['coach'] }),
      parentUser({ coachOf: ['other-team'] }),
      parentUser({ uid: '', roles: ['admin'] })
    ];
    for (const user of deniedUsers) {
      await expect(updateRegistrationScreeningForApp(user, 'team-1', 'form-1', 'reg-1', { original: originalPending, status: 'cleared' }))
        .rejects.toThrow('Admin access is required');
      await expect(loadRegistrationScreeningForApp(user, 'team-1', 'form-1', 'reg-1'))
        .rejects.toThrow('Admin access is required');
    }
    expect(legacyParentToolsMocks.doc).not.toHaveBeenCalled();
    expect(legacyParentToolsMocks.getDoc).not.toHaveBeenCalled();
    expect(legacyParentToolsMocks.runTransaction).not.toHaveBeenCalled();
    expect(legacyParentToolsMocks.transactionUpdate).not.toHaveBeenCalled();
  });

  it('rejects invalid path segments before constructing a document reference', async () => {
    const manager = parentUser({ roles: ['admin'] });
    for (const [teamId, formId, id] of [['team-1/forms', 'form-1', 'reg-1'], ['team-1', '..', 'reg-1'], ['team-1', 'form-1', ' ']]) {
      await expect(updateRegistrationScreeningForApp(manager, teamId, formId, id, { original: originalPending, status: 'cleared' }))
        .rejects.toThrow('Valid team, form, and registration IDs are required');
    }
    expect(legacyParentToolsMocks.doc).not.toHaveBeenCalled();
  });

  it('attempts to clear a reference and propagates rules denial without a follow-up read', async () => {
    const denied = new Error('Permission denied');
    const runTransaction = legacyParentToolsMocks.runTransaction.getMockImplementation()!;
    legacyParentToolsMocks.runTransaction.mockImplementationOnce(async (...args) => {
      await runTransaction(...args);
      throw denied;
    });
    await expect(updateRegistrationScreeningForApp(parentUser({ roles: ['admin'], displayName: '', email: '' }),
      'team-1', 'form-1', 'reg-1', { original: originalPending, status: 'pending', providerReference: '  ' })).rejects.toBe(denied);
    expect(legacyParentToolsMocks.transactionUpdate).toHaveBeenCalledTimes(1);
    expect(legacyParentToolsMocks.transactionUpdate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      screeningStatus: 'pending', screeningProviderReference: '', screeningUpdatedByName: 'Admin'
    }));
    expect(legacyParentToolsMocks.getDoc).not.toHaveBeenCalled();
  });

  it('reloads only screening fields from the requested document and preserves the audit timestamp', async () => {
    const timestamp = { toDate: () => new Date('2026-04-10T12:00:00Z') };
    legacyParentToolsMocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ status: 'approved', screeningRequired: true, screeningStatus: 'unknown', screeningUpdatedAt: timestamp })
    });
    const result = await loadRegistrationScreeningForApp(parentUser({ coachOf: ['team-1'] }), 'team-1', 'form-1', 'reg-1');
    expect(legacyParentToolsMocks.getDoc).toHaveBeenCalledWith({ path: 'teams/team-1/registrationForms/form-1/registrations/reg-1' });
    expect(result.screeningStatus).toBe('pending');
    expect(result.screeningUpdatedAt).toBe(timestamp);
    expect(result).not.toHaveProperty('status');
  });
});

describe('parent registration scope hydration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    profileServiceMocks.hydrateParentAccessUser.mockImplementation(async (user) => user);
  });

  it('lists forms from a parent link added after sign-in', async () => {
    profileServiceMocks.hydrateParentAccessUser.mockResolvedValue(parentUser({
      parentOf: [{ teamId: 'team-new', playerId: 'player-new' }]
    }));
    legacyParentToolsMocks.getTeam.mockResolvedValue({ id: 'team-new', name: 'New Team' });
    legacyParentToolsMocks.listPublishedTeamRegistrationForms.mockResolvedValue([
      { id: 'form-1', title: 'Spring League', published: true }
    ]);

    const cards = await loadParentRegistrations(parentUser({ parentOf: [] }));

    expect(profileServiceMocks.hydrateParentAccessUser).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'parent-1', parentOf: [] })
    );
    expect(legacyParentToolsMocks.listPublishedTeamRegistrationForms).toHaveBeenCalledWith(
      'team-new',
      { pageSize: 50 }
    );
    expect(cards).toEqual([
      expect.objectContaining({ id: 'form-1', teamId: 'team-new', teamName: 'New Team' })
    ]);
  });

  it('rejects a detail route when live hydration removes a revoked snapshot link', async () => {
    profileServiceMocks.hydrateParentAccessUser.mockResolvedValue(parentUser({
      parentOf: [],
      parentTeamIds: [],
      parentPlayerKeys: []
    }));

    await expect(loadParentRegistrationDetail(
      parentUser({ parentOf: [{ teamId: 'team-old', playerId: 'player-old' }] }),
      'team-old',
      'form-1'
    )).rejects.toThrow('Registration is not linked to your family.');

    expect(legacyParentToolsMocks.getTeam).not.toHaveBeenCalled();
  });
});
