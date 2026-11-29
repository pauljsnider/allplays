# Requirements analysis

The requested `allplays-requirements-expert` skill was unavailable. This analysis applies the requested UX, coaching, parent, and sports-manager perspectives.

## Acceptance interpretation

- Production success must remain blocked until complete Functions evidence and authoritative Hosting completion evidence are both proven.
- Hosting evidence must contain the terminal `release complete` line and authoritative final `Deploy complete!` summary; upload, finalize, or release-progress output is insufficient.
- Both components must identify the same Firebase project and exact artifact SHA.
- Missing, malformed, conflicting, partial, or non-terminal evidence must fail before component markers or downstream release success.

## Root cause

The workflow verified targeted Functions results, but the full `hosting,functions` deployment advanced solely on a zero Firebase CLI exit status. Its successful-attempt log was never checked for Hosting release completion or the final deployment summary.

## Edge cases and non-goals

Reject progress-only Hosting output, missing final summaries, nonzero deployment exits, incomplete Functions targets, and cross-project or cross-SHA evidence. Do not change Pages publication, smoke assertions, authorization/rules/migrations, or deployment ordering.
