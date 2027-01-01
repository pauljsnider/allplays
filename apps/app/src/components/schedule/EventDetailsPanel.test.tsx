import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ParentScheduleEvent } from '../../lib/scheduleLogic';
import { EventDetailsPanel } from './EventDetailsPanel';

it('shows a practice location without game labels or links to a household', () => {
  const event: ParentScheduleEvent = {
    eventKey: 'practice-1', id: 'practice-1', type: 'practice', date: new Date(),
    teamId: 'team-1', teamName: 'Bears', childId: 'player-1', childName: 'Pat',
    location: "Grandparents’ / use side door", isDbGame: true, isCancelled: false, countsTowardSeasonRecord: false,
    assignments: [], openAssignmentCount: 0
  };
  const { rerender } = render(<EventDetailsPanel event={event} open />);
  expect(screen.getByText("Grandparents’ / use side door")).toBeTruthy();
  expect(screen.getByText('Practice info')).toBeTruthy();
  expect(screen.getByText('Practice details')).toBeTruthy();
  expect(screen.queryByText(/Exhibition|Game-day details|Game info/)).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();

  rerender(<EventDetailsPanel event={{ ...event, type: 'game', location: 'Main Gym' }} open />);
  expect(screen.getByText('Exhibition')).toBeTruthy();
  const query = (name: string, key: string) =>
    new URL((screen.getByRole('link', { name }) as HTMLAnchorElement).href).searchParams.get(key);
  expect(query('Directions', 'query')).toBe('Main Gym');
  expect(query('Forecast', 'q')).toBe('weather in Main Gym');

  for (const location of [
    'Coach Taylor’s house Go Around Back',
    'Parents’ home Through Back Gate',
    'Miller’s House at Riverbend',
    'Taylor’s place next to a red barn',
    'Coach Taylor’s house don’t ring the bell',
    'Parents’ home walk around back',
    'Grandparents’ place where everyone is meeting',
    'Parents’ home once you get there knock',
    'Coach Taylor’s house take the gravel driveway',
    'Parents’ home walk to the back door',
    'Coach Taylor’s house take the gravel driveway all the way to the end',
    'Parents’ home walk to the back door first',
    'Coach Taylor’s house turn into the driveway slowly',
    'Grandparents’ place head towards the side gate without knocking',
    'Grandparents’ place drive up the driveway (slowly)',
    'Coach Taylor’s house walk to the back door closest to the garage',
    'Parents’ home walk about ten feet down the driveway',
    'Taylor’s house walk up the stairs one at a time',
  ]) {
    rerender(<EventDetailsPanel event={{ ...event, location }} open />);
    expect(screen.getByText(location)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  }
  const namedVenue = 'Miller’s #7 North';
  rerender(<EventDetailsPanel event={{ ...event, location: namedVenue }} open />);
  expect(query('Directions', 'query')).toBe(namedVenue);
  expect(screen.queryByRole('link', { name: 'Forecast' })).toBeNull();
  const imported: ParentScheduleEvent = { ...event, id: 'ics-venue', sourceType: 'calendar',
    isDbGame: false, location: 'Étoile, Nord & Co #12 East', locationDetail: 'Field 42' };
  rerender(<EventDetailsPanel event={imported} open={false} />);
  expect(screen.queryByRole('link')).toBeNull();
  rerender(<EventDetailsPanel event={imported} open />);
  expect(query('Directions', 'query')).toBe(imported.location);
  expect(screen.getByText(/Field 42/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Directions' }).getAttribute('rel')).toBe('noreferrer');
  expect(screen.queryByRole('link', { name: 'Forecast' })).toBeNull();
});
