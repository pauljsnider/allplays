# Replay Overlay Dock Requirements

Tracking issue: [#5577](https://github.com/pauljsnider/allplays/issues/5577). Also closes the overlap bug in [#5563](https://github.com/pauljsnider/allplays/issues/5563).

## Introduction

The replay overlay (`live-game-overlay.html`, `js/live-game-overlay*.js`) puts the Latest Play card, the replay transport (restart, play, scrubber, seven speed buttons) and a large scoreboard across the bottom of the video. Together they cover a large part of the picture, and on a phone in portrait they overlap each other (#5563). "Jump to action" is a plain link, so clicking it reloads the page and loses which panels were open, focus mode, scoreboard visibility and replay speed.

This feature:

1. Replaces the bottom stack with a slim dock that can be moved, collapsed and auto-hidden.
2. Remembers the viewer's layout and keeps it when they jump to an action.
3. Links players and teams back to the existing legacy pages.

**Overriding constraint: this is a presentation-only change.** It must not remove any control, break any inbound link, change any data read or written, or change who can see what. When a requirement below conflicts with keeping existing behavior, keeping existing behavior wins.

Designs: Design canvas "Replay overlay dock" (Option A plus the phone board), linked from #5577.

## Definitions

- **Dock:** the single bar that holds the replay transport, speed control, panel toggles and compact score.
- **View state:** which panels are open (plays, insights, active insight tab, active mobile panel), focus mode, scoreboard hidden/shown, replay speed, and dock position.
- **In-place jump:** seeking to an action without reloading the page.
- **Core functionality:** everything listed in Requirement 1.

## User Stories

- **US-1:** As a viewer, I want the controls to take up less of the video, so I can actually watch the game.
- **US-2:** As a viewer, I want to move the controls out of the way or tuck them into a small pill, so they don't block the part of the field I care about.
- **US-3:** As a viewer, I want "Jump to action" to keep my panels and speed exactly as I left them, so I don't have to set everything up again.
- **US-4:** As a viewer, I want one action that resets the layout to the default.
- **US-5:** As a parent, I want to tap a player or team name and land on their existing page on the main site.
- **US-6:** As a phone viewer in portrait, I want the score, latest play and controls to stop overlapping.
- **US-7:** As a viewer who shared or bookmarked an overlay or clip link, I want it to keep working exactly as before.

## Requirements (EARS)

### 1. Preserve core functionality (non-regression)

1.1 The overlay shall keep every existing control and its behavior:
  - Topbar: live status, viewer count, watch replay, open stream, share, mute, game actions menu (share, scoreboard toggle, watch replay, match report, game details, provider link), focus, scoreboard and fullscreen toggles.
  - Plays panel: announcer toggle, history status, scoring highlights, All actions list, newer/older paging, event list, Jump to action, Share clip.
  - Insights panel: Lineup, Leaders, Opponent and Chat tabs, the chat form, anonymous name editing, sign-in prompt, and reactions.
  - Replay: Latest Play card, restart, play/pause, scrubber with current time and duration, all speeds (1×, 2×, 3×, 4×, 10×, 20×, 50×), the clip/highlight banner with Watch full game, action notices, the scan status, and the access gate.
  - Live mode, demo mode, the connection message, the action toast and the classic view link.

1.2 The overlay shall keep these element IDs and selectors present, unique and functional: `#replay-controls`, `#replay-play`, `#replay-restart`, `#replay-progress`, `#replay-current`, `#replay-duration`, `#landscape-speed`, `[data-replay-speed]`, `#replay-clip`, `#replay-clip-label`, `#replay-full-game`, `#replay-action-notice`, `#replay-scan-status`, `#hero-event`, `#score-bug`, `#home-score`, `#away-score`, `#game-clock`, `#period`, `[data-panel="plays"|"insights"|"chat"]`, `#chat-badge`, `#plays-panel`, `#insights-panel`, `#event-list`, `#replay-highlights-list`, `#replay-all-actions-list`, plus every topbar and menu ID listed in 1.1. The accessible names "Play replay", "Pause replay", "Restart replay", "Jump to action", "Share clip" and the speed labels ("50×" and so on) shall stay unchanged.

1.3 The keyboard shortcuts shall keep working with the same meaning: P (plays), I (insights), C (chat), M (mute), S (scoreboard), F (focus), Shift+F (fullscreen), Esc (close/exit). New shortcuts, if any, shall not reuse these keys.

1.4 The overlay shall accept every URL parameter it accepts today, in both query and hash form, with the same precedence (`teamId`, `gameId`, `replay`, `clipStart`, `clipEnd`, `action`, `actionMode`, `actionRev`, `replayRev`, and the existing video parameters). Every page and app route that links into the overlay shall keep working unchanged.

1.5 The feature shall not change Firestore reads or writes, security rules, Cloud Functions, the replay paywall/access gate, public-projection handling, or the timing/alignment logic (`replay-alignment.js`, `replay-tap-timing.js`, `live-game-overlay-actions.js` resolution).

1.6 The existing unit and smoke suites for the overlay shall pass. A test shall only be changed where it asserts the old layout itself (for example a position or a hidden/visible state that the new dock deliberately changes), and each such change shall be listed in the PR.

1.7 When the new dock fails to initialize (script error, unsupported browser feature), the overlay shall still show working replay controls.

### 2. Slim dock

2.1 In replay mode, the overlay shall show the transport, speed, panel toggles and a compact score in one dock bar.

2.2 The speed control shall appear as one button showing the current speed that opens a menu of all seven speeds. Each speed shall stay available as a `[data-replay-speed]` control with its existing label.

2.3 The large scoreboard shall still be available. When the dock is visible, the overlay shall show the compact score in the dock, and `#score-bug` shall keep showing the live score values for anything that reads it.

2.4 The Latest Play card shall show as a small toast that does not sit over the dock and does not cover the center of the video.

2.5 Where the viewport is 900px wide or less, the dock shall fit without horizontal scrolling, and every control in it shall have a tap target of at least 44×44px.

### 3. Move, collapse and auto-hide

3.1 The viewer shall be able to place the dock at the bottom (default) or the top.

3.2 The viewer shall be able to collapse the dock to a small pill showing the score and play/pause. Tapping the pill shall restore the full dock.

3.3 While the replay is playing and there has been no pointer, touch or keyboard input for 4 seconds, the overlay shall fade the dock. Any input shall bring it back immediately.

3.4 The dock shall not auto-hide while it has keyboard focus, while the speed menu or game actions menu is open, while the replay is paused, or when the user prefers reduced motion (in that case it hides without animation, or not at all).

3.5 A hidden or faded dock shall stay reachable by keyboard: Tab or any shortcut key shall show it.

### 4. Saved view and in-place Jump to action

4.1 The overlay shall save the view state to `localStorage` when it changes, under one versioned key.

4.2 When the overlay loads, it shall restore the saved view state. URL parameters shall still win over saved state (for example a clip link still opens the clip).

4.3 If storage is unavailable, blocked or holds invalid data, the overlay shall fall back to the defaults without errors.

4.4 The saved state shall contain only layout preferences. It shall never contain team, game, player, chat or account data.

4.5 When the viewer clicks "Jump to action" with a normal click, the overlay shall seek to that action in place, without reloading. Panels, focus mode, scoreboard visibility, speed and dock position shall stay exactly as they were.

4.6 After an in-place jump, the address bar shall show the same URL the link points to, so refresh, bookmark and share give the same result as today.

4.7 "Jump to action" shall stay an `<a>` with the same `href`. Modified clicks (Ctrl, Cmd, Shift, middle click), copy link, and open in new tab shall keep working through the browser's normal link behavior.

4.8 If the in-place jump cannot run (the action no longer resolves, the video isn't ready, or any error), the overlay shall fall back to today's behavior and follow the link.

4.9 An in-place jump shall produce the same playback result as following the link today: same position, same selected action, same notices, and the clip banner hidden.

4.10 The overlay shall offer "Reset view" in the game actions menu. It returns all view state to the defaults and clears the saved state.

### 5. Links back to the legacy site

5.1 Where an event, leader or lineup row has a `playerId` for the tracked team, the overlay shall link the player's name to `player.html#teamId=…&playerId=…`.

5.2 The overlay shall link the tracked team's name to `team.html#teamId=…`. Where the game has an `opponentTeamId`, it shall link the opponent's name to that team's page.

5.3 The overlay shall not add links for opponent players without a real player ID (for example `playerId: 'opponent'`), for demo data, or for system events.

5.4 Links shall use only IDs already present in the data the viewer has received. The overlay shall make no new reads to build them, and the destination pages shall keep enforcing their own access rules.

5.5 Legacy links shall open in the same tab during live games only if the viewer confirms, or shall open in a new tab, so a viewer doesn't lose a live stream by accident. (Open question below.)

### 6. Phone portrait (#5563)

6.1 Where the viewport is portrait and 599px wide or less, the score, latest play toast, dock and panel sheets shall not overlap each other or the video controls.

6.2 The phone layout shall keep every control from Requirement 1, reachable within two taps.

### 7. Accessibility

7.1 The dock, the speed menu and the pill shall be operable by keyboard and screen reader, with the same accessible names given in 1.2.

7.2 Text and controls in the dock shall meet WCAG AA contrast over the video.

## Edge Cases

- Live (non-replay) games: the dock shows only the controls that apply (no transport). Live behavior is otherwise unchanged.
- Clip links: they open in clip mode as today. The saved view applies to panels only and never cancels the clip.
- Access-gated replays: the gate still blocks playback, and the dock does not offer a way around it.
- Landscape phones (height 500px or less): the existing landscape layout and `#landscape-speed` keep working.
- Rotating, resizing or crossing the compact breakpoint keeps the view state that makes sense for the new layout and does not lose the selected action.
- Two tabs open: the last change wins in storage, with no errors.
- A "no longer matches" stale action link still shows the existing notice.

## Success Criteria

- The bottom controls shrink from today's three stacked rows (latest play, transport, scoreboard) to a single bar of 64px or less on desktop, and to zero when collapsed or faded. Before and after screenshots go in the PR.
- Jump to action keeps the view state in 100% of in-place jumps. The full test suite stays green apart from the documented layout-assertion updates.
- No change to `firestore.rules`, Firestore queries, Cloud Functions or inbound URL formats in the diff.

## Out of Scope

- Replay timing accuracy (#5546), the score-orientation items already covered by PR #5572, and the status flash on another page (#5504).
- The React app's own viewer screens.
- Drag-anywhere free positioning. Only the top/bottom positions and the pill are in scope.

## Open Questions

1. **Legacy links during live games (5.5):** open in a new tab (recommended, since nothing gets interrupted), or same tab with a confirm?
2. **Auto-hide default:** on by default (recommended), or off until the viewer turns it on?
