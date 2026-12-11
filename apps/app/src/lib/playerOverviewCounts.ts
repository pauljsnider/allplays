// Overview counts for a player page. A player who just joined must not inherit the team's
// event history (#5421) or be credited with games they were never tracked in (#5387).

type StatRowLike = { stats?: Record<string, unknown> | null; participated?: boolean; timeMs?: number | null };
type EventLike = { date: Date };

export function toJoinDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === 'object') {
    const record = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof record.toDate === 'function') return toJoinDate(record.toDate());
    const seconds = typeof record.seconds === 'number' ? record.seconds : record._seconds;
    if (typeof seconds === 'number') return toJoinDate(new Date(seconds * 1000));
  }
  if (typeof value === 'string' || typeof value === 'number') return toJoinDate(new Date(value));
  return null;
}

function startOfLocalDay(date: Date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** Events on or after the day the player joined. Without a join date every event counts. */
export function countPlayerEventsSinceJoined(events: EventLike[], joinedAt: unknown) {
  const joined = toJoinDate(joinedAt);
  if (!joined) return { count: events.length, sinceJoined: false };
  const cutoff = startOfLocalDay(joined).getTime();
  return { count: events.filter((event) => event.date.getTime() >= cutoff).length, sinceJoined: true };
}

/** Games where the player actually has tracked stats or playing time. */
export function countTrackedStatRows(rows: StatRowLike[]) {
  return rows.filter((row) => {
    if (row.participated === true) return true;
    if (Number(row.timeMs || 0) > 0) return true;
    return Object.values(row.stats || {}).some((value) => Number.isFinite(Number(value)) && Number(value) !== 0);
  }).length;
}

export function formatPlayerEventsDetail(events: EventLike[], joinedAt: unknown) {
  const { count, sinceJoined } = countPlayerEventsSinceJoined(events, joinedAt);
  return sinceJoined ? `${count} since joining` : `${count} total`;
}

export function formatPlayerReportsDetail(rows: StatRowLike[]) {
  const tracked = countTrackedStatRows(rows);
  if (!tracked) return 'No tracked games yet';
  return `${tracked} recent game${tracked === 1 ? '' : 's'}`;
}
