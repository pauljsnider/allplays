import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { buildSharedGameSyntheticId, decodeSharedGameSyntheticId, isSharedGameSyntheticId, projectSharedGameForTeam } from '../../js/shared-games.js';

const source = readFileSync(new URL('../../js/db.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('function unverifiedReportGame('), source.indexOf('export async function getGameEvents('));

function adapters(overrides = {}) {
    const deps = {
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
