// Stat columns are not team scores: signed fractions are valid saved totals.
export function normalizeStandardTrackerStatValue(value: unknown): number {
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}
