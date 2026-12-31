import { auth, db, Timestamp, collectionGroup, doc, getDocs, query, runTransaction, where } from './firebase.js?v=4433200';
import { buildParentMembershipRequestId } from './parent-membership-utils.js?v=3';

const isSegment = value => typeof value === 'string' && !!value && value.trim() === value
    && !value.includes('/') && value !== '.' && value !== '..';
const detailFields = ['teamName', 'playerName', 'relation', 'decisionNote'];
const versionFields = ['createdAt', 'updatedAt'];

function timestampKey(data, field) {
    if (!Object.hasOwn(data, field)) return 'absent';
    const value = data[field];
    if (!(value instanceof Timestamp)) return null;
    const { seconds, nanoseconds } = value;
    return Number.isSafeInteger(seconds) && Number.isInteger(nanoseconds)
        && nanoseconds >= 0 && nanoseconds < 1e9 ? `${seconds}:${nanoseconds}` : null;
}

function mapRequest(snapshot, uid) {
    const data = snapshot.data();
    if (!data || data.requesterUserId !== uid) return null;
    const path = snapshot.ref?.path;
    const id = snapshot.id;
    const parts = typeof path === 'string' ? path.split('/') : [];
    const [, teamId] = parts;
    const identity = parts.length === 4 && parts[0] === 'teams' && parts[2] === 'membershipRequests'
        && isSegment(teamId) && isSegment(id) && parts[3] === id && teamId === data.teamId
        && (!Object.hasOwn(data, 'id') || data.id === id) && isSegment(data.playerId)
        && id === buildParentMembershipRequestId(uid, data.playerId)
        ? { path, id, teamId, playerId: data.playerId, requesterUserId: uid } : null;
    const versions = versionFields.map(field => timestampKey(data, field));
    const details = detailFields.map(field => data[field]);
    const selection = identity && data.status === 'pending' && !versions.includes(null)
        && details.every(value => value == null || typeof value === 'string')
        ? Object.freeze({ ...identity, stamp: JSON.stringify([versions, details]) }) : null;
    return { ...data, path, id, identity, selection };
}

function requestTime(row) {
    const value = row.createdAt;
    if (typeof value?.toMillis === 'function') return value.toMillis();
    return (typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : 0) || 0;
}

export async function listMyParentMembershipRequests(uid) {
    const user = auth.currentUser;
    if (!isSegment(uid) || user?.uid !== uid) return { rows: [], confirmed: false };
    const snapshot = await getDocs(query(collectionGroup(db, 'membershipRequests'), where('requesterUserId', '==', uid)));
    const docs = snapshot?.docs;
    if (auth.currentUser !== user || !Array.isArray(docs)) return { rows: [], confirmed: false };
    const rows = docs.map(entry => {
        try {
            return mapRequest(entry, uid);
        } catch {
            return null;
        }
    }).filter(Boolean).sort((a, b) => requestTime(b) - requestTime(a));
    return {
        rows,
        confirmed: rows.length === docs.length && snapshot.metadata?.fromCache === false
            && snapshot.metadata?.hasPendingWrites === false
    };
}

export function classifyParentMembershipSelection(selection, row) {
    if (!row) return 'missing';
    if (!row.identity || row.identity.path !== selection.path || row.identity.id !== selection.id
        || row.identity.playerId !== selection.playerId || row.identity.requesterUserId !== selection.requesterUserId) return 'changed';
    if (row.status === 'approved' || row.status === 'denied') return 'decided';
    return row.selection?.stamp === selection.stamp ? 'same' : 'changed';
}

export async function cancelParentMembershipRequest(selection, uid, active) {
    const user = auth.currentUser;
    const isCurrent = () => !!user && user === auth.currentUser && user.uid === uid && active();
    const { path, teamId, id, requesterUserId, playerId, stamp } = selection || {};
    if (!isCurrent() || uid !== requesterUserId || ![uid, teamId, playerId, id].every(isSegment)
        || id !== buildParentMembershipRequestId(uid, playerId)
        || path !== `teams/${teamId}/membershipRequests/${id}` || typeof stamp !== 'string') return 'changed';

    const ref = doc(db, path);
    return runTransaction(db, async transaction => {
        if (!isCurrent()) return 'changed';
        const snapshot = await transaction.get(ref);
        if (!isCurrent()) return 'changed';
        if (!snapshot.exists()) return 'missing';
        const row = mapRequest(snapshot, uid);
        const outcome = row ? classifyParentMembershipSelection(selection, row) : 'changed';
        if (outcome !== 'same') return outcome;
        if (!isCurrent()) return 'changed';
        transaction.delete(ref);
        return 'cancelled';
    });
}
