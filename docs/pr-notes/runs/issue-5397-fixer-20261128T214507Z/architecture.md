# Architecture analysis

> The required `allplays-architecture-expert` session was spawned twice but the OpenClaw subagent runtime failed with `published reply runtime missing for main`. This artifact records the main-run synthesis.

## Current flow

`verifyFirebaseFunctionsDeployLog` maps Firebase CLI terminal lines to per-target evidence. `verifyFirebaseApplicationDeployment` merges current evidence with `previousEvidence`, preferring prior terminal evidence, and throws `firebase-functions-incomplete-targets` when any expected target lacks terminal proof.

## Root cause

`previousEvidence` is indexed directly against the retry's current `expectedDeployment`. Because a failed attempt may omit every incomplete target, that sparse evidence does not encode the original complete target set and may not encode the original SHA at all. A caller can therefore change the expected set (especially remove a missing target) and have the retry validate under a different deployment identity.

## Minimal design

Add a `previousExpectedDeployment` argument alongside `previousEvidence`. Validate it with the same strict expected-deployment schema, canonicalize both previous and current identities as artifact SHA plus the unordered set of project/Function target keys, and reject any mismatch before merging evidence. Require the two previous inputs together. Do not compare mutable terminal result fields beyond the existing evidence checks. Preserve the existing safe public failure metadata.
