import { assertPacketSession, type PacketSession } from './authService';
import { loadScopedParentPracticePacket } from './scheduleService';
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

// Only for reads of a current publication. Empty rows project the same drills
// with no completion I/O or mark binding. Preparation and confirmation stay strict.
export async function readPublishedPractice(event: ParentScheduleEvent, rows: ParentScheduleEvent[], session: PacketSession, scope: 'selected' | 'family' = 'selected') {
  try {
    return scope === 'family'
      ? await loadScopedParentPracticePacket(event, rows, session.uid, scope)
      : await loadScopedParentPracticePacket(event, rows, session.uid);
  } catch (error) {
    assertPacketSession(session);
    if (!rows.length) throw error;
    const drills = await loadScopedParentPracticePacket(event, [], session.uid);
    return drills && { ...drills, statusUnavailable: true };
  }
}
