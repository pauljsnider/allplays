# QA strategy

The requested `allplays-qa-expert` skill was unavailable. This analysis applies the requested senior QA role.

## Regression matrix

- Complete matching Functions evidence plus authoritative Hosting release/final summary passes.
- Complete Functions evidence plus Hosting progress-only output fails.
- Missing or malformed final deployment summary fails.
- Hosting project or artifact SHA mismatches fail.
- Incomplete Functions evidence still fails even with complete Hosting output.
- The workflow invokes the combined gate after the full application deploy and before component markers.

## Focused validation

Run:

```bash
npx vitest run tests/unit/verify-firebase-application-deployment.test.js tests/unit/firebase-deploy-workload-identity.test.js --reporter=verbose
```

The workflow test parses the YAML and asserts gate ordering, trusted inputs, successful-attempt log use, and fail-closed execution without `|| true` or `continue-on-error`.
