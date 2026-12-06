---
name: chatgpt-mcp-service
description: Guides services/chatgpt-mcp OAuth 2.1 broker, user-credentialed Firestore REST reads, and the 46 durable write-review workflows confirmed in-app.
metadata:
  surface: chatgpt-mcp
  owner: allplays
---

# ChatGPT MCP Service (`services/chatgpt-mcp/`)

Use this skill whenever editing `services/chatgpt-mcp/` (Node 22, Express 5, `@modelcontextprotocol/sdk`) or the signed-in confirmation UI in `apps/app/src/pages/McpActionReview.tsx`. Also read `services/chatgpt-mcp/AGENTS.md` and `services/chatgpt-mcp/WRITE_WORKFLOWS.md`.

## Security & Trust Boundaries

1. **Zero privileged application-data reads:** Every application read (`get_profile`, `list_schedule`, `get_game_summary`, `get_team_roster`) and review submission must exchange the user's Firebase refresh/ID token and call Firestore REST **as that user**, so `firestore.rules` enforces every boundary. Never grant the Cloud Run service account access to the main `(default)` Firestore database.
2. **Isolated durable OAuth 2.1 + PKCE grant store (`src/oauthStore.js`, `src/oauth.js`):**
   - Cloud Run's service identity accesses only the isolated OAuth grant Firestore store and `OAUTH_GRANT_ENCRYPTION_KEY`.
   - Persist only SHA-256 token digests and AES-256-GCM encrypted Firebase bindings.
   - Enforce PKCE (`S256` only), 10-minute single-use auth codes, 1-hour access tokens, and conditional atomic commits on code consumption and refresh-token rotation.
   - Production must fail closed if `OAUTH_GRANT_STORE=memory` or `DEV_FALLBACK_BEARER` is set.
3. **46 durable write-review workflows (`src/writeCatalog.json`, `src/writeReview.js`):**
   - MCP write actions are **not** direct in-chat mutations; they create durable review requests that are validated and explicitly confirmed by the user in `McpActionReview.tsx` (`#5153`, `#5371`–`#5423`).
   - Validate all write-action inputs against `writeCatalog.json`, gate requests behind explicit `allplays.review` consent, and enforce idempotency and authorization on creation and status lookup.
4. **Field whitelisting & logging:** Keep `get_team_roster` manager-scoped and exclude private contacts. Never log OAuth codes, tokens, encryption keys, or raw bearer headers.

## Required Validation

```bash
npx vitest run tests/unit/*mcp*.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/pages/McpActionReview.test.tsx --reporter=verbose
```
