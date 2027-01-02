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

// The pinned Web SDK decodes int64 and double as JS numbers. Keep only
// lossy leaves, keyed by their owning map/array so reordering moves them too.
// The public SDK has no typed numeric setter. Isolate its two internal shapes
// here and fail before committing if they change (see the emulator smoke).
const numericLeaves = new WeakMap();
const draftPatches = new WeakMap();

export function rememberDraftNumbers(blocks, snapshot) {
    const raw = snapshot._document.data.value.mapValue.fields.blocks;
    function visit(container, wire) {
        const fields = Array.isArray(container) ? wire.arrayValue.values : wire.mapValue.fields;
        for (const [key, value] of Object.entries(container)) {
            const field = fields[key];
            if (typeof value === 'number') {
                if ((field.integerValue != null && !Number.isSafeInteger(value))
                    || (field.doubleValue != null && Number.isSafeInteger(value))) {
                    if (!numericLeaves.has(container)) numericLeaves.set(container, new Map());
                    numericLeaves.get(container).set(key, { value, field: { ...field } });
                }
            } else if (value && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)) {
                visit(value, field);
            }
        }
    }
    visit(blocks, raw);
}

export function draftNumberPatch(blocks) {
    return draftPatches.get(blocks);
}

function snapshotValue(value, patches, path = []) {
    const numbers = numericLeaves.get(value);
    numbers?.forEach((leaf, key) => {
        if (Object.is(value[key], leaf.value)) patches.push({ path: [...path, key], field: leaf.field });
    });
    if (Array.isArray(value)) return Object.freeze(value.map((item, i) => snapshotValue(item, patches, [...path, i])));
    if (value && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotValue(item, patches, [...path, key])])));
    }
    // Keep Firestore Timestamp, reference, and other SDK values in their native form.
    return value;
}

export function snapshotLinkedDraft({ date, duration, blocks, eventId, sourcePage }) {
    const patches = [];
    const ordered = blocks.map(({ _editing, ...block }, order) => {
        const numbers = numericLeaves.get(blocks[order]);
        if (numbers) numericLeaves.set(block, numbers);
        block.order = order;
        return block;
    });
    const frozen = snapshotValue(ordered, patches);
    if (patches.length) draftPatches.set(frozen, batch => {
        const root = batch._mutations[0].data.value.mapValue.fields.blocks;
        for (const { path, field } of patches) {
            let node = root;
            for (const key of path) {
                node = node.arrayValue ? node.arrayValue.values[key] : node.mapValue.fields[key];
            }
            if (node.integerValue == null && node.doubleValue == null) throw new Error('Expected numeric Draft field');
            delete node.integerValue;
            delete node.doubleValue;
            Object.assign(node, field);
        }
    });
    return Object.freeze({
        date: new Date(date),
        duration: parseInt(duration, 10) || 60,
        blocks: frozen,
        eventId, eventType: 'practice', sourcePage: sourcePage || 'drills', status: 'draft'
    });
}

export function createBackgroundRequests() {
    const slots = new Map();
    let epoch = 0;
    return {
        begin(slot, ownsPage) {
            const started = epoch;
            const ticket = Symbol(slot);
            if (slot !== undefined) slots.set(slot, ticket);
            return () => epoch === started && (slot === undefined || slots.get(slot) === ticket) && ownsPage();
        },
        invalidate(slot) { slots.delete(slot); },
        reset() {
            epoch++;
            slots.clear();
        }
    };
}
