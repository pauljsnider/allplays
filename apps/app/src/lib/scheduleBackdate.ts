function isValidDate(value: Date | string | number | null | undefined) {
  const date = value instanceof Date ? value : new Date(value || '');
  return !Number.isNaN(date.getTime());
}

export type ScheduleBackdateWarning = { key: string; message: string };

// A start time already in the past is usually a typo. Warn and ask for a second click instead of
// silently creating an event families can never act on (#5366).
export function getScheduleBackdateWarning(
  kind: 'practice' | 'game',
  startDate: Date | string | number | null | undefined,
  now: Date = new Date()
): ScheduleBackdateWarning | null {
  if (!isValidDate(startDate)) return null;
  const start = startDate instanceof Date ? startDate : new Date(startDate as string | number);
  if (start.getTime() >= now.getTime()) return null;
  const when = start.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return {
    key: `${kind}:${start.getTime()}`,
    message: `This ${kind} starts in the past (${when}). Families won't get an upcoming ${kind} to plan around or RSVP to. Check the date, or create it anyway to record it.`
  };
}
