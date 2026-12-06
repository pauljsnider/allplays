---
name: capacitor-mobile-and-stores
description: Guides ALL PLAYS Capacitor 8 iOS/Android shell work, native plugins, voice notes, App Check, deep links, and App Store/Google Play releases.
metadata:
  surface: capacitor-mobile
  owner: allplays
---

# Capacitor 8 Mobile Shells & Store Releases

Use this skill whenever modifying `capacitor.config.json`, `ios/`, `android/`, native plugin adapters (`apps/app/src/lib/native*.ts`, `voiceService.ts`, `pushService.ts`, `badgeService.ts`), native App Check, or App Store / Google Play listing and asset pipelines (`store/`, `scripts/*play*`, `scripts/*app-store*`, `docs/mobile-store-release-runbook.md`).

## Non-Negotiable Principles

1. **Keep native shells thin:** Business logic belongs in `apps/app/src/`; `ios/` and `android/` hold only platform configuration and thin Capacitor bridges. Do not fork an entire feature per platform.
2. **Preserve Vite `base: './'` and safe staging:** Never change Vite's relative base without testing `/app/`, Firebase previews, GitHub Pages staging, and both native shells. Never embed an App Check debug token in a production build or bypass production artifact guards.
3. **Native UX & lifecycle contracts:**
   - **Calendar export (`.ics`):** Use native share/export in Capacitor rather than browser file downloads (`#1836`, `#1890`, `#4377`).
   - **Voice notes (`#5007`–`#5033`):** Preserve capture states, editable drafts, transcription failure recovery, and always release audio resources after processing.
   - **Push & deep links (`#1803`, `#1847`, `#1932`, `#1938`):** Pass push-open payloads (including gameId-only live-score alerts) through compatibility routing and provide denied-permission recovery in Profile alerts.
   - **Back button & modals:** Dismiss active `Modal.tsx` overlays via `APP_BACK_DISMISS_EVENT` before navigating history.
4. **Native auth & privacy verification:** Always run `npm run prepare:ios-auth-spm` (automated inside `mobile:sync`) and verify `scripts/verify-ios-release-privacy.mjs` and `scripts/verify-native-web-auth-iam.mjs` when changing auth/privacy configs or plugins.
5. **Packaged-app compatibility:** Installed iOS/Android binaries do not update synchronously with Firebase Hosting. Coordinate Firestore/Storage rule tightenings via `firebase-rules-and-rollouts` with an installed-version compatibility gate.

## Required Validation

```bash
# Native bundle + Capacitor sync
npm run mobile:sync

# Platform debug builds (macOS for iOS, Android SDK/Java 21 for Android)
npm run mobile:build:android
npm run mobile:build:ios

# Store metadata & privacy checks (when touching store/ or iOS privacy)
npm run store:play:validate
node scripts/verify-ios-release-privacy.mjs
```
