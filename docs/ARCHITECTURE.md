# Architecture

One chiateam installation serves one football community. Each chat adapter
runs its own set of commands against shared match data. The HTTP API owns
writes to that data in PostgreSQL.

## Processes

| Component         | Entry point                                               | Responsibility                                                                       |
| ----------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Telegram bot      | [bot/index.js](../bot/index.js)                           | Poll for messages, handle commands and polls, and deliver confirmed Zalo broadcasts. |
| HTTP API          | [api/index.js](../api/index.js)                           | Handle access checks, match data, payments and notifications.                        |
| Zalo webhook      | [api/zalo-webhook.mjs](../api/zalo-webhook.mjs)           | Verify incoming events, run commands and reply in chat.                              |
| Messenger webhook | [api/messenger-webhook.mjs](../api/messenger-webhook.mjs) | Support voting and read commands in a local prototype.                               |

For development, [bot/zalo-index.js](../bot/zalo-index.js) can poll for Zalo
messages. Use either polling or webhook delivery for a given bot.

## Data flow

```mermaid
flowchart TD
  TG[Telegram bot] --> API[HTTP API]
  ZW[Zalo webhook] --> API
  MW[Messenger prototype] --> API
  PAY[Payment notifications] --> API
  API --> DB[(PostgreSQL)]
  API --> ST[(Image storage)]
  API --> Alerts[Payment updates in chat]
```

### Telegram commands

1. Telegram delivers an update to the bot.
2. The adapter creates a platform-neutral command context.
3. The shared runtime loads state through the internal API.
4. The API reads or writes PostgreSQL table `storage`, players, matches, or
   payment data.
5. The adapter formats the reply and routes it to the appropriate chat or topic.

### Zalo webhook

1. Zalo posts an event to the webhook.
2. The handler verifies `X-Bot-Api-Secret-Token`, claims the message through
   the API and runs the shared command.
3. The handler completes the claim through the API or releases it on failure.
4. Replies use the incoming Zalo chat. Payment photos use a private bucket and
   short-lived signed URLs.

### Match payments

1. A player requests `/thanhtoan qr` on Telegram or `/qr` on Zalo.
2. The API resolves the current roster, bank account, and transfer note.
3. Telegram receives a PNG buffer. Zalo receives a signed image URL or a text
   fallback.
4. A notification relay forwards transfers to `POST /webhooks/payments/incoming`.
5. The API authenticates the request before reading the body. A successful
   match updates the payment session and triggers chat notifications.
6. Resetting a match preserves its active payment session. Once everyone has
   paid, an admin can close the session to archive it in `payment_sessions`.

## Storage

| Store                     | Contents                                                                       |
| ------------------------- | ------------------------------------------------------------------------------ |
| PostgreSQL `storage`      | Current bench, teams, venue, fees, active vote                                 |
| PostgreSQL match tables   | `players`, `matches`, `match_players`, `match_player_stats`                    |
| PostgreSQL payment tables | `payment_accounts`, open sessions in `storage`, archives in `payment_sessions` |
| PostgreSQL Zalo tables    | Subscriptions, announcements, deliveries, greetings, webhook claims            |
| Image storage             | Avatars, announcement images, private QR images                                |

Bot state is PostgreSQL-only. There is no file-based fallback. See
[Database setup](DATABASE_SETUP.md) for the schema and connection requirements.

## Trust boundaries

- Public browser reads expose only safe player fields and public match data.
- Full bot state requires `x-internal-api-auth` plus a viewer or admin role.
- Admin writes require the admin role.
- Payment webhooks require `X-Webhook-Secret` or a bearer secret, checked before
  body parsing.
- World Cup prediction HTTP routes are frozen and return HTTP 410.

## Guides

- **Development** · [Local setup](../CONTRIBUTING.md) · [Adding an adapter](ADAPTER_DEVELOPMENT.md)
- **Interfaces** · [Bot commands](BOT_COMMANDS.md) · [HTTP API](API.md) · [Payments](PAYMENT_QR_AND_WEBHOOK.md)
- **Integrations** · [Telegram text actions](TELEGRAM_JEV.md) · [Zalo](ZALO_ADAPTER.md) · [Zalo broadcasts](ZALO_BROADCAST.md) · [Messenger](MESSENGER_ADAPTER.md)
- **Setup** · [Configuration](CONFIGURATION.md) · [Database](DATABASE_SETUP.md)
- **Operations** · [Deployment](DEPLOYMENT.md) · [Troubleshooting](TROUBLESHOOTING.md) · [Release checklist](RELEASE.md) · [Plain-language code review](reviews/plain-language-code-review.md)
