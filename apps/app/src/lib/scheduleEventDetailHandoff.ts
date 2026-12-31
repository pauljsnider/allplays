import type { ParentScheduleLoadResult } from './scheduleService';

type ScheduleEventDetailHandoff = {
  userId: string;
  teamId: string;
  eventId: string;
  sharedGamePath: string;
  result: ParentScheduleLoadResult;
};

let pendingHandoff: ScheduleEventDetailHandoff | null = null;

export function storeScheduleEventDetailHandoff(
  userId: string,
  teamId: string,
  eventId: string,
  result: ParentScheduleLoadResult,
  sharedGamePath = ''
) {
  pendingHandoff = { userId, teamId, eventId, result, sharedGamePath: sharedGamePath.trim() };
}

export function consumeScheduleEventDetailHandoff(userId: string, teamId: string, eventId: string, sharedGamePath = '') {
  const handoff = pendingHandoff;
  pendingHandoff = null;

  if (
    !handoff
    || handoff.userId !== userId
    || handoff.teamId !== teamId
    || handoff.eventId !== eventId
    || handoff.sharedGamePath !== sharedGamePath.trim()
  ) {
    return null;
  }

  return handoff.result;
}

export function peekScheduleEventDetailHandoff(userId: string, teamId: string, eventId: string, sharedGamePath = '') {
  if (
    !pendingHandoff
    || pendingHandoff.userId !== userId
    || pendingHandoff.teamId !== teamId
    || pendingHandoff.eventId !== eventId
    || pendingHandoff.sharedGamePath !== sharedGamePath.trim()
  ) {
    return null;
  }

  return pendingHandoff.result;
}

export function clearScheduleEventDetailHandoffForTest() {
  pendingHandoff = null;
}
