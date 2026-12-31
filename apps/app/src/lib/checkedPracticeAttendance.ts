import type { PacketSession } from './authService';
import { checkedPracticeRead, has, instant, type PracticeDocument, type PracticeFields, type PracticeWire } from './adapters/checkedPracticeWire';
import { isTeamActive } from './adapters/legacyScheduleHelpers';
import { decodeInventory } from './parentPacketTransport';
import { buildStaffPracticeAttendance, expandSchedulePracticeOccurrences, isSharedScheduleTarget, type StaffPracticeAttendance } from './scheduleService';
import { evidence, trackerDirectStaff, trackerId, trackerTeam } from './scheduleTrackerInventory';

type Caller = Parameters<typeof checkedPracticeRead>[1];
type Value = PracticeFields[string];
type Selection = Readonly<{ teamId: string; eventId: string; childId?: string;
  selection?: Readonly<{ id: string; provenance: 'explicit' | 'verified' | 'stale' }> }>;

const pick = (fields: PracticeFields, keys: readonly string[]): PracticeFields =>
  Object.fromEntries(keys.filter(key => has(fields, key)).map(key => [key, fields[key]]));
const strings = (fields: PracticeFields, ...keys: string[]) => {
  for (const key of keys) evidence(!has(fields, key) || typeof fields[key].stringValue === 'string');
};
const booleans = (fields: PracticeFields, ...keys: string[]) => {
  for (const key of keys) evidence(!has(fields, key) || typeof fields[key].booleanValue === 'boolean');
};
const map = (value?: Value) => {
  evidence(value === undefined || value.mapValue);
  return value?.mapValue?.fields ?? {};
};
const array = (value?: Value) => {
  evidence(value === undefined || value.arrayValue);
  return value?.arrayValue?.values ?? [];
};

async function manager(wire: PracticeWire, uid: string, teamId: string) {
  const token = await wire.token();
  const team = await wire.exact('teams', teamId);
  if (!team) return { allowed: false, evidence: null };
  const data = decodeInventory(pick(team.fields, ['ownerId', 'ownerEmail', 'ownerEmailLower', 'adminEmails', 'status', 'active', 'archived']));
  trackerTeam(data);
  if (!isTeamActive(data)) return { allowed: false, evidence: data };
  if (trackerDirectStaff(data, uid, wire.facts(token))) return { allowed: true, evidence: data };
  const profile = await wire.exact('users', uid);
  if (profile) booleans(profile.fields, 'isAdmin');
  return { allowed: profile?.fields.isAdmin?.booleanValue === true, evidence: [data, profile?.fields.isAdmin ?? null] };
}

const DAY = 86400000;
const days = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
type RecurringPractice = {
  date?: unknown; recurrence?: Record<string, unknown>; exDates?: string[];
};
const asDate = (value: unknown) => value instanceof Date ? new Date(value) :
  value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function' ? value.toDate() as Date :
  new Date(typeof value === 'string' || typeof value === 'number' ? value : NaN);

export async function occurrenceMatches(master: RecurringPractice, masterId: string, key: string, check: () => void) {
  const start = asDate(master.date), { freq, interval, byDays = [], until, count } = master.recurrence ?? {};
  evidence(Number.isFinite(+start) && (freq === 'daily' || freq === 'weekly') &&
    Array.isArray(byDays) && byDays.every(day => days.includes(day)) &&
    (interval === undefined || (Number.isFinite(Number(interval)) && ['number', 'string'].includes(typeof interval))) &&
    (count === undefined || (Number.isSafeInteger(count) && Number(count) >= 0)) &&
    (master.exDates === undefined || (Array.isArray(master.exDates) && master.exDates.every(date => typeof date === 'string'))));
  const local = new Date(key + 'T00:00:00');
  const dateKey = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
  if (dateKey(local) !== key || master.exDates?.includes(key)) return false;
  local.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds());
  if (local < start) return false;
  const end = until === undefined ? null : asDate(until);
  if (end) {
    evidence(Number.isFinite(+end));
    if (+end % DAY === 0) end.setTime(+new Date(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate(), 23, 59, 59, 999));
    else if (end.getHours() + end.getMinutes() + end.getSeconds() + end.getMilliseconds() === 0)
      end.setHours(23, 59, 59, 999);
    if (local > end) return false;
  }
  const now = Date.now();
  const windowStart = now - 14 * DAY;
  const inWindow = +local >= windowStart && +local <= now + 180 * DAY;
  if (inWindow) {
    // The display expander also precounts old occurrences synchronously. Don't
    // run that potentially long scan; use the cooperative calculation below.
    if (!count || now - +start < 366 * DAY) {
      const game = { ...master, id: masterId, isSeriesMaster: true } as Parameters<typeof expandSchedulePracticeOccurrences>[0];
      return expandSchedulePracticeOccurrences(game).some((row) =>
        row.id === masterId + '__' + key && row.instanceDate === key);
    }
  }
  const bucket = (date: Date) => Math.floor(+date / DAY);
  const intervalDays = Math.max(1, Number(interval) || 1);
  const matches = (date: Date) => {
    const diff = bucket(date) - bucket(start);
    const week = Math.floor((diff - date.getDay() + start.getDay()) / 7);
    return freq === 'daily' ? diff >= 0 && diff % intervalDays === 0 :
      diff >= 0 && week >= 0 && week % intervalDays === 0 &&
      (byDays.length ? byDays.includes(days[date.getDay()]) : date.getDay() === start.getDay());
  };
  if (inWindow && start.getTime() < windowStart && freq === 'weekly') {
    // Match the first visible cursor of the shared reader before checking an
    // old count-bounded series. This can skip the first partial interval.
    const first = new Date(windowStart);
    first.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds());
    const weeks = Math.floor((bucket(first) - bucket(start) - first.getDay() + start.getDay()) / 7);
    const offset = ((weeks % intervalDays) + intervalDays) % intervalDays;
    if (offset) first.setDate(first.getDate() + (intervalDays - offset) * 7);
    if (local < first) return false;
  }
  if (!matches(local)) return false;
  if (count) for (let cursor = new Date(start), ordinal = 0, i = 0; cursor < local; cursor.setDate(cursor.getDate() + 1)) {
    if (matches(cursor) && ++ordinal >= Number(count)) return false;
    if (++i % 1024 === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      check();
    }
  }
  return true;
}

const conflict = Object.freeze({ status: 'conflict' } as const);
const notManager = Object.freeze({ status: 'not-manager' } as const);
const unlinked = Object.freeze({ status: 'unlinked' } as const);
async function selection(wire: PracticeWire, input: Selection) {
  const { eventId, selection: pin } = input;
  let event = await wire.exact('games', eventId);
  const single = !!event;
  let dateKey: string | undefined;
  if (!event) {
    const suffix = /^(.*)__(\d{4}-\d\d-\d\d)$/su.exec(eventId);
    if (!suffix || !trackerId(suffix[1])) return { result: conflict };
    dateKey = suffix[2];
    event = await wire.exact('games', suffix[1]);
    if (!event) return { result: conflict };
  }
  const data = event.fields;
  strings(data, 'type', 'practiceSessionId', 'eventId', 'calendarEventUid', 'uid');
  evidence(!data.sharedScheduleId || has(data.sharedScheduleId, 'nullValue') || typeof data.sharedScheduleId.stringValue === 'string');
  booleans(data, 'isSeriesMaster', 'isSharedGame');
  if (data.type?.stringValue !== 'practice' || !!data.isSeriesMaster?.booleanValue === single ||
      isSharedScheduleTarget(event.id, key => {
        const value = data[key];
        // Only null, empty strings and the boolean flag have special marker semantics.
        return !value || has(value, 'nullValue') ? undefined : value.stringValue ?? value.booleanValue ?? value;
      })) return { result: conflict };
  if (dateKey) {
    const recurrence = map(data.recurrence);
    const master = {
      ...decodeInventory(pick(data, ['date', 'exDates'])),
      recurrence: decodeInventory(pick(recurrence, ['freq', 'interval', 'byDays', 'until', 'count']))
    } as RecurringPractice;
    if (!await occurrenceMatches(master, event.id, dateKey, wire.check)) return { result: conflict };
  }
  const saved = data.practiceSessionId?.stringValue;
  if ((saved !== undefined && !trackerId(saved)) || pin?.provenance === 'stale' || (pin && saved !== undefined && saved !== pin.id))
    return { result: conflict };
  const aliases = single ? [...new Set(['eventId', 'calendarEventUid', 'uid'].map(key => data[key]?.stringValue)
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && id !== eventId))] : [];
  const link: unknown[] = [event.name, event.version, saved, pin];
  const explicit = pin?.id ?? saved;
  let chosen: PracticeDocument | undefined;
  if (!explicit) {
    const canonical = await wire.all('practiceSessions', eventId);
    chosen = canonical[0];
    link.push(canonical.map(row => [row.name, row.fields.eventId?.stringValue]));
    if (!chosen) {
      const candidates: PracticeDocument[] = [];
      for (const alias of aliases) candidates.push(...await wire.all('practiceSessions', alias));
      if (candidates.length > 1) return { result: conflict };
      chosen = candidates[0];
      if (!chosen) return { result: unlinked, link };
    }
  }
  const target = explicit ?? chosen?.id;
  evidence(target);
  const session = await wire.exact('practiceSessions', target);
  if (!session) return { result: conflict };
  strings(session.fields, 'eventId');
  const linked = session.fields.eventId?.stringValue;
  if ((linked !== eventId && !aliases.includes(linked ?? '')) ||
      (chosen && (chosen.name !== session.name || chosen.version !== session.version ||
        chosen.fields.eventId?.stringValue !== linked))) return { result: conflict };
  return { session, link: [...link, session.name, linked] };
}

const rosterStrings = ['name', 'displayName', 'playerName', 'status'] as const;
const numbers = ['number', 'num', 'jerseyNumber', 'playerNumber'] as const;

function modelFor(input: Selection, session: PracticeDocument, roster: PracticeDocument[]) {
  const raw = pick(session.fields, ['attendance', 'attendancePlayers', 'aiContext']);
  const attendance = map(raw.attendance), ai = map(raw.aiContext);
  if (raw.attendancePlayers) {
    const total = raw.attendancePlayers.integerValue ?? raw.attendancePlayers.doubleValue;
    evidence(total !== undefined && Number.isSafeInteger(Number(total)) && Number(total) >= 0);
  }
  const marked = new Set<string>(), zero = new Set<string>();
  const players = array(attendance.players).map(row => {
    const data = map(row), id = data.playerId?.stringValue;
    evidence(trackerId(id) && !marked.has(id));
    marked.add(id);
    strings(data, 'status');
    evidence(!data.note || typeof data.note.stringValue === 'string' || has(data.note, 'nullValue'));
    const checkIn = data.checkedInAt;
    const number = checkIn?.integerValue ?? checkIn?.doubleValue;
    evidence(!checkIn || has(checkIn, 'nullValue') || checkIn.timestampValue || checkIn.stringValue !== undefined ||
      (number !== undefined && Number.isFinite(Number(number))));
    if (number !== undefined && Number(number) === 0) zero.add(id);
    const checkedInAt = checkIn?.timestampValue ? instant(checkIn.timestampValue) :
      typeof number === 'string' && Number.isSafeInteger(Number(number)) ? Number(number) : number ?? checkIn?.stringValue;
    return { ...decodeInventory(pick(data, ['status', 'note'])), playerId: id, checkedInAt };
  });
  const projectedRoster = roster.map(row => {
    const data = row.fields;
    strings(data, ...rosterStrings);
    booleans(data, 'active', 'archived');
    const normalized = decodeInventory(pick(data, [...rosterStrings, 'active', 'archived']));
    for (const key of numbers) if (has(data, key)) {
      const value = data[key], number = value.integerValue ?? value.doubleValue;
      evidence(has(value, 'nullValue') || value.stringValue !== undefined || (number !== undefined && Number.isFinite(Number(number))));
      if (!has(value, 'nullValue')) normalized[key] = value.stringValue ?? String(Number(number) === 0 ? 0 : number);
    }
    return { ...normalized, id: row.id };
  });
  const model = buildStaffPracticeAttendance({ id: session.id, attendance: { players } }, projectedRoster, { id: input.eventId, teamId: input.teamId });
  for (const player of model.players) if (zero.has(player.playerId)) player.checkedInAt = 0;
  return { model, raw: { attendance: raw.attendance, attendancePlayers: raw.attendancePlayers,
    aiContext: raw.aiContext === undefined ? undefined : pick(ai, ['presentPlayerIds', 'attendanceSummary']) },
    membership: model.players.map(player => player.playerId).sort() };
}

function tag(value: unknown, key?: string): unknown {
  if (key === 'doubleValue' && (Object.is(value, -0) || value === '-0')) return ['negative-zero'];
  if (key === 'timestampValue' && typeof value === 'string') return ['timestamp', instant(value)];
  if (Array.isArray(value)) return ['array', value.map(entry => tag(entry))];
  if (value && typeof value === 'object') return ['object', Object.keys(value).sort()
    .map(k => [k, tag((value as Record<string, unknown>)[k], k)])];
  return [typeof value, value];
}
const compare = (value: unknown) => JSON.stringify(tag(value));
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
// Only the original frozen editor model owns this evidence. It is not part of
// the UI/AI payload and is never serialized or recovered from enumerable fields.
const baselines = new WeakMap<StaffPracticeAttendance, Readonly<object>>();

export async function proveCheckedPracticeManager(original: PacketSession, caller: Caller, teamId: string) {
  const result = await open(original, caller, { teamId, eventId: '' }, true);
  if (!result) return undefined;
  const { status } = result;
  return { status: status === 'ready' || status === 'not-manager' ? status : 'unavailable' } as const;
}

export function openCheckedPracticeAttendance(original: PacketSession, caller: Caller, input: Selection) {
  const { teamId, eventId, childId, selection } = input;
  const captured = Object.freeze({ teamId, eventId, childId,
    selection: selection && Object.freeze({ id: selection.id, provenance: selection.provenance }) });
  return open(original, caller, captured, false);
}

function open(original: PacketSession, caller: Caller, input: Selection, proofOnly: boolean) {
  return checkedPracticeRead(original, caller, input.teamId, async wire => {
    evidence(proofOnly || (trackerId(input.eventId) && (input.childId === undefined || trackerId(input.childId)) &&
      (input.selection === undefined || (trackerId(input.selection.id) && ['explicit', 'verified', 'stale'].includes(input.selection.provenance)))));
    const prove = () => manager(wire, original.uid, input.teamId);
    async function pass() {
      const proof = await prove();
      if (!proof.allowed) return { result: notManager, proof };
      if (proofOnly) return { result: { status: 'ready' } as const, proof };
      const chosen = await selection(wire, input);
      if (!chosen.session) return { result: chosen.result, proof, link: chosen.link };
      const { session, link } = chosen;
      const { model, raw, membership } = modelFor(input, session, await wire.all('players'));
      return { proof, link, model, raw, membership, version: session.version };
    }
    if (original.sdk) await wire.barrier();
    const first = await pass();
    let current = first;
    if (original.sdk) {
      await wire.barrier();
      current = await pass();
      // The latest version is retained, but unrelated session writes are not
      // attendance differences. A discovered winner must still agree per pass.
      evidence(compare({ ...first, version: undefined }) === compare({ ...current, version: undefined }));
    }
    if (current.proof.allowed) evidence(compare(await prove()) === compare(current.proof));
    await wire.confirmCredential();
    wire.check();
    if (!current.model) return current.result;
    const model = freeze(current.model);
    baselines.set(model, Object.freeze({ original, baseline: freeze({ project: wire.project, input, link: current.link, membership: current.membership,
      raw: current.raw, version: current.version, identity: { uid: original.uid, epoch: original.epoch,
        generation: original.generation, provider: original.provider, sdk: !!original.sdk } }) }));
    return { status: 'ready', model } as const;
  });
}
