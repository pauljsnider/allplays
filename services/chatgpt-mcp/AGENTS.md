# ChatGPT MCP Service Instructions

These instructions add to the repository-root `AGENTS.md` for work under
`services/chatgpt-mcp/`.

## Scope and Trust Boundaries

- Runtime: **Node 22**, Express 5, and `@modelcontextprotocol/sdk` (`services/chatgpt-mcp/src/server.js`).
- **Strict user-credentialed application access:** Application reads (`get_profile`, `list_schedule`, `get_game_summary`, `get_team_roster`) and durable review submissions MUST execute with the signed-in user's Firebase ID token against Firestore REST so `firestore.rules` enforces every boundary. Never grant the Cloud Run service identity privileged application-data access.
- **Isolated OAuth 2.1 + PKCE control plane:** The service identity may access only the isolated OAuth grant Firestore store and its encryption secret (`oauthStore.js`). Persist only SHA-256 token digests and AES-256-GCM encrypted Firebase bindings with atomic one-time code/refresh consumption. Production must reject `OAUTH_GRANT_STORE=memory` and `DEV_FALLBACK_BEARER`.
- **46 durable write-review workflows:** Write actions (`src/writeCatalog.json`, `src/writeReview.js`, `WRITE_WORKFLOWS.md`) create durable review requests only — final validation and explicit user confirmation happen in the signed-in app (`apps/app/src/pages/McpActionReview.tsx`), never directly inside chat.

## Owning Skill (Load Before Editing)

- `chatgpt-mcp-service`: User-credentialed Firestore REST rules, isolated OAuth 2.1/PKCE grant store, and the 46 durable write-review workflows.

## Commands

```bash
npm ci --prefix services/chatgpt-mcp
FIREBASE_PROJECT_ID=demo-allplays \
FIREBASE_WEB_API_KEY=demo-key \
CHATGPT_OAUTH_CLIENT_ID=allplays-chatgpt-connector \
npm start --prefix services/chatgpt-mcp
```

Run related root and app tests whenever changing MCP contracts:

```bash
npx vitest run tests/unit/*mcp*.test.js --reporter=verbose
npm --prefix apps/app exec -- vitest run src/pages/McpActionReview.test.tsx --reporter=verbose
```

## Security & Logging Hygiene

- Never log OAuth codes, refresh/access tokens, bearer headers, encryption keys, or private user fields.
- Keep roster discovery manager-scoped and field-whitelisted (no private contacts).
- Validate every write-action input against `writeCatalog.json`, enforce explicit consent (`allplays.review`), and preserve request idempotency.
