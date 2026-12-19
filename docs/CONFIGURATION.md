# Configuration

Every environment owns one root `.env` file. Runtime commands load it directly;
`ENV_FILE` is ignored and environment-suffixed files such as `.env.production`
are not supported. `NODE_ENV` may describe runtime behavior, but it never selects
the env file.

`yarn setup` creates the file safely. To create it manually:

```bash
cp .env.example .env
```

## Ownership

| Owner                     | Settings                                                                         |
| ------------------------- | -------------------------------------------------------------------------------- |
| API and bot environment   | Database, internal auth, Telegram/Zalo fallbacks, image storage, payments        |
| Zalo webhook environment  | Zalo webhook token/secret, API base URL, internal API token                      |
| Admin panel backend       | Management database, encryption key, management tokens                           |
| Admin panel web app       | Its own login/session settings in the separate repository                        |
| Admin panel managed store | Telegram/Zalo settings, routing, greetings, maintenance, selected runtime values |

The authoritative split is in [ADMIN_PANEL.md](ADMIN_PANEL.md). Payment,
private QR, TypeSafe/Jev, Messenger, and bot-control timeout values are
deployment-owned. `.env.example` keeps safe placeholders for all of them.

### BOT section

Contains Telegram credentials and group topics, Zalo credentials and webhook
settings, Messenger MVP credentials, and optional TypeSafe keys. When
`MANAGEMENT_BOOTSTRAP=true`, managed Telegram/Zalo values may override the
startup fallbacks after the admin panel backend connects.

### API section

Contains the API listener, shared internal authentication, maintenance mode,
required database, optional image storage, allowed web origins, payment
settings and admin panel backend settings. `DATABASE_URL` is mandatory.

`BOT_API_BASE_URL` is the main bot-to-API address. `API_INTERNAL_URL`,
`API_BASE_URL`, and `API_URL` remain supported fallbacks for existing
deployments. `WEB_UI_URL` and `ADMIN_UI_URL` both add allowed browser origins.

### Image storage

For uploads, configure the [storage settings](../.env.example) in the API
environment. The [image service](../api/services/zalo-image-storage-service.js)
expects an HTTPS base URL with compatible `/storage/v1` bucket and object
endpoints. Keep the service key on the API. Use separate buckets for public
announcements and private payment QR images.

## Database TLS

Production PostgreSQL connections verify TLS by default through
`api/db/managed-connection.js`. A `sslmode` in `DATABASE_URL` stays authoritative.
Use `sslmode=no-verify` only for an explicitly trusted host without a valid
certificate. See [DATABASE_SETUP.md](DATABASE_SETUP.md).

## Payments and private QR

Payment settings are deployment-owned:

```text
PAYMENT_WEBHOOK_SECRET
PAYMENT_BANK_BIN
PAYMENT_ACCOUNT_NUMBER
PAYMENT_ACCOUNT_NAME
PAYMENT_TELEGRAM_TIMEOUT_MS
PAYMENT_ZALO_TIMEOUT_MS
```

The active `payment_accounts` database row takes precedence over the three bank
fallback variables. The [private QR bucket](../.env.example) defaults to
`vietqr-payments`. If the API cannot create the bucket or sign a link, Zalo
falls back to text details. See [payment setup](PAYMENT_QR_AND_WEBHOOK.md).

## Integration keys

- `TYPESAFE_API_KEY` enables Telegram Jev actions and Zalo natural poll replies.
  Set `TELEGRAM_JEV_ENABLED=false` or `ZALO_JEV_ENABLED=false` to disable one
  platform without removing the key.
- `TELEGRAM_JEV_SANDBOX=true` adds readable Jev decision logs.
- `GEMINI_API_KEY` is optional and only enables match commentary. There are no
  standalone AI commands.
- Messenger values are for the local MVP only; the callback URL is configured in
  Meta settings, not by an environment variable.

## Maintenance mode

Set these in the environment that serves the bot/API:

```text
MAINTENANCE_MODE=true
MAINTENANCE_UNTIL=2026-10-02 12:00
```

The bot replies with a maintenance message. Health, status, settings, management,
bot-controls, and the payment webhook remain reachable so operators and
monitoring can recover the service.

## Database checks

```bash
yarn init-db
```

Use `api/db/postgres-schema.sql` once for a fresh database. `yarn drop-db` is
destructive and only for a confirmed development database. See
[DATABASE_SETUP.md](DATABASE_SETUP.md).

## Admin panel access

The admin panel web app has its own login settings. Do not put
`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, or `VIEWER_PASSWORD` in this
repository’s `.env`. The management backend reads `MANAGEMENT_*` values from its
own host environment. See [ADMIN_PANEL.md](ADMIN_PANEL.md).

`INTERNAL_API_AUTH_TOKEN` must be private in production. The API refuses to
start with it missing or set to a public example value. Never commit `.env`.
