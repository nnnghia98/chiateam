# Agent Guide

## Related Changes

- For every requested change, search for related code and references before editing. Check callers, shared helpers, connected services, tests, settings, scripts, deployment files, examples, and documentation that may be affected.
- Update all affected parts within the requested scope as part of the same task. Follow the adapter independence rules below before changing another adapter.
- Keep the changes within the requested scope. Preserve unrelated work and existing connections unless the requested change requires updating them.
- After editing, check for stale references and run suitable checks. Report any affected part that could not be updated or verified.

## Project Map

- `bot/` is the Telegram bot process. The active command surface is
  `core/commands/command-manifest.js`; retained legacy handlers live under
  `bot/commands/{bench,team,management}` and are not a second registry.
- `core/` contains platform-neutral commands, football rules, and payment
  matching. `platforms/` contains thin Telegram, Zalo, and Messenger adapters.
- `runtime/` wires shared commands and repositories.
- `api/` contains the HTTP API and domain services. The API is the only
  PostgreSQL writer.
- `api/db/postgres-schema.sql` is the canonical fresh schema.
  `api/db/init-database.js` (`yarn init-db`) ensures existing runtime tables.
- `docs/` holds the baseline guides. Start with `docs/ARCHITECTURE.md`,
  `docs/DEPLOYMENT.md`, `docs/API.md`, and `docs/BOT_COMMANDS.md`.

## System design

- Keep the README focused on system design. Describe services by role throughout
  the docs and examples. Keep hosting providers and private infrastructure out.
- The Telegram bot polls for updates. The HTTP API handles match data and
  incoming payments. The Zalo webhook runs from `api/zalo-webhook.mjs`.
- PostgreSQL stores bot state. There is no file fallback.
- The API and bot processes read their configuration from the environment at startup.
- Messenger is a local prototype.

## Baseline Docs

- Human entry: `README.md`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`.
- Reviews: `docs/reviews/plain-language-code-review.md`.
- Operations: `docs/DATABASE_SETUP.md`,
  `docs/TROUBLESHOOTING.md`, `docs/RELEASE.md`.
- Interfaces: `docs/BOT_COMMANDS.md`, `docs/API.md`, `docs/CONFIGURATION.md`,
  `docs/PAYMENT_QR_AND_WEBHOOK.md`.
- Platforms: `docs/ZALO_ADAPTER.md`, `docs/ZALO_BROADCAST.md`,
  `docs/MESSENGER_ADAPTER.md`, `docs/TELEGRAM_JEV.md`,
  `docs/ADAPTER_DEVELOPMENT.md`.
- Folder guides: `api/AGENTS.md` and `bot/AGENTS.md`.
- Keep this map and the [guide index](docs/ARCHITECTURE.md#guides) current
  when adding or removing a doc.

## Verification

Run these before reporting a code or documentation change:

```bash
yarn test
yarn lint
yarn format:check
git diff --check
```

For documentation, also check relative links across all `.md` files. When a
route, command, environment setting, or deployment step changes, update the
matching baseline doc in the same change.

## Adapter Independence and Host Channel

- Telegram accepts only `/start` as a typed slash command. Use the reply keyboard and inline hub buttons for other actions, plus Jev natural language when enabled. Keep the same permission checks across all entry points. Jev defaults to **OFF** on both platforms in `config/jev-toggle.js` (`JEV_DEFAULTS = { telegram: false, zalo: false }`); opt in via `TELEGRAM_JEV_ENABLED=true` and `ZALO_JEV_ENABLED=true` (with `TYPESAFE_API_KEY`). Zalo also disables typed slash commands and defaults to exact match-word mode (`poll`, `1`/`0`, `dempoll`, `bench`, `team`, `team 3`, `qr`, `subscribe`, `unsubscribe`, `help`, plus Vietnamese aliases and plain-text QR follow-up replies), replying with the help menu on unmatched private messages (including disallowed `/slash` commands and free text).

- Each adapter (the code that connects one messaging platform to the bot) is standalone. A change to one adapter does not mean another adapter must change.
- Search related adapters to understand the impact, but keep edits within the requested adapter. If another adapter needs a change, tell the user first. Explain which adapter needs to change and why before editing it.
- Shared core, runtime, and data services may still be reused. Check their impact on all adapters and tell the user first if a shared change requires edits to another adapter.
- Keep cross-platform functions (functions that call another platform), such as `zalosay`, stable during adapter changes. Check both the calling adapter and the receiving adapter. Preserve the command, permissions, message delivery, and existing settings unless the user requests a change. Tell the user first if the work requires changing the connected adapter or the function's behavior.
- Telegram is the default main bot channel for the host. Zalo, Messenger, and other bots are secondary channels by default.
- The user can reconfigure the main and secondary channels. Respect the saved setting; do not force Telegram when the user has chosen another main channel.

## Telegram Menu

- Whenever you add a new Telegram command or action, ask the user whether to add it to the `/start` reply keyboard menu in `platforms/telegram/reply-keyboard.js`.

## Product Name

- Write the product name as **chiateam** in all product text and documentation.
- Keep existing API paths, environment variable names, headers, commands, and code identifiers compatible with the bot services. A name change alone must not break these connections.

## Package Manager

- Always use Yarn to install, add, remove, or update dependencies and to run project scripts and tools.
- Never use npm, npx, pnpm, or Bun for these tasks. Use the equivalent command supported by this project's Yarn version.
- Use Yarn commands in documentation, examples, scripts, and automation instructions.
- This rule also applies to commands shown in chat. Run named scripts with `yarn <script>`, such as `yarn build` or `yarn test`.
- Preserve the project's Yarn version and `yarn.lock`. Do not create or update lockfiles from other package managers.

## Git Commit Convention

### Commit Message Format

```
[type]([scope]): [short description]
```

#### Types

- `feat` — new feature
- `fix` — bug fix
- `chore` — maintenance, dependencies, config
- `refactor` — code restructuring without behavior change
- `docs` — documentation changes
- `style` — formatting, missing semicolons, etc.
- `test` — adding or updating tests

#### Scopes

- `bot` — changes in the `bot/` directory
- `api` — changes in the `api/` directory
- `root` — root-level config files (package.json, Procfile, etc.)

#### Short Description

- Summarize the major changes included in this commit
- Use imperative mood ("add", "fix", "update", not "added", "fixed")
- Keep it concise (under 72 characters)

#### Examples

```
feat(bot): add chia-team shuffle command
fix(api): correct leaderboard score calculation
chore(root): update ci workflow
refactor(bot): extract common utils for commands
docs(root): add git commit conventions
```

## Persistent Bot Storage

- `DATABASE_URL` is mandatory. PostgreSQL table `storage` is the only persistent bot state.
- Missing `DATABASE_URL` must log a clear error and fail the storage operation.
- Never read, write, reset, seed from, or fall back to a bot storage JSON file.
- Next-match data must stay in the `storage` table unless the user approves a storage change.
- Before risky changes to live data, back up the database and restore it if needed.
- Local, Docker, and VPS deployments use the same database-only storage behavior.

## Environment File Rules

- Every environment owns one root `.env` file with its own values.
- Keep `.env` and `.env.example` organized in two sections, `BOT` and `API`. Explain shared values in comments without duplicating them.
- Keep only settings that a supported runtime, script, or deployment uses. Preserve optional feature settings and supported aliases when they still have consumers.
- Runtime and Docker commands must load `.env`; do not select another file with `ENV_FILE`.
- Do not add environment-suffixed runtime files such as `.env.production` or `.env.local`.
- `NODE_ENV` may describe the runtime mode, but it must not select the env file.
- Package scripts must not set `NODE_ENV`; use the value from the environment or root `.env` file.

---

## Trigger: "commit code"

When the user says **"commit code"**, follow these steps exactly:

1. Check which files have been changed using `git status`
2. Stage all relevant changed files with `git add`
3. Compose a commit message following the format above based on the changes
4. Run `git commit -m "[type]([scope]): [short description]"`
5. Confirm the commit was successful

### STRICT RULES

- **NEVER run `git push`** under any circumstances
- **NEVER run `git push --force`** or any push variant
- Only `git add` and `git commit` are permitted
- If multiple scopes are affected, use the most significant scope or list them: `feat(bot, api): ...`
