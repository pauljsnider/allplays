import { firebaseAuth, type PacketSession } from './authService';
import { hashDiamondValue } from './diamondScorebook/canonical';
import { currentRevision, decision, findAttempt, generation, owns, recordSettlement, release, reserve, saveKeys, unchanged, validSince,
  type Attempt, type SaveKeys } from './checkedPracticeSave';
import { checkPracticeCaller, checkedPracticeRead, has, instant, type PracticeDocument, type PracticeFields, type PracticeWire } from './adapters/checkedPracticeWire';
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
async function selection(wire: PracticeWire, input: Selection, expected?: string, exact?: { session: PracticeDocument | null }) {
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
  if (expected !== undefined && target !== expected) return { result: conflict };
  const session = exact ? exact.session : await wire.exact('practiceSessions', target);
  if (expected && chosen) evidence(session && chosen.name === session.name && chosen.version === session.version &&
    chosen.fields.eventId?.stringValue === session.fields.eventId?.stringValue);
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

function rawAttendance(session: PracticeDocument) {
  const raw = pick(session.fields, ['attendance', 'attendancePlayers', 'aiContext']);
  map(raw.attendance);
  const ai = map(raw.aiContext);
  return { attendance: raw.attendance, attendancePlayers: raw.attendancePlayers,
    aiContext: raw.aiContext === undefined ? undefined : pick(ai, ['presentPlayerIds', 'attendanceSummary']) };
}

function modelFor(input: Selection, session: PracticeDocument, roster: PracticeDocument[]) {
  const raw = rawAttendance(session);
  const attendance = map(raw.attendance);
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
  return { model, raw,
    membership: model.players.map(player => player.playerId).sort() };
}

function tag(value: unknown, key?: string): unknown {
  if (key === 'nullValue' && (value === null || value === 'NULL_VALUE')) return ['null'];
  if (key === 'doubleValue' && (Object.is(value, -0) || value === '-0')) return ['negative-zero'];
  if (key === 'timestampValue' && typeof value === 'string') return ['timestamp', instant(value)];
  if (Array.isArray(value)) return ['array', value.map(entry => tag(entry))];
  if (value && typeof value === 'object') return ['object', Object.keys(value).sort()
    .map(k => [k, tag((value as Record<string, unknown>)[k], k)])];
  return [typeof value, value];
}
const compare = (value: unknown) => JSON.stringify(tag(value));
const digest = (value: unknown) => hashDiamondValue(compare(value));
function canonicalValue(value: Value): Value {
  if (value.mapValue) return { mapValue: { fields: Object.fromEntries(Object.entries(map(value))
    .map(([key, leaf]) => [key, canonicalValue(leaf)])) } };
  if (value.arrayValue) return { arrayValue: { values: array(value).map(canonicalValue) } };
  return value;
}
type Raw = ReturnType<typeof rawAttendance>;
const rawDigest = ({ attendance, attendancePlayers, aiContext }: Raw) => digest({
  attendance: attendance && canonicalValue(attendance), attendancePlayers,
  aiContext: aiContext && canonicalValue({ mapValue: { fields: aiContext } })
});
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
// Only the original frozen editor model owns this evidence. It is not part of
// the UI/AI payload and is never serialized or recovered from enumerable fields.
type Baseline = { project: string; input: Selection; link: unknown[]; membership: string[]; raw: Raw };
type Binding = { original: PacketSession; caller: Caller; baseline: Baseline; keys: SaveKeys; stamp: ReturnType<typeof generation> };
const baselines = new WeakMap<StaffPracticeAttendance, Binding>();
const ready = { status: 'ready' } as const;
const unavailable = { status: 'unavailable' } as const;
const invalid = { status: 'invalid' } as const;
const busy = { status: 'busy' } as const;
const unresolved = { status: 'unresolved' } as const;

function bind(original: PacketSession, caller: Caller, baseline: Baseline, model: StaffPracticeAttendance) {
  const { project, input } = baseline;
  const keys = saveKeys(project, input.teamId, input.eventId, model.sessionId);
  freeze(model);
  baselines.set(model, { original, caller, baseline: freeze(baseline), keys, stamp: generation(keys) });
  return { status: 'ready', model } as const;
}

async function passes(wire: PracticeWire, original: PacketSession, input: Selection, proofOnly: boolean,
  expected?: string, readback = false) {
  const prove = () => manager(wire, original.uid, input.teamId);
  async function pass() {
    if (original.sdk) await wire.barrier();
    const proof = await prove();
    if (!proof.allowed) return { result: notManager, proof };
    if (proofOnly) return { result: ready, proof };
    let time: string | undefined;
    const exact = readback && expected ? {
      session: await wire.exact('practiceSessions', expected, value => { time = value; })
    } : undefined;
    const chosen = await selection(wire, input, expected, exact);
    if (!chosen.session && !readback) return { result: chosen.result, proof, link: chosen.link };
    const roster = await wire.all('players');
    const session = exact ? exact.session : chosen.session;
    const projected = session && modelFor(input, session, roster);
    const raw = projected && rawDigest(projected.raw);
    const membership = digest(projected?.membership ?? (exact && expected ?
      modelFor(input, { id: expected, name: '', version: '', fields: {} }, roster).membership : []));
    const link = chosen.session ? digest(chosen.link) : undefined;
    return { result: chosen.result, proof, link: chosen.link, projected, version: session?.version,
      observation: time === undefined ? undefined : { time, version: session?.version, raw: raw || undefined, link, membership } };
  }
  const first = await pass();
  const current = original.sdk || expected ? await pass() : first;
  if (readback && first.observation && current.observation) {
    const stable = ({ time: _time, ...rest }: NonNullable<typeof first.observation>) => rest;
    evidence(compare(stable(first.observation)) === compare(stable(current.observation)) &&
      compare(first.proof) === compare(current.proof) && first.result?.status === current.result?.status);
  } else {
    const stable = (pass: typeof first) => ({ ...pass, version: undefined,
      projected: pass.projected && { ...pass.projected, raw: rawDigest(pass.projected.raw) } });
    evidence(compare(stable(first)) === compare(stable(current)));
  }
  if (current.proof.allowed) evidence(compare(await prove()) === compare(current.proof));
  await wire.confirmCredential();
  wire.check();
  return { ...current, first: first.observation };
}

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

async function open(original: PacketSession, caller: Caller, input: Selection, proofOnly: boolean) {
  const scope = { ...caller }, openedAt = currentRevision();
  const read = await checkedPracticeRead(original, scope, input.teamId, async wire => {
    evidence(proofOnly || (trackerId(input.eventId) && (input.childId === undefined || trackerId(input.childId)) &&
      (input.selection === undefined || (trackerId(input.selection.id) && ['explicit', 'verified', 'stale'].includes(input.selection.provenance)))));
    return { current: await passes(wire, original, input, proofOnly), project: wire.project };
  });
  if (!read || 'status' in read) return read;
  if (!live(original, scope, read.project, scope.deadline)) return undefined;
  const { current, project } = read;
  if (!current.projected || !current.link) return current.result ?? unavailable;
  if (!validSince(saveKeys(project, input.teamId, input.eventId, current.projected.model.sessionId), openedAt)) return conflict;
  return bind(original, scope, { project, input, link: current.link, raw: current.projected.raw, membership: current.projected.membership }, current.projected.model);
}

type Target = Readonly<{ teamId: string; eventId: string; sessionId?: string; childId?: string }>;
type Changes = Target & { source: 'schedule' | 'confirmed-ai'; changes: readonly {
  playerId: string; status: 'present' | 'late' | 'absent' | 'not_marked'; note?: string | null;
}[] };
type Work = { binding: Binding; patch: PracticeFields; attempt: Attempt };
type Retry = Readonly<object>;
const retryHandles = new WeakMap<Retry, { work: Work; stamp: Binding['stamp'] }>();
// Only the originating scope can retrieve its draft. Neither key in the lock
// table owns this material, and retiring the scope does not release its locks.
const drafts = new WeakMap<AbortSignal, WeakMap<Attempt, Work>>();
const integer = (value: number) => ({ integerValue: String(value) });
const mapValue = (fields: PracticeFields): Value => ({ mapValue: { fields } });
const arrayValue = (values: Value[]): Value => ({ arrayValue: { values } });
const nil = { nullValue: 'NULL_VALUE' } as const;
const statuses = ['present', 'late', 'absent'] as const;
const own = (object: object, ...keys: string[]) => keys.every(key => has(object, key));
const plain = (value: unknown) => !!value && Object.getPrototypeOf(value) === Object.prototype;
const bounded = (caller: Caller): Caller => ({ ...caller, deadline: Math.min(caller.deadline, Date.now() + 15000) });
function live(original: PacketSession, caller: Caller, project: string, deadline = Infinity) {
  try {
    checkPracticeCaller(original, caller, project, deadline);
    return true;
  } catch { return false; }
}

function patchFor(model: StaffPracticeAttendance, baseline: Baseline, input: Changes) {
  const raw = baseline.raw, attendance = map(raw.attendance);
  const summary = { ...map(raw.aiContext?.attendanceSummary) };
  const players = new Map(model.players.map(row => [row.playerId, row]));
  const { source, changes } = input;
  evidence(own(input, 'source', 'changes', 'teamId', 'eventId', 'sessionId') &&
    (source === 'schedule' || source === 'confirmed-ai') && Array.isArray(changes) && changes.length);
  const edits = new Map<string, Changes['changes'][number]>();
  for (const [index, row] of changes.entries()) {
    evidence(has(changes, String(index)) && plain(row) && own(row, 'playerId', 'status') &&
      players.has(row.playerId) && !edits.has(row.playerId) &&
      (statuses.some(status => status === row.status) || (source === 'confirmed-ai' && row.status === 'not_marked')) &&
      !['teamId', 'eventId', 'sessionId', 'childId', 'source'].some(key => has(row, key)));
    evidence(!has(row, 'note') || row.note === null || typeof row.note === 'string');
    edits.set(row.playerId, { playerId: row.playerId, status: row.status, ...(has(row, 'note') ? { note: row.note } : {}) });
  }
  let now = Date.now();
  while ([attendance.editedAt, attendance.updatedAt].some(value =>
    value?.timestampValue && instant(value.timestampValue) === instant(new Date(now).toISOString()))) now++;
  const stamp = { timestampValue: new Date(now).toISOString() };
  function change(id: string, edit: Changes['changes'][number], previous?: PracticeFields) {
    const player = players.get(id)!;
    const row: PracticeFields = previous ?? { playerId: { stringValue: id }, displayName: { stringValue: player.displayName },
      playerNumber: player.playerNumber == null ? nil : { stringValue: player.playerNumber } };
    const check = row.checkedInAt, epoch = check?.integerValue ?? check?.doubleValue, date = check?.stringValue;
    const empty = !check || has(check, 'nullValue') || date?.trim() === '';
    evidence(empty || check.timestampValue || (epoch !== undefined && Number.isFinite(Number(epoch))) ||
      (date !== undefined && Number.isFinite(Date.parse(date))));
    if (edit.status === 'not_marked') return undefined;
    return mapValue({ ...row, status: { stringValue: edit.status },
      checkedInAt: edit.status === 'absent' ? nil : empty ? stamp : check!,
      ...(has(edit, 'note') ? { note: edit.note ? { stringValue: edit.note } : nil } : {}) });
  }
  const next: Value[] = [];
  for (const original of array(attendance.players)) {
    const row = map(original), id = row.playerId.stringValue!, edit = edits.get(id);
    evidence(statuses.some(status => status === row.status?.stringValue));
    const value = edit ? change(id, edit, row) : original;
    edits.delete(id);
    if (value) next.push(value);
  }
  for (const [id, edit] of edits) {
    const value = change(id, edit);
    if (value) next.push(value);
  }
  const totals = { present: 0, late: 0, absent: 0 }, present: Value[] = [];
  for (const value of next) {
    const row = map(value), status = row.status.stringValue as keyof typeof totals;
    totals[status]++;
    if (status !== 'absent') present.push(row.playerId);
  }
  for (const key of statuses) summary[key] = integer(totals[key]);
  if (has(summary, 'checkedIn')) summary.checkedIn = integer(present.length);
  if (has(summary, 'total')) summary.total = integer(next.length);
  const fields = { players: arrayValue(next), rosterSize: integer(Math.max(players.size, next.length)),
    checkedInCount: integer(present.length), editedAt: stamp, updatedAt: stamp };
  const aiContext = { presentPlayerIds: arrayValue(present), attendanceSummary: mapValue(summary) };
  const attendancePlayers = integer(present.length);
  return { patch: { attendance: mapValue(fields), attendancePlayers, aiContext: mapValue(aiContext), updatedAt: stamp },
    intent: rawDigest({ attendance: mapValue({ ...attendance, ...fields }), attendancePlayers, aiContext }) };
}

export function submitCheckedPracticeAttendance(original: PacketSession, caller: Caller, model: StaffPracticeAttendance, input: Changes) {
  const binding = baselines.get(model);
  if (!binding) return Promise.resolve(invalid);
  const { baseline, keys } = binding, { project, input: scope } = baseline;
  if (original !== binding.original || !live(original, binding.caller, project) ||
      !live(original, caller, project, caller.deadline)) return Promise.resolve(undefined);
  if (!unchanged(keys, binding.stamp) || !plain(input) || input.teamId !== scope.teamId || input.eventId !== scope.eventId ||
      input.childId !== scope.childId || input.sessionId !== model.sessionId) return Promise.resolve(invalid);
  try {
    const { patch, intent } = patchFor(model, baseline, input);
    const target = { project, teamId: scope.teamId, eventId: scope.eventId, sessionId: model.sessionId };
    const attempt: Attempt = { target, keys, pin: scope.selection, baseline: rawDigest(baseline.raw), intent,
      link: digest(baseline.link), membership: digest(baseline.membership) };
    return submit(original, bounded(caller), { binding, patch, attempt }, () => baselines.delete(model));
  } catch { return Promise.resolve(invalid); }
}

async function submit(original: PacketSession, caller: Caller, work: Work, consume: () => void) {
  const { attempt, binding, patch } = work, { target } = attempt;
  if (!reserve(attempt)) return busy;
  const guarded = { ...caller, isCurrent: () => caller.isCurrent() && owns(attempt) &&
    live(original, binding.caller, target.project) };
  const outcome = await checkedPracticeRead(original, guarded, target.teamId, async wire => {
    const current = await passes(wire, original, binding.baseline.input, false, target.sessionId);
    if (current.result === notManager) return notManager;
    if (!current.projected || !current.version || digest(current.link) !== attempt.link ||
        digest(current.projected.membership) !== attempt.membership || rawDigest(current.projected.raw) !== attempt.baseline)
      return conflict;
    const version = current.version;
    await wire.commit(target.sessionId, version, patch, () => {
      evidence(owns(attempt) && live(original, binding.caller, target.project));
      consume();
      attempt.version = version;
      let entries = drafts.get(binding.caller.signal);
      if (!entries) {
        const { signal } = binding.caller;
        drafts.set(signal, entries = new WeakMap());
        signal.addEventListener('abort', () => drafts.delete(signal), { once: true });
      }
      entries.set(attempt, work);
    }, recordSettlement(attempt));
    return ready;
  });
  if (!attempt.version) {
    release(attempt, outcome === conflict);
    return live(original, caller, target.project, caller.deadline) && live(original, binding.caller, target.project)
      ? outcome ?? unavailable : undefined;
  }
  if (!outcome || outcome.status !== 'ready' || !live(original, guarded, target.project, caller.deadline)) return undefined;
  return reconcile(original, caller, binding.baseline.input, attempt, binding.caller.signal, binding.caller);
}

export function reconcileCheckedPracticeAttendance(original: PacketSession, caller: Caller, input: Target) {
  const scope = { teamId: input.teamId, eventId: input.eventId, childId: input.childId, sessionId: input.sessionId };
  const project = firebaseAuth.app?.options?.projectId;
  if (!project || !live(original, caller, project, caller.deadline)) return Promise.resolve(undefined);
  if (!trackerId(scope.teamId) || !trackerId(scope.eventId) || (scope.childId !== undefined && !trackerId(scope.childId)))
    return Promise.resolve(invalid);
  const attempt = findAttempt(project, scope.teamId, scope.eventId);
  if (!attempt || (scope.sessionId !== undefined && scope.sessionId !== attempt.target.sessionId)) return Promise.resolve(invalid);
  return reconcile(original, bounded(caller), scope, attempt, caller.signal);
}

async function reconcile(original: PacketSession, caller: Caller, input: Target, attempt: Attempt,
  ownerSignal: AbortSignal, editor?: Caller) {
  const { target } = attempt;
  // Automatic readback still belongs to the submitting editor. A later explicit
  // check uses its own scope and can reconcile the same dispatched write.
  const reader = editor ? { ...caller, isCurrent: () => caller.isCurrent() &&
    live(original, editor, target.project) } : caller;
  if (!attempt.settlement) {
    const proof = await proveCheckedPracticeManager(original, reader, target.teamId);
    if (!proof || !live(original, reader, target.project, reader.deadline)) return undefined;
    if (proof.status !== 'ready') return undefined;
    return { status: owns(attempt) ? 'pending' : 'unavailable' } as const;
  }
  const check = attempt.check = Symbol();
  const guarded = { ...reader, isCurrent: () => reader.isCurrent() && owns(attempt) && attempt.check === check };
  const scope = { teamId: target.teamId, eventId: target.eventId, selection: attempt.pin, childId: input.childId };
  const current = await checkedPracticeRead(original, guarded, target.teamId,
    wire => passes(wire, original, scope, false, target.sessionId, true));
  if (!live(original, guarded, target.project, caller.deadline)) return undefined;
  if (current && 'result' in current && current.result === notManager) return undefined;
  if (!current || 'status' in current || !current.first || !current.observation) return unresolved;
  const status = decision(attempt, current.first, current.observation);
  if (status === 'unresolved') return unresolved;
  const entries = drafts.get(ownerSignal);
  const owner = entries?.get(attempt);
  entries?.delete(attempt);
  if (status === 'saved') {
    if (!current.projected || !current.link) return unresolved;
    release(attempt, true);
    const { raw, membership, model } = current.projected;
    return { ...bind(original, caller, { project: target.project, input: scope, raw, membership, link: current.link }, model),
      status: 'saved' } as const;
  }
  release(attempt, true);
  if (status !== 'retryable' || !owner || owner.binding.original !== original ||
      owner.binding.baseline.input.childId !== input.childId || !live(original, owner.binding.caller, target.project)) return conflict;
  const retry = Object.freeze({});
  retryHandles.set(retry, { work: owner, stamp: generation(attempt.keys) });
  return { status, retry } as const;
}

export function retryCheckedPracticeAttendance(original: PacketSession, caller: Caller, retry: Retry) {
  const stored = retryHandles.get(retry);
  if (!stored) return Promise.resolve(invalid);
  const { work, stamp } = stored, { binding, attempt: prior } = work, { target, keys } = prior;
  if (binding.original !== original || !live(original, caller, target.project, caller.deadline) ||
      !live(original, binding.caller, target.project)) return Promise.resolve(undefined);
  if (!unchanged(keys, stamp)) return Promise.resolve(invalid);
  retryHandles.delete(retry);
  const { baseline, link, membership, intent, pin } = prior;
  return submit(original, bounded(caller), { ...work, attempt: { target, keys, baseline, link, membership, intent, pin } }, () => {});
}
