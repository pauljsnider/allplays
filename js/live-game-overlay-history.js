import { db, collection, doc, getDoc, getDocs, query, orderBy, limit, startAfter } from './firebase.js?v=4433200';
import { decodeSharedGameSyntheticId } from './shared-games.js?v=2';

import { overlaySnapshotEvidence, cleanOverlayMetadata, emitOverlayEvidence } from './live-game-overlay-evidence.js?v=1';

// Overlay live history is bounded and cancellable between pages. Every list
// read retains the existing active-game rule limit of 20 documents.
export async function getOverlayLiveEventHistory(teamId, gameId, cancelled = () => false, evidence) {
    const path = decodeSharedGameSyntheticId(gameId) || `teams/${teamId}/games/${gameId}`;
    const ref = collection(db, `${path}/liveEvents`);
    const events = [];
    let cursor = null;
    let clean = true;
    const ids = new Set();
    const capture = (snapshot, complete) => {
        if (!evidence || cancelled()) return;
        const rows = snapshot.docs.map(row => overlaySnapshotEvidence(row, `${ref.path}/${row.id}`));
        clean &&= cleanOverlayMetadata(snapshot.metadata);
        for (const row of rows) {
            clean &&= row.confirmed && row.exists && !ids.has(row.id);
            ids.add(row.id);
        }
        emitOverlayEvidence(evidence.onEvidence, { source: 'scan', path: ref.path, rows,
            completeOrderedMembership: complete && clean && evidence.readOnlyEvidence === true,
            fromCache: snapshot.metadata.fromCache, hasPendingWrites: snapshot.metadata.hasPendingWrites });
    };
    for (let page = 0; page < 100; page += 1) {
        if (cancelled()) return [];
        const constraints = [orderBy('createdAt', 'asc'), limit(20)];
        if (cursor) constraints.push(startAfter(cursor));
        const snapshot = await getDocs(query(ref, ...constraints));
        capture(snapshot, snapshot.docs.length < 20);
        if (evidence && cancelled()) return [];
        // Cached rows cannot authoritatively confirm historical deletions.
        if (snapshot.metadata.fromCache) throw new Error('overlay/history-offline');
        events.push(...snapshot.docs.map(row => ({ id: row.id, ...row.data() })));
        if (snapshot.docs.length < 20) return events;
        cursor = snapshot.docs.at(-1);
    }
    if (cancelled()) return [];
    // Distinguish exactly 2,000 records from a truncated larger game without
    // fetching another full page. This read also remains below the20/read rule.
    const remainder = await getDocs(query(ref, orderBy('createdAt', 'asc'), startAfter(cursor), limit(1)));
    capture(remainder, !remainder.docs.length);
    if (evidence && cancelled()) return [];
    if (remainder.metadata.fromCache) throw new Error('overlay/history-offline');
    if (!remainder.docs.length) return events;
    throw new Error('overlay/history-limit');
}

export async function readOverlayLiveEvents(teamId, gameId, ids, cancelled = () => false, evidence) {
    if (ids.length > 20) throw new Error('overlay/verification-limit');
    const path = decodeSharedGameSyntheticId(gameId) || `teams/${teamId}/games/${gameId}`;
    const results = [];
    for (const id of ids) {
        if (cancelled()) return results;
        if (typeof id !== 'string' || !id || id.includes('/') || id === '.' || id === '..') {
            throw new Error('overlay/invalid-event-id');
        }
        const ref = doc(db, `${path}/liveEvents`, id);
        const snapshot = await getDoc(ref);
        if (evidence) {
            if (cancelled()) return results;
            const row = overlaySnapshotEvidence(snapshot, ref.path);
            row.confirmed &&= row.id === id && (row.exists || evidence.readOnlyEvidence === true);
            emitOverlayEvidence(evidence.onEvidence, { source: 'point', path: `${path}/liveEvents`, requestedId: id, rows: [row] });
            if (cancelled()) return results;
        }
        if (snapshot.metadata.fromCache) throw new Error('overlay/history-offline');
        results.push({ id, row: snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null });
    }
    return results;
}
