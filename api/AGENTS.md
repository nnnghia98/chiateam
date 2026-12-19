# API Agent Guide

This folder is the HTTP API and domain layer for the chiateam bot and the
separate admin panel web app.

Use **admin panel** for the bot settings and control features, as defined in the
root [Agent Guide](../AGENTS.md). The service in `management/` is the **admin
panel backend** (the server that handles admin panel requests).

The entrypoint is [index.js](./index.js). It initialises crash logging, then
calls `createUiApiServer` from [routes/server.js](./routes/server.js) and starts
listening. Default port resolution: `API_PORT` → `UI_API_PORT` → `PORT` → `8787`.

## What Lives Here

### Entrypoints

- [index.js](./index.js) starts the API.
- [management-index.js](./management-index.js) starts the admin panel backend.
- [zalo-webhook-server.js](./zalo-webhook-server.js) runs the local Zalo webhook
  wrapper around the handler in [zalo-webhook.mjs](./zalo-webhook.mjs).

### Database

- [db/config.js](./db/config.js) exports one `pg.Pool` from `DATABASE_URL`.
- [db/managed-connection.js](./db/managed-connection.js) builds shared pool
  options. Production TLS verifies certificates unless the URL explicitly sets
  `sslmode=no-verify`.
- [db/postgres-schema.sql](./db/postgres-schema.sql) is the canonical fresh
  database schema.
- [db/init-database.js](./db/init-database.js) is `yarn init-db`; it ensures
  runtime tables and columns on an existing database.
- [db/drop-database.js](./db/drop-database.js) is destructive. Use it only on a
  confirmed development database.

### Routes

`routes/server.js` is the single HTTP router and auth boundary. Repository-style
route modules hold table-specific SQL.

| Module                                                         | Responsibility                                |
| -------------------------------------------------------------- | --------------------------------------------- |
| [routes/players.js](./routes/players.js)                       | Player CRUD and lookup                        |
| [routes/matches.js](./routes/matches.js)                       | Match, lineup, result, and match-media SQL    |
| [routes/payments.js](./routes/payments.js)                     | Payment account repository                    |
| [routes/two-nikes.js](./routes/two-nikes.js)                   | 2Nike media repository                        |
| [routes/webhook-events.js](./routes/webhook-events.js)         | Webhook claim/complete/release                |
| [routes/zalo-announcements.js](./routes/zalo-announcements.js) | Zalo subscriptions, announcements, deliveries |
| [routes/zalo-greetings.js](./routes/zalo-greetings.js)         | One-time Zalo greeting claims                 |

The complete route and auth matrix lives in
[docs/API.md](../docs/API.md). Update that page when a route or auth rule changes
instead of duplicating a partial table here.

### Services

| Area                   | Services                                                                                                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Players                | `player-service.js`                                                                                                                                                                                                    |
| Bot state and controls | `bot-storage-service.js`, `bot-controls-service.js`                                                                                                                                                                    |
| Matches                | `match-media-service.js`, `world-cup-predictions-service.js` (HTTP routes frozen at 410)                                                                                                                               |
| Payments               | `bank-notification-parser.js`, `incoming-payment-webhook-service.js`, `payment-session-service.js`, `payment-qr-service.js`, `payment-telegram-notifier.js`, `payment-zalo-notifier.js`, `payment-providers/vietqr.js` |
| Zalo                   | `zalo-announcement-service.js`, `zalo-greeting-service.js`, `zalo-image-storage-service.js`                                                                                                                            |
| Media                  | `avatar-storage-service.js`, `two-nike-service.js`                                                                                                                                                                     |
| Optional AI            | `ai-service.js` for Gemini match commentary only                                                                                                                                                                       |

## Auth and Response Rules

- Public reads expose only safe player fields (`number`, `name`, `username`,
  `avatar`) and public match data.
- Full player rows and full bot state require `x-internal-api-auth` plus a
  viewer or admin role. Authenticated player responses use
  `Cache-Control: no-store`.
- Admin writes require `x-admin-role: admin`.
- `GET /api/bot-storage` is never public and must return `Cache-Control: no-store`.
- The payment webhook verifies its timing-safe secret before reading the JSON
  body. Missing configuration is `503`; a bad or missing secret is `401`.
- Management routes use separate `MANAGEMENT_*` admin/service tokens, never the
  normal internal API token.
- World Cup prediction HTTP requests return HTTP 410 with
  `WORLD_CUP_PREDICTIONS_API_FROZEN` before route auth runs.

## Working Rules

- Keep HTTP dispatch in `routes/server.js`; keep table SQL in the route
  repository that owns it or a dedicated service such as match media or
  management.
- Put domain validation and business rules in `services/`. Return typed result
  objects (`{ ok, code, data }`) and let `server.js` choose the HTTP status.
- Use the shared `db` pool. Use a dedicated client only for a transaction.
- Do not expose raw database rows or platform `user_id` values on public routes.
- `DATABASE_URL` is mandatory. Use PostgreSQL table `storage` only; never add a
  JSON file fallback.
- `ai-service.js` is optional. Guard its return values and keep normal match
  behavior working without `GEMINI_API_KEY`.
- Add focused route/service tests for every auth, projection, payment, or storage
  change. Run `yarn test`, `yarn lint`, `yarn format:check`, and
  `git diff --check`.

## Bot Storage

Bot state is PostgreSQL-only. `readBotStorage` and `writeBotStorage` use the API
routes and database; there is no file-based state. Back up PostgreSQL before
risky state changes. See [docs/DATABASE_SETUP.md](../docs/DATABASE_SETUP.md).
