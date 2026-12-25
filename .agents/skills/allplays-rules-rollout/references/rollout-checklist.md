# Rules-to-Callable Compatibility Rollout Checklist

Use this playbook whenever a Firestore or Storage rule removes a direct client write path in favor of a server-side callable Function.

## 1. Compatibility Rollout Order

1. **Deploy the callable Function first** so updated callers have a live server endpoint before any client rule tightens.
2. **Keep a narrowly generated transitional compatibility rule** while updated web and native callers publish (see `scripts/build-certificate-defaults-compat-rules.mjs` as the reference pattern).
3. **Gate final tightening on packaged native callers:** Packaged Capacitor iOS and Android callers do not update automatically with Firebase Hosting. Retain compatibility rules until an explicit protected gate proves every supported installed native version uses the callable.
4. **Activate the exact server-only final rule** only once the gate passes.

## 2. Live Rule Classification & Fail-Closed Guards

- Classify active live rules against **exact current and deployed-baseline final/compatibility sources**.
- **Preserve an established final boundary** even if the compatibility gate is later unset.
- **Fail closed on ambiguity:** Block rather than reopen permissions whenever the Firebase Rules API is unreadable or the active live rule source is unrecognized.
- Always classify identical pre-migration writable final/compatibility candidates as **compatibility** (never misclassify a pre-migration writable rule as final).

## 3. Historical Baseline Provenance

- Rebuild a historical baseline variant only from an isolated checkout of that exact baseline SHA using its complete generation pipeline:
  - generator, transformers, compactors, helper modules, configuration, dependency lockfile, and compatible runtime.
- Only a **retained exact deployed artifact** is an acceptable substitute.
- Current-workspace code or dependencies must never establish historical deployment provenance.

## 4. Deployment Markers & Retry Identity

- A Git SHA alone does **not** identify a same-commit deployment retry.
- Bind component deployment markers to their **workflow run ID** and compare them against the latest prior production run of any conclusion (excluding the current run).
- Treat a different or missing identity as **ambiguous** until live exact-source classification resolves it.
- A successful run-history query returning zero prior runs still has a missing identity and must **not** make an older marker trustworthy.
- Paginate the complete durable component-deployment history past incomplete or inactive records, and retain a valid component baseline for live classification when successful workflow history has expired or its commit is unavailable.

## 5. Required Verification

- Test deploy order and partial failure at every boundary (callable-only, transitional compat rule, active final rule, unreadable Rules API, unrecognized live source, retry with same SHA and new run ID).
- Run `npm run ci:firebase-rules` and the relevant `tests/unit/*rules*.test.js` and `tests/unit/verify-firebase-*.test.js` suites.
