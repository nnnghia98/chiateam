# Bot commands and platforms

The internal command manifest is `core/commands/command-manifest.js`. It backs
Telegram hub actions, Zalo natural-language intents, and the Messenger
slash-command subset. Bot replies are in Vietnamese and fees are in VND. One installation
manages one football community.

## Shared command manifest

`player` commands are open to registered users. `admin` commands require the
configured bot admin identity.

| Command           | Aliases      | Access | Notes                                                                         |
| ----------------- | ------------ | ------ | ----------------------------------------------------------------------------- |
| `/start`          | -            | player | Help (Messenger/Zalo natural-language guide) and Telegram menu                |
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
| `/phikhac`        | -            | admin  | Add additional fees, choose who joins, turn them on or off                    |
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

`/chiateam` keeps one split at a time: splitting into two teams clears an
earlier three-team split, and the other way round.

`/reset` and `/clearpoll` save the cleared state first, then close the poll. If
someone changes the data at the same moment, nothing is cleared, the poll stays
open and the admin can try again.

`/phikhac` opens from `🏟️ Sân & Chi phí` → `➕ Phụ phí`. The admin types a title
and the total amount, chooses who joins (everyone, everyone except the tapped
names, or only the tapped names), then chooses how to split it:

- equal split between everyone who joined
- custom amounts for a few people, with the rest split equally among the others
- an exact amount for each person

The bot previews each person's share before saving. Once the admin taps
`✅ Thêm vào chia tiền`, the fee joins `/chiatien`, `/thanhtoan` and the payment
QR. Each fee has an on/off button and a delete button. Up to five fees are kept
in `storage.customFees` until they are deleted or `/reset` runs. The bot warns
when a chosen player is no longer in a team. An open payment list changes only
after an admin taps `💰 Cập nhật tiền mới`. Three-team splits are not
supported.

`/chiatien` does not send anything to Zalo by itself. Admins get a `📣 Gửi Zalo`
button under the result; see [ZALO_BROADCAST.md](ZALO_BROADCAST.md).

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

On an active checklist, `🔄 Làm mới` reloads the session and always remains
available after `/reset`. `💰 Cập nhật tiền mới` appears only when new team
and fee data exists, so a post-reset admin is not sent into the missing-fee
error. QR memos use the session slot code, such as `CHIATEAM P7K401 MINH TRAN`.

## Telegram menu

Telegram shows seven buttons in four rows. Each opens a hub or asks for
confirmation; the buttons do not bypass permissions or paused-command checks.

| Row | Buttons                   |
| --- | ------------------------- |
| 1   | 🗳️ Bình chọn, 📋 Bench    |
| 2   | ⚽ Team, 🏟️ Sân & Chi phí |
| 3   | 🏆 Trận đấu, 👤 Cá nhân   |
| 4   | ⚙️ Quản trị               |

On Telegram, only `/start` is accepted as a typed slash command; it opens the
reply keyboard. All other actions are used via the reply keyboard and inline
hubs, plus Jev natural language when `TELEGRAM_JEV_ENABLED=true` (with
`TYPESAFE_API_KEY`). Jev defaults to **OFF** on both platforms in
`config/jev-toggle.js` (`JEV_DEFAULTS = { telegram: false, zalo: false }`). The
internal command manifest still backs hub actions. Group results use their
configured destination and topic; private replies stay in the sender's chat.

## Supported platforms

| Platform  | Commands                                                                                                                                                                                | Delivery                 |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Telegram  | `/start` typed only; manifest actions via reply keyboard and inline hubs (plus Jev natural language when `TELEGRAM_JEV_ENABLED=true`)                                                   | Polling                  |
| Zalo      | Exact match words (`poll`, `1`/`0`, `dempoll`, `bench`, `team`, `team 3`, `qr`, `subscribe`, `unsubscribe`, `help`) and QR follow-up; Jev natural language when `ZALO_JEV_ENABLED=true` | Webhook or local polling |
| Messenger | `/start`, `/poll`, `/vote`, `/dempoll`, `/bench`, `/team`                                                                                                                               | Local webhook MVP only   |

Zalo disables typed slash commands. By default (Jev OFF), Zalo accepts exact
match words (`poll`/`xem bình chọn`, `1`/`0`/`đá`/`không đá`, `dempoll`/`kết
quả`, `bench`/`danh sách`, `team`, `team 3`, `qr`, `subscribe`/`đăng ký nhận
thông báo`, `unsubscribe`/`ngừng nhận thông báo`, `help`/`hướng dẫn`) and
plain-text QR follow-up replies. Unmatched private messages (including
disallowed `/slash` commands and free text like `Hi`) automatically reply with
the help menu. When `ZALO_JEV_ENABLED=true` and `TYPESAFE_API_KEY` is set, Jev
natural human language maps player-facing intents (admin actions and broadcasts
are excluded and sent from Telegram's admin menu). Zalo omits actions that
change the roster or teams. In private chat, sending `qr` (or asking for a QR
code when Jev is ON) looks up the linked player; when unmatched or ambiguous,
players can reply with a roster number or name. See
[Payments](PAYMENT_QR_AND_WEBHOOK.md).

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

The Zalo greeting uses the sender's display name or `bạn` and suggests natural
Vietnamese phrases (subscribe, poll, team, QR, and help). Set
`ZALO_GREETING_TEXT` to override it; `{name}` inserts the visitor's name. Help
replies escape inserted text before formatting.

Keep shared templates short, with one main icon per heading. Inserted user names
must be escaped by the platform formatter.

See [Configuration](CONFIGURATION.md) for topic routing, command permissions
and greeting overrides.
