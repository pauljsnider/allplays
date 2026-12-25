import {
  getOpenScheduleAssignments,
  getScheduleTitle,
  normalizeRsvpResponse,
  type ParentScheduleEvent
} from './scheduleLogic';
import type { ParentScheduleChild } from './scheduleService';
import { isTeamActive } from './adapters/legacyTeamVisibility';

export type HomeActionKind = 'rsvp' | 'packet' | 'assignment' | 'rideshare' | 'fee' | 'message';
export type HomeActionTone = 'amber' | 'blue' | 'emerald' | 'rose' | 'gray';

export type ParentHomeFee = {
  id?: string;
  title?: string;
  teamId?: string;
  teamName?: string;
  playerId?: string;
  playerName?: string;
  status?: string;
  dueDate?: unknown;
  balanceDueCents?: number | string | null;
  totalAmountCents?: number | string | null;
  checkoutUrl?: string | null;
};

export type ParentHomeInboxTeam = {
  id: string;
  name: string;
  role?: string | null;
  unreadCount?: number;
  sport?: string | null;
  photoUrl?: string | null;
  active?: boolean | null;
  archived?: boolean | null;
  status?: string | null;
};

export type ParentHomeAction = {
  id: string;
  kind: HomeActionKind;
  tone: HomeActionTone;
  title: string;
  detail: string;
  to: string;
  priority: number;
  date?: Date | null;
};

export type ParentHomePlayer = ParentScheduleChild & {
  nextEvent: ParentScheduleEvent | null;
  rsvpNeeded: number;
  packetsReady: number;
  openAssignments: number;
  unreadCount: number;
};

export type ParentHomeTeam = {
  teamId: string;
  teamName: string;
  role: string;
  sport: string | null;
  photoUrl?: string | null;
  location?: string | null; // Added for public team search
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  appAccess?: boolean; // Added for public team search
  webAccess?: boolean; // Added for public team search
  isPublic?: boolean; // Added for public team search
  publicRosterCount?: number | null;
  publicRosterCountCapped?: boolean;
  players: ParentScheduleChild[];
  nextEvent: ParentScheduleEvent | null;
  /** Distinct schedule events present in the loaded history window. */
  eventCount: number;
  /** Distinct, non-cancelled events on or after today. */
  upcomingEventCount: number;
  unreadCount: number;
  openActions: number;
};

export type ParentHomeModel = {
  players: ParentHomePlayer[];
  teams: ParentHomeTeam[];
  upcomingEvents: ParentScheduleEvent[];
  /**
   * Total upcoming events before the `upcomingEvents` list is capped for
   * display, so the UI can say how many more exist instead of silently
   * hiding them. Falls back to `upcomingEvents.length` when unknown.
   */
  upcomingEventCount?: number;
  feedGames?: ParentScheduleEvent[];
  actionItems: ParentHomeAction[];
  fees: ParentHomeFee[];
  /**
   * True when the model was built from a partial load (e.g. a schedule scope
   * that was still being discovered). Partial models must never be cached as
   * authoritative or rendered as a final state.
   */
  isPartial?: boolean;
  metrics: {
    players: number;
    teams: number;
    rsvpNeeded: number;
    unreadMessages: number;
    packetsReady: number;
  };
};

export function getPlayerDetailPath(teamId: string, playerId: string) {
  return `/players/${encodeURIComponent(teamId)}/${encodeURIComponent(playerId)}`;
}

export function getTeamHomePath(teamId: string) {
  return `/teams/${encodeURIComponent(teamId)}`;
}

export function getEventDetailPath(event: Pick<ParentScheduleEvent, 'teamId' | 'id' | 'childId'>, section = '') {
  const params = new URLSearchParams();
  if (event.childId) params.set('childId', event.childId);
  if (section) params.set('section', section);
  const query = params.toString();
  return `/schedule/${encodeURIComponent(event.teamId)}/${encodeURIComponent(event.id)}${query ? `?${query}` : ''}`;
}

/**
 * An event stays "upcoming" while it is still running, plus a short grace
 * window after it ends (mirrors the bulk-RSVP recently-started window).
 * Events without an end time fall back to the same grace window after start,
 * so an event from earlier today stops counting as "upcoming" / DO FIRST
 * once it is over instead of lingering until midnight.
 */
const recentlyEndedEventWindowMs = 3 * 60 * 60 * 1000;

export function isUpcomingHomeEvent(event: ParentScheduleEvent, now = new Date()) {
  if (event.isCancelled) return false;
  const endMs = event.endDate?.getTime();
  if (Number.isFinite(endMs)) {
    return now.getTime() <= (endMs as number) + recentlyEndedEventWindowMs;
  }
  return event.date.getTime() >= now.getTime() - recentlyEndedEventWindowMs;
}

export function getUpcomingHomeEvents(events: ParentScheduleEvent[], limit = 5, now = new Date()) {
  return dedupeEvents(events.filter((event) => isUpcomingHomeEvent(event, now)))
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .slice(0, limit);
}

export function getHomeFeedGames(events: ParentScheduleEvent[], limit = 20, now = new Date()) {
  const games = dedupeEvents(events.filter((event) => event.type === 'game' && !event.isCancelled));
  return sortHomeFeedGames(games, limit, now);
}

function sortHomeFeedGames(games: ParentScheduleEvent[], limit: number, now: Date) {
  const past = games
    .filter((event) => event.date.getTime() < now.getTime())
    .sort((left, right) => right.date.getTime() - left.date.getTime());
  const upcoming = games
    .filter((event) => event.date.getTime() >= now.getTime())
    .sort((left, right) => left.date.getTime() - right.date.getTime());
  const upcomingLimit = Math.min(upcoming.length, Math.ceil(limit / 2));
  const pastLimit = Math.min(past.length, limit - upcomingLimit);
  return [
    ...past.slice(0, pastLimit),
    ...upcoming.slice(0, limit - pastLimit)
  ];
}

type HomePlayerAggregate = {
  nextEvent: ParentScheduleEvent | null;
  rsvpNeeded: number;
  packetsReady: number;
  openAssignments: number;
};

type HomeTeamAggregate = {
  nextEvent: ParentScheduleEvent | null;
  eventCount: number;
  upcomingEventCount: number;
  openActions: number;
};

type HomeEventIndex = {
  upcomingEventRows: ParentScheduleEvent[];
  upcomingEvents: ParentScheduleEvent[];
  feedGames: ParentScheduleEvent[];
  playerAggregates: Map<string, HomePlayerAggregate>;
  teamAggregates: Map<string, HomeTeamAggregate>;
};

export function buildParentHomeModel({
  children,
  events,
  inboxTeams = [],
  fees = [],
  isPartial = false,
  now = new Date()
}: {
  children: ParentScheduleChild[];
  events: ParentScheduleEvent[];
  inboxTeams?: ParentHomeInboxTeam[];
  fees?: ParentHomeFee[];
  isPartial?: boolean;
  now?: Date;
}): ParentHomeModel {
  const inboxByTeamId = new Map(inboxTeams.map((team) => [team.id, team]));
  const eventIndex = buildHomeEventIndex(events, now);
  const players = buildHomePlayers(children, eventIndex, inboxByTeamId);
  const teams = buildHomeTeams(children, eventIndex, inboxByTeamId);
  const actionItems = buildHomeActionItems({ upcomingEvents: eventIndex.upcomingEventRows, fees, inboxTeams });
  const upcomingEvents = eventIndex.upcomingEvents.slice(0, 5);
  const openFees = getOpenFees(fees);

  return {
    players,
    teams,
    upcomingEvents,
    upcomingEventCount: eventIndex.upcomingEvents.length,
    feedGames: eventIndex.feedGames,
    actionItems,
    fees: openFees,
    isPartial,
    metrics: {
      players: players.length,
      teams: teams.length,
      rsvpNeeded: actionItems.filter((item) => item.kind === 'rsvp').length,
      unreadMessages: inboxTeams.reduce((total, team) => total + Number(team.unreadCount || 0), 0),
      packetsReady: actionItems.filter((item) => item.kind === 'packet').length
    }
  };
}

export function buildHomeActionItems({
  events = [],
  upcomingEvents,
  fees = [],
  inboxTeams = [],
  now = new Date()
}: {
  events?: ParentScheduleEvent[];
  upcomingEvents?: ParentScheduleEvent[];
  fees?: ParentHomeFee[];
  inboxTeams?: ParentHomeInboxTeam[];
  now?: Date;
}): ParentHomeAction[] {
  const upcoming = upcomingEvents || events.filter((event) => isUpcomingHomeEvent(event, now));
  const actions: ParentHomeAction[] = [];

  upcoming.forEach((event) => {
    const rsvp = normalizeRsvpResponse(event.myRsvp);
    if (event.myRsvpNoteHydrated !== false && event.isDbGame && !event.availabilityLocked && rsvp === 'not_responded') {
      actions.push({
        id: `rsvp:${event.eventKey}`,
        kind: 'rsvp',
        tone: 'amber',
        title: event.isStaffTeamScope ? 'Team availability needed' : `${event.childName} needs availability`,
        detail: `${event.teamName} ${getScheduleTitle(event)} · ${formatHomeActionDate(event.date)}`,
        to: getEventDetailPath(event, 'availability'),
        priority: 10,
        date: event.date
      });
    }

    if (event.type === 'practice' && event.practiceHomePacketSummary) {
      actions.push({
        id: `packet:${event.eventKey}`,
        kind: 'packet',
        tone: 'blue',
        title: 'Practice packet ready',
        detail: `${event.childName} · ${event.practiceHomePacketSummary}`,
        to: getEventDetailPath(event, 'game'),
        priority: 20,
        date: event.date
      });
    }

    const openAssignments = event.assignmentClaimsHydrated === false
      ? []
      : getOpenScheduleAssignments(event.assignments);
    if (openAssignments.length > 0) {
      actions.push({
        id: `assignment:${event.eventKey}`,
        kind: 'assignment',
        tone: 'emerald',
        title: `${openAssignments.length} open assignment${openAssignments.length === 1 ? '' : 's'}`,
        detail: `${event.teamName} ${getScheduleTitle(event)} · ${openAssignments.map((assignment) => assignment.role).filter(Boolean).join(', ')}`,
        to: getEventDetailPath(event, 'assignments'),
        priority: 30,
        date: event.date
      });
    }

    const rideSummary = event.rideshareSummary;
    if (rideSummary && (rideSummary.pending > 0 || rideSummary.requests > 0)) {
      actions.push({
        id: `rideshare:${event.teamId}:${event.id}`,
        kind: 'rideshare',
        tone: 'gray',
        title: 'Rideshare activity',
        detail: `${rideSummary.requests} request${rideSummary.requests === 1 ? '' : 's'} · ${rideSummary.seatsLeft} seats left`,
        to: getEventDetailPath(event, 'rideshare'),
        priority: 40,
        date: event.date
      });
    }
  });

  getOpenFees(fees).slice(0, 3).forEach((fee) => {
    actions.push({
      id: `fee:${fee.id || fee.teamId || fee.title}`,
      kind: 'fee',
      tone: 'rose',
      title: fee.title || 'Team fee',
      detail: `${fee.teamName || 'Team'}${fee.playerName ? ` · ${fee.playerName}` : ''}${fee.balanceDueCents !== undefined && fee.balanceDueCents !== null ? ` · ${formatHomeCurrency(fee.balanceDueCents)} due` : ''}`,
      to: '/parent-tools/fees',
      priority: 50,
      date: toDate(fee.dueDate)
    });
  });

  inboxTeams
    .filter((team) => Number(team.unreadCount || 0) > 0)
    .sort((a, b) => Number(b.unreadCount || 0) - Number(a.unreadCount || 0))
    .slice(0, 3)
    .forEach((team) => {
      actions.push({
        id: `message:${team.id}`,
        kind: 'message',
        tone: 'blue',
        title: `${team.unreadCount} unread message${Number(team.unreadCount) === 1 ? '' : 's'}`,
        detail: team.name || 'Team chat',
        to: `/messages/${encodeURIComponent(team.id)}`,
        priority: 60,
        date: null
      });
    });

  return actions.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return (a.date?.getTime() || Number.MAX_SAFE_INTEGER) - (b.date?.getTime() || Number.MAX_SAFE_INTEGER);
  });
}

function buildHomePlayers(children: ParentScheduleChild[], eventIndex: HomeEventIndex, inboxByTeamId: Map<string, ParentHomeInboxTeam>): ParentHomePlayer[] {
  return children.map((child) => {
    const aggregate = eventIndex.playerAggregates.get(getPlayerAggregateKey(child.teamId, child.playerId));
    return {
      ...child,
      nextEvent: aggregate?.nextEvent || null,
      rsvpNeeded: aggregate?.rsvpNeeded || 0,
      packetsReady: aggregate?.packetsReady || 0,
      openAssignments: aggregate?.openAssignments || 0,
      unreadCount: Number(inboxByTeamId.get(child.teamId)?.unreadCount || 0)
    };
  }).sort((a, b) => {
    const actionDiff = getPlayerActionCount(b) - getPlayerActionCount(a);
    if (actionDiff) return actionDiff;
    return String(a.playerName || '').localeCompare(String(b.playerName || ''));
  });
}

function buildHomeTeams(children: ParentScheduleChild[], eventIndex: HomeEventIndex, inboxByTeamId: Map<string, ParentHomeInboxTeam>): ParentHomeTeam[] {
  const byTeam = new Map<string, ParentHomeTeam>();
  children.forEach((child) => {
    const inbox = inboxByTeamId.get(child.teamId);
    // Hide deactivated/archived teams from the "My Teams" list. We can only
    // judge this when we have the team record (via the chat inbox); pure
    // parent-link teams without inbox data are left in place.
    if (inbox && !isTeamActive(inbox)) return;
    if (!byTeam.has(child.teamId)) {
      const aggregate = eventIndex.teamAggregates.get(child.teamId);
      byTeam.set(child.teamId, {
        teamId: child.teamId,
        teamName: inbox?.name || child.teamName || child.teamId,
        role: inbox?.role || 'Parent',
        sport: inbox?.sport || null,
        photoUrl: inbox?.photoUrl || null,
        players: [],
        nextEvent: aggregate?.nextEvent || null,
        eventCount: aggregate?.eventCount || 0,
        upcomingEventCount: aggregate?.upcomingEventCount || 0,
        unreadCount: Number(inbox?.unreadCount || 0),
        openActions: 0
      });
    }
    byTeam.get(child.teamId)?.players.push(child);
  });

  inboxByTeamId.forEach((inbox, teamId) => {
    if (byTeam.has(teamId)) return;
    if (!isTeamActive(inbox)) return;
    byTeam.set(teamId, {
      teamId,
      teamName: inbox.name || teamId,
      role: inbox.role || 'Team',
      sport: inbox.sport || null,
      photoUrl: inbox.photoUrl || null,
      players: [],
      nextEvent: null,
      eventCount: 0,
      upcomingEventCount: 0,
      unreadCount: Number(inbox.unreadCount || 0),
      openActions: Number(inbox.unreadCount || 0) > 0 ? 1 : 0
    });
  });

  byTeam.forEach((team) => {
    const aggregate = eventIndex.teamAggregates.get(team.teamId);
    team.openActions = (aggregate?.openActions || 0) + (team.unreadCount > 0 ? 1 : 0);
  });

  return [...byTeam.values()].sort((a, b) => {
    const unreadDiff = Number(b.unreadCount > 0) - Number(a.unreadCount > 0);
    if (unreadDiff) return unreadDiff;
    return a.teamName.localeCompare(b.teamName);
  });
}

function getOpenFees(fees: ParentHomeFee[]) {
  return (Array.isArray(fees) ? fees : []).filter((fee) => {
    const status = String(fee.status || '').toLowerCase();
    if (status === 'paid' || status === 'canceled' || status === 'cancelled') return false;
    const balance = Number(fee.balanceDueCents);
    if (Number.isFinite(balance)) return balance > 0;
    return status === 'unpaid' || status === 'partial' || status === 'partially_paid';
  });
}

function dedupeEvents(events: ParentScheduleEvent[]) {
  const byId = new Map<string, ParentScheduleEvent>();
  events.forEach((event) => {
    const key = `${event.teamId}::${event.id}::${event.date.toISOString()}`;
    if (!byId.has(key)) byId.set(key, event);
  });
  return [...byId.values()];
}

function buildHomeEventIndex(events: ParentScheduleEvent[], now: Date): HomeEventIndex {
  const playerBuckets = new Map<string, {
    upcomingByKey: Map<string, ParentScheduleEvent>;
    rsvpNeeded: number;
    packetsReady: number;
    openAssignments: number;
  }>();
  const teamBuckets = new Map<string, {
    allByKey: Map<string, ParentScheduleEvent>;
    upcomingByKey: Map<string, ParentScheduleEvent>;
    openActions: number;
  }>();
  const feedGamesByKey = new Map<string, ParentScheduleEvent>();
  const upcomingByKey = new Map<string, ParentScheduleEvent>();
  const upcomingEventRows: ParentScheduleEvent[] = [];

  events.forEach((event) => {
    const teamBucket = getOrCreateTeamBucket(teamBuckets, event.teamId);
    const eventKey = getHomeEventDedupeKey(event);
    if (event.type === 'game' && !event.isCancelled && !feedGamesByKey.has(eventKey)) {
      feedGamesByKey.set(eventKey, event);
    }
    if (!teamBucket.allByKey.has(eventKey)) {
      teamBucket.allByKey.set(eventKey, event);
    }

    const playerBucket = event.childId
      ? getOrCreatePlayerBucket(playerBuckets, getPlayerAggregateKey(event.teamId, event.childId))
      : null;

    if (!isUpcomingHomeEvent(event, now)) {
      return;
    }

    upcomingEventRows.push(event);

    if (!upcomingByKey.has(eventKey)) {
      upcomingByKey.set(eventKey, event);
    }
    if (!teamBucket.upcomingByKey.has(eventKey)) {
      teamBucket.upcomingByKey.set(eventKey, event);
    }
    if (playerBucket && !playerBucket.upcomingByKey.has(eventKey)) {
      playerBucket.upcomingByKey.set(eventKey, event);
    }

    const openAssignments = event.assignmentClaimsHydrated === false
      ? 0
      : getOpenScheduleAssignments(event.assignments).length;
    const needsRsvp = event.myRsvpNoteHydrated !== false
      && event.isDbGame
      && !event.availabilityLocked
      && normalizeRsvpResponse(event.myRsvp) === 'not_responded'
      ? 1
      : 0;
    const packetReady = event.type === 'practice' && event.practiceHomePacketSummary ? 1 : 0;

    teamBucket.openActions += needsRsvp + Number(packetReady) + openAssignments;

    if (playerBucket) {
      playerBucket.rsvpNeeded += needsRsvp;
      playerBucket.packetsReady += Number(packetReady);
      playerBucket.openAssignments += openAssignments;
    }
  });

  const playerAggregates = new Map<string, HomePlayerAggregate>();
  playerBuckets.forEach((bucket, playerKey) => {
    playerAggregates.set(playerKey, {
      nextEvent: sortEventsByDate([...bucket.upcomingByKey.values()])[0] || null,
      rsvpNeeded: bucket.rsvpNeeded,
      packetsReady: bucket.packetsReady,
      openAssignments: bucket.openAssignments
    });
  });

  const teamAggregates = new Map<string, HomeTeamAggregate>();
  teamBuckets.forEach((bucket, teamId) => {
    teamAggregates.set(teamId, {
      nextEvent: sortEventsByDate([...bucket.upcomingByKey.values()])[0] || null,
      eventCount: bucket.allByKey.size,
      upcomingEventCount: bucket.upcomingByKey.size,
      openActions: bucket.openActions
    });
  });

  return {
    upcomingEventRows,
    upcomingEvents: sortEventsByDate([...upcomingByKey.values()]),
    feedGames: sortHomeFeedGames([...feedGamesByKey.values()], 20, now),
    playerAggregates,
    teamAggregates
  };
}

function getOrCreatePlayerBucket(
  buckets: Map<string, {
    upcomingByKey: Map<string, ParentScheduleEvent>;
    rsvpNeeded: number;
    packetsReady: number;
    openAssignments: number;
  }>,
  playerKey: string
) {
  if (!buckets.has(playerKey)) {
    buckets.set(playerKey, {
      upcomingByKey: new Map<string, ParentScheduleEvent>(),
      rsvpNeeded: 0,
      packetsReady: 0,
      openAssignments: 0
    });
  }
  return buckets.get(playerKey)!;
}

function getOrCreateTeamBucket(
  buckets: Map<string, {
    allByKey: Map<string, ParentScheduleEvent>;
    upcomingByKey: Map<string, ParentScheduleEvent>;
    openActions: number;
  }>,
  teamId: string
) {
  if (!buckets.has(teamId)) {
    buckets.set(teamId, {
      allByKey: new Map<string, ParentScheduleEvent>(),
      upcomingByKey: new Map<string, ParentScheduleEvent>(),
      openActions: 0
    });
  }
  return buckets.get(teamId)!;
}

function getPlayerAggregateKey(teamId: string, playerId: string) {
  return `${teamId}::${playerId}`;
}

function getHomeEventDedupeKey(event: ParentScheduleEvent) {
  return `${event.teamId}::${event.id}::${event.date.toISOString()}`;
}

function sortEventsByDate(events: ParentScheduleEvent[]) {
  return events.sort((a, b) => a.date.getTime() - b.date.getTime());
}

function getPlayerActionCount(player: Pick<ParentHomePlayer, 'rsvpNeeded' | 'packetsReady' | 'openAssignments' | 'unreadCount'>) {
  return player.rsvpNeeded + player.packetsReady + player.openAssignments + (player.unreadCount > 0 ? 1 : 0);
}

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof (value as { toDate?: unknown }).toDate === 'function') {
    const date = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatHomeActionDate(date: Date) {
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatHomeCurrency(value: number | string) {
  const cents = Number(value);
  if (!Number.isFinite(cents)) return 'Balance';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}
