# Database setup

PostgreSQL is the only persistent store. `DATABASE_URL` is mandatory. There is
no JSON-file fallback for bot state, reads, writes, resets, or imports.

## Fresh database

For a new, empty Supabase or PostgreSQL project, run
[`api/db/postgres-schema.sql`](../api/db/postgres-schema.sql) once in the SQL
editor. It creates the full schema in one transaction. Do not run it against a
database that already has these tables; it is a fresh-schema script, not a
migration tool.

## Existing database

Set `DATABASE_URL` in the root `.env`, then run:

```sh
yarn init-db
```

This checks the connection and safely ensures runtime tables, columns, and
indexes with idempotent checks. Run it before starting a new deployment. It does
not replace a planned data migration.

## Connection and TLS

The API and bot-controls pools share `api/db/managed-connection.js`:

- outside production, PostgreSQL defaults apply;
- in production, TLS verifies the server certificate by default;
- a `sslmode` in `DATABASE_URL` remains authoritative for the connection. Use
  `sslmode=no-verify` only for an explicitly trusted host that cannot provide a
  valid certificate.

Supabase’s public certificate chain works with the verified default. Do not
disable certificate verification globally to work around one host.

## What PostgreSQL stores

| Group               | Tables                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| Bot state           | `storage`; `current_match` receives a compatibility copy of active vote state                      |
| Players and matches | `players`, `matches`, `match_players`, `match_player_stats`                                        |
| Payments            | `payment_accounts`; active payment state lives in `storage.paymentSession`                         |
| Zalo                | `zalo_announcement_subscriptions`, announcement/delivery tables, greeting claims, `webhook_events` |
| World Cup           | Prediction tables remain, but the HTTP API is frozen at 410                                        |

Completed payment sessions are append-only summaries in
`public.payment_sessions`, with player and review JSON snapshots. They are
written by the admin `complete` action only after every player is paid. The
archive insert and the `storage` update that clears `paymentSession` and writes
`completedPaymentMarker` share one locked transaction, so both commit or both
roll back.

Next-match state is read and written only through PostgreSQL table `storage`.
An empty table returns default state without importing a legacy JSON file.
Database failures return an error; they never fall back to a file.

## Bot state

The bot calls the API to read, save, and reset bench, teams, venue, fees, and
votes. Missing or blank `DATABASE_URL` logs a clear error and fails the
operation. The legacy `current_match` table receives a copy of active vote state
for compatibility but is not the source for bot-state reads.

## Backups and safety

Before any risky schema or state change:

1. Confirm the target database and environment.
2. Back up PostgreSQL, including `storage` and `current_match`.
3. Test the change on a copy.
4. Restore the backup if the change causes data loss.

`yarn drop-db` is destructive. Use it only for a confirmed development
database; never use it as a production setup step.

## Related guides

- [ARCHITECTURE.md](ARCHITECTURE.md) for process and storage boundaries.
- [DEPLOYMENT.md](DEPLOYMENT.md) for backup and release order.
- [ADMIN_PANEL.md](ADMIN_PANEL.md) for the separate settings database.
