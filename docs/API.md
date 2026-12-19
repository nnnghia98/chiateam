# HTTP API

The API uses Node's built-in `http` module and PostgreSQL through `pg`. The full
router lives in `api/routes/server.js`.

## Authentication

| Mode                | Headers                                                          | Use                                             |
| ------------------- | ---------------------------------------------------------------- | ----------------------------------------------- |
| Public              | None                                                             | Health, public status, safe player/match reads  |
| Internal viewer     | `x-internal-api-auth: <token>`, `x-admin-role: viewer`           | Read settings, full bot state, full player rows |
| Internal admin      | `x-internal-api-auth: <token>`, `x-admin-role: admin`            | Mutations and payment/admin operations          |
| Trusted bot service | `x-internal-api-auth: <token>` with no role                      | Bot-controls runtime check, full player reads   |
| Payment webhook     | `X-Webhook-Secret: <secret>` or `Authorization: Bearer <secret>` | Incoming bank transfers                         |
| Management admin    | `x-management-admin-auth: <token>`                               | Admin panel backend snapshot and operations     |
| Management service  | `x-management-auth: <service-token>`                             | Runtime lease/report calls                      |

`INTERNAL_API_AUTH_TOKEN` must be private in production. Missing or public
example values stop the API at startup. Management tokens are separate and must
not be reused.

Public `GET /api/players` and `GET /api/players/:number` return only
`number`, `name`, `username`, and `avatar`. Authenticated callers receive full
rows. Authenticated full responses use `Cache-Control: no-store`.

`GET /api/bot-storage` requires viewer/admin auth and returns `Cache-Control:
no-store`; it is never public. Its POST/reset/sync routes require admin.

## Route matrix

### Public

| Method   | Path                                                  | Purpose                                        |
| -------- | ----------------------------------------------------- | ---------------------------------------------- |
| `GET`    | `/healthz`                                            | Plain-text health check                        |
| `GET`    | `/api/status`                                         | Process status and public settings             |
| `GET`    | `/api/players`                                        | Safe public roster fields                      |
| `GET`    | `/api/players/:number`                                | Safe public player fields                      |
| `GET`    | `/api/matches`                                        | Matches with player rosters; `limit`, `offset` |
| `GET`    | `/api/matches/:date`                                  | One match by `YYYY-MM-DD`                      |
| `GET`    | `/api/matches/by-id/:matchId/video-sources`           | Match video sources                            |
| `PUT`    | `/api/matches/by-id/:matchId/video-sources`           | Replace video sources                          |
| `GET`    | `/api/matches/by-id/:matchId/highlights`              | Match highlights                               |
| `POST`   | `/api/matches/by-id/:matchId/highlights`              | Create a highlight                             |
| `DELETE` | `/api/matches/by-id/:matchId/highlights`              | Delete all highlights                          |
| `PUT`    | `/api/matches/by-id/:matchId/highlights/:highlightId` | Update a highlight                             |
| `DELETE` | `/api/matches/by-id/:matchId/highlights/:highlightId` | Delete a highlight                             |

Match-media write routes currently have no internal auth check in the router.
Treat that as a review item before exposing new write clients. Their reads are
public.

All paths under `/api/world-cup-predictions` return HTTP 410
`WORLD_CUP_PREDICTIONS_API_FROZEN` before route auth runs. The database tables
and service code remain for historical data.

### Viewer or admin

Send `x-internal-api-auth` and a valid `x-admin-role`.

| Method | Path                    | Purpose                   |
| ------ | ----------------------- | ------------------------- |
| `GET`  | `/api/settings`         | Runtime settings snapshot |
| `GET`  | `/api/bot-storage`      | Full bot state, no-store  |
| `GET`  | `/api/players`          | Full player rows          |
| `GET`  | `/api/players/:number`  | Full player row           |
| `GET`  | `/api/payment-sessions` | Completed payment archive |
| `GET`  | `/api/2nikes`           | List 2Nike media          |
| `POST` | `/api/2nikes`           | Create a 2Nike entry      |

A trusted bot service token without a role may read full player rows and call the
bot-controls check route.

### Admin

Admin routes require `x-admin-role: admin` in addition to the internal token.

| Method   | Path                                   | Purpose                                             |
| -------- | -------------------------------------- | --------------------------------------------------- |
| `POST`   | `/api/settings`                        | Update runtime settings                             |
| `POST`   | `/api/players`                         | Create a player                                     |
| `PUT`    | `/api/players/:number`                 | Update name, username, or avatar                    |
| `POST`   | `/api/players/:number/avatar`          | Upload an avatar                                    |
| `DELETE` | `/api/players/:number`                 | Delete a player                                     |
| `POST`   | `/api/matches`                         | Create a match                                      |
| `PUT`    | `/api/matches/:date`                   | Update match fields                                 |
| `DELETE` | `/api/matches/:date`                   | Delete a match                                      |
| `GET`    | `/api/bot-controls`                    | Read platform command controls                      |
| `POST`   | `/api/bot-controls/:platform`          | Enable or pause commands                            |
| `POST`   | `/api/bot-storage`                     | Save bot state                                      |
| `POST`   | `/api/bot-storage/reset`               | Reset bot state                                     |
| `POST`   | `/api/bot-storage/sync`                | Sync bench from the active vote                     |
| `GET`    | `/api/payment-session`                 | Read the active payment session                     |
| `POST`   | `/api/payment-session`                 | Start, mark, assign, dismiss, post, QR, or complete |
| `POST`   | `/api/zalo-announcements/upload-image` | Upload an announcement image                        |
| `POST`   | `/api/zalo-announcements/:operation`   | Subscriber and broadcast operations                 |
| `POST`   | `/api/zalo-greetings/claim`            | Claim a one-time greeting                           |
| `POST`   | `/api/webhook-events/:operation`       | Claim, complete, or release a webhook event         |

`GET /api/payment-sessions` accepts `limit` (1–100, default 20) and `offset`
(default 0, capped at 10000), requires viewer or admin auth, and returns
archived sessions with `Cache-Control: no-store`.

`POST /api/payment-session` with `action: "complete"` or `"mark-done"` archives
a fully paid session. It requires admin auth and returns
`UNPAID_PLAYERS_REMAINING` with `{ data: { unpaidCount } }` when anyone still
owes. The archive insert and active-session clear run on one locked transaction;
a completed-roster marker prevents the same roster from being billed again until
reset or an explicit start.
See [PAYMENT_QR_AND_WEBHOOK.md](PAYMENT_QR_AND_WEBHOOK.md).

The `zalo-announcements` operations are `subscribe`, `unsubscribe`,
`refreshSubscriber`, `subscribers`, `prepare`, `content`, `claim`, `next`,
`record`, `finish`, `cancel`, and `status`. `webhook-events` operations are
`claim`, `complete`, and `release`.

`POST /api/bot-controls/:platform/check` is not an admin route. It accepts a
trusted bot service token without a role and a body containing only `mode`.

### Payment webhook

| Method | Path                          | Auth           |
| ------ | ----------------------------- | -------------- |
| `POST` | `/webhooks/payments/incoming` | Webhook secret |

The secret is checked with a timing-safe comparison before the JSON body is
read or parsed. Missing `PAYMENT_WEBHOOK_SECRET` returns `503`; a bad or missing
secret returns `401` without reading the payload. The endpoint accepts a JSON
body up to 1 MB. See [PAYMENT_QR_AND_WEBHOOK.md](PAYMENT_QR_AND_WEBHOOK.md).

### Management backend

| Path                                      | Auth                              |
| ----------------------------------------- | --------------------------------- |
| `/api/management` and `/api/management/*` | `x-management-admin-auth`         |
| `/api/management/runtime/:service`        | `x-management-auth` service token |

These routes return `Cache-Control: no-store`. They are served by
`api/management/routes.js` and documented operationally in
[ADMIN_PANEL.md](ADMIN_PANEL.md).

## Responses and errors

- JSON routes return JSON with an appropriate status. `/healthz` returns plain
  `ok`.
- `401` means missing or invalid internal authentication.
- `403` means the caller has a valid token but not the required admin role.
- `404` means an unknown route or record.
- `409` means a stale session, conflict, or state mismatch.
- `503` means webhook/storage/database configuration is unavailable.
- Payment webhook responses are `{ ok, matched, review, duplicate, ignored }`
  with an optional safe player summary.

## Optional Gemini commentary

If `GEMINI_API_KEY` is set, match responses can include a short Vietnamese
commentary generated by `api/services/ai-service.js`. It is optional; absence or
failure does not block match data. There are no standalone `/ai` or `/aichat`
commands.

## Related guides

- [ARCHITECTURE.md](ARCHITECTURE.md) for process boundaries.
- [DATABASE_SETUP.md](DATABASE_SETUP.md) for schema, backups, and TLS.
- [PAYMENT_QR_AND_WEBHOOK.md](PAYMENT_QR_AND_WEBHOOK.md) for payment flows.
- [ADMIN_PANEL.md](ADMIN_PANEL.md) for management routes and settings.
