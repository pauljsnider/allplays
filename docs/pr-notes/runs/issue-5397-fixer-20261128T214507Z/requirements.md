# Requirements analysis

> The required `allplays-requirements-expert` session was spawned twice but the OpenClaw subagent runtime failed with `published reply runtime missing for main`. This artifact records the main-run synthesis after enforcing `AGENTS.md` and `CLAUDE.md`.

## Required behavior

- Keep incomplete verification failures fail-closed and expose only the missing Functions target names through public error metadata.
- Treat a retry as continuation of one deployment attempt only when its full lowercase artifact SHA and its complete intended Functions target set match the original attempt.
- Reject both additions and removals in the retry target set; order alone must not change set identity.
- Do not include project IDs, artifact SHAs, deployment IDs, credentials, or raw logs in incomplete-target metadata.
- Keep Hosting, Pages, smoke, release markers, and staged authorization ordering out of scope.

## Acceptance interpretation

The current `previousEvidence` API can preserve completed targets, but evidence is necessarily sparse on an incomplete attempt. Sparse evidence cannot prove the original artifact or the targets that emitted no terminal line. Retry validation therefore needs the original expected-deployment identity as a separate required input whenever prior evidence is reused.
