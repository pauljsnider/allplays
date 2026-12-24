---
name: allplays-mobile-capacitor
description: Use when changing iOS or Android Capacitor shells, plugins, native adapters, App Check, auth links, privacy, mobile builds or store releases.
---

# ALL PLAYS Mobile & Capacitor Native Workflow

ALL PLAYS ships one shared React/TypeScript bundle (`apps/app/dist`) inside thin iOS (`ios/`) and Android (`android/`) Capacitor 8 shells.

## When to Use

- Editing `ios/`, `android/`, `capacitor.config.json`, or Capacitor plugin dependencies in `package.json` / `apps/app/package.json`.
- Editing native adapters (`apps/app/src/lib/native*.ts`), push notification routing, deep links (`apple-app-site-association`, `assetlinks.json`), native Firebase Auth/App Check, or store metadata/release scripts.
- Triaging `mobile-build.yml` or `mobile-release.yml`.

## Hard Invariants

1. **Keep native shells thin:** Feature behavior stays shared in `apps/app/src/`. Native shells (`ios/`, `android/`) contain platform configuration and thin capability bridges only — never fork an entire feature per platform.
2. **Preserve Vite `base: './'`:** Do not change `base: './'` in `apps/app/vite.config.ts` without verifying `/app/` web hosting, Firebase previews, GitHub Pages staging, and both iOS and Android shells.
3. **Never hand-edit Capacitor generated files or commit secrets:** Do not commit signing certificates, provisioning profiles, keystores, or production App Check debug tokens.
4. **Native clients lag Hosting deploys:** Packaged iOS/Android apps do not update atomically with Firebase Hosting. Any Firestore rule or API change that removes a legacy client path requires a compatibility rollout (load `allplays-rules-rollout`).
5. **Respect `mobile-build.yml` path triggers:** Native debug builds run on `android/`, `ios/`, `capacitor.config.*`, root/app `package*.json`, and `mobile-build.yml` changes. Check the child Android/iOS jobs behind the stable `mobile-build` aggregate before treating a green skip as an executed native build.

## Step-by-Step Workflow

1. Implement platform capability behind a focused helper under `apps/app/src/lib/` with clean web fallbacks and unit tests.
2. Run `npm run mobile:sync` (runs `prepare:ios-auth-spm`, `app:build:native`, and `npx cap sync`) after plugin or native-config changes.
3. Run the applicable native debug build(s) and iOS privacy verification.
4. For store metadata or releases, follow `docs/mobile-store-release-runbook.md` and keep signing secrets in protected GitHub environments only.

## Required Validation

```bash
# Shared app build + Capacitor sync
npm run mobile:sync

# Applicable native debug builds
npm run mobile:build:android
npm run mobile:build:ios

# Privacy / IAM / Play listing checks when touched
node scripts/verify-ios-release-privacy.mjs
node scripts/verify-native-web-auth-iam.mjs
npm run store:play:validate
```

## Additional checks

Verify native redirects, image return values and provider links against shared web contracts. Confirm binary version, supported installed callers and release checks before handing off signing. Keep operator credentials and account-specific publishing procedures outside this repository.

## References

- [React/Capacitor App Instructions](../../../apps/app/AGENTS.md)
- [Mobile Store Release Runbook](../../../docs/mobile-store-release-runbook.md)
- [Firebase App Check Rollout](../../../docs/firebase-app-check-rollout.md)
- [Testing & CI Flow](../../../docs/codebase/TESTING.md)
