// Evidence is a sidecar, never a source for the ordinary Plays payload.
export const cleanOverlayMetadata = metadata =>
    metadata?.fromCache === false && metadata?.hasPendingWrites === false;

function exactStamp(value) {
    if (Number.isSafeInteger(value?.seconds) && Number.isInteger(value.nanoseconds) &&
        value.nanoseconds >= 0 && value.nanoseconds < 1e9) {
        return { seconds: value.seconds, nanoseconds: value.nanoseconds };
    }
    const milliseconds = Number.isFinite(value) ? value
        : typeof value?.toMillis === 'function' ? value.toMillis()
        : typeof value?.toDate === 'function' ? value.toDate().getTime()
        : value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(milliseconds) ? { milliseconds } : null;
}

export function overlaySnapshotEvidence(snapshot, expectedPath) {
    const { id, metadata, ref } = snapshot;
    const exists = snapshot.exists();
    const data = exists ? snapshot.data() : null;
    return {
        id, path: ref?.path, exists, data, stamp: exactStamp(data?.createdAt),
        fromCache: metadata?.fromCache, hasPendingWrites: metadata?.hasPendingWrites,
        confirmed: ref?.path === expectedPath && cleanOverlayMetadata(metadata)
    };
}

export function emitOverlayEvidence(sink, delivery) {
    try { sink?.(delivery); } catch { /* Evidence cannot interrupt ordinary delivery. */ }
}

// The SDK produces fresh data objects even for metadata-only emissions.
export function equalOverlayData(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' ||
        Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (typeof a.isEqual === 'function') return a.isEqual(b);
    if (a instanceof Date) return a.getTime() === b.getTime();
    if (Object.getPrototypeOf(a) !== Object.prototype && a.type === 'document') {
        return a.firestore === b.firestore && a.path === b.path && a.converter === b.converter;
    }
    const keys = Object.keys(a);
    return (!Array.isArray(a) || a.length === b.length) && keys.length === Object.keys(b).length &&
        keys.every(key => Object.hasOwn(b, key) && equalOverlayData(a[key], b[key]));
}

// Only one read is dispatched at a time. Track intervening deliveries for that
// read, not an unbounded ledger of every actual ID ever seen.
export function createOverlayEvidenceLane({ teamId, gameId, path, onEvidence, retained, readOnlyEvidence = false }) {
    const cap = 2001; // 2,000 ordered rows plus a separately retained winner.
    let revision = 0;
    let read;
    function retainedVersions() {
        const entries = new Map();
        if (typeof retained !== 'function') return entries;
        try {
            let count = 0;
            for (const entry of retained()) {
                if (++count > cap) return null;
                if (!matches(entry) || entry.version === undefined) continue;
                if (entries.has(entry.id)) return null;
                entries.set(entry.id, { ...entry });
            }
            return entries;
        } catch { return null; }
    }
    const matches = row => typeof row?.id === 'string' && !row.id.includes('/') && row.path === `${path}/${row.id}`;
    const publish = (batch, generation) => emitOverlayEvidence(onEvidence, {
        ...batch, teamId, gameId, path, generation, revision: ++revision
    });
    const window = (batch, generation) => {
        if (batch.source !== 'window' || batch.path !== path) return;
        const rows = batch.rows.filter(matches);
        if (read && !read.overflow) {
            for (const row of rows) read.touched.add(row.id);
            for (const id of batch.departedIds ?? []) read.touched.add(id);
            if (read.touched.size > cap) { read.overflow = true; read.touched.clear(); }
        }
        publish({ ...batch, rows }, generation);
    };
    function begin(source, generation, current, ids) {
        const active = { touched: new Set(), overflow: false };
        read = active;
        const versions = retainedVersions();
        const wanted = ids && new Set(ids);
        const startedAtRevision = revision;
        const rows = [];
        let completeOrderedMembership = false;
        const options = { readOnlyEvidence, onEvidence(batch) {
            if (!current() || read !== active || batch.source !== source || batch.path !== path) return;
            if (rows.length + batch.rows.length > cap) { active.overflow = true; return; }
            for (const row of batch.rows) rows.push({ ...row, requestedId: batch.requestedId });
            completeOrderedMembership = batch.completeOrderedMembership === true;
        } };
        return { options, settle(success) {
            if (read !== active) return;
            read = null;
            if (!current() || !versions || active.overflow) return;
            const seen = new Set();
            const accepted = [];
            const latest = retainedVersions();
            if (!latest || !current()) return;
            const unchanged = id => !active.touched.has(id) && latest.get(id)?.version === versions.get(id)?.version;
            for (const row of rows) {
                if (!matches(row)) { completeOrderedMembership = false; continue; }
                if (seen.has(row.id)) { completeOrderedMembership = false; continue; }
                seen.add(row.id);
                if (!row.confirmed || !unchanged(row.id)) continue;
                const version = versions.get(row.id)?.version;
                if (source === 'point' && (!wanted.has(row.id) || row.id !== row.requestedId || version === undefined)) continue;
                if (row.exists || (source === 'point' && success && readOnlyEvidence)) accepted.push({ ...row, expectedVersion: version });
            }
            const complete = source === 'scan' && success && completeOrderedMembership && readOnlyEvidence;
            if (complete) {
                for (const [id, entry] of versions) {
                    if (entry.ordered === true && !seen.has(id) && unchanged(id)) accepted.push({
                        id, path: entry.path, exists: false, data: null, confirmed: true,
                        fromCache: false, hasPendingWrites: false, expectedVersion: entry.version
                    });
                }
            }
            if (accepted.length || complete) publish({ source, rows: accepted, startedAtRevision,
                completeOrderedMembership: complete }, generation);
        } };
    }
    return { window, begin, reset() { read = null; }, invalidate(generation) {
        read = null;
        publish({ source: 'invalidated', rows: [] }, generation);
    } };
}
