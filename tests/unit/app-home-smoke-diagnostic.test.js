import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppFailureRecorder, routeTimings } from '../smoke/helpers/app-route-diagnostic.js';

afterEach(() => vi.restoreAllMocks());

it.each([
    ['players', 'players', true, false, 0],
    ['private-secret', '[other-section]', false, true, 2],
    ['', 'today', false, false, 1]
])('records only fixed Home state booleans, enum, and count for section %s', async (
    section,
    expectedSection,
    empty,
    retry,
    playerLinkCount
) => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'home-smoke-diagnostic-'));
    const page = new EventEmitter();
    const forbidden = vi.fn(() => { throw new Error('private payload read'); });
    const locator = (visible, count = 0) => ({
        isVisible: async () => visible,
        count: async () => count,
        first() { return this; },
        innerText: forbidden,
        textContent: forbidden,
        getAttribute: forbidden,
        evaluate: forbidden
    });
    page.url = () => `https://private-user:private-pass@allplays.ai/app/?token=private-secret#/home${section ? `?section=${section}&account=private-account` : ''}`;
    page.locator = (selector) => {
        if (selector === 'main a[href^="#/players/"]') return locator(playerLinkCount > 0, playerLinkCount);
        return locator(selector.includes('data-home-section="players"'));
    };
    page.getByText = (text) => locator(text === 'No players linked yet' && empty);
    page.getByRole = (role, options) => locator(role === 'button' && options?.name === 'Retry loading Home' && retry);
    page.evaluate = forbidden;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const recorder = createAppFailureRecorder(page);
    routeTimings.set(page, {
        url: 'https://allplays.ai/app/#/home?section=players&token=private-secret',
        startedAt: Date.now()
    });
    try {
        await recorder.attach({ retry: 0, outputPath: (name) => path.join(folder, name) });
        const text = await readFile(path.join(folder, 'app-route-diagnostic.json'), 'utf8');
        const diagnostic = JSON.parse(text);
        expect(diagnostic.state.home).toEqual({
            section: expectedSection,
            selected: ['players'],
            loading: false,
            emptyPlayers: empty,
            playerHeading: false,
            retryVisible: retry,
            playerLinkCount
        });
        expect(diagnostic.navigation.homeSection).toBe('players');
        expect(text).not.toMatch(/private|https:|account|token|password/i);
        expect(forbidden).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(`SMOKE_FAILURE_DIAGNOSTIC ${text}`);
    } finally {
        recorder.dispose();
        await rm(folder, { recursive: true, force: true });
    }
});
