<h1 align="center">
  <img src="docs/assets/chiateam-logo.png" alt="chiateam" width="320" />
</h1>

<p align="center">Weekly football, organised in chat.</p>

<p align="center">
  <a href="#setup"><strong>Setup</strong></a> &nbsp;·&nbsp;
  <a href="docs/ARCHITECTURE.md"><strong>Architecture</strong></a> &nbsp;·&nbsp;
  <a href="docs/BOT_COMMANDS.md"><strong>Commands</strong></a> &nbsp;·&nbsp;
  <a href="docs/API.md"><strong>API reference</strong></a>
</p>

## System design

Players sign up in chat. Organisers pick teams, record results and track match
fees. The bot and webhooks use the HTTP API to keep **one roster across chats**.

```mermaid
flowchart LR
    accTitle: chiateam system design
    accDescr: The bot and chat webhooks share commands that call the HTTP API. The API receives payment alerts, saves records in PostgreSQL and stores images separately.
    Bot(Bot worker) --> Core(Commands)
    Chat(Chat webhooks) --> Core
    Core --> API(HTTP API)
    Pay(Payment alerts) --> API
    API --> DB[(PostgreSQL)]
    API --> Media[(Images)]

    classDef input fill:#fff0f2,stroke:#ff385c,color:#222222
    classDef logic fill:#b00033,stroke:#ff385c,color:#ffffff
    classDef data fill:#f5f5f5,stroke:#6a6a6a,color:#222222
    class Bot,Chat,Pay input
    class Core,API logic
    class DB,Media data
```

## Components

| Component                             | Responsibility                                                       |
| ------------------------------------- | -------------------------------------------------------------------- |
| [Bot](bot/) & [adapters](platforms/)  | Receive messages by polling or webhook and deliver replies.          |
| [Runtime](runtime/)                   | Connect each adapter to its commands, permissions and API clients.   |
| [Shared core](core/)                  | Apply the rules for attendance, team selection, results and fees.    |
| [HTTP API](api/routes/server.js)      | Record results, match transfers to players and send updates.         |
| [Storage](api/db/postgres-schema.sql) | Store players, matches and fees in PostgreSQL. Keep images separate. |

## Setup

Run the HTTP API and Telegram bot locally, then try `/start` in a private chat.
Both setup options use **Node.js 22**, **Yarn 1**, a **PostgreSQL** development
database and a Telegram test bot that no other process is using.

### With a coding agent

Open this repository in your coding agent and paste this prompt.

```text
Set up chiateam locally using the manual steps in README.md.
Read AGENTS.md first. Run yarn setup and preserve any existing .env.
List the missing variable names so I can fill them in locally.
Never print secrets or ask me to paste them into chat.
Confirm the target is a development database before writing to it.
Check the database roles. Apply the schema only to an empty database.
Run yarn init-db and stop if it fails.
Start the API, verify /healthz returns ok, then start one Telegram bot.
Report what passed and how to stop both processes. Do not commit or deploy.
```

### Manual setup

1. **Install dependencies.** From the repository root, run `yarn setup`.
   It creates `.env` from [the example](.env.example) if the file is missing.

2. **Edit `.env` locally.** Keep it out of Git. For a private chat, clear the
   example values in `CHAT_ID`, all five `*_THREAD_ID` fields and `BOT_ADMIN_IDS`.

   | Variable                  | Value                                            |
   | ------------------------- | ------------------------------------------------ |
   | `DATABASE_URL`            | Connection URL for your development database     |
   | `INTERNAL_API_AUTH_TOKEN` | A private random value shared by the API and bot |
   | `TELEGRAM_BOT_TOKEN`      | Your test bot's token from @BotFather            |
   | `BOT_OWNER_ID`            | Your numeric Telegram user ID                    |

3. **Prepare PostgreSQL.** For an **empty database**, connect as `postgres`
   in your SQL editor. Create only the roles that are missing, then run
   [the schema](api/db/postgres-schema.sql) once.

   ```sql
   CREATE ROLE anon NOLOGIN;
   CREATE ROLE authenticated NOLOGIN;
   ```

   For an [existing chiateam database](docs/DATABASE_SETUP.md#existing-database),
   skip the SQL above and the schema. In either case, run `yarn init-db` to
   check the connection and update the runtime tables.

4. **Start the API** in one terminal and leave it running.

   ```sh
   yarn api
   ```

5. **Check the API** in a second terminal from the repository root.

   ```sh
   curl -fsS http://127.0.0.1:8787/healthz
   ```

   When you see `ok`, run `yarn bot` in that terminal.

**Verify the setup** by sending `/start` to your bot in a private chat. You
should see the command menu. Press `Ctrl+C` in each terminal to stop both
processes.

[Group configuration](docs/CONFIGURATION.md) · [Zalo setup](docs/ZALO_ADAPTER.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)

---

[Guides](docs/ARCHITECTURE.md#guides) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
