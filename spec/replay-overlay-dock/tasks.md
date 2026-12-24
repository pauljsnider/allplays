# Replay Overlay Dock Tasks

Requirements and design were approved. The owner then asked for the work to be built, validated and merged in one pass.

- [x] 1. View state module and unit tests (`js/live-game-overlay-view.js`). Requirements 4.1 to 4.4.
- [x] 2. Dock idle controller and unit tests (`js/live-game-overlay-dock.js`). Requirements 3.3 to 3.5.
- [x] 3. Legacy link helpers and unit tests (`js/live-game-overlay-links.js`). Requirements 5.1 to 5.5.
- [x] 4. Dock wrapper, collapse button, pill, menu items and replay-only CSS (`live-game-overlay.html`). Requirements 1, 2, 3 and 6.
- [x] 5. Wire view state, dock, links and in-place jump (`js/live-game-overlay.js`). Requirements 3 to 5.
- [x] 6. Browser tests for jump, fallback, saved view, dock, fade, phone layout, links and unchanged live geometry. Requirements 1 to 7.

## Differences from the design

- **Speed buttons:** shown inline from 1240px wide, not 901px. The bar needs that width to stay on one row. Narrower layouts use the existing speed list.
- **Scan speeds:** speeds above 2x pause the video and scan the timeline. A jump or a new page load returns to 1x from those speeds, as it does today, so the viewer sees the action. 1x and 2x are kept.
- **Clip and action links:** always open at 1x, as they do today.
- **Collapsed dock:** keeps the real play button next to the pill instead of forwarding clicks from a copy.
- **Waking the dock:** the video is a cross-origin frame that swallows pointer input, so a transparent layer covers it only while the dock is faded.
- **Focus mode:** is not restored at 900px or less, where there is no button to leave it.
- **Team links:** the scoreboard side is worked out in the links module, so the shared overlay model is unchanged.
