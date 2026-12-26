// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HashRouter, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInviteProcessor } from '@legacy/accept-invite-flow.js';
import { AcceptInvite } from './AcceptInvite';
import type { AuthState } from '../lib/types';

const authServiceMocks = vi.hoisted(() => ({
  clearPendingInvite: vi.fn(),
  completeEmailLink: vi.fn(),
  isEmailLink: vi.fn(() => false),
  mapLegacyRedirectToAppRoute: vi.fn(() => '/home'),
  readPendingInvite: vi.fn(() => ({ code: '', type: '' })),
  redeemInviteForUser: vi.fn(),
  rememberPendingInvite: vi.fn(),
  resendVerificationEmail: vi.fn(async () => undefined)
}));

const inviteRedemptionMocks = vi.hoisted(() => ({
  getValidatedInviteCode: vi.fn((code: string) =>
    String(code || '')
      .trim()
      .toUpperCase()
  ),
  normalizeInviteCode: vi.fn((code: string) =>
    String(code || '')
      .trim()
      .toUpperCase()
  ),
  redeemSignedInInvite: vi.fn()
}));

vi.mock('../lib/authService', () => authServiceMocks);
vi.mock('../lib/inviteRedemption', () => inviteRedemptionMocks);

const auth: AuthState = {
  user: {
    uid: 'user-1',
    email: 'parent@example.com',
    displayName: 'Pat Parent',
    emailVerified: false,
    roles: ['parent']
  },
  profile: null,
  loading: false,
  error: null,
  roles: ['parent'],
  isParent: true,
  isCoach: false,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn().mockResolvedValue(undefined),
  signOut: vi.fn().mockResolvedValue(undefined)
};

function renderAcceptInvite(path = '/accept-invite?code=ABCDEFGH&type=parent', inviteAuth = auth) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/accept-invite" element={<AcceptInvite auth={inviteAuth} />} />
        <Route path="/home" element={<div>Home route</div>} />
        <Route path="/teams" element={<div>Requested destination</div>} />
        <Route path="/verify-pending" element={<div>Verify route</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function renderAcceptInviteHashRoute() {
  window.location.hash = '#/accept-invite?code=ABCDEFGH&type=parent';

  return render(
    <HashRouter>
      <Routes>
        <Route path="/accept-invite" element={<AcceptInvite auth={auth} />} />
        <Route path="/reset-password" element={<div>Reset route</div>} />
        <Route path="/home" element={<div>Home route</div>} />
        <Route path="/teams" element={<div>Requested destination</div>} />
        <Route path="/verify-pending" element={<div>Verify route</div>} />
      </Routes>
    </HashRouter>
  );
}

describe('AcceptInvite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authServiceMocks.readPendingInvite.mockReturnValue({ code: '', type: '' });
    inviteRedemptionMocks.redeemSignedInInvite.mockResolvedValue({
      code: 'ABCDEFGH',
      redirectPath: '/home',
      message: 'Invite accepted.'
    });
  });

  afterEach(() => {
    cleanup();
    window.location.hash = '';
  });

  it.each([
    ['/accept-invite?code=abcdefgh&type=parent&next=%2Fteams%3Ftab%3Droster', '', '', 'ABCDEFGH', 'parent', '/teams?tab=roster'],
    ['/accept-invite', ' saved123 ', 'parent', 'SAVED123', 'parent', null],
    ['/accept-invite?code=fresh123&type=FRIEND&next=https%3A%2F%2Fexample.com', 'STALE123', 'parent', 'FRESH123', 'friend', null]
  ])('uses the displayed invite for both sign-in links at %s', (path, savedCode, savedType, code, type, next) => {
    authServiceMocks.readPendingInvite.mockReturnValue({ code: savedCode, type: savedType });
    renderAcceptInvite(path, { ...auth, user: null });

    expect(screen.getByText('Join code entered')).toBeVisible();
    expect(screen.getByText(code)).toBeVisible();
    const header = screen.getByRole('link', { name: 'Back to sign in' });
    const primary = screen.getByRole('link', { name: 'Sign in to accept' });
    expect(header.getAttribute('href')).toBe(primary.getAttribute('href'));

    for (const [link, mode] of [
      [primary, 'login'],
      [screen.getByRole('link', { name: 'Create account with code' }), 'signup']
    ] as const) {
      const destination = new URL(link.getAttribute('href') ?? '', 'https://example.test');
      expect(destination.pathname).toBe('/auth');
      expect(Object.fromEntries(destination.searchParams)).toEqual({ code, type, mode, ...(next ? { next } : {}) });
    }
  });

  it('keeps plain sign-in when a manually entered code has not been submitted', () => {
    renderAcceptInvite('/accept-invite', { ...auth, user: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Join code' }), { target: { value: 'UNSENT12' } });

    expect(screen.queryByText('Join code entered')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/auth');
    expect(authServiceMocks.rememberPendingInvite).not.toHaveBeenCalled();
    expect(inviteRedemptionMocks.redeemSignedInInvite).not.toHaveBeenCalled();
  });

  it('keeps plain sign-in on the email-link completion form even with a code', async () => {
    authServiceMocks.isEmailLink.mockReturnValueOnce(true);
    renderAcceptInvite('/accept-invite?code=ABCDEFGH&type=parent', { ...auth, user: null });

    expect(await screen.findByRole('button', { name: /^Continue$/ })).toBeVisible();
    expect(screen.queryByText('Join code entered')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/auth');
  });

  it('shows signed-in invite success before redirecting to the destination route', async () => {
    renderAcceptInvite();

    expect(await screen.findByText('Invite accepted.')).toBeTruthy();
    expect(screen.queryByText('Join code entered')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/auth');
    expect(screen.getByRole('status')).toHaveTextContent('Invite accepted.');
    expect(screen.queryByText('Home route')).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 750));

    expect(await screen.findByText('Home route')).toBeTruthy();
    expect(inviteRedemptionMocks.redeemSignedInInvite).toHaveBeenCalledWith({
      userId: 'user-1',
      code: 'ABCDEFGH',
      email: 'parent@example.com',
      refresh: auth.refresh
    });
    expect(inviteRedemptionMocks.redeemSignedInInvite).toHaveBeenCalledTimes(1);
  });

  it('continues to the safe requested destination only after redemption succeeds', async () => {
    renderAcceptInvite('/accept-invite?code=ABCDEFGH&type=friend&next=%2Fteams');
    expect(await screen.findByText('Invite accepted.')).toBeTruthy();
    expect(screen.queryByText('Requested destination')).toBeNull();
    expect(await screen.findByText('Requested destination')).toBeTruthy();
  });

  it.each(['friend', 'parent', 'household', 'coparent', 'admin'])(
    'preserves %s invites when redemption requires verification',
    async (inviteType) => {
      inviteRedemptionMocks.redeemSignedInInvite.mockRejectedValue(
        Object.assign(new Error('Verify your email.'), {
          details: { reason: 'email-verification-required', inviteType }
        })
      );
      renderAcceptInvite();
      expect(await screen.findByText('Verify route')).toBeTruthy();
      expect(authServiceMocks.rememberPendingInvite).toHaveBeenCalledWith('ABCDEFGH', inviteType);
      expect(authServiceMocks.clearPendingInvite).not.toHaveBeenCalled();
    }
  );

  it('announces invite progress and errors with live semantics', async () => {
    let rejectRedemption: (error: Error) => void = () => undefined;
    inviteRedemptionMocks.redeemSignedInInvite.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectRedemption = reject;
        })
    );

    renderAcceptInvite();

    expect(await screen.findByRole('status')).toHaveTextContent('Processing invite...');
    await act(async () => {
      rejectRedemption(new Error('Invite is no longer valid.'));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Invite is no longer valid.');
  });

  it('does not apply the delayed success redirect after leaving the invite route', async () => {
    renderAcceptInviteHashRoute();

    expect(await screen.findByText('Invite accepted.')).toBeTruthy();

    window.location.hash = '#/reset-password?mode=resetPassword&oobCode=valid-code';
    window.dispatchEvent(new Event('hashchange'));

    expect(await screen.findByText('Reset route')).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 750));

    expect(screen.getByText('Reset route')).toBeTruthy();
    expect(screen.queryByText('Home route')).toBeNull();
  });
  it('queues a verification email when redemption requires verification (#5202)', async () => {
    inviteRedemptionMocks.redeemSignedInInvite.mockRejectedValue(
      Object.assign(new Error('Verify your email.'), {
        details: { reason: 'email-verification-required', inviteType: 'parent' }
      })
    );
    renderAcceptInvite('/accept-invite?code=ABCDEFGH&type=parent&next=%2Fteams');

    expect(await screen.findByText('Verify route')).toBeTruthy();
    expect(authServiceMocks.resendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(authServiceMocks.resendVerificationEmail).toHaveBeenCalledWith('/teams');
  });

  it('still reaches the verification screen when the verification email cannot be queued (#5202)', async () => {
    authServiceMocks.resendVerificationEmail.mockRejectedValueOnce(new Error('cooldown'));
    inviteRedemptionMocks.redeemSignedInInvite.mockRejectedValue(
      Object.assign(new Error('Verify your email.'), {
        details: { reason: 'email-verification-required', inviteType: 'parent' }
      })
    );
    renderAcceptInvite();

    expect(await screen.findByText('Verify route')).toBeTruthy();
  });

  it.each(['Code has expired', 'Code already used', 'This invite was sent to other@example.com. Sign in with that email to accept it.'])(
    'clears the pending invite after a terminal failure: %s (#5204)',
    async (message) => {
      authServiceMocks.readPendingInvite.mockReturnValue({ code: ' abcdefgh ', type: 'parent' });
      inviteRedemptionMocks.redeemSignedInInvite.mockRejectedValue(new Error(message));
      renderAcceptInvite();

      expect(await screen.findByText(message)).toBeTruthy();
      expect(authServiceMocks.clearPendingInvite).toHaveBeenCalledTimes(1);
      expect(authServiceMocks.resendVerificationEmail).not.toHaveBeenCalled();
    }
  );

  it.each(['VALID123', 'EXPIRE12'])('preserves a different pending invite when an expired link fails (initially saved: %s)', async (initialCode) => {
    authServiceMocks.readPendingInvite.mockReturnValue({ code: initialCode, type: 'parent' });
    let rejectRedemption!: (error: Error) => void;
    inviteRedemptionMocks.redeemSignedInInvite.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectRedemption = reject;
      })
    );
    renderAcceptInvite('/accept-invite?code=EXPIRE12&type=parent');
    expect(inviteRedemptionMocks.redeemSignedInInvite).toHaveBeenCalledWith(expect.objectContaining({ code: 'EXPIRE12' }));

    authServiceMocks.readPendingInvite.mockReturnValue({ code: 'VALID123', type: 'parent' });
    rejectRedemption(new Error('Code has expired'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Code has expired');
    expect(authServiceMocks.clearPendingInvite).not.toHaveBeenCalled();
  });

  it.each([
    ['functions/internal', 'Internal error', 'We could not accept this household invite. Please try again or ask the coach to send a new invite.', 'ABCDEFGH'],
    ['functions/failed-precondition', 'Household invite has expired.', 'This invite is invalid, expired, revoked, or has already been used.', null]
  ])('handles pending household invite storage after %s', async (code, message, displayMessage, expectedCode) => {
    const pendingCodeKey = 'allplays-app-pending-invite-code';
    window.localStorage.setItem(pendingCodeKey, 'ABCDEFGH');
    authServiceMocks.readPendingInvite.mockImplementation(() => ({
      code: window.localStorage.getItem(pendingCodeKey) || '',
      type: 'household'
    }));
    authServiceMocks.clearPendingInvite.mockImplementation(() => window.localStorage.removeItem(pendingCodeKey));
    const redeemHouseholdInvite = vi.fn().mockRejectedValue(Object.assign(new Error(message), { code }));
    const processInvite = createInviteProcessor({
      validateAccessCode: vi.fn().mockResolvedValue({ valid: true, type: 'household_invite' }),
      redeemHouseholdInvite
    });
    inviteRedemptionMocks.redeemSignedInInvite.mockImplementation(({ userId, code: inviteCode, email }) =>
      processInvite(userId, inviteCode, email)
    );

    try {
      renderAcceptInvite('/accept-invite');
      expect(await screen.findByRole('alert')).toHaveTextContent(displayMessage);
      expect(redeemHouseholdInvite).toHaveBeenCalledWith('user-1', 'ABCDEFGH');
      expect(window.localStorage.getItem(pendingCodeKey)).toBe(expectedCode);
    } finally {
      window.localStorage.removeItem(pendingCodeKey);
      authServiceMocks.readPendingInvite.mockReset();
      authServiceMocks.clearPendingInvite.mockReset();
    }
  });

  it.each([
    Object.assign(new Error('Service unavailable'), { code: 'functions/unavailable' }),
    Object.assign(new Error('Too many access-code validation attempts.'), { code: 'functions/resource-exhausted' }),
    new Error('A network error occurred.')
  ])('keeps the pending invite after a retryable failure (#5204)', async (error) => {
    inviteRedemptionMocks.redeemSignedInInvite.mockRejectedValue(error);
    renderAcceptInvite();

    expect(await screen.findByText(error.message)).toBeTruthy();
    expect(authServiceMocks.clearPendingInvite).not.toHaveBeenCalled();
  });
});
