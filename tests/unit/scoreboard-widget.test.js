import { getReportTerminalStatus, parseFinalReportScore, publicReportTerminalStatus } from '../../js/final-game-lock.js';
import { buildSharedGameSyntheticId, decodeSharedGameSyntheticId } from '../../js/shared-games.js';
import { buildGameReportShareUrl } from '../../js/game-share-links.js';
import { getGameReplayLifecycle } from '../../js/game-replay-video.js';
import { renderGameVisualsMarkup } from '../../js/public-page-ux.js';
import { getTeamScorePair } from '../../js/season-record.js';
import { resolveGameOpponentLabel } from '../../js/game-opponent-label.js';
import { releaseVersion } from '../helpers/browser-release.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const { buildPublicGamesResponse, serializePublicGame } = createRequire(import.meta.url)('../../functions/public-team-api-core.cjs');

function readPage(relativePath) {
    return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

// Exercise the shipped mapping on regular (non-Diamond, non-shared) projections.
const dbSource = readPage('js/db.js');
const mapperStart = dbSource.indexOf('function mapPublicGameProjection(');
const mapProjection = new Function('mapExactPublicDiamondEnvelope', 'decodeSharedGameSyntheticId', 'publicReportTerminalStatus', `
    ${dbSource.slice(mapperStart, dbSource.indexOf('\n}', mapperStart) + 2)}
    return mapPublicGameProjection;
`)(() => null, decodeSharedGameSyntheticId, publicReportTerminalStatus);

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatShortDate(date) {
    return date.toISOString().slice(5, 10);
}

function formatTime(date) {
    return date.toISOString().slice(11, 16);
}

function extractWidgetHarness({ getTeam, getGames, getUrlParams }) {
    const source = readPage('widget-scoreboard.html');
    const script = source.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error('Unable to locate widget module script');

    const executableScript = script
        .replace(/^\s*import .*$/gm, '')
        .replace(/\n\s*window\.addEventListener\('pagehide', clearRefreshTimer\);/, '')
        .replace(/\n\s*window\.addEventListener\('beforeunload', clearRefreshTimer\);/, '')
        .replace(/\n\s*init\(\);\s*$/, '');

    return new Function(
        'getTeam',
        'getGames',
        'getUrlParams',
        'formatShortDate',
        'formatTime',
        'escapeHtml',
        'resolveGameOpponentLabel',
        `${executableScript}; return { state, selectWidgetGames, getGameUrl, renderGame, renderEmpty, loadWidget, init };`
    )(getTeam, getGames, getUrlParams, formatShortDate, formatTime, escapeHtml, resolveGameOpponentLabel);
}

function extractReportHarness({ getGame, document, getUrlParams, subscribeGame = () => () => {}, shareOrCopy = vi.fn() }) {
    const source = readPage('game.html');
    const block = (from, to, offset = 0) => {
        const start = source.indexOf(from, offset);
        const end = source.indexOf(to, start + from.length);
        if (start < 0 || end < 0) throw new Error(`Could not extract report section: ${from}`);
        return source.slice(start, end);
    };
    const start = source.indexOf('async function loadGame(');
    // Keep real request ordering, identity checks, header, share callback, scoring
    // rendering and error handler. Supply independent stats/period inputs locally.
    return new Function('deps', `
        const { getGame, document, getUrlParams, shareOrCopy, getTeamScorePair, resolveGameOpponentLabel,
            getGameReplayLifecycle, renderGameVisualsMarkup, buildGameReportShareUrl, escapeHtml, subscribeGame,
            getReportTerminalStatus, parseFinalReportScore, buildSharedGameSyntheticId, decodeSharedGameSyntheticId } = deps;
        const window = document.defaultView;
        const { AbortController, navigator } = window;
        const authBoundActionController = new AbortController();
        const clearManagerGameReportOnAuthChange = () => {};
        const getTeam = async () => ({ name: 'Managed', sport: 'Basketball' });
        const getPlayers = async () => [];
        const auth = { get currentUser() { return currentUser; } };
        const onAuthStateChanged = () => () => {};
        const FINAL_GAME_CORRECTIONS_ENABLED = false;
        const isFreshReportSnapshot = snapshot => snapshot?.metadata?.fromCache === false && snapshot.metadata.hasPendingWrites === false;
        const getUserProfile = async () => null;
        const getTeamAccessInfo = () => ({ hasAccess: false });
        const getDelegatedTeamContext = async () => null;
        const isDiamondV2Game = () => false;
        const formatDate = () => 'Jul 6';
        const formatShortDate = () => 'Jul 6';
        const renderReplayReportAction = () => '';
        const prependTeamBanner = () => {};
        const renewAuthBoundActionLifecycle = () => {};
        const showToast = () => {};
        let currentUser = null, gameLoadGeneration = 0, gameLoaded = false;
        let gameLoadPromise = null, gameLoadedForAuthenticatedUser = false;
        let canManageStatSheet, canEditSummary, canReadClassicTeamStats, canViewDiamondPrivateStats,
            canManageReplayVideo, canRemoveReplayVideoOutsideFinal;
        ${block('let stopReportObservation', 'let summaryExpanded')}
        ${block('function isCurrentGameLoad(', 'function renewAuthBoundActionLifecycle(')}
        ${block('function resolveGameReportScoreView(', 'function formatMMSS(')}
        ${block('function hasClassicTeamManagerGrant(', '// Render Summary')}
                const freshPeriodEvents = true;
                const freshPeriodConfig = { id: 'basketball', columns: ['PTS'] };
                const publicStatus = 'unavailable';
                const reportColumns = { statKeys: [], statLabels: {} };
                const filterPlayingTimeStatColumns = value => value;
                const excludePlayingTime = false;
                const events = ['Q1', 'Q2', 'Q3', 'Q4'].flatMap((period, i) => [
                    { type: 'stat', statKey: 'PTS', value: i === 0 ? 12 : 10, side: 'team', period },
                    { type: 'stat', statKey: 'PTS', value: i === 0 ? 8 : 10, side: 'opponent', period }
                ]);
                ${block('function renderVisualsAndInsights(', 'if (!diamondGame && publicStatus', start)}
                }
                renderVisualsAndInsights();
            ${block('} catch (error) {\n                if (!isCurrentGameLoad(generation, expectedUid)) return;\n                reportFailed', '</script>', start)}
        return {
            loadGame,
            setUid(uid) { currentUser = uid ? { uid } : null; },
            invalidate() { gameLoadGeneration++; gameLoaded = false; gameLoadPromise = null; }
        };
    `)({
        getGame, document, getUrlParams, shareOrCopy, getTeamScorePair, resolveGameOpponentLabel,
        getGameReplayLifecycle, renderGameVisualsMarkup, buildGameReportShareUrl, escapeHtml, subscribeGame,
        getReportTerminalStatus, parseFinalReportScore, buildSharedGameSyntheticId, decodeSharedGameSyntheticId
    });
}

function reportDom() {
    return new JSDOM('<main><div id="report-load-error" hidden></div><div id="report-content"><a id="back-link"></a><div id="game-header"></div><div id="game-visuals-section"></div></div></main>');
}

function assertReportLabel(document, expected) {
    expect(document.querySelector('h1 > span:last-child')?.textContent.trim()).toBe(expected);
    const caption = document.querySelector('#game-header .text-center:last-child .font-medium span');
    expect(caption?.textContent).toBe(expected);
    expect(caption?.parentElement.nextElementSibling.textContent).toBe('38');
    expect(document.querySelector('#game-header h1 b')).toBeNull();
    expect(document.querySelector('#game-visuals-section').textContent).toContain(`${expected} (38)`);
    const periodRow = document.querySelector('[aria-label="Scoring by period"] tbody tr:last-child');
    expect(periodRow?.querySelector('th').textContent).toBe(expected);
    expect([...periodRow.querySelectorAll('td')].map(td => td.textContent)).toEqual(['8', '10', '10', '10', '38']);
}

function createWidgetDom(url = 'https://example.test/widget-scoreboard.html?teamId=team%201/blue') {
    const dom = new JSDOM(readPage('widget-scoreboard.html'), { url });
    vi.spyOn(dom.window, 'setInterval').mockReturnValue(42);
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    return dom;
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete globalThis.window;
    delete globalThis.document;
});

describe('scoreboard widget embed', () => {
    it('adds team page tools to copy an iframe embed code and link', () => {
        const source = readPage('team.html');

        expect(source).toContain('id="scoreboard-widget-tools"');
        expect(source).toContain('Scoreboard widget');
        expect(source).toContain('data-copy-scoreboard-widget="embed"');
        expect(source).toContain('data-copy-scoreboard-widget="link"');
        expect(source).toContain('function buildScoreboardWidgetEmbedCode()');
        expect(source).toContain('widget-scoreboard.html?teamId=${encodeURIComponent(currentTeamId)}');
        expect(source).toContain('<iframe src="${url}"');
    });

    it('does not offer legacy scoreboard sharing controls for private teams', () => {
        const source = readPage('team.html');

        expect(source).toContain('if (currentTeam?.isPublic !== true)');
        expect(source).toContain('Scoreboard widget unavailable');
        expect(source).toContain('This team is private. Make the team public before sharing a scoreboard link or embed.');
        expect(source.indexOf('if (currentTeam?.isPublic !== true)')).toBeLessThan(source.indexOf('const widgetUrl = getScoreboardWidgetUrl();', source.indexOf('function renderScoreboardWidgetTools()')));
    });

    it('adds a read-only public widget page backed by team games', () => {
        const source = readPage('widget-scoreboard.html');

        expect(source).toContain('ALL PLAYS live scoreboard');
        expect(source).toContain(`import { getTeam, getGames } from './js/db.js?v=${releaseVersion('js/db.js')}';`);
        expect(source).toContain('const REFRESH_MS = 60000;');
        expect(source).toContain('function selectWidgetGames(games)');
        expect(source).toContain('.filter((game) => game._date && (isLive(game) || game._date >= now || (isCompleted(game) && game._date >= recentCutoff)))');
        expect(source).not.toContain('|| !isCompleted(game) || isLive(game)');
        expect(source).toContain('function renderGame(game)');
        expect(source).toContain('function isSharedScheduleMirror(game)');
        expect(source).toContain("return game?.isSharedGame === true || !!String(game?.sharedScheduleSourceTeamId || '').trim();");
        expect(source).toContain('const useStoredScoreOrder = isSharedScheduleMirror(game) || game.isHome !== false;');
        expect(source).toContain('const teamScore = useStoredScoreOrder ? homeScore : awayScore;');
        expect(source).toContain('const opponentScore = useStoredScoreOrder ? awayScore : homeScore;');
        expect(source).toContain("const scoreLabel = typeof game.isHome === 'boolean' ? 'team - opponent' : 'home - away';");
        expect(source).toContain('${teamScore} - ${opponentScore}');
        expect(source).toContain('${scoreLabel}');
        expect(source).toContain('team - opponent');
        expect(source).toContain('home - away');
        expect(source).not.toContain('tracking-wide">team - opponent</div>');
        expect(source).not.toContain('${homeScore} - ${awayScore}');
        expect(source).toContain('live-game-overlay.html?teamId=${encodeURIComponent(state.teamId)}&gameId=${encodeURIComponent(gameId)}');
        expect(source).toContain('function clearRefreshTimer()');
        expect(source).toContain("window.addEventListener('pagehide', clearRefreshTimer);");
        expect(source).toContain("window.addEventListener('beforeunload', clearRefreshTimer);");
        expect(source).toContain('Read-only public scoreboard');
    });

    it('treats legacy final games as completed recent results', () => {
        const source = readPage('widget-scoreboard.html');

        expect(source).toContain("const status = normalizeStatus(game?.status);");
        expect(source).toContain("return liveStatus === 'completed' || liveStatus === 'final' || status === 'completed' || status === 'final';");
        expect(source).toContain('.filter((game) => game._date && (isLive(game) || game._date >= now || (isCompleted(game) && game._date >= recentCutoff)))');
        expect(source).toContain("if (isCompleted(game)) return 'Final';");
        expect(source).toContain('game.html?teamId=${encodeURIComponent(state.teamId)}&gameId=${encodeURIComponent(gameId)}');
        expect(source).toContain('const showScore = isLive(game) || isCompleted(game);');
    });

    it('executes the widget DOM flow with filtering and scoreboard ordering', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-07T12:00:00Z'));
        createWidgetDom();

        const games = [
            { id: 'old-final', opponent: 'Old Final', date: '2026-06-29T12:00:00Z', liveStatus: 'completed' },
            { id: 'practice', opponent: 'Practice', type: 'practice', date: '2026-07-07T13:00:00Z' },
            { id: 'cancelled', opponent: 'Cancelled', status: 'canceled', date: '2026-07-07T14:00:00Z' },
            { id: 'upcoming-late', opponent: 'Late Upcoming', date: '2026-07-08T18:00:00Z' },
            { id: 'recent-final-newer', opponent: 'Newer Final', date: '2026-07-06T18:00:00Z', liveStatus: 'completed' },
            { id: 'live-game', opponent: 'Live Opponent', date: '2026-07-07T11:00:00Z', liveStatus: 'live' },
            { id: 'upcoming-soon', opponent: 'Soon Upcoming', date: '2026-07-07T13:00:00Z' },
            { id: 'recent-final-older', opponent: 'Older Final', date: '2026-07-05T18:00:00Z', status: 'final' }
        ];
        const harness = extractWidgetHarness({
            getTeam: vi.fn().mockResolvedValue({ name: 'Bears & Wolves' }),
            getGames: vi.fn().mockResolvedValue(games),
            getUrlParams: () => ({ teamId: 'team 1/blue' })
        });

        harness.init();
        await Promise.resolve();
        await Promise.resolve();

        expect(document.getElementById('widget-team-name').textContent).toBe('Bears & Wolves');
        expect(document.getElementById('widget-team-link').getAttribute('href')).toBe('team.html?teamId=team%201%2Fblue');

        const renderedOpponents = [...document.querySelectorAll('#widget-games h2')].map((heading) => heading.textContent);
        expect(renderedOpponents).toEqual([
            'vs. Live Opponent',
            'vs. Soon Upcoming',
            'vs. Late Upcoming',
            'vs. Newer Final',
            'vs. Older Final'
        ]);
        expect(document.getElementById('widget-games').textContent).not.toContain('Practice');
        expect(document.getElementById('widget-games').textContent).not.toContain('Cancelled');
        expect(document.getElementById('widget-games').textContent).not.toContain('Old Final');
    });

    it.each([
        ['missing', undefined, 'Linked', 'Linked'],
        ['null', null, 'Linked', 'Linked'],
        ['empty', '', 'Linked', 'Linked'],
        ['spaces', '   ', 'Linked', 'Linked'],
        ['tabs', '\t\n', 'Linked', 'Linked'],
        ['NBSP', '\u00a0', 'Linked', 'Linked'],
        ['Unicode spaces', '\u2003\u202f', 'Linked', 'Linked'],
        ['both blank', '   ', '\t', 'TBD'],
        ['explicit', '  Named  ', 'Linked', 'Named'],
        ['padded linked', '', '  Linked  ', 'Linked'],
        ['literal TBD', 'TBD', 'Linked', 'TBD'],
        ['string zero', '0', 'Linked', '0'],
        ['numeric zero', 0, 'Linked', 'Linked'],
        ['markup', '   ', '<b>Linked</b>', '<b>Linked</b>']
    ])('matches raw and public cards and reports for %s', async (_name, opponent, opponentTeamName, expected) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-07T12:00:00Z'));
        createWidgetDom();
        const teamId = 'team 1/blue';
        const id = 'away final/1';
        const raw = {
            id, opponent, opponentTeamName, title: 'Wrong title', homeTeamName: 'Wrong venue',
            date: new Date(Date.now() - 167 * 60 * 60 * 1000),
            status: 'completed', isHome: false, homeScore: 38, awayScore: 42
        };
        const list = buildPublicGamesResponse({ teamId, games: [raw] }).games;
        const snapshots = [raw, mapProjection(list[0], teamId), mapProjection(serializePublicGame(raw), teamId)];
        const getGames = vi.fn();
        const harness = extractWidgetHarness({
            getTeam: async () => ({ name: 'QA Falcons' }),
            getGames,
            getUrlParams: () => ({ teamId })
        });
        harness.state.teamId = teamId;
        for (const game of snapshots) {
            getGames.mockResolvedValue([game]);
            await harness.loadWidget();
            const details = document.querySelector('a[href="game.html?teamId=team%201%2Fblue&gameId=away%20final%2F1"]');
            expect(details).not.toBeNull();
            const card = details.closest('article');
            expect(card.querySelector('h2').textContent).toBe(`vs. ${expected}`);
            expect(card.querySelector('h2 b')).toBeNull();
            expect(card.textContent).toContain('42 - 38');

            const report = reportDom();
            const shareOrCopy = vi.fn().mockResolvedValue({ status: 'copied' });
            const getGame = vi.fn().mockResolvedValue({ ...game, sport: 'Basketball', statTrackerConfigId: 'basketball' });
            const reportHarness = extractReportHarness({
                getGame, document: report.window.document, getUrlParams: () => ({ teamId, gameId: id }), shareOrCopy
            });
            if (game === raw) reportHarness.setUid('fixture-coach');
            await reportHarness.loadGame();
            expect(getGame).toHaveBeenCalledWith(teamId, id, {
                exactPublicDiamondReport: true, preferPublicProjection: game !== raw,
                reportFreshness: true, exactReportScores: true, allowCachedReport: true, onReportEvidence: expect.any(Function), onCanonicalRead: expect.any(Function),
                reportIsCurrent: expect.any(Function)
            });
            assertReportLabel(report.window.document, expected);
            report.window.document.getElementById('share-report-btn').click();
            const url = 'https://share.allplays.ai/report?teamId=team+1%2Fblue&gameId=away+final%2F1';
            const text = `Game report: Managed vs ${expected} — Jul 6`;
            expect(shareOrCopy).toHaveBeenCalledExactlyOnceWith({ title: 'Game report', text, url, clipboardText: `${text}\n${url}` });
            report.window.close();
        }
    });

    it('keeps the 168-hour boundary and eight-card cap and replaces the same game after refresh', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-07T12:00:00Z'));
        createWidgetDom();
        const makeFinal = (id, hoursAgo, opponent) => ({
            id, opponent, opponentTeamName: 'Linked', status: 'completed',
            date: new Date(Date.now() - hoursAgo * 3600000)
        });
        let finishRefresh;
        const upcoming = { id: 'future/1', opponent: 'Upcoming', date: new Date(Date.now() + 3600000) };
        const getGames = vi.fn()
            .mockResolvedValueOnce([
                makeFinal('outside', 169, 'Too old'), makeFinal('edge', 168, 'Edge'),
                makeFinal('recent', 167, 'Recent'), upcoming
            ])
            .mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }))
            .mockRejectedValueOnce(new Error('Unavailable'))
            .mockResolvedValueOnce([makeFinal('recent', 167, '   ')]);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const harness = extractWidgetHarness({ getTeam: async () => ({ name: 'QA Falcons' }), getGames });
        harness.state.teamId = 'team';
        const cards = () => [...document.querySelectorAll('#widget-games article h2')].map(node => node.textContent);

        await harness.loadWidget();
        expect(cards()).toEqual(['vs. Upcoming', 'vs. Recent', 'vs. Edge']);
        const futureLink = document.querySelector('a[href="live-game-overlay.html?teamId=team&gameId=future%2F1"]');
        expect(futureLink.closest('article').textContent).not.toContain('home - away');
        const refresh = harness.loadWidget();
        await Promise.resolve();
        expect(cards()).toContain('vs. Recent');
        finishRefresh(Array.from({ length: 9 }, (_, i) => makeFinal(i === 0 ? 'recent' : `other-${i}`, 167 + i / 9, `Next ${i}`)).reverse());
        await refresh;
        expect(cards()).toEqual(Array.from({ length: 8 }, (_, i) => `vs. Next ${i}`));
        await harness.loadWidget();
        expect(document.getElementById('widget-games').textContent).toContain('Unable to load the scoreboard right now.');
        await harness.loadWidget();
        expect(cards()).toEqual(['vs. Linked']);
    });

    it.each(['uid', 'generation', 'team route', 'game route'])('does not share from a report stale by %s', async (change) => {
        const document = reportDom().window.document;
        const shareOrCopy = vi.fn().mockResolvedValue({ status: 'shared' });
        const route = { teamId: 'team', gameId: 'game' };
        const harness = extractReportHarness({
            document, shareOrCopy, getUrlParams: () => ({ ...route }),
            getGame: async () => ({ status: 'completed', opponent: '   ', opponentTeamName: 'Linked' })
        });
        await harness.loadGame();
        const button = document.getElementById('share-report-btn');
        button.click();
        expect(shareOrCopy).toHaveBeenCalledTimes(1);
        if (change === 'uid') harness.setUid('new-user');
        if (change === 'generation') harness.invalidate();
        if (change === 'team route') route.teamId = 'next-team';
        if (change === 'game route') route.gameId = 'next-game';
        button.click();
        expect(shareOrCopy).toHaveBeenCalledTimes(1);
        document.defaultView.close();
    });

    it.each([[false, false], [true, false], [false, true], [true, true]])(
        'ignores a superseded report read (reject=%s, settles first=%s)', async (reject, settlesFirst) => {
            const document = reportDom().window.document;
            const shareOrCopy = vi.fn().mockResolvedValue({ status: 'copied' });
            const route = { teamId: 'team', gameId: 'old' };
            const getGame = vi.fn().mockImplementationOnce(() => new Promise((resolve, fail) => {
                finishOld = () => reject ? fail(new Error('Old error')) : resolve({ opponent: 'Old Result' });
            })).mockResolvedValueOnce({ opponent: '   ', opponentTeamName: 'New Result' });
            let finishOld;
            const harness = extractReportHarness({ document, getGame, getUrlParams: () => ({ ...route }), shareOrCopy });
            harness.setUid('fixture-coach');
            const oldLoad = harness.loadGame();
            harness.invalidate();
            harness.setUid(null);
            route.gameId = 'new';
            if (settlesFirst) {
                finishOld();
                await oldLoad;
                expect(document.querySelector('#game-header h1')).toBeNull();
            }
            await harness.loadGame();
            if (!settlesFirst) {
                finishOld();
                await oldLoad;
            }
            expect(document.querySelector('#game-header h1').textContent).toContain('New Result');
            document.getElementById('share-report-btn').click();
            expect(shareOrCopy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Game report: Managed vs New Result — Jul 6' }));
            document.defaultView.close();
        }
    );

    it('renders team-oriented away scores and route targets for live and completed games', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-07T12:00:00Z'));
        createWidgetDom();

        const harness = extractWidgetHarness({
            getTeam: vi.fn().mockResolvedValue({ name: 'Road Team' }),
            getGames: vi.fn().mockResolvedValue([
                {
                    id: 'live-game',
                    opponent: 'Live Opponent',
                    date: '2026-07-07T11:00:00Z',
                    liveStatus: 'live',
                    isHome: true,
                    homeScore: 21,
                    awayScore: 19
                },
                {
                    id: 'away-final',
                    opponent: 'Home Rival',
                    date: '2026-07-06T18:00:00Z',
                    liveStatus: 'completed',
                    isHome: false,
                    homeScore: 71,
                    awayScore: 68
                }
            ]),
            getUrlParams: () => ({ teamId: 'team 1/blue' })
        });

        harness.init();
        await Promise.resolve();
        await Promise.resolve();

        const articles = [...document.querySelectorAll('#widget-games article')];
        expect(articles).toHaveLength(2);
        expect(articles[0].querySelector('a').getAttribute('href')).toBe('live-game-overlay.html?teamId=team%201%2Fblue&gameId=live-game');
        expect(articles[1].querySelector('a').getAttribute('href')).toBe('game.html?teamId=team%201%2Fblue&gameId=away-final');
        expect(articles[1].textContent).toContain('68 - 71');
        expect(articles[1].textContent).toContain('team - opponent');
        expect(articles[1].textContent).not.toContain('71 - 68');
    });

    it('preserves mirrored shared schedule scores as team-oriented results', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-07T12:00:00Z'));
        createWidgetDom('https://example.test/widget-scoreboard.html?teamId=team-bravo');

        const harness = extractWidgetHarness({
            getTeam: vi.fn().mockResolvedValue({ name: 'Bravo FC' }),
            getGames: vi.fn().mockResolvedValue([
                {
                    id: 'mirrored-final',
                    opponent: 'Alpha FC',
                    date: '2026-07-06T18:00:00Z',
                    liveStatus: 'completed',
                    isHome: false,
                    homeScore: 5,
                    awayScore: 10,
                    sharedScheduleId: 'shared_team-alpha_game-123',
                    sharedScheduleSourceTeamId: 'team-alpha',
                    sharedScheduleOpponentTeamId: 'team-alpha',
                    sharedScheduleOpponentGameId: 'game-123'
                }
            ]),
            getUrlParams: () => ({ teamId: 'team-bravo' })
        });

        harness.init();
        await Promise.resolve();
        await Promise.resolve();

        const article = document.querySelector('#widget-games article');
        expect(article.textContent).toContain('5 - 10');
        expect(article.textContent).toContain('team - opponent');
        expect(article.textContent).not.toContain('10 - 5');
    });

    it('shows the empty state when no games qualify', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-07T12:00:00Z'));
        createWidgetDom();

        const harness = extractWidgetHarness({
            getTeam: vi.fn().mockResolvedValue({ name: 'Quiet Team' }),
            getGames: vi.fn().mockResolvedValue([
                { id: 'practice', type: 'practice', opponent: 'Practice', date: '2026-07-07T13:00:00Z' },
                { id: 'old-final', opponent: 'Old Final', date: '2026-06-01T12:00:00Z', liveStatus: 'completed' },
                { id: 'cancelled', opponent: 'Cancelled', status: 'canceled', date: '2026-07-08T12:00:00Z' }
            ]),
            getUrlParams: () => ({ teamId: 'team 1/blue' })
        });

        harness.init();
        await Promise.resolve();
        await Promise.resolve();

        expect(document.getElementById('widget-games').textContent).toContain('No live, upcoming, or recent games to show.');
        expect(document.querySelectorAll('#widget-games article')).toHaveLength(0);
    });
});

it('a timed-out report cannot paint or dispatch follow-up work after one effective URL change', async () => {
    vi.useFakeTimers();
    const { window } = reportDom();
    const route = { teamId: 'team-a', gameId: 'first' };
    let old;
    const getGame = vi.fn()
        .mockImplementationOnce((_team, _game, options) => new Promise(resolve => { old = { resolve, options }; }))
        .mockResolvedValue({
            type: 'game', status: ' Final ', liveStatus: 'scheduled', opponent: 'Current club',
            homeScore: 23, awayScore: 17
        });
    const harness = extractReportHarness({
        getGame, document: window.document, getUrlParams: () => route
    });
    const first = harness.loadGame();
    expect(old.options.reportIsCurrent()).toBe(true);
    await vi.advanceTimersByTimeAsync(10000);
    await first;
    expect(window.document.querySelector('#report-load-error').textContent).toContain('Game status unavailable.');
    expect(old.options.reportIsCurrent()).toBe(false);
    route.gameId = 'second';
    window.dispatchEvent(new window.PopStateEvent('popstate'));
    window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    expect(getGame).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(window.document.querySelector('#game-header').textContent).toContain('Current club');
    expect(window.document.querySelector('#report-freshness').textContent).toBe('Final');
    old.resolve({ status: 'live', opponent: 'Stale club', homeScore: 11, awayScore: 6 });
    await vi.advanceTimersByTimeAsync(10000);
    expect(getGame).toHaveBeenCalledTimes(2);
    expect(window.document.querySelector('#game-header').textContent).not.toContain('Stale club');
    expect(window.document.querySelectorAll('#report-live-actions a')).toHaveLength(0);
    window.close();
});
