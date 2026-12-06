---
name: ux-design-and-mobile-usability
description: Guides ALL PLAYS UI design, loading/empty states, mobile ergonomics, Tailwind v4 styling, modal accessibility, and domain UX across web and native.
metadata:
  surface: ux-and-ui
  owner: allplays
---

# UX, Design System & Mobile Usability

Use this skill whenever designing or modifying any UI screen, card, modal, form, filter, search box, navigation bar, or responsive layout across `apps/app/src/` (React/Capacitor) or legacy `*.html` pages.

## Non-Negotiable UX Invariants

1. **No premature empty states or contradictory badges while loading:** Never render `"No summary available"`, `"No events logged"`, `"LIVE NOW"` chips, or signed-out chrome before authoritative data finishes loading (`#5498`, `#5504`, `#5363`, `#1797`). Show explicit skeletons/loading indicators (`PageSkeletons.tsx`) and never block primary actions on optional secondary fetches (`#5259`, `#1945`).
2. **Zero dead controls, zero browser dialogs:** Never use `window.confirm`, `window.alert`, or `window.prompt` — they fail or behave inconsistently in Capacitor WebViews (`#5325`, `#5358`). Always use `apps/app/src/components/Modal.tsx` (focus trap, body scroll lock, Escape, backdrop, and `APP_BACK_DISMISS_EVENT`). Every Retry button must actually re-run the failed operation (`#5393`, `#5512`), every disabled submit button must display why (`#5375`), and form creation/reset must show clear confirmation (`#5502`).
3. **Keep filters, counts, search, and open panes in sync:** Header counts must reflect active filters (`#5417`); filtering a list must reconcile or close a filtered-out detail pane (`#5368`); global search must rank exact entity matches above help articles (`#5413`) and not auto-open the first result on the mobile Search key (`#4495`); distinguish search-empty from first-run-empty (`#1900`); never silently cap lists without an explicit "Show all / N more" affordance (`#5328`).
4. **Respect ALL PLAYS domain semantics in UI:** Practices stored in `games` must never render `0-0` scores or game-day chrome (`#5317`); past events must not ask for RSVP (`#5419`); brand-new players must not inherit historical team events or stat rankings (`#5421`, `#5387`); multi-child households require explicit player selection before parent access requests (`#5392`, `#5379`) and default family RSVP to individual responses when saved notes differ (`#3929`).
5. **Preserve mobile ergonomics and Tailwind v4 safety:** Keep element resets inside `@layer base`, keep mobile `<input>`/`<select>`/`<textarea>` at `16px` (`<768px`), keep interactive targets ≥ `44×44px`, respect `env(safe-area-inset-*)` and `100dvh` with `100vh` fallback, and pair fixed bottom save trays with matching scroll padding above `--app-bottom-nav-height`.

## Detailed References

- [Daily QA & usability regression checklist](references/ux-qa-checklist.md)
- [Design tokens, Tailwind v4, mobile CSS & IA rules](references/design-tokens-and-mobile-css.md)

## Required Validation

```bash
npm --prefix apps/app run typecheck
npm --prefix apps/app run lint
npm --prefix apps/app run format:check
npm --prefix apps/app exec -- vitest run src/pages/MyPage.test.tsx --reporter=verbose
npm run app:build
```

For user-visible changes, include responsive checks (phone `<768px` and desktop `≥1200px`), loading/empty/error/retry state tests, and screenshots/clips in the PR body.
