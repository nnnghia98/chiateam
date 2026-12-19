# Bot commands and platforms

The active command surface is `core/commands/command-manifest.js`. Telegram,
Zalo, and Messenger each register a platform-specific subset from the shared
runtime. Bot replies are in Vietnamese and fees are in VND. One installation
manages one football community.

## Shared command manifest

`player` commands are open to registered users. `admin` commands require the
configured bot admin identity.

| Command           | Aliases      | Access | Notes                                                                         |
| ----------------- | ------------ | ------ | ----------------------------------------------------------------------------- |
| `/start`          | -            | player | Help, command list, and Telegram menu                                         |
| `/thanhtoan`      | -            | player | Payment checklist; `qr` opens the QR picker; admin actions manage reviews     |
| `/zalosay`        | `/say`       | admin  | Prepare and confirm a Zalo subscriber broadcast                               |
| `/addme`          | -            | player | Add the sender to the bench                                                   |
| `/add`            | -            | player | Add one or more named guests                                                  |
| `/bench`          | -            | player | Show the bench                                                                |
| `/editbench`      | -            | admin  | Rename a bench member                                                         |
| `/clearbench`     | -            | admin  | Clear selected members or `all`                                               |
| `/chiateam`       | -            | admin  | Split two or three teams                                                      |
| `/team`           | -            | player | Show the current team                                                         |
| `/addtoteam`      | -            | admin  | Add a member to a team                                                        |
| `/clearteam`      | -            | admin  | Remove selected members or clear a team                                       |
| `/manifest`       | -            | player | Create a team-split manifest                                                  |
| `/manifests`      | `/mf`        | player | List team-split manifests                                                     |
| `/removemanifest` | -            | player | Remove one manifest                                                           |
| `/clearmanifests` | -            | admin  | Remove all manifests                                                          |
| `/san`            | -            | player | View venue; admin can update                                                  |
| `/clearsan`       | -            | admin  | Clear the venue                                                               |
| `/tiensan`        | -            | player | View pitch fee; admin can update                                              |
| `/tiennuoc`       | -            | player | View water fee; admin can update                                              |
| `/winner`         | -            | player | View winning side; admin can update                                           |
| `/loser`          | -            | player | Deprecated transition name; redirects to `/winner`                            |
| `/chiatien`       | -            | player | Preview each player's fee without posting a payment request                   |
| `/taopoll`        | `/taovote`   | admin  | Create an attendance poll                                                     |
| `/vote`           | -            | player | Choose or change the sender's vote                                            |
| `/dempoll`        | `/demvote`   | player | Show poll results                                                             |
| `/sync`           | -            | admin  | Copy attending voters to the bench (prompts to keep or replace if non-empty)  |
| `/clearpoll`      | `/clearvote` | admin  | Close and remove the current poll                                             |
| `/editpoll`       | -            | admin  | Manage the poll and participants                                              |
| `/register`       | -            | player | Register a shirt number; `add NAME NUMBER` and `delete NUMBER` are admin-only |
| `/me`             | -            | player | Show the sender's player record                                               |
| `/match`          | -            | player | View a match; admin can change it                                             |
| `/matches`        | -            | player | List recent matches                                                           |
| `/reset`          | -            | admin  | Reset next-match state                                                        |

`/chiatien` rounds each final player fee up to the next 500 VND. `/thanhtoan`
and the payment QR flow are documented in
[PAYMENT_QR_AND_WEBHOOK.md](PAYMENT_QR_AND_WEBHOOK.md).

When every player is marked paid, admins see `✅ Hoàn tất (Lưu DB)` on the
`/thanhtoan` checklist. The same action is available as `/thanhtoan done` or
`/thanhtoan --done <sessionId>`. If anyone is still unpaid, the bot reports the
remaining count instead of closing the list. After completion, QR requests
show a completed notice instead of starting a new unpaid list. `/reset` keeps
the active payment list and clears the completed-roster marker; an explicit
`/thanhtoan --start` also starts a fresh session.

On an active checklist, `🔄 Tải lại` reloads the session and always remains
available after `/reset`. `🔄 Cập nhật từ phí mới` appears only when new team
and fee data exists, so a post-reset admin is not sent into the missing-fee
error. QR memos use the session slot code, such as `CHIATEAM P7K401 MINH TRAN`.

## Telegram menu

Telegram shows seven buttons in four rows. Each opens a hub or asks for
confirmation; the buttons do not bypass permissions or paused-command checks.

| Row | Buttons                        |
| --- | ------------------------------ |
| 1   | 🗳️ Bình chọn, 📋 Bench         |
| 2   | ⚽ Chia team, 🏟️ Sân & Chi phí |
| 3   | 🏆 Trận đấu, 👤 Cá nhân        |
| 4   | ⚙️ Quản trị                    |

The Telegram slash menu advertises `/start` to open the keyboard. Typed commands
and their aliases remain available. Group results use their configured
destination and topic; private replies stay in the sender's chat.

## Supported platforms

| Platform  | Commands                                                                                                            | Delivery                 |
| --------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Telegram  | All manifest commands and aliases                                                                                   | Polling                  |
| Zalo      | `/start`, `/zalosay` (`/say`), `/subscribe`, `/unsubscribe`, `/poll`, `/vote`, `/dempoll`, `/bench`, `/team`, `/qr` | Webhook or local polling |
| Messenger | `/start`, `/poll`, `/vote`, `/dempoll`, `/bench`, `/team`                                                           | Local webhook MVP only   |

Zalo omits commands that change the roster or teams. In private chat, `/qr`
looks up a linked player. Players can also select a roster entry with
`/qr <number>` or `/qr <name>`. See [Payments](PAYMENT_QR_AND_WEBHOOK.md).

## Reply templates and formatting

| Feature           | Telegram                                       | Zalo Bot API                                 |
| ----------------- | ---------------------------------------------- | -------------------------------------------- |
| Rich text         | MarkdownV2 for shared messages                 | Markdown or HTML                             |
| Size limit        | 4096 characters                                | 2000 characters per message                  |
| Buttons           | Reply keyboard and inline keyboards            | No native buttons; actions are text commands |
| Polls             | Native Telegram polls                          | Shared vote shown as text                    |
| Reply destination | Incoming chat/topic, or configured group route | Incoming Zalo chat                           |
| Topics            | Optional `message_thread_id`                   | No topic field                               |

Zalo splits long messages at readable boundaries and preserves emoji surrogate
pairs. Standard emoji work on both platforms. Telegram custom emoji and quoted
replies are platform-specific and are not used by shared templates.

The Zalo greeting uses the sender's display name or `bạn` and lists
`/subscribe`, `/poll`, `/team`, and `/start`. Set `ZALO_GREETING_TEXT` to
override it; `{name}` inserts the visitor's name. `/start` escapes inserted text
before formatting.

Keep shared templates short, with one main icon per heading. Inserted user names
must be escaped by the platform formatter.

Managed channel routing, Apply, and delivery checks are documented in
[ADMIN_PANEL.md](ADMIN_PANEL.md). Environment names are in
[CONFIGURATION.md](CONFIGURATION.md).
