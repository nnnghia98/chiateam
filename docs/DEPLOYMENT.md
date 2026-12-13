# Deployment

Production runs on two hosts:

| Host          | Component               | Runtime                         |
| ------------- | ----------------------- | ------------------------------- |
| Vultr VPS     | `chiateam-api`          | systemd, Node.js 22, `yarn api` |
| Vultr VPS     | `chiateam-bot`          | systemd, Node.js 22, `yarn bot` |
| Vercel        | `chiateam-zalo-webhook` | `api/zalo-webhook.mjs`          |
| Separate host | `chiateam-admin`        | Separate admin panel repository |

PostgreSQL may be Supabase or another managed PostgreSQL service. Railway is no
longer part of the deployment.

## Environment ownership

| Setting group                                                          | Owner                                       |
| ---------------------------------------------------------------------- | ------------------------------------------- |
| Telegram, Zalo, bot ownership, chat/topic IDs                          | Vultr `.env`, optional admin panel override |
| `DATABASE_URL`, Supabase keys, payment bank fallback, payment timeouts | Vultr `.env`                                |
| `INTERNAL_API_AUTH_TOKEN`, `PAYMENT_WEBHOOK_SECRET`                    | Shared secret on Vultr and Vercel           |
| Zalo webhook secret and `BOT_API_BASE_URL`                             | Vercel project environment                  |
| `MANAGEMENT_*` database, encryption key, and service tokens            | Deployment host and admin panel backend     |
| `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, admin app origins            | Separate `chiateam-admin` repository        |

Admin-managed and deployment-owned settings are listed in
[ADMIN_PANEL.md](ADMIN_PANEL.md). Never put real values in documentation.

## Deploy order

1. Back up PostgreSQL.
2. Apply database changes with `yarn init-db` if the release requires them.
3. Deploy and restart the API.
4. Deploy and restart the Telegram bot.
5. Deploy the Zalo webhook on Vercel.
6. Run the smoke checks below.

Deploying the API first keeps bot storage and payment routes compatible while
the bot restarts.

## Vultr VPS

Use one project checkout and one root `.env` for both services. Node.js 22 and
Yarn 1 are required.

### Update and restart

```bash
cd <project-directory>
git pull --ff-only
yarn install --frozen-lockfile
yarn init-db
sudo systemctl restart chiateam-api
sudo systemctl restart chiateam-bot
```

Restart the API before the bot. Do not run two Telegram polling processes.

### Service checks

```bash
sudo systemctl status chiateam-api chiateam-bot
sudo journalctl -u chiateam-api -n 100 --no-pager
sudo journalctl -u chiateam-bot -n 100 --no-pager
curl -fsS http://127.0.0.1:8787/healthz
```

`yarn api` and `yarn bot` write `logs/api.log` and `logs/bot.log` when started
through the project scripts.

### Rollback

1. Confirm the previous release commit and whether it needs a database rollback.
2. Restore the database backup if the release changed data.
3. Check out the previous known-good commit.
4. Run `yarn install --frozen-lockfile`.
5. Restart the API, then the bot.
6. Confirm `/healthz` and one read-only command such as `/start`.

Do not roll back the database unless the previous release requires it. Keep the
backup until the new release is verified.

## Vercel Zalo webhook

The Vercel project builds the repository root and exposes
`api/zalo-webhook.mjs`. `vercel.json` rewrites `/webhook/zalo` to that function.
It is a separate function from the Vultr API.

### Environment

Set these in the Vercel project for Production:

- `ZALO_BOT_TOKEN`
- `ZALO_WEBHOOK_SECRET`
- `BOT_API_BASE_URL` (`https://<api-host>`)
- `INTERNAL_API_AUTH_TOKEN`
- Optional: `TYPESAFE_API_KEY`, `TYPESAFE_MODEL`, `ZALO_JEV_ENABLED`

The webhook secret must match the secret registered with Zalo. The internal API
token must match the Vultr API. Do not reuse one secret for both.

### Deploy

Deploy through the Vercel dashboard or the project’s normal Git integration.
After deployment:

```bash
curl -fsS https://<webhook-host>/webhook/zalo
```

The expected response is JSON with `ok: true` and `service: "zalo-webhook"`.
Register the stable production URL with `yarn zalo:webhook:set`; never register a
preview URL. Polling and webhook delivery cannot run at the same time.

### Rollback

Promote the previous Vercel deployment, then confirm:

- the production URL still responds;
- one Zalo private message receives a reply;
- `/subscribe` and `/unsubscribe` behave correctly.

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
4. A Zalo private `/start` receives a reply.
5. If payments changed, request one test QR and send one synthetic webhook with
   a placeholder memo.
6. Check the API and bot logs for startup errors, authentication failures, or
   repeated reconnect loops.

## Notes

- Keep the Vultr API behind HTTPS before configuring the Vercel webhook.
- Keep the admin panel web app on its own repository and environment.
- Messenger webhook code is a local MVP and is not part of this deployment.
- Do not add hostnames, tokens, account numbers, or personal data to this file.
