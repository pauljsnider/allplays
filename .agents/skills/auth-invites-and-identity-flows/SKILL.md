---
name: auth-invites-and-identity-flows
description: Guides ALL PLAYS sign-in, signup, email verification, invite redemption, household access, and identity privacy across legacy, React, and native.
metadata:
  surface: auth-and-invites
  owner: allplays
---

# Auth, Invitations & Identity Flows

Use this skill whenever changing sign-in, signup, email verification, password reset, family/parent/friend/roster invitations, invite code boxes, account deletion, or verified-email authorization checks.

## Non-Negotiable Invariants

1. **Check all 5 auth & invite entry paths:** Every change to signup, invite redemption, or email verification must stay aligned across:
   - Legacy `login.html` email/password, Google popup, AND Google redirect-result handlers (`#5138`).
   - Legacy `accept-invite.html` and `parent-dashboard.html` code box (`#5207`, `#5381`).
   - React `AuthPage.tsx`, `EmailSignIn.tsx`, `AcceptInvite.tsx`, and `VerifyPending.tsx`.
   - Native iOS/Android `FirebaseAuthentication` (refresh native account data before checking `emailVerified` because external email verification can leave cached native state stale — `#5138`).
   - Backend invite/email triggers in `functions/` (`resend-auth-email-delivery.cjs`, invite redemption callables).
2. **Enforce verified-email ownership everywhere email grants access:** Never grant email-derived team admin access, officiating access, or registration readback without verified email claims (`#4584`, `#4645`, `#4667`, `#4777`), and check invite email mismatch **before** sending users through email verification (`#5201`, `#5245`).
3. **Keep auto-linked parent contacts private:** Auto-linking a parent via an invite must never write parent contact info onto the public player document (`#5199`, `#5222`).
4. **Revalidate issuer authority & report truthful delivery:** Revalidate the invite issuer's current authority at redemption time (`#5054`), allow co-admin issuers to auto-link (`#5208`), allow re-inviting expired invites (`#5205`), and never claim a re-invite email was sent when delivery was deduplicated (`#5206`, `#5382`).

## Detailed Matrix & Checklist

Read [the auth & invite parity matrix](references/auth-invite-matrix.md) before modifying any auth, verification, or invite code.

## Required Validation

```bash
npm run test:functions:auth-email
npx vitest run tests/unit/signup-flow.test.js \
  tests/unit/verified-email-policy-rules.test.js \
  tests/unit/verified-email-sensitive-actions-source.test.js \
  tests/unit/verify-pending-page.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/lib/authService.test.ts src/pages/AcceptInvite.test.tsx --reporter=verbose
# Full two-user emulator browser flow (requires Java + Playwright Chromium):
npm run test:invitations:browser
```
