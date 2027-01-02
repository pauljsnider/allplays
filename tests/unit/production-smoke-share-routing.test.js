import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
    assertMigratedShareResponse,
    buildMigratedShareProbeRoutes,
    extractShareRedirectTarget,
    verifyMigratedShareRouting
} from '../../scripts/verify-migrated-share-routing.mjs';

function makeShareHtml(redirectUrl) {
    const escaped = redirectUrl.replace(/&/g, '&amp;');
    return `<!DOCTYPE html>
<html>
<head>
  <link rel="canonical" href="${escaped}">
  <meta http-equiv="refresh" content="0;url=${escaped}">
</head>
<body>
  <script>window.location.replace(${JSON.stringify(redirectUrl)});</script>
</body>
</html>`;
}

describe('migrated share routing production smoke verifier', () => {
    it('builds bounded watch-share, replay-share, and highlight-share routes with the overlay migration marker', () => {
        const routes = buildMigratedShareProbeRoutes({
            teamId: 'smoke-team',
            gameId: 'smoke-game',
            origin: 'https://game-flow-c6311.web.app'
        });

        expect(routes.map((r) => r.kind)).toEqual(['watch-share', 'replay-share', 'highlight-share']);
        expect(routes[0].url).toBe('https://game-flow-c6311.web.app/watch?teamId=smoke-team&gameId=smoke-game&overlay=true');
        expect(routes[1].url).toBe('https://game-flow-c6311.web.app/watch?teamId=smoke-team&gameId=smoke-game&replay=true&overlay=true');
        expect(routes[2].url).toBe('https://game-flow-c6311.web.app/watch?teamId=smoke-team&gameId=smoke-game&replay=true&clipStart=2000&clipEnd=4000&overlay=true');
    });

    it('passes when watch, replay, and highlight share routes resolve to live-game-overlay.html with preserved query params', async () => {
        const fetchImpl = vi.fn(async (url) => {
            const parsed = new URL(url);
            const redirectUrl = `https://allplays.ai/live-game-overlay.html?${parsed.searchParams.toString()}`;
            return {
                status: 200,
                headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
                text: async () => makeShareHtml(redirectUrl)
            };
        });

        const results = await verifyMigratedShareRouting({
            teamId: 'smoke-team',
            gameId: 'smoke-game',
            fetchImpl
        });

        expect(fetchImpl).toHaveBeenCalledTimes(3);
        expect(results).toEqual([
            {
                kind: 'watch-share',
                redirectTarget: 'https://allplays.ai/live-game-overlay.html?teamId=smoke-team&gameId=smoke-game&overlay=true'
            },
            {
                kind: 'replay-share',
                redirectTarget: 'https://allplays.ai/live-game-overlay.html?teamId=smoke-team&gameId=smoke-game&replay=true&overlay=true'
            },
            {
                kind: 'highlight-share',
                redirectTarget: 'https://allplays.ai/live-game-overlay.html?teamId=smoke-team&gameId=smoke-game&replay=true&clipStart=2000&clipEnd=4000&overlay=true'
            }
        ]);
    });

    it('fails when any route serves the pre-migration live-game.html destination or drops overlay/clip params', () => {
        expect(() => assertMigratedShareResponse({
            kind: 'watch-share',
            status: 200,
            contentType: 'text/html; charset=utf-8',
            html: makeShareHtml('https://allplays.ai/live-game.html?teamId=smoke-team&gameId=smoke-game&overlay=true'),
            expectedParams: { teamId: 'smoke-team', gameId: 'smoke-game', overlay: 'true' }
        })).toThrow(/pre-migration viewer \/live-game\.html/);

        expect(() => assertMigratedShareResponse({
            kind: 'highlight-share',
            status: 200,
            contentType: 'text/html; charset=utf-8',
            html: makeShareHtml('https://allplays.ai/live-game-overlay.html?teamId=smoke-team&gameId=smoke-game&replay=true&overlay=true'),
            expectedParams: { teamId: 'smoke-team', gameId: 'smoke-game', replay: 'true', clipStart: '2000', clipEnd: '4000', overlay: 'true' }
        })).toThrow(/clipStart=2000/);

        expect(() => assertMigratedShareResponse({
            kind: 'replay-share',
            status: 503,
            contentType: 'text/plain',
            html: 'temporarily unavailable',
            expectedParams: { teamId: 'smoke-team', gameId: 'smoke-game', replay: 'true', overlay: 'true' }
        })).toThrow(/expected HTTP 200/);
    });

    it('extracts redirect target from meta refresh fallback and wires the gate behind release-proof in post-deploy-smoke.yml', () => {
        const metaOnly = '<meta http-equiv="refresh" content="0;url=https://allplays.ai/live-game-overlay.html?teamId=t&amp;gameId=g&amp;overlay=true">';
        expect(extractShareRedirectTarget(metaOnly)).toBe('https://allplays.ai/live-game-overlay.html?teamId=t&gameId=g&overlay=true');

        const workflow = readFileSync('.github/workflows/post-deploy-smoke.yml', 'utf8');
        expect(workflow.indexOf('needs: release-proof')).toBeGreaterThan(-1);
        expect(workflow.indexOf('Verify migrated share routing')).toBeGreaterThan(workflow.indexOf('needs: release-proof'));
        expect(workflow).toContain('node scripts/verify-migrated-share-routing.mjs https://game-flow-c6311.web.app');
        expect(workflow).toContain('if [[ "$MIGRATED_SHARE_ROUTING_OUTCOME" != "success" ]]; then');
    });
});
