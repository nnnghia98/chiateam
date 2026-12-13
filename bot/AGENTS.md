# Bot Agent Guide

This folder is the Telegram bot runtime.

The active runtime starts at [index.js](./index.js). There is no longer a live nested `bot/bot/` entrypoint.

## What Lives Here

- [index.js](./index.js)
  Main bot bootstrap. It loads env, creates shared runtime state, and registers commands.

- [telegram-client.js](./telegram-client.js)
  Telegram client creation and polling/webhook error wiring.

- Runtime state lives only in PostgreSQL table `storage`. `DATABASE_URL` is mandatory; never use a storage JSON file.

- `chamhet.db` is an ignored local legacy artifact, not tracked source. Do not recreate it or treat it as the active runtime database unless a task explicitly requires data recovery.

## Command Layout

Active commands are defined by `core/commands/command-manifest.js` and wired by
the shared runtime. The handlers under `commands/` remain for compatibility and
supporting utilities; they are not a second supported command registry.
`bot/commands/command-registry.js` was removed; the command filter reads the
manifest directly. Zalo definitions live in
`runtime/create-zalo-command-definitions.js` and include `/qr` for match-fee
payments. See [docs/BOT_COMMANDS.md](../docs/BOT_COMMANDS.md) for the complete
surface.

Use these folders as the first place to look:

- [commands/common](./commands/common)
  Shared callback handling and legacy command test coverage.

- [commands/bench](./commands/bench)
  Retained legacy bench handlers and their Telegram-shell tests.

- [commands/team](./commands/team)
  Retained legacy team handlers, pagination, and battle-tested formatting.

- [commands/management](./commands/management)
  Retained legacy venue, fee, and vote handlers with their tests.

- [commands/maintainance](./commands/maintainance)
  Maintenance-mode response text used by the top-level gate in the bot bootstrap.

New behavior belongs in `core/use-cases/` and the shared manifest, not in these legacy handler folders.

## Shared Utilities

- [utils/storage.js](./utils/storage.js)
  Shared mutable runtime state for bench, teams, costs, votes, and reset behavior. Treat PostgreSQL table `storage` as the only persistent state, keep next-match data there, and back up the database before risky changes.

- [utils/chat.js](./utils/chat.js)
  Message sending helpers.

- [utils/permissions.js](./utils/permissions.js)
  Permission and access checks.

- [utils/messages.js](./utils/messages.js)
  Shared user-facing text helpers.

- [utils/command-logger.js](./utils/command-logger.js)
  Global command logging hook.

- [utils/constants.js](./utils/constants.js)
  Shared constants.

- [utils/format.js](./utils/format.js), [utils/validate.js](./utils/validate.js), [utils/shuffle.js](./utils/shuffle.js), [utils/team-member.js](./utils/team-member.js)
  Reusable helpers that should be preferred over command-local copies.

## How To Work In This Folder

- Start shared behavior in `core/use-cases/`. Touch a retained legacy handler under `commands/` only when the change is specific to that Telegram shell.
- Check [index.js](./index.js) to see how that command receives state and shared dependencies.
- If a change touches bench/team/vote/cost state, inspect [utils/storage.js](./utils/storage.js) before editing command code.
- Reuse helpers from `utils/` instead of duplicating formatting, validation, or permission logic.
- For Telegram inline keyboards that list players or members, show at most 10 player/member buttons per page by default and add pagination controls when there are more.
- Do not add runtime writes to tracked files inside `bot/`. Persisted state belongs in the API storage service.
- Do not move next-match data out of PostgreSQL table `storage` unless the user explicitly approves that storage change.
