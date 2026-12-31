import type { PracticeSettlement } from './adapters/checkedPracticeWire';

export type SaveKeys = readonly [string, string];
export const saveKeys = (project: string, teamId: string, eventId: string, sessionId: string): SaveKeys =>
  [JSON.stringify([project, teamId, 'practice', eventId]), JSON.stringify([project, teamId, 'session', sessionId])];

type Target = { project: string; teamId: string; eventId: string; sessionId: string };
export type Attempt = {
  keys: SaveKeys; target: Target;
  pin?: Readonly<{ id: string; provenance: 'explicit' | 'verified' | 'stale' }>; baseline: string; intent: string; link: string; membership: string;
  version?: string; settlement?: PracticeSettlement; check?: symbol;
};
const locks = new Map<string, Attempt>();
const generations = new Map<string, number>();
let revision = 0;
export const currentRevision = () => revision;
export const validSince = (keys: SaveKeys, since: number) => keys.every(key => (generations.get(key) ?? 0) <= since);
export const generation = (keys: SaveKeys) => keys.map(key => generations.get(key));
export const unchanged = (keys: SaveKeys, prior: ReturnType<typeof generation>) =>
  keys.every((key, index) => generations.get(key) === prior[index]);

export const owns = (attempt: Attempt) => attempt.keys.every(key => locks.get(key) === attempt);
export function reserve(attempt: Attempt) {
  if (attempt.keys.some(key => locks.has(key))) return false;
  for (const key of attempt.keys) locks.set(key, attempt);
  return true;
}
export function release(attempt: Attempt, invalidate = false) {
  if (!owns(attempt)) return;
  for (const key of attempt.keys) {
    locks.delete(key);
    if (invalidate) generations.set(key, ++revision);
  }
}
export const findAttempt = (project: string, teamId: string, eventId: string) =>
  locks.get(saveKeys(project, teamId, eventId, '')[0]);

// This handler captures only opaque attempt state, never credentials or a draft.
export const recordSettlement = (attempt: Attempt) => (settlement: PracticeSettlement) => {
  if (owns(attempt)) attempt.settlement = settlement;
};

export type Observation = {
  time: string; version?: string; raw?: string; link?: string; membership?: string;
};
export function decision(attempt: Attempt, first: Observation, last: Observation) {
  const { version: v, settlement: outcome } = attempt;
  if (!v || !outcome) return 'unresolved';
  const a = outcome.kind === 'acknowledged' ? outcome.version : undefined;
  const w = last.version;
  if ([first.time, last.time].some(time => time < v || (a && time < a))) return 'unresolved';
  if (!w) return [first.time, last.time].every(time => time > v && (!a || time > a)) ? 'conflict' : 'unresolved';
  if (w < v || (a && w < a) || (w === v && (last.raw !== attempt.baseline || outcome.kind === 'unknown')))
    return 'unresolved';
  // An acknowledged version represents exactly this write, not a subsequent reversal.
  if (w === a && last.raw !== attempt.intent) return 'unresolved';
  if (last.link !== attempt.link || last.membership !== attempt.membership) return 'conflict';
  if (last.raw === attempt.intent && w > v) return outcome.kind === 'rejected' ? 'conflict' : 'saved';
  if (last.raw !== attempt.baseline || a) return 'conflict';
  return outcome.kind === 'rejected' ? 'retryable' : 'unresolved';
}
