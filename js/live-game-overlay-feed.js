import { createOverlayEvidenceLane } from './live-game-overlay-evidence.js?v=1';

// The listener's newest-20 window is not an authoritative deletion feed.
// Complete, bounded history refreshes reconcile older removals separately.
export function createOverlayEventHistory({ maxEvents = 2000 } = {}) {
    let rows = new Map();
    let revision = 0;
    let incomplete = false;
    const tombstones = new Map();
    const timestamp = row => {
        if (typeof row.createdAt?.toMillis === 'function') return row.createdAt.toMillis();
        const numeric = Number(row.createdAt);
        return Number.isFinite(numeric) ? numeric : Date.parse(row.createdAt) || 0;
    };
    return {
        get revision() { return revision; },
        get incomplete() { return incomplete; },
        version(id) { return rows.get(id)?.revision; },
        uncertain(incoming, startedAtRevision) {
            const ids = new Set(incoming.map(row => row.id));
            return [...rows].filter(([id, entry]) => entry.revision > startedAtRevision && !ids.has(id))
                .map(([id]) => id);
        },
        confirm(id, row, expectedRevision) {
            // Capacity-evicted rows are deliberately untracked. A delayed
            // positive point read must not reinsert them beyond the history cap.
            if (expectedRevision === undefined || rows.get(id)?.revision !== expectedRevision) return;
            revision += 1;
            if (row) { rows.set(id, { row, revision }); tombstones.delete(id); }
            else { rows.delete(id); tombstones.set(id, revision); }
            if (tombstones.size > maxEvents) tombstones.delete(tombstones.keys().next().value);
        },
        values() { return [...rows.values()].map(entry => entry.row); },
        window(incoming) {
            let next = new Map(rows);
            const nextRevision = revision + 1;
            for (const row of incoming) {
                next.set(row.id, { row, revision: nextRevision });
                tombstones.delete(row.id);
            }
            if (next.size > maxEvents) {
                // Keep live delivery moving even when full historical totals no
                // longer fit. The controller must expose the incomplete status.
                next = new Map([...next].sort(([, a], [, b]) => timestamp(a.row) - timestamp(b.row))
                    .slice(-maxEvents));
                incomplete = true;
            }
            rows = next;
            revision = nextRevision;
            return this.values();
        },
        replace(incoming, startedAtRevision) {
            const next = new Map(incoming.map(row => [row.id, { row, revision: startedAtRevision }]));
            // History reads are not atomic with the listener. Newer deliveries win.
            for (const [id, entry] of rows) {
                if (entry.revision > startedAtRevision) next.set(id, entry);
            }
            for (const [id, removedAt] of tombstones) {
                if (removedAt > startedAtRevision) next.delete(id);
                else tombstones.delete(id);
            }
            if (next.size > maxEvents) throw new Error('overlay/history-limit');
            rows = next;
            incomplete = false;
            return this.values();
        }
    };
}

export function createOverlayFeedController({ subscribeEvents, subscribeChat, subscribeStats, onStats = () => {}, loadHistory, readEvents,
    onEvents, onChat, onError, onReady, onInvalidate, onFreshness = () => {}, refreshMs = 300000,
    now = Date.now, isVisible = () => true, schedule = setInterval, unschedule = clearInterval, evidence }) {
    let generation = 0;
    let stopped = true;
    let principal;
    const lane = evidence && createOverlayEvidenceLane(evidence);
    const scoped = () => !lane || evidence.isCurrent?.() !== false;
    const current = epoch => !stopped && generation === epoch && scoped();
    const available = epoch => current(epoch) && isVisible();
    function readWithEvidence(epoch, ids) {
        const cancelled = () => !available(epoch);
        const dispatch = (...options) => ids ? readEvents(ids, cancelled, ...options) : loadHistory(cancelled, ...options);
        if (!lane) return dispatch();
        const read = lane.begin(ids ? 'point' : 'scan', epoch, () => !cancelled(), ids);
        return (async () => {
            if (cancelled()) { read.settle(false); return []; }
            try {
                const rows = await dispatch(read.options);
                read.settle(true);
                return rows;
            } catch (error) {
                if (!deny(error)) read.settle(false);
                throw error;
            }
        })();
    }
    let history = createOverlayEventHistory();
    let loading = false;
    let historyFailures = 0;
    let timer;
    let lastAttempt = -Infinity;
    let lastConfirmedAt = 0;
    let previousWindow = new Set();
    const pendingChecks = new Map();
    let checking = false;
    let verificationFailed = false;
    let readFlight = Promise.resolve();
    // Full scans and selective checks share one lane: a scan cannot revise row
    // versions underneath an in-flight deletion check. Listener delivery stays live.
    const serialRead = operation => {
        const task = readFlight.then(operation);
        readFlight = task.catch(() => {});
        return task;
    };
    const streams = { events: null, chat: null, ...(subscribeStats ? { stats: null } : {}) };
    const tokens = { events: 0, chat: 0, stats: 0 };
    const failed = new Set();
    const terminal = new Set();
    const retryCounts = { events: 0, chat: 0, stats: 0 };
    const deny = error => /permission-denied|unauthenticated/.test(String(error?.code || ''));
    const status = () => onFreshness({ lastConfirmedAt, loading, verifying: !verificationFailed && (checking || pendingChecks.size > 0),
        visible: isVisible(), failed: historyFailures > 0 || verificationFailed });

    async function verifyPending() {
        if (!readEvents || stopped || !scoped() || checking || !isVisible() || terminal.has('verification') || !pendingChecks.size) return;
        const epoch = generation;
        checking = true;
        status();
        if (lane && !current(epoch)) return;
        const checks = [...pendingChecks].slice(0, 20);
        checks.forEach(([id]) => pendingChecks.delete(id));
        try {
            const { results, versions } = await serialRead(async () => {
                const versions = new Map(checks.map(([id]) => [id, history.version(id)]));
                return { versions, results: available(epoch) ? await readWithEvidence(epoch, checks.map(([id]) => id)) : [] };
            });
            if (!current(epoch)) return;
            if (!isVisible()) { checks.forEach(([id, version]) => pendingChecks.set(id, version)); return; }
            for (const result of results) history.confirm(result.id, result.row, versions.get(result.id));
            onEvents(history.values());
            if ((!lane || current(epoch)) && !verificationFailed) onReady('verification');
        } catch (error) {
            if (current(epoch)) {
                verificationFailed = true;
                if (deny(error)) { terminal.add('verification'); lane?.invalidate(epoch); }
                if (!lane || current(epoch)) onError('verification', error);
            }
        } finally {
            if (!lane || current(epoch)) {
                checking = false;
                status();
                if ((!lane || current(epoch)) && !stopped && pendingChecks.size) void verifyPending();
            }
        }
    }

    function attach(kind) {
        const epoch = generation;
        const token = ++tokens[kind];
        failed.delete(kind);
        terminal.delete(kind);
        const attached = () => current(epoch) && token === tokens[kind] && !failed.has(kind);
        const success = rows => {
            if (!attached()) return;
            try {
                // The shared adapter omits cache metadata. Even a short initial
                // window can be cache-only; only a server history read removes rows.
                if (kind === 'events') {
                    onEvents(history.window(rows));
                    if (lane && !attached()) return;
                    const nextWindow = new Set(rows.map(row => row.id));
                    for (const id of previousWindow) {
                        if (!nextWindow.has(id)) pendingChecks.set(id, history.version(id));
                    }
                    previousWindow = nextWindow;
                    // A bounded selective point-read lane distinguishes eviction
                    // from deletion; it never runs more than one batch at a time.
                    if (pendingChecks.size > 2000) {
                        pendingChecks.clear();
                        verificationFailed = true;
                        onError('verification', new Error('overlay/verification-limit'));
                    }
                    void verifyPending();
                    if (history.incomplete && (!lane || attached())) onError('history', new Error('overlay/history-limit'));
                }
                else if (kind === 'stats') onStats(rows);
                else onChat(rows);
                if (lane && !attached()) return;
                retryCounts[kind] = 0;
                onReady(kind);
            } catch (error) { if (!lane || attached()) onError(kind, error); }
        };
        const error = reason => {
            if (!current(epoch) || token !== tokens[kind]) return;
            failed.add(kind);
            if (deny(reason)) { terminal.add(kind); if (kind === 'events') lane?.invalidate(epoch); }
            if (!lane || current(epoch)) onError(kind, reason);
        };
        try {
            const unsubscribe = lane && kind === 'events' ? subscribeEvents(success, error, {
                onEvidence: batch => { if (attached()) lane.window(batch, epoch); },
                evidenceGeneration: epoch, evidenceIsCurrent: attached
            }) : ({ events: subscribeEvents, chat: subscribeChat, stats: subscribeStats })[kind](success, error);
            if (lane && (!current(epoch) || token !== tokens[kind])) unsubscribe?.();
            else streams[kind] = unsubscribe;
        } catch (reason) { error(reason); }
    }

    async function refresh({ force = true } = {}) {
        const epoch = generation;
        status();
        if (!current(epoch) || loading || !isVisible() || terminal.has('history') || historyFailures >= 3 ||
            (!force && now() - lastAttempt < refreshMs)) return;
        loading = true;
        status();
        try {
            await serialRead(async () => {
                if (!available(epoch)) return;
                lastAttempt = now();
                const startedAtRevision = history.revision;
                const rows = await readWithEvidence(epoch);
                if (!current(epoch)) return;
                if (!isVisible()) { lastAttempt = -Infinity; return; }
                // A newer row omitted by this scan may be an insert or a deletion.
                // Confirm a bounded overlap set instead of preserving it indefinitely.
                const uncertain = history.uncertain(rows, startedAtRevision);
                if (readEvents && uncertain.length) {
                    if (uncertain.length > 20) throw new Error('overlay/history-busy');
                    const versions = new Map(uncertain.map(id => [id, history.version(id)]));
                    const results = await readWithEvidence(epoch, uncertain);
                    if (!available(epoch)) return;
                    for (const result of results) history.confirm(result.id, result.row, versions.get(result.id));
                }
                onEvents(history.replace(rows, startedAtRevision));
                if (lane && !current(epoch)) return;
                historyFailures = 0;
                lastConfirmedAt = now();
                verificationFailed = false;
                onReady('history');
                if (!lane || current(epoch)) onReady('verification');
            });
        } catch (error) {
            if (current(epoch)) {
                historyFailures += 1;
                if (deny(error)) { terminal.add('history'); lane?.invalidate(epoch); }
                if (!lane || current(epoch)) onError('history', error);
            }
        } finally {
            if (!lane || current(epoch)) {
                loading = false;
                status();
                if (!lane && !stopped && epoch !== generation) void refresh({ force: false });
            }
        }
    }

    function stop() {
        stopped = true;
        generation += 1;
        lane?.reset();
        const cleanup = Object.values(streams);
        for (const kind of Object.keys(streams)) streams[kind] = null;
        unschedule(timer);
        for (const unsubscribe of cleanup) unsubscribe?.();
    }

    function start() {
        if (!stopped || !scoped()) return;
        stopped = false;
        const epoch = ++generation;
        if (lane) {
            checking = loading = false;
            readFlight = Promise.resolve();
        }
        history = createOverlayEventHistory();
        historyFailures = 0;
        lastAttempt = -Infinity;
        lastConfirmedAt = 0;
        previousWindow = new Set();
        pendingChecks.clear();
        verificationFailed = false;
        failed.clear();
        terminal.clear();
        for (const kind of Object.keys(streams)) {
            attach(kind);
            if (lane && !current(epoch)) return;
        }
        void refresh();
        if (lane && !current(epoch)) return;
        const scheduled = schedule(() => {
            if (lane && !current(epoch)) return;
            status();
            if ((!lane || current(epoch)) && isVisible()) {
                recover();
                if (!lane || current(epoch)) void refresh({ force: false });
            }
        }, 10000);
        if (lane && !current(epoch)) unschedule(scheduled);
        else timer = scheduled;
    }

    function recover() {
        const epoch = generation;
        if (!available(epoch)) return;
        for (const kind of [...failed]) {
            if (lane && !available(epoch)) return;
            // No permanent-permission retry loop. Retry transient failures at
            // most three times, only from the bounded timer/explicit resume.
            if (terminal.has(kind) || retryCounts[kind] >= 3) continue;
            retryCounts[kind] += 1;
            const unsubscribe = streams[kind];
            streams[kind] = null;
            unsubscribe?.();
            if (lane && !available(epoch)) return;
            attach(kind);
        }
    }

    return {
        start, stop, refresh, recover,
        resume() {
            const epoch = generation;
            status();
            if (stopped || !isVisible() || (lane && !current(epoch))) return;
            // A fresh online/visible signal begins a new bounded transient
            // recovery attempt; never reset permanent authorization failures.
            if (!terminal.has('history')) historyFailures = 0;
            for (const kind of failed) {
                if (!terminal.has(kind)) retryCounts[kind] = 0;
            }
            recover();
            if (lane && !current(epoch)) return;
            void verifyPending();
            if (!lane || current(epoch)) void refresh({ force: false });
        },
        authChanged(uid) {
            const next = uid || '';
            if (principal === next) return;
            principal = next;
            stop();
            const epoch = generation;
            onInvalidate();
            if (lane && (epoch !== generation || !scoped())) return;
            retryCounts.events = retryCounts.chat = retryCounts.stats = 0;
            start();
        }
    };
}
