// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Link, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Discover } from './Discover';
import { OpportunityDetail } from './OpportunityDetail';
import type { AuthState } from '../lib/types';

const opportunityMocks = vi.hoisted(() => ({
  listPublicOpportunities: vi.fn(),
  getPublicOpportunity: vi.fn(),
  createOpportunityInquiry: vi.fn(),
  reportPublicOpportunity: vi.fn()
}));

vi.mock('../lib/opportunityService', () => opportunityMocks);
vi.mock('../components/PublicTeamSearch', () => ({ PublicTeamSearch: () => <div>Public team finder</div> }));

const signedOutAuth = {
  user: null,
  profile: null,
  loading: false,
  error: null,
  roles: [],
  isParent: false,
  isCoach: false,
  isAdmin: false,
  isPlatformAdmin: false,
  refresh: vi.fn(),
  signOut: vi.fn()
} as AuthState;

const signedInAuth = {
  ...signedOutAuth,
  user: { uid: 'user-1', email: 'user@example.com', displayName: 'User', emailVerified: true, roles: ['parent'] },
  roles: ['parent'],
  isParent: true
} as AuthState;

const listing = {
  id: 'listing-1',
  kind: 'coach_or_staff',
  title: 'Assistant coach wanted',
  description: 'Help with practices and weekend games.',
  sport: 'Basketball',
  role: 'Assistant coach',
  ageGroup: '12U',
  competitiveLevel: 'Travel',
  division: '',
  city: 'Austin',
  state: 'TX',
  zip: '78701',
  availability: 'Weeknights',
  startDate: '2026-08-01',
  compensationType: 'paid',
  compensationSummary: 'Stipend',
  teamId: 'team-1',
  teamName: 'Bears',
  teamPhotoUrl: null,
  status: 'active',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
  expiresAt: '2026-07-31T00:00:00.000Z'
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  opportunityMocks.listPublicOpportunities.mockResolvedValue({ items: [listing], nextCursor: null });
  opportunityMocks.getPublicOpportunity.mockResolvedValue(listing);
});

afterEach(() => cleanup());

describe('public Discover experience', () => {
  it('lets anonymous visitors browse opportunities and switch to teams', async () => {
    render(<MemoryRouter initialEntries={['/discover']}><Discover auth={signedOutAuth} /></MemoryRouter>);
    expect(await screen.findByText('Assistant coach wanted')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in to post' }).getAttribute('href')).toBe('/auth?next=%2Fdiscover%2Fnew');
    const opportunitiesTab = screen.getByRole('tab', { name: /Opportunities/ });
    const teamsTab = screen.getByRole('tab', { name: /Teams/ });
    expect(opportunitiesTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'discover-opportunities-tab');

    opportunitiesTab.focus();
    fireEvent.keyDown(opportunitiesTab, { key: 'ArrowRight' });

    expect(await screen.findByText('Public team finder')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Teams/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Teams/ })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'discover-teams-tab');
  });

  it('keeps Back navigation intact when the active tab is selected again', async () => {
    const router = createMemoryRouter([
      { path: '/teams/browse', element: <div>Public directory</div> },
      { path: '/discover', element: <Discover auth={signedOutAuth} /> },
    ], { initialEntries: ['/teams/browse', '/discover'] });
    render(<RouterProvider router={router} />);
    await screen.findByText('Assistant coach wanted');
    const opportunitiesTab = screen.getByRole('tab', { name: 'Opportunities' });
    const teamsTab = screen.getByRole('tab', { name: 'Teams' });

    fireEvent.click(opportunitiesTab);
    fireEvent.keyDown(opportunitiesTab, { key: 'Home' });
    expect(router.state.location.search).toBe('');

    fireEvent.keyDown(opportunitiesTab, { key: 'End' });
    expect(teamsTab).toHaveAttribute('aria-selected', 'true');
    expect(teamsTab).toHaveFocus();
    fireEvent.click(teamsTab);
    fireEvent.keyDown(teamsTab, { key: 'End' });

    await act(() => router.navigate(-1));
    expect(opportunitiesTab).toHaveAttribute('aria-selected', 'true');
    await act(() => router.navigate(-1));
    expect(screen.getByText('Public directory')).toBeInTheDocument();
  });

  it('gives an empty opportunity search direct recovery and posting actions', async () => {
    opportunityMocks.listPublicOpportunities.mockResolvedValue({ items: [], nextCursor: null });
    render(<MemoryRouter initialEntries={['/discover']}><Discover auth={signedInAuth} /></MemoryRouter>);

    expect(await screen.findByText('No active opportunities found')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Post the first opportunity' })).toHaveAttribute('href', '/discover/new');

    fireEvent.change(screen.getByLabelText('Sport'), { target: { value: 'Soccer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(opportunityMocks.listPublicOpportunities).toHaveBeenLastCalledWith({ sport: 'Soccer' }, null));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(opportunityMocks.listPublicOpportunities).toHaveBeenLastCalledWith({}, null));
    expect((screen.getByLabelText('Sport') as HTMLInputElement).value).toBe('');
  });

  it('announces opportunity load errors and retries without showing a false empty state', async () => {
    opportunityMocks.listPublicOpportunities
      .mockRejectedValueOnce(new Error('Discover is temporarily unavailable.'))
      .mockResolvedValueOnce({ items: [listing], nextCursor: null });
    render(<MemoryRouter initialEntries={['/discover']}><Discover auth={signedOutAuth} /></MemoryRouter>);

    const errorState = await screen.findByRole('alert');
    expect(errorState).toHaveTextContent('Discover is temporarily unavailable.');
    expect(screen.queryByText('No active opportunities found')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Assistant coach wanted')).toBeTruthy();
    expect(opportunityMocks.listPublicOpportunities).toHaveBeenCalledTimes(2);
  });

  it('keeps public contact details private and routes anonymous contact through sign-in', async () => {
    render(
      <MemoryRouter initialEntries={['/discover/opportunities/listing-1?contact=1']}>
        <Routes>
          <Route path="/discover/opportunities/:listingId" element={<OpportunityDetail auth={signedOutAuth} />} />
          <Route path="/auth" element={<div>Sign-in route</div>} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByRole('heading', { name: 'Assistant coach wanted' })).toBeTruthy();
    expect(screen.queryByText(/user@example.com/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Private inquiry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to contact' }));
    expect(await screen.findByText('Sign-in route')).toBeTruthy();
  });

  it('creates a private inquiry for signed-in users', async () => {
    opportunityMocks.createOpportunityInquiry.mockResolvedValue({ id: 'inquiry-1' });
    render(
      <MemoryRouter initialEntries={['/discover/opportunities/listing-1']}>
        <Routes>
          <Route path="/discover/opportunities/:listingId" element={<OpportunityDetail auth={signedInAuth} />} />
          <Route path="/messages" element={<div>Private inquiry thread</div>} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByRole('heading', { name: 'Assistant coach wanted' });
    fireEvent.click(screen.getByRole('button', { name: 'Send private inquiry' }));
    const starter = 'What experience or qualifications are you looking for?';
    const submit = screen.getByRole('button', { name: 'Send inquiry' }) as HTMLButtonElement;
    fireEvent.click(screen.getByRole('button', { name: starter }));
    const message = screen.getByRole('textbox', { name: 'Inquiry message' }) as HTMLTextAreaElement;
    expect(message.value).toBe(starter);
    expect(message.disabled).toBe(false);
    expect(message.readOnly).toBe(false);
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(opportunityMocks.createOpportunityInquiry).toHaveBeenCalledWith('listing-1', starter));
    expect(await screen.findByText('Private inquiry thread')).toBeTruthy();
  });

  it('clears the prior opportunity when a new route fails to load', async () => {
    opportunityMocks.getPublicOpportunity.mockImplementation((listingId: string) => listingId === 'listing-1'
      ? Promise.resolve(listing)
      : Promise.reject(new Error('Opportunity not found.')));
    render(
      <MemoryRouter initialEntries={['/discover/opportunities/listing-1']}>
        <Link to="/discover/opportunities/missing-listing">Next opportunity</Link>
        <Routes>
          <Route path="/discover/opportunities/:listingId" element={<OpportunityDetail auth={signedOutAuth} />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Assistant coach wanted' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Next opportunity' }));
    expect(await screen.findByText('Opportunity not found.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Assistant coach wanted' })).toBeNull();
  });
});
