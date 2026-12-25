# Zalo Adapter

The Zalo adapter accepts webhook events and calls the shared HTTP API.
For local development it can poll for messages instead.

Zalo disables typed slash commands. By default, Jev is **OFF** in code
(`config/jev-toggle.js`, `JEV_DEFAULTS = { telegram: false, zalo: false }`), so
Zalo runs in **exact match-word mode** backed by the shared football core. Any
unmatched private message (including disallowed `/slash` commands and free text
such as `Hi`) automatically replies with the help menu listing the exact match
words:

| Action         | Exact match words (default, Jev OFF)      | Natural-language example (Jev ON)    | Access                |
| -------------- | ----------------------------------------- | ------------------------------------ | --------------------- |
| Help / guide   | `help` (or `hướng dẫn`)                   | "Hướng dẫn"                          | player                |
| Subscribe      | `subscribe` (or `đăng ký nhận thông báo`) | "Đăng ký nhận thông báo"             | player (private chat) |
| Unsubscribe    | `unsubscribe` (or `ngừng nhận thông báo`) | "Ngừng nhận thông báo"               | player (private chat) |
| Active poll    | `poll` (or `xem bình chọn`)               | "Xem bình chọn"                      | player                |
| Vote           | `1` / `0` (or `đá` / `không đá`)          | "Đá" / "Không đá" (or `1` / `0`)     | player                |
| Poll results   | `dempoll` (or `kết quả`)                  | "Kết quả bình chọn"                  | player                |
| Bench list     | `bench` (or `danh sách`)                  | "Xem danh sách"                      | player                |
| Teams (2 or 3) | `team`, `team 3`                          | "Xem đội hình", "Xem đội hình 3 đội" | player                |
| Payment QR     | `qr`                                      | "Lấy mã QR"                          | player (private chat) |

Only voting changes football state. Subscribing and unsubscribing store
announcement preferences separately. In private chat, sending `qr` (or asking
for a QR code when Jev is ON) looks up the sender's account; if unmatched or
ambiguous, the bot lists entries and accepts a plain-text follow-up reply with
a number or name.
See [the payment guide](PAYMENT_QR_AND_WEBHOOK.md). When Jev is enabled, it
intentionally maps only player-facing intents and excludes admin actions and
`zalosay` broadcasts. Broadcasts to opted-in Zalo subscribers are sent from
Telegram's admin menu (which previews and confirms before sending), not via
Zalo natural language. See [broadcast setup and recovery](ZALO_BROADCAST.md).
Roster and team-management actions are not exposed on Zalo.

Zalo has no native poll-send method or message buttons in its current Bot API.
Sending `poll` shows the Telegram-created vote and instructs users to reply
`1` (or `đá`) to join or `0` (or `không đá`) to skip.

In a private chat with the bot, sending `1` or `0` also records the matching
choice, even after a restart. A pending text prompt (such as a QR follow-up
selection) takes precedence.

## Natural-language poll replies (Jev toggle)

Jev is **OFF by default** for both platforms in `config/jev-toggle.js`
(`JEV_DEFAULTS = { telegram: false, zalo: false }`). To turn natural-language
classification on for Zalo, set both `TYPESAFE_API_KEY` and
`ZALO_JEV_ENABLED=true`. Leaving `ZALO_JEV_ENABLED` unset (or setting it to
`false`) keeps Zalo in exact match-word mode even when `TYPESAFE_API_KEY` is
configured.

When enabled, TypeSafe Jev classifies private-chat messages and maps only the
sender's own attendance:

- Yes: `Đá`, `OK`, `+1`, `có`, `đi`, `chơi`, `chốt`, `yes`, `I am in`.
- No: `Ko`, `Ko đá`, `Không`, `Không đá`, `Nghỉ`, `Bận`, `Thôi`, `pass`, `no`.
- Unclear, questions, attendance for someone else, or guests such as
  `đá + 1 bạn` get a short hint and no vote.
- Unrelated messages stay quiet.

Private-chat messages are sent to TypeSafe Jev for intent classification only
when Jev is enabled (`TYPESAFE_API_KEY` and `ZALO_JEV_ENABLED=true`), even when
no poll is active (along with the poll question when one is open); bot tokens,
user IDs, and chat IDs are not. Exact opt-out phrases such as `unsubscribe` or
`"Ngừng nhận thông báo"` are handled deterministically even when Jev is off or
commands are paused. Requests time out after seven seconds, API failures never
fail the webhook, and a poll that changes during classification is not voted on.
A vote is saved only if the poll ID still matches at save time. Other private
text is not sent to TypeSafe while commands are paused, and each user is
classified at most once every five seconds. `1`, `0`, and pending prompts
(such as QR follow-up replies) keep their existing behaviour. Leave
`ZALO_JEV_ENABLED` unset (or set it to `false`) to keep Jev off and stay in
exact match-word mode without removing the key.

Telegram and Zalo run as separate processes. They read and write the same bot
state through the API.

Private replies use the `chat.id` from each incoming Zalo message. Telegram
`CHAT_ID` and `*_THREAD_ID` settings do not affect them. Standard emoji work in
the greeting and help menu. See [command and reply formatting](BOT_COMMANDS.md).

## Greeting

After the first private message, the bot sends a short greeting using the Zalo
display name (or `bạn` when no name is available) and natural-language quick
hints (subscribe, poll, team, QR, and help). Text, image, sticker, and voice
messages can trigger this greeting. Captions and media are never executed.

Asking for help (e.g. `"Hướng dẫn"`) shows the greeting with the available
Zalo actions in natural Vietnamese. It hides paused actions and admin
announcements, and marks actions that require admin access. Unsubscribing
remains listed even if command rules try to pause it. A first message asking
for help receives one combined reply. Any other first request still runs after
the greeting. There are no
automatic greetings in group chats or replies
to bot accounts. Zalo does not document an event for simply opening a chat.

The API records a one-time claim per user in the private PostgreSQL table
`zalo_greetings`. Greetings do not subscribe users or change football state.
Claims survive restarts and concurrent messages. The claim is saved before
sending; if delivery fails or is uncertain, it is not retried automatically.
Users can always ask for `"Hướng dẫn"` again. Greeting failures do not stop commands.

Deploy the API first, then the Zalo webhook. The new table is created
automatically on the first `/api/zalo-greetings/claim` request or by the existing
database initialization script. The endpoint requires internal admin auth.
Existing users receive their one-time greeting on their next private message
after this change is deployed. No past chats are messaged automatically.

## Create and Configure the Bot

1. In Zalo, search for the official **Zalo Bot Manager** account.
2. Create a bot. Zalo requires the bot name to start with **Bot**.
3. Copy the token sent by Zalo Bot Manager.
4. Add these values to the local **.env** file:

```dotenv
ZALO_BOT_TOKEN=...
ZALO_BOT_OWNER_ID=...
ZALO_BOT_ADMIN_IDS=...
```

`ZALO_BOT_OWNER_ID` and `ZALO_BOT_ADMIN_IDS` control who may send Zalo
announcements. `ZALO_BOT_OWNER_ID` is no longer a Telegram broadcast
destination. Each recipient must open a private chat and message
`"Đăng ký nhận thông báo"`.
Telegram authorization uses `BOT_OWNER_ID` and
`BOT_ADMIN_IDS`.

Official references:

- [Create a bot](https://docs.zaloplatforms.com/docs/BOT/create_bot)
- [Authentication](https://docs.zaloplatforms.com/docs/BOT/authorize)
- [Use the Bot API](https://docs.zaloplatforms.com/docs/BOT/call_api)

## Local Test

Keep the API running in its current terminal. Start Zalo in another terminal:

```sh
yarn zalo
```

Live checklist:

1. Message `help` (or `"Hướng dẫn"`). With Jev OFF (default), it must list
   exact match words (`poll`, `1`/`0`, `dempoll`, `bench`, `team`, `team 3`,
   `qr`, `subscribe`, `unsubscribe`, `help`) without typed slash commands.
2. Send free text like `Hi` or a disallowed slash command like `/poll`. With
   Jev OFF, the bot must reply with the help menu and must not execute the
   slash command.
3. In Zalo, send `subscribe` (or `"Đăng ký nhận thông báo"`). As a Telegram
   admin, trigger a Zalo broadcast from Telegram's admin menu, then tap
   **✅ Gửi thông báo** in the preview. Only subscribed recipients should
   receive the message, and Telegram must show delivery counts. See the
   broadcast guide before live testing.
4. Create an active vote from Telegram.
5. Send `poll` (or `"Xem bình chọn"`) in Zalo. It must show the question and
   tell users to reply `1` (or `đá`) / `0` (or `không đá`).
6. Reply `1` (or `đá`), then `0` (or `không đá`). The second choice must
   replace the first.
7. Send `dempoll` (or `"Kết quả"`). The Zalo voter must appear in the shared
   result.
8. Send `bench` (or `"Danh sách"`) and `team`. Both must remain read-only.
9. In private chat, send `qr`. If unmatched or ambiguous, reply with a
   plain-text number or name from the list to get the QR code.

Historical checkpoint: the original slash-command steps passed against the
production webhook on 2026-09-02 and subscriber broadcast on 2026-09-07.
Re-run the natural-language checklist above after deploying this migration.

Long polling and webhooks cannot run at the same time. If this bot already has
a webhook, remove it before this local test. Zalo recommends long polling only
for development.

- [getUpdates](https://docs.zaloplatforms.com/docs/BOT/apis/getUpdates)
- [sendMessage](https://docs.zaloplatforms.com/docs/BOT/apis/sendMessage)

## Webhook delivery

Route these requests to [the webhook handler](../api/zalo-webhook.mjs).

```text
POST /webhook/zalo
GET  /webhook/zalo
```

`POST` verifies `X-Bot-Api-Secret-Token`, claims the Zalo message through the
existing API, runs the shared command, and then completes the claim. `GET` is a
small health response.

The API records incoming events in PostgreSQL. Its authenticated
`/api/webhook-events/*` routes store short processing leases and completed
message IDs in `webhook_events`. This prevents two webhook instances from
processing the same vote. A failed command releases its claim so Zalo can retry.

Keep the shared runtime and its dependencies available to the handler. Exclude
local environment files. The standalone server (`yarn zalo-webhook`) accepts
the same POST path and serves its health check at `GET /health`.

### Webhook environment

Configure the following values for the webhook.

```dotenv
ZALO_BOT_TOKEN=...
ZALO_BOT_OWNER_ID=...
ZALO_WEBHOOK_SECRET=...
BOT_API_BASE_URL=https://your-public-api.example.com
INTERNAL_API_AUTH_TOKEN=...
```

`BOT_API_BASE_URL` must be the public HTTPS address of the existing API. The
internal token must match the API deployment.

Add `TYPESAFE_API_KEY` and `ZALO_JEV_ENABLED=true` (and optionally
`TYPESAFE_MODEL`) to enable or tune natural-language replies. Without
`ZALO_JEV_ENABLED=true`, Zalo stays in exact match-word mode even if
`TYPESAFE_API_KEY` is set.

### Registration

1. Deploy the API first. It creates `webhook_events` when first needed.
   `yarn init-db` also creates this table.
2. Configure the webhook environment, including the optional text classifier
   if you want natural-language replies.
3. Expose `POST /webhook/zalo` over HTTPS at a stable URL.
4. Verify the health response. The handler returns
   `{"ok":true,"service":"zalo-webhook"}` and the standalone server returns
   `{"ok":true}`.
5. Stop any local `yarn zalo` polling process for the same bot.
6. Set the callback URL in the root `.env` used by the registration script.

   ```dotenv
   ZALO_WEBHOOK_URL=https://hooks.example.com/webhook/zalo
   ```

7. Register and verify it from this repository:

   ```sh
   yarn zalo:webhook:set
   yarn zalo:webhook:info
   yarn zalo:webhook:test
   ```

8. Repeat the live checklist from the Local Test section using test accounts.

Zalo tests the HTTPS URL and secret during `setWebhook`. Polling and webhook
delivery cannot run together.

### Rollback

Remove the webhook before returning to local polling:

```sh
yarn zalo:webhook:delete
```

Then start the polling shell yourself and repeat the `"Hướng dẫn"` and `"Xem bình chọn"` checks.

- [Build with a webhook](https://docs.zaloplatforms.com/docs/BOT/best-practices/build-your-bot-with-webhook)
- [Webhook events](https://docs.zaloplatforms.com/docs/BOT/webhook)
- [setWebhook](https://docs.zaloplatforms.com/docs/BOT/apis/setWebhook)

Do not run `yarn zalo` after the production webhook is active.
