# Auth & Invitation Parity Matrix

Synthesized from recurring multi-round auth/invite bugs (`#5138`, `#5198`–`#5250`, `#5324`, `#5381`, `#5382`, `#5054`, `#1894`).

## 1. The 5 Entry Paths to Audit Together

| Surface | Files | Common Failure Mode |
| --- | --- | --- |
| Legacy email/Google sign-in | `login.html`, `js/auth.js`, `verify-pending.html` | Popup and redirect-result handlers diverging; `processGoogleAuthResult` deferring verification only for new users and ignoring `pendingFamilyInvite` for existing unverified accounts (`#5138`). |
| Legacy invite & code redemption | `accept-invite.html`, `parent-dashboard.html`, `edit-roster.html` | Code box rejecting household/co-parent codes (`#5207`, `#5381`); roster import refusing to re-invite expired invites (`#5205`). |
| React web auth & invite routes | `AuthPage.tsx`, `AcceptInvite.tsx`, `VerifyPending.tsx`, `ParentTools.tsx` | Profile invite shares pointing to legacy `login.html` instead of React `accept-invite` (`#1894`); unverified-email wall trapping parent invites (`#5324`). |
| Native iOS / Android auth | `apps/app/src/lib/authService.ts`, `nativeGoogleAuth*`, `capacitor.config.json` | Cached native user object still showing `emailVerified: false` after external email verification until refreshed (`#5138`). |
| Backend auth/invite triggers | `functions/index.js`, `functions/resend-auth-email-delivery.cjs`, `functions/verified-email-policy.cjs` | Co-admin issuers failing auto-link (`#5208`); deduplicated re-invites returning "sent" (`#5206`, `#5382`); stale issuer authority accepted on redemption (`#5054`). |

## 2. Ordering, Routing & Privacy Rules

- **Email mismatch before verification (`#5201`, `#5245`):** When a recipient enters an email that does not match the invite's bound email, report the mismatch immediately — do not make them verify email first only to fail afterward.
- **Linked-parent invite deep links (`#5249`, `#5250`, `#1894`):** Route linked-parent invite emails to the player profile / React `accept-invite` flow rather than dumping the user on a generic team page or legacy `login.html`.
- **Auto-linked parent privacy (`#5199`, `#5222`):** Keep parent email/phone/contact details strictly in private parent/household records; never mirror them onto the public player document.
- **Explicit multi-child selection (`#5392`, `#5379`, `#5400`):** Parent access requests must require explicit player selection when multiple children or players are eligible.
- **Household revocation & account deletion (`#5183`, `#5184`, `#5242`, `#5025`):** Cover failed revocation errors cleanly on mobile and paginate registration scrubbing during account deletion.
- **Web sign-in magic-link pilot (`#5046`, `docs/web-sign-in-pilot.md`):** Keep web sign-in pilot fail-closed and verify `functions/web-sign-in-pilot.cjs` + `apps/app/src/lib/webSignInPilot.ts` together.
