# Telegram match QR and incoming payment webhook

The HTTP API generates match-fee QR codes for Telegram and Zalo. An incoming
webhook delivers transfer notifications for payment matching.

All examples use placeholders. Never put real bot tokens, webhook secrets,
bank details or private server addresses in this file, source code, screenshots
or shared shortcuts.

## Overview

The flow connects four pieces:

1. A Telegram player opens the QR button from the venue hub, `/chiatien` or
   `/thanhtoan`.
2. The bot lists only the current two-team roster. The player picks their own
   name.
3. The API resolves the receiving bank account, creates a payment session if
   needed, and renders a local 512x512 PNG VietQR.
4. After the player transfers money, an iOS Shortcut forwards the bank
   notification to the API. The API matches the transfer, posts the payment
   and checklist updates back to Telegram, and sends the linked Zalo player a
   direct confirmation.

The QR image is generated on the API host with the `qrcode` package. Telegram
receives a PNG buffer directly. Zalo photos use a private storage bucket and a
short-lived signed URL (default 5 minutes), never a persistent public QR URL.
Objects under the same player prefix are pruned only after a replacement is
signed and only once they are past their signed-URL lifetime plus an upload and
clock-skew grace period. A valid QR is never deleted before its replacement
succeeds. If private storage or signing is unavailable, the Zalo reply falls
back to text payment details instead of publishing a public image.

## End-to-end flow

```text
/chiateam + /tiensan
        |
        v
player taps "📲 Lấy QR đóng tiền"
        |
        v
identity picker (current two-team roster, paginated)
        |
        v
API validates roster, session and bank account
        |
        v
local 512x512 PNG VietQR -> Telegram photo
        |
        v
player transfers with the shown "Nội dung CK"
        |
        v
iOS Shortcut -> POST /webhooks/payments/incoming
        |
        v
API parses, deduplicates and matches the player
        |
        +--> matched: update paid amount, post payment notice and checklist
        |
        +--> review: store transfer for admin review
```

### QR eligibility

The QR flow requires all of these:

- a two-team split from `/chiateam` (`teamA` and `teamB`) with `tiensan > 0`,
  or an active payment session retained after `/reset` cleared next-match state;
- no non-empty three-team state (`team3A`, `team3B` or `team3C`);
- a current payment session, or no session yet. A missing session is created
  atomically before a payable QR is returned;
- a bank account from `payment_accounts` or the host `.env` fallback.

If an existing payment session no longer matches a **new** non-empty team/fee
roster, QR generation is blocked with a refresh message. An admin must tap
`💰 Cập nhật tiền mới` in `/thanhtoan` to refresh the session. A player tap never
mutates a drifted ledger. Refresh preserves already-paid totals. A registered
player keeps their total after being removed and re-added, as long as only one
roster entry is linked to that player.

A transfer that arrives before any session exists is stored in an inactive,
review-only session. It does not block QR generation: the first QR request
starts the real session and keeps the transfer in the review list.

The identity list uses a roster fingerprint. Old buttons from before
`/chiateam`, `/tiensan` or a session refresh are rejected with a friendly
stale-roster message. `/reset` preserves an active payment session, so its QR
fingerprint and webhook matching remain valid after next-match state is cleared.

Roster names such as `Minh Tran (@minhtran)` are linked to
`public.players` by `@username` first, then by normalized name with the handle
suffix removed. A matched session player carries the real database `id`,
`user_id`, `username` and `dbName`. Guests with no database row keep
`playerId`, `userId`, `username` and `dbName` empty; no identifiers are
invented.

### Reset and completion

`/reset` clears bench, teams, venue, fees, result and vote, but deliberately
keeps `storage.paymentSession`. The active ledger remains payable through
Telegram `/thanhtoan qr`, Zalo `/qr`, and the bank webhook until an admin
completes it.

Completing a session stores a `completedPaymentMarker` with the session id,
roster/fee fingerprint and completion time only when the locked next-match
roster/fees still match that session. If an admin has already entered a new
roster, no marker is written, so the new match can initialize normally. While a
matching marker exists, QR and Zalo `/qr` return a completed notice instead of
creating a new unpaid session. `/reset confirm` clears the marker. An explicit
admin `/thanhtoan --start` starts a fresh session and clears it; a genuinely
different team/fee roster also initializes normally.

Admins see `✅ Hoàn tất (Lưu DB)` when every entry is paid. The same action is
available as `/thanhtoan done` and `/thanhtoan --done <sessionId>`. On an active
checklist, `🔄 Làm mới` reloads the session from the database and always works
after `/reset`; `💰 Cập nhật tiền mới` appears only when new team/fee data
exists. Completion:

1. runs inside the payment-session row lock;
2. rejects with `UNPAID_PLAYERS_REMAINING` and `{ unpaidCount }` if anyone is
   unpaid or partial;
3. inserts the summary and player/review JSON snapshot into
   `public.payment_sessions`, idempotent on `session_id`, on the same locked
   PostgreSQL transaction client as the storage update;
4. clears `paymentSession` and writes `completedPaymentMarker` in that same
   transaction;
5. best-effort edits the Telegram checklist to say it was completed and saved.

Either the archive insert and storage clear commit together, or both roll back.
A database failure leaves the active session untouched. The authenticated
`GET /api/payment-sessions?limit=20&offset=0` endpoint lists completed sessions
with `Cache-Control: no-store`; `offset` is capped at 10000.

Zalo IDs are established only from an existing session `zaloUserId` or from
a unique active-vote voter with `platform: 'zalo'` and a matching name. The
`public.zalo_announcement_subscriptions` table is used only to enrich
`zaloChatId` and `zaloDisplayName` by `user_id === zaloUserId`; a subscriber
display name alone never claims a roster row. An established Zalo ID is
immutable, and unlinked guests keep these fields empty.

### QR card

The selected player receives a Telegram photo with:

- player name and HOME/AWAY team;
- remaining amount, including the remaining part when already partially paid;
- bank name or BIN, account-holder name and account number;
- transfer note (`Nội dung CK`);
- buttons `◀️ Chọn người khác` and `💳 Xem danh sách`.

A player who has already paid in full gets a paid notice instead of a new QR.

The transfer note is deterministic, at most 25 ASCII characters, and must
resolve back to that exact player through the payment matcher. New sessions use
a per-session slot code on every player row, formatted
`P<3-char session prefix><2-digit slot>` (three digits above 99), for example
`P7K401`. Telegram and Zalo QR notes use:

1. `CHIATEAM <paymentCode> <name>` (or `CHIATEAM <paymentCode>` if the name
   would exceed 25 characters).

Pre-existing session rows without a code keep the legacy fallback:

1. linked `public.players` row: `CHIATEAM <players.id> <name>`;
2. linked Zalo user without a database player row:
   `CHIATEAM Z<zalo-token> <name>`;
3. unlinked guest: `CHIATEAM <name>`.

Refreshing or restarting an active session preserves existing codes and the
session prefix, and allocates the next unused slot from a monotonic high-water
mark. A removed player's slot is never reused on a later refresh. Old QR codes
therefore keep working. A memo with a slot code from an older session is sent to
review instead of guessing by name. Multiple distinct slot codes in one memo
also go to review.

The ID or Zalo token prefix is never truncated. The name is ASCII-normalized
and shortened to fit the 25-character limit. A guest with no database row gets
`CHIATEAM <name>` and no invented ID. The API validates the generated note
against the full roster before returning it. If no unique note can be
produced, it returns an explicit error instead of issuing a QR for the wrong
person.

For a Zalo ID longer than eight sanitized characters, the token uses the last
six characters, expanding up to twelve if needed to stay unique within the
roster. Matching accepts an exact token or a suffix of at least six characters
and rejects multiple or duplicate explicit IDs.

### Mandatory chiateam filter

The iPhone Shortcut may forward every TPBank notification, so the webhook
ignores personal transfers whose memo does not contain the word `chiateam`,
case-insensitive. Ignored transfers return `{ "ok": true, "ignored": true }`
and create no review entry or Telegram notification.

When `chiateam` is present, matching uses this priority:

1. exact `CHIATEAM <players.id>` for a linked database player;
2. a legacy unambiguous jersey token such as `CT10`;
3. cleaned username or name tokens.

Matching strips `chiateam`, `(@username)` suffixes from roster names, and
common transfer filler such as `chuyen tien`, `dong tien`, `tien san`,
`tra tien`, `gui tien`, `chuyen khoan`, plus trailing `FT...` bank references.
This prevents a memo that only says `chuyen tien` from crediting a player named
`Tien`. Name tokens are order-insensitive, so `MINH TRAN` matches
`Minh Tran`.

## Environment variables

Keep secrets and host configuration in the root `.env` on the host. The
`.env.example` file contains empty placeholders only.

| Variable                      | Required                     | Purpose                                                                                                             |
| ----------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `PAYMENT_WEBHOOK_SECRET`      | Yes for the incoming webhook | Shared secret accepted as `X-Webhook-Secret` or `Authorization: Bearer`. Empty means `503 WEBHOOK_NOT_CONFIGURED`.  |
| `PAYMENT_BANK_BIN`            | Fallback only                | Six-digit bank BIN, for example `970423` for TPBank. Used only when `payment_accounts` has no active row.           |
| `PAYMENT_ACCOUNT_NUMBER`      | Fallback only                | 1 to 19 letters or digits. Used only when no active database account exists.                                        |
| `PAYMENT_ACCOUNT_NAME`        | Fallback only                | Account-holder name for the QR and card. Use a placeholder in shared docs.                                          |
| `TELEGRAM_BOT_TOKEN`          | API host                     | Allows the API process to send payment notices and checklist edits directly.                                        |
| `CHAT_ID`                     | Telegram setup               | Legacy destination chat for payment announcements when a session has no chat ID.                                    |
| `ANNOUNCEMENT_THREAD_ID`      | Telegram setup               | Legacy announcement topic. Leave empty for a non-forum group or the General topic.                                  |
| `PAYMENT_TELEGRAM_TIMEOUT_MS` | Optional                     | Telegram request timeout in milliseconds. Default `5000`; `15000` is a practical value for higher-latency networks. |
| `TELEGRAM_CHANNEL_ROUTING`    | Optional                     | Explicit JSON routing. When present, automatic non-thread retry is disabled.                                        |
| `ZALO_BOT_TOKEN`              | Optional for payment DMs     | Enables Zalo payment confirmation DMs. Empty disables Zalo DMs only; Telegram still works.                          |
| `PAYMENT_ZALO_TIMEOUT_MS`     | Optional                     | Zalo direct-message timeout in milliseconds. Default `5000`.                                                        |

For Zalo QR photos, set the [private storage bucket](../.env.example) on the
API. It defaults to `vietqr-payments`. The API creates the bucket on demand
when the service key permits it.

The active row in the `payment_accounts` PostgreSQL table is always preferred
over the three bank fallback variables. There is no public payment-account API:
provision or activate the row with the project's database tooling. For example,
replace the placeholders before running:

```sql
INSERT INTO public.payment_accounts
  (provider, bank_bin, bank_name, account_number, account_name, is_active)
VALUES
  ('vietqr', '<six-digit-bin>', '<bank-name>', '<bank-account-number>', '<ACCOUNT_HOLDER_NAME>', true);
```

Keep the real values only in the database and the host `.env`; never add them
to documentation or source control.

`TELEGRAM_BOT_TOKEN` must be available to the API process, not only to the bot
process, because the webhook route posts payment and checklist messages
directly. `PAYMENT_TELEGRAM_TIMEOUT_MS` applies to those API-side sends.

## Webhook contract

### Endpoint and authentication

```http
POST /webhooks/payments/incoming
Content-Type: application/json
X-Webhook-Secret: <PAYMENT_WEBHOOK_SECRET>
```

or:

```http
Authorization: Bearer <PAYMENT_WEBHOOK_SECRET>
```

Authentication is checked in constant time before the request body is read or
parsed. A rejected request never receives a JSON parse attempt or a buffered
payload. Responses:

| Status | Meaning                                                  |
| ------ | -------------------------------------------------------- |
| `503`  | `PAYMENT_WEBHOOK_SECRET` is not configured.              |
| `401`  | Secret is missing or invalid.                            |
| `400`  | Payload is invalid, or amount or memo cannot be parsed.  |
| `405`  | Method other than `POST`.                                |
| `200`  | Accepted, ignored, duplicate, matched or sent to review. |

The route does not require admin headers. It is intentionally outside the
admin authentication path and relies on the webhook secret.

### Request body

The simplest body is:

```json
{
  "text": "PS: +50,000 VND ND: CHIATEAM 42 NGUYEN VAN A",
  "eventId": "<bank-transaction-id>"
}
```

Supported text fields are `text`, `message`, `body` and `notification`.
Structured `amount` and `content` fields are also accepted. `eventId` and
`receivedAt` are optional.

Example with structured values:

```json
{
  "text": "<bank-notification-text>",
  "amount": 50000,
  "content": "<transfer-memo>",
  "eventId": "<bank-transaction-id>",
  "receivedAt": "<ISO-8601-timestamp>"
}
```

### Responses

Matched transfer:

```json
{
  "ok": true,
  "matched": true,
  "review": false,
  "ignored": false,
  "duplicate": false,
  "player": {
    "key": "<player-key>",
    "name": "<player-name>",
    "status": "paid",
    "paidAmount": 100000
  },
  "reviewEntry": null
}
```

Review transfer:

```json
{
  "ok": true,
  "matched": false,
  "review": true,
  "ignored": false,
  "duplicate": false,
  "player": null,
  "reviewEntry": {
    "id": "<review-id>",
    "amount": 50000,
    "memo": "<transfer-memo>",
    "reason": "<review-reason>"
  }
}
```

Duplicate delivery:

```json
{ "ok": true, "duplicate": true }
```

Outgoing or debit notification:

```json
{ "ok": true, "ignored": true }
```

Common review reasons:

| Reason                | Meaning                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| `NO_ACTIVE_SESSION`   | No active payment session roster is available.                                                                 |
| `NO_ACTIVE_PLAYERS`   | The session has no players.                                                                                    |
| `ALREADY_PAID`        | The resolved player has already paid in full, or the name and explicit jersey marker resolve to a paid player. |
| `AMBIGUOUS_NAME`      | More than one player matches the memo.                                                                         |
| `AMBIGUOUS_NUMBER`    | More than one jersey number appears, or a number matches more than one player.                                 |
| `NUMBER_NOT_FOUND`    | An explicit jersey marker was supplied but no player has it.                                                   |
| `CONFLICTING_MATCH`   | The explicit jersey marker and name point to different players.                                                |
| `PLAYER_ID_NOT_FOUND` | A `CHIATEAM <id>` note did not match any linked database player.                                               |
| `NO_MATCH`            | No unique player could be resolved.                                                                            |

Review entries appear in `💳 Ghi nhận thanh toán` and `/thanhtoan`, where an
admin can assign or dismiss them.

### Duplicate handling

A transfer is treated as a duplicate when either:

- the same `eventId` was already processed; or
- the same memo, amount and raw text were processed within the last 10 minutes,
  even if the caller sends a different event ID.

For TPBank, the `SO GD:` transaction code is used as the `eventId` fallback
when the Shortcut does not send one. The content guard protects against
Shortcuts that repeat a notification with a new local identifier. Keep
`eventId` stable when the bank supplies one.

### Zalo `/qr`

In a private chat, `/qr` uses the sender's Zalo ID to find a player in the
current payment session. An ID match can also link a registered player for
future sessions. The API never guesses the sender's identity from a display
name.

If the account has no match, the bot lists unpaid players with their roster
numbers. Use `/qr <number>` or `/qr <name>` to select a player. If several
names match, the bot lists their numbers. Explicit selection leaves account
links unchanged.

The bot tells the player if they have already paid or the session needs an
update. For an outstanding balance, the API generates a 512×512 PNG and
signs a temporary link to the image in the private QR bucket.

The API returns `photoUrl` alongside
`caption`, `note`, `amount`, `bank` and `player`. If the upload fails, it
returns the same metadata with `photoUrl: null`, and the Zalo adapter sends
the caption as text. The adapter only sends an HTTPS photo URL; invalid or
failed photo delivery falls back to the text caption.

Players can find `/qr` in the Zalo `/start` help.

### Zalo payment confirmation DM

When a matched transfer belongs to a player with a trusted Zalo link, the API
also sends a direct Zalo message. The target is resolved from the payment
session player: a non-empty `zaloUserId` linked from an existing session or a
unique active-vote Zalo voter, plus the `zaloChatId` looked up from
`zalo_announcement_subscriptions` by `user_id === zaloUserId`. A display-name
match alone never selects a DM recipient, and an unlinked guest receives no
Zalo message.

The message follows the Telegram style: player name, transfer amount, paid
player count over roster size, and the remaining amount for a partial payment
or the excess for an overpayment. It never includes the bank balance, bot
token, or bank account data.

`platforms/zalo/adapter.js` also exposes
`sendDirectMessage(chatId, text, options)`. It validates a non-empty chat ID
and text, splits long messages at the Zalo Bot API limit of 2000 characters,
and sends each chunk with `client.sendMessage`. The payment path in
`api/services/payment-zalo-notifier.js` uses the same chunking and a bounded
request timeout.

Zalo delivery is best effort and isolated: a missing `ZALO_BOT_TOKEN`, an API
error, or a timeout (default 5 seconds, `PAYMENT_ZALO_TIMEOUT_MS`) never fails
the webhook, rolls back the payment, or blocks the Telegram notices. The
Telegram notice is attempted first, then the Zalo direct message.

### TPBank notification fields

A typical TPBank notification contains:

| Field          | Meaning                                     | Current use                                                          |
| -------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| `PS:`          | Paid amount, for example `PS: +50,000 VND`. | The only amount source. A leading `-` means outgoing and is ignored. |
| `ND:`          | Transfer memo, including wrapped lines.     | Read as the `CHIATEAM` note.                                         |
| `SO GD:`       | Transaction bill code.                      | Used as the `transactionId` and `eventId` fallback.                  |
| `SD:`          | Available balance or confidential balance.  | Removed before parsing; never stored or logged.                      |
| `SD KHA DUNG:` | Available balance.                          | Removed before parsing; never stored or logged.                      |

Outgoing text such as `ghi nợ`, a leading minus amount, or a transfer-out
phrase is acknowledged as `ignored` and never credited to a player.

TPBank parsing is dedicated: it reads the amount only from `PS:`, strips
`SD:` and `SD KHA DUNG:` lines before producing `rawText`, takes wrapped
`ND:` continuation lines up to `SO GD:`, and returns `SO GD:` as
`transactionId`. Generic bank parsing remains for other notification formats,
including `PS:`/`GD:` amounts, `ND:`/`Nội dung`/`Content`/`Memo` memos, and
structured `{ amount, content }` input.

### Manual webhook test

Use a fake transfer with a unique amount and memo. Do not use a real secret in
shell history on a shared machine.

```bash
curl -sS -X POST "https://<your-api-host>/webhooks/payments/incoming" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: <PAYMENT_WEBHOOK_SECRET>" \
  -d '{"text":"PS: +50,000 VND ND: CHIATEAM 42 NGUYEN VAN A","eventId":"local-test-001"}'
```

Send the same request twice to verify the duplicate response. Use a player
name from the current team roster for a match test, or a deliberately unknown
memo for a review test.

## Telegram notification routing

The notifier in `api/services/payment-telegram-notifier.js` chooses a
destination in this order:

1. `session.chatId` and `session.threadId`, when the payment session has a
   Telegram destination;
2. `TELEGRAM_CHANNEL_ROUTING` announcement route or default destination;
3. legacy `CHAT_ID` plus `ANNOUNCEMENT_THREAD_ID`.

If an `editMessageText` fails because the checklist message no longer exists,
the notifier sends a new checklist. It stores the delivered `chatId` and
`threadId`, including an explicit `threadId: null`, so later edits target the
message that was actually delivered.

When unified routing is not configured, a `sendMessage` failure containing
`message thread not found` or `TOPIC_CLOSED` is retried once without
`message_thread_id`. The checklist metadata then stores `threadId: null`.
Explicit `TELEGRAM_CHANNEL_ROUTING` and unrelated Telegram errors are not
retried this way.

Leave `ANNOUNCEMENT_THREAD_ID=` empty for a normal group or the General topic.
A stale topic ID is recoverable through the fallback, but an empty value is
cleaner.

## iOS Shortcut setup

The Shortcut forwards the bank notification text to the webhook. Keep the URL
and secret out of the shared `.shortcut` file by using Import Questions.

For a TPBank notification, keep the automation trigger Title and Subtitle
conditions empty so every notification reaches the Shortcut. Pass the
`Shortcut Input` value directly into the variable or request body; no `.Body`
property is needed. After a live test succeeds, remove the `Show Result`
action so the Shortcut runs silently. Telegram payment confirmations post to
the Announcement topic configured by `ANNOUNCEMENT_THREAD_ID`; leave it empty
for the General topic or a non-forum group.

1. Create a personal automation in Shortcuts triggered by the bank
   notification. The exact trigger name depends on the bank app and iOS
   version.
2. Pass the notification content into the shortcut. Use `Shortcut Input`
   directly as the text value, with no `.Body` property. The text must contain
   `PS:`, `ND:` and the amount.
3. Add `Get Contents of URL`.
4. Set the URL to `https://<your-api-host>/webhooks/payments/incoming`.
5. Set Method to `POST`.
6. Add header `Content-Type: application/json`.
7. Add header `X-Webhook-Secret: <PAYMENT_WEBHOOK_SECRET>`.
8. Set Request Body to JSON with a `text` field containing the notification
   text. Add an `eventId` when the bank supplies a stable transaction ID.
9. For the URL and secret fields, use Import Questions so each person supplies
   their own values after importing. Do not hard-code them into the shared
   shortcut.
10. In the automation, disable "Ask Before Running" only if the user accepts
    automatic forwarding. Otherwise each notification needs confirmation.

Minimal JSON body:

```json
{
  "text": "<notification text>",
  "eventId": "<bank transaction id>"
}
```

### Manual test shortcut

Create a second, manual shortcut that does not use the bank trigger:

1. Add a `Text` action containing a fake notification such as
   `PS: +50,000 VND ND: CHIATEAM 42 NGUYEN VAN A`.
2. Add `Get Contents of URL` with the same URL, headers and JSON body.
3. Add `Show Result` so the API response is visible.
4. Run it with a team player's name to test a match, then with an unknown memo
   to test review. Run the same body twice to test deduplication.

Use a test amount that does not collide with a real transfer. Delete or stop
the manual test shortcut after verification.

### Security notes

- Treat the webhook secret like a password. Rotate it if a shortcut is shared
  or a device is lost.
- The secret only authorizes the incoming payment route. Do not reuse the
  Telegram bot token or the internal API token as the webhook secret.
- The API host must expose HTTPS for iOS Shortcuts. Do not expose the database
  or internal admin API.
- Do not put the secret in a screenshot, chat message, repository file or
  shared shortcut.

## Deployment checklist

### Before deploy

1. Back up the PostgreSQL database.
2. Confirm the host `.env` contains `PAYMENT_WEBHOOK_SECRET`,
   `TELEGRAM_BOT_TOKEN`, `CHAT_ID` and either an active `payment_accounts` row
   or `PAYMENT_BANK_BIN`, `PAYMENT_ACCOUNT_NUMBER` and
   `PAYMENT_ACCOUNT_NAME`. Leave `ANNOUNCEMENT_THREAD_ID` empty if the group
   has no announcement topic.
3. Set `PAYMENT_TELEGRAM_TIMEOUT_MS=15000` if the network to Telegram is slow.
4. Keep `.env` out of version control and restrict its file permissions.
5. Run `yarn install --frozen-lockfile` so the `qrcode` dependency from the
   lockfile is installed.

### Deploy and restart

See [DEPLOYMENT.md](DEPLOYMENT.md) for the service rollout order.

1. Deploy the API before the bot. The API needs the new webhook route, QR
   service and payment tables.
2. Start the API and confirm it is healthy.
3. Start or restart the bot after the API is ready.
4. Do not expose the API without HTTPS. The webhook and the bot API use
   private/internal authentication, not public anonymous access.

### Smoke tests

1. Open `🏟️ Sân & Chi phí` -> `📲 Lấy QR đóng tiền` from a player account.
2. Confirm the identity list contains only current two-team players.
3. Select an unpaid player and confirm a PNG QR photo arrives with the bank
   details and transfer note.
4. Send a fake webhook with that exact transfer note and amount. Confirm a
   matched response, the `✅ <Name> đã đóng ...` Telegram notice and a checklist
   update.
5. Send the same webhook again and confirm `{ "ok": true, "duplicate": true }`.
6. Send a webhook with an unknown memo and confirm a review entry appears in
   `💳 Ghi nhận thanh toán` and `/thanhtoan`.
7. Confirm an outgoing or debit notification returns `ignored`.
8. Confirm a non-forum group or missing announcement topic does not produce
   repeated `message thread not found` errors.
9. Run `/reset confirm`, then request a QR for an unpaid player from the active
   session and confirm it still works.
10. Pay all players, tap `✅ Hoàn tất (Lưu DB)`, and confirm
    `GET /api/payment-sessions` returns the archived summary.

## Verification

The current test suite verifies:

- local PNG generation, including PNG magic bytes, through service, command,
  API route and Telegram adapter tests;
- QR photo delivery with caption and inline buttons;
- readable text fallback when Telegram photo delivery fails;
- active `payment_accounts` preference, `.env` fallback and quiet
  missing-table behavior;
- webhook auth, incoming matching, duplicate guard, review entries and
  sanitized invalid JSON logging;
- slot code generation, refresh preservation, bank-wrapped/glued/stripped
  memo matching, old-code review and conflicting-code review;
- stale-roster, outdated-session and three-team rejection;
- post-`/reset` reload visibility and fee-refresh hiding;
- `/reset` preserving the active session, with Telegram QR, Zalo QR and webhook
  matching still working afterwards;
- completed-session archive insert, idempotency on `session_id`, unpaid guard,
  and archive failure leaving the active session intact;
- checklist edit reuse after a null-thread fallback;
- real `public.players` and Zalo subscriber linking, slot-code notes with
  legacy ID/Zalo-token fallback, Zalo `/qr` photo delivery and text fallback;
- Zalo direct-message payment confirmations, including partial, excess,
  missing-token, timeout and API-error isolation.

Offline checks are run with `yarn test`, `yarn lint`,
`yarn format:check` and `git diff --check`.

## Planned next improvements

There are no pending items from this flow in the current working tree. Record
new ideas separately before implementation.
