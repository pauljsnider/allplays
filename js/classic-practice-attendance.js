import { getPrimaryAppCheckHeaders } from './firebase-app-check-rest.js?v=2';

function requireValid(ok) {
    if (!ok) throw new Error('Attendance unavailable');
}

function envelope(value, ...keys) {
    requireValid(value && Object.getPrototypeOf(value) === Object.prototype &&
        (!keys.length || Object.keys(value).every(key => keys.includes(key))));
    return value;
}

function instant(s) {
    requireValid(typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(s) &&
        !s.startsWith('0000') && new Date(s).toISOString().slice(0, 19) === s.slice(0, 19));
    return s.slice(0, 19) + '.' + s.slice(20, -1).padEnd(9, '0') + 'Z';
}

function map(value) {
    return value === undefined ? {} : envelope(value.mapValue, 'fields').fields ?? {};
}

function values(value) {
    return value === undefined ? [] : envelope(value.arrayValue, 'values').values ?? [];
}

// Decode for display only. Never rebuild stored rows from these JS numbers or Dates.
function decode(value) {
    const keys = Object.keys(envelope(value));
    requireValid(keys.length === 1);
    const [key] = keys, v = value[key];
    switch (key) {
        case 'mapValue':
            envelope(v, 'fields');
            return Object.fromEntries(Object.entries(envelope(v.fields === undefined ? {} : v.fields))
                .map(([k, item]) => [k, decode(item)]));
        case 'arrayValue':
            envelope(v, 'values');
            requireValid(v.values === undefined || Array.isArray(v.values));
            return (v.values || []).map(decode);
        case 'timestampValue': return new Date(instant(v));
        case 'nullValue': requireValid(v === null || v === 'NULL_VALUE'); return null;
        case 'integerValue':
            requireValid(typeof v === 'string' && /^-?\d{1,19}$/.test(v) && BigInt.asIntN(64, BigInt(v)) === BigInt(v));
            return Number(v);
        case 'doubleValue':
            requireValid(Number.isFinite(v) || ['-0', 'NaN', 'Infinity', '-Infinity'].includes(v));
            return Number(v);
        case 'booleanValue': requireValid(typeof v === 'boolean'); return v;
        case 'stringValue': case 'bytesValue': case 'referenceValue': requireValid(typeof v === 'string'); return v;
        case 'geoPointValue':
            envelope(v, 'latitude', 'longitude');
            requireValid(Math.abs(v.latitude ?? 0) <= 90 && Math.abs(v.longitude ?? 0) <= 180 && Object.values(v).every(Number.isFinite));
            return v;
        default: throw new Error('Unknown attendance value');
    }
}

function segment(id) {
    requireValid(typeof id === 'string' && id.length && !id.includes('/') && !/^(__.*__|\.|\.\.)$/s.test(id) &&
        new TextEncoder().encode(id).length <= 1500 && encodeURIComponent(id));
    return id;
}

const integer = n => ({ integerValue: String(n) });
const string = stringValue => ({ stringValue });
const stamp = date => ({ timestampValue: date.toISOString() });
const array = values => ({ arrayValue: { values } });
const object = fields => ({ mapValue: { fields } });
const nil = { nullValue: null };

function seed(player) {
    return object({ playerId: string(player.playerId), displayName: string(player.displayName),
        status: string(player.status), checkedInAt: player.checkedInAt ? stamp(player.checkedInAt) : nil, note: nil });
}

function mark(row) {
    const { status, checkedInAt } = map(row);
    return JSON.stringify([status, checkedInAt?.timestampValue ? instant(checkedInAt.timestampValue) : checkedInAt]);
}

function patchFor(before, fresh, { playerId, status }) {
    requireValid(['present', 'late', 'absent'].includes(status));
    const selected = rows => rows.find(row => map(row).playerId.stringValue === playerId);
    const old = selected(before.rows), target = selected(fresh.rows);
    if (before.shape !== fresh.shape || !old || !target || mark(old) !== mark(target)) return null;

    const now = stamp(new Date());
    const fields = map(target), check = fields.checkedInAt;
    const keep = check?.timestampValue || Number.isFinite(Date.parse(check?.stringValue)) ||
        Number.isFinite(new Date(Number(check?.integerValue ?? check?.doubleValue)).getTime());
    const updated = object({ ...fields, status: string(status), checkedInAt: status === 'absent' ? nil : keep ? check : now });
    const rows = fresh.rows.map(row => row === target ? updated : row);
    const counts = { present: 0, late: 0, absent: 0 }, ids = [];
    for (const row of rows) {
        const { status, playerId } = map(row), key = status?.stringValue;
        if (Object.hasOwn(counts, key)) counts[key]++;
        if (key === 'present' || key === 'late') ids.push(playerId);
    }
    const attendance = { players: array(rows), checkedInCount: integer(ids.length), editedAt: now, updatedAt: now };
    const size = fresh.shape === 'saved' ? fresh.attendance.rosterSize : null;
    requireValid(size == null || typeof size === 'number' || typeof size === 'string');
    if (!Number.isFinite(Number(size)) || Number(size) < rows.length || size == null) attendance.rosterSize = integer(rows.length);
    const summary = map(map(fresh.fields.aiContext).attendanceSummary);
    if (summary.checkedIn) counts.checkedIn = ids.length;
    if (summary.total) counts.total = rows.length;
    const attendanceSummary = object(Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, integer(n)])));
    return {
        fields: { attendance: object(attendance), updatedAt: now, attendancePlayers: integer(ids.length),
            aiContext: object({ presentPlayerIds: array(ids), attendanceSummary }) },
        paths: ['updatedAt', 'attendancePlayers', 'aiContext.presentPlayerIds',
            ...Object.keys(attendance).map(k => 'attendance.' + k),
            ...Object.keys(counts).map(k => 'aiContext.attendanceSummary.' + k)]
    };
}

// Compare only written leaves. REST may reorder maps, omit empty arrays and pad fractions.
function canonical(value) {
    if (value.mapValue) return Object.keys(map(value)).sort().map(k => [k, canonical(map(value)[k])]);
    if (value.arrayValue) return ['array', ...values(value).map(canonical)];
    if (value.timestampValue) return instant(value.timestampValue);
    if (value.geoPointValue) return ['point', value.geoPointValue.latitude, value.geoPointValue.longitude];
    if (Object.is(value.doubleValue, -0)) return { doubleValue: '-0' };
    return value;
}

export async function classicAttendance({ auth, uid, teamId, sessionId, eventId, current, defaults, getDefaults = () => defaults, before, intent }) {
    const user = auth.currentUser, app = auth.app, project = segment(app.options.projectId);
    requireValid(/^[a-z0-9-]+$/.test(project));
    if (eventId != null) requireValid(typeof eventId === 'string' && eventId.length > 0);
    const root = 'projects/' + project + '/databases/(default)/documents';
    const name = root + '/teams/' + segment(teamId) + '/practiceSessions/' + segment(sessionId);
    const controller = new AbortController(), deadline = Date.now() + 30000;
    let dispatched = false, timer;
    function check() {
        requireValid(current() && auth.app === app && app.options.projectId === project && user && user === auth.currentUser &&
            uid && user.uid === uid && Date.now() < deadline && !controller.signal.aborted);
    }

    async function request(method, payload) {
        const requestUrl = 'https://firestore.googleapis.com/v1/' + root + ':' + method;
        check();
        const token = await user.getIdToken();
        check();
        requireValid(typeof token === 'string' && token);
        const headers = await getPrimaryAppCheckHeaders({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, requestUrl);
        check();
        // Same signed-zero wire representation as checkedPracticeWire.
        const body = JSON.stringify(payload, (k, v) => k === 'doubleValue' && Object.is(v, -0) ? '-0' : v)
            .replace(/"doubleValue":"-0"/g, '"doubleValue":-1e-400');
        check();
        if (method === 'commit') dispatched = true;
        const response = await fetch(requestUrl, { method: 'POST', body, headers, cache: 'no-store', redirect: 'error', signal: controller.signal });
        check();
        requireValid(response.url === requestUrl && !response.redirected);
        const result = await response.json();
        check();
        if (response.status !== 200) {
            const code = response.status;
            const rejection = { 400: 'FAILED_PRECONDITION', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 409: 'ABORTED' }[code];
            envelope(result, 'error');
            envelope(result.error, 'code', 'status', 'message', 'details');
            requireValid(typeof result.error.message === 'string' && method === 'commit' && rejection && result.error?.code === code && result.error.status === rejection);
            dispatched = false;
            return null;
        }
        return result;
    }

    let lastRead = before?.readTime ?? '';
    async function read(minimum = '') {
        const result = await request('batchGet', { documents: [name] });
        requireValid(Array.isArray(result) && result.length === 1);
        const { found, readTime } = envelope(result[0], 'found', 'readTime');
        const { fields = {}, updateTime, createTime } = envelope(found, 'name', 'fields', 'updateTime', 'createTime');
        const version = instant(updateTime);
        requireValid(found.name === name && minimum <= version && version <= instant(readTime) &&
            (createTime === undefined || instant(createTime) <= version));
        requireValid(instant(readTime) >= lastRead);
        lastRead = instant(readTime);
        const data = decode(object(fields));
        requireValid((data.eventId ?? null) === (eventId ?? null) && (!fields.teamId || data.teamId === teamId));
        const shape = !fields.attendance ? 'missing' : data.attendance === null ? 'null' : 'saved';
        const saved = shape === 'saved';
        const fallback = saved ? null : getDefaults();
        const rows = saved ? values(map(fields.attendance).players) : (fallback?.players ?? []).map(seed);
        const ids = rows.map(row => segment(map(row).playerId?.stringValue));
        requireValid(new Set(ids).size === rows.length);
        const attendance = saved ? { ...data.attendance, players: data.attendance.players ?? [] } : fallback ?? null;
        return { fields, version, updateTime, readTime: lastRead, name, rows, shape, attendance };
    }

    async function run() {
        requireValid(!before || before.name === name);
        const fresh = await read(before?.version);
        if (!intent) return { snapshot: fresh };
        const patch = patchFor(before, fresh, intent);
        if (!patch) return { snapshot: fresh, conflict: true };
        const result = await request('commit', { writes: [{ update: { name, fields: patch.fields },
            updateMask: { fieldPaths: patch.paths }, currentDocument: { updateTime: fresh.updateTime } }] });
        if (!result && !dispatched) {
            const snapshot = await read(fresh.version);
            return snapshot.version > fresh.version ? { snapshot, conflict: true } : { failed: true };
        }
        const { writeResults, commitTime } = envelope(result, 'writeResults', 'commitTime');
        requireValid(Array.isArray(writeResults) && writeResults.length === 1);
        const version = instant(envelope(writeResults[0], 'updateTime').updateTime);
        requireValid(fresh.version < version && version <= instant(commitTime));
        const snapshot = await read(version);
        if (snapshot.version > version) return { snapshot, conflict: true };
        const leaf = (fields, path) => JSON.stringify(canonical(path.split('.').reduce((v, k) => map(v)[k], object(fields))));
        requireValid(patch.paths.every(path => leaf(snapshot.fields, path) === leaf(patch.fields, path)));
        return { snapshot };
    }

    try {
        return await Promise.race([run(), new Promise((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error('Timeout')); }, 30000);
        })]);
    } catch {
        return { failed: true, uncertain: dispatched };
    } finally {
        clearTimeout(timer);
    }
}
