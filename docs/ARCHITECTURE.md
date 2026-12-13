# Architecture

ChiaTeam is one football community served by a Telegram bot, an HTTP API, a
Zalo webhook, and a separate admin panel. PostgreSQL is the single source of
truth for match state.

## Processes

| Process             | Entrypoint                              | Where it runs                  | Responsibility                                                    |
| ------------------- | --------------------------------------- | ------------------------------ | ----------------------------------------------------------------- |
| Telegram bot        | `bot/index.js`, `yarn bot`              | Vultr systemd `chiateam-bot`   | Telegram polling, commands, polls, notifications, Zalo broadcasts |
| HTTP API            | `api/index.js`, `yarn api`              | Vultr systemd `chiateam-api`   | Routes, auth, PostgreSQL reads/writes, payments, webhook handling |
| Zalo webhook        | `api/zalo-webhook.mjs`                  | Vercel `chiateam-zalo-webhook` | Receives Zalo events and calls the API                            |
| Admin panel backend | `api/management-index.js`, `yarn admin` | Chosen host or local           | Versioned settings, Apply/Rollback, provider tests                |
| Admin panel web app | Separate `chiateam-admin` repository    | Separate deployment            | Browser UI for settings and operations                            |
| Messenger webhook   | `api/messenger-webhook.mjs`             | Local MVP only                 | Meta webhook, vote/read commands                                  |

Zalo polling (`yarn zalo`) and the Zalo webhook cannot run at the same time.
Production uses the Vercel webhook. Messenger is not part of the production
topology yet.

## Data flow

```mermaid
flowchart LR
  TG[Telegram users] --> BOT[Telegram bot on Vultr]
  BOT --> API[HTTP API on Vultr]
  ZU[Zalo users] --> ZW[Zalo webhook on Vercel]
  ZW --> API
  ADM[Admin panel web app] --> MGT[Admin panel backend]
  MGT --> API
  SHORT[iOS Shortcut / TPBank] --> API
  API --> DB[(PostgreSQL / Supabase)]
  API --> TGA[Telegram Bot API]
  API --> ZA[Zalo Bot API]
  API --> ST[(Supabase Storage)]
```

### Telegram commands

1. Telegram delivers an update to the bot.
2. The adapter creates a platform-neutral command context.
3. The shared runtime loads state through the internal API.
4. The API reads or writes PostgreSQL table `storage`, players, matches, or
   payment data.
5. The adapter renders the result and sends it back to the source chat/topic.

### Zalo webhook

1. Zalo posts an event to the Vercel function.
2. The function verifies `X-Bot-Api-Secret-Token`, claims the message through the
   API's `webhook_events` route, and runs the shared command.
3. The API is the only PostgreSQL writer.
4. Replies use the incoming Zalo chat; payment photos use a private bucket and
   short-lived signed URLs.

### Match payments

1. A player requests `/thanhtoan qr` on Telegram or `/qr` on Zalo.
2. The API resolves the current roster, bank account, and transfer note.
3. Telegram receives a PNG buffer; Zalo receives a signed image URL or a text
   fallback.
4. TPBank notifications are forwarded by an iOS Shortcut to
   `POST /webhooks/payments/incoming`.
5. The API authenticates the webhook before reading the body, matches the
   transfer, updates the payment session, and notifies Telegram and Zalo.

### Admin panel

The admin panel web app never writes match tables directly. It calls the admin
panel backend, which stores versioned settings in its own PostgreSQL database.
Managed services apply a version, then read state through the API.

## Storage

| Store                     | Contents                                                            |
| ------------------------- | ------------------------------------------------------------------- |
| PostgreSQL `storage`      | Current bench, teams, venue, fees, active vote                      |
| PostgreSQL match tables   | `players`, `matches`, `match_players`, `match_player_stats`         |
| PostgreSQL payment tables | `payment_accounts`, payment session state in `storage`              |
| PostgreSQL Zalo tables    | Subscriptions, announcements, deliveries, greetings, webhook claims |
| Supabase Storage          | Avatars, announcement images, private QR images                     |
| Admin settings database   | Versioned, encrypted admin snapshots                                |

Bot state is PostgreSQL-only. There is no file-based fallback. See
[DATABASE_SETUP.md](DATABASE_SETUP.md) and [ADMIN_PANEL.md](ADMIN_PANEL.md).

## Trust boundaries

- Public browser reads expose only safe player fields and public match data.
- Full bot state requires `x-internal-api-auth` plus a viewer or admin role.
- Admin writes require the admin role.
- Payment webhooks require `X-Webhook-Secret` or a bearer secret, checked before
  body parsing.
- Admin panel requests use separate management tokens; service tokens are not
  reused.
- World Cup prediction HTTP routes are frozen and return HTTP 410.

For route-level detail see [API.md](API.md). For hosts and rollout commands see
[DEPLOYMENT.md](DEPLOYMENT.md).
