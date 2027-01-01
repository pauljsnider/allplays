import { createClassicGuard } from '../../js/classic-player-stat-guard.js';

export function snapshot(ref, value) {
    return { ref, id: ref.path.split('/').at(-1), exists: () => value !== undefined, data: () => value,
        metadata: { fromCache: false, hasPendingWrites: false } };
}

export function inventory(query, docs) {
    return { query, docs, size: docs.length, empty: docs.length === 0,
        metadata: { fromCache: false, hasPendingWrites: false } };
}

export function storeReader(store) {
    const list = query => inventory(query, [...store].filter(([key]) => key.startsWith(query.path + '/'))
        .map(([path, value]) => snapshot({ path }, value)));
    return {
        db: {}, doc: (_, ...parts) => ({ path: parts.join('/') }), collection: (_, path) => ({ path }),
        getDocFromServer: ref => snapshot(ref, store.get(ref.path)),
        getDocsFromServer: list,
        getCountFromServer: query => ({ query, data: () => ({ count: list(query).size }) })
    };
}

export async function loadedGuard(game, options = {}) {
    const guard = createClassicGuard({ teamId: 't', gameId: 'g', uid: 'coach', active: () => true, status: {},
        ...storeReader(new Map([['teams/t/games/g', game]])), ...options });
    await guard.load(game, { columns: ['PTS'] });
    if (!guard.ready) throw Error('Expected loaded tracker');
    return guard;
}
