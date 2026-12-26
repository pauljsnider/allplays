import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ParentScheduleEvent } from '../../lib/scheduleLogic';
import { EventDetailsPanel } from './EventDetailsPanel';

it('shows a practice location without game labels or links to a household', () => {
  const event: ParentScheduleEvent = {
    eventKey: 'practice-1', id: 'practice-1', type: 'practice', date: new Date(),
    teamId: 'team-1', teamName: 'Bears', childId: 'player-1', childName: 'Pat',
    location: "Dad's house", isDbGame: true, isCancelled: false, countsTowardSeasonRecord: false,
    assignments: [], openAssignmentCount: 0
  };
  const { rerender } = render(<EventDetailsPanel event={event} open />);
  expect(screen.getByText("Dad's house")).toBeTruthy();
  expect(screen.getByText('Practice info')).toBeTruthy();
  expect(screen.getByText('Practice details')).toBeTruthy();
  expect(screen.queryByText(/Exhibition|Game-day details|Game info/)).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();

  rerender(<EventDetailsPanel event={{ ...event, type: 'game', location: 'Main Gym' }} open />);
  expect(screen.getByText('Exhibition')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Directions' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Forecast' })).toBeTruthy();
});
