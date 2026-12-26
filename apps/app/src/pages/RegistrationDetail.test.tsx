// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RegistrationDetail } from './RegistrationDetail';
import { TeamRegistrationReview } from './TeamRegistrationReview';
import type { AuthState } from '../lib/types';

const parentRegistrationsServiceMocks = vi.hoisted(() => ({
  acceptTeamRegistrationOfferForApp: vi.fn(),
  approveTeamRegistrationForApp: vi.fn(),
  cancelRegistrationCheckout: vi.fn(),
  extendTeamRegistrationOfferForApp: vi.fn(),
  initiateRegistrationCheckout: vi.fn(),
  loadParentRegistrationDetail: vi.fn(),
  loadPublicRegistrationDetail: vi.fn(),
  loadParentRegistrations: vi.fn(),
  loadStaffRegistrationDetail: vi.fn(),
  loadTeamRegistrationQueuePage: vi.fn(),
  loadTeamRegistrationRosterPlayers: vi.fn(),
  rejectTeamRegistrationForApp: vi.fn(),
  submitOfflineRegistration: vi.fn(),
  loadRegistrationScreeningForApp: vi.fn(),
  updateRegistrationScreeningForApp: vi.fn()
}));
const openPublicUrlMock = vi.hoisted(() => vi.fn());

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

vi.mock('../lib/parentRegistrationsService', () => ({
  ...parentRegistrationsServiceMocks,
  VOLUNTEER_SCREENING_STATUSES: ['pending', 'submitted', 'cleared', 'flagged', 'expired', 'rejected'],
  normalizeVolunteerScreeningStatus: (value: string | undefined) => value || 'pending'
}));
vi.mock('../lib/publicActions', () => ({
  openPublicUrl: openPublicUrlMock
}));

const auth: AuthState = {
  user: {
    uid: 'parent-1',
    email: 'parent@example.com',
    displayName: 'Parent One',
    roles: ['parent'],
    parentOf: []
  },
  profile: null,
  loading: false,
  error: null,
  roles: ['parent'],
  isParent: true,
  isCoach: false,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn(),
  signOut: vi.fn()
};

function buildDetail(overrides: Record<string, any> = {}) {
  return {
    teamName: 'Bears',
    paymentNotice: '',
    onlineCheckout: false,
    legacyUrl: '',
    options: [],
    paymentPlans: [{ id: 'pay_full', title: 'Pay in full' }],
    feeSnapshot: {
      originalFeeAmountCents: 12500,
      finalAmountDueCents: 12500,
      currency: 'USD'
    },
    isPublished: true,
    form: {
      programName: 'Summer Camp',
      description: '',
      season: '2026',
      currency: 'USD',
      participantFields: [],
      guardianFields: [],
      registrationOptionCounts: {},
      feeAmountCents: 12500,
      ...overrides.form
    },
    ...overrides
  };
}

function renderPublicRegistration(path = '/registration?teamId=team-1&formId=form-1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/registration" element={<RegistrationDetail auth={auth} publicAccess />} />
      </Routes>
    </MemoryRouter>
  );
}

function renderParentRegistration() {
  return render(
    <MemoryRouter initialEntries={['/parent-tools/registrations/team-1/form-1']}>
      <Routes>
        <Route path="/parent-tools/registrations/:teamId/:formId" element={<RegistrationDetail auth={auth} />} />
        <Route path="/parent-tools/registrations" element={<div>Registrations</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function renderStaffRegistrationReview() {
  return render(
    <MemoryRouter initialEntries={['/teams/team-1/registrations/form-1/review']}>
      <Routes>
        <Route path="/teams/:teamId/registrations/:formId/review" element={<TeamRegistrationReview auth={{ ...auth, user: { ...auth.user!, roles: ['coach'], coachOf: ['team-1'] } as any, roles: ['coach'], isParent: false, isCoach: true }} />} />
        <Route path="/teams/:teamId" element={<div>Team detail</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function renderStaffRegistrationReviewWithRouteSwap() {
  const staffAuth: AuthState = {
    ...auth,
    user: { ...auth.user!, roles: ['coach'], coachOf: ['team-1', 'team-2'] } as any,
    roles: ['coach'],
    isParent: false,
    isCoach: true
  };
  return render(
    <MemoryRouter initialEntries={['/teams/team-1/registrations/form-1/review']}>
      <Routes>
        <Route
          path="/teams/:teamId/registrations/:formId/review"
          element={(
            <>
              <RouteSwapButton to="/teams/team-2/registrations/form-2/review" />
              <TeamRegistrationReview auth={staffAuth} />
            </>
          )}
        />
      </Routes>
    </MemoryRouter>
  );
}

function buildReview(overrides: Record<string, any> = {}) {
  return {
    id: 'review-1',
    status: 'pending',
    participantName: 'Pat Star',
    guardianLabel: 'Parent One',
    participant: { name: 'Pat Star' },
    guardian: { email: 'parent@example.com' },
    selectedOption: { id: 'opt-1' },
    selectedOptionLabel: 'Full week',
    paymentLabel: '$75.00',
    waiverAccepted: true,
    linkedPlayerId: '',
    decisionNote: '',
    ...overrides
  };
}

function RouteSwapButton({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>Swap route</button>;
}

function renderParentRegistrationWithRouteSwap() {
  return render(
    <MemoryRouter initialEntries={['/parent-tools/registrations/team-1/form-1']}>
      <Routes>
        <Route
          path="/parent-tools/registrations/:teamId/:formId"
          element={(
            <>
              <RouteSwapButton to="/parent-tools/registrations/team-1/form-2" />
              <RegistrationDetail auth={auth} />
            </>
          )}
        />
        <Route path="/parent-tools/registrations" element={<div>Registrations</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('RegistrationDetail registration description', () => {
  beforeEach(() => {
    Object.values(parentRegistrationsServiceMocks).forEach((mock) => mock.mockReset());
    openPublicUrlMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows a trimmed public registration description before participant fields', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      form: {
        description: '  Open to players ages 9–12.\nBring a water bottle.  ',
        participantFields: [{ id: 'name', label: 'Player name', type: 'text', required: true }]
      }
    }));

    renderPublicRegistration();

    const description = await screen.findByLabelText('Registration description');
    const participantHeading = screen.getByRole('heading', { name: 'Participant information' });

    expect(description).toHaveTextContent('Open to players ages 9–12. Bring a water bottle.');
    expect(description.compareDocumentPosition(participantHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('omits whitespace-only descriptions and preserves the parent submit flow', async () => {
    parentRegistrationsServiceMocks.loadParentRegistrationDetail.mockResolvedValue(buildDetail({
      form: {
        description: '  \n\t ',
        participantFields: [{ id: 'name', label: 'Player name', type: 'text', required: false }]
      }
    }));
    parentRegistrationsServiceMocks.submitOfflineRegistration.mockResolvedValue({
      status: 'pending',
      registrationId: 'registration-1'
    });

    renderParentRegistration();

    const submitButton = await screen.findByRole('button', { name: 'Submit registration' });
    expect(screen.queryByLabelText('Registration description')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Participant information' })).toBeTruthy();

    fireEvent.click(submitButton);

    await waitFor(() => expect(parentRegistrationsServiceMocks.submitOfflineRegistration).toHaveBeenCalledTimes(1));
  });
});

describe('RegistrationDetail payment notice', () => {
  beforeEach(() => {
    Object.values(parentRegistrationsServiceMocks).forEach((mock) => mock.mockReset());
    openPublicUrlMock.mockReset();
    window.__ALLPLAYS_CONFIG__ = { paymentsEnabled: true };
  });

  afterEach(() => {
    delete window.__ALLPLAYS_CONFIG__;
    cleanup();
  });

  it('renders the payment section for public online checkout forms', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      paymentNotice: 'Payment will be collected in Stripe before your registration is complete.',
      onlineCheckout: true
    }));

    renderPublicRegistration();

    expect(await screen.findByRole('heading', { name: 'Payment' })).toBeTruthy();
    expect(screen.getByText('Payment will be collected in Stripe before your registration is complete.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pay registration with Stripe' })).toBeTruthy();
  });

  it('blocks paid online-only registration when payments are disabled', async () => {
    window.__ALLPLAYS_CONFIG__ = { paymentsEnabled: false };
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      paymentNotice: 'Online payment is required.',
      onlineCheckout: true,
      form: {
        paymentSettings: {
          offlinePaymentEnabled: false,
          onlineCheckoutEnabled: true
        }
      }
    }));

    renderPublicRegistration();

    const button = await screen.findByRole('button', { name: 'Online payment unavailable' });
    expect(button).toBeDisabled();
    expect(screen.getByText('This paid registration requires online checkout, which is not available in this release. Contact the organizer.')).toBeTruthy();
    expect(parentRegistrationsServiceMocks.submitOfflineRegistration).not.toHaveBeenCalled();
  });

  it('uses the configured offline path when online payments are disabled', async () => {
    window.__ALLPLAYS_CONFIG__ = { paymentsEnabled: false };
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      onlineCheckout: true,
      form: {
        paymentSettings: {
          offlinePaymentEnabled: true,
          onlineCheckoutEnabled: true
        }
      }
    }));
    parentRegistrationsServiceMocks.submitOfflineRegistration.mockResolvedValue({
      status: 'pending',
      registrationId: 'registration-1'
    });

    renderPublicRegistration();
    fireEvent.click(await screen.findByRole('button', { name: 'Submit registration' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.submitOfflineRegistration).toHaveBeenCalledTimes(1));
    expect(parentRegistrationsServiceMocks.initiateRegistrationCheckout).not.toHaveBeenCalled();
  });

  it('hides the payment section when no notice exists for authenticated parent forms', async () => {
    parentRegistrationsServiceMocks.loadParentRegistrationDetail.mockResolvedValue(buildDetail());

    renderParentRegistration();

    expect(await screen.findByRole('button', { name: 'Submit registration' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Payment' })).toBeNull();
    expect(parentRegistrationsServiceMocks.loadParentRegistrationDetail).toHaveBeenCalledWith(auth.user, 'team-1', 'form-1');
  });

  it('shows retry guidance and releases cancelled checkout attempts on Stripe cancel returns', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      paymentNotice: 'Payment will be collected in Stripe before your registration is complete.',
      onlineCheckout: true
    }));
    parentRegistrationsServiceMocks.cancelRegistrationCheckout.mockResolvedValue({ released: true, nextPublicCheckoutCapability: 'cap-2' });

    renderPublicRegistration('/registration?teamId=team-1&formId=form-1&publicCheckoutCapability=cap-1&retryPayment=1&status=cancelled');

    expect(await screen.findByText('Stripe payment was cancelled. You can retry payment for this registration.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry payment with Stripe' })).toBeTruthy();
    await waitFor(() => expect(parentRegistrationsServiceMocks.cancelRegistrationCheckout).toHaveBeenCalledWith('team-1', 'form-1', '', '', 'cap-1'));
  });

  it('retries Stripe checkout without creating a duplicate registration', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      onlineCheckout: true,
      paymentNotice: 'Pay online.'
    }));
    parentRegistrationsServiceMocks.cancelRegistrationCheckout.mockResolvedValue({ released: true, nextPublicCheckoutCapability: 'cap-2' });
    parentRegistrationsServiceMocks.initiateRegistrationCheckout.mockResolvedValue({ success: true, checkoutUrl: 'https://stripe.example/checkout' });

    renderPublicRegistration('/registration?teamId=team-1&formId=form-1&publicCheckoutCapability=cap-1&retryPayment=1&status=cancelled');

    fireEvent.click(await screen.findByRole('button', { name: 'Retry payment with Stripe' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.initiateRegistrationCheckout).toHaveBeenCalledWith(
      'team-1',
      'form-1',
      '',
      '',
      'pay_full',
      1,
      12500,
      'USD',
      {
        checkoutAttemptToken: '',
        retryPayment: true,
        publicCheckoutCapability: 'cap-2'
      }
    ));
    expect(parentRegistrationsServiceMocks.submitOfflineRegistration).not.toHaveBeenCalled();
    expect(openPublicUrlMock).toHaveBeenCalledWith('https://stripe.example/checkout');
  });

  it('hides the registration option selector when exactly one active option exists and still submits that option', async () => {
    parentRegistrationsServiceMocks.loadParentRegistrationDetail.mockResolvedValue(buildDetail({
      options: [{ id: 'option-1', title: 'Varsity', capacity: 12, active: true }],
      form: {
        registrationOptionCounts: {
          'option-1': { enrolled: 4 }
        }
      }
    }));
    parentRegistrationsServiceMocks.submitOfflineRegistration.mockResolvedValue({
      status: 'pending',
      registrationId: 'registration-1'
    });

    renderParentRegistration();

    expect(await screen.findByLabelText('Selected registration option')).toBeTruthy();
    expect(screen.getByText('Varsity')).toBeTruthy();
    expect(screen.getByText('8 spots left')).toBeTruthy();
    expect(screen.queryByLabelText('Registration option')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Submit registration' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.submitOfflineRegistration).toHaveBeenCalledWith(
      'team-1',
      'form-1',
      expect.objectContaining({
        selectedOptionId: 'option-1',
        selectedOption: expect.objectContaining({ id: 'option-1', title: 'Varsity' })
      })
    ));
  });

  it('keeps the selector for multiple active options', async () => {
    parentRegistrationsServiceMocks.loadParentRegistrationDetail.mockResolvedValue(buildDetail({
      options: [
        { id: 'option-1', title: 'Varsity', capacity: 12, active: true },
        { id: 'option-2', title: 'Junior Varsity', capacity: 12, active: true }
      ],
      form: {
        registrationOptionCounts: {
          'option-1': { enrolled: 4 },
          'option-2': { enrolled: 6 }
        }
      }
    }));

    renderParentRegistration();

    const optionSelect = await screen.findByLabelText('Registration option');
    expect(optionSelect).toBeTruthy();
    expect(screen.queryByLabelText('Selected registration option')).toBeNull();
    expect(screen.getByRole('option', { name: 'Varsity' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Junior Varsity' })).toBeTruthy();
  });

  it('resets a reused route to the new single active option before submit', async () => {
    parentRegistrationsServiceMocks.loadParentRegistrationDetail
      .mockResolvedValueOnce(buildDetail({
        options: [{ id: 'option-1', title: 'Varsity', capacity: 12, active: true }],
        form: {
          registrationOptionCounts: {
            'option-1': { enrolled: 4 }
          }
        }
      }))
      .mockResolvedValueOnce(buildDetail({
        form: {
          programName: 'Fall Camp',
          registrationOptionCounts: {
            'option-2': { enrolled: 2 }
          }
        },
        options: [{ id: 'option-2', title: 'Junior Varsity', capacity: 10, active: true }]
      }));
    parentRegistrationsServiceMocks.submitOfflineRegistration.mockResolvedValue({
      status: 'pending',
      registrationId: 'registration-2'
    });

    renderParentRegistrationWithRouteSwap();

    expect(await screen.findByText('Varsity')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Swap route' }));

    expect(await screen.findByText('Fall Camp')).toBeTruthy();
    expect(screen.getByText('Junior Varsity')).toBeTruthy();
    expect(screen.queryByLabelText('Registration option')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Submit registration' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.submitOfflineRegistration).toHaveBeenCalledWith(
      'team-1',
      'form-2',
      expect.objectContaining({
        selectedOptionId: 'option-2',
        selectedOption: expect.objectContaining({ id: 'option-2', title: 'Junior Varsity' })
      })
    ));
  });

  it('shows the first installment due now plus the remaining schedule before checkout', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      onlineCheckout: true,
      paymentNotice: 'Pay online.',
      paymentPlans: [{ id: 'pay_full', title: 'Pay in full' }, { id: 'installments', title: 'Monthly installments' }],
      form: {
        installmentPlan: {
          enabled: true,
          title: 'Monthly installments',
          installmentCount: 3,
          firstDueDate: '2026-07-01',
          intervalDays: 30
        }
      }
    }));

    renderPublicRegistration();

    const paymentPlan = await screen.findByLabelText('Payment plan');
    fireEvent.change(paymentPlan, { target: { value: 'installments' } });

    expect(await screen.findByLabelText('Installment payment summary')).toBeTruthy();
    expect(screen.getByText('Amount due now')).toBeTruthy();
    expect(screen.getAllByText('$41.66')).toHaveLength(2);
    expect(screen.getByText('Installment 2 · Due Jul 31, 2026')).toBeTruthy();
    expect(screen.getByText('Installment 3 · Due Aug 30, 2026')).toBeTruthy();
  });

  it('replaces the form with a success confirmation after Stripe success returns', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      onlineCheckout: true,
      paymentNotice: 'Pay online.'
    }));

    renderPublicRegistration('/registration?teamId=team-1&formId=form-1&publicCheckoutCapability=cap-1&retryPayment=1&status=success');

    expect(await screen.findByRole('heading', { name: 'Payment successful' })).toBeTruthy();
    expect(screen.getByText('Your registration payment was received. The program organizer will follow up with next steps.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry payment with Stripe' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pay registration with Stripe' })).toBeNull();
  });

  it('shows remaining installments after a successful installment payment', async () => {
    parentRegistrationsServiceMocks.loadPublicRegistrationDetail.mockResolvedValue(buildDetail({
      onlineCheckout: true,
      paymentNotice: 'Pay online.',
      paymentPlans: [{ id: 'pay_full', title: 'Pay in full' }, { id: 'installments', title: 'Monthly installments' }],
      form: {
        installmentPlan: {
          enabled: true,
          title: 'Monthly installments',
          installmentCount: 3,
          firstDueDate: '2026-07-01',
          intervalDays: 30
        }
      }
    }));

    renderPublicRegistration('/registration?teamId=team-1&formId=form-1&publicCheckoutCapability=cap-1&retryPayment=1&paymentPlanId=installments&paidInstallmentCount=2&status=success');

    expect(await screen.findByRole('heading', { name: 'Payment successful' })).toBeTruthy();
    expect(screen.getByText('Your installment payment was received. Here is what remains on your payment schedule.')).toBeTruthy();
    const remainingSchedule = screen.getByLabelText('Remaining installment schedule');
    expect(remainingSchedule).toBeTruthy();
    expect(screen.getByText('Remaining balance')).toBeTruthy();
    expect(within(remainingSchedule).getAllByText('$41.68')).toHaveLength(2);
    expect(screen.queryByText('Installment 2 · Due Jul 31, 2026')).toBeNull();
    expect(screen.getByText('Installment 3 · Due Aug 30, 2026')).toBeTruthy();
  });

  it('approves a new player without refetching a large cached roster and adds the merge choice', async () => {
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail({
      form: {
        registrationOptionCounts: {
          'opt-1': { enrolled: 4, waitlisted: 0 }
        }
      },
      options: [{ id: 'opt-1', title: 'Full week', capacityLimit: 20, waitlistEnabled: true }]
    }));
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage.mockImplementation(async (_teamId, _formId, options = {}) => (
      options.status === 'waitlisted'
        ? { reviews: [], lastDoc: null, hasMore: false }
        : {
        reviews: [{
          id: 'review-1',
          status: 'pending',
          participantName: 'Pat Star',
          guardianLabel: 'Parent One',
          participant: { name: 'Pat Star' },
          guardian: { email: 'parent@example.com' },
          selectedOption: { id: 'opt-1' },
          selectedOptionLabel: 'Full week',
          paymentLabel: '$75.00',
          waiverAccepted: true,
          linkedPlayerId: '',
          decisionNote: ''
        }],
        lastDoc: null,
        hasMore: false
      }
    ));
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([
      ...Array.from({ length: 1_000 }, (_, index) => ({ id: `player-${index}`, name: `Player ${index}` })),
      { id: 'player-existing', name: 'Existing Player', number: '9' }
    ]);
    parentRegistrationsServiceMocks.approveTeamRegistrationForApp.mockResolvedValue({ success: true, playerId: 'player-new' });

    renderStaffRegistrationReview();

    expect(await screen.findByText('Applications')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Pat Star' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Approve application' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.approveTeamRegistrationForApp).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'parent-1' }),
      'team-1',
      'form-1',
      'review-1',
      { playerId: undefined }
    ));
    await screen.findByText('Registration approved. Roster and parent links were updated using the legacy approval flow.');

    expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenCalledTimes(1);
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('option', { name: 'Pat Star' })).toHaveValue('player-new');
  });

  it('waits for deferred roster choices and preserves a locally added player from a stale roster response', async () => {
    const initialRoster = createDeferred<Array<{ id: string; name: string }>>();
    const staleRoster = createDeferred<Array<{ id: string; name: string }>>();
    const approval = createDeferred<{ success: boolean; playerId: string }>();
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage.mockImplementation(async (_teamId, _formId, options = {}) => ({
      reviews: options.status === 'waitlisted' ? [] : [buildReview()],
      lastDoc: null,
      hasMore: false
    }));
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers
      .mockReturnValueOnce(initialRoster.promise)
      .mockReturnValueOnce(staleRoster.promise);
    parentRegistrationsServiceMocks.approveTeamRegistrationForApp.mockReturnValue(approval.promise);

    const view = renderStaffRegistrationReview();

    const approveButton = await screen.findByRole('button', { name: 'Approve application' });
    const mergeSelect = screen.getByRole('combobox', { name: 'Merge into existing roster player' });
    expect(approveButton).toBeDisabled();
    expect(mergeSelect).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Loading roster choices…' })).toBeTruthy();
    fireEvent.click(approveButton);
    expect(parentRegistrationsServiceMocks.approveTeamRegistrationForApp).not.toHaveBeenCalled();

    initialRoster.resolve([{ id: 'player-existing', name: 'Existing Player' }]);
    expect(await screen.findByRole('option', { name: 'Existing Player' })).toBeTruthy();
    await waitFor(() => expect(approveButton).toBeEnabled());
    fireEvent.click(approveButton);
    await waitFor(() => expect(parentRegistrationsServiceMocks.approveTeamRegistrationForApp).toHaveBeenCalledTimes(1));

    const refreshedStaffAuth: AuthState = {
      ...auth,
      user: { ...auth.user!, roles: ['coach'], coachOf: ['team-1'] } as any,
      roles: ['coach'],
      isParent: false,
      isCoach: true
    };
    view.rerender(
      <MemoryRouter initialEntries={['/teams/team-1/registrations/form-1/review']}>
        <Routes>
          <Route path="/teams/:teamId/registrations/:formId/review" element={<TeamRegistrationReview auth={refreshedStaffAuth} />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenCalledTimes(2));

    approval.resolve({ success: true, playerId: 'player-new' });
    expect(await screen.findByRole('option', { name: 'Pat Star' })).toHaveValue('player-new');
    staleRoster.resolve([{ id: 'player-existing', name: 'Existing Player' }]);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Merge into existing roster player' })).toBeEnabled());
    expect(screen.getByRole('option', { name: 'Pat Star' })).toHaveValue('player-new');
  });

  it('reuses the roster while promoting, accepting, and declining registrations', async () => {
    let status = 'waitlisted';
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail({
      form: { registrationOptionCounts: { 'opt-1': { enrolled: 4, waitlisted: 1 } } },
      options: [{ id: 'opt-1', title: 'Full week', capacityLimit: 20, waitlistEnabled: true }]
    }));
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage.mockImplementation(async (_teamId, _formId, options = {}) => {
      const review = buildReview({ status });
      const belongsInWaitlistQuery = status === 'waitlisted';
      const includeReview = options.status === 'waitlisted' ? belongsInWaitlistQuery : !belongsInWaitlistQuery && status !== 'rejected';
      return { reviews: includeReview ? [review] : [], lastDoc: null, hasMore: false };
    });
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([{ id: 'player-1', name: 'Existing Player' }]);
    parentRegistrationsServiceMocks.extendTeamRegistrationOfferForApp.mockImplementation(async () => {
      status = 'offer-extended';
      return { success: true };
    });
    parentRegistrationsServiceMocks.acceptTeamRegistrationOfferForApp.mockImplementation(async () => {
      status = 'offer-accepted';
      return { success: true };
    });
    parentRegistrationsServiceMocks.rejectTeamRegistrationForApp.mockImplementation(async () => {
      status = 'rejected';
      return { success: true };
    });

    renderStaffRegistrationReview();

    fireEvent.click(await screen.findByRole('button', { name: 'Promote from waitlist' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark accepted' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Decline application' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.rejectTeamRegistrationForApp).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenCalledTimes(8));
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenCalledTimes(1);
  });

  it('approves into an existing player without refetching the roster', async () => {
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage.mockImplementation(async (_teamId, _formId, options = {}) => ({
      reviews: options.status === 'waitlisted' ? [] : [buildReview()],
      lastDoc: null,
      hasMore: false
    }));
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([
      { id: 'player-existing', name: 'Existing Player', number: '9' }
    ]);
    parentRegistrationsServiceMocks.approveTeamRegistrationForApp.mockResolvedValue({ success: true, playerId: 'player-existing' });

    renderStaffRegistrationReview();

    const mergeSelect = await screen.findByRole('combobox', { name: 'Merge into existing roster player' });
    fireEvent.change(mergeSelect, { target: { value: 'player-existing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve application' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.approveTeamRegistrationForApp).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'parent-1' }),
      'team-1',
      'form-1',
      'review-1',
      { playerId: 'player-existing' }
    ));
    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenCalledTimes(4));
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenCalledTimes(1);
  });

  it('invalidates the roster cache when the team route changes', async () => {
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage.mockImplementation(async (_teamId, _formId, options = {}) => ({
      reviews: options.status === 'waitlisted' ? [] : [buildReview()],
      lastDoc: null,
      hasMore: false
    }));
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockImplementation(async (_user, teamId) => (
      [{ id: `${teamId}-player`, name: `${teamId} player` }]
    ));

    renderStaffRegistrationReviewWithRouteSwap();

    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'parent-1' }),
      'team-1'
    ));
    expect(await screen.findByRole('option', { name: 'team-1 player' })).toHaveValue('team-1-player');
    fireEvent.click(screen.getByRole('button', { name: 'Swap route' }));

    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenCalledTimes(2));
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers).toHaveBeenLastCalledWith(
      expect.objectContaining({ uid: 'parent-1' }),
      'team-2'
    );
    expect(await screen.findByRole('option', { name: 'team-2 player' })).toHaveValue('team-2-player');
    expect(screen.queryByRole('option', { name: 'team-1 player' })).toBeNull();
  });

  it('paginates applications and waitlisted applicants with separate cursors', async () => {
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail({
      form: {
        registrationOptionCounts: {
          'opt-1': { enrolled: 4, waitlisted: 27 }
        }
      },
      options: [{ id: 'opt-1', title: 'Full week', capacityLimit: 20, waitlistEnabled: true }]
    }));
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage
      .mockResolvedValueOnce({
        reviews: [buildReview({ id: 'review-1', participantName: 'Pat Star' })],
        lastDoc: 'main-cursor-1',
        hasMore: true
      })
      .mockResolvedValueOnce({
        reviews: [buildReview({ id: 'waitlist-1', status: 'waitlisted', participantName: 'Wendy Waitlist' })],
        lastDoc: 'waitlist-cursor-1',
        hasMore: true
      })
      .mockResolvedValueOnce({
        reviews: [buildReview({ id: 'review-2', participantName: 'Alex Applicant' })],
        lastDoc: null,
        hasMore: false
      })
      .mockResolvedValueOnce({
        reviews: [buildReview({ id: 'waitlist-2', status: 'waitlisted', participantName: 'Page Two Waitlist' })],
        lastDoc: null,
        hasMore: false
      });
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([]);

    renderStaffRegistrationReview();

    expect(await screen.findAllByText('Pat Star')).not.toHaveLength(0);
    expect(screen.getByText('Wendy Waitlist')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Wendy Waitlist Parent One waitlisted Full week · $75.00' }));
    expect(await screen.findByRole('heading', { name: 'Wendy Waitlist' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('Alex Applicant')).toBeTruthy();
    expect(screen.queryByText('Page Two Waitlist')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Wendy Waitlist' })).toBeTruthy();
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenNthCalledWith(3, 'team-1', 'form-1', { afterDoc: 'main-cursor-1' });

    fireEvent.click(screen.getByRole('button', { name: 'Load more waitlisted applicants' }));

    expect(await screen.findByText('Page Two Waitlist')).toBeTruthy();
    expect(screen.getByText('Alex Applicant')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Wendy Waitlist' })).toBeTruthy();
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenNthCalledWith(4, 'team-1', 'form-1', { status: 'waitlisted', afterDoc: 'waitlist-cursor-1' });
  });

  it('displays and updates volunteer screening status and reference while refreshing review state and hiding controls when not required', async () => {
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([{ id: 'player-existing', name: 'Existing Player' }]);
    const screeningReview = buildReview({
      id: 'review-screened',
      participantName: 'Volunteer Casey',
      screeningRequired: true,
      screeningProvider: 'Sterling Volunteers',
      screeningStatus: 'cleared',
      screeningProviderReference: 'SV-100',
      screeningUpdatedByName: 'Admin Jordan',
      screeningUpdatedAt: '2026-04-02T15:00:00Z'
    });
    const plainReview = buildReview({
      id: 'review-plain',
      participantName: 'Player Riley',
      screeningRequired: false, screeningStatus: 'flagged', screeningProviderReference: 'STALE'
    });
    const refreshedScreeningReview = {
      screeningRequired: true,
      screeningProvider: 'Sterling Volunteers',
      screeningStatus: 'flagged',
      screeningProviderReference: 'SV-200',
      screeningUpdatedByName: 'Staff Reviewer',
      screeningUpdatedAt: { toDate: () => new Date('2026-04-03T18:00:00Z') }
    };

    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage
      .mockResolvedValueOnce({ reviews: [plainReview], lastDoc: 'main-cursor', hasMore: true })
      .mockResolvedValueOnce({ reviews: [], lastDoc: null, hasMore: false })
      .mockResolvedValueOnce({ reviews: [screeningReview], lastDoc: 'next-cursor', hasMore: true })
      .mockResolvedValueOnce({ reviews: [], lastDoc: null, hasMore: false });
    parentRegistrationsServiceMocks.loadRegistrationScreeningForApp
      .mockRejectedValueOnce(new Error('Read failed'))
      .mockResolvedValueOnce(refreshedScreeningReview);

    const deferredSave = createDeferred<{ screeningStatus: string; screeningProviderReference: string }>();
    parentRegistrationsServiceMocks.updateRegistrationScreeningForApp.mockReturnValueOnce(deferredSave.promise);

    renderStaffRegistrationReview();

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    fireEvent.click(await screen.findByRole('button', { name: /Volunteer Casey/ }));
    const merge = screen.getByLabelText('Merge into existing roster player');
    fireEvent.change(merge, { target: { value: 'player-existing' } });
    const screeningPanel = await screen.findByTestId('registration-screening-panel');
    expect(within(screeningPanel).getByText('Provider: Sterling Volunteers')).toBeTruthy();
    expect(within(screeningPanel).getByText(/Updated by Admin Jordan on Apr 2, 2026/)).toBeTruthy();

    const statusSelect = within(screeningPanel).getByLabelText('Screening status') as HTMLSelectElement;
    const referenceInput = within(screeningPanel).getByLabelText('Screening provider reference') as HTMLInputElement;
    expect([...statusSelect.options].map((option) => option.value)).toEqual(['pending', 'submitted', 'cleared', 'flagged', 'expired', 'rejected']);
    expect(statusSelect.value).toBe('cleared');
    expect(referenceInput.value).toBe('SV-100');

    fireEvent.change(statusSelect, { target: { value: 'flagged' } });
    fireEvent.change(referenceInput, { target: { value: '  SV-200  ' } });

    const saveButton = within(screeningPanel).getByRole('button', { name: 'Save screening' });
    fireEvent.click(saveButton);
    // Duplicate click while saving should be ignored.
    fireEvent.click(within(screeningPanel).getByRole('button', { name: /Saving screening/i }));
    expect(parentRegistrationsServiceMocks.updateRegistrationScreeningForApp).toHaveBeenCalledTimes(1);
    expect(parentRegistrationsServiceMocks.updateRegistrationScreeningForApp).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'parent-1' }),
      'team-1',
      'form-1',
      'review-screened',
      {
        status: 'flagged', providerReference: '  SV-200  ',
        original: { status: 'cleared', providerReference: 'SV-100', updatedAt: '2026-04-02T15:00:00Z' }
      }
    );

    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Player Riley/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Approve application' })).toBeDisabled();
    deferredSave.resolve({ screeningStatus: 'flagged', screeningProviderReference: 'SV-200' });

    expect(await screen.findByText(/screening was saved, but/)).toBeTruthy();
    expect(within(screeningPanel).getByRole('button', { name: 'Save screening' })).toBeDisabled();
    expect(merge).toHaveValue('player-existing');
    expect(within(screeningPanel).getByText('flagged', { exact: false, selector: 'span' })).toBeTruthy();
    expect(within(screeningPanel).queryByText(/Updated by Admin Jordan/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Player Riley/ }));
    expect(screen.queryByTestId('registration-screening-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Volunteer Casey/ }));
    const reopenedPanel = screen.getByTestId('registration-screening-panel');
    expect(within(reopenedPanel).getByLabelText('Screening status')).toHaveValue('flagged');
    expect(within(reopenedPanel).getByLabelText('Screening provider reference')).toHaveValue('SV-200');
    expect(within(reopenedPanel).getByLabelText('Screening provider reference')).toBeDisabled();
    const reopenedSave = within(reopenedPanel).getByRole('button', { name: 'Save screening' });
    expect(reopenedSave).toBeDisabled();
    fireEvent.click(reopenedSave);
    expect(parentRegistrationsServiceMocks.updateRegistrationScreeningForApp).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Merge into existing roster player'), { target: { value: 'player-existing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading screening details' }));

    await waitFor(() => {
      expect(screen.getByText('Volunteer screening updated.')).toBeTruthy();
      expect(within(screen.getByTestId('registration-screening-panel')).getByText(/Updated by Staff Reviewer on Apr 3, 2026/)).toBeTruthy();
    });

    expect(parentRegistrationsServiceMocks.updateRegistrationScreeningForApp).toHaveBeenCalledTimes(1);
    expect(parentRegistrationsServiceMocks.loadRegistrationScreeningForApp).toHaveBeenCalledTimes(2);
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('heading', { name: 'Volunteer Casey' })).toBeTruthy();
    expect(merge).toHaveValue('player-existing');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage)
      .toHaveBeenLastCalledWith('team-1', 'form-1', { afterDoc: 'next-cursor' }));

    // Switching to an application that does not require screening hides screening controls.
    fireEvent.click(screen.getByRole('button', { name: /Player Riley/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Player Riley' })).toBeTruthy();
      expect(screen.queryByTestId('registration-screening-panel')).toBeNull();
    });
  });

  it('refreshes a later-page applicant present in both queues without reloading either queue', async () => {
    const applicant = buildReview({
      id: 'review-shared', participantName: 'Fixture Volunteer', status: 'waitlisted',
      screeningRequired: true, screeningStatus: 'pending', screeningProviderReference: 'REF-1'
    });
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([]);
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage
      .mockResolvedValueOnce({ reviews: [buildReview()], lastDoc: 'all-1', hasMore: true })
      .mockResolvedValueOnce({
        reviews: [buildReview({ id: 'other-waitlist', status: 'waitlisted', participantName: 'Fixture Waitlist' })],
        lastDoc: 'waitlist-1', hasMore: true
      })
      .mockResolvedValueOnce({ reviews: [applicant], lastDoc: 'all-2', hasMore: true })
      .mockResolvedValueOnce({ reviews: [applicant], lastDoc: 'waitlist-2', hasMore: true })
      .mockResolvedValue({ reviews: [], lastDoc: null, hasMore: false });
    parentRegistrationsServiceMocks.loadRegistrationScreeningForApp.mockResolvedValue({
      screeningRequired: true, screeningStatus: 'pending', screeningProviderReference: ''
    });

    parentRegistrationsServiceMocks.updateRegistrationScreeningForApp.mockResolvedValueOnce({
      screeningStatus: 'pending', screeningProviderReference: ''
    });

    renderStaffRegistrationReview();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await screen.findByRole('button', { name: /Fixture Volunteer/ });
    fireEvent.click(screen.getByRole('button', { name: 'Load more waitlisted applicants' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Fixture Volunteer/ })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('button', { name: /Fixture Volunteer/ })[0]);
    fireEvent.change(await screen.findByLabelText('Screening provider reference'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save screening' }));

    await screen.findByText('Volunteer screening updated.');
    expect(parentRegistrationsServiceMocks.updateRegistrationScreeningForApp).toHaveBeenCalledWith(
      expect.anything(), 'team-1', 'form-1', 'review-shared', {
        status: 'pending', providerReference: '',
        original: { status: 'pending', providerReference: 'REF-1', updatedAt: null }
      }
    );
    expect(screen.getByRole('heading', { name: 'Fixture Volunteer' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Fixture Volunteer/ })).toHaveLength(2);
    expect(screen.getByLabelText('Screening provider reference')).toHaveValue('');
    expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByRole('button', { name: 'Load more waitlisted applicants' }));
    await waitFor(() => expect(parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage)
      .toHaveBeenLastCalledWith('team-1', 'form-1', { status: 'waitlisted', afterDoc: 'waitlist-2' }));
  });

  it('ignores an in-flight screening write result after changing teams, even when IDs repeat', async () => {
    const write = createDeferred<void>();
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([]);
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage.mockImplementation(async (teamId, _formId, options) => ({
      reviews: options?.status ? [] : [buildReview({
        id: 'same-id', participantName: teamId, screeningRequired: true,
        screeningStatus: 'pending', screeningProviderReference: teamId
      })],
      lastDoc: null, hasMore: false
    }));
    parentRegistrationsServiceMocks.updateRegistrationScreeningForApp.mockReturnValue(write.promise);

    renderStaffRegistrationReviewWithRouteSwap();
    await screen.findByRole('heading', { name: 'team-1' });
    fireEvent.change(screen.getByLabelText('Screening status'), { target: { value: 'flagged' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save screening' }));
    fireEvent.click(screen.getByRole('button', { name: 'Swap route' }));
    await screen.findByRole('heading', { name: 'team-2' });
    await act(async () => write.resolve());

    expect(screen.getByLabelText('Screening status')).toHaveValue('pending');
    expect(screen.getByLabelText('Screening provider reference')).toHaveValue('team-2');
    expect(parentRegistrationsServiceMocks.loadRegistrationScreeningForApp).not.toHaveBeenCalled();
    expect(screen.queryByText('Volunteer screening updated.')).toBeNull();
  });

  it.each([
    'Unable to save screening right now.',
    'Volunteer screening changed since you opened this application. Use Refresh to review the latest details before saving.'
  ])('preserves the screening draft when save fails: %s', async (errorMessage) => {
    parentRegistrationsServiceMocks.loadStaffRegistrationDetail.mockResolvedValue(buildDetail());
    parentRegistrationsServiceMocks.loadTeamRegistrationRosterPlayers.mockResolvedValue([]);
    parentRegistrationsServiceMocks.loadTeamRegistrationQueuePage
      .mockResolvedValueOnce({
        reviews: [buildReview({
          id: 'review-screened',
          participantName: 'Volunteer Casey',
          screeningRequired: true,
          screeningProvider: 'Sterling Volunteers',
          screeningStatus: 'pending',
          screeningProviderReference: ''
        })],
        lastDoc: null,
        hasMore: false
      })
      .mockResolvedValueOnce({ reviews: [], lastDoc: null, hasMore: false });
    parentRegistrationsServiceMocks.updateRegistrationScreeningForApp.mockRejectedValueOnce(
      new Error(errorMessage)
    );

    renderStaffRegistrationReview();

    const screeningPanel = await screen.findByTestId('registration-screening-panel');
    const statusSelect = within(screeningPanel).getByLabelText('Screening status') as HTMLSelectElement;
    const referenceInput = within(screeningPanel).getByLabelText('Screening provider reference') as HTMLInputElement;

    fireEvent.change(statusSelect, { target: { value: 'flagged' } });
    fireEvent.change(referenceInput, { target: { value: 'CASE-99' } });
    fireEvent.click(within(screeningPanel).getByRole('button', { name: 'Save screening' }));

    expect(await within(screeningPanel).findByText(errorMessage)).toBeTruthy();
    expect(statusSelect.value).toBe('flagged');
    expect(referenceInput.value).toBe('CASE-99');
  });
});
