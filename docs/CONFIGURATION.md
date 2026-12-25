# Configuration

Each process reads its environment at startup. A single root `.env` supplies
any missing values. `ENV_FILE` and `NODE_ENV` never select a different file.
Restart the affected process after changing its configuration.

`yarn setup` creates the file safely. To create it manually:

```bash
cp .env.example .env
```

## Environment variables

[The example file](../.env.example) groups variables by process. For separate
deployments, see [Environment ownership](DEPLOYMENT.md#environment-ownership).

### BOT section

Configure chat credentials, topic IDs and optional text actions here.

- Telegram uses `CHAT_ID` and the thread IDs to choose where to send replies.
  Use `TELEGRAM_CHANNEL_ROUTING` for [custom routes](../platforms/telegram/channel-routing.js).
- `TELEGRAM_COMMAND_RULES` and `ZALO_COMMAND_RULES` take JSON objects keyed by
  command name. For example, `{"team":{"enabled":false}}` disables `/team`
  on the selected platform.
- Set `ZALO_GREETING_ENABLED=false` to disable automatic greetings or customise
  the message with `ZALO_GREETING_TEXT`. See [Bot commands](BOT_COMMANDS.md).

### API section

Contains the API listener, shared internal authentication, maintenance mode,
the required PostgreSQL connection (`DATABASE_URL`), optional image storage,
browser access and payment credentials. Set `DEBUG_LOGGING=false` to turn off
HTTP request logs.

`BOT_API_BASE_URL` is the main bot-to-API address. `API_INTERNAL_URL`,
`API_BASE_URL`, and `API_URL` remain supported fallbacks for existing
deployments. Use `WEB_UI_URL` to allow an additional browser origin.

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

- `TYPESAFE_API_KEY` provides credentials for TypeSafe Jev. Both platforms
  default to off in `config/jev-toggle.js`; set `TELEGRAM_JEV_ENABLED=true` or
  `ZALO_JEV_ENABLED=true` (alongside `TYPESAFE_API_KEY`) to opt in per platform.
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

The bot replies with a maintenance message. Health, status, bot controls and
the payment webhook remain reachable. Set `MAINTENANCE_MODE=false` and restart
the API and bot to resume normal operation.

## Database checks

```bash
yarn init-db
```

Use `api/db/postgres-schema.sql` once for a fresh database. `yarn drop-db` is
destructive and only for a confirmed development database. See
[DATABASE_SETUP.md](DATABASE_SETUP.md).

## Internal API authentication

`INTERNAL_API_AUTH_TOKEN` must be private in production. The API refuses to
start with it missing or set to a public example value. Never commit `.env`.
