# Replay Overlay Dock Design

Requirements: [requirements.md](requirements.md) (approved). Tracking issue: #5577. See [tasks.md](tasks.md) for where the build differs.

## Overview

The design changes presentation only, and adds three things, each of which falls back to today's behavior when it can't run:

1. **Slim dock:** a wrapper element around the existing replay controls, compact score and panel toggles. It is styled as one bar **only in replay mode**. In live mode the wrapper uses `display: contents`, so the live layout renders exactly as today.
2. **View state:** a small pure module that saves and restores layout preferences in `localStorage`. Any storage failure gives the defaults.
3. **In-place Jump to action:** a click handler on the existing link. It reuses the same action-request path that page load uses today. If any precondition fails, it does nothing and the browser follows the link as it does now.

Legacy links are built from IDs the overlay already holds, and open in a new tab.

### Decisions on the open questions

Following the recommendations in the requirements, which were approved:

- **Q1, legacy links:** open in a new tab (`target="_blank" rel="noopener"`) in both live and replay mode, so a stream is never interrupted. No confirm dialog.
- **Q2, auto-hide:** on by default. It is a saved preference, so a viewer can turn it off from the game actions menu ("Keep controls visible").

### Amendment to requirement 2.2 (approved)

Requirement 2.2 says speed becomes one button that opens a menu. The design meets the intent (one compact speed control where space is tight) with less risk:

- **Wide (901px and up):** keep the seven speed chips inline in the dock. At 1280px the dock fits on one row: about 1,000px wide, estimated from the Option A artboard (to be checked in the first dock task). Four smoke tests click `getByRole('button', { name: '50×' })` at the default 1280×720 viewport, and they keep passing unchanged.
- **Compact (900px and below, and landscape):** show the existing `#landscape-speed` `<select>` as the single speed control and hide the chips. This is already how landscape works today, and the select is already wired to the chips (`bindInteractions`), so it adds no new code path.

## Architecture

```mermaid
flowchart TB
    subgraph HTML[live-game-overlay.html]
        Stage[#broadcast-stage]
        Dock[#overlay-dock NEW wrapper]
        RC[#replay-controls existing]
        SB[#score-bug existing]
        PD[.panel-dock existing]
        Pill[#dock-pill NEW]
        Hero[#hero-event existing]
        Menu[#game-actions-menu + 3 NEW items]
        Stage --> Dock
        Dock --> RC & SB & PD & Pill
        Stage --> Hero & Menu
    end
    subgraph JS
        Main[js/live-game-overlay.js]
        View[js/live-game-overlay-view.js NEW pure]
        DockCtl[js/live-game-overlay-dock.js NEW pure]
        Links[js/live-game-overlay-links.js NEW pure]
        Actions[js/live-game-overlay-actions.js unchanged]
    end
    Main --> View & DockCtl & Links & Actions
    View <--> LS[(localStorage allplays.overlayView.v1)]
    Main -->|body data-* attrs| HTML
```

All layout is driven by `body` data attributes, as it is today. The new attributes are:

| Attribute | Values | Set by |
|---|---|---|
| `data-dock-position` | `bottom` (default) \| `top` | view state |
| `data-dock-collapsed` | `true` \| `false` | view state |
| `data-dock-idle` | `true` \| `false` | idle controller |

Every new CSS rule is scoped under `body[data-replay="true"]`, which is the existing attribute set at `js/live-game-overlay.js:2064` and `:2617`. Live mode matches none of them.

## Components

### C1. Dock markup (`live-game-overlay.html`)

- Wrap `#replay-controls`, `#score-bug` and `.panel-dock` in `<div id="overlay-dock" class="overlay-dock">`. Their IDs, contents and order stay the same, and nothing is renamed or removed.
- Base CSS: `.overlay-dock { display: contents; }`. With `display: contents`, the three children keep their current absolute positions in every media query, so **live mode is pixel-identical**. A smoke test checks this (T7).
- Replay CSS: `body[data-replay="true"] .overlay-dock` becomes a fixed flex bar (bottom or top, with safe-area insets). The children inside it are set to `position: static; transform: none; width: auto`, and the score bug gets a compact one-line style (team, score, clock, score, team).
- Add `#dock-collapse` (a button inside the dock, "Collapse controls") and `#dock-pill` (a button, "Show replay controls", showing the score and a play/pause glyph). The pill's play/pause simply forwards to `#replay-play.click()`, so there is no second playback path.
- `#scoreboard-toggle` and the S key still hide `#score-bug`. In the slim dock that removes only the compact score.
- `#hero-event` (Latest play): in replay mode it moves to a small toast anchored above the dock (or below it when the dock is at the top), capped at 360px wide. In replay mode it is hidden while the dock is collapsed or idle, so nothing covers the picture. `aria-live="polite"` is unchanged.
- `#mode-note`: hidden in replay mode, as it is today in most replay layouts. Its text is unchanged.

### C2. View state module (NEW `js/live-game-overlay-view.js`)

```js
export const VIEW_STATE_KEY = 'allplays.overlayView.v1';
export const DEFAULT_VIEW_STATE = Object.freeze({
    v: 1,
    panels: { plays: true, insights: true },   // wide layout
    mobilePanel: null,                          // 'plays' | 'insights' | null
    insight: 'lineup',                          // 'lineup'|'leaders'|'opponent'|'chat'
    focus: false,
    scoreboardHidden: false,
    speed: 1,                                   // one of 1,2,3,4,10,20,50
    dockPosition: 'bottom',                     // 'bottom' | 'top'
    dockCollapsed: false,
    autoHide: true
});
export function sanitizeViewState(raw) { /* whitelist each field; anything else → default */ }
export function loadViewState(storage = globalThis.localStorage) { /* try/catch → DEFAULT */ }
export function saveViewState(state, storage = globalThis.localStorage) { /* try/catch, returns bool */ }
export function clearViewState(storage = globalThis.localStorage) { /* try/catch */ }
```

- It's pure, with storage injected, so it can be unit-tested without a DOM.
- `sanitizeViewState` copies only the whitelisted keys and values (requirement 4.4). Unknown keys, wrong types, out-of-range speeds and a wrong `v` all fall back to `DEFAULT_VIEW_STATE`.
- **Wiring in `live-game-overlay.js`:**
  - **Apply:** `applyViewState(state)` sets `uiState.desktopPanels`, `activeMobilePanel`, `activeInsight` (through `selectInsight`), focus (through the existing `toggleFocusMode` logic, guarded for landscape), `scoreboardHidden` (through `updateScoreboardVisibility`), speed (through the existing speed-button click, so media sync stays on one path), and the dock attributes.
  - **Save:** `persistViewState()` is called at the end of `togglePanel`, `selectInsight`, `toggleFocusMode`, `toggleScoreboardVisibility`, the speed handler, and the dock controls. Writes are debounced to one per animation frame.
- **Order at init:** the saved state is applied after `bindInteractions()` and before `startRealMode`. Clip and action URL parameters are handled later by the existing code, so URL parameters still win (requirement 4.2). Speed is applied only in replay mode.
- **Live mode:** panel, insight, focus and scoreboard preferences apply in both modes (they are shared preferences today). Dock and speed fields only have an effect in replay mode.
- **Demo mode** (`?demo=1`): it neither loads nor saves, so demos and tests that use demo mode stay deterministic.

### C3. Dock idle controller (NEW `js/live-game-overlay-dock.js`)

```js
export function createDockIdleController({ timeoutMs = 4000, isBlocked, onIdleChange,
    setTimer = setTimeout, clearTimer = clearTimeout }) {
    // returns { activity(), evaluate(), dispose() }
}
```

- `activity()` is called on `pointermove`, `pointerdown`, `keydown`, `touchstart` and `focusin` on the window. It clears the idle state and restarts the timer.
- `isBlocked()` returns true when any of these hold, and the dock then never goes idle (requirement 3.4):
  - the replay is paused;
  - auto-hide is off;
  - the dock is collapsed (the pill is already minimal);
  - focus is inside the dock or menu;
  - the game actions menu is open;
  - the access gate or the clip-unavailable state is showing;
  - `prefers-reduced-motion` is set (the dock stays visible, which is the simplest reading of 3.4).
- When the dock is idle, its CSS is `opacity: 0; pointer-events: none`, but the elements stay in the DOM and in the accessibility tree. `focusin` wakes it, so Tab reaches the controls (requirement 3.5). It does **not** use `display: none` or `hidden`, so Playwright `toBeVisible` checks right after an interaction still pass, and tests can rely on input waking it.
- Timers are injected, so the controller is unit-tested with fake timers.

### C4. In-place Jump to action

This change is in `addReplayActionControls` (`js/live-game-overlay.js:669`). The anchor and its `href` are unchanged. One listener is added:

```js
jump.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey) return;              // browser handles it (4.7)
    if (jumpToActionInPlace(jump.href)) event.preventDefault(); // else: normal navigation (4.8)
});
```

`jumpToActionInPlace(href)` returns `true` only if it fully succeeded:

1. Parse the `href` with the existing `parseOverlayParams`, then `readReplayActionRequest`. Bail out if the result is invalid, the mode isn't `play`, or the team or game differ from the current page.
2. Bail out unless all of these hold: `uiState.isReplay`, `uiState.replaySession`, `uiState.replayActionContext`, `uiState.videoDurationMs > 0`, and the action resolves to `confirmed` or `estimated` with an `endSec` inside the video duration. These are the same checks `addReplayActionControls` already makes before it shows the link.
3. Reset exactly the fields that a fresh page load would start with, mirroring what `#replay-full-game` already resets at line 1977:
   - `pauseReplay()`;
   - `uiState.clipParams` set to the parsed parameters (which drops any `clipStart`/`clipEnd`, as navigation does today);
   - `replayActionRequest` set to the parsed request;
   - `replayActionInitialized` set to false, `replayInitialPlay` set to false;
   - `replayClip` set to `{ status: 'none' }`, `clipInitialized` set to false.
4. `history.replaceState(null, '', href)`, so the address bar matches the link (requirement 4.6). It uses `replaceState`, the same as `#replay-full-game`, so the Back button never lands on a URL the page didn't render.
5. Call `refreshReplayClip()` and then `renderEvents()`. This runs the **same** `refreshReplayActionSelection` branch that page load uses: it calls `resetReplayToElapsed(selection.startMs)` and then `startReplayAction()`. That gives the same position, the same selected action, the same notices and the same hidden clip banner (requirement 4.9).
6. Wrap the whole thing in `try/catch`. On any throw it returns `false`, so the link navigates as it does today.

**Mute:** `startReplayAction()` mutes the video because a freshly loaded page may only autoplay muted. An in-place click is a user gesture, so it passes a flag that keeps the viewer's current mute state. Position and playback are unchanged. This is the one behavior that differs from navigating, and it's deliberate: the viewer's audio preference is part of their view.

**Panels, focus, scoreboard, speed and dock** aren't touched by any of these steps, so they persist (requirement 4.5). In the compact layout, the open Plays sheet stays open as the viewer left it, as the requirement asks.

### C5. Reset view and dock settings (game actions menu)

Three new `role="menuitem"` buttons are added at the end of `#game-actions-menu`, and the existing items are untouched:

- `#dock-position-menu`: "Move controls to top" or "Move controls to bottom".
- `#dock-autohide-menu`: "Keep controls visible" or "Auto-hide controls".
- `#reset-view-menu`: "Reset view". It calls `clearViewState()`, then `applyViewState(DEFAULT_VIEW_STATE)`, then shows the existing action toast "View reset."

These buttons only appear in replay mode, except Reset view, which also resets panels in live mode. The existing roving-focus keyboard handler (`js/live-game-overlay.js:2490`) collects menu items by role, so it picks these up automatically. A task verifies this.

### C6. Legacy links (NEW `js/live-game-overlay-links.js`)

```js
export function legacyPlayerHref(teamId, playerId) { /* validate ids → `player.html#teamId=..&playerId=..` or null */ }
export function legacyTeamHref(teamId) { /* validate → `team.html#teamId=..` or null */ }
export function linkifyName(text, href) { /* returns <a target=_blank rel=noopener> or text node */ }
```

- **ID validation:** the same rule as `isValidDocumentId`, which is moved into the helper or shared with it. Values are `encodeURIComponent`-escaped, and text is set with `textContent`, never `innerHTML`.
- **Player links:** these go in `renderPlayerRow` (lineup and leaders) and in the `event-player` line of `renderEventCard`. A player is linked only when their ID is in the tracked team's `uiState.game.players`. That excludes `playerId: 'opponent'`, opponent stat rows, system events and demo mode (requirement 5.3).
- **Team links:**
  - `#home-team-name` and `#away-team-name`: the side that is the tracked team links to `legacyTeamHref(uiState.teamId)`. The opponent side links only when `game.opponentTeamId` is present in the game data the page already loaded.
  - The model's `scoreboardNames` gains `homeTeamId` and `awayTeamId` fields, derived from the same `venueAway` flag, so the correct side gets the link.
- **No new reads (requirement 5.4):** every ID comes from objects already in `uiState`.
- **Text unchanged:** the links keep the visible text and the element IDs. `#home-team-name` stays a `div`, and the link sits inside it. Tests that check `toHaveText` on those IDs still pass.

### C7. Phone portrait (#5563)

At `max-width: 599px` and portrait, in replay mode:

- **Dock:** pinned to the bottom with safe-area insets. Row 1 holds the compact score and the collapse button. Row 2 holds restart, play, timeline and the speed `<select>`. Row 3 holds the Plays, Lineup and Chat toggles. Each control is at least 44×44px.
- **Latest Play toast:** sits under the topbar instead of above the dock, so it never overlaps the dock or the score.
- **Panel sheets:** open above the dock with `max-height: calc(var(--visible-height) - dock height - topbar)`, so the sheets, the score and the toast can't overlap. A smoke test checks this (T6).

## Data Models

The only persisted data is the view-state object in C2. It stays in the browser's `localStorage`: there's no Firestore schema change, no rules change and no new reads.

```json
{ "v": 1, "panels": { "plays": true, "insights": false }, "mobilePanel": null,
  "insight": "chat", "focus": false, "scoreboardHidden": false, "speed": 4,
  "dockPosition": "top", "dockCollapsed": false, "autoHide": true }
```

## Error Handling

| Failure | Behavior |
|---|---|
| `localStorage` throws (Safari private mode, blocked cookies) or holds corrupt JSON | `loadViewState` returns the defaults and `saveViewState` returns false silently. The page works as it does today. |
| The in-place jump can't resolve or throws | `preventDefault` isn't called, so the link navigates as it does today. |
| The dock or idle controller throws during init | Init wraps the dock setup in `try/catch` and logs it. `data-dock-idle` is never set, so the dock stays visible. `#replay-controls` keeps working because its handlers are bound separately in `bindReplayControls` (requirement 1.7). |
| A player or team ID is missing or invalid | The name renders as plain text. |
| A saved speed isn't one of the seven | It's sanitized to 1×. |
| A second tab writes different state | The last write wins. Each tab reads storage only at load, so there's no cross-tab flicker. |

## Testing Strategy

The tests are test-first: each task in tasks.md starts with failing tests.

**Unit (Vitest, `tests/unit/`):**

- **U1** `live-game-overlay-view.test.js`: defaults; that each field is sanitized (bad type, bad enum, bad speed, extra keys dropped, wrong `v`); a load that throws, a set that throws, and corrupt JSON; a round trip.
- **U2** `live-game-overlay-dock.test.js`: with fake timers, the dock goes idle after 4s; activity wakes it; each blocker prevents idle; `dispose` clears the timers.
- **U3** `live-game-overlay-links.test.js`: valid and invalid IDs, encoding, the `'opponent'` ID, a null team, and that the anchor has `rel="noopener"` and `target="_blank"`.
- **U4** Extend `live-game-overlay.test.js`, which reads the HTML and JS:
  - every ID in requirement 1.2 is present and unique;
  - `#overlay-dock` wraps exactly `#replay-controls`, `#score-bug` and `.panel-dock`;
  - the three new menu items exist;
  - the jump handler checks modifier keys and calls `preventDefault` only on success;
  - every new slim-dock CSS rule is scoped under `body[data-replay="true"]`.
- **U5** Extend `live-game-overlay-model.test.js`: `scoreboardNames` sets the team IDs on the correct side in both `venueAway` cases.

**Smoke (Playwright, `tests/smoke/live-game-overlay.spec.js` and the viewport spec):**

- **T1** Jump keeps the view:
  - **Setup:** open Plays and Chat, set 4×, enter focus mode, move the dock to the top.
  - **Action:** click Jump to action.
  - **Expect:** `#replay-current` reaches the action time; the selected action is marked; every body data attribute and the speed are unchanged; and a `window.__noReload` marker survives, which proves there was no navigation.
- **T2** Modified clicks still navigate: Ctrl-click or Cmd-click opens a popup or new page with the same `href`. The existing `getAttribute('href')` and `page.goto(jump)` tests stay as they are.
- **T3** Fallback: make the action unresolvable (the existing "no longer matches" fixture). The click navigates and shows the existing notice.
- **T4** Saved view: set state, reload, and expect it restored; Reset view returns the defaults. With `localStorage` blocked through `addInitScript`, the page boots without errors (`assertPageBootsWithoutFatalErrors`).
- **T5** Dock: collapse to the pill and restore it; the auto-hide fade during play, waking on mouse move and on Tab; no fade when paused or with reduced motion.
- **T6** At 390×844 portrait, the bounding boxes of the score, toast, dock and an open panel sheet don't intersect, and every control is at least 44px.
- **T7** Live mode is unchanged: in a live (non-replay) game at 1440×900, 900×700 and 390×844, the bounding boxes of `#score-bug`, `.panel-dock` and `#hero-event` equal the master baseline values. The baseline is captured as constants in the test from the current master before the change.
- **T8** Legacy links: a player name in lineup, leaders and events links to the expected `href` with `target="_blank"`; an opponent player has no link; team name links appear; demo mode has none.
- **T9** Shortcuts: P, I, C, M, S, F and Esc still toggle the same state with the dock present.

**Existing suites:**

- **Must pass unchanged:** `npm test` and `npm run test:smoke`.
- **Allowed edits:** a test may change only where it asserts the old bottom-stack geometry in replay mode. Likely candidates are the viewport spec's stage and video box check, and any `toBeInViewport` on `#landscape-speed` at wide sizes. Each one is listed in the PR with the reason.

**Manual check:** desktop Chrome and Safari, an iPhone portrait and landscape (through the iOS Simulator web view or Safari), a clip link, an action link, a live game and the demo. Before and after screenshots go in the PR.

## Rollout and Rollback

- It's a static site change: the PR touches `live-game-overlay.html` and the overlay JS modules, with cache-busting `?v=` bumps on changed imports, following the repo convention.
- **Rollback:** revert the PR. Saved `localStorage` keys are ignored by the old code, so there's no cleanup to do.
