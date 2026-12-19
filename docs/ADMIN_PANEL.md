# Admin panel and managed settings

The admin panel is split in two:

- the **admin panel web app**, a separate `chiateam-admin` repository;
- the **admin panel backend**, `api/management-index.js`, started with
  `yarn admin` in this repository.

The backend stores versioned settings in its own PostgreSQL database. Match
data remains in the main PostgreSQL database and is never edited directly by the
web app.

## Services

| Service             | Command                                       | Required startup settings                                                                                 |
| ------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Admin panel backend | `yarn admin`                                  | `MANAGEMENT_DATABASE_URL`, `MANAGEMENT_ENCRYPTION_KEY`, `MANAGEMENT_ADMIN_TOKEN`, all five service tokens |
| Data API            | `yarn api`                                    | `MANAGEMENT_BOOTSTRAP=true`, the same `MANAGEMENT_DATABASE_URL` and encryption key                        |
| Telegram bot        | `yarn bot`                                    | `MANAGEMENT_BOOTSTRAP=true`, `MANAGEMENT_API_URL`, `MANAGEMENT_TELEGRAM_TOKEN`                            |
| Zalo polling        | `yarn zalo`                                   | `MANAGEMENT_BOOTSTRAP=true`, `MANAGEMENT_API_URL`, `MANAGEMENT_ZALO_POLLING_TOKEN`                        |
| Zalo webhook        | `yarn zalo-webhook` or `api/zalo-webhook.mjs` | `MANAGEMENT_BOOTSTRAP=true`, `MANAGEMENT_API_URL`, `MANAGEMENT_ZALO_WEBHOOK_TOKEN`                        |
| Admin panel web app | Its own repository                            | `MANAGEMENT_API_URL`, `MANAGEMENT_ADMIN_TOKEN`, `MANAGEMENT_ADMIN_SERVICE_TOKEN`, allowed origins         |

Use a separate random value for every management token. Reused tokens are
rejected. Never expose these tokens through browser environment variables.

The full service-token set is `MANAGEMENT_API_TOKEN`,
`MANAGEMENT_TELEGRAM_TOKEN`, `MANAGEMENT_ZALO_POLLING_TOKEN`,
`MANAGEMENT_ZALO_WEBHOOK_TOKEN`, and `MANAGEMENT_ADMIN_SERVICE_TOKEN`.

## Bootstrap behavior

- `.env.example` leaves managed startup off. Set
  `MANAGEMENT_BOOTSTRAP=true` only after the backend is ready.
- Stop unmanaged receivers when moving a service to managed startup.
- Telegram and API fall back to the root `.env` if settings cannot be loaded at
  startup, then stop checking for that process run. Restart to reconnect.
- A service that cannot renew its lease fails closed. Run one instance of each
  service unless the supervisor explicitly supports more.
- Standalone workers do not acknowledge Apply. Restart them to load a new
  version.

## Managed settings

The admin panel manages these groups. The exact catalog is in
`api/management/catalog.js`; the web app is the source of the current values.

| Group          | Settings                                                                                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Telegram       | `TELEGRAM_BOT_TOKEN`, `BOT_OWNER_ID`, `BOT_ADMIN_IDS`, `CHAT_ID`, `DEFAULT_THREAD_ID`, `MAIN_THREAD_ID`, `ANNOUNCEMENT_THREAD_ID`, `VIP_THREAD_ID`, `STATISTICS_THREAD_ID`, `TELEGRAM_CHANNEL_ROUTING`, `TELEGRAM_COMMAND_RULES`, `BOT_COMMAND_PREFIX`, `TELEGRAM_API_URL` |
| Zalo           | `ZALO_BOT_TOKEN`, `ZALO_BOT_OWNER_ID`, `ZALO_BOT_ADMIN_IDS`, `ZALO_MODE`, `ZALO_WEBHOOK_URL`, `ZALO_WEBHOOK_SECRET`, `ZALO_GREETING_ENABLED`, `ZALO_GREETING_TEXT`, `ZALO_COMMAND_RULES`, `ZALO_API_URL`                                                                   |
| Shared runtime | `INTERNAL_API_AUTH_TOKEN`, `DATABASE_URL`, [Image storage](../.env.example) URL, service key, avatar and announcement buckets, `GEMINI_API_KEY`, `MAINTENANCE_MODE`, `MAINTENANCE_UNTIL`, `DEBUG_LOGGING`, `NODE_ENV`, `ADMIN_UI_URL`, `WEB_UI_URL`, `ADMIN_API_URL`       |
| Management     | `MANAGEMENT_DATABASE_URL`, `MANAGEMENT_ENCRYPTION_KEY`, the six management tokens, `MANAGEMENT_API_URL`, `MANAGEMENT_PORT`, `MANAGEMENT_ALLOWED_ORIGINS`, `MANAGEMENT_ALLOWED_DATABASE_HOSTS`, `MANAGEMENT_BOOTSTRAP`, `BOT_CONTROLS_LEGACY_API`                           |
| Service ports  | `API_PORT`, `UI_API_PORT`, `PORT`, `ZALO_WEBHOOK_PORT`                                                                                                                                                                                                                     |

Some management values are bootstrap values. Changing them from the panel can
lock the backend out of its own store. Keep the encryption key outside the
database and in a recovery backup.

## Deployment-owned settings

These values stay in the host environment and are intentionally not managed by
the admin panel:

| Area                         | Settings                                                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment fallback and webhook | `PAYMENT_WEBHOOK_SECRET`, `PAYMENT_BANK_BIN`, `PAYMENT_ACCOUNT_NUMBER`, `PAYMENT_ACCOUNT_NAME`, `PAYMENT_TELEGRAM_TIMEOUT_MS`, `PAYMENT_ZALO_TIMEOUT_MS`   |
| Private QR storage           | [Private QR bucket name](../.env.example)                                                                                                                  |
| Natural-language actions     | `TYPESAFE_API_KEY`, `TYPESAFE_MODEL`, `TELEGRAM_JEV_ENABLED`, `TELEGRAM_JEV_SANDBOX`, `ZALO_JEV_ENABLED`                                                   |
| Bot-controls client          | `BOT_CONTROLS_TIMEOUT_MS`                                                                                                                                  |
| Messenger MVP                | `MESSENGER_PAGE_ID`, `MESSENGER_PAGE_ACCESS_TOKEN`, `MESSENGER_APP_SECRET`, `MESSENGER_VERIFY_TOKEN`, `MESSENGER_GRAPH_API_VERSION`, `MESSENGER_ADMIN_IDS` |

Payment values are deployment-owned because they are bank and webhook
credentials. The API environment controls the private QR bucket so its
access stays separate from public images. TypeSafe and Jev values are deployment-owned so an admin
panel outage cannot disable natural-language handling unexpectedly.

## Save, test, apply

1. Open `/bots` in the admin panel web app.
2. Edit a managed group.
3. Use **Test** for provider and destination checks where available.
4. Save a new snapshot.
5. Apply the snapshot to the target services.
6. Match the service’s reported applied version to the active version.
7. Exercise the affected command or delivery path.

Saving is not proof that a running service applied the change. Apply is a
separate step. A service running with a root-environment fallback cannot
acknowledge Apply; restart it with the backend available.

## Rollback and recovery

- Roll back to the previous settings snapshot, then Apply again.
- If the settings store or encryption key is lost, restore the matching
  database backup and the original key. A new unrelated key cannot decrypt old
  snapshots.
- Before changing the management database, stop the old API and back up both the
  management store and the main database.
- Database changes require a backup acknowledgement and a stopped old API before
  promotion.

## Security

- Keep `MANAGEMENT_ENCRYPTION_KEY` outside the management database.
- Use different values for every management token.
- Do not put tokens in browser-visible variables.
- Keep admin-panel login settings (`ADMIN_PASSWORD`,
  `ADMIN_SESSION_SECRET`) in the separate web app repository.
- See [DEPLOYMENT.md](DEPLOYMENT.md) for host-level placement and
  [CONFIGURATION.md](CONFIGURATION.md) for environment behavior.
