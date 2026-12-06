# Design Tokens, Tailwind v4, Mobile CSS & Navigation IA

Grounded in `apps/app/src/styles/index.css`, `apps/app/tailwind.config.js`, `AppShell.tsx`, `Modal.tsx`, and `spec/navigation-information-architecture/`.

## 1. Visual Tokens & Tailwind v4 Rules

- **Primary brand palette (`tailwind.config.js`):** Indigo `primary-50` (`#eef2ff`) through `primary-950` (`#1e1b4b`), core brand action `primary-600` (`#4f46e5`). Surface background `#f6f8fb`, cards `#ffffff` with `#e5e7eb` border, `16px` radius (`.app-card`), primary text `#101828`, shadows `shadow-app` and `shadow-app-lg`.
- **Tailwind v4 `@layer base` rule (CRITICAL):** In `apps/app/src/styles/index.css`, all element-level resets MUST stay inside `@layer base`. Unlayered CSS element rules override `@layer utilities` in Tailwind v4 and silently break utility classes like `text-sm` or `font-bold` on buttons.
- **Prettier Tailwind class sorting:** Run `npm --prefix apps/app run format:check` (Prettier 3 with `prettier-plugin-tailwindcss`, 140-char width, single quotes, no trailing commas).

## 2. Mobile & Capacitor WebView Ergonomics

- **Prevent iOS input zoom:** Keep `<input>`, `<select>`, and `<textarea>` at `font-size: 16px` under `@media (max-width: 767px)`.
- **Touch target minimum:** Every bottom-nav, header, menu, sheet, and high-frequency subnav action must be at least `44×44` CSS pixels (`#4559`).
- **Safe areas & dynamic viewports (`#5217`):**
  - Always use `env(safe-area-inset-top/bottom/left/right)` with a `max(12px, ...)` floor (`.safe-top`, `.safe-bottom`, `--app-bottom-nav-height`).
  - Always provide a `100vh` fallback before `@supports (height: 100dvh)` so older WebViews stay usable.
- **Thumb-reach fixed save trays (`#4574`, `#4510`):**
  - Place mobile save/score action trays above `--app-bottom-nav-height` (`bottom: calc(var(--app-bottom-nav-height) + 8px)`), with `pointer-events: none` on the wrapper and `pointer-events: auto` on the inner surface.
  - Pair every fixed bottom tray with a matching bottom scroll-offset class on the page container so the tray never obscures focused inputs, validation errors, or the final row.
- **Keyboard & scroll containment:** Use `overscroll-behavior: contain` on overlays/scroll panels and respect `--app-search-keyboard-inset` / Capacitor keyboard resize behavior.

## 3. Modals, Accessibility & Native Back

- **Use `Modal.tsx` for all dialogs/sheets:** Automatically enforces `role="dialog"`, `aria-modal="true"`, `lockBodyScroll()`, Tab focus trapping, Escape dismissal, backdrop click dismissal, focus restoration on close, and Android/native back dismissal via `APP_BACK_DISMISS_EVENT`.
- **Semantic navigation & tabs:**
  - Use `nav` with `aria-current="page"` for route navigation; never build route links as faux tabs.
  - Use `tablist` / `tab` / `tabpanel` with arrow-key support for same-page view switchers.
  - Icon-only buttons require explicit `aria-label`; unread counts must not erase accessible names (`AppShell.tsx` `unreadNotificationStatus` pattern).
  - Never convey active or error state by color alone; respect reduced-motion preferences and 200% text zoom.

## 4. Responsive Layout & Navigation IA

- **Breakpoints:** Compact phone (`<768px`), tablet/narrow desktop (`768–1199px`), wide desktop (`≥1200px`, two-pane Messages/Schedule where width allows).
- **Consistent information model:** Keep web, iOS, and Android information architecture aligned — adapt shell chrome by viewport, not by forking features. Preserve compatibility route aliases when evolving routes.
