import type { ParentScheduleEvent } from './scheduleLogic';

export function countUpcomingTeamScheduleEvents(scheduleEvents: ParentScheduleEvent[], teamId: string, now = Date.now()) {
  const identities = new Set<string>();
  for (const event of scheduleEvents) {
    if (
      event.teamId !== teamId
      || !event.id
      || !event.date
      || event.isCancelled
      || event.status?.toLowerCase() === 'completed'
      || event.date.getTime() < now - 3 * 60 * 60 * 1000
    ) continue;
    identities.add(`${event.id}:${event.date.getTime()}`);
  }
  return identities.size;
}
