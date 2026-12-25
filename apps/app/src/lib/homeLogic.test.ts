import { describe, expect, it } from 'vitest';
import { buildParentHomeModel, isUpcomingHomeEvent } from './homeLogic';
import type { ParentScheduleEvent } from './scheduleLogic';

function buildEvent(overrides: Partial<ParentScheduleEvent> = {}): ParentScheduleEvent {
  return {
    eventKey: 'team-1::event-1::player-1::2026-11-23T18:00:00.000Z::practice',
    id: 'event-1',
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'practice',
    date: new Date('2026-11-23T18:00:00.000Z'),
    endDate: new Date('2026-11-23T19:00:00.000Z'),
    location: 'Main Gym',
    childId: 'player-1',
    childName: 'Pat',
    isDbGame: true,
    isCancelled: false,
    assignments: [],
    openAssignmentCount: 0,
    ...overrides
  };
}

describe('isUpcomingHomeEvent', () => {
  it('does not treat an event that ended hours ago as upcoming (issue #5310)', () => {
    // Repro: 6:00 PM practice, checked at 10:38 PM the same day.
    const now = new Date('2026-11-23T22:38:00.000Z');
    expect(isUpcomingHomeEvent(buildEvent(), now)).toBe(false);
  });

  it('still counts an in-progress event as upcoming', () => {
    const now = new Date('2026-11-23T18:30:00.000Z');
    expect(isUpcomingHomeEvent(buildEvent(), now)).toBe(true);
  });

  it('keeps an event upcoming inside the grace window after it ends', () => {
    const now = new Date('2026-11-23T20:30:00.000Z');
    expect(isUpcomingHomeEvent(buildEvent(), now)).toBe(true);
  });

  it('counts a future event as upcoming', () => {
    const now = new Date('2026-11-23T12:00:00.000Z');
    expect(isUpcomingHomeEvent(buildEvent(), now)).toBe(true);
  });

  it('never counts a cancelled event as upcoming', () => {
    const now = new Date('2026-11-23T12:00:00.000Z');
    expect(isUpcomingHomeEvent(buildEvent({ isCancelled: true }), now)).toBe(false);
  });

  it('falls back to the grace window after start when there is no end time', () => {
    const noEnd = buildEvent({ endDate: null });
    expect(isUpcomingHomeEvent(noEnd, new Date('2026-11-23T19:30:00.000Z'))).toBe(true);
    expect(isUpcomingHomeEvent(noEnd, new Date('2026-11-23T22:38:00.000Z'))).toBe(false);
  });
});

function buildFutureGame(index: number): ParentScheduleEvent {
  const date = new Date(`2100-06-0${index}T18:00:00.000Z`);
  return buildEvent({
    eventKey: `team-1::event-${index}::player-1::${date.toISOString()}::game`,
    id: `event-${index}`,
    type: 'game',
    date,
    endDate: null
  });
}

describe('buildParentHomeModel upcoming event count', () => {
  it('reports the total upcoming count beyond the 5-event display list (issue #5328)', () => {
    const model = buildParentHomeModel({
      children: [{ teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat' }],
      events: [1, 2, 3, 4, 5, 6].map(buildFutureGame),
      inboxTeams: [],
      fees: []
    });

    expect(model.upcomingEvents).toHaveLength(5);
    expect(model.upcomingEventCount).toBe(6);
  });

  it('matches the list length when no upcoming events are hidden', () => {
    const model = buildParentHomeModel({
      children: [{ teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat' }],
      events: [1, 2, 3].map(buildFutureGame),
      inboxTeams: [],
      fees: []
    });

    expect(model.upcomingEvents).toHaveLength(3);
    expect(model.upcomingEventCount).toBe(3);
  });
});

const child = { teamId: 'team-1', teamName: 'Bears', playerId: 'player-1', playerName: 'Pat' };

describe('buildParentHomeModel RSVP counting (issue #5308)', () => {
  it('counts a hydrated missing response as RSVP needed', () => {
    const model = buildParentHomeModel({
      children: [child],
      events: [{ ...buildFutureGame(1), myRsvp: 'not_responded', myRsvpNoteHydrated: true }],
      inboxTeams: [],
      fees: []
    });

    expect(model.metrics.rsvpNeeded).toBe(1);
    expect(model.actionItems.some((item) => item.kind === 'rsvp')).toBe(true);
  });

  it('does not count an unhydrated or unknown response as RSVP needed', () => {
    const model = buildParentHomeModel({
      children: [child],
      events: [
        { ...buildFutureGame(1), myRsvp: 'not_responded', myRsvpNoteHydrated: false },
        buildEvent({
          ...buildFutureGame(2),
          myRsvp: 'not_responded',
          eventKey: 'team-1::event-2::player-1::2100-06-02T18:00:00.000Z::game',
          id: 'event-2',
          date: new Date('2100-06-02T18:00:00.000Z'),
          myRsvpNoteHydrated: undefined
        })
      ],
      inboxTeams: [],
      fees: []
    });

    expect(model.metrics.rsvpNeeded).toBe(0);
    expect(model.actionItems.some((item) => item.kind === 'rsvp')).toBe(false);
  });

  it('does not count a hydrated saved response as RSVP needed', () => {
    const model = buildParentHomeModel({
      children: [child],
      events: [buildEvent({ ...buildFutureGame(1), myRsvpNoteHydrated: true, myRsvp: 'going' })],
      inboxTeams: [],
      fees: []
    });

    expect(model.metrics.rsvpNeeded).toBe(0);
  });
});

it('keeps recently ended events on Home without asking for RSVP', () => {
  const model = buildParentHomeModel({
    children: [child],
    events: [buildEvent({ myRsvpNoteHydrated: true })],
    inboxTeams: [],
    fees: [],
    now: new Date('2026-11-23T20:30:00.000Z')
  });

  expect(model.upcomingEvents).toHaveLength(1);
  expect(model.actionItems.some((item) => item.kind === 'rsvp')).toBe(false);
  expect(model.metrics.rsvpNeeded).toBe(0);
  expect(model.players[0].rsvpNeeded).toBe(0);
});
