# Parent marketing preferences

Personalized season reviews have a separate delivery path from team email, invitations,
account recovery and schedule alerts. Never send review drafts directly or through
the team composer. One player draft may need a different footer for each parent.

Use the Admin SDK only. Keep contact data, consent records and rendered mail out of
source control. A roster entry alone is not permission to send a promotion.
An unsubscribe applies to that address across players and seasons. Do not infer
resubscription from activation, an import or a change to a team notification flag.

## Delivery

Run with Node 22, the Functions dependencies and authorized Application Default
Credentials. Feed one private JSON object on stdin to `node scripts/queue-parent-review.cjs`.
The default is read-only. Use the exact same input with `--queue` only after send approval,
deployment of the page and function, and a controlled inbox check of footer and headers.

Supply `campaign` (stable across retries), `teamId`, `playerId`, `email`, `subject`, `html`
(full document), `text`, `postalAddress` and `consentReference`. The operator verifies
the consent evidence, postal address and match between the reviewed draft and the
player before use. Skip disabled contacts. Do not enable them as part of sending.
Check delivery in the private mail queue. A queued result only confirms reservation.
On uncertain outcomes retry the same input. Never change a campaign ID to force a retry.

## Storage and scope

The server-private `parentMarketingPreferences` record groups team/player relationships
by normalized address. Each review gets its own random token. The private token lookup
uses its digest. The mail extension receives one job per campaign, player, team and
address. The receipt outlives mail cleanup. Keep these collections server-only.
On confirmation the server mirrors the opt-out to matching `pendingParentContacts`
and checks the address preference for future reviews, even after activation.
Other parents, player profiles and operational notification settings stay unchanged.
Previously queued mail cannot be recalled. New marketing senders must use this check.
