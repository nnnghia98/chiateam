# Deployment

Run the [HTTP API](../api/index.js) and [Telegram bot](../bot/index.js) as
separate Node.js processes. The bot needs a reachable API and the API needs
PostgreSQL. Enable only the chat webhooks you use.

## Environment ownership

| Component    | Settings                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| HTTP API     | `DATABASE_URL`, internal API token, image storage, payment settings and credentials for chat notifications |
| Telegram bot | Bot token, admin and topic IDs, API address and internal API token, optional Zalo broadcast credentials    |
| Zalo webhook | Zalo credentials, webhook secret, API address and internal API token                                       |

Use a single root `.env` for processes sharing one checkout. When running
processes separately, supply each with the settings it needs. The API and its
trusted clients share `INTERNAL_API_AUTH_TOKEN`. Only the payment sender and
the API need `PAYMENT_WEBHOOK_SECRET` for incoming transfers.

Each process reads its [configuration](CONFIGURATION.md) at startup. Restart
the affected process after changing its environment.

## Release order

1. Record the current release and back up PostgreSQL. Verify the backup.
2. Install dependencies with `yarn install --frozen-lockfile` using Node.js 22
   and Yarn 1. Follow [Database setup](DATABASE_SETUP.md) for schema changes.
3. Start or restart the API with `yarn api`. Check `GET /healthz` before
   updating any clients.
4. Start or restart the bot with `yarn bot`. Run one polling process per
   Telegram token.
5. Update any webhook handlers, then run the smoke checks below.

The API goes first because new commands may depend on new routes. The scripts
write to `logs/api.log` and `logs/bot.log`. To check the default local API,
run `curl -fsS http://127.0.0.1:8787/healthz`.

## Zalo webhook

Route HTTPS requests for `/webhook/zalo` to
[the webhook handler](../api/zalo-webhook.mjs). Alternatively, run the
[standalone server](../api/zalo-webhook-server.js) with `yarn zalo-webhook`.

- Set `ZALO_BOT_TOKEN` and `ZALO_WEBHOOK_SECRET`. The secret must match the
  one registered with Zalo.
- Set `BOT_API_BASE_URL` to the HTTPS address of the HTTP API and
  `INTERNAL_API_AUTH_TOKEN` to its internal token. Keep this token distinct
  from the webhook secret.
- Check `GET /webhook/zalo` for the handler or `GET /health` for the standalone
  server. Both return JSON with `ok: true`.
- Stop local Zalo polling before registering the stable callback URL.
  Follow the [Zalo setup guide](ZALO_ADAPTER.md) to register and verify it.

## Rollback

1. Confirm that the previous release can read the current schema. Restore the
   backup only if required, accounting for writes since the backup.
2. Restore the previous release and run `yarn install --frozen-lockfile`.
3. Restart the API, check `/healthz`, then restart the bot.
4. Restore affected webhook handlers at their existing URLs. Verify the health
   responses and a private Zalo `help` (or `"Hướng dẫn"`) reply. If
   subscription handling changed, test `subscribe` (`"Đăng ký nhận thông báo"`)
   and `unsubscribe` (`"Ngừng nhận thông báo"`) with a test account.
5. Repeat the smoke checks. Keep the backup until the release is verified.

## Database backup

Take a backup before schema changes or risky state operations. Use the database
provider’s backup feature or `pg_dump` with the production connection string
from a protected shell. Store backups outside the repository and verify that
they restore before relying on them.

The API and bot must not fall back to JSON files when PostgreSQL is unavailable.
See [DATABASE_SETUP.md](DATABASE_SETUP.md).

## Smoke checks

1. `GET /healthz` returns `ok`.
2. Telegram `/start` returns the current help and menu.
3. Read-only `/bench`, `/team`, and `/thanhtoan` return current data.
4. A Zalo private `help` (or `"Hướng dẫn"`) message receives the keyword help
   reply (and an unmatched private message like `Hi` also returns the help menu
   when Jev is OFF).
5. If payments changed, test a QR and a synthetic transfer in an isolated
   environment with test accounts.
6. Check the API and bot logs for startup errors, authentication failures, or
   repeated reconnect loops.

## Notes

- The Messenger webhook is a local prototype.
- Do not add hostnames, tokens, account numbers, or personal data to this file.
