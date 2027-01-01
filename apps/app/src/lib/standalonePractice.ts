import type { ParentScheduleEvent } from './scheduleLogic';

// Only the current detail can supply drills. An incomplete schedule cannot
// establish completion scope, even when the stored session itself is present.
export function standalonePublication(anchor: ParentScheduleEvent, events: ParentScheduleEvent[]) {
  const session = anchor.practiceSessionId;
  if (!session || anchor.sourceType !== 'practice-session') return;
  const rows = events.filter(row => row.teamId === anchor.teamId && row.id === anchor.id);
  if (!rows.length || !rows.every(row => row.type === 'practice' && row.sourceType === 'practice-session' &&
      !row.isDbGame && !row.isImported && row.practiceSessionId === session &&
      row.practiceHomePacketSummary && row.practiceHomePacket)) return;
  return rows[0];
}
