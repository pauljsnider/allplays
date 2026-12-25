# ALL CAMPS family planning checks

These scenarios capture the December 24 parent walkthrough and planner regression review. They use fictional records. Run them on an isolated test environment. Record the build, browser, expected result and actual result for each case. Keep screenshots, credentials, calendar subscriptions and account identifiers private.

## Setup

Use two isolated browser profiles for families A and B. Give A two siblings and one manually entered friend. Give B one child. Use a test session open to both siblings and a second overlapping session. Repeat the primary path on a narrow phone viewport and a desktop browser.

## Finding a session

| Check | Action | Expected result |
|---|---|---|
| First visit | Start signed out and look for a July basketball camp for a first grader. | Search is visible on arrival. Each result identifies the provider, eligible ages or grades and session dates. |
| Exact week | Choose a result with multiple weeks, then open the session from chat and from the map. | Both paths lead to the chosen week. Another session at the same provider cannot silently replace it. |
| Save and return | Select a child and week, finish sign-in if prompted, then reload My summer. | The saved record shows the same child, camp and dates exactly once. |
| Crowded week | Select the overlapping session. Back out before saving. | A conflict warning is visible before confirmation. The original plan stays unchanged. |

## Attendance and sharing

1. Save sibling one as confirmed and sibling two as tentative for the same session. Reload and check both statuses. Confirm sibling two, reload and verify sibling one did not change.
2. Change the manually entered friend's attendance twice. Verify neither sibling changes. A typed name alone must not send a suggestion.
3. Connect the two test families. Share one camp with B's child explicitly. Verify B sees only that suggestion and can decline without changing A's plan. Repeat and accept. Verify B owns the accepted plan.
4. Share another session, then cancel a disconnect. Both families must still see the connection. Confirm disconnect. Pending suggestions disappear and previously accepted plans remain with their owners.
5. Create a plan and friend linked only to one test child. Start removing that child. Check the impact summary and cancel. Reload to confirm no changes. Repeat and confirm. Check that unrelated siblings, friends and plans remain.

## Calendar overlay

Import [the synthetic calendar](sample.ics) in a browser set to America/Chicago. Expect two events with the first on July 5, 2027 at 5 pm Central and the second on July 7 at 9 am Central. Use the first-event shortcut and check adjacent dates on mobile. Repeat by dropping the file or pasting its text. Verify the overlay does not create saved plans or appear in the other family's profile.

Clean up the test records after checking persistence. Report results separately for read-only checks and actions that actually changed test data.
