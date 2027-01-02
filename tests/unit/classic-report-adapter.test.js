import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { emitOverlayEvidence, equalOverlayData, overlaySnapshotEvidence } from '../../js/live-game-overlay-evidence.js';
import { buildSharedGameSyntheticId, decodeSharedGameSyntheticId, isSharedGameSyntheticId, projectSharedGameForTeam } from '../../js/shared-games.js';

const source = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('function unverifiedReportGame('), source.indexOf('export async function getGameEvents('));

function adapters(overrides = {}) {
    const deps = {
        emitOverlayEvidence, equalOverlayData, overlaySnapshotEvidence,
        buildSharedGameSyntheticId, decodeSharedGameSyntheticId, isSharedGameSyntheticId, projectSharedGameForTeam,
        getGameDocRef: (team, game) => ({ path: decodeSharedGameSyntheticId(game) || `teams/${team}/games/${game}` }),
        getDoc: vi.fn(),
        getPublicGameProjection: vi.fn(),
        onSnapshot: vi.fn(),
        getSourceOwnedDiamondSharedReportHydrationMode: vi.fn(() => ''),
        isPublicProjectionTransportFallbackError: err => err.code === 'unavailable',
        isPermissionDeniedError: err => err.code === 'permission-denied',
        markCanonicalGameProjectionProvenance: game => ({ ...game, isPublicProjection: false }),
        notifyCanonicalRead: vi.fn(),
        ...overrides
    };
    return {
        ...deps,
        ...new Function(...Object.keys(deps), section.replace(/^export /gm, '') + '\nreturn { getGame, subscribeGame };')(...Object.values(deps))
    };
}

const path = 'teams/team-a/games/game-a';
const snapshot = ({ fromCache = false, hasPendingWrites = false, missing = false, ref = path, fields = {} } = {}) => ({
    ref: { path: ref }, id: ref.split('/').at(-1), exists: () => !missing,
    data: () => ({ id: 'not-the-snapshot-id', status: 'completed', ...fields }),
    metadata: { fromCache, hasPendingWrites }
});

it('returns last-known same-scope SDK content without treating it as server evidence', async () => {
    const { getGame, getDoc } = adapters();
    const onReportEvidence = vi.fn();
    const options = { reportFreshness: true, onReportEvidence };
    getDoc.mockResolvedValueOnce(snapshot({ fromCache: true }))
        .mockResolvedValueOnce(snapshot({ fromCache: true, missing: true }))
        .mockResolvedValueOnce(snapshot({ hasPendingWrites: true }))
        .mockResolvedValueOnce(snapshot({ fromCache: true }))
        .mockResolvedValueOnce(snapshot());
    expect((await getGame('team-a', 'game-a', options)).id).toBe('game-a');
    expect(onReportEvidence.mock.calls).toEqual([['unverified']]);
    for (const allowCachedReport of [true, true, false]) {
        await expect(getGame('team-a', 'game-a', { ...options, allowCachedReport }))
            .rejects.toMatchObject({ code: 'allplays/game-report-unverified' });
    }
    await getGame('team-a', 'game-a', options);
    expect(onReportEvidence.mock.calls).toEqual([['unverified'], ['server']]);
});

it.each(['exact', 'sdk', 'diamond'])('does not dispatch stale %s continuations', async transport => {
    let expired = false;
    let release;
    const delayed = new Promise((resolve, reject) => { release = { resolve, reject }; });
    const gamePath = 'sharedGames/shared-a';
    const gameId = transport === 'diamond' ? 'shared::' + encodeURIComponent(gamePath) : 'game-a';
    const { getGame, getDoc, getPublicGameProjection, getSourceOwnedDiamondSharedReportHydrationMode } = adapters();
    if (transport === 'exact') getPublicGameProjection.mockReturnValueOnce(delayed);
    else getDoc.mockReturnValueOnce(delayed);
    getSourceOwnedDiamondSharedReportHydrationMode.mockReturnValueOnce('required');

    const pending = getGame('team-a', gameId, {
        exactReportScores: true, exactPublicDiamondReport: true, reportFreshness: true,
        reportIsCurrent: () => !expired, preferPublicProjection: transport === 'exact'
    });
    expired = true;
    if (transport === 'diamond') release.resolve(snapshot({ ref: gamePath, fields: { homeTeamId: 'team-a' } }));
    else release.reject(Object.assign(new Error('Synthetic interrupted read'), {
        code: transport === 'sdk' ? 'permission-denied' : 'unavailable'
    }));
    await expect(pending).resolves.toBeNull();
    expect(getDoc).toHaveBeenCalledTimes(transport === 'exact' ? 0 : 1);
    expect(getPublicGameProjection).toHaveBeenCalledTimes(transport === 'exact' ? 1 : 0);
    expect(getSourceOwnedDiamondSharedReportHydrationMode).not.toHaveBeenCalled();
});

it('delivers verified participant loss and ignores cached, pending and detached observer callbacks', () => {
    const sharedPath = 'sharedGames/shared-a';
    const gameId = buildSharedGameSyntheticId(sharedPath);
    const { subscribeGame, onSnapshot, getPublicGameProjection } = adapters();
    const callback = vi.fn();
    const onUnverified = vi.fn();
    const onError = vi.fn();
    const stop = vi.fn();
    onSnapshot.mockReturnValue(stop);
    const unsubscribe = subscribeGame('team-a', gameId, callback, onError, {
        exactReportScores: true, reportFreshness: true, onUnverified
    });
    const [ref, options, next, fail] = onSnapshot.mock.calls[0];
    expect(ref.path).toBe(sharedPath);
    expect(options).toEqual({ includeMetadataChanges: true });
    const valid = { ref: sharedPath, fields: { homeTeamId: 'team-a' } };
    next(snapshot({ ...valid, fromCache: true }));
    next(snapshot({ ...valid, hasPendingWrites: true }));
    expect(onUnverified).toHaveBeenCalledTimes(2);
    expect(callback).not.toHaveBeenCalled();
    next(snapshot(valid));
    next(snapshot({ ref: sharedPath, fields: { homeTeamId: 'team-b' } }));
    expect(callback.mock.calls).toEqual([
        [expect.objectContaining({ id: gameId, isHome: true })],
        [null]
    ]);
    unsubscribe();
    next(snapshot(valid));
    fail(Object.assign(new Error('Synthetic denied read'), { code: 'permission-denied' }));
    expect(callback).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect(getPublicGameProjection).not.toHaveBeenCalled();
});

it('keeps shared participation loss separate from permission, absence, and provisional data', async () => {
    const { getGame, getDoc } = adapters();
    const sharedPath = 'sharedGames/shared-a';
    const game = buildSharedGameSyntheticId(sharedPath);
    const onEvidence = vi.fn();
    const watch = { onEvidence, readOnlyEvidence: true };
    const fields = { homeTeamId: 'other', liveResetAt: 120, createdAt: 10 };
    getDoc.mockResolvedValueOnce(snapshot({ ref: sharedPath, fields, fromCache: true }))
        .mockResolvedValueOnce(snapshot({ ref: sharedPath, fields }))
        .mockResolvedValueOnce(snapshot({ ref: sharedPath, missing: true }));
    await getGame('team-a', game, watch);
    await getGame('team-a', game, watch);
    await getGame('team-a', game, watch);
    expect(onEvidence.mock.calls.map(([result]) => result)).toMatchObject([
        { source: 'raw', state: 'unverified', confirmed: false, data: null, stamp: null },
        { source: 'raw', state: 'participation-lost', confirmed: true, data: null, stamp: null },
        { source: 'raw', state: 'missing', confirmed: true, data: null, stamp: null }
    ]);
});

it('isolates a throwing evidence sink and stops after a sink retires the bootstrap', async () => {
    const { getGame, getDoc, getPublicGameProjection } = adapters();
    getDoc.mockResolvedValueOnce(snapshot());
    await expect(getGame('team-a', 'game-a', {
        onEvidence: () => { throw new Error('failed observer'); }
    })).resolves.toMatchObject({ id: 'not-the-snapshot-id' });
    let current = true;
    getDoc.mockRejectedValueOnce(Object.assign(new Error('inactive'), { code: 'permission-denied' }));
    await expect(getGame('team-a', 'game-a', {
        onEvidence: () => { current = false; }, evidenceIsCurrent: () => current
    })).resolves.toBeNull();
    expect(getPublicGameProjection).not.toHaveBeenCalled();
});

it('only delivers settled current projection polls and cleans up after permission continuation', async () => {
    vi.useFakeTimers();
    try {
        const { subscribeGame, onSnapshot, getPublicGameProjection } = adapters();
        const callbacks = vi.fn();
        const sink = vi.fn();
        const stop = vi.fn();
        const pending = [];
        getPublicGameProjection.mockImplementation(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
        onSnapshot.mockReturnValue(stop);
        const unsubscribe = subscribeGame('team-a', 'game-a', callbacks, vi.fn(), { onEvidence: sink });
        const [, , , error] = onSnapshot.mock.calls[0];
        error(Object.assign(new Error('synthetic denial'), { code: 'permission-denied' }));
        expect(sink.mock.lastCall[0]).toMatchObject({ source: 'raw', state: 'permission-transition' });
        await vi.advanceTimersByTimeAsync(15000);
        pending[1].resolve({ liveResetAt: new Date(120), rawPrivateField: 'not evidence' });
        await Promise.resolve();
        pending[0].resolve({ liveResetAt: new Date(5) });
        await Promise.resolve();
        expect(sink).toHaveBeenCalledTimes(2);
        expect(sink.mock.lastCall[0]).toMatchObject({ source: 'projection', state: 'projected', data: { liveResetAt: new Date(120) } });
        expect(sink.mock.lastCall[0].data).not.toHaveProperty('rawPrivateField');
        expect(callbacks).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(15000);
        unsubscribe();
        pending[2].reject(new Error('obsolete'));
        await vi.runAllTimersAsync();
        expect(stop).toHaveBeenCalledOnce();
        expect(sink).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
});
