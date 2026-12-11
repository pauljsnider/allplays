import { pathToFileURL } from 'node:url';

const DEFAULT_SHARE_ORIGIN = 'https://game-flow-c6311.web.app';
const DEFAULT_EXPECTED_ORIGIN = 'https://allplays.ai';
const DEFAULT_EXPECTED_VIEWER_PATH = '/live-game-overlay.html';
const LEGACY_PRE_MIGRATION_VIEWER_PATH = '/live-game.html';
const DEFAULT_TIMEOUT_MS = 10_000;
const HIGHLIGHT_CLIP_START = '2000';
const HIGHLIGHT_CLIP_END = '4000';

function decodeHtmlEntities(value) {
    return String(value || '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

export function buildMigratedShareProbeRoutes({ teamId, gameId, origin = DEFAULT_SHARE_ORIGIN }) {
    const normalizedTeamId = String(teamId || '').trim();
    const normalizedGameId = String(gameId || '').trim();
    if (!normalizedTeamId || !normalizedGameId) {
        throw new Error('SMOKE_TEAM_ID and SMOKE_GAME_ID are required to verify migrated share routing.');
    }
    const baseOrigin = new URL(origin).origin;

    const makeRoute = (kind, params) => {
        const search = new URLSearchParams(params);
        return {
            kind,
            url: `${baseOrigin}/watch?${search.toString()}`,
            expectedParams: params
        };
    };

    return [
        makeRoute('watch-share', {
            teamId: normalizedTeamId,
            gameId: normalizedGameId,
            overlay: 'true'
        }),
        makeRoute('replay-share', {
            teamId: normalizedTeamId,
            gameId: normalizedGameId,
            replay: 'true',
            overlay: 'true'
        }),
        makeRoute('highlight-share', {
            teamId: normalizedTeamId,
            gameId: normalizedGameId,
            replay: 'true',
            clipStart: HIGHLIGHT_CLIP_START,
            clipEnd: HIGHLIGHT_CLIP_END,
            overlay: 'true'
        })
    ];
}

export function extractShareRedirectTarget(html) {
    if (typeof html !== 'string' || !html.trim()) return null;

    const scriptMatch = html.match(/window\.location\.replace\(("[^"]+")\)/);
    if (scriptMatch) {
        try {
            const parsed = JSON.parse(scriptMatch[1]);
            if (typeof parsed === 'string' && parsed.trim()) return parsed.trim();
        } catch {
            // Fall through to meta refresh / canonical extraction.
        }
    }

    const metaRefreshMatch = html.match(/<meta\s+http-equiv="refresh"\s+content="0;url=([^"]+)"/i);
    if (metaRefreshMatch?.[1]) {
        return decodeHtmlEntities(metaRefreshMatch[1].trim());
    }

    const canonicalMatch = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i);
    if (canonicalMatch?.[1]) {
        return decodeHtmlEntities(canonicalMatch[1].trim());
    }

    return null;
}

export function assertMigratedShareResponse({
    kind,
    status,
    contentType = '',
    html,
    expectedParams,
    expectedOrigin = DEFAULT_EXPECTED_ORIGIN,
    expectedViewerPath = DEFAULT_EXPECTED_VIEWER_PATH
}) {
    if (status !== 200) {
        throw new Error(`${kind}: expected HTTP 200 from share preview function, received ${status}.`);
    }
    if (!String(contentType || '').toLowerCase().includes('text/html')) {
        throw new Error(`${kind}: expected text/html share preview response, received "${contentType}".`);
    }
    const redirectTarget = extractShareRedirectTarget(html);
    if (!redirectTarget) {
        throw new Error(`${kind}: share preview response is missing a migrated redirect destination.`);
    }

    let parsed;
    try {
        parsed = new URL(redirectTarget);
    } catch {
        throw new Error(`${kind}: share preview returned an invalid redirect destination "${redirectTarget}".`);
    }

    const normalizedExpectedOrigin = new URL(expectedOrigin).origin;
    if (parsed.origin !== normalizedExpectedOrigin) {
        throw new Error(`${kind}: expected redirect origin ${normalizedExpectedOrigin}, received ${parsed.origin}.`);
    }
    if (parsed.pathname === LEGACY_PRE_MIGRATION_VIEWER_PATH) {
        throw new Error(`${kind}: share route resolved to pre-migration viewer ${LEGACY_PRE_MIGRATION_VIEWER_PATH} instead of ${expectedViewerPath}.`);
    }
    if (parsed.pathname !== expectedViewerPath) {
        throw new Error(`${kind}: expected migrated viewer ${expectedViewerPath}, received ${parsed.pathname}.`);
    }

    for (const [key, expectedValue] of Object.entries(expectedParams)) {
        const actual = parsed.searchParams.get(key);
        if (actual !== String(expectedValue)) {
            throw new Error(`${kind}: expected query parameter ${key}=${expectedValue}, received ${actual ?? 'missing'}.`);
        }
    }

    return {
        kind,
        redirectTarget: parsed.toString()
    };
}

export async function verifyMigratedShareRouting({
    teamId,
    gameId,
    origin = DEFAULT_SHARE_ORIGIN,
    expectedOrigin = DEFAULT_EXPECTED_ORIGIN,
    expectedViewerPath = DEFAULT_EXPECTED_VIEWER_PATH,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS
}) {
    if (typeof fetchImpl !== 'function') {
        throw new Error('fetch implementation is required.');
    }
    const routes = buildMigratedShareProbeRoutes({ teamId, gameId, origin });
    const results = [];

    for (const route of routes) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetchImpl(route.url, {
                method: 'GET',
                redirect: 'manual',
                signal: controller.signal
            });
            const html = await response.text();
            results.push(assertMigratedShareResponse({
                kind: route.kind,
                status: response.status,
                contentType: response.headers?.get?.('content-type') || '',
                html,
                expectedParams: route.expectedParams,
                expectedOrigin,
                expectedViewerPath
            }));
        } finally {
            clearTimeout(timer);
        }
    }

    return results;
}

async function main() {
    const origin = process.argv[2] || process.env.SMOKE_SHARE_ORIGIN || DEFAULT_SHARE_ORIGIN;
    const teamId = process.env.SMOKE_TEAM_ID || '';
    const gameId = process.env.SMOKE_GAME_ID || '';
    const results = await verifyMigratedShareRouting({ teamId, gameId, origin });
    for (const entry of results) {
        console.log(`[share-routing-smoke] ${entry.kind}: OK -> ${entry.redirectTarget}`);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        console.error(`[share-routing-smoke] FAILED: ${error?.message || error}`);
        process.exit(1);
    });
}
