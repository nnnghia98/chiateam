# Contributing

Thank you for helping improve chiateam.

## Local setup

Use Node.js 22, Yarn 1 and a development PostgreSQL database. The bot replies
in Vietnamese and displays fees in VND.

1. Run `yarn setup` to install dependencies and create the root `.env` from
   [the example](.env.example). The script preserves any existing `.env`.
2. Set your local values using [Configuration](docs/CONFIGURATION.md). Keep
   tokens, passwords and database URLs out of Git. Use one root `.env` per
   environment.
3. For an empty database, apply [the schema](api/db/postgres-schema.sql) once.
   Run `yarn init-db` to check the connection and runtime tables. For an
   existing database, follow [Database setup](docs/DATABASE_SETUP.md).
4. Start the HTTP API with `yarn api`. Check the default endpoint with
   `curl -fsS http://localhost:8787/healthz`, then run `yarn bot` in another
   terminal. The scripts also write to `logs/api.log` and `logs/bot.log`.

Use `yarn admin` for the [admin panel backend](docs/ADMIN_PANEL.md).
For [Zalo development](docs/ZALO_ADAPTER.md), choose either `yarn zalo` for
polling or `yarn zalo-webhook` for webhook delivery.

Before changing behaviour, read the [system design](README.md), the relevant
[guides](docs/ARCHITECTURE.md#guides) and the [deployment order](docs/DEPLOYMENT.md).

## Changes

1. Create a branch for your work.
2. Keep changes small and focused.
3. Keep platform-independent behavior in `core/` when possible. Keep adapter
   code in `platforms/`.
4. Add or update tests for behavior changes.
5. Run `yarn lint`, `yarn format:check` (fix with `yarn format`), and
   `yarn test`, plus any focused checks that apply to your change. The same
   checks run on every pull request. Test live integrations only with safe
   test data.
6. Update documentation when setup, commands, routes, settings, or deployment
   behavior changes. Keep the README and [guide index](docs/ARCHITECTURE.md#guides)
   current and remove links to retired docs.

Use clear commit messages in this form:

```text
type(scope): short description
```

Examples: `feat(bot): add command`, `fix(api): validate input`.

## Pull requests

Describe what changed, why it changed, and how you tested it. Mention any
environment variables or deployment steps that are needed. A maintainer will
review the change before it is merged.
