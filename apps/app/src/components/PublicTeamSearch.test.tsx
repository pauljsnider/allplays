// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicTeamSearch, formatPublicTeamGroupHeading, formatPublicTeamResultsSummary } from './PublicTeamSearch';

const serviceMocks = vi.hoisted(() => ({
  getCachedPublicTeamsPage: vi.fn(() => null),
  getPublicTeamsPage: vi.fn(),
  hydratePublicTeamRosterCounts: vi.fn()
}));

vi.mock('../lib/publicTeamsService', () => serviceMocks);

const qaTeam = {
  teamId: 'team-qa',
  teamName: 'QA Test 2026-11-23 Coach - Edited',
  role: 'Parent',
  sport: 'Basketball',
  photoUrl: null,
  location: '66210',
  players: [],
  nextEvent: null,
  eventCount: 0,
  upcomingEventCount: 0,
  unreadCount: 0,
  openActions: 0
};

describe('#5418 Discover Teams result headings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceMocks.getPublicTeamsPage.mockResolvedValue({ teams: [qaTeam], nextCursor: null });
    serviceMocks.hydratePublicTeamRosterCounts.mockImplementation(async (teams: unknown[]) => teams);
  });

  afterEach(() => cleanup());

  it('does not label a team-name search as a ZIP search', async () => {
    render(
      <MemoryRouter>
        <PublicTeamSearch showRosterCounts={false} />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByPlaceholderText('Search by team, city, state, or zip'), { target: { value: 'QA Test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search public teams' }));

    expect(await screen.findByText('1 team matching "QA Test"')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Teams based in ZIP 66210' })).toBeInTheDocument();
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
});
