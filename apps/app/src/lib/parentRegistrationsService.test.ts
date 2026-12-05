import { beforeEach, describe, expect, it, vi } from 'vitest';

const legacyParentToolsMocks = vi.hoisted(() => ({
  db: { __db: true },
  doc: vi.fn((...args: unknown[]) => ({ path: args.slice(1).join('/') })),
  getRegistrationGuardianDrafts: vi.fn(() => []),
  getRegistrationPlayerDraft: vi.fn((review: any) => ({ name: review?.participant?.name || 'Volunteer' })),
  getRegistrationSubmittedData: vi.fn((review: any) => review?.submittedData || {}),
  listParentRegistrationApplicationsPage: vi.fn(),
  listTeamRegistrationReviewsPage: vi.fn(),
  normalizeRegistrationStatus: vi.fn((value: unknown) => String(value || 'pending')),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
  updateDoc: vi.fn()
}));

vi.mock('./adapters/legacyParentTools', () => legacyParentToolsMocks);

import {
  loadParentRegistrationApplicationsPage,
  loadTeamRegistrationQueuePage,
  normalizeVolunteerScreeningStatus,
  updateRegistrationScreeningForApp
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
  beforeEach(() => {
    vi.clearAllMocks();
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
    legacyParentToolsMocks.updateDoc.mockResolvedValue(undefined);
    const coach = parentUser({
      uid: 'coach-1',
      displayName: 'Coach Taylor',
      email: 'coach@example.com',
      roles: ['coach'],
      coachOf: ['team-1']
    });

    const result = await updateRegistrationScreeningForApp(coach, 'team-1', 'form-1', 'reg-1', {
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
    expect(legacyParentToolsMocks.updateDoc).toHaveBeenCalledWith(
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

  it('rejects screening updates from users without team registration management access', async () => {
    await expect(
      updateRegistrationScreeningForApp(parentUser({ coachOf: ['other-team'] }), 'team-1', 'form-1', 'reg-1', {
        status: 'cleared',
        providerReference: 'BG-1'
      })
    ).rejects.toThrow('Admin access is required to update volunteer screening.');
    expect(legacyParentToolsMocks.updateDoc).not.toHaveBeenCalled();
  });
});
