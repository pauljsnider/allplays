# ALL PLAYS Security Anti-Patterns Checklist

Synthesized from recurring ALL PLAYS Security Scout issues (`#4524`–`#5409`). Check every item below when adding or modifying rules, callables, or read/write paths.

## 1. Exact Pair & Scoped Authorization

- **Exact `(teamId, playerId)` pair checks (`#5404`–`#5409`):** When a resource (assignment packet, family packet, player media, registration) belongs to a specific player on a specific team, verify authorization for *both* the team and that exact player — never accept team membership alone or an unrelated player link.
- **No legacy `parentIds` fallback on sensitive paths (`#4595`):** Do not reintroduce loose `parentIds` Storage/Firestore fallbacks that bypass current parent-link authorization.
- **Revalidate issuer authority at redemption time (`#5054`):** Never trust a previously issued invite or grant without verifying the issuer still holds authority (or the grant remains valid) at redemption.

## 2. Verified-Email Ownership

- **Email-derived authorization requires verified email (`#4584`, `#4645`, `#4667`, `#4777`):** Whenever access is granted by matching `request.auth.token.email` (team admin emails, officiating access, registration readback), require `request.auth.token.email_verified == true`.
- **Block same-size `adminEmail` substitution (`#4781`):** Ordinary team admins must not swap out another admin's email in an array even when array size stays unchanged; enforce owner/admin mutation rules explicitly.

## 3. Immutable Ownership & Financial Integrity

- **Immutable recipient ownership (`#4795`):** Team-fee recipient ownership fields must be immutable after creation.
- **Never trust client-written payment references (`#4733`):** Refunds and Stripe actions must read server-authoritative payment records — never allow a team admin to redirect a Stripe refund by mutating a client-writable reference field.

## 4. Role & Channel Isolation

- **Direct message vs. group chat isolation (`#4629`, `#4669`):** Group conversation rules must never allow bypassing direct-message authorization; accepted-friend chat attachments must remain private from nonparticipant team admins.
- **Delegated role boundaries (`#4524`, `#4561`, `#4641`):**
  - Delegated scorekeepers must not hide or archive games via lifecycle updates.
  - Game clip Storage uploads must require videographer authorization.
  - Drill diagram Storage uploads must be restricted to team managers.
- **Completed game locks (`#4558`):** Block client writes to live game chat and reactions once a game is completed.

## 5. Untrusted Input, XSS & Abuse Throttling

- **Reject untrusted external URLs (`#4582`, `#4738`):** Validate schemes (`https:` only where required; never `javascript:` or `data:`) in social feed navigation targets and cross-team community drills.
- **Encode dynamic IDs and names in legacy HTML (`#4999`):** Always escape document IDs, team names, and roster names in legacy DOM templates to prevent stored XSS.
- **No throttle bypass or shared global bucket (`#4601`, `#4633`, `#4716`):**
  - Family-share fallback callables must enforce the same throttling as primary entrypoints.
  - App-created registration forms must not collapse into a single shared parent throttle key.
  - Bound roster parent-invite email fan-out per batch.
