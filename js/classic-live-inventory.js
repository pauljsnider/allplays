// Firestore document IDs compare by UTF-8, not locale or UTF-16 code unit.
const encoder = new TextEncoder();
function advances(a, b) {
    const left = encoder.encode(a), right = encoder.encode(b);
    const i = left.findIndex((byte, n) => byte !== right[n]);
    return i < 0 ? right.length > left.length : left[i] < right[i];
}

function check(valid) {
    if (!valid) throw Error('Incomplete Live history');
}

function time(value) {
    if (value instanceof Date) value = value.getTime();
    if (typeof value === 'string') value = Date.parse(value);
    if (Number.isSafeInteger(value)) return BigInt(value) * 1000000n;
    check(Number.isInteger(value?.seconds) && Number.isInteger(value.nanoseconds ?? 0)
        && (value.nanoseconds ?? 0) >= 0 && (value.nanoseconds ?? 0) < 1e9);
    return BigInt(value.seconds) * 1000000000n + BigInt(value.nanoseconds ?? 0);
}

function currentHistory(events, game) {
    // Leave standalone legacy resets to the reducer (including ties in ID order).
    const linked = game.liveResetEventId;
    const marker = linked && events.find(e => e.id === linked);
    if (marker) check(marker.type === 'reset' && marker.eventId === linked);
    const cut = marker ? time(marker.createdAt) : game.liveResetAt == null ? null : time(game.liveResetAt);
    check(!linked || cut !== null);
    const legacy = events.filter(e => e.type !== 'reset' || !e.eventId);
    const needsTime = cut !== null || legacy.some(e => e.type === 'reset');
    return legacy.filter(event => {
        if (!needsTime) return true;
        const at = time(event.createdAt);
        check(at !== cut);
        return cut === null || at > cut;
    });
}

export async function readLiveInventory(ref, game, read, verify, complete,
    { query, orderBy, documentId, startAfter, limit, getDocsFromServer }) {
    async function scan() {
        const result = [];
        let cursor;
        for (;;) {
            const page = query(ref, orderBy(documentId()), ...(cursor ? [startAfter(cursor)] : []), limit(20));
            const snap = await read(() => getDocsFromServer(page));
            complete(snap);
            check(snap.query === page && snap.size <= 20 && snap.size === snap.docs.length && snap.empty === !snap.size);
            for (const row of snap.docs) {
                complete(row);
                check(row.exists() && row.id && !row.id.includes('/') && row.ref.path === ref.path + '/' + row.id &&
                    row.ref.firestore === ref.firestore && advances(cursor?.id ?? '', row.id));
                const data = row.data();
                check(typeof data.type === 'string' && data.type.trim() && data.type.trim() === data.type && !data.partial && !data.isPartial && data.full !== false);
                check(['note', 'description', 'period', 'statKey', 'playerId'].every(k => data[k] == null || typeof data[k] === 'string'));
                if (data.type === 'note') check(data.note?.trim() || data.description?.trim());
                if (data.type === 'stat') check(data.statKey?.trim() && Number.isFinite(data.value));
                if (data.isOpponent != null) check(typeof data.isOpponent === 'boolean');
                if (data.createdAt != null) time(data.createdAt);
                result.push({ ...data, id: row.id });
                cursor = row;
            }
            if (snap.size < 20) return result;
        }
    }
    const first = await scan();
    await verify();
    const second = await scan();
    check(first.length === second.length && first.every((event, i) => event.id === second[i].id));
    return currentHistory(second, game);
}
