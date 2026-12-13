# Contributing

Thank you for helping improve ChiaTeam Bot.

## Before you start

- Read the README, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, and the
  relevant guide in `docs/` before changing behavior.
- Run `yarn setup`, add your own `.env` values, and follow
  `docs/DATABASE_SETUP.md`.
- Use the root `.env` file for local values. Do not add environment-specific
  runtime files such as `.env.local` or `.env.production`.
- Never commit tokens, passwords, database URLs, or other secrets.

## Changes

1. Create a branch for your work.
2. Keep changes small and focused.
3. Keep platform-independent behavior in `core/` when possible. Keep adapter
   code in `platforms/`.
4. Add or update tests for behavior changes.
5. Run `yarn lint`, `yarn format:check` (fix with `yarn format`), and
   `yarn test`, plus any focused checks that apply to your change. The same
   checks run on every pull request. Test live integrations only with safe
   test data.
6. Update documentation when setup, commands, routes, settings, or deployment
   behavior changes. Keep the README documentation index and the baseline
   architecture/deployment pages current, and remove links to retired docs.

Use clear commit messages in this form:

```text
type(scope): short description
```

Examples: `feat(bot): add command`, `fix(api): validate input`.

## Pull requests

Describe what changed, why it changed, and how you tested it. Mention any
environment variables or deployment steps that are needed. A maintainer will
review the change before it is merged.
