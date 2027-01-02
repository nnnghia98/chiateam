# Full code review: plain-language report

## Purpose

This report explains the requested findings from a read-only review of
chiateam's `main` branch at commit
[`eee969b`](https://github.com/nnnghia98/chiateam/tree/eee969b6defdab827b77918cd7650a028a0dc87e).
It covers the API, payments, commands, chat adapters, database access, Docker
packaging, and automated checks.

**Review snapshot:** linked code locations refer to that commit. Newer commits
on `main` were not assessed and must not be assumed to fix or retain any finding.
Each finding needs confirmation against the version being fixed before changes
are made.

The report contains **7 high-priority (P1)** and **13 medium-priority (P2)**
findings. The original **P1-1 finding is excluded at the requester's direction**
and is not described or assessed here.

Finding IDs are from the original review, so they are not consecutive. These are
review findings, not confirmed fixes. No production behavior was tested.

## Simple reading guide

- **P1 — Important:** can expose the system, lose data, count payments wrongly,
  or break the intended way the system is deployed. Handle these first.
- **P2 — Other problems:** can cause confusing behavior, data errors, failed
  retries, or misleading test and deployment results. Plan fixes after P1.
- **Where:** the main code location associated with the finding. Related code can
  require changes too.
- **What happens:** the scenario that triggers the problem and its impact.
- **Suggested fix:** the recommended direction, not a completed implementation.

## Important problems (P1)

### P1-2 — Two people can erase each other's changes

**Where:** [`runtime/repositories/api-state-repository.js:43`](../../runtime/repositories/api-state-repository.js)

**Simple explanation.** Imagine two people drawing on separate copies of the
same picture. When both show their copies, the second copy replaces the first,
and the first person's drawing disappears.

**What happens.** Two bot actions can read the same old saved state, then each
send its whole copy back. Both may say "Success," but one vote or update
vanishes. Some vote paths also skip the safer per-person update mechanism.

**Suggested fix.** Save only the field or voter that changed, at the API. Check
that the state or poll has not changed unexpectedly before accepting a read-
modify-write operation.

**Tests needed.** Run two unrelated commands together and verify both changes
survive. Run two votes together and verify both voters survive.

### P1-3 — The same bank payment can be counted twice

**Where:** [`api/services/payment-session-service.js:554`](../../api/services/payment-session-service.js)

**Simple explanation.** The bot remembers receipts only during the current
payment session. When that session ends, it throws away that memory. If an old
receipt arrives again, it may accept it as new.

**What happens.** Repeated bank notifications are checked only against the
current session's limited processing history. Retrying an old event after a
session ends, or after the list grows beyond its limit, can credit the same
transfer again.

**Suggested fix.** Keep a durable payment-event ledger independent of payment
sessions. Uniquely identify each event and claim it in the same database
transaction as the payment balance update.

**Tests needed.** Repeat an event after completion, reset, and a long processing
history. Each event must be credited at most once.

### P1-4 — Two players with the same name can share one payment

**Where:** [`api/services/payment-session-service.js:398`](../../api/services/payment-session-service.js)

**Simple explanation.** If two players are both named Alex, refreshing payments
can make both point to the same record. One Alex pays, and both may appear paid.

**What happens.** Session refresh finds old payment data using a player's name.
Two identically named players can therefore acquire the same payment key and
paid amount.

**Suggested fix.** Carry payment data using a stable participant identity, not a
name. Enforce unique payment keys within a session.

**Tests needed.** Refresh two different players with identical names and verify
their codes, paid amounts, and remaining balances remain separate.

### P1-5 — Saving a failed team lineup can destroy the old one

**Where:** [`api/routes/matches.js:338`](../../api/routes/matches.js)

**Simple explanation.** The bot removes the old lineup before adding every new
player. If adding someone fails halfway, the old lineup is already gone and
only part of the new lineup remains.

**What happens.** The match update, old lineup deletion, and each player insert
are separate database operations. An insertion failure or overlapping save can
leave a partial or mixed lineup instead of the old or new complete lineup.

**Suggested fix.** Perform the match update and complete lineup replacement in
one database transaction. Roll back everything on failure, and prevent two saves
for the same match from interleaving.

**Tests needed.** Force an insert failure and confirm the old lineup survives.
Run concurrent saves and verify one complete lineup wins, rather than a mixture.

### P1-6 — A slow answer can undo what you just asked for

**Where:** [`platforms/zalo/adapter.js:337`](../../platforms/zalo/adapter.js)

**Simple explanation.** You ask Zalo to stop notifications, then a slower,
earlier request saying "subscribe" finishes afterward. You are subscribed again
despite your newest instruction.

**What happens.** A natural-language request is interpreted before executing a
command. If a newer command completes while that interpretation is still
running, the older result is executed afterward. This can undo an opt-out or
replace a newer vote.

**Suggested fix.** Give interactions an ordered generation. Before executing an
interpreted command, check that no newer interaction from the same actor and
conversation has superseded it.

**Tests needed.** Delay a subscribe interpretation, process an opt-out, then
release the old interpretation. Verify the user remains opted out. Test delayed
votes in the same way.

### P1-7 — The development shortcut uses a publicly known key

**Where:** [`config/internal-auth.js:8`](../../config/internal-auth.js) and
[`api/index.js:53`](../../api/index.js)

**Simple explanation.** In development mode, anyone who can reach the server
may try a public example password and pretend to be an admin. It is safe only if
the door is restricted to your own computer, but currently it is not.

**What happens.** Startup warns when the internal token is missing or retains a
known example value, but the server still listens on all network interfaces.

**Suggested fix.** Require a private token before listening on a shared network
interface. Only allow explicit development fallback credentials on loopback.

**Tests needed.** Start the real API with missing and example tokens. Check that
it refuses a network-visible listener or binds only to the local computer.

### P1-8 — The bot secretly needs direct database access

**Where:** [`runtime/repositories/api-player-repository.js:1`](../../runtime/repositories/api-player-repository.js)
and [`runtime/repositories/api-match-repository.js:13`](../../runtime/repositories/api-match-repository.js)

**Simple explanation.** The design says the bot should ask the API for
information. Instead, some player and match operations go directly to the
database. A bot deployed separately fails if it has no database password.

**What happens.** Repositories named as API clients import database-backed API
operations and run them inside the bot process. This bypasses the documented
HTTP boundary and can split data across different database connections.

**Suggested fix.** Make these repositories HTTP clients for the authenticated
API. Keep all PostgreSQL access inside the API and require no database
credentials in bot processes.

**Tests needed.** Run default repository wiring with no database URL and a mock
HTTP API. Verify all player and match operations work through HTTP.

## Other problems (P2)

### P2-9 — Three-team matches read the wrong boxes

**Where:** [`core/use-cases/matches/match-command.js:27`](../../core/use-cases/matches/match-command.js)

**Simple explanation.** Players go into three-team boxes, but match saving looks
inside the two-team boxes. It may save nobody, or an older lineup.

**What happens.** Three-team splitting writes `team3A`, `team3B`, and `team3C`;
match saving reads `teamA`, `teamB`, and `team3C`.

**Suggested fix.** Resolve the team mode consistently and load all three fields
that the corresponding mode actually uses.

**Tests needed.** Split into three teams, save, and verify every player and side.
Also verify behavior when both two-team and three-team fields contain stale data.

### P2-10 — An old button can delete the wrong person

**Where:** [`core/use-cases/bench/clearbench-command.js:84`](../../core/use-cases/bench/clearbench-command.js)

**Simple explanation.** A button remembers "person number 2," not "Alice." If
someone removes number 1, Bob becomes number 2. Pressing Alice's old button now
removes Bob.

**What happens.** Selection buttons and rename follow-ups retain array positions.
If membership or order changes before the button is pressed, the same position
can refer to another person.

**Suggested fix.** Attach a stable member ID to each action and follow-up.
Reject an action if its intended ID no longer exists; never fall back to another
member at that position.

**Tests needed.** Remove or reorder members between rendering and pressing, and
between choosing and renaming. Assert the target cannot change.

### P2-11 — Renaming a Zalo player makes them look like a new person

**Where:** [`core/use-cases/bench/editbench-command.js:91`](../../core/use-cases/bench/editbench-command.js)

**Simple explanation.** Changing a Zalo player's displayed name accidentally
changes the identity used by team assignments. The bot may forget existing
assignments and add them to another team.

**What happens.** Renaming a member who has a Zalo identity but no `memberId`
adds a new `memberId`. Identity lookup then prefers that new value, obscuring
the existing Zalo identity.

**Suggested fix.** Change only the display name during renaming. Preserve the
original identity for members that do not have a `memberId`.

**Tests needed.** Sync a Zalo player, assign or create their lineup, rename them,
and verify identity matching and team deduplication still work.

### P2-12 — The bot forgets to check whether payments are finished

**Where:** [`core/use-cases/management/thanhtoan-command.js:27`](../../core/use-cases/management/thanhtoan-command.js)

**Simple explanation.** The QR screen does not load the little note saying "This
payment session is complete." It offers payment buttons again, and only later
discovers the session was finished.

**What happens.** The QR path does not load `completedPaymentMarker`, even though
the completion check reads that field. The production repository filters out
fields that are not requested.

**Suggested fix.** Include `completedPaymentMarker` in the QR state selection so
the completion guard runs before the picker is displayed.

**Tests needed.** Exercise the completion test through the real repository's
field filtering, rather than a stub that returns all state.

### P2-13 — An early payment blocks QR codes later

**Where:** [`api/services/payment-qr-service.js:251`](../../api/services/payment-qr-service.js)

**Simple explanation.** If money arrives before a payment session exists, the
bot saves a small review note. Later, that note confuses the QR code logic into
thinking the session is broken.

**What happens.** The early transfer creates an inactive review-only session.
Both QR paths treat this as an outdated active session and return an error
instead of reaching the supported initialization logic.

**Suggested fix.** Distinguish inactive review-only sessions from active ones.
Initialize eligible review-only sessions while retaining the queued payment for
review and preserving completed-roster protection.

**Tests needed.** Send an early transfer, then request Telegram and Zalo QRs.
Verify initialization succeeds and the early payment remains available.

### P2-14 — A brand-new database has nowhere to save a payment

**Where:** [`api/services/bot-storage-service.js:531`](../../api/services/bot-storage-service.js)

**Simple explanation.** The bot tries to read its storage row before creating it.
If a bank payment arrives first, saving fails.

**What happens.** On a schema-valid but empty `storage` table, the update reads
`null` for current state and tries to access its payment session.

**Suggested fix.** Atomically insert the default singleton storage row if it is
missing, then lock and update that row in the same transaction.

**Tests needed.** Process a transfer against an empty table, including concurrent
first updates, and confirm serialized successful persistence.

### P2-15 — Retrying a QR reply can accidentally register attendance

**Where:** [`platforms/zalo/adapter.js:202`](../../platforms/zalo/adapter.js)

**Simple explanation.** You reply `1` to choose your player number for a QR
code. If the request fails and is retried, the bot forgets you were discussing
payments and interprets `1` as "I'm coming."

**What happens.** The pending QR interaction is consumed before the selected
payment request succeeds. On webhook retry, the same number is routed as a new
attendance vote instead of the original QR selection.

**Suggested fix.** Preserve the resolved command context for webhook retries, or
restore the consumed pending interaction safely when processing fails.

**Tests needed.** Redeliver an identical message after a temporary payment API
failure. Verify it stays a QR operation and never changes attendance.

### P2-16 — A Telegram vote can land in a different poll

**Where:** [`platforms/telegram/jev-intent-router.js:160`](../../platforms/telegram/jev-intent-router.js)

**Simple explanation.** The bot reads poll A, thinks for a moment, then records
the answer in newly created poll B.

**What happens.** The classifier checks the poll during interpretation but
omits its ID from the command context. The subsequent vote command has no
expected poll ID to guard its save.

**Suggested fix.** Carry `expectedActiveVoteId` from the classified poll through
the command context and existing guarded voter-save operation.

**Tests needed.** Replace the poll after classification and between loading and
saving. Reject the late vote rather than targeting a new poll.

### P2-17 — One temporary database error sticks forever

**Where:** [`api/routes/payments.js:72`](../../api/routes/payments.js)

**Simple explanation.** If setting up payment storage fails once, the bot
remembers that failure even after the database recovers. It stops trying until
restarted.

**What happens.** Session and account-table initialization each cache their
Promise, including a rejected Promise. Later calls reuse the failure rather than
retrying.

**Suggested fix.** Remove each cached Promise when it rejects, allowing the
next request to initialize again after recovery.

**Tests needed.** Fail the first setup attempt, recover the mock database, and
verify a second attempt succeeds for both account and session storage.

### P2-18 — Resetting a match throws away unfinished payment records

**Where:** [`api/services/bot-storage-service.js:615`](../../api/services/bot-storage-service.js)

**Simple explanation.** Resetting a match deletes the active payment session and
its receipt history, even though another part of the code expects that session
to survive briefly.

**What happens.** The reset endpoint clears `paymentSession`, unlike the write
helper that preserves it when no fee roster exists. An unfinished, unarchived
session and its deduplication history are lost.

**Suggested fix.** Preserve the active session, or explicitly complete and
archive it before clearing it. Do not silently erase pending reconciliation.

**Tests needed.** Reset with an unfinished payment session and verify session
history survives. Cover both completed and uncompleted sessions.

### P2-19 — The Docker package forgets important files

**Where:** [`Dockerfile:15`](../../Dockerfile)

**Simple explanation.** The container includes commands that point to startup
scripts, but those scripts were not copied into the package. Some documented
start commands therefore fail.

**What happens.** Supported Yarn entry points invoke `scripts/run-with-log.js`,
but the Docker build does not copy `scripts/` into the final image. The scripts
also expect a writable log location, but the image runs as a non-root user.

**Suggested fix.** Copy the required runtime scripts into the final image and
prepare an appropriately owned writable log directory.

**Tests needed.** As the configured image user, run the documented `yarn api`,
`yarn bot`, `yarn zalo`, and `yarn zalo-webhook` commands and verify each starts
past the launcher.

### P2-20 — The database-delete command pretends to work

**Where:** [`api/db/drop-database.js:1`](../../api/db/drop-database.js)

**Simple explanation.** It still looks for an old database file even though the
project uses PostgreSQL. It says there is nothing to delete without contacting
the real database.

**What happens.** The script uses a filesystem path not provided by the current
PostgreSQL configuration, reports that no file exists, and exits successfully
without a database operation.

**Suggested fix.** Remove the obsolete command and its documentation, or replace
it with an explicitly confirmed, development-only PostgreSQL reset. Never imply
that a database was deleted without verifying the intended operation.

**Tests needed.** Confirm the command cannot report successful deletion when no
PostgreSQL operation occurred.

### P2-21 — The automatic tests skip important database checks

**Where:** [`.github/workflows/ci.yml:29`](../../.github/workflows/ci.yml)

**Simple explanation.** The tests' settings lack the special database engine
needed for those checks, so they quietly skip them. A green test result can
therefore look better than it really is.

**What happens.** The PostgreSQL integration suites are optional and require an
additional environment setting. Ordinary CI runs do not provide that engine or
require the suites to execute.

**Suggested fix.** Add a reproducible database-test dependency and CI setup.
Require the integration suites to run, and fail if an expected suite is skipped
without an explicit, documented exception.

**Tests needed.** Have CI record the executed integration suites and assert that
their required skip guards were not triggered.

## Recommended order

1. **Security and deployment boundary:** P1-7 and P1-8.
2. **Data integrity:** P1-2, P1-5, and P2-14.
3. **Money correctness:** P1-3, P1-4, P2-12, P2-13, P2-17, and P2-18.
4. **Correct user intent and lineups:** P1-6, P2-9, P2-10, P2-11, P2-15, and
   P2-16.
5. **Delivery and verification:** P2-19, P2-20, and P2-21.

Keep the original review's regression tests with their corresponding fixes. In
particular, the concurrency and payment groups need database-level atomicity
checks, not only isolated command tests.

## Triage status and deferred items

### Fixed (13)

- **Batch 1 — Data integrity & payment safety (`main`):** `P1-2`, `P1-3`,
  `P1-4`, `P1-5`, `P2-12`, `P2-13`, `P2-17`, `P2-18`.
- **Batch 2 — Lineups, bench safety, Zalo QR retries & cleanup
  (`docs/code-review-report`):** `P2-9`, `P2-10`, `P2-11`, `P2-15`, `P2-20`.

### Follow-up corrections

A review of the 13 fixes found four that needed more work. These corrections are
included:

- **`P1-4`:** a registered player keeps their payment after being removed and
  re-added under a new bench entry.
- **`P2-13`:** Telegram `/thanhtoan qr` also works after an early payment.
- **`P1-2`:** `/reset confirm` and `/clearpoll` save first and close the poll
  only after the save succeeds.
- **`P2-9`:** splitting into two or three teams clears the other split, so match
  saving cannot use old teams.

### Not fixed now / deferred (7)

These items are real in code but do not affect chiateam's current single-host
setup with Jev turned off, so they are intentionally deferred:

| ID    | Why it does not need a fix now                                                                                                                         | Revisit when                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| P1-6  | Jev natural-language routing is disabled by default (`ZALO_JEV_ENABLED=false` in `config/jev-toggle.js`), so this race is dormant.                     | Re-enabling Jev on Zalo.                                           |
| P1-7  | Production already enforces a real private `INTERNAL_API_AUTH_TOKEN`; the loose bind only applies to local development fallback credentials.           | Running a development API instance on an untrusted shared network. |
| P1-8  | The API and bot currently run on the same host with shared environment access, so direct DB imports do not break deployment.                           | Splitting the bot process onto a separate host without DB access.  |
| P2-14 | Existing databases already contain the singleton `storage` row; the crash only happens if a bank webhook hits a brand-new empty table before bot init. | Provisioning fresh databases with live webhooks pre-connected.     |
| P2-16 | Jev natural-language routing is disabled by default (`TELEGRAM_JEV_ENABLED=false` in `config/jev-toggle.js`), so this poll-swap race is dormant.       | Re-enabling Jev on Telegram.                                       |
| P2-19 | Production runs directly with Node and systemd rather than the Docker image, so the missing `scripts/` copy and log permissions are unused.            | Switching deployment to the Docker image.                          |
| P2-21 | Optional CI hygiene: the main unit test suite already runs on every change; Postgres/PGlite integration gating is not blocking current operations.     | Adding a reproducible Postgres/PGlite runner to GitHub Actions CI. |

## Review validation and limitations

- Findings were reviewed by subsystem and mostly reproduced with isolated,
  in-memory harnesses or focused tests.
- All 353 tracked JavaScript modules passed syntax checking during the review.
- Import targets, documentation links, and `git diff --check` passed.
- The full `yarn test` command was attempted in the reviewed checkout. Several
  test files could not load because dependencies were not installed; the suite
  was not clean. A full pass count is therefore unavailable.
- `yarn lint` and `yarn format:check` could not run because the installed
  `eslint` and `prettier` tools were unavailable.
- No live database, deployment, or external service was exercised. Runtime,
  migration, and container conclusions require validation in those environments.
- No source implementation is changed by this report.
