# ChiaTeam Bot

Bot and HTTP API for organising weekly amateur football sessions: signups,
bench and team shuffling, venue and fee tracking, attendance votes, player
registration, match history, and match-fee payments.

- Platforms: Telegram (primary), Zalo, and a local Messenger MVP.
- Storage: PostgreSQL, for example Supabase. There is no file-based state.
- One installation manages one football community.
- Bot replies are in Vietnamese and fees are in VND.

The admin panel web app is a separate `chiateam-admin` repository. The API and
admin panel backend in this repository serve it.

## Architecture

The production topology is:

| Host                  | Component                            | Runtime                            |
| --------------------- | ------------------------------------ | ---------------------------------- |
| Vultr VPS             | Telegram bot `chiateam-bot`          | systemd, `yarn bot`                |
| Vultr VPS             | HTTP API `chiateam-api`              | systemd, `yarn api`                |
| Vercel                | Zalo webhook `chiateam-zalo-webhook` | `api/zalo-webhook.mjs`             |
| PostgreSQL / Supabase | Match, payment, and bot state        | Managed database                   |
| Separate host         | Admin panel web app and backend      | `chiateam-admin` plus `yarn admin` |

An iOS Shortcut forwards TPBank transfer notifications to the API payment
webhook. Active match payment lists survive `/reset` and are archived to
`public.payment_sessions` once everyone has paid and an admin marks the session
done in `/thanhtoan`. Zalo `/qr` images are served through short-lived signed
URLs from a private Supabase bucket (`vietqr-payments` by default). Zalo
polling (`yarn zalo`) is a local development option; production uses the Vercel
webhook. Messenger is an undeployed local MVP.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the process and data-flow
map.

## Quick start

You need Node.js 22, Yarn 1, and a PostgreSQL database.

```bash
yarn setup        # creates .env from .env.example and installs dependencies
```

Add your own values to `.env`, then create the tables and start the local
services:

```bash
# fresh database: run api/db/postgres-schema.sql once, then
yarn init-db      # verify the connection and runtime tables
yarn api          # API on :8787
yarn bot          # Telegram bot
```

Run `yarn api` and `yarn bot` in separate terminals. Each prints to its own
terminal and appends to `logs/api.log` or `logs/bot.log`. For Zalo, use the
Vercel webhook in production or `yarn zalo` for local polling only; the two
modes cannot run together. Messenger is webhook-only and not production-ready.

See [docs/DATABASE_SETUP.md](docs/DATABASE_SETUP.md) for database details and
[docs/CONFIGURATION.md](docs/CONFIGURATION.md) for environment behavior.

## Common commands

| Command             | What it does                                           |
| ------------------- | ------------------------------------------------------ |
| `yarn api`          | Start the API (default `:8787`), log in `logs/api.log` |
| `yarn bot`          | Start the Telegram bot, log in `logs/bot.log`          |
| `yarn admin`        | Start the admin panel backend                          |
| `yarn zalo`         | Start Zalo long polling for local development          |
| `yarn zalo-webhook` | Start the local Zalo webhook server                    |
| `yarn init-db`      | Check the database and runtime tables                  |
| `yarn test`         | Run the test suite                                     |
| `yarn lint`         | Run ESLint                                             |
| `yarn format:check` | Check Prettier formatting                              |
| `yarn format`       | Apply Prettier formatting                              |

Check that the API is up with `curl http://localhost:8787/healthz`.

## Project layout

```text
bot/                 Telegram bot runtime and retained legacy handlers
core/                Platform-independent command contracts and football rules
platforms/           Thin platform input/output adapters
runtime/             Shared command wiring and repository adapters
api/                 HTTP API, routes, domain services, and admin backend
api/db/              Database connection, schema, and verification scripts
config/              Shared environment and maintenance-mode config
docs/                Architecture, deployment, API, and integration guides
Dockerfile           Container image for the API or bot process
```

Entrypoints: `bot/index.js` (Telegram bot), `api/index.js` (HTTP API),
`api/messenger-webhook.mjs` and `api/zalo-webhook.mjs` (webhook handlers),
`api/management-index.js` (admin backend), and `config/load-env.js` (loads the
root `.env`).

## Configuration

All runtime settings come from one root `.env` file, described in
[.env.example](.env.example). Some bot and Zalo settings can be managed by the
admin panel when `MANAGEMENT_BOOTSTRAP=true`; payment, private QR, and TypeSafe
settings stay deployment-owned. See [docs/ADMIN_PANEL.md](docs/ADMIN_PANEL.md)
for the split.

In production, `INTERNAL_API_AUTH_TOKEN` must be a private random value; the API
refuses to start with it missing or set to a public example value. Never commit
`.env`, tokens, database credentials, or database files.

## Deployment

The bot and API run under systemd on a Vultr VPS. The Zalo webhook runs as a
Vercel function. PostgreSQL is backed up before risky rollouts. See
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for deploy order, health checks,
rollback, and environment ownership.

## Documentation

| Topic                                                 | Guide                                                            |
| ----------------------------------------------------- | ---------------------------------------------------------------- |
| Architecture and data flow                            | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)                     |
| Deployment and rollback                               | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)                         |
| Commands and Telegram menu                            | [docs/BOT_COMMANDS.md](docs/BOT_COMMANDS.md)                     |
| HTTP API and authentication                           | [docs/API.md](docs/API.md)                                       |
| Environment settings                                  | [docs/CONFIGURATION.md](docs/CONFIGURATION.md)                   |
| Admin panel and managed settings                      | [docs/ADMIN_PANEL.md](docs/ADMIN_PANEL.md)                       |
| Database setup and backups                            | [docs/DATABASE_SETUP.md](docs/DATABASE_SETUP.md)                 |
| VietQR, TPBank webhook, Telegram/Zalo payment notices | [docs/PAYMENT_QR_AND_WEBHOOK.md](docs/PAYMENT_QR_AND_WEBHOOK.md) |
| Zalo adapter and webhook                              | [docs/ZALO_ADAPTER.md](docs/ZALO_ADAPTER.md)                     |
| Zalo subscriber broadcasts                            | [docs/ZALO_BROADCAST.md](docs/ZALO_BROADCAST.md)                 |
| Messenger local MVP                                   | [docs/MESSENGER_ADAPTER.md](docs/MESSENGER_ADAPTER.md)           |
| Telegram mentions and Jev actions                     | [docs/TELEGRAM_JEV.md](docs/TELEGRAM_JEV.md)                     |
| Adapter development                                   | [docs/ADAPTER_DEVELOPMENT.md](docs/ADAPTER_DEVELOPMENT.md)       |
| Troubleshooting                                       | [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)               |
| Release checklist                                     | [docs/RELEASE.md](docs/RELEASE.md)                               |

## Contributing and security

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Pull
requests run lint, the format check, and the tests. Report security problems
privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
