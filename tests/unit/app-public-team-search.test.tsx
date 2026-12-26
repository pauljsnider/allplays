// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { act, render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import {
    PublicTeamSearch,
    formatPublicTeamGroupHeading,
    formatPublicTeamResultsSummary,
} from '../../apps/app/src/components/PublicTeamSearch';
import { getCachedPublicTeamsPage, getPublicTeamsPage, hydratePublicTeamRosterCounts } from '../../apps/app/src/lib/publicTeamsService';
import { ParentHomeTeam } from '../../apps/app/src/lib/homeLogic';

vi.mock('../../apps/app/src/lib/publicTeamsService', () => ({
    getCachedPublicTeamsPage: vi.fn() as MockInstance<(args?: { searchText?: string; cursor?: unknown | null; pageSize?: number; includeRosterCounts?: boolean; viewerUserId?: string | null }) => { teams: ParentHomeTeam[]; nextCursor: unknown | null } | null>,
    getPublicTeamsPage: vi.fn() as MockInstance<(args?: { searchText?: string; cursor?: unknown | null; pageSize?: number; includeRosterCounts?: boolean; viewerUserId?: string | null; staleWhileRevalidate?: boolean; onBackgroundRefresh?: (page: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void }) => Promise<{ teams: ParentHomeTeam[]; nextCursor: unknown | null }>>,
    hydratePublicTeamRosterCounts: vi.fn() as MockInstance<(teams: ParentHomeTeam[], options?: { signal?: AbortSignal }) => Promise<ParentHomeTeam[]>>,
}));

const mockTeams: ParentHomeTeam[] = [
    {
        teamId: 'team-atl-1',
        teamName: 'Atlanta United',
        photoUrl: '',
        role: 'Fan',
        sport: 'Soccer',
        location: 'Atlanta, GA',
        players: [],
        eventCount: 0,
        unreadCount: 0,
        openActions: 0,
        nextEvent: null,
        appAccess: true,
        webAccess: true,
        isPublic: true,
    },
    {
        teamId: 'team-nyc-1',
        teamName: 'New York Knicks',
        photoUrl: '',
        role: 'Fan',
        sport: 'Basketball',
        location: 'New York, NY',
        players: [],
        eventCount: 0,
        unreadCount: 0,
        openActions: 0,
        nextEvent: null,
        appAccess: false,
        webAccess: true,
        isPublic: true,
    },
];

function LocationProbe() {
    const location = useLocation();
    return <div data-testid="location-probe">{location.pathname}</div>;
}

function renderSearch(props: ComponentProps<typeof PublicTeamSearch> = {}, initialEntry = '/teams') {
    return render(
        <MemoryRouter initialEntries={[initialEntry]}>
            <PublicTeamSearch {...props} />
            <LocationProbe />
        </MemoryRouter>
    );
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((promiseResolve) => {
        resolve = promiseResolve;
    });
    return { promise, resolve };
}

describe('PublicTeamSearch', () => {
    afterEach(() => {
        cleanup();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        (getCachedPublicTeamsPage as import('vitest').Mock).mockReturnValue(null);
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValue({ teams: mockTeams, nextCursor: null });
        (hydratePublicTeamRosterCounts as import('vitest').Mock).mockImplementation(async (teams: ParentHomeTeam[]) => teams);
    });

    it('renders an empty search-first state without loading teams on mount', () => {
        renderSearch();

        expect(screen.getByPlaceholderText('Search by team, city, state, or zip')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Search public teams' })).toBeTruthy();
        expect(screen.getByRole('button', { name: /Browse all public teams/i })).toBeTruthy();
        expect(screen.getByText('Search for public teams near you')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Clear public team search' })).toBeNull();
        expect(screen.queryByText('Atlanta United')).toBeNull();
        expect(getPublicTeamsPage).not.toHaveBeenCalled();
    });

    it('uses a smaller page and skips roster-count fan-out for embedded discovery', async () => {
        renderSearch({ pageSize: 12, showRosterCounts: false });

        expect(getPublicTeamsPage).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenCalledWith(expect.objectContaining({
            searchText: undefined,
            cursor: null,
            includeRosterCounts: false,
            pageSize: 12,
            staleWhileRevalidate: true
        })));
        expect(await screen.findByText('Atlanta United')).toBeTruthy();
        expect(hydratePublicTeamRosterCounts).not.toHaveBeenCalled();
        expect(screen.queryByText(/^(Loading roster count|Roster count unavailable|\d+ players?)$/i)).toBeNull();
    });

    it('keeps the public browse route decoupled from the private Teams page module', () => {
        const source = readFileSync(resolve(import.meta.dirname, '../../apps/app/src/components/PublicTeamSearch.tsx'), 'utf8');

        expect(source).not.toContain('../pages/Teams');
        expect(source).toContain('./TeamSummaryPrimitives');
    });

    it('does not browse all teams when the search button is clicked with an empty or whitespace-only query', async () => {
        renderSearch();

        const searchButton = screen.getByRole('button', { name: 'Search public teams' });
        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;

        fireEvent.click(searchButton);
        fireEvent.change(searchInput, { target: { value: '   ' } });
        fireEvent.click(searchButton);

        await waitFor(() => expect(getPublicTeamsPage).not.toHaveBeenCalled());
        expect(screen.getByText('Search for public teams near you')).toBeTruthy();
        expect(screen.queryByText('Atlanta United')).toBeNull();
    });

    it('does not label a team-name search as a ZIP search (#5418)', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({
            teams: [{ ...mockTeams[0], teamName: 'QA Test Team', location: '66210' }],
            nextCursor: null,
        });
        renderSearch({ showRosterCounts: false });

        fireEvent.change(screen.getByPlaceholderText('Search by team, city, state, or zip'), { target: { value: 'QA Test' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        expect(await screen.findByText('1 team matching "QA Test"')).toBeTruthy();
        expect(screen.getByRole('heading', { name: 'Teams based in ZIP 66210' })).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'ZIP: 66210' })).toBeNull();
    });

    it('formats group headings as where the team is based', () => {
        expect(formatPublicTeamGroupHeading('66210')).toBe('Teams based in ZIP 66210');
        expect(formatPublicTeamGroupHeading('chicago')).toBe('Teams based in Chicago, IL');
        expect(formatPublicTeamGroupHeading('')).toBe('Location not listed');
        expect(formatPublicTeamGroupHeading(null)).toBe('Location not listed');
    });

    it('summarizes results by the search text, or as a browse when there is none', () => {
        expect(formatPublicTeamResultsSummary(1, 'QA Test')).toBe('1 team matching "QA Test"');
        expect(formatPublicTeamResultsSummary(3, '  ')).toBe('3 public teams');
        expect(formatPublicTeamResultsSummary(2, null)).toBe('2 public teams');
    });

    it('filters teams by search text when search is submitted', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({ teams: [mockTeams[0]], nextCursor: null });
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenCalledWith(expect.objectContaining({ searchText: 'atlanta', cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));
        expect(screen.getByText('Atlanta United')).toBeTruthy();
        expect(screen.queryByText('New York Knicks')).toBeNull();
        expect(screen.getByRole('button', { name: 'Clear public team search' })).toBeTruthy();
    });

    it('shows the submitted query in the loading copy before filtered results resolve', async () => {
        let resolveSearch: ((value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void) | null = null;
        (getPublicTeamsPage as import('vitest').Mock).mockImplementationOnce(() => new Promise((resolve) => {
            resolveSearch = resolve;
        }));
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        expect(screen.getByText('Loading public teams')).toBeTruthy();
        expect(screen.getByText('Searching public teams for "atlanta".')).toBeTruthy();
        expect(screen.queryByText('Browsing teams across all regions.')).toBeNull();

        if (!resolveSearch) {
            throw new Error('Expected public team search request to be captured before resolving it.');
        }

        (resolveSearch as (value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void)({ teams: [mockTeams[0]], nextCursor: null });
        await waitFor(() => expect(screen.getByText('Atlanta United')).toBeTruthy());
    });

    it('suppresses duplicate same-query submissions while the search is loading', async () => {
        let resolveSearch: ((value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void) | null = null;
        (getPublicTeamsPage as import('vitest').Mock).mockImplementationOnce(() => new Promise((resolve) => {
            resolveSearch = resolve;
        }));
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        const searchButton = screen.getByRole('button', { name: 'Search public teams' });
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(searchButton);
        fireEvent.click(searchButton);
        fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter', charCode: 13 });

        expect(getPublicTeamsPage).toHaveBeenCalledTimes(1);
        expect((searchButton as HTMLButtonElement).disabled).toBe(true);

        if (!resolveSearch) {
            throw new Error('Expected public team search request to be captured before resolving it.');
        }

        (resolveSearch as (value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void)({ teams: [mockTeams[0]], nextCursor: null });
        await waitFor(() => expect(screen.getByText('Atlanta United')).toBeTruthy());
    });

    it('loads all public teams only when browse all is used and can load the next page', async () => {
        (getPublicTeamsPage as import('vitest').Mock)
            .mockResolvedValueOnce({ teams: [mockTeams[0]], nextCursor: 'cursor-2' })
            .mockResolvedValueOnce({ teams: [mockTeams[1]], nextCursor: null });
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter', charCode: 13 });
        fireEvent.change(searchInput, { target: { value: '   ' } });
        fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter', charCode: 13 });
        expect(getPublicTeamsPage).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenCalledWith(expect.objectContaining({ searchText: undefined, cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));
        expect(screen.getByText('Atlanta United')).toBeTruthy();
        expect(screen.queryByText('New York Knicks')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Load more teams/i }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenLastCalledWith({ searchText: undefined, cursor: 'cursor-2', includeRosterCounts: false }));
        expect(screen.getByText('New York Knicks')).toBeTruthy();
    });

    it('paginates searched public teams with the active query and preserves grouped results', async () => {
        const atlantaSearchResult = {
            ...mockTeams[0],
            teamId: 'team-atl-search-1',
            teamName: 'Atlanta Fire',
        };
        const atlantaSecondPageResult = {
            ...mockTeams[0],
            teamId: 'team-atl-search-2',
            teamName: 'Atlanta United 2',
        };
        const kansasSearchResult = {
            ...mockTeams[1],
            teamId: 'team-kc-search-1',
            teamName: 'Kansas City Current',
            location: 'Kansas City, MO',
        };

        (getPublicTeamsPage as import('vitest').Mock)
            .mockResolvedValueOnce({ teams: [atlantaSearchResult], nextCursor: 'search-cursor-2' })
            .mockResolvedValueOnce({ teams: [atlantaSecondPageResult, kansasSearchResult], nextCursor: null });

        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenCalledWith(expect.objectContaining({ searchText: 'atlanta', cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));
        expect(screen.getByText('Atlanta Fire')).toBeTruthy();
        expect(screen.getByRole('button', { name: /Load more teams/i })).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /Load more teams/i }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenLastCalledWith({ searchText: 'atlanta', cursor: 'search-cursor-2', includeRosterCounts: false }));
        expect(searchInput.value).toBe('atlanta');
        expect(screen.getByText('Atlanta Fire')).toBeTruthy();
        expect(screen.getByText('Atlanta United 2')).toBeTruthy();
        expect(screen.getByText('Kansas City Current')).toBeTruthy();
        expect(screen.getAllByRole('heading', { level: 3 }).length).toBe(2);
        expect(screen.queryByRole('button', { name: /Load more teams/i })).toBeNull();
    });

    it('keeps an empty partial search pageable through retry and repeated empty pages', async () => {
        let failAppend!: (error: Error) => void;
        const failedAppend = new Promise<Awaited<ReturnType<typeof getPublicTeamsPage>>>((_resolve, reject) => { failAppend = reject; });
        vi.mocked(getPublicTeamsPage)
            .mockResolvedValueOnce({ teams: [], nextCursor: 'partial-1' })
            .mockReturnValueOnce(failedAppend)
            .mockResolvedValueOnce({ teams: [], nextCursor: 'partial-2' })
            .mockResolvedValueOnce({ teams: [], nextCursor: null });
        renderSearch({ pageSize: 12, showRosterCounts: false });
        const input = screen.getByPlaceholderText('Search by team, city, state, or zip');
        fireEvent.change(input, { target: { value: 'Harbor' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        const more = await screen.findByRole('button', { name: 'Load more teams' });
        expect(screen.getByRole('status').textContent).toContain('No matches on this page');
        expect(screen.queryByText(/No public teams found/)).toBeNull();

        fireEvent.change(input, { target: { value: 'Unsubmitted' } });
        fireEvent.click(more);
        fireEvent.click(more);
        expect((more as HTMLButtonElement).disabled).toBe(true);
        expect(getPublicTeamsPage).toHaveBeenCalledTimes(2);
        failAppend(new Error('Offline'));

        await screen.findByText('Could not load more teams. Try again.');
        expect((more as HTMLButtonElement).disabled).toBe(false);
        fireEvent.click(more);
        await screen.findByText('No matches on this page. Keep looking.');
        expect(getPublicTeamsPage).toHaveBeenLastCalledWith(expect.objectContaining({ searchText: 'Harbor', cursor: 'partial-1' }));

        fireEvent.click(more);
        await screen.findByText(/No public teams found for "Harbor"/);
        expect(getPublicTeamsPage).toHaveBeenLastCalledWith(expect.objectContaining({ searchText: 'Harbor', cursor: 'partial-2' }));
        expect(screen.queryByRole('button', { name: 'Load more teams' })).toBeNull();
    });

    it('clears a filtered search back to the empty state without browsing all', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({ teams: [mockTeams[0]], nextCursor: null });
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenCalledTimes(1));
        expect(screen.getByText('Atlanta United')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Clear public team search' }));

        expect(searchInput.value).toBe('');
        expect(screen.getByText('Search for public teams near you')).toBeTruthy();
        expect(screen.queryByText('Atlanta United')).toBeNull();
        expect(getPublicTeamsPage).toHaveBeenCalledTimes(1);
    });

    it('displays an error message if fetching teams fails', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockRejectedValueOnce(new Error('Network error'));
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('Network error')).toBeTruthy());
        expect(screen.queryByText('Atlanta United')).toBeNull();
    });

    it('displays no teams found message when no results are returned', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({ teams: [], nextCursor: null });
        renderSearch();

        fireEvent.change(screen.getByPlaceholderText('Search by team, city, state, or zip'), { target: { value: 'boston' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        await waitFor(() => {
            const message = screen.getByText(/No public teams found/i);
            expect(message.textContent).toContain('for "boston"');
        });
        expect(screen.getByRole('button', { name: /Browse all public teams/i })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Clear search' })).toBeTruthy();
        expect(screen.queryByText('Atlanta United')).toBeNull();
    });

    it('recovers from an empty filtered search by browsing all public teams', async () => {
        (getPublicTeamsPage as import('vitest').Mock)
            .mockResolvedValueOnce({ teams: [], nextCursor: null })
            .mockResolvedValueOnce({ teams: mockTeams, nextCursor: null });
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'not-a-team' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        await waitFor(() => expect(screen.getByText(/No public teams found/i)).toBeTruthy());
        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ searchText: undefined, cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));
        expect(screen.getByText('Atlanta United')).toBeTruthy();
        expect(screen.getByText('New York Knicks')).toBeTruthy();
        expect(screen.queryByText(/No public teams found/i)).toBeNull();
    });

    it('groups teams into separate location sections after browsing all', async () => {
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('Atlanta United')).toBeTruthy());
        expect(screen.getByText('New York Knicks')).toBeTruthy();
        expect(screen.getAllByRole('heading', { level: 3 }).length).toBe(2);
    });

    it('renders public team cards and links before roster-count hydration resolves', async () => {
        const rosterHydration = deferred<ParentHomeTeam[]>();
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({
            teams: [{ ...mockTeams[0], publicRosterCount: null }],
            nextCursor: null
        });
        (hydratePublicTeamRosterCounts as import('vitest').Mock).mockReturnValueOnce(rosterHydration.promise);
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        const teamLink = await screen.findByRole('link', { name: 'View Atlanta United public team' });
        const teamCard = teamLink.closest('article');
        expect(teamCard).toBeTruthy();
        expect(within(teamCard as HTMLElement).getByText('Loading roster count')).toBeTruthy();
        expect(within(teamCard as HTMLElement).queryByText('Roster count unavailable')).toBeNull();
        expect(getPublicTeamsPage).toHaveBeenCalledWith(expect.objectContaining({
            searchText: undefined,
            cursor: null,
            includeRosterCounts: false,
            staleWhileRevalidate: true
        }));

        rosterHydration.resolve([{
            ...mockTeams[0],
            publicRosterCount: 12,
            publicRosterCountCapped: false
        }]);

        await waitFor(() => expect(within(teamCard as HTMLElement).getByText('12 players')).toBeTruthy());
        expect(within(teamCard as HTMLElement).queryByText('Loading roster count')).toBeNull();
    });

    it('ignores late roster-count hydration from a superseded search', async () => {
        const staleHydration = deferred<ParentHomeTeam[]>();
        let staleSignal: AbortSignal | undefined;
        let currentSignal: AbortSignal | undefined;
        const sharedTeamId = 'team-shared-result';
        const atlantaResult = { ...mockTeams[0], teamId: sharedTeamId, publicRosterCount: null };
        const newYorkResult = {
            ...mockTeams[1],
            teamId: sharedTeamId,
            publicRosterCount: null
        };
        (getPublicTeamsPage as import('vitest').Mock)
            .mockResolvedValueOnce({ teams: [atlantaResult], nextCursor: null })
            .mockResolvedValueOnce({ teams: [newYorkResult], nextCursor: null });
        (hydratePublicTeamRosterCounts as import('vitest').Mock)
            .mockImplementationOnce((_teams: ParentHomeTeam[], options?: { signal?: AbortSignal }) => {
                staleSignal = options?.signal;
                return staleHydration.promise;
            })
            .mockImplementationOnce((_teams: ParentHomeTeam[], options?: { signal?: AbortSignal }) => {
                currentSignal = options?.signal;
                return Promise.resolve([{
                    ...newYorkResult,
                    publicRosterCount: 5,
                    publicRosterCountCapped: false
                }]);
            });
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip');
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));
        await screen.findByText('Atlanta United');

        fireEvent.change(searchInput, { target: { value: 'new york' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        const currentTeam = await screen.findByText('New York Knicks');
        const currentCard = currentTeam.closest('article');
        expect(currentCard).toBeTruthy();
        expect(staleSignal?.aborted).toBe(true);
        expect(currentSignal?.aborted).toBe(false);
        expect(currentSignal).not.toBe(staleSignal);
        await waitFor(() => expect(within(currentCard as HTMLElement).getByText('5 players')).toBeTruthy());

        staleHydration.resolve([{
            ...atlantaResult,
            publicRosterCount: 99,
            publicRosterCountCapped: false
        }]);

        await waitFor(() => expect(within(currentCard as HTMLElement).queryByText('99 players')).toBeNull());
        expect(within(currentCard as HTMLElement).getByText('5 players')).toBeTruthy();
    });

    it('aborts roster-count hydration when results are cleared or unmounted', async () => {
        const signals: AbortSignal[] = [];
        (hydratePublicTeamRosterCounts as import('vitest').Mock).mockImplementation((_teams: ParentHomeTeam[], options?: { signal?: AbortSignal }) => {
            if (options?.signal) signals.push(options.signal);
            return new Promise(() => {});
        });
        const firstRender = renderSearch();

        fireEvent.change(screen.getByPlaceholderText('Search by team, city, state, or zip'), { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));
        await screen.findByText('Atlanta United');
        expect(signals[0]?.aborted).toBe(false);

        fireEvent.click(screen.getByRole('button', { name: 'Clear public team search' }));
        expect(signals[0]?.aborted).toBe(true);

        firstRender.unmount();
        const secondRender = renderSearch();
        fireEvent.change(screen.getByPlaceholderText('Search by team, city, state, or zip'), { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));
        await screen.findByText('Atlanta United');
        expect(signals[1]?.aborted).toBe(false);

        secondRender.unmount();
        expect(signals[1]?.aborted).toBe(true);
    });

    it('appends the next page before its independent roster hydration completes', async () => {
        const firstHydration = deferred<ParentHomeTeam[]>();
        const secondHydration = deferred<ParentHomeTeam[]>();
        const hydrationSignals: AbortSignal[] = [];
        (getPublicTeamsPage as import('vitest').Mock)
            .mockResolvedValueOnce({ teams: [{ ...mockTeams[0], publicRosterCount: null }], nextCursor: 'cursor-2' })
            .mockResolvedValueOnce({ teams: [{ ...mockTeams[1], publicRosterCount: null }], nextCursor: null });
        (hydratePublicTeamRosterCounts as import('vitest').Mock)
            .mockImplementationOnce((_teams: ParentHomeTeam[], options?: { signal?: AbortSignal }) => {
                if (options?.signal) hydrationSignals.push(options.signal);
                return firstHydration.promise;
            })
            .mockImplementationOnce((_teams: ParentHomeTeam[], options?: { signal?: AbortSignal }) => {
                if (options?.signal) hydrationSignals.push(options.signal);
                return secondHydration.promise;
            });
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));
        const firstTeam = await screen.findByText('Atlanta United');
        fireEvent.click(screen.getByRole('button', { name: /Load more teams/i }));

        const secondTeam = await screen.findByText('New York Knicks');
        const firstCard = firstTeam.closest('article');
        const secondCard = secondTeam.closest('article');
        expect(firstCard).toBeTruthy();
        expect(secondCard).toBeTruthy();
        expect(hydrationSignals).toHaveLength(2);
        expect(hydrationSignals[1]).toBe(hydrationSignals[0]);
        expect(hydrationSignals[0].aborted).toBe(false);
        expect(within(firstCard as HTMLElement).getByText('Loading roster count')).toBeTruthy();
        expect(within(secondCard as HTMLElement).getByText('Loading roster count')).toBeTruthy();

        secondHydration.resolve([{
            ...mockTeams[1],
            publicRosterCount: 4,
            publicRosterCountCapped: false
        }]);
        await waitFor(() => expect(within(secondCard as HTMLElement).getByText('4 players')).toBeTruthy());
        expect(within(firstCard as HTMLElement).getByText('Loading roster count')).toBeTruthy();

        firstHydration.resolve([{
            ...mockTeams[0],
            publicRosterCount: 2,
            publicRosterCountCapped: false
        }]);
        await waitFor(() => expect(within(firstCard as HTMLElement).getByText('2 players')).toBeTruthy());
    });

    it('shows the roster-backed count without treating the empty linked-player array as zero', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({
            teams: [{
                ...mockTeams[0],
                teamId: 'team-roster-1',
                teamName: 'AI Score Reader',
                publicRosterCount: 10,
                publicRosterCountCapped: false,
                players: [],
            }],
            nextCursor: null
        });
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('AI Score Reader')).toBeTruthy());
        const teamCard = screen.getByText('AI Score Reader').closest('article');
        expect(teamCard).toBeTruthy();
        expect(within(teamCard as HTMLElement).getByText('10 players')).toBeTruthy();
        expect(within(teamCard as HTMLElement).queryByText('0 players')).toBeNull();
    });

    it('does not claim a team has zero players when its public roster count is unavailable', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({
            teams: [{
                ...mockTeams[0],
                teamId: 'team-count-unavailable',
                publicRosterCount: null,
                players: [],
            }],
            nextCursor: null
        });
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('Atlanta United')).toBeTruthy());
        const teamCard = screen.getByText('Atlanta United').closest('article');
        expect(teamCard).toBeTruthy();
        expect(within(teamCard as HTMLElement).getByText('Roster count unavailable')).toBeTruthy();
        expect(within(teamCard as HTMLElement).queryByText('0 players')).toBeNull();
    });

    it('routes app-access teams to the public-safe profile', async () => {
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('Atlanta United')).toBeTruthy());
        const atlantaCard = screen.getByText('Atlanta United').closest('article');
        expect(atlantaCard).toBeTruthy();

        const teamLink = within(atlantaCard as HTMLElement).getByRole('link', { name: 'View Atlanta United public team' });
        expect(teamLink.getAttribute('href')).toBe('/teams/team-atl-1/public');
        expect(teamLink.className).toContain('!min-h-11');
        expect(within(atlantaCard as HTMLElement).queryByRole('button', { name: 'View public team' })).toBeNull();
        fireEvent.click(teamLink);

        expect(screen.getByTestId('location-probe').textContent).toBe('/teams/team-atl-1/public');
    });

    it('routes legacy web-access teams to the public-safe profile', async () => {
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('New York Knicks')).toBeTruthy());
        const newYorkCard = screen.getByText('New York Knicks').closest('article');
        expect(newYorkCard).toBeTruthy();

        fireEvent.click(within(newYorkCard as HTMLElement).getByRole('link', { name: 'View New York Knicks public team' }));

        expect(screen.getByTestId('location-probe').textContent).toBe('/teams/team-nyc-1/public');
    });

    it('routes discovered teams to the public-safe profile regardless of legacy access flags', async () => {
        (getPublicTeamsPage as import('vitest').Mock).mockResolvedValueOnce({
            teams: [
                {
                    ...mockTeams[0],
                    teamId: 'team-private-1',
                    teamName: 'Hidden Club',
                    appAccess: false,
                    webAccess: false,
                },
            ],
            nextCursor: null
        });
        renderSearch();

        fireEvent.click(screen.getByRole('button', { name: /Browse all public teams/i }));

        await waitFor(() => expect(screen.getByText('Hidden Club')).toBeTruthy());
        const hiddenCard = screen.getByText('Hidden Club').closest('article');
        expect(hiddenCard).toBeTruthy();
        fireEvent.click(within(hiddenCard as HTMLElement).getByRole('link', { name: 'View Hidden Club public team' }));
        expect(screen.getByTestId('location-probe').textContent).toBe('/teams/team-private-1/public');
    });

    it('preserves a typed search when the initial auto-browse request resolves later', async () => {
        const atlantaSearchResult = {
            ...mockTeams[0],
            teamId: 'team-atl-search-1',
            teamName: 'Atlanta Fire',
        };

        let resolveBrowseAll: ((value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void) | null = null;
        let resolveSearch: ((value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void) | null = null;
        (getPublicTeamsPage as import('vitest').Mock).mockImplementation(({ searchText }: { searchText?: string; cursor?: unknown | null; pageSize?: number } = {}) => {
            if (searchText === 'atlanta') {
                return new Promise((resolve) => {
                    resolveSearch = resolve;
                });
            }
            return new Promise((resolve) => {
                resolveBrowseAll = resolve;
            });
        });

        renderSearch({ autoBrowseOnMount: true }, '/teams/browse');

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenNthCalledWith(1, expect.objectContaining({ searchText: undefined, cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));

        expect(screen.getByRole('button', { name: 'Search public teams' })).toBeTruthy();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ searchText: 'atlanta', cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));
        expect(screen.getByText('Searching public teams for "atlanta".')).toBeTruthy();
        expect(screen.queryByText('Browsing teams across all regions.')).toBeNull();

        if (!resolveSearch || !resolveBrowseAll) {
            throw new Error('Expected both public team requests to be captured before resolving them.');
        }

        (resolveSearch as (value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void)({ teams: [atlantaSearchResult], nextCursor: 'search-cursor-2' });
        await waitFor(() => expect(screen.getByText('Atlanta Fire')).toBeTruthy());
        expect(screen.getByRole('button', { name: /Load more teams/i })).toBeTruthy();

        (resolveBrowseAll as (value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void)({ teams: [], nextCursor: null });
        await waitFor(() => expect(screen.getByText('Atlanta Fire')).toBeTruthy());
        expect(searchInput.value).toBe('atlanta');
    });

    it('clears pending filtered search state and ignores the stale response', async () => {
        let resolveSearch: ((value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void) | null = null;
        (getPublicTeamsPage as import('vitest').Mock).mockImplementationOnce(() => new Promise((resolve) => {
            resolveSearch = resolve;
        }));
        renderSearch();

        const searchInput = screen.getByPlaceholderText('Search by team, city, state, or zip') as HTMLInputElement;
        fireEvent.change(searchInput, { target: { value: 'atlanta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));
        expect(screen.getByText('Searching public teams for "atlanta".')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Clear public team search' }));

        expect(searchInput.value).toBe('');
        expect(screen.getByText('Search for public teams near you')).toBeTruthy();
        expect(screen.queryByText('Searching public teams for "atlanta".')).toBeNull();

        if (!resolveSearch) {
            throw new Error('Expected public team search request to be captured before resolving it.');
        }

        (resolveSearch as (value: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void)({ teams: [mockTeams[0]], nextCursor: null });
        await waitFor(() => expect(screen.queryByText('Atlanta United')).toBeNull());
        expect(screen.getByText('Search for public teams near you')).toBeTruthy();
    });

    it('can auto-browse on mount for the dedicated discovery route', async () => {
        renderSearch({ autoBrowseOnMount: true }, '/teams/browse');

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenCalledWith(expect.objectContaining({ searchText: undefined, cursor: null, includeRosterCounts: false, staleWhileRevalidate: true })));
        expect(screen.getByText('Atlanta United')).toBeTruthy();
    });

    it('renders cached cards immediately on mount and applies background revalidation without clobbering newer searches or clear', async () => {
        const cachedBrowsePage = { teams: [mockTeams[0]], nextCursor: 'cursor-1' };
        let capturedBackgroundRefresh: ((page: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void) | undefined;
        (getCachedPublicTeamsPage as import('vitest').Mock).mockImplementation((opts?: { searchText?: string }) => (
            !opts?.searchText ? cachedBrowsePage : null
        ));
        (getPublicTeamsPage as import('vitest').Mock).mockImplementation((opts?: { searchText?: string; onBackgroundRefresh?: (page: { teams: ParentHomeTeam[]; nextCursor: unknown | null }) => void }) => {
            if (!opts?.searchText) {
                capturedBackgroundRefresh = opts?.onBackgroundRefresh;
                return Promise.resolve(cachedBrowsePage);
            }
            return Promise.resolve({ teams: [mockTeams[1]], nextCursor: null });
        });

        renderSearch({ autoBrowseOnMount: true }, '/teams/browse');

        // Cached card is immediately visible without a loading wait.
        expect(screen.getByText('Atlanta United')).toBeTruthy();
        expect(screen.queryByText('Loading public teams')).toBeNull();
        await waitFor(() => expect(capturedBackgroundRefresh).toBeTypeOf('function'));

        // Background revalidation updates cards while still on the same browse view.
        const refreshedTeam: ParentHomeTeam = {
            ...mockTeams[0],
            teamId: 'team-atl-updated',
            teamName: 'Atlanta United Refreshed'
        };
        capturedBackgroundRefresh?.({ teams: [refreshedTeam], nextCursor: null });
        expect(await screen.findByText('Atlanta United Refreshed')).toBeTruthy();

        // Start a newer search, then fire a late background refresh from the earlier browse request: it must be ignored.
        fireEvent.change(screen.getByPlaceholderText('Search by team, city, state, or zip'), { target: { value: 'new york' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));
        expect(await screen.findByText('New York Knicks')).toBeTruthy();

        capturedBackgroundRefresh?.({ teams: [mockTeams[0]], nextCursor: null });
        await waitFor(() => expect(screen.getByText('New York Knicks')).toBeTruthy());
        expect(screen.queryByText('Atlanta United')).toBeNull();

        // Clearing search must also ignore any subsequent late background refresh.
        fireEvent.click(screen.getByRole('button', { name: 'Clear public team search' }));
        expect(screen.getByText('Search for public teams near you')).toBeTruthy();
        capturedBackgroundRefresh?.({ teams: [mockTeams[0]], nextCursor: null });
        expect(screen.queryByText('Atlanta United')).toBeNull();
    });

    it('ignores the cached-page refresh after appending and keeps cards on an empty final page', async () => {
        const cached = { teams: [mockTeams[0]], nextCursor: 'cached-next' };
        const append = deferred<Awaited<ReturnType<typeof getPublicTeamsPage>>>();
        vi.mocked(getCachedPublicTeamsPage).mockReturnValue(cached);
        vi.mocked(getPublicTeamsPage).mockResolvedValueOnce(cached).mockReturnValueOnce(append.promise);
        renderSearch({ autoBrowseOnMount: true, showRosterCounts: false });

        const refresh = vi.mocked(getPublicTeamsPage).mock.calls[0][0]?.onBackgroundRefresh;
        expect(refresh).toBeTypeOf('function');
        fireEvent.click(screen.getByRole('button', { name: 'Load more teams' }));
        act(() => refresh?.({ teams: [mockTeams[1]], nextCursor: 'stale-next' }));
        expect(screen.queryByText('New York Knicks')).toBeNull();
        await act(async () => append.resolve({ teams: [], nextCursor: null }));
        expect(screen.getByText('Atlanta United')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Load more teams' })).toBeNull();
    });

    it('re-fetches with the updated viewerUserId when the signed-in account changes', async () => {
        (getPublicTeamsPage as import('vitest').Mock)
            .mockResolvedValueOnce({ teams: [mockTeams[0]], nextCursor: null })
            .mockResolvedValueOnce({ teams: [mockTeams[1]], nextCursor: null });

        const { rerender } = render(
            <MemoryRouter initialEntries={['/teams/browse']}>
                <PublicTeamSearch autoBrowseOnMount viewerUserId="user-1" />
                <LocationProbe />
            </MemoryRouter>
        );

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenNthCalledWith(1, expect.objectContaining({
            viewerUserId: 'user-1',
            staleWhileRevalidate: true
        })));
        expect(await screen.findByText('Atlanta United')).toBeTruthy();

        rerender(
            <MemoryRouter initialEntries={['/teams/browse']}>
                <PublicTeamSearch autoBrowseOnMount viewerUserId="user-2" />
                <LocationProbe />
            </MemoryRouter>
        );

        await waitFor(() => expect(getPublicTeamsPage).toHaveBeenNthCalledWith(2, expect.objectContaining({
            viewerUserId: 'user-2',
            staleWhileRevalidate: true
        })));
        expect(await screen.findByText('New York Knicks')).toBeTruthy();
        expect(screen.queryByText('Atlanta United')).toBeNull();
    });
});
