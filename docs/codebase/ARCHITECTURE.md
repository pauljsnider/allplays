# Architecture

## 1) Architectural Style

- Primary style: a transitional multi-surface, client-first Firebase
  architecture with a layered React app and compatibility adapters to a legacy
  static application.
- Why: root pages directly use shared browser modules and Firebase, while the
  newer React app composes routes over service modules that frequently adapt
  the same legacy data layer. Server-side integrations live in Firebase
  Functions; a separate MCP service exposes a read-only user-scoped view.
- Primary constraints:
  - One feature may have legacy, React web, iOS, and Android consumers.
  - Firestore/Storage rules are the common authorization boundary.
  - Static hosting must preserve root legacy paths and a relocatable `/app/`
    bundle.
  - PR and production artifacts cross explicit untrusted/trusted CI boundaries.

## 2) System Flow

```text
browser/native route
  -> page or React route
  -> shared helper/service or legacy adapter
  -> Firebase SDK / callable Function / approved external API
  -> Firestore or Storage rules and server-side validation
  -> snapshot/result
  -> UI state, telemetry, and user-safe error
```

1. A root HTML page imports legacy modules, or `apps/app/src/main.tsx` starts the
   React app and `App.tsx` selects a route.
2. The route delegates reusable work to `js/` or `apps/app/src/lib`; React
   services may call a typed legacy adapter instead of duplicating a contract.
3. Client data calls use Firebase user credentials. Rules evaluate global
   admin, owner/admin, parent, privacy, verification, and entitlement policy.
4. Privileged integrations such as email, payments, registration sync, and
   calendar access run through `functions/index.js`.
5. Live data returns through promises or Firestore snapshot listeners and is
   normalized for UI state.
6. The app reports redacted logs/telemetry and renders loading, error, empty, or
   success states.

Athlete season options and server saves share exact parent-link and source-read
checks; retained snapshots belong to the opened profile, not the team. Keep
the direct editor writers until both new callables, the projection update,
and the matching rules artifact are verified in the same deployment.

React auth bootstrap is bounded. Parent Tools uses a separate, in-memory link
check status to distinguish late enrichment from confirmed absence; the timeout
offers recovery without unlocking a panel or blocking the signed-in shell.
Only server-confirmed profile and membership reads can establish that there
are no links. Cached positive results still follow the existing link path.

React invite verification emails only carry a stored invite when its code and
type are still bound to the same account at dispatch. The continuation survives
sign-in in a fresh browser, but the server still authorizes redemption.

Public team discovery uses one lookahead row per datastore query. Its cursors
resume after the last consumed raw row, not the lookahead. An empty page with a
cursor still has unchecked candidates, so listings keep pagination available
until the cursor is null.

The public live overlay treats displayed times of six hours or more as
unavailable without changing clock anchors or shared clock calculations.
The ceiling only affects the live scoreboard, not completed games, demo, or replay.
The live overlay reconciles complete game-document clock snapshots against the
event clock by timestamp within the current reset, preferring events on ties.
Replay uses the recorded timeline instead. For manual score updates, the overlay
derives the display side from the raw before/after scores before orienting the
scoreboard totals; the side is not persisted or used for player attribution.
Both Classic basketball viewers derive stat-card badges from the current venue
and ownership at render time, independently of stored score order and replay action IDs.
The legacy baseball and softball tracker keeps controls and nested inning scores
in venue order. Only its persisted top-level scores are team-first; Finish
passes a venue-ordered copy of the just-completed game to immediate bracket
advancement without changing stored scores or other bracket inputs.

The live overlay displays completed legacy baseball and softball totals from
the latest raw game snapshot in the current reset epoch. The display override
never feeds event reconstruction or replay.

Legacy Live Finish has an opt-in transaction guard in `live-aggregate-persistence.js`.
Pass the initiating game path, UID, reset epoch and result with its original
orientation and summary metadata; a matching result is reconciliation, not a
new commit or proof of write permission. Existing callers do not opt in yet.

Basketball can opt in separately with `liveEventContext`: pass one frozen v1
event without `createdAt` and bind it to the initiating scorer, active game
session and epoch. An exact match acknowledges the immutable row without a
write; this helper is not wired into the tracker yet.

The default-off Final correction callables support direct team games. Count edits update
only exact leaves selected by the current draft, in the same transaction as any
requested score correction. A count-only save does not update the linked game. If a save
result is uncertain, begin again to read committed values instead of replaying the save.

The React game hub saves score corrections separately from optional live posts.
It shares the final and stale checks in `liveScoreEligibility.ts` with the web
and native publisher, which still checks fresh game data before writing history;
a confirmed closure is not a native offline queue candidate.

Firebase Auth, Firestore, and scheduled Functions provide event-driven
background work for notifications, email, cleanup, and synchronization. No
independent application message queue or worker service was found.

Athlete projection saves check privacy and account deletion barriers even on a
replayed mutation. Account cleanup binds each athlete page to the current
request; profile deletion retires receipts before its privacy operation and
matches exact Firestore creation timestamps, not application dates.

Both fee managers bind each cash payment draft to its displayed due and paid
totals and latest audit ID. The shared Firestore transaction checks that
snapshot on every attempt; reconciliation only reads server-confirmed balances.

The private fee billing rules allow managers to replace only the `latest`
offline summary with the current action, authenticated actor and commit time;
legacy same-type writes remain compatible. Verify that the exact ruleset is
active before releasing any client writer that relies on replacement.

The MCP flow is intentionally narrower:

```text
ChatGPT OAuth bearer
  -> services/chatgpt-mcp identity resolver
  -> Firebase user token
  -> Firestore REST as that user
  -> rules-authorized, field-whitelisted response
```

The Cloud Run identity may access only the isolated durable OAuth grant store;
it must not become an application-data bypass.

## 3) Layer and Module Responsibilities

| Layer or module | Owns | Must not own | Evidence |
| --- | --- | --- | --- |
| Root HTML | Legacy page composition and DOM | Repeated shared persistence logic | `dashboard.html`, `edit-schedule.html` |
| `js/` | Legacy domain/UI helpers and Firebase client access | Server secrets or admin bypasses | `js/db.js`, `js/auth.js` |
| React pages/components | Route and view composition | Duplicated platform business logic | `apps/app/src/pages/`, `components/` |
| React `lib` services | Typed domain/data/platform behavior | Unreviewed privileged access | `apps/app/src/lib/` |
| React legacy adapters | Compatibility translation | A second independent source of business truth | `apps/app/src/lib/adapters/` |
| Firebase rules | Authorization and write validation | Presentation policy | `firestore.rules`, `storage.rules` |
| Firebase Functions | Privileged triggers, email, payments, external services | Browser-only UI state | `functions/index.js` |
| MCP service | User-scoped read tools, app-confirmed write-review requests, and OAuth grants | Service-credentialed app reads or direct in-chat mutations | `services/chatgpt-mcp/src/`, `WRITE_WORKFLOWS.md` |
| Staging scripts | Reproducible static/deploy artifacts | Production credential acquisition | `scripts/stage-pages-bundle.mjs` |
| Trusted deploy jobs | Artifact verification, OIDC, exact-target deploy | Execution of untrusted PR code | Trusted workflow files |

The disabled Final score correction service checks local eligibility separately from linked score authority. It resolves reciprocal direct game records from stored links and commits score fields and existing aliases together without running a separate mirror sync. Drafts expose only eligible local counts, and revisions bind the score mode, team and game versions, and complete local catalog and aggregate snapshots (including explicit team totals absence); none of the stat targets can be saved yet.

Only the Classic Match Report opts into exact Final score evidence on the public game callable. The page verifies live actions independently of its report and editor snapshots; a finish retires those actions without replacing the report or its drafts.

The Classic Standard tracker keeps its draft in a page-local visit bound to the signed-in UID and parsed game route. Repeat profile deliveries recheck access without replacing the draft; a retired visit cannot start a new write or resume a transaction callback, though an already dispatched commit may settle.

The legacy basketball Match Report derives quarter scores from the existing authorized event snapshot; it does not store separate period totals. It omits the table when the snapshot is not current, a required scoring configuration may have changed since the recorded plays, or the quarters cannot independently reconcile with both final scores.

Classic Final team totals have two read contracts: `getTeamStatsForGameSnapshot` returns the SDK snapshot unchanged, while existing web and app reports keep using `getTeamStatsForGame` for a stats map. Consumers that need confirmed absence must require both metadata flags to be explicitly false; the reader does not decide freshness.

In website Classic Finals, an assigned tracker is selected by the returned Firestore document ID. Display can use that row even when it disagrees with the older selector, which still governs opponent labels; the correction editors and assigned period totals also require fresh, compatible catalog evidence.

Only the website Classic Final editors require a separate manager grant for the current report: fresh direct team/profile evidence or a game-scoped delegated response, plus a fresh canonical Final. The broader Match Report read and summary, replay, and upload access do not use that editor gate.

The Classic volleyball reader binds one immutable app scope to an already-booted Firebase owner. Its bounded evidence requires matching confirmed watches and independent server reads; it is not an atomic snapshot or proof of when a play began, and scope loss permanently retires the handle. Standard can consume it only in the flag-on synthetic preview, which never enables stats writes; only confirmed pages with a validated rally can establish a live situation. Reset games and confirmed complete pages without rallies show no score, set, serve, clock, or plays.

The unused native fees bridge observes the live Capacitor transport rather than cached plugin proxies. If exact transport identity is lost, new bindings wait for restoration and old listener cleanup; this adapter does not interpret events or decide checkout policy.

Legacy team creation publishes a per-owner, same-origin browser revision after the team write. The app fences Home and My Teams cache requests with that revision; the marker contains no team data and does not grant access.

The read-only `listParentPracticeSessions` callable checks the original parent profile before session reads and again after projection. An indexed legacy link also needs exact active team and roster evidence read together with its live profile in a read-only snapshot; the final check must prove the same child, even if the link was normalized in the meantime. Its mixed-date pager has phase-specific cursors (an empty page can still advance); exact event lookups use the same parent-safe projection without a date cutoff.

Household revocation only subtracts existing grants for the delegated team: it retains exact indexed keys for surviving canonical or legacy links and leaves other teams' stored grants alone. It cannot recover a key missing before revocation.

Indexed legacy proof applies the same contact decision before reading and before returning:

| Evidence | Source and precedence | Practice proof |
| --- | --- | --- |
| Profile and indexes | Classic `js/auth.js`, React `parentAccessScope.ts`, and the roster and household removal writers | Preserve the canonical and absent-field paths. An explicit legacy `childId` needs current team and exact player indexes and active team/player records. An own `playerId` takes precedence, even if malformed. The callable does not restore indexes a writer removed. |
| Public scalar IDs | Classic `js/db.js` and React `parentAccessScope.ts` use `parentUserId` and `guardianUserId` | Exact UID only, on the public player record; either may confirm, subject to revocation in either roster source. |
| Nested positive IDs | React `parentAccessScope.ts` reads `userId → uid → parentUserId → accountUserId` | Keep exact matching and that allowlist. Status must be absent, exactly `active`, or exactly `accepted`. Every supplied identity must agree; nested `authUid`, `memberUserId` and `guardianUserId` can contradict, but cannot grant. |
| Nested revocation subject | Classic `roster-profile-fields.js` and `parent-link-removal-core.cjs` prioritize `userId → uid → authUid → accountUserId → memberUserId`. React `parentHouseholdService.ts` and `account-deletion-core.cjs` also recognize `parentUserId` and `guardianUserId`. | Trim the selected roster ID, then fall back to the trimmed `parentUserId → guardianUserId` selection if no roster subject is present. A shadowed identity cannot revoke a different account. |
| Nested revocation markers | `household-access-core.cjs` normalizes removal/revocation statuses | Trim and lowercase string status only for denial (`removed` or `revoked`); also honor `revoked: true` or a non-null `removedAt`/`revokedAt`. A matching revocation in either `parents` array beats positive evidence for that player. Display-only contact containers and email/phone are not practice proof. |


Its dormant list mode accepts `{ teamId, order: "stored-v1", limit: 1 }` with optional existing ISO bounds. It delivers stored-date descending and ID-descending order for eligible rows (strings, Timestamps, then numbers). The response remains `{teamId, items, limit, nextCursor}`. Omit the cursor initially; then echo `order`, team and bounds with the opaque cursor verbatim, even after empty pages. Limits can change (1–150, default 100); only explicit null completes the chain. Append in delivery order without sorting, deduping or downgrading. Reject duplicate IDs, repeated cursors or incomplete chains; restart from page one on an invalidated position (pages are not a multi-request snapshot).
The default list and its cursors remain unchanged. Exact reads use `{ teamId, eventId, limit: 1 }` without `order` and can legitimately select a different row. Before adopting this mode in either schedule, require the deployed continuation and exact-read receipt in [#6666](https://github.com/pauljsnider/allplays/issues/6666), including a pair of strings sharing the first 1,500 indexed bytes.

The dormant checked practice attendance reader uses the original SDK or native credential on the same Firestore REST path. Each unbounded query is paired with a count at its exact read time (not a multi-document snapshot); only the original immutable editor model holds the private typed baseline. The dormant writer uses one exact-path masked REST commit with an update-time precondition; game links and roster membership are checked separately and are not atomic with that commit. Both in-memory exclusion keys survive caller retirement until authorized readback can resolve the attempt; reload or restart is not evidence that the write stopped.


The dormant Classic tracking-attempt callable rechecks current management authority
and binds a confirmation to one bounded snapshot. Discard atomically writes the
fixture, public reset marker and private receipt; fresh verification and delayed
notification handling use exact Firestore versions, not a client-set reset ID alone.

## 4) Reused Patterns

The dormant React Standard reader in `standardScoringRoster.ts` checks one server game and its delegated context on the published default SDK session. Both manager bits require a fresh team check; other scorekeepers need the scoped roster callable, never a directory fallback. Consumers must recheck `assertCurrent()` before publishing results.

Classic and React schedules share `js/schedule-map.js` for Google Maps eligibility and URL construction. Forecast still requires the original venue or address test. Maps preserves those destinations; for other labels, a possessive stays plain unless followed by a field number marked with `#`. Neither decision restricts what can be saved.

The dormant Schedule read lifetime is local to one attempt: retire it at invalidation and pass the same guard through the Schedule slot and calendar importer. Provider cleanup belongs to the retiring attempt and must not hold up the next one.

Dormant practice readers return physical IDs and separate a complete display list from an exact owned completion query. On the SDK, a same-query server count checks snapshot cardinality without a global write barrier; it cannot substitute for row evidence or imply grant, publication, or write authority.

The React Game hub scopes detail rows to the signed-in user, route game, and explicit shared backing game. During a primary read, only fields confirmed after it began may overlay returned rows; the response still owns membership, permissions, and unrelated data.

Bracket slots are venue-based: resolve completed away games from team-first scores only when explicitly marked as such. Edit Schedule previews without saving; React and installed clients display the persisted slot labels.

The internal practice reader drains Timestamp, text, then numeric dates, and an empty page with a cursor still advances. The text phase scans team document IDs rather than the date index, so long legacy strings are not lost; legacy pages hold one read-only snapshot, not a snapshot across requests.

The dormant linked-Final schedule API in `js/db.js` pins both canonical game records in a server transaction. Its session-bound baseline is single-use for a write attempt; an unconfirmed attempt requires a fresh open, not a fallback or replay.
The app single-game picker scopes its verified tracker inventory to the active account, effective staff team, and current lookup attempt. The bounded ID-ordered read requires fresh staff proof; its SDK count detects a shifted window but is not transactional. Tournament and Edit keep the ordinary picker read, and assigned scorekeeping keeps its unbounded read.

The dormant tracker launch verifier in `js/tracker-launch.js` requires both an exact-game manager grant and two matching server reads of the raw game/config setup, with bounded history checks. Web and app bind it to their existing SDK; a choice must be rechecked before dispatch or arrival because these reads are not one transaction.
The disabled Standard baseball preview is a separate read-only observer. It reconciles exact game and config reads with bounded live-event and reset watches and server counts, and displays only the newest complete situation that agrees with the saved half. Neither a confirmed epoch nor an unconfirmed preview changes stat or Undo behavior or grants live publication.

The raw web module and React bundle can use different Firebase SDK copies. The optional Firestore write transport stays pinned to the SDK and live app that shared the database; callers must reacquire it before dispatch, and Firestore rules still decide authorization.

| Pattern | Where found | Why it exists |
| --- | --- | --- |
| Firebase singleton/config resolver | `js/firebase.js`, `js/firebase-runtime-config.js` | Share initialized SDK state across many static pages and hosts |
| Service layer | `apps/app/src/lib/*Service.ts` | Keep route components focused and make domain behavior testable |
| Compatibility adapter | `apps/app/src/lib/adapters/legacy*.ts` | Reuse legacy data contracts while the React surface evolves |
| Route-level lazy loading | `apps/app/src/App.tsx` | Reduce initial app bundle and startup cost |
| Error normalization | `apps/app/src/lib/appErrors.ts` | Present stable network/permission/validation failure types |
| Sanitized structured logging | `apps/app/src/lib/logger.ts` | Preserve diagnostic context without tokens or PII |
| Stable aggregate CI job | `mobile-build.yml`, `preview-smoke.yml` | Give branch protection one context despite path-filtered subjobs |
| Build-then-trust handoff | preview and production workflow pairs | Keep PR code credential-free and bind deployment to verified input |
| Exact-head controller handoff | `docs/landing-process.md`, `AGENTS.md` | Prevent concurrent producer/remediator/merger writes |

Private web team-detail recovery verifies the current Firebase session and exact team, then reads every roster page before building the model. Recovery reads and hydrated contacts bypass the shared team-detail caches.

The React Standard tracker shows a server aggregate of the game’s typed `stat` event documents. The score-matched local session still owns undo history; the aggregate never restores undo or reconstructs events from score or tally totals. The Standard tracker’s visit log is separate in-memory state: player notes never enter the stat session, approved game drafts or backend, and a load or navigation retires the visit.
The Classic lineup reader (`standardLineup.ts`) interprets the supplied server-current snapshot; it is not a Firebase source or an authorization boundary. Each read stands alone. The saved lineup supplies On/Bench. Playing time is unknown unless the current attempt history is complete, internally coherent, and ends at the saved partition. A matching tail cannot prove that an invisible legacy write occurred. A coherent history without a recorded Start reports only the recorded suffix.

Legacy Standard, Standard Basketball and multi-sport Live treat finish summaries as partial updates. Omit the field unless the scorer authorizes the draft (an empty string is an explicit clear); never prefill from persisted report text or reuse consumed intent on retry.

Game Day candidate inventory uses a read-only snapshot and returns only ordinary team-local games supported by both the delegated resolver and the scoped Firestore read policy. Inventory is not authority for subsequent actions; check the specific game separately. The Classic page and scoped manager reader keep their date-ordered inventories and check only a missing, explicitly linked ordinary game; Firestore omits documents without the ordered field. A recovered mirror requires fresh results from both shared-game perspectives before it can participate in selection.

`getGameDayEntryContext` returns the bounded delegated team projection from a fresh read-only snapshot. Its workspace grants are per-role and independent of schedule visibility: unscoped requests report team-wide authority, while an eligible ordinary game may add confirmed scoring or streaming from the caller's base RSVP. It does not replace general team context or candidate inventory.

App Edit team loads the full description from the managed team document, not a capped public projection. The editor omits unchanged description and visibility fields from web and native updates so concurrent edits survive.

In the React/Capacitor chat, Team Email uses the current chat audience only as
a contextual default. The first email audience edit or draft restore creates a
team-scoped override shared by the email picker, preview, draft save and send;
it never changes the active conversation or chat composer recipients.
Staff only opening shares one view-scoped attempt across shortcuts, the picker,
automatic repair and Retry. Only the current attempt can hand off the composer
draft or make the canonical thread ready for history and sends.

Basketball Live stores explicit Match Report publication separately from the email recap. Replaying a queued finish without a strict publication marker and a string summary omits the summary field from the final write, even for legacy queues.

The inactive scorer-bound Finish store checkpoints an exact local copy before detaching producer-owned drafts, and checkpoints cleanup before retiring it. These local records do not authorize a server write or fence older tabs; do not activate the store without the compatibility and authoritative checks in #6104.

React/Capacitor game wrap-up includes summary and practice focus in its completion patch only when this run successfully generates both. The optional email recap uses only the generated summary from that successful save, not the open screen’s snapshot.

My Teams may render streamed cards or the previous list while loading, but Fees and Add player only auto-open after the current load completes fresh discovery and enrichment with no incomplete source.

My Teams computes card totals separately from family summaries: only complete current roster and schedule reads can publish numbers, and those numbers are scoped to the current viewer and chooser load.

Tournament backdate confirmation belongs to the current staff dialog, team, and account. Recheck the affected rows at confirmation, and let retired writes finish without refreshing or changing the active dialog.

Athlete profile privacy holds pair a server-only operation with a hold bit on the
profile; acquire and release them atomically. Primary Storage policy-dependent
writes can read only the verification policy and profile, so they rely on the
profile bit; direct profile edits resume only after the server binds the snapshot.
The dormant transition coordinator uses exact Firestore snapshot metadata for
intent and commits a receipt atomically with the profile change. Read-only replay
requires an exact predecessor/successor witness from the profile update event,
not an audit timestamp or a later profile read.

The checked athlete-season editor contract can verify a fresh public game
inventory for an exact linked, readable player without canonical team access.
The inventory is transient, not proof of stat values or historical scope;
unclassified saved rows stay exact and neither editor adopts this path until
the same-ID compatibility and deployed-rules receipts pass.

The verified parent practice callable has a separate opt-in Classic projection: its stored-order cursor is tied to the last consumed document version, and its date text and Timestamp tuples are decoded by the client, not normalized by Functions. Keep the unmarked callable and direct readers unchanged; deploy and verify the producer before activating a Classic consumer.

## 5) Deployment and Trust Flow

```text
PR source
  -> fast tests and path classification
  -> credential-free build/staged artifact
  -> trusted default-branch verifier
  -> current PR head + artifact validation
  -> sanitized handoff
  -> OIDC
  -> fixed PR preview channel

master commit
  -> tests/regression guards
  -> credential-free exact-commit production artifact
  -> protected deploy job validates handoff
  -> OIDC
  -> rules/indexes first when changed
  -> hosting/functions
  -> post-deploy and scheduled smoke
```

Never collapse the preview pair into one privileged PR-code workflow. Do not
move OIDC earlier than validation or execute files from a downloaded artifact
inside the credentialed job.

## 6) Known Architectural Risks

- Legacy and React surfaces share concepts but not one fully extracted domain
  layer. Contract changes can silently update only one consumer.
- `js/db.js`, `functions/index.js`, `scheduleService.ts`, and
  `firestore.rules` are very large, high-churn files with broad blast radius.
- Rules, runtime config, staging scripts, and deploy workflows form one security
  system; changing any one without its consumers can cause either outages or
  privilege regressions.
- Landing ownership is external controller state. It intentionally does not
  alter CI triggers, so correctness depends on PaulBot honoring the claim and
  binding every decision to the frozen exact SHA.

## 7) Evidence

- `apps/app/src/main.tsx`
- `apps/app/src/App.tsx`
- `apps/app/src/lib/adapters/`
- `js/firebase.js`
- `js/firebase-runtime-config.js`
- `functions/index.js`
- `services/chatgpt-mcp/src/server.js`
- `firestore.rules`
- `scripts/stage-pages-bundle.mjs`
- `.github/workflows/deploy-preview.yml`
- `.github/workflows/deploy-preview-trusted.yml`
- `.github/workflows/deploy-prod.yml`

### Classic Watch feed evidence

The optional Watch sidecar is separate from Plays and report freshness. A consumer owns retained actual document IDs, their accepted versions and ordered-query eligibility; it must retire this state on scope loss and may set `readOnlyEvidence` only for an isolated SDK client that cannot have local writes. A complete ordered scan proves nothing about documents excluded by `orderBy(createdAt)`. No product page opts in yet.
