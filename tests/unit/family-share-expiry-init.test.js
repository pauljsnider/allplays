// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readFamilyPage() {
    return readFileSync(path.join(repoRoot, 'family.html'), 'utf8');
}

function extractFamilyModuleScript(source) {
    const matches = [...source.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
    const moduleScript = matches.at(-1)?.[1];
    if (!moduleScript) {
        throw new Error('Could not find family module script');
    }

    return moduleScript.replace(/^\s*import[\s\S]*?;\s*$/gm, '');
}

async function flushAsyncWork() {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
}

function createHarness({
    projection,
    projectionError = null,
    url = 'https://example.test/family.html?token=share-token'
}) {
    const familyPage = readFamilyPage();
    const moduleScript = extractFamilyModuleScript(familyPage);
    const dom = new JSDOM(familyPage, {
        url,
        runScripts: 'outside-only'
    });

    const mocks = {
        getFamilyShareView: projectionError
            ? vi.fn().mockRejectedValue(projectionError)
            : vi.fn().mockResolvedValue(projection),
        getFamilyShareToken: vi.fn().mockRejectedValue(new Error('raw token fallback must not run')),
        resolveFamilyShareTokenChildren: vi.fn().mockRejectedValue(new Error('legacy resolver must not run')),
        getTeam: vi.fn().mockRejectedValue(new Error('direct team read must not run')),
        getGames: vi.fn().mockRejectedValue(new Error('direct games read must not run')),
        getTrackedCalendarEventUids: vi.fn().mockRejectedValue(new Error('direct tracking read must not run')),
        hasReplayVideoEvidence: vi.fn().mockReturnValue(false),
        resolveScheduleWatchCta: vi.fn().mockReturnValue(null),
        renderHeader: vi.fn(),
        renderFooter: vi.fn(),
        escapeHtml: (value = '') => String(value)
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;')
            .replaceAll("'", '&#39;'),
        expandRecurrence: vi.fn().mockReturnValue([]),
        alert: vi.fn(),
        console: {
            error: vi.fn(),
            warn: vi.fn(),
            log: vi.fn()
        }
    };

    const context = vm.createContext({
        ...mocks,
        window: dom.window,
        document: dom.window.document,
        navigator: dom.window.navigator,
        location: dom.window.location,
        URL: dom.window.URL,
        URLSearchParams: dom.window.URLSearchParams,
        Blob: dom.window.Blob,
        setTimeout,
        clearTimeout,
        Date,
        Promise,
        Map,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Math,
        JSON,
        globalThis: {}
    });

    vm.runInContext(moduleScript, context);

    return {
        dom,
        document: dom.window.document,
        mocks
    };
}

describe('family share page init projection and expiry handling', () => {
    it('shows the explicit expired-link message when getFamilyShareView reports expired without calling raw token fallback', async () => {
        const harness = createHarness({
            projectionError: { code: 'functions/permission-denied', details: { reason: 'expired' } }
        });

        await flushAsyncWork();

        expect(harness.mocks.getFamilyShareView).toHaveBeenCalledWith('share-token');
        expect(harness.mocks.getFamilyShareToken).not.toHaveBeenCalled();
        expect(harness.document.getElementById('page-loading').classList.contains('hidden')).toBe(true);
        expect(harness.document.getElementById('page-error').classList.contains('hidden')).toBe(false);
        expect(harness.document.getElementById('page-error-title').textContent).toBe('This link has expired');
        expect(harness.document.getElementById('page-error-detail').textContent).toBe('Ask the parent to create a new family share link. Expired links never load player, team, or schedule details.');
        expect(harness.document.getElementById('page-main').classList.contains('hidden')).toBe(true);
        expect(harness.mocks.renderHeader).not.toHaveBeenCalled();
        expect(harness.mocks.getTeam).not.toHaveBeenCalled();
    });

    it('fails closed on generic callable errors without reading raw tokens or teams', async () => {
        const harness = createHarness({
            projectionError: new Error('projection unavailable')
        });

        await flushAsyncWork();

        expect(harness.mocks.getFamilyShareView).toHaveBeenCalledWith('share-token');
        expect(harness.mocks.getFamilyShareToken).not.toHaveBeenCalled();
        expect(harness.mocks.resolveFamilyShareTokenChildren).not.toHaveBeenCalled();
        expect(harness.mocks.getTeam).not.toHaveBeenCalled();
        expect(harness.document.getElementById('page-loading').classList.contains('hidden')).toBe(true);
        expect(harness.document.getElementById('page-error').classList.contains('hidden')).toBe(false);
        expect(harness.document.getElementById('page-error-title').textContent).toBe('Unable to load family page');
        expect(harness.document.getElementById('page-main').classList.contains('hidden')).toBe(true);
    });

    it('fails closed on unsupported projection versions without calling raw token fallback', async () => {
        const harness = createHarness({
            projection: {
                projectionVersion: 1,
                presentation: { label: 'Legacy Projection' },
                children: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Rockets', playerName: 'Ava' }],
                teams: []
            }
        });

        await flushAsyncWork();

        expect(harness.mocks.getFamilyShareView).toHaveBeenCalledWith('share-token');
        expect(harness.mocks.getFamilyShareToken).not.toHaveBeenCalled();
        expect(harness.document.getElementById('page-error').classList.contains('hidden')).toBe(false);
        expect(harness.document.getElementById('page-error-title').textContent).toBe('Unable to load family page');
        expect(harness.document.getElementById('page-main').classList.contains('hidden')).toBe(true);
        expect(harness.mocks.renderHeader).not.toHaveBeenCalled();
    });

    it('continues through init for a valid non-expired projectionVersion 2 response', async () => {
        const harness = createHarness({
            projection: {
                projectionVersion: 2,
                presentation: {
                    label: 'Grandma Share',
                    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
                },
                children: [{ teamId: 'team-1', playerId: 'player-1', teamName: 'Rockets', playerName: 'Ava' }],
                teams: [{
                    teamId: 'team-1',
                    teamName: 'Rockets',
                    games: []
                }],
                externalEvents: [],
                calendarWarnings: []
            }
        });

        await flushAsyncWork();
        await flushAsyncWork();

        expect(harness.mocks.getFamilyShareView).toHaveBeenCalledWith('share-token');
        expect(harness.mocks.getFamilyShareToken).not.toHaveBeenCalled();
        expect(harness.mocks.getTeam).not.toHaveBeenCalled();
        expect(harness.mocks.renderHeader).toHaveBeenCalled();
        expect(harness.document.getElementById('page-error').classList.contains('hidden')).toBe(true);
        expect(harness.document.getElementById('page-loading').classList.contains('hidden')).toBe(true);
        expect(harness.document.getElementById('page-main').classList.contains('hidden')).toBe(false);
        expect(harness.document.getElementById('page-title').textContent).toBe('Grandma Share');
        expect(harness.document.getElementById('players-list').textContent).toContain('Ava');
        expect(harness.document.title).toBe('Grandma Share - ALL PLAYS');
    });
});
