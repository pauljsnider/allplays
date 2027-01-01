export function createLinkedDraftScope({ uid, teamId, eventId }) {
    return {
        uid, teamId, eventId, appliedId: null, flight: null, retired: false, suspended: false,
        matches(userId, liveTeamId, liveEventId) {
            return !this.retired && !this.suspended && uid === userId
                && teamId === liveTeamId && eventId === liveEventId;
        },
        pause() {
            this.suspended = true;
            this.flight = null;
            if (!this.appliedId) this.retired = true;
        },
        begin(sessionId) {
            if (this.retired || this.suspended || !this.appliedId || this.appliedId !== sessionId || this.flight) return null;
            return this.flight = Symbol('linked Draft');
        }
    };
}

function snapshotValue(value) {
    if (Array.isArray(value)) return Object.freeze(value.map(snapshotValue));
    if (value && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotValue(item)])));
    }
    // Keep Firestore Timestamp, reference, and other SDK values in their native form.
    return value;
}

export function snapshotLinkedDraft({ date, duration, blocks, eventId, sourcePage }) {
    return snapshotValue({
        date: new Date(date),
        duration: parseInt(duration, 10) || 60,
        blocks: blocks.map(({ _editing, ...block }, order) => ({ ...block, order })),
        eventId, eventType: 'practice', sourcePage: sourcePage || 'drills', status: 'draft'
    });
}
