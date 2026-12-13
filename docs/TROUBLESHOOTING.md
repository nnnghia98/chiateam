# Troubleshooting

## Bot or API does not start

- Check the root `.env` and `DATABASE_URL`; run `yarn init-db` if needed.
- Confirm `INTERNAL_API_AUTH_TOKEN` is private in production. The API refuses to
  start with a missing or public example value.
- On the VPS check `systemctl status chiateam-api chiateam-bot` and read
  `journalctl -u chiateam-api` or `journalctl -u chiateam-bot`.
- Do not start a second Telegram polling process while the systemd service runs.
- `yarn api` and `yarn bot` append to `logs/api.log` and `logs/bot.log`.

## State or votes look wrong

- Confirm the bot and API point at the same `BOT_API_BASE_URL` and use the same
  `INTERNAL_API_AUTH_TOKEN`.
- Inspect PostgreSQL table `storage`; it is the only persistent bot state.
- There is no storage-file fallback. If `DATABASE_URL` is wrong, fix it and
  restart; do not create a JSON file.
- Back up PostgreSQL before repairing state or resetting a live match.

## Zalo messages are not delivered

- Production uses the Vercel `chiateam-zalo-webhook` function; the Vultr bot
  process does not receive Zalo events directly.
- Webhook and long polling cannot run at the same time. For local polling,
  remove the webhook with `yarn zalo:webhook:delete`, then run `yarn zalo`.
- Check `yarn zalo:webhook:info`, the HTTPS URL, and `ZALO_WEBHOOK_SECRET`.
- Confirm the Vercel webhook can reach `BOT_API_BASE_URL` and that
  `INTERNAL_API_AUTH_TOKEN` matches the Vultr API.
- A 401 from the broadcast preflight means Zalo rejected `ZALO_BOT_TOKEN` on the
  Telegram bot service. Use the working token; the Vercel token alone does not
  configure Telegram-side broadcasts.
- Each recipient must send `/subscribe` in a private Zalo chat. Check
  `/zalosay status DRAFT_ID` after partial failures; do not resend the whole
  announcement blindly.

## Zalo `/qr` sends no photo

- `/qr` returns only the requesting user's own QR. If the user is not linked,
  expect a clean not-found message.
- `SUPABASE_QR_STORAGE_BUCKET` must be private. If the bucket is public,
  unavailable, or the service role cannot sign, the API returns no photo and
  Zalo falls back to text payment details.
- Verify `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` on the Vultr API. The
  bucket can be created automatically only when the service role permits it.
- Confirm the QR is still within its 5-minute signed-URL lifetime. Generate a
  fresh `/qr` after expiry.
- Check that the session is current, the player is unpaid, and the bank account
  is configured.

## Payment webhook is rejected

- `503 WEBHOOK_NOT_CONFIGURED`: set `PAYMENT_WEBHOOK_SECRET` on the API host.
- `401 UNAUTHORIZED`: send the same secret as `X-Webhook-Secret` or
  `Authorization: Bearer`. Authentication happens before the body is read.
- `400 INVALID_PAYLOAD`: check that the Shortcut sends JSON with `text` (or the
  supported notification fields). See
  [PAYMENT_QR_AND_WEBHOOK.md](PAYMENT_QR_AND_WEBHOOK.md).
- `ignored` for a non-`chiateam` memo is expected; personal transfers are
  intentionally ignored.
- If a transfer goes to review, inspect `/thanhtoan` and assign or dismiss it
  there.

## Telegram payments or checklist do not update

- `TELEGRAM_BOT_TOKEN` must be available to the API process, not only the bot.
- Check `ANNOUNCEMENT_THREAD_ID` and the configured Telegram destination.
- A missing topic can cause a thread error; the notifier retries without
  `message_thread_id`.
- If the payment session is stale, an admin must refresh it from `/thanhtoan`.

## A command is missing or denied

- Check `core/commands/command-manifest.js` and
  `runtime/create-zalo-command-definitions.js`.
- Check the platform permission policy and configured admin IDs.
- `/zalosay` is admin-only. Zalo intentionally does not register `/addme` or
  `/chiateam`.
- Messenger is a local MVP and exposes only its six read/vote commands.

## Admin panel Apply does not take effect

- Confirm the service started with `MANAGEMENT_BOOTSTRAP=true` and can reach
  `MANAGEMENT_API_URL`.
- A service that fell back to the root `.env` does not acknowledge Apply. Restart
  it with the backend available.
- Match the applied version to the active version in the admin panel.
- See [ADMIN_PANEL.md](ADMIN_PANEL.md).

## Tests or formatting fail

```sh
yarn test
yarn lint
yarn format:check
git diff --check
```

Run the smallest failing test file alone. Do not use production tokens or
production state for tests.
