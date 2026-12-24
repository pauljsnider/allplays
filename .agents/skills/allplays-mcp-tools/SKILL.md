---
name: allplays-mcp-tools
description: Use when editing ChatGPT MCP tools, OAuth grants, user-authorized Firestore reads, writeCatalog.json or the app’s write-review bridge.
---

# ALL PLAYS ChatGPT MCP Service & Write-Review Bridge

`services/chatgpt-mcp/` exposes user-credentialed read tools and app-confirmed write-review-request tools over Express 5 and the MCP SDK on Node 22.

## When to Use

- Editing anything under `services/chatgpt-mcp/` (`src/server.js`, `src/oauthStore.js`, `src/writeCatalog.json`, or tool handlers).
- Adding, renaming, or validating any of the 46 canonical write-review actions or `get_action_status` / `get_team_roster`.
- Touching the app-side private AI write-review bridge or its mirrored `writeCatalog.json` copy.

## Hard Invariants

1. **User-credentialed application reads only:** All application Firestore reads (`get_profile`, `list_schedule`, `get_game_summary`, `get_team_roster`) MUST execute via Firebase user tokens against Firestore REST so `firestore.rules` enforces every authorization boundary.
2. **Isolated Cloud Run service identity:** The service identity may access **only** the isolated durable OAuth grant Firestore store (`src/oauthStore.js`), storing SHA-256 token digests and AES-256-GCM encrypted Firebase bindings. It must never become an application-data bypass.
3. **Production fail-closed OAuth store:** Production rejects process-local memory grant storage and `DEV_FALLBACK_BEARER`. Preserve atomic one-time code consumption and token rotation.
4. **App-confirmed write-review boundary (no direct in-chat mutations):** Write tools save a structured **review request** with an idempotent UUID v4 `requestId` and return an authenticated app link where the user selects **Prepare for review** and **Confirm change**. Reusing a `requestId` with different arguments MUST fail. Never advertise or implement unconfirmed direct in-chat mutations unless server-authoritative command APIs exist.
5. **Dual `writeCatalog.json` parity & production artifact guard:** `services/chatgpt-mcp/src/writeCatalog.json` is intentionally duplicated in `apps/app/` because production builds prohibit importing `services/chatgpt-mcp/` source into the app. Update both copies together and preserve `tests/unit/app-production-artifact-guard.test.js`.
6. **Field whitelists & pagination:** Keep responses field-whitelisted (omit private contacts/profile fields in `get_team_roster`) and preserve explicit cursor pagination (`nextCursor` / `hasMore`) without auto-merging duplicate player names.

## Step-by-Step Workflow

1. Read `services/chatgpt-mcp/WRITE_WORKFLOWS.md` and `services/chatgpt-mcp/README.md` before changing any tool schema or OAuth behavior.
2. If changing canonical write actions, update both `services/chatgpt-mcp/src/writeCatalog.json` and the matching `apps/app/` copy together, plus input validators.
3. Ensure no secrets, OAuth grants, bearer tokens, or private user records are logged.
4. Run all MCP unit suites and the app production artifact guard.

## Required Validation

```bash
npx vitest run \
  tests/unit/chatgpt-mcp-core.test.js \
  tests/unit/chatgpt-mcp-oauth.test.js \
  tests/unit/chatgpt-mcp-review-oauth.test.js \
  tests/unit/chatgpt-mcp-review-rules.test.js \
  tests/unit/chatgpt-mcp-roster-discovery.test.js \
  tests/unit/chatgpt-mcp-write-review.test.js \
  tests/unit/app-production-artifact-guard.test.js \
  --reporter=verbose
```

## Additional checks

For private schedule queries, resolve exact current-question team and player targets before loading. Fall back to launcher scope only for omitted targets. Check first-name ambiguity across active and unavailable players. Filter before limiting. Require completion, truncation and absenceConfirmed evidence, including external calendar failures. In tests/unit/app-private-ai-service.test.js and tests/unit/chatgpt-mcp-core.test.js cover full stored names, planner omissions, unrelated earlier events and partial empty reads.

## References

- [MCP Instructions](../../../services/chatgpt-mcp/AGENTS.md)
- [MCP README](../../../services/chatgpt-mcp/README.md)
- [MCP Write Workflows](../../../services/chatgpt-mcp/WRITE_WORKFLOWS.md)
- [External Integrations](../../../docs/codebase/INTEGRATIONS.md)
