# Cross-Surface Parity Checklist

## 1. Legacy ↔ React Adapter Boundary (`apps/app/src/lib/adapters/`)

- `apps/app/src/lib/adapters/` imports selected root legacy modules via the Vite `@legacy` alias.
- Never change a legacy helper's return shape, error type, or field naming without updating its typed adapter in `apps/app/src/lib/adapters/` AND every React service/component consumer (and mock in `tests/smoke/`!).
- Do not duplicate business rules in both `js/` and `apps/app/src/lib/` when an existing shared helper can be adapted cleanly.
- When adding a team-level visibility or privacy toggle (e.g., `excludePlayingTime` `#5505`–`#5513`), check legacy reports, live views, React/iOS/Android views, AND saved/generated AI match summaries in the same plan.

## 2. Native vs. Web Handoffs (Capacitor 8)

- **Calendar `.ics` exports (`#1836`, `#1890`, `#4377`):** Use the native share/export path in Capacitor instead of browser `<a download>` links.
- **Deep links & notifications (`#1803`, `#1847`, `#1932`):** Honor section query params (e.g., Game hub vs. Availability), specific conversation IDs (not just team-wide chat), and gameId-only live-score push payloads.
- **Public URLs & share links (`#1894`, `#5267`–`#5269`):** Use canonical share/overlay/app route helpers (`openPublicUrl`, `legacyPublicOrigin`) rather than hardcoding legacy page URLs.

## 3. Error Normalization & Redacted Logging

- Normalize React service errors via `apps/app/src/lib/appErrors.ts` (`AppServiceError`), preserving `cause` and distinguishing permission failures from empty results (never convert a permission error into an empty list when the caller needs to show an access error).
- Log through `apps/app/src/lib/logger.ts` (recursively redacts tokens, keys, cookies, passwords, and emails). Do not introduce raw `console.*` calls with user records or tokens.

## 4. Legacy HTML Escaping, Cache Busting & Help Index

- **Stored XSS prevention (`#4999`):** Always escape document IDs, team names, player names, and user-authored strings in legacy HTML templates (`tests/unit/xss-no-unescaped-interpolation-guard.test.js`).
- **Critical cache-bust guard:** Run `node scripts/check-critical-cache-bust.mjs` after modifying legacy `js/` modules imported with `?v=` query strings.
- **Help workflows:** When updating `workflow-*.html` or `workflow-manifest.json`, run `npm run app:build-help-index` and `npx vitest run tests/unit/workflow-manifest.test.js`.
