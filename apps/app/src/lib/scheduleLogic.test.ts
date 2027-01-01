import { describe, expect, it } from 'vitest';
import {
  buildScheduleAgendaText,
  buildScheduleIcs,
  canSubmitScheduleEventRsvp,
  countOpenScheduleAssignments,
  filterParentScheduleEvents,
  getCalendarScheduleEntries,
  getLiveClockViewModel,
  getManageableScheduleTeamOptions,
  getPracticeTitleFallback,
  getScheduleMapHref,
  getScheduleForecastHref,
  getScheduleTitle,
  looksLikeVenueLocation,
  normalizePracticeTitle,
  getScheduleEventRsvpCapability,
  getWindowedCalendarScheduleEntries,
  getWindowedPracticePacketRows,
  isScheduleEventAvailabilityNeeded,
  isScheduleEventLiveNow,
  type ParentScheduleEvent,
  type ParentScheduleTeamOption
} from './scheduleLogic';

describe('schedule RSVP capability', () => {
  it.each([
    ['tracked game', buildParentScheduleEvent(), 'editable', true],
    ['tracked practice', buildParentScheduleEvent({ type: 'practice' }), 'editable', true],
    ['calendar-only import', buildParentScheduleEvent({ isDbGame: false, isImported: true, sourceType: 'calendar' }), 'calendar_only', false],
    ['non-calendar import', buildParentScheduleEvent({ isDbGame: false, isImported: true, sourceType: 'registration' }), 'untracked', false],
    ['locked event', buildParentScheduleEvent({ availabilityLocked: true }), 'locked', false],
    ['cancelled event', buildParentScheduleEvent({ isCancelled: true }), 'cancelled', false]
  ])('derives %s consistently', (_label, event, capability, canSubmit) => {
    expect(getScheduleEventRsvpCapability(event)).toBe(capability);
    expect(canSubmitScheduleEventRsvp(event)).toBe(canSubmit);
    expect(isScheduleEventAvailabilityNeeded({ ...event, myRsvpNoteHydrated: true })).toBe(canSubmit);
  });

  it('does not count an unhydrated default response as needed', () => {
    expect(isScheduleEventAvailabilityNeeded(buildParentScheduleEvent({ myRsvpNoteHydrated: false }))).toBe(false);
    expect(isScheduleEventAvailabilityNeeded(buildParentScheduleEvent({ myRsvpNoteHydrated: undefined }))).toBe(false);
    expect(isScheduleEventAvailabilityNeeded(buildParentScheduleEvent({ myRsvpNoteHydrated: true }))).toBe(true);
  });

  it('closes availability once a tracked event has ended (#5419)', () => {
    const now = new Date('2026-11-28T15:00:00.000Z');
    const pastPractice = buildParentScheduleEvent({
      type: 'practice',
      date: new Date('2026-11-27T23:00:00.000Z'),
      endDate: new Date('2026-11-28T00:30:00.000Z'),
      myRsvpNoteHydrated: true
    });
    expect(getScheduleEventRsvpCapability(pastPractice, now)).toBe('ended');
    expect(canSubmitScheduleEventRsvp(pastPractice, now)).toBe(false);
    expect(isScheduleEventAvailabilityNeeded(pastPractice, now)).toBe(false);
  });

  it('keeps availability open while an event is still running', () => {
    const start = new Date('2026-11-28T18:00:00.000Z');
    const event = buildParentScheduleEvent({ date: start, endDate: new Date('2026-11-28T19:30:00.000Z') });
    expect(getScheduleEventRsvpCapability(event, new Date('2026-11-28T19:00:00.000Z'))).toBe('editable');
    expect(getScheduleEventRsvpCapability(event, new Date('2026-11-28T19:31:00.000Z'))).toBe('ended');
  });

  it('uses a grace window after start when an event has no end time', () => {
    const start = new Date('2026-11-28T18:00:00.000Z');
    const event = buildParentScheduleEvent({ date: start, endDate: null });
    expect(getScheduleEventRsvpCapability(event, new Date('2026-11-28T20:59:00.000Z'))).toBe('editable');
    expect(getScheduleEventRsvpCapability(event, new Date('2026-11-28T21:01:00.000Z'))).toBe('ended');
  });

  it('keeps more specific closed states ahead of ended', () => {
    const now = new Date('2026-11-28T15:00:00.000Z');
    const past = { date: new Date('2026-11-01T18:00:00.000Z') };
    expect(getScheduleEventRsvpCapability(buildParentScheduleEvent({ ...past, isCancelled: true }), now)).toBe('cancelled');
    expect(getScheduleEventRsvpCapability(buildParentScheduleEvent({ ...past, availabilityLocked: true }), now)).toBe('locked');
  });

  it('does not mark a saved tracked response as needed', () => {
    expect(isScheduleEventAvailabilityNeeded(buildParentScheduleEvent({ myRsvp: 'going', myRsvpNoteHydrated: true }))).toBe(false);
  });
});

function buildParentScheduleEvent(overrides: Partial<ParentScheduleEvent> = {}): ParentScheduleEvent {
  const assignments = Array.isArray(overrides.assignments) ? overrides.assignments : [];
  return {
    eventKey: 'team-1::event-1::player-1::2100-06-01T18:00:00.000Z::game',
    id: 'event-1',
    teamId: 'team-1',
    teamName: 'Bears',
    type: 'game',
    date: new Date('2100-06-01T18:00:00.000Z'),
    location: 'Main Gym',
    opponent: 'Rivals',
    childId: 'player-1',
    childName: 'Pat',
    isDbGame: true,
    isCancelled: false,
    assignments,
    openAssignmentCount: countOpenScheduleAssignments(assignments),
    ...overrides
  };
}

describe('schedule open assignment counts', () => {
  it('counts only claimable assignments that are still unclaimed and unfilled', () => {
    expect(countOpenScheduleAssignments([
      { role: 'Snack bar', claimable: true, value: '' },
      { role: 'Bench help', claimable: true, claim: { claimedByUserId: 'parent-2' } },
      { role: 'Water', claimable: true, value: 'Filled' },
      { role: 'Setup', claimable: false, value: '' },
      { role: '', claimable: true, value: '' }
    ])).toBe(1);
  });

  it('preserves cached open assignment counts on grouped calendar entries', () => {
    const sharedAssignments = [
      { role: 'Snack bar', claimable: true, value: '' },
      { role: 'Bench help', claimable: true, claim: { claimedByUserId: 'parent-2' } }
    ];

    const entries = getCalendarScheduleEntries([
      buildParentScheduleEvent({
        assignments: sharedAssignments,
        openAssignmentCount: 1
      }),
      buildParentScheduleEvent({
        eventKey: 'team-1::event-1::player-2::2100-06-01T18:00:00.000Z::game',
        childId: 'player-2',
        childName: 'Sam',
        assignments: sharedAssignments,
        openAssignmentCount: 1,
        myRsvp: 'going'
      })
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.openAssignmentCount).toBe(1);
    expect(entries[0]?.childIds).toEqual(['player-1', 'player-2']);
  });
});

describe('windowed schedule derivation', () => {
  it('returns the first grouped schedule entries with total count and hasMore metadata', () => {
    const events = [
      buildParentScheduleEvent({
        eventKey: 'team-1::event-3::player-1::2100-06-03T18:00:00.000Z::game',
        id: 'event-3',
        date: new Date('2100-06-03T18:00:00.000Z'),
        opponent: 'Third'
      }),
      buildParentScheduleEvent({
        eventKey: 'team-1::event-1::player-1::2100-06-01T18:00:00.000Z::game',
        id: 'event-1',
        date: new Date('2100-06-01T18:00:00.000Z'),
        opponent: 'First'
      }),
      buildParentScheduleEvent({
        eventKey: 'team-1::event-1::player-2::2100-06-01T18:00:00.000Z::game',
        id: 'event-1',
        date: new Date('2100-06-01T18:00:00.000Z'),
        childId: 'player-2',
        childName: 'Sam',
        opponent: 'First'
      }),
      buildParentScheduleEvent({
        eventKey: 'team-1::practice-2::player-1::2100-06-02T18:00:00.000Z::practice',
        id: 'practice-2',
        type: 'practice',
        date: new Date('2100-06-02T18:00:00.000Z'),
        title: 'Practice'
      })
    ];

    const result = getWindowedCalendarScheduleEntries(events, 2);

    expect(result.totalCount).toBe(3);
    expect(result.gameCount).toBe(2);
    expect(result.practiceCount).toBe(1);
    expect(result.hasMore).toBe(true);
    expect(result.entries.map((event) => event.id)).toEqual(['event-1', 'practice-2']);
    expect(result.entries[0]?.childIds).toEqual(['player-1', 'player-2']);
  });

  it('counts only actionable practice packets across the full filtered source', () => {
    const now = new Date('2100-06-10T12:00:00.000Z');
    const result = getWindowedCalendarScheduleEntries([
      buildParentScheduleEvent({
        eventKey: 'team-1::completed::player-1::2100-06-11T18:00:00.000Z::practice',
        id: 'completed',
        type: 'practice',
        date: new Date('2100-06-11T18:00:00.000Z'),
        title: 'Completed packet',
        practiceHomePacketSummary: '2 drills',
        practicePacketCompletions: [{ childId: 'player-1', status: 'completed' }]
      }),
      buildParentScheduleEvent({
        eventKey: 'team-1::past::player-1::2100-06-09T06:00:00.000Z::practice',
        id: 'past',
        type: 'practice',
        date: new Date('2100-06-09T06:00:00.000Z'),
        title: 'Past packet',
        practiceHomePacketSummary: '1 drill'
      }),
      buildParentScheduleEvent({
        eventKey: 'team-1::ready-hidden::player-1::2100-06-12T18:00:00.000Z::practice',
        id: 'ready-hidden',
        type: 'practice',
        date: new Date('2100-06-12T18:00:00.000Z'),
        title: 'Ready packet',
        practiceHomePacketSummary: '3 drills'
      })
    ], 1, now);

    expect(result.entries.map((event) => event.id)).toEqual(['past']);
    expect(result.packetsReady).toBe(1);
  });

  it('orders windowed practice packet rows and reports total, ready, and hasMore metadata', () => {
    const now = new Date('2100-06-10T12:00:00.000Z');
    const ready = buildParentScheduleEvent({
      eventKey: 'team-1::ready::player-1::2100-06-11T18:00:00.000Z::practice',
      id: 'ready',
      type: 'practice',
      date: new Date('2100-06-11T18:00:00.000Z'),
      title: 'Ready packet',
      practiceHomePacketSummary: '3 drills'
    });
    const completed = buildParentScheduleEvent({
      eventKey: 'team-1::completed::player-1::2100-06-12T18:00:00.000Z::practice',
      id: 'completed',
      type: 'practice',
      date: new Date('2100-06-12T18:00:00.000Z'),
      title: 'Completed packet',
      practiceHomePacketSummary: '2 drills',
      practicePacketCompletions: [{ childId: 'player-1', status: 'completed' }]
    });
    const past = buildParentScheduleEvent({
      eventKey: 'team-1::past::player-1::2100-06-09T06:00:00.000Z::practice',
      id: 'past',
      type: 'practice',
      date: new Date('2100-06-09T06:00:00.000Z'),
      title: 'Past packet',
      practiceHomePacketSummary: '1 drill'
    });

    const result = getWindowedPracticePacketRows([past, completed, ready], 2, now);

    expect(result.totalCount).toBe(3);
    expect(result.readyCount).toBe(1);
    expect(result.hasMore).toBe(true);
    expect(result.rows.map((row) => row.event.id)).toEqual(['ready', 'completed']);
    expect(result.rows.map((row) => row.status)).toEqual(['ready', 'completed']);
  });
});

describe('getManageableScheduleTeamOptions', () => {
  const teamOption = (teamId: string, teamName: string): ParentScheduleTeamOption => ({
    teamId,
    teamName,
    playerCount: 0,
    eventCount: 0,
    calendarUrls: []
  });

  it('includes a staff team that has no events yet', () => {
    // The regression: a coach whose team has zero events could never see the
    // add-game/practice tools because manageable teams were event-derived.
    const result = getManageableScheduleTeamOptions([], [], [{ teamId: 'team-empty', teamName: 'Empty FC' }]);
    expect(result.map((team) => team.teamId)).toEqual(['team-empty']);
    expect(result[0].teamName).toBe('Empty FC');
  });

  it('keeps teams that already have staff events', () => {
    const options = [teamOption('team-1', 'Bears')];
    const events = [buildParentScheduleEvent({ teamId: 'team-1', isTeamStaff: true })];
    const result = getManageableScheduleTeamOptions(options, events, []);
    expect(result.map((team) => team.teamId)).toEqual(['team-1']);
  });

  it('excludes teams where the user is only a parent (non-staff)', () => {
    const options = [teamOption('team-parent', 'Parent Team')];
    const events = [buildParentScheduleEvent({ teamId: 'team-parent', isTeamStaff: false })];
    const result = getManageableScheduleTeamOptions(options, events, []);
    expect(result).toEqual([]);
  });

  it('merges staff-event teams and empty staff teams without duplicates, sorted by name', () => {
    const options = [teamOption('team-b', 'Bravo'), teamOption('team-parent', 'Zulu Parents')];
    const events = [buildParentScheduleEvent({ teamId: 'team-b', isTeamStaff: true })];
    const staffTeams = [
      { teamId: 'team-b', teamName: 'Bravo' },
      { teamId: 'team-a', teamName: 'Alpha' }
    ];
    const result = getManageableScheduleTeamOptions(options, events, staffTeams);
    expect(result.map((team) => team.teamId)).toEqual(['team-a', 'team-b']);
  });
});

describe('live game display guards (#5321)', () => {
  const now = new Date('2026-11-23T18:00:00.000Z');

  function buildLiveEvent(overrides: Partial<ParentScheduleEvent> = {}): ParentScheduleEvent {
    return {
      eventKey: 'team-1::game-1::player-1::2026-11-24T18:30:00.000Z::game',
      id: 'game-1',
      teamId: 'team-1',
      teamName: 'Bears',
      type: 'game',
      date: new Date('2026-11-24T18:30:00.000Z'),
      location: 'Main Gym',
      childId: 'player-1',
      childName: 'Pat',
      isDbGame: true,
      rawReplayLifecycle: { type: 'game', status: 'scheduled', liveStatus: 'live' },
      isCancelled: false,
      status: 'scheduled',
      liveStatus: 'live',
      ...overrides
    } as ParentScheduleEvent;
  }

  it('does not count a future game stamped live as live now', () => {
    expect(isScheduleEventLiveNow(buildLiveEvent(), now)).toBe(false);
    expect(isScheduleEventLiveNow(buildLiveEvent({ date: new Date('2026-11-23T18:30:00.000Z') }), now)).toBe(true);
    expect(isScheduleEventLiveNow(buildLiveEvent({ liveStatus: 'scheduled' }), now)).toBe(false);
  });

  it('does not render a defaulted H1/00:00 clock for a game that never started', () => {
    expect(getLiveClockViewModel(buildLiveEvent(), now)).toBeNull();
    expect(getLiveClockViewModel(buildLiveEvent({ date: now, liveClockMs: 0, liveClockPeriod: 'H1' }), now)).toBeNull();
  });

  it('renders the live clock once the clock has real data', () => {
    const view = getLiveClockViewModel(buildLiveEvent({
      date: new Date('2026-11-23T18:30:00.000Z'),
      liveClockMs: 0,
      liveClockRunning: true,
      liveClockPeriod: 'H1',
      liveClockUpdatedAt: now
    }), now);
    expect(view?.label).toBe('LIVE · H1 · 00:00');
  });

  it('renders a completed game clock without the live prefix', () => {
    const view = getLiveClockViewModel(buildLiveEvent({
      date: new Date('2026-11-23T18:30:00.000Z'),
      rawReplayLifecycle: { type: 'game', status: 'completed', liveStatus: 'completed' },
      liveStatus: 'completed',
      status: 'completed',
      liveClockMs: 2520000,
      liveClockRunning: false,
      liveClockPeriod: 'H2',
      liveClockUpdatedAt: now
    }), now);
    expect(view?.label).toBe('H2 · 42:00');
  });
});

describe('practice titles and locations (#5317)', () => {
  it('derives a dated title for an untitled or bare-titled practice', () => {
    const date = new Date('2026-06-24T18:00:00.000Z');
    expect(getPracticeTitleFallback(date)).toMatch(/^Practice · /);
    expect(getPracticeTitleFallback(date)).not.toBe('Practice');
    expect(getPracticeTitleFallback(null)).toBe('Practice');
    expect(normalizePracticeTitle('', date)).toBe(getPracticeTitleFallback(date));
    expect(normalizePracticeTitle('Practice', date)).toBe(getPracticeTitleFallback(date));
    expect(normalizePracticeTitle('  practice  ', date)).toBe(getPracticeTitleFallback(date));
    expect(normalizePracticeTitle('Skills night', date)).toBe('Skills night');
  });

  it('uses the dated practice title in getScheduleTitle and leaves games alone', () => {
    const practice = buildParentScheduleEvent({ type: 'practice', title: 'Practice', date: new Date('2026-06-24T18:00:00.000Z') });
    expect(getScheduleTitle(practice)).toMatch(/^Practice · /);
    expect(getScheduleTitle(buildParentScheduleEvent({ type: 'practice', title: 'Shooting' }))).toBe('Shooting');
    expect(getScheduleTitle(buildParentScheduleEvent({ type: 'game', opponent: 'Tigers' }))).toBe('vs. Tigers');
  });

  it('exports the occurrence time and staff team label instead of the series start', () => {
    const event = buildParentScheduleEvent({
      type: 'practice', title: 'Practice', isStaffTeamScope: true, childName: 'Game Day',
      date: new Date(2026, 5, 24, 18)
    });
    const later = { ...event, date: new Date(2026, 6, 1, 19) };
    expect(getScheduleTitle(event)).toBe('Practice · Wed, Jun 24, 6:00 PM');
    expect(getScheduleTitle(later)).toBe('Practice · Wed, Jul 1, 7:00 PM');
    expect(buildScheduleIcs([later])).toContain('SUMMARY:Bears - Practice · Wed\\, Jul 1\\, 7:00 PM');
  });

  it.each(["Dad's", 'Coach Lee', 'Sam’s house', 'Smith, Alex', 'TBD 2', '123', "Hall’s"])(
    'withholds directions and forecast for ambiguous text: %s', (location) => {
      expect(getScheduleMapHref(location)).toBe('');
      expect(getScheduleForecastHref(location)).toBe('');
    }
  );

  it.each(['Prairie Star', 'Legacy East', 'Oak & Étoile #12 East'])(
    'offers only Maps for a venue without an address or venue type: %s', (location) => {
      expect(new URL(getScheduleMapHref(location)).searchParams.get('query')).toBe(location);
      expect(getScheduleForecastHref(location)).toBe('');
    }
  );

  it('preserves exact dated and undated Forecast queries, including legacy coercion', () => {
    const location = ' 12B École St & Annex #2 ';
    const date = new Date(2030, 3, 5, 0, 5);
    const base = 'weather in 12B École St & Annex #2';
    expect(new URL(getScheduleForecastHref(location)).searchParams.get('q')).toBe(base);
    expect(new URL(getScheduleForecastHref(location, date)).searchParams.get('q')).toBe(base + " on Friday, April 5, 2030");
    const legacyLocation = ['Main Gym'] as unknown as string;
    expect(new URL(getScheduleForecastHref(legacyLocation)).searchParams.get('q')).toBe('weather in Main Gym');
    expect(getScheduleMapHref(legacyLocation)).toBe('');
  });

  it('never links a bare personal name to a map, but links real venues', () => {
    expect(looksLikeVenueLocation("Dad's")).toBe(false);
    expect(getScheduleMapHref("Dad's")).toBe('');
    expect(looksLikeVenueLocation('TBD')).toBe(false);
    expect(getScheduleMapHref('')).toBe('');
    expect(looksLikeVenueLocation('Main Gym')).toBe(true);
    expect(getScheduleMapHref('Main Gym')).toContain('google.com/maps/search');
    expect(looksLikeVenueLocation('123 Main St')).toBe(true);
    expect(getScheduleForecastHref('Prairie Star Elementary School')).toContain('google.com/search');
    expect(looksLikeVenueLocation('Hilltop Learning Center')).toBe(true);
  });
});

describe('staff-team-scope events (#5322)', () => {
  it('labels ICS and agenda rows with the team name, never a pseudo-player name', () => {
    const event = buildParentScheduleEvent({
      childId: 'staff-team-team-1',
      childName: 'Bears',
      isStaffTeamScope: true,
      isLinkedParentChild: false
    });

    expect(buildScheduleIcs([event])).toContain('For Bears');
    expect(buildScheduleIcs([event])).not.toContain('Team schedule');
    expect(buildScheduleAgendaText([event])).toContain('For Bears');
    expect(buildScheduleAgendaText([event])).not.toContain('Team schedule');
  });

  it('uses the team name for a staff-scope row whose child label is a placeholder', () => {
    const event = buildParentScheduleEvent({
      childId: 'delegated-team-team-1',
      childName: 'Game Day',
      isStaffTeamScope: true,
      isLinkedParentChild: false
    });

    expect(buildScheduleIcs([event])).toContain('For Bears');
    expect(buildScheduleIcs([event])).not.toContain('Game Day');
    expect(buildScheduleAgendaText([event])).toContain('For Bears');
    expect(buildScheduleAgendaText([event])).not.toContain('Game Day');
  });

  it('keeps person grammar for a linked parent child', () => {
    const event = buildParentScheduleEvent({ childName: 'Pat' });

    expect(buildScheduleIcs([event])).toContain('For Pat');
    expect(buildScheduleAgendaText([event])).toContain('For Pat');
  });
});

it('keeps early finals in each linked player history without changing practice or import membership', () => {
  const now = new Date('2100-06-01T16:00:00Z');
  const early = buildParentScheduleEvent({ status: 'scheduled', liveStatus: 'final' });
  const rows: ParentScheduleEvent[] = [
    early,
    { ...early, eventKey: 'sibling', childId: 'player-2' },
    { ...early, eventKey: 'calendar', isDbGame: false },
    { ...early, eventKey: 'practice', type: 'practice' },
    { ...early, eventKey: 'cancelled', isCancelled: true },
    { ...early, eventKey: 'older-than-range', date: new Date('2100-05-01T18:00:00Z') }
  ];
  const select = (playerId: string) => filterParentScheduleEvents(rows, { filter: 'past-all', now, timeRange: 'week', playerId });
  expect(select('player-1')).toEqual([early]);
  expect(select('player-2').map((row) => row.eventKey)).toEqual(['sibling']);
  expect(select('unrelated')).toEqual([]);
});
