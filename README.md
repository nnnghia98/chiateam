<h1 align="center">
  <img src="docs/assets/chiateam-logo.png" alt="chiateam" width="320" />
</h1>

<p align="center">Weekly football, organised in chat.</p>

<p align="center">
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
    accDescr: The bot and chat webhooks share commands. The HTTP API saves records in PostgreSQL and stores images separately. It also receives payment alerts and can load admin settings.
    Bot(Bot worker) --> Core(Commands)
    Chat(Chat webhooks) --> Core
    Core --> API(HTTP API)
    Pay(Payment alerts) --> API
    Admin(Admin panel) --> Settings[(Settings)]
    Settings -.-> API
    API --> DB[(PostgreSQL)]
    API --> Media[(Images)]

    classDef input fill:#fff0f2,stroke:#ff385c,color:#222222
    classDef logic fill:#b00033,stroke:#ff385c,color:#ffffff
    classDef data fill:#f5f5f5,stroke:#6a6a6a,color:#222222
    class Bot,Chat,Pay,Admin input
    class Core,API logic
    class DB,Media,Settings data
```

## Components

| Component                              | Responsibility                                                       |
| -------------------------------------- | -------------------------------------------------------------------- |
| [Bot](bot/) & [adapters](platforms/)   | Receive messages by polling or webhook and deliver replies.          |
| [Runtime](runtime/)                    | Connect each adapter to its commands, permissions and API clients.   |
| [Shared core](core/)                   | Apply the rules for attendance, team selection, results and fees.    |
| [HTTP API](api/routes/server.js)       | Record results, match transfers to players and send updates.         |
| [Storage](api/db/postgres-schema.sql)  | Store players, matches and fees in PostgreSQL. Keep images separate. |
| [Admin panel backend](api/management/) | Let admins review and restore settings from a separate web app.      |

## How a vote works

1. A player sends **`/vote 1`** to join the match.
2. The [vote command](core/use-cases/management/vote-command.js) checks for an
   open poll. The [runtime](runtime/repositories/api-state-repository.js) saves
   the answer through the API.
3. **`/vote 0`** from the same account replaces that vote. `/dempoll` shows the new count.

---

[Guides](docs/ARCHITECTURE.md#guides) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
