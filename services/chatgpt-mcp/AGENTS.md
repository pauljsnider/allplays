# ChatGPT MCP Service Instructions

These instructions add to the repository-root `AGENTS.md` for work under `services/chatgpt-mcp/`.

## Scope and Boundaries

- Runtime: Node 22 ESM (`services/chatgpt-mcp/src/server.js`), Express 5, MCP SDK, and separate `package-lock.json`.
- Application reads (`get_profile`, `list_schedule`, `get_game_summary`, `get_team_roster`) MUST remain user-credentialed through Firebase user tokens and Firestore REST so `firestore.rules` enforces every read.
- The Cloud Run service identity is restricted strictly to the isolated durable OAuth grant Firestore store (`src/oauthStore.js`). Never use service credentials for application-data reads or writes.
- The 46 canonical write actions in `src/writeCatalog.json` plus `get_action_status` create **app-confirmed review requests**, not direct in-chat business mutations. See `WRITE_WORKFLOWS.md`.
- `src/writeCatalog.json` is intentionally duplicated in `apps/app/` because production builds prohibit importing `services/chatgpt-mcp/` into the app. Keep both copies identical and preserve the production artifact guard.
- Production rejects process-local memory grant storage and `DEV_FALLBACK_BEARER`.

## Commands

```bash
npm ci --prefix services/chatgpt-mcp
npx vitest run tests/unit/chatgpt-mcp-*.test.js --reporter=verbose
npx vitest run tests/unit/app-production-artifact-guard.test.js --reporter=verbose
```

## Key Skill

- `allplays-mcp-tools`: Full MCP read/write-review contract, catalog parity, OAuth grant store boundaries, and verification steps.
