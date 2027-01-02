import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createGameDayStats } from '../../js/game-day-stat-guard.js';
import { JSDOM } from 'jsdom';
import { getTeamScorePair } from '../../js/season-record.js';
import { syncGameDayLiveState } from '../../js/game-day-live-substitutions.js';
import { describe, expect, it, vi } from 'vitest';
import {
  shouldPromptWrapupOnCompletion,
  getWrapupFormState,
  getWrapupScore,
  buildFinishGamePayload,
  buildMatchReportUrl,
  buildPracticeFeedPrompt,
  buildGameSummaryPrompt
} from '../../js/game-day-wrapup.js';

const gameDayPageSource = readFileSync(resolve(process.cwd(), 'game-day.html'), 'utf8');

const fieldIds = ['wrapup-home-score', 'wrapup-away-score', 'post-game-notes'];
const sourceSection = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const reportSource = readFileSync(new URL('../../game.html', import.meta.url), 'utf8');
const resolveReportScore = new Function('getTeamScorePair', `
  ${reportSource.match(/function resolveGameReportScoreView\(game = \{\}\) \{[\s\S]*?\n        \}/)[0]}
  return resolveGameReportScoreView;
`)(getTeamScorePair);

function createGameDaySubscriptionHarness(overrides = {}) {
  const pageCode = (start, end) => sourceSection(gameDayPageSource, start, end);
  const pageFunctions = [
    pageCode('function subscribeToGameUpdates(', '// ==================== SUBBANNER'),
    pageCode('window.setMode = function(mode)', 'function renderGameDayBroadcastEntryPoints()'),
    pageCode('function updateScoreDisplay()', 'function getGameDayPeriods()'),
    pageCode('const wrapupFields =', '// ==================== AI MODEL')
  ].join('\n');
  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) {
      const classes = new Set(['hidden']);
      elements.set(id, {
        value: '', textContent: '',
        classList: { add: value => classes.add(value), remove: value => classes.delete(value),
          contains: value => classes.has(value) },
        addEventListener(type, listener) { this[type] = listener; }
      });
    }
    return elements.get(id);
  }
  const state = {
    teamId: 'team-1', gameId: 'game-1', players: [], user: { uid: 'manager' },
    mode: 'wrapup', gameViewTab: 'field',
    game: { isHome: false, homeScore: 4, awayScore: 7, scoreOrientation: 'venue', postGameNotes: 'old' },
    score: { home: 7, away: 4 },
    liveEvents: [{ id: 'bounded-event' }], boundedLiveEvents: [{ id: 'bounded-event' }],
    completedLiveEvents: [], liveEventsSubscriptionActive: false,
    completedLiveEventsLoaded: false, completedLiveEventsLoadInFlight: false,
    unsubscribers: [],
    ...overrides.state
  };
  let snapshot;
  let stored = { ...state.game };
  const dependencies = {
    document: { getElementById },
    pageCurrent: () => true, managerCurrent: () => true,
    statsGrid: createGameDayStats({
      state, session: '1', current: () => true,
      firebase: { auth: { currentUser: state.user }, onSnapshot: vi.fn(() => vi.fn()) },
      sdk: { doc: (_, path) => ({ path }) },
      document: new JSDOM('<button id="stats-undo"></button><div id="stats-status"></div><div id="stats-player-table"></div>').window.document
    }),
    subscribeGame: vi.fn((_team, _game, callback) => { snapshot = callback; return vi.fn(); }),
    subscribeAggregatedStats: vi.fn(() => vi.fn()),
    subscribeLiveEvents: vi.fn(() => vi.fn()),
    getLiveEvents: vi.fn(async () => []),
    markAiChatContextDirty: vi.fn(),
    updateModeSwitcherUI: vi.fn(),
    renderPreGame: vi.fn(), renderGameDay: vi.fn(), renderGameDayBroadcastEntryPoints: vi.fn(),
    extractChatStateFromGameDoc: () => null,
    getTeamScorePair, syncGameDayLiveState, shouldPromptWrapupOnCompletion, getWrapupFormState,
    getWrapupScore, buildFinishGamePayload, buildMatchReportUrl, buildPracticeFeedPrompt, buildGameSummaryPrompt,
    confirm: vi.fn(() => true), alert: vi.fn(), console: { error: vi.fn() },
    getAIModel: () => ({ generateContent }),
    updateGame: vi.fn(async (_teamId, _gameId, patch) => {
      await saveGate;
      stored = { ...stored, ...patch };
      snapshot({ ...stored });
    }),
    ...overrides,
    state
  };
  const generateContent = vi.fn()
    .mockResolvedValueOnce({ response: { text: () => '{"practiceFeedItems":[]}' } })
    .mockResolvedValueOnce({ response: { text: () => 'Public summary' } });
  let saveGate;
  const api = new Function('deps', `
    const { ${Object.keys(dependencies).join(', ')} } = deps;
    const window = { location: {} };
    const fullLegacy = true;
    ${pageCode('function mountStats()', 'function renderLiveEventLog()')}
    ${pageFunctions}
    const setMode = window.setMode;
    return { subscribeToGameUpdates, subscribeGameDayData, loadCompletedGameEvents, renderCurrentMode, window };
  `)(dependencies);
  api.subscribeToGameUpdates({ fullAccess: true });
  const panel = getElementById('wrapup-panel');
  return {
    state, dependencies, ...api, setMode: api.window.setMode, generateContent,
    values: () => fieldIds.map(id => getElementById(id).value),
    scoreboards: () => ['gd-home-score', 'gd-away-score', 'score-home-display', 'score-away-display']
      .map(id => getElementById(id).textContent),
    edit(index, value) {
      const field = getElementById(fieldIds[index]);
      field.value = value;
      panel.input({ target: { id: fieldIds[index] } });
    },
    open: () => !panel.classList.contains('hidden'),
    snapshot(updated) { stored = { ...stored, ...updated }; snapshot({ ...stored }); },
    read: () => ({ ...stored }),
    holdSave: promise => { saveGate = promise; }
  };
}

describe('game day wrap-up helpers', () => {
  it('opens wrap-up when a real-time update marks the game completed outside wrap-up mode', () => {
    expect(shouldPromptWrapupOnCompletion({
      prevLiveStatus: 'live',
      nextLiveStatus: 'completed',
      mode: 'gameday'
    })).toBe(true);
  });

  it('does not prompt when the game was already completed or wrap-up is already open', () => {
    expect(shouldPromptWrapupOnCompletion({
      prevLiveStatus: 'completed',
      nextLiveStatus: 'completed',
      mode: 'gameday'
    })).toBe(false);

    expect(shouldPromptWrapupOnCompletion({
      prevLiveStatus: 'live',
      nextLiveStatus: 'completed',
      mode: 'wrapup'
    })).toBe(false);
  });

  it('prefills wrap-up fields from current score state and saved notes', () => {
    expect(getWrapupFormState({
      score: { home: 4, away: 2 },
      game: { postGameNotes: 'Closed out strong.' }
    })).toEqual({
      homeScore: 4,
      awayScore: 2,
      postGameNotes: 'Closed out strong.'
    });
  });

  it('reads the edited wrap-up score values for AI prompts and completion', () => {
    expect(getWrapupScore({
      homeScoreValue: '3',
      awayScoreValue: '2'
    })).toEqual({
      home: 3,
      away: 2
    });
  });

  it('builds the completion payload with trimmed notes and completed statuses', () => {
    expect(buildFinishGamePayload({
      homeScoreValue: '5',
      awayScoreValue: '3',
      postGameNotesValue: '  Great defensive shape.  '
    })).toEqual({
      scoreOrientation: 'team-opponent',
      homeScore: 5,
      awayScore: 3,
      postGameNotes: 'Great defensive shape.',
      status: 'completed',
      liveStatus: 'completed'
    });
  });

  it('builds the match report redirect URL from the team and game ids', () => {
    expect(buildMatchReportUrl({
      teamId: 'team-42',
      gameId: 'game-7'
    })).toBe('game.html#teamId=team-42&gameId=game-7');
  });

  it('builds a basketball-specific practice feed prompt', () => {
    const prompt = buildPracticeFeedPrompt({
      team: { name: 'Falcons', sport: 'Basketball' },
      game: { opponent: 'Tigers' },
      score: { home: 48, away: 42 },
      coachingNotes: [{ text: 'Need better weak-side help.' }],
      notes: 'Rotations improved late.',
      events: [{ playerName: 'Ava', stat: '3PT Made' }]
    });

    expect(prompt).toContain('Analyze this basketball game');
    expect(prompt).not.toContain('Analyze this soccer game');
  });

  it('builds a soccer-specific practice feed prompt', () => {
    const prompt = buildPracticeFeedPrompt({
      team: { name: 'United', sport: 'Soccer' },
      game: { opponent: 'Rovers' },
      score: { home: 3, away: 1 },
      coachingNotes: [],
      notes: '',
      events: []
    });

    expect(prompt).toContain('Analyze this soccer game');
  });

  it('builds a basketball-specific summary prompt', () => {
    const prompt = buildGameSummaryPrompt({
      team: { name: 'Falcons', sport: 'Basketball' },
      game: { opponent: 'Tigers' },
      score: { home: 48, away: 42 },
      coachingNotes: [{ text: 'Strong rebounding finish.' }],
      notes: 'Bench energy changed the game.'
    });

    expect(prompt).toContain('youth basketball team');
    expect(prompt).not.toContain('youth soccer team');
  });

  it('builds a soccer-specific summary prompt', () => {
    const prompt = buildGameSummaryPrompt({
      team: { name: 'United', sport: 'Soccer' },
      game: { opponent: 'Rovers' },
      score: { home: 3, away: 1 },
      coachingNotes: [],
      notes: ''
    });

    expect(prompt).toContain('youth soccer team');
  });
});

describe('game-day wrap-up page wiring', () => {
  it.each([false, true])('prefills from an accepted completion snapshot (declined: %s)', decline => {
    const confirm = vi.fn().mockReturnValue(!decline);
    const h = createGameDaySubscriptionHarness({ state: { mode: 'gameday' }, confirm });
    h.snapshot({ liveStatus: 'completed', homeScore: 1, awayScore: 4, postGameNotes: 'saved' });
    expect(h.open()).toBe(!decline);
    if (!decline) expect(h.values()).toEqual(['4', '1', 'saved']);
  });

  it.each([
    ['initial', false, false], ['initial', true, false], ['manual', false, true], ['manual', true, true],
    ['manual', false, false], ['initial', true, true], ['manual', true, false], ['initial', false, true]
  ])('%s entry: history rejects=%s, re-enter before settlement=%s', async (entry, rejects, reenter) => {
    const pending = Promise.withResolvers();
    const plays = Array.from({ length: 501 }, (_, i) => ({ stat: `play-${i}` }));
    const getLiveEvents = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(plays);
    const h = createGameDaySubscriptionHarness({ getLiveEvents, state: { mode: entry === 'manual' ? 'pregame' : 'wrapup' } });
    if (entry === 'manual') h.setMode('wrapup');
    else {
      h.subscribeGameDayData();
      h.renderCurrentMode();
    }
    expect(h.values()).toEqual(['7', '4', 'old']);
    h.setMode('gameday');
    const bounded = h.state.liveEvents;
    const edit = () => { h.edit(0, '0'); h.edit(1, '1'); h.edit(2, ''); };
    if (reenter) { h.setMode('wrapup'); edit(); }
    expect(getLiveEvents).toHaveBeenCalledOnce();
    h.dependencies.markAiChatContextDirty.mockClear();
    if (rejects) pending.reject(new Error('Read failed'));
    else pending.resolve(plays);
    await pending.promise.catch(() => {});
    expect(h.state.completedLiveEventsLoadInFlight).toBe(false);
    expect(h.state.liveEvents).toBe(!rejects && reenter ? plays : bounded);
    expect(h.dependencies.markAiChatContextDirty).toHaveBeenCalledTimes(!rejects && reenter ? 1 : 0);
    if (reenter) expect(h.values()).toEqual(['0', '1', '']);
    h.setMode('gameday');
    h.setMode('wrapup');
    expect(h.values()).toEqual(['7', '4', 'old']);
    await Promise.resolve();
    expect(getLiveEvents).toHaveBeenCalledTimes(rejects ? 2 : 1);
    expect(h.state.liveEvents).toBe(plays);
  });

  it('refreshes only clean fields through snapshots, AI echoes and lineup changes', async () => {
    const plays = Array.from({ length: 40 }, (_, i) => ({ stat: `play-${i}!` }));
    const h = createGameDaySubscriptionHarness({ getLiveEvents: vi.fn(async () => plays) });
    h.setMode('wrapup');
    h.edit(0, '2');
    h.snapshot({ homeScore: 3, awayScore: 8, postGameNotes: 'new' });
    await Promise.resolve();
    expect(h.scoreboards()).toEqual([8, 3, 8, 3]);
    await h.window.analyzeGame();
    await h.window.generateSummary();
    expect(h.generateContent.mock.calls[0][0]).toContain('Score: 2-3\n');
    expect(h.generateContent.mock.calls[0][0]).toContain('Post-game notes: new');
    expect(h.generateContent.mock.calls[0][0]).toContain('Key events: play-10!');
    expect(h.generateContent.mock.calls[0][0]).not.toContain('play-9!');
    expect(h.generateContent.mock.calls[1][0]).toContain('Final score: 2-3\nCoach notes: new');
    expect(h.generateContent.mock.calls[1][0]).not.toContain('play-39!');
    expect(h.dependencies.updateGame.mock.calls.map(call => call[2])).toEqual([
      { practiceFeedItems: [] }, { summary: 'Public summary' }
    ]);
    const rotationActual = { H1: { keeper: 'p1' } };
    h.snapshot({ rotationActual });
    expect(h.state.rotationActual).toEqual(rotationActual);
    expect(h.dependencies.renderPreGame).toHaveBeenCalledTimes(2);
    expect(h.dependencies.renderGameDayBroadcastEntryPoints).toHaveBeenCalledTimes(5);
    expect(h.values()).toEqual(['2', '3', 'new']);
    await h.window.finishGame();
    expect(h.read()).toMatchObject({ homeScore: 2, awayScore: 3, postGameNotes: 'new', summary: 'Public summary' });
    expect(resolveReportScore(h.read())).toMatchObject({ teamScore: 2, opponentScore: 3 });
  });

  it.each([['0', '', ''], ['', '0', '  '], ['7', '4', '  Long\nMultiline notes  ']])(
    'preserves touched scores %j/%j and notes %j until dismissal', async (home, away, notes) => {
      const h = createGameDaySubscriptionHarness();
      h.setMode('wrapup');
      [home, away, notes].forEach((value, index) => h.edit(index, value));
      h.setMode('wrapup');
      h.snapshot({ homeScore: 6, awayScore: 8, postGameNotes: 'new', rotationActual: { H1: {} } });
      expect(h.values()).toEqual([home, away, notes]);
      await h.window.finishGame();
      expect(h.read()).toMatchObject({ homeScore: Number(home), awayScore: Number(away), postGameNotes: notes.trim() });
      h.window.closeWrapup();
      h.snapshot({ homeScore: 5, awayScore: 6, postGameNotes: 'latest', summary: 'echo', rotationActual: { H2: {} } });
      expect(h.open()).toBe(false);
      expect(h.values()).toEqual([home, away, notes]);
      h.setMode('wrapup');
      expect(h.values()).toEqual(['5', '6', 'latest']);
    }
  );

  it('keeps a multiline notes-only draft while lineup refresh updates both scores', async () => {
    const h = createGameDaySubscriptionHarness();
    const notes = '  First drill\n' + 'Second drill\n'.repeat(30) + '  ';
    h.setMode('wrapup');
    h.edit(2, notes);
    h.snapshot({ awayScore: 6, homeScore: 2, postGameNotes: 'remote', rotationActual: { H1: {} } });
    expect(h.values()).toEqual(['6', '2', notes]);
    await h.window.finishGame();
    expect(h.read()).toMatchObject({ homeScore: 6, awayScore: 2, postGameNotes: notes.trim() });
  });

  it.each([[false, false], [true, false], [false, true], [true, true]])(
    'captures Done once: save rejects=%s, history settles after save=%s', async (rejects, historyLast) => {
      const history = Promise.withResolvers();
      const save = Promise.withResolvers();
      const h = createGameDaySubscriptionHarness({ getLiveEvents: () => history.promise });
      h.setMode('wrapup');
      h.holdSave(save.promise);
      h.edit(0, '2'); h.edit(1, '1'); h.edit(2, '  drill  ');
      const done = h.window.finishGame();
      const patch = { homeScore: 2, awayScore: 1, scoreOrientation: 'team-opponent',
        postGameNotes: 'drill', liveStatus: 'completed', status: 'completed' };
      expect(h.dependencies.updateGame.mock.calls).toEqual([['team-1', 'game-1', patch, h.dependencies.managerCurrent]]);
      expect(h.window.location.href).toBeUndefined();
      h.edit(0, '3');
      if (!historyLast) { history.resolve([]); await history.promise; }
      if (rejects) save.reject(new Error('Refused'));
      else save.resolve();
      await done;
      if (historyLast) { history.resolve([]); await history.promise; }
      expect(h.values()).toEqual(['3', '1', '  drill  ']);
      if (rejects) {
        expect(h.dependencies.alert).toHaveBeenCalledWith('Error saving: Refused');
        expect(h.window.location.href).toBeUndefined();
        expect(h.read().postGameNotes).toBe('old');
        h.holdSave(undefined);
        await h.window.finishGame();
        expect(h.dependencies.updateGame).toHaveBeenCalledTimes(2);
      } else {
        expect(h.dependencies.alert).not.toHaveBeenCalled();
        expect(h.dependencies.updateGame).toHaveBeenCalledOnce();
      }
      const savedHome = rejects ? 3 : 2;
      expect(h.read()).toMatchObject({ ...patch, homeScore: savedHome });
      expect(resolveReportScore(h.read())).toMatchObject({ teamScore: savedHome, opponentScore: 1 });
      expect(h.window.location.href).toBe('game.html#teamId=team-1&gameId=game-1');
    }
  );

  it('subscribes only to missing live events when switching an initial wrap-up view to Game Day', () => {
    const harness = createGameDaySubscriptionHarness({
      getLiveEvents: vi.fn(async () => [{ id: 'completed-event' }])
    });

    harness.subscribeGameDayData();
    expect(harness.dependencies.subscribeAggregatedStats).toHaveBeenCalledOnce();
    expect(harness.dependencies.subscribeLiveEvents).not.toHaveBeenCalled();

    harness.setMode('gameday');

    expect(harness.dependencies.subscribeAggregatedStats).toHaveBeenCalledOnce();
    expect(harness.dependencies.subscribeLiveEvents).toHaveBeenCalledOnce();
  });

  it('uses the bounded live subscription only for active games and preserves full completed replay loading', () => {
    const source = gameDayPageSource;

    expect(source).toContain('broadcastLiveEvent, subscribeLiveEvents, getLiveEvents, subscribeAggregatedStats,');
    expect(source).toContain("if (state.mode === 'gameday') {");
    expect(source).toContain('subscribeLiveEvents(state.teamId, state.gameId');
    expect(source).toContain('const events = await getLiveEvents(state.teamId, state.gameId);');
    expect(source).toMatch(/await getLiveEvents\(state.teamId, state.gameId\);\s*if \(!pageCurrent\(\)\) return;\s*state.completedLiveEvents = events;/);
    expect(source).toContain('completedLiveEventsLoaded');
    expect(source).toContain("if (state.mode !== 'gameday') return;");
    expect(source).toContain('state.liveEvents = state.boundedLiveEvents;');
    expect(source).toContain('state.liveEvents = state.completedLiveEvents;');

    const subscriptionBlock = source.slice(
      source.indexOf("if (state.mode === 'gameday') {"),
      source.indexOf('async function loadCompletedGameEvents()')
    );
    expect(subscriptionBlock).toContain('subscribeLiveEvents(state.teamId, state.gameId');
    expect(subscriptionBlock).not.toContain('getLiveEvents(');
  });

  it('routes the completion transition, wrap-up prefill, and finish flow through the helper module', () => {
    const source = readFileSync(resolve(process.cwd(), 'game-day.html'), 'utf8');

    expect(source).toContain("from './js/game-day-wrapup.js?v=4'");
    expect(source).toContain('shouldPromptWrapupOnCompletion({');
    expect(source).toContain('const wrapupFormState = getWrapupFormState({');
    const wrapupActions = source.slice(
      source.indexOf('window.analyzeGame = async function()'),
      source.indexOf('window.finishGame = async function()')
    );

    expect(wrapupActions).toContain('const wrapupScore = getWrapupScore({');
    expect(wrapupActions).toContain('const prompt = buildPracticeFeedPrompt({');
    expect(wrapupActions).toContain('const prompt = buildGameSummaryPrompt({');
    expect(wrapupActions).toContain('score: wrapupScore,');
    expect(wrapupActions).not.toContain('score: state.score,');
    expect(source).toContain('const completionPayload = buildFinishGamePayload({');
    expect(source).toContain('window.location.href = buildMatchReportUrl({');
  });
});
