import { expect, it, vi } from 'vitest';
import { createOverlayEvidenceLane, overlaySnapshotEvidence } from '../../js/live-game-overlay-evidence.js';
import { createOverlayFeedController } from '../../js/live-game-overlay-feed.js';

const path = 'teams/t/games/g/liveEvents';
const retained = (id, version, ordered = true) => ({ id, version, ordered, path: path + '/' + id });
const row = (id, extra) => ({ ...retained(id), exists: true, confirmed: true, data: { id }, ...extra });
const batch = (source, rows, extra = {}) => ({ source, path, rows, ...extra });
function lane(initial, extra) {
    const deliver = vi.fn();
    const entries = new Map(initial.map(entry => [entry.id, entry]));
    const evidence = { teamId: 't', gameId: 'g', path, readOnlyEvidence: true, retained: () => entries.values(),
        onEvidence: deliver, ...extra };
    return { lane: createOverlayEvidenceLane(evidence), entries, deliver, evidence };
}
const stamp = createdAt => overlaySnapshotEvidence({ id: 'sdk', ref: { path: path + '/sdk' },
    metadata: { fromCache: false, hasPendingWrites: false }, exists: () => true,
    data: () => ({ id: 'alias', timestamp: 5, createdAt }) }, path + '/sdk').stamp;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const gate = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

it('preserves supported legacy stamps without making up stamps for missing or malformed createdAt', () => {
    for (const input of [0, new Date(0), { toMillis: () => 0 }, { toDate: () => new Date(0) }, '1970-01-01T00:00:00Z']) {
        expect(stamp(input)).toEqual({ milliseconds: 0 });
    }
    expect(stamp({ seconds: 0, nanoseconds: 999, toMillis: () => 0 })).toEqual({ seconds: 0, nanoseconds: 999 });
    for (const input of [undefined, null, '', false, {}, { seconds: 0, nanoseconds: -1 }]) expect(stamp(input)).toBeNull();
});

it('keeps point-only and newly touched IDs while certifying exact unchanged ordered removals', () => {
    const { lane: reader, deliver, entries } = lane([
        retained('winner', 4), retained('miss', 5), retained('point-only', 6, false), retained('newer', 7)
    ]);
    const read = reader.begin('scan', 1, () => true);
    reader.window(batch('window', [row('winner', { confirmed: false })], { departedIds: ['winner'] }), 1);
    entries.set('newer', retained('newer', 9));
    read.options.onEvidence(batch('scan', [row('newer'), row('ok')], { completeOrderedMembership: true }));
    read.settle(true);
    expect(deliver.mock.lastCall[0]).toMatchObject({ revision: 2, startedAtRevision: 0, completeOrderedMembership: true,
        rows: [{ id: 'ok', exists: true }, { id: 'miss', path: path + '/miss', exists: false, expectedVersion: 5 }] });
});

it.each([
    ['duplicate', [row('a'), row('a')], true, true],
    ['incomplete', [row('a')], false, true],
    ['failed', [row('a')], true, false]
])('invalidates scan negatives for %s without dropping confirmed positives', (_case, rows, completeOrderedMembership, success) => {
    const { lane: reader, deliver } = lane([retained('absent', 1)]);
    const read = reader.begin('scan', 1, () => true);
    read.options.onEvidence(batch('scan', rows, { completeOrderedMembership }));
    read.settle(success);
    expect(deliver.mock.lastCall[0]).toMatchObject({ completeOrderedMembership: false, rows: [{ id: 'a', exists: true }] });
});

it('rejects a scan that would infer removal after bounded touched-ID overflow', () => {
    const { lane: reader, deliver } = lane([retained('absent', 1)]);
    const read = reader.begin('scan', 1, () => true);
    for (let offset = 0; offset <= 2000; offset += 20) {
        reader.window(batch('window', Array.from({ length: 20 }, (_, i) => row(String(offset + i)))), 1);
    }
    deliver.mockClear();
    read.options.onEvidence(batch('scan', [], { completeOrderedMembership: true }));
    read.settle(true);
    expect(deliver).not.toHaveBeenCalled();
});

it('requires opted-in read-only scope, exact requested ID and unchanged retained version for point removals', () => {
    for (const readOnlyEvidence of [false, true]) {
        const { lane: reader, deliver } = lane(['actual', 'stale', 'mismatch', 'pending', 'aliased'].map(id => retained(id, 8)),
            { readOnlyEvidence });
        const read = reader.begin('point', 1, () => true, ['actual', 'stale', 'mismatch', 'pending', 'alias', 'unknown']);
        reader.window(batch('window', [row('stale', { confirmed: false })]), 1);
        deliver.mockClear();
        for (const [requestedId, actualId, properties] of [
            ['alias', 'aliased'], ['unknown', 'unknown'], ['stale', 'stale'],
            ['mismatch', 'mismatch', { path: 'unrelated/path' }],
            ['pending', 'pending', { confirmed: false }], ['actual', 'actual']
        ]) read.options.onEvidence(batch('point', [row(actualId, { exists: false, ...properties })], { requestedId }));
        read.settle(true);
        if (readOnlyEvidence) expect(deliver.mock.lastCall[0].rows).toMatchObject([{ id: 'actual', expectedVersion: 8 }]);
        else expect(deliver).not.toHaveBeenCalled();
    }
});

function controller(options = {}) {
    const windows = [];
    const stops = [];
    const timers = new Map();
    const delivered = vi.fn();
    const { evidence, entries } = lane([], { onEvidence: delivered, ...options.evidence });
    const onEvents = vi.fn();
    const onError = vi.fn();
    const onFreshness = vi.fn();
    const feed = createOverlayFeedController({
        evidence, subscribeEvents: (next, error, options) => {
            const stop = vi.fn();
            stops.push(stop);
            windows.push({ next, error, options });
            return stop;
        },
        subscribeChat: () => () => {},
        loadHistory: async () => [], readEvents: async () => [],
        onEvents, onError, onFreshness, onReady: vi.fn(), onChat: vi.fn(), onInvalidate: () => entries.clear(),
        schedule: fn => { timers.set(Symbol(), fn); return [...timers.keys()].at(-1); },
        unschedule: id => timers.delete(id),
        ...options.feed
    });
    return { feed, delivered, windows, stops, timers, onEvents, onError, onFreshness, entries };
}

it.each(['resolve', 'reject'])('isolates held scan %s and obsolete timer across restart', async settle => {
    const old = gate();
    const loadHistory = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce([{ id: 'next' }]);
    const h = controller({ feed: { loadHistory } });
    h.feed.authChanged('first'); await tick();
    const oldTimer = [...h.timers.values()][0];
    h.feed.authChanged('second'); await tick();
    expect(loadHistory).toHaveBeenCalledTimes(2);
    expect(h.onEvents.mock.calls).toEqual([[[{ id: 'next' }]]]);
    h.onFreshness.mockClear();
    oldTimer();
    loadHistory.mock.calls[0][1].onEvidence(batch('scan', [row('old')], { completeOrderedMembership: true }));
    old[settle](settle === 'resolve' ? [{ id: 'old' }] : new Error('old read'));
    await tick();
    expect(h.onFreshness).not.toHaveBeenCalled();
    expect(h.delivered).not.toHaveBeenCalled();
    expect(h.onEvents).toHaveBeenCalledOnce();
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.stops[0]).toHaveBeenCalledOnce();
    h.feed.stop();
    expect(h.timers.size).toBe(0);
    expect(h.stops[1]).toHaveBeenCalledOnce();
});

it('a synchronous evidence-driven restart owns only the replacement cleanup and callbacks', async () => {
    const stops = [vi.fn(), vi.fn()];
    let calls = 0;
    let feed;
    const h = controller({ evidence: { onEvidence: () => feed.authChanged('replacement') },
        feed: { subscribeEvents: (next, _error, options) => {
            const index = calls++;
            if (!index) options.onEvidence(batch('window', [row('old')]));
            next([{ id: index ? 'new' : 'old' }]);
            return stops[index];
        } } });
    feed = h.feed;
    feed.start();
    expect(h.onEvents.mock.calls).toEqual([[[{ id: 'new' }]]]);
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(stops[1]).not.toHaveBeenCalled();
    expect(h.timers.size).toBe(1);
    feed.stop();
    await tick();
    expect(stops[1]).toHaveBeenCalledOnce();
    expect(h.timers.size).toBe(0);
});

it.each(['new delivery', 'retired', 'exact miss'])('fences the refresh-overlap point lane: %s', async state => {
    const history = gate();
    const point = gate();
    const loadHistory = vi.fn().mockReturnValueOnce(history.promise).mockResolvedValue([{ id: 'replacement' }]);
    const readEvents = vi.fn((_ids, _cancelled, options) => point.promise.then(() => {
        options.onEvidence(batch('point', [row('actual', { exists: false })], { requestedId: 'actual' }));
        return [{ id: 'actual', row: null }];
    }));
    const h = controller({ feed: { loadHistory, readEvents } });
    h.feed.authChanged('first'); await tick();
    const { next, options } = h.windows[0];
    options.onEvidence(batch('window', [row('actual')]));
    next([{ id: 'actual' }]);
    h.entries.set('actual', retained('actual', 5));
    history.resolve([]);
    await tick();
    expect(readEvents.mock.calls.map(([ids]) => ids)).toEqual([['actual']]);
    if (state === 'new delivery') {
        options.onEvidence(batch('window', [row('actual', { confirmed: false })]));
        next([{ id: 'actual', updated: true }]);
    } else if (state === 'retired') {
        h.feed.authChanged('second');
        await tick();
        expect(loadHistory).toHaveBeenCalledTimes(2);
    }
    point.resolve();
    await tick();
    const removals = h.delivered.mock.calls.flatMap(([batch]) => batch.rows).filter(row => !row.exists);
    expect(removals).toEqual(state === 'exact miss' ? [expect.objectContaining({ id: 'actual', expectedVersion: 5 })] : []);
    if (state === 'new delivery') expect(h.onEvents.mock.lastCall[0]).toEqual([{ id: 'actual', updated: true }]);
    if (state === 'retired') expect(h.onEvents.mock.lastCall[0]).toEqual([{ id: 'replacement' }]);
    h.feed.stop();
});
